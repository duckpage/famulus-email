// IMAP trigger: fetches new emails, saves the attachments, runs the `email.received` pipeline; unhandled emails become an "llm" task.
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { ImapFlow } from 'imapflow';
import { simpleParser, ParsedMail } from 'mailparser';
import { BaseModule, logger, agentDataDir, type ConfigTab, type ModuleContext } from '@duckpage/famulus';
import { EmailStatus, EmailStore } from './store';
import { parseMailConfig, type MailConfig } from './config';
import { EmailLlmTask } from './tasks/email-llm';
import type { EmailPipelineContext } from './types';

export interface Attachment {
  filename: string;
  contentType: string;
  data: Buffer;
  size: number;
}

export interface ImapEmail {
  uid: number;
  messageId?: string | null;
  fromAddr: string;
  toAddr: string;
  subject: string;
  body: string;
  htmlBody?: string | null;
  attachments: Attachment[];
  date?: string | null;
  flags: string[];
}

const KIND_LLM = 'llm';

function htmlToText(htmlText: string): string {
  let text = htmlText.replace(/<[^>]+>/g, ' ');
  text = text
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
  return text.split(/\s+/).join(' ');
}

/** Rimozione firma email (equivalente minimale di email_reply_parser). */
function stripSignature(body: string): string {
  const idx = body.search(/\n\s*-- \s*\n/);
  return (idx > 0 ? body.slice(0, idx) : body).trim();
}

function formatEmailDate(dateStr?: string | null): string {
  if (!dateStr) return 'data N/D';
  const dt = new Date(dateStr);
  if (!isNaN(dt.getTime())) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(dt.getDate())}/${p(dt.getMonth() + 1)}/${dt.getFullYear()} ${p(dt.getHours())}:${p(dt.getMinutes())}`;
  }
  return dateStr.slice(0, 22);
}

function senderEmail(fromAddr: string): string {
  const m = fromAddr.match(/<([^>]+)>/);
  return (m ? m[1] : fromAddr).trim().toLowerCase();
}

// Ignore-list: "@dominio" = suffisso dominio, "utente@" = prefisso (qualunque dominio), altrimenti match esatto.
function isIgnoredSender(fromAddr: string, patterns: string[] | undefined): string | null {
  if (!patterns || !patterns.length) return null;
  const addr = senderEmail(fromAddr);
  for (const raw of patterns) {
    const p = raw.trim().toLowerCase();
    if (!p) continue;
    if (p.startsWith('@') ? addr.endsWith(p) : p.endsWith('@') ? addr.startsWith(p) : addr === p) return raw;
  }
  return null;
}

// keyOf identifica un elemento (es. UID email): un elemento con la stessa chiave gia' in coda o in elaborazione non viene riaccodato — evita duplicati se un retry/sweep esterno lo ripropone mentre il primo tentativo e' ancora in corso (es. sessioni PI Web lunghe).
class AsyncQueue<T> {
  private items: T[] = [];
  private inFlight = new Set<string | number>();
  private processing = false;
  private processor: (item: T) => Promise<void>;
  private keyOf: (item: T) => string | number;

  constructor(processor: (item: T) => Promise<void>, keyOf: (item: T) => string | number) {
    this.processor = processor;
    this.keyOf = keyOf;
  }

  push(item: T): void {
    const key = this.keyOf(item);
    if (this.inFlight.has(key)) {
      logger.debug(`imap-worker: elemento ${key} gia' in coda/elaborazione, salto il duplicato`);
      return;
    }
    this.inFlight.add(key);
    this.items.push(item);
    if (!this.processing) void this.drain();
  }

  private async drain(): Promise<void> {
    this.processing = true;
    try {
      while (this.items.length) {
        const item = this.items.shift()!;
        try {
          await this.processor(item);
        } catch (exc: any) {
          logger.error(`imap-worker: errore su elemento: ${exc?.message}`);
        } finally {
          this.inFlight.delete(this.keyOf(item));
        }
      }
    } finally {
      this.processing = false;
    }
  }
}

export class ImapModule extends BaseModule {
  name = 'imap';
  description = 'Receives emails over IMAP and hands them to the email pipeline';
  readonly statusLabel = 'Email';
  tasks = [new EmailLlmTask()];

  configTabs: ConfigTab[] = [{
    id: 'mail',
    label: 'Email',
    section: 'mail',
    optional: true,
    fields: [
      { key: 'host', label: 'IMAP host', placeholder: 'imap.example.com' },
      { key: 'port', label: 'IMAP port', type: 'number', default: 993 },
      { key: 'username', label: 'Username' },
      { key: 'password', label: 'Password', type: 'password' },
      { key: 'folder', label: 'Folder', default: 'INBOX' },
      { key: 'ssl_verify', label: 'Verify the SSL certificate', type: 'checkbox', default: true },
      { key: 'ignore_senders', label: 'Senders to ignore', type: 'list', placeholder: 'no-reply@, @example.com' },
      { key: 'smtp_host', label: 'SMTP host (replies)', placeholder: 'smtp.example.com', helpText: 'Empty: no replies.' },
      { key: 'smtp_port', label: 'SMTP port', type: 'number', default: 587 },
      { key: 'smtp_secure', label: 'SMTP over TLS', type: 'checkbox' },
    ],
  }];

  // An empty mail.host (as in the example config) means: not configured.
  isAvailable(config: any): boolean {
    return !!parseMailConfig(config)?.host;
  }

  private _config: MailConfig = null as any;
  private _ctx: ModuleContext | null = null;
  private _store: EmailStore | null = null;
  private _queue: AsyncQueue<ImapEmail> | null = null;
  private _modules: Map<string, BaseModule> | null = null;
  private _lastError: string | null = null;

  /** State of the received emails; null without the database module. */
  get store(): EmailStore | null {
    return this._store;
  }

  async setup(config: any, ctx?: ModuleContext): Promise<void> {
    this._config = parseMailConfig(config)!;
    this._ctx = ctx || null;
    const db = ctx?.modules.get('database') as any;
    this._store = db?.queryRaw ? new EmailStore(db) : null;
    // One email at a time: sessions on shared hardware must not overlap.
    this._queue = new AsyncQueue<ImapEmail>((email) => this._processSingle(email), (email) => email.uid);
    // The email's state follows the task it became.
    ctx?.events.on('task.finished', ({ task, status, error }: any) => {
      if (!task?.emailUid || !this._store) return;
      const done = status === 'done'
        ? this._store.updateStatus(task.emailUid, EmailStatus.COMPLETED)
        : this._store.markFailed(task.emailUid, String(error?.message || error || 'task failed'));
      done.catch((exc) => logger.warning(`email: state of UID ${task.emailUid} not saved: ${exc?.message}`));
    });
  }

  private async _connect(): Promise<any> {
    const tls: any = { rejectUnauthorized: this._config.sslVerify !== false };
    const client: any = new ImapFlow({
      host: this._config.host,
      port: this._config.port,
      secure: this._config.port === 993,
      auth: { user: this._config.username, pass: this._config.password },
      tls,
      logger: false,
      emitLogs: false,
    });
    await client.connect();
    return client;
  }

  // --- Fetch / parsing ---

  async fetchEmails(unreadOnly = true, limit = 10): Promise<ImapEmail[]> {
    logger.info(
      `Fetching emails from ${this._config.host}:${this._config.port} as ${this._config.username} (folder: ${this._config.folder})`,
    );
    const client = await this._connect();
    try {
      await client.mailboxOpen(this._config.folder, { readOnly: true });
      const found: any = await client.search(unreadOnly ? { seen: false } : {}, { uid: true });
      if (!found) return [];
      const uids: number[] = Array.isArray(found) ? found : [found];
      const sorted = uids.sort((a, b) => b - a);
      const toFetch = limit > 0 ? sorted.slice(0, limit) : sorted;
      return await this._fetchClient(client, toFetch);
    } finally {
      await client.logout().catch(() => {});
    }
  }

  async markAsRead(uid: number): Promise<void> {
    const client = await this._connect();
    try {
      // Read-write (default): serve per persistere il flag \\Seen; in readOnly il server rifiuta lo STORE e la mail verrebbe rielaborata ad ogni poll.
      await client.mailboxOpen(this._config.folder);
      await client.messageFlagsAdd([uid], ['\\Seen'], { uid: true });
    } finally {
      await client.logout().catch(() => {});
    }
  }

  async fetchByUids(uids: number[]): Promise<ImapEmail[]> {
    logger.info(`Fetching emails by UID: ${uids.join(', ')}`);
    const client = await this._connect();
    try {
      await client.mailboxOpen(this._config.folder, { readOnly: true });
      return await this._fetchClient(client, uids);
    } finally {
      await client.logout().catch(() => {});
    }
  }

  private async _fetchClient(client: any, uids: number[]): Promise<ImapEmail[]> {
    const emails: ImapEmail[] = [];
    for await (const msg of client.fetch(uids, { source: true, flags: true }, { uid: true })) {
      const uid = Number(msg.uid);
      try {
        const flags: string[] = msg.flags ? Object.keys(msg.flags).map((f) => (f.startsWith('\\') ? f : `\\${f}`)) : [];
        emails.push(await this._parse(uid, (msg.source as Buffer) || Buffer.alloc(0), flags));
      } catch (exc: any) {
        logger.warning(`Failed to parse email UID ${uid}: ${exc?.message}`);
      }
    }
    return emails;
  }

  private async _parse(uid: number, raw: Buffer, flags: string[]): Promise<ImapEmail> {
    const parsed: ParsedMail = await simpleParser(raw);
    const textParts: string[] = [];
    let htmlPart: string | null = null;
    const attachments: Attachment[] = [];

    if (parsed.text) textParts.push(parsed.text);
    if (parsed.html) htmlPart = typeof parsed.html === 'string' ? parsed.html : null;
    for (const att of parsed.attachments || []) {
      const content = att.content as Buffer;
      const fname = att.filename || `attachment_${att.contentType?.split('/')?.[1] || 'bin'}`;
      attachments.push({
        filename: fname,
        contentType: att.contentType || 'application/octet-stream',
        data: content,
        size: content.length,
      });
    }

    const body = textParts.length
      ? textParts[0]
      : htmlPart ? htmlToText(htmlPart) : '';

    return {
      uid,
      messageId: parsed.messageId || null,
      fromAddr: parsed.from?.text || '',
      toAddr: parsed.to?.text || '',
      subject: parsed.subject || '',
      body,
      htmlBody: htmlPart,
      attachments,
      date: parsed.date ? parsed.date.toISOString() : null,
      flags,
    };
  }

  // --- Flusso (fetch + coda di lavorazione serializzata) ---

  async poll(modules: Map<string, BaseModule>): Promise<void> {
    this._modules = modules;
    // The database module was disabled (setup failed): work without state, as without a database.
    if (this._store && !modules.has('database')) this._store = null;
    if (this._store) {
      try {
        await this._store.init();
      } catch (exc: any) {
        logger.error(`email: table not ready, retrying at the next poll: ${exc?.message}`);
        return;
      }
    }
    await this._enqueueRetryFailed(modules);
    await this._enqueueFetched(modules);
  }

  getHealthStatus(): { state: 'ok' | 'error' | 'unknown'; message?: string } {
    return this._lastError ? { state: 'error', message: this._lastError } : { state: 'ok' };
  }

  private async _enqueueFetched(_modules: Map<string, BaseModule>): Promise<void> {
    const db = this._store;
    let emails: ImapEmail[];
    try {
      emails = await this.fetchEmails(true, 10);
      this._lastError = null;
    } catch (exc: any) {
      this._lastError = exc?.message || String(exc);
      logger.error(`IMAP: fetch fallito: ${this._lastError}`);
      return;
    }
    logger.info(`Fetched ${emails.length} new email(s)`);
    for (const email of emails) {
      if (db) await db.insertEmail({
        uid: email.uid,
        messageId: email.messageId,
        fromAddr: email.fromAddr,
        toAddr: email.toAddr,
        subject: email.subject,
        date: email.date,
      });
      // Letta subito: non viene ri-scaricata al prossimo poll; lo stato di lavorazione e' tracciato su DB (il retry riprende le fallite per UID).
      try {
        await this.markAsRead(email.uid);
      } catch (exc: any) {
        logger.warning(`IMAP: mark_as_read(${email.uid}) fallito: ${exc?.message}`);
      }
      this._queue!.push(email);
    }
  }

  private async _enqueueRetryFailed(_modules: Map<string, BaseModule>): Promise<void> {
    const db = this._store;
    if (!db) return;
    const abandoned = await db.getAbandonedUids();
    if (abandoned.length) {
      logger.warning(
        `Email abbandonate (retry esauriti, max ${db.MAX_RETRIES}): ${abandoned.join(', ')} — intervento manuale richiesto`,
      );
    }
    const failedUids: number[] = await db.getFailedUids();
    if (!failedUids.length) return;
    logger.info(`Retrying ${failedUids.length} failed email(s): ${failedUids.join(', ')}`);
    let fetched: ImapEmail[] = [];
    try {
      fetched = await this.fetchByUids(failedUids);
    } catch (exc: any) {
      logger.error(`IMAP: retry fetch fallito: ${exc?.message}`);
      return;
    }
    const fetchedUids = new Set(fetched.map((e) => e.uid));
    for (const email of fetched) this._queue!.push(email);
    const missing: number[] = failedUids.filter((uid: number) => !fetchedUids.has(uid));
    if (missing.length) {
      logger.warning(`Email non piu' disponibili su IMAP (saltate): ${missing.join(', ')}`);
      for (const uid of missing) await db.markSkipped(uid, 'Email non piu\' disponibile sul server IMAP');
    }
  }

  private async _processSingle(email: ImapEmail): Promise<void> {
    logger.info(`Processing [UID ${email.uid}] from ${email.fromAddr} — ${email.subject}`);
    const modules = this._modules!;
    const db = this._store;

    const ignoredBy = isIgnoredSender(email.fromAddr, this._config.ignoreSenders);
    if (ignoredBy) {
      logger.info(`UID ${email.uid}: mittente ${email.fromAddr} in ignore-list ('${ignoredBy}'), saltata`);
      if (db) await db.markSkipped(email.uid, `Mittente in ignore-list: ${ignoredBy}`);
      return;
    }

    if (db) {
      // guard anti-riprocessamento
      const existing = await db.getStatus(email.uid);
      if (existing === EmailStatus.COMPLETED || existing === EmailStatus.PROCESSING) {
        logger.info(`UID ${email.uid}: gia' '${existing}', salto il riprocessamento (probabile flag \\Seen non persistito)`);
        return;
      }
    }

    if (db) await db.markProcessing(email.uid);

    // Genera un task_uuid unico per isolare i file di ogni email
    const taskUuid = crypto.randomUUID();
    const inputDir = path.join(agentDataDir(), 'input', taskUuid);
    fs.mkdirSync(inputDir, { recursive: true });
    const attachmentFilenames: string[] = [];
    for (const att of email.attachments) {
      fs.writeFileSync(path.join(inputDir, att.filename), att.data);
      attachmentFilenames.push(att.filename);
      logger.info(`Saved attachment: ${att.filename} (${att.size} bytes)`);
    }

    // The `email.received` pipeline: a module takes the email with ctx.handled = true (or postpones it with deferred).
    let senderUserId: number | null = null;
    {
      const extCtx: EmailPipelineContext = {
        email,
        inputDir,
        senderUserId: null,
        modules,
        db: modules.get('database') || null,
        store: db,
        handled: false,
      };
      let { error: onEmailError } = this._ctx
        ? await this._ctx.runPipeline('email.received', extCtx)
        : { error: undefined as any };
      // Modules written before hooks: an onEmail() method.
      for (const mod of modules.values() as Iterable<any>) {
        if (extCtx.handled || extCtx.deferred) break;
        if (typeof mod.onEmail !== 'function' || mod.hooks?.['email.received']) continue;
        try {
          await mod.onEmail(extCtx);
        } catch (exc: any) {
          logger.error(`onEmail: module ${mod.name} failed: ${exc?.message}`);
          onEmailError = exc;
        }
      }
      senderUserId = extCtx.senderUserId ?? null; // set by @duckpage/famulus-odoo when loaded
      if (extCtx.deferred) {
        logger.info(`Email [UID ${email.uid}] rimandata da ${extCtx.handlerName || 'modulo esterno'}${extCtx.note ? ' — ' + extCtx.note : ''}`);
        return;
      }
      if (extCtx.handled) {
        if (db) await db.updateStatus(email.uid, EmailStatus.COMPLETED, extCtx.note);
        logger.info(
          `Email [UID ${email.uid}] gestita da pipeline esterna: ${extCtx.handlerName || 'modulo esterno'}${extCtx.note ? ' — ' + extCtx.note : ''}`,
        );
        return;
      }
      // Un modulo onEmail ha tentato e fallito (es. errore transitorio): non
      // cadere silenziosamente sulla pipeline interna (potrebbe non avere
      // nessun task registrato per gestirla) — segna fallita per il retry
      // automatico (_enqueueRetryFailed), cosi' il prossimo poll riprova.
      if (onEmailError && db) {
        await db.markFailed(email.uid, String(onEmailError?.message || onEmailError));
        logger.warning(`Email [UID ${email.uid}] fallita in pipeline esterna, in coda per retry: ${onEmailError?.message}`);
        return;
      }
    }

    const queue = modules.get('database') as any;
    if (queue) {
      // KB: indicizza gli allegati se il modulo e' disponibile (optional)
      const kbMod = modules.get('kb') as any;
      if (kbMod && email.attachments.length) {
        for (const att of email.attachments) {
          try {
            const r = await kbMod.addDocument(att.filename, att.data, `email:${email.uid}`);
            if (r && !r.existed) await kbMod.indexDocumentSync(r.docId);
          } catch (exc: any) {
            logger.warning(`KB: allegato ${att.filename} non indicizzato: ${exc?.message}`);
          }
        }
      }

      const payload = JSON.stringify({
        email_uid: email.uid,
        task_uuid: taskUuid,
        from_addr: email.fromAddr,
        to_addr: email.toAddr,
        subject: email.subject,
        body: email.body,
        html_body: email.htmlBody,
        date: email.date,
        input_dir: inputDir,
        attachment_filenames: attachmentFilenames,
        sender_user_id: senderUserId,
      });
      const ref = `Email del ${formatEmailDate(email.date)} · ${senderEmail(email.fromAddr)} · ${email.subject}`;
      const task_id = await queue.enqueueTask(KIND_LLM, ref, email.uid, undefined, payload);
      logger.info(`Task ${task_id} accodato per [UID ${email.uid}]`);

      // Azioni UI con trigger "email"
      const actions = await queue.getActions('email', true);
      for (const action of actions) {
        const actPayload = JSON.stringify({
          action_id: action.id,
          event: {
            email_uid: email.uid,
            from: email.fromAddr,
            subject: email.subject,
            body: email.body.slice(0, 3000),
            input_dir: inputDir,
          },
        });
        await queue.enqueueTask('action', `Azione: ${action.name} · Email ${email.uid}`, email.uid, undefined, actPayload);
      }
    }

    logger.info(`Done [UID ${email.uid}] — task in coda`);
  }
}

export const IMAP = new ImapModule();
