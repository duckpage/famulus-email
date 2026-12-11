// Replies by SMTP from the same mailbox.
import * as nodemailer from 'nodemailer';
import { BaseModule, logger } from '@duckpage/famulus';
import { parseMailConfig } from './config';

export interface ReplyAttachment {
  filename: string;
  path?: string;
  content?: Buffer;
}

export class MailerModule extends BaseModule {
  name = 'mailer';
  description = 'Sends replies by SMTP from the same mailbox';

  private _transport: nodemailer.Transporter | null = null;
  private _fromAddr = '';

  isAvailable(config: any): boolean {
    return !!parseMailConfig(config)?.smtpHost;
  }

  async setup(config: any): Promise<void> {
    const mail = parseMailConfig(config);
    if (!mail?.smtpHost) return;
    this._transport = nodemailer.createTransport({
      host: mail.smtpHost,
      port: mail.smtpPort || 587,
      secure: mail.smtpSecure ?? mail.smtpPort === 465,
      auth: { user: mail.username, pass: mail.password },
    });
    this._fromAddr = mail.username;
    logger.info(`mailer: attivo (SMTP ${mail.smtpHost}:${mail.smtpPort || 587})`);
  }

  get available(): boolean {
    return !!this._transport;
  }

  /** Risponde a un'email nello stesso thread. */
  async sendReply(
    originalEmail: { fromAddr: string; messageId?: string | null; subject?: string },
    text: string,
    attachments: ReplyAttachment[] = [],
  ): Promise<void> {
    if (!this._transport) {
      logger.warning('mailer: SMTP non configurato (mail.smtp_host mancante), risposta non inviata');
      return;
    }
    const subject = originalEmail.subject?.match(/^re:/i) ? originalEmail.subject : `Re: ${originalEmail.subject || ''}`;
    await this._transport.sendMail({
      from: this._fromAddr,
      to: originalEmail.fromAddr,
      subject,
      text,
      inReplyTo: originalEmail.messageId || undefined,
      references: originalEmail.messageId || undefined,
      attachments: attachments.map((a) => ({ filename: a.filename, path: a.path, content: a.content })),
    });
    logger.info(`mailer: risposta inviata a ${originalEmail.fromAddr}`);
  }
}

export const MAILER = new MailerModule();
