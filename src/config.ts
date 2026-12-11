// The `mail:` config section, parsed; MAIL_* and SMTP_* environment variables override it.
export interface MailConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  folder: string;
  sslVerify: boolean;
  /** Exact address, "@domain" or "user@" prefix. */
  ignoreSenders: string[];
  /** Replies go out from the same mailbox; SMTP host and port may differ from IMAP. */
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
}

export function rawMailSection(config: any): any {
  return config?.extra?.mail ?? config?.mail;
}

export function parseMailConfig(config: any): MailConfig | null {
  const raw = rawMailSection(config);
  if (!raw || typeof raw !== 'object') return null;
  const env = process.env;
  const list = (v: any) => (Array.isArray(v) ? v : String(v || '').split(',')).map((s: any) => String(s).trim()).filter(Boolean);
  return {
    host: env.MAIL_HOST || raw.host || '',
    port: parseInt(env.MAIL_PORT || raw.port || 993, 10),
    username: env.MAIL_USERNAME || raw.username || '',
    password: env.MAIL_PASSWORD || raw.password || '',
    folder: raw.folder || 'INBOX',
    sslVerify: raw.ssl_verify !== false,
    ignoreSenders: list(env.MAIL_IGNORE_SENDERS ?? raw.ignore_senders),
    smtpHost: env.SMTP_HOST || raw.smtp_host || undefined,
    smtpPort: env.SMTP_PORT || raw.smtp_port ? parseInt(env.SMTP_PORT || raw.smtp_port, 10) : undefined,
    smtpSecure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : raw.smtp_secure,
  };
}
