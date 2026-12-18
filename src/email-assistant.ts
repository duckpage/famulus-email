// Default email assistant (email -> run in the sender's workspace -> reply); a project disables it with email_assistant.enabled: false.
import * as fs from 'fs';
import * as path from 'path';
import { EmailRunModule, senderAddr, senderDisplayName, type AfterRunOutcome, type EmailMeta, type SkillInfo } from './email-runs';
import { parseMailConfig } from './config';
import { EmailStatus } from './store';
import { renderSkillMap, logger } from '@duckpage/famulus';
import type { ModuleConfigSection, Run } from '@duckpage/famulus';
import type { EmailPipelineContext } from './types';

export class EmailAssistantModule extends EmailRunModule {
  name = 'email_assistant';
  description = 'Runs the agent on each email, in a workspace per sender with the thread as a conversation, and replies by email';
  requiredConfig = ['processing'];
  dependsOn = ['imap'];

  configSection: ModuleConfigSection = {
    section: 'email_assistant',
    title: 'Email assistant',
    description: 'The default assistant: the agent works on each email and replies. A project with its own turns it off.',
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: { enabled: { type: 'boolean', title: 'Enabled', default: true } },
    },
  };

  private language = '';

  isAvailable(config: any): boolean {
    if (config.extra?.email_assistant?.enabled === false) return false;
    return super.isAvailable(config);
  }

  /** mail.approve_replies: a reply goes out only once the owner approves it. */
  private approveReplies = false;

  async setup(config: any, ctx?: any): Promise<void> {
    this.language = String(config.ai?.language || '').trim();
    this.approveReplies = parseMailConfig(config)?.approveReplies === true;
    await super.setup(config, ctx);
  }

  protected async resolveClientName(_ctx: EmailPipelineContext, email: any): Promise<string> {
    const addr = senderAddr(email.fromAddr);
    return senderDisplayName(email.fromAddr) || addr || 'client';
  }

  protected buildAgentsMd(clientName: string, skills: SkillInfo[]): string {
    const skillMap = renderSkillMap(skills);
    const language = this.language
      ? `Always reply in ${this.language}.`
      : 'Reply in the language the email is written in.';
    return `# Agent instructions — workspace of: ${clientName}

Each email from this client is in an \`email-*/\` subfolder (named in the
prompt), with \`email.md\` (text and metadata) and any attachments in
\`attachments/\`. Work ONLY on the subfolder named in the current prompt.

## Goal
This is the default behaviour: answer the request in the email.
Write the reply text in \`RISPOSTA.md\` and any file to attach to the reply in
\`output/\`. Customize this section (and this file) for your use case.

${skillMap}
${language}
`;
  }

  protected initialPromptText(emailSlug: string, email: any, clientName: string): string {
    const heading = `Email #${email.uid} · ${clientName} · ${email.subject || 'no subject'}`;
    return `${heading}: read AGENTS.md and handle the email in \`${emailSlug}/email.md\` (attachments in \`${emailSlug}/attachments/\`, reply in \`${emailSlug}/RISPOSTA.md\`, files to attach in \`${emailSlug}/output/\`).`;
  }

  protected answerFile(emailSlug: string): string {
    return `${emailSlug}/RISPOSTA.md`;
  }

  // The reply: RISPOSTA.md (or the run's answer) and the files in output/, in the thread of the email; with
  // mail.approve_replies, only once the owner approves it.
  protected async afterRun(run: Run, emailDir: string, email: EmailMeta): Promise<AfterRunOutcome | void> {
    const mailer = this.moduleCtx?.modules.get('mailer') as any;
    if (!mailer?.available) return; // SMTP not configured: no reply

    const replyPath = path.join(emailDir, 'RISPOSTA.md');
    const text = fs.existsSync(replyPath) ? fs.readFileSync(replyPath, 'utf8') : run.answer;

    const outDir = path.join(emailDir, 'output');
    const attachments = fs.existsSync(outDir)
      ? fs.readdirSync(outDir)
          .filter((f) => fs.statSync(path.join(outDir, f)).isFile())
          .map((f) => ({ filename: f, path: path.join(outDir, f) }))
      : [];

    if (this.approveReplies) {
      const owner = this.moduleCtx?.owner;
      if (!owner) throw new Error('mail.approve_replies needs the core\'s owner requests (the database module)');
      // In the agent's language: the owner reads it in the chat.
      const it = /^(it\b|ital)/i.test(this.language);
      const names = attachments.map((a) => a.filename).join(', ');
      const files = attachments.length ? `\n\n${it ? 'Allegati' : 'Attachments'}: ${names}` : '';
      const detail = `${text.length > 4000 ? `${text.slice(0, 4000)}\n…` : text}${files}`;
      const subject = email.subject || (it ? 'senza oggetto' : 'no subject');
      const decision = await owner.approve(run.id, {
        key: 'reply', action: it ? `Inviare la risposta a ${email.fromAddr}: ${subject}` : `Send the reply to ${email.fromAddr}: ${subject}`, detail,
      });
      if (!decision.approved) {
        const note = `reply not sent: ${decision.status === 'answered' ? 'rejected' : decision.status}${decision.note ? ` (${decision.note})` : ''}`;
        logger.info(`${this.name}: email UID ${email.uid}: ${note} (run ${run.id})`);
        return { status: EmailStatus.SKIPPED, note };
      }
    }

    await mailer.sendReply(email, text, attachments);
    logger.info(`${this.name}: reply to email UID ${email.uid} sent (run ${run.id})`);
  }
}

export const EMAIL_ASSISTANT = new EmailAssistantModule();
