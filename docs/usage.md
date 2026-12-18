# Usage

`@duckpage/famulus-email` gives a Famulus agent a mailbox: it reads the emails, runs the agent on each, and replies
from the same mailbox.

## What it adds

- **`imap`**: fetches new emails, saves the attachments, keeps each email's state in its own table
  (`processed_emails` in the agent's database: failed ones are retried, up to 5 times) and runs the **`email.received` pipeline**;
  an email no module takes is recorded as skipped;
- **`mailer`**: replies by SMTP, in the same thread;
- **`email_assistant`**: the default handler (below). Turn it off with `email_assistant.enabled: false` when a
  project brings its own;
- **`EmailRunModule`**: the base class for your own email module: implement `resolveClientName`,
  `buildAgentsMd`, `initialPromptText`, and optionally `workspaceKey`, `extraProjectFiles` and `afterRun`.

## The email assistant

Each email becomes a [run](https://github.com/duckpage/famulus/blob/main/docs/modules.md#runs) of the core:

1. the **workspace** is the sender's (`email:<address>`, named after the sender), with an `AGENTS.md`; the email goes
   in its own folder, `email-<date>-<uid>-<subject>/`, with `email.md`, `attachments/` and `email.json` (what the
   reply needs);
2. the **thread is the conversation**: an email whose `In-Reply-To` or `References` names an earlier message of the
   workspace continues that conversation, so the agent starts from its summary and earlier emails instead of from
   zero; any other email starts a new one;
3. the core queues the run (one at a time on a local model), with the sender as requester (`email:<address>`) on
   the owner's behalf; `RISPOSTA.md` is the run's answer, so the workspace's `history.md` and the conversation's
   summary record the reply itself;
4. when the run is done, the reply leaves in the same thread: `RISPOSTA.md` of the email's folder (or the agent's
   answer) and the files in `output/`, as HTML made from its Markdown with a plain-text version, once approved by the owner when `mail.approve_replies` is on. This happens
   also when the run finishes after a restart. A run that fails marks the email failed, and it is retried at a later
   poll (up to 5 times).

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
