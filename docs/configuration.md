# Configuration

```yaml
mail:
  host: "imap.example.com"
  port: 993
  username: "agent@example.com"
  password: ""                 # better: MAIL_PASSWORD
  folder: "INBOX"
  ssl_verify: true
  ignore_senders: []           # addresses, "@domain" or "user@" prefixes (or MAIL_IGNORE_SENDERS)
  smtp_host: ""                # empty: no replies
  smtp_port: 587
  smtp_secure: false

email_assistant:
  enabled: true
```

Environment overrides: `MAIL_HOST`, `MAIL_PORT`, `MAIL_USERNAME`, `MAIL_PASSWORD`, `MAIL_IGNORE_SENDERS`,
`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`.

The module stays off while `mail.host` is empty. The email state and the assistant need the core's database
(`processing:`).

## Network

The module opens only the connections of its section, while `mail.host` is set: IMAP to `mail.host` to read the
mailbox, and SMTP to `mail.smtp_host` to reply (none when `smtp_host` is empty).
