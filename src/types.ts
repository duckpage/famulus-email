import type { BaseModule, PipelineContext } from '@duckpage/famulus';
import type { EmailStore } from './store';

/** Context of the `email.received` pipeline: set `handled` to take the email, `deferred` to retry it at the next poll. */
export interface EmailPipelineContext extends PipelineContext {
  /** The parsed email (uid, fromAddr, toAddr, subject, body, htmlBody, date, attachments...). */
  email: any;
  /** Directory with the email's attachments. */
  inputDir: string;
  /** The sender's Odoo user id, when @duckpage/famulus-odoo resolved it (null otherwise). */
  senderUserId: number | null;
  modules: Map<string, BaseModule>;
  /** The core's database module (task queue), or null. */
  db: any;
  /** State of the received emails, or null without a database. */
  store: EmailStore | null;
}
