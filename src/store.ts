// State of each received email (processed_emails): what was done, what failed and is retried.
import { logger } from '@duckpage/famulus';

export enum EmailStatus {
  PENDING = 'pending',
  PROCESSING = 'processing',
  COMPLETED = 'completed',
  FAILED = 'failed',
  SKIPPED = 'skipped',
}

export class EmailStore {
  MAX_RETRIES = 5;
  PROCESSING_TIMEOUT_MINUTES = 10;
  private ready: Promise<void> | null = null;

  /** `db` is the core's DatabaseModule (queryRaw). */
  constructor(private db: { queryRaw(sql: string, params?: any[]): Promise<any> }) {}

  private query(sql: string, params: any[] = []): Promise<any> {
    return this.db.queryRaw(sql, params);
  }

  // Table, indexes, and the emails a previous process left half done.
  init(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        await this.query(`
          CREATE TABLE IF NOT EXISTS processed_emails (
            id SERIAL PRIMARY KEY,
            uid INTEGER NOT NULL UNIQUE,
            message_id TEXT,
            sender TEXT NOT NULL,
            recipient TEXT NOT NULL,
            subject TEXT NOT NULL,
            received_at TEXT,
            processed_at TIMESTAMPTZ,
            ai_analysis TEXT,
            ai_json_data TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            error_message TEXT,
            retry_count INTEGER NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
          CREATE INDEX IF NOT EXISTS idx_emails_status ON processed_emails(status);
          CREATE INDEX IF NOT EXISTS idx_emails_received ON processed_emails(received_at);
          CREATE INDEX IF NOT EXISTS idx_emails_sender ON processed_emails(sender);
        `);
        const r = await this.query(
          `UPDATE processed_emails SET status='failed', error_message='interrupted by a restart', updated_at=NOW() WHERE status='processing'`,
        );
        if (r.rowCount) logger.warning(`email: ${r.rowCount} email(s) left 'processing' by a restart marked as failed`);
      })();
      this.ready.catch(() => { this.ready = null; }); // retry on the next call
    }
    return this.ready;
  }

  async insertEmail(email: any): Promise<void> {
    await this.query(`
      INSERT INTO processed_emails (uid, message_id, sender, recipient, subject, received_at, status)
      VALUES ($1, $2::text, $3, $4, $5, $6::text, $7)
      ON CONFLICT (uid) DO NOTHING
    `, [email.uid, email.messageId, email.fromAddr, email.toAddr, email.subject, email.date, EmailStatus.PENDING]);
  }

  async updateStatus(uid: number, status: EmailStatus, error?: string): Promise<void> {
    await this.query(
      `UPDATE processed_emails SET status=$1, error_message=$2::text, updated_at=NOW() WHERE uid=$3`,
      [status, error || null, uid],
    );
  }

  async markProcessing(uid: number): Promise<void> {
    await this.query(
      `UPDATE processed_emails SET status=$1, error_message=NULL, updated_at=NOW() WHERE uid=$2`,
      [EmailStatus.PROCESSING, uid],
    );
  }

  async markFailed(uid: number, error: string): Promise<void> {
    await this.query(
      `UPDATE processed_emails SET status=$1, error_message=$2, retry_count=retry_count+1, updated_at=NOW() WHERE uid=$3`,
      [EmailStatus.FAILED, error, uid],
    );
  }

  async markSkipped(uid: number, reason: string): Promise<void> {
    await this.query(
      `UPDATE processed_emails SET status=$1, error_message=$2, updated_at=NOW() WHERE uid=$3`,
      [EmailStatus.SKIPPED, reason, uid],
    );
  }

  async getStatus(uid: number): Promise<EmailStatus | null> {
    const result = await this.query(`SELECT status FROM processed_emails WHERE uid=$1`, [uid]);
    return result.rows.length ? (result.rows[0].status as EmailStatus) : null;
  }

  async saveAiAnalysis(uid: number, analysis: string, jsonData?: string): Promise<void> {
    await this.query(`
      UPDATE processed_emails
      SET ai_analysis=$1, ai_json_data=$2::text, processed_at=NOW(), status='completed', updated_at=NOW()
      WHERE uid=$3
    `, [analysis, jsonData || null, uid]);
  }

  // Failed emails still worth a retry; emails stuck in 'processing' past the timeout count as failed.
  async getFailedUids(): Promise<number[]> {
    await this.query(`
      UPDATE processed_emails
      SET status='failed', error_message='timeout: stuck in processing', updated_at=NOW()
      WHERE status='processing' AND updated_at < NOW() - INTERVAL '${this.PROCESSING_TIMEOUT_MINUTES} minutes'
    `);
    const result = await this.query(
      `SELECT uid FROM processed_emails WHERE status='failed' AND retry_count < $1`, [this.MAX_RETRIES],
    );
    return result.rows.map((r: any) => r.uid);
  }

  async getAbandonedUids(): Promise<number[]> {
    const result = await this.query(
      `SELECT uid FROM processed_emails WHERE status='failed' AND retry_count >= $1`, [this.MAX_RETRIES],
    );
    return result.rows.map((r: any) => r.uid);
  }

  async cleanupOldRecords(days: number): Promise<number> {
    const result = await this.query(`
      DELETE FROM processed_emails
      WHERE status IN ('completed','failed','skipped') AND processed_at IS NOT NULL
      AND processed_at < NOW() - ($1 * INTERVAL '1 day')
    `, [days]);
    return result.rowCount;
  }
}
