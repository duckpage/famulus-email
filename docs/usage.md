# Usage

`@duckpage/famulus-email` gives a Famulus agent a mailbox: it reads the emails, opens an agent session for each, and replies
from the same mailbox.

## What it adds

- **`imap`**: fetches new emails, saves the attachments, keeps each email's state in its own table
  (`processed_emails`: failed ones are retried, up to 5 times) and runs the **`email.received` pipeline**;
  an email nobody takes becomes an `llm` task (the fallback task `email_llm` summarises it) plus the Web UI actions
  with the `email` trigger;
- **`mailer`**: replies by SMTP, in the same thread;
- **`email_assistant`**: the default handler: one PI Web project per sender, one session per email, the reply
  from `RISPOSTA.md` and the files in `output/`. Turn it off with `email_assistant.enabled: false` when a project
  brings its own;
- **`EmailToPiWebModule`**: the base class for your own email module: implement `resolveClientName`,
  `buildAgentsMd`, `initialPromptText`, and optionally `extraProjectFiles` and `afterSession`.

With [`@duckpage/famulus-odoo`](https://github.com/duckpage/famulus-odoo) the sender's Odoo user is resolved before the
handlers run (`ctx.senderUserId`).

## Joining the pipeline

Any module can take emails with a hook:

```ts
hooks = {
  'email.received': async (ctx: EmailPipelineContext) => {
    if (!ctx.email.subject.startsWith('[order]')) return;
    // ... work on ctx.email and ctx.inputDir
    ctx.handled = true;          // or ctx.deferred = true to retry at the next poll
    ctx.handlerName = this.name;
  },
};
```

Hooks run by priority (`{ priority, handler }`, lower first, default 100), then load order; the first that sets
`handled` or `deferred` stops the pipeline. A module with an `onEmail(ctx)` method (the old API) still works.
