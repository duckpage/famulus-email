// Default email assistant (email -> PI Web session -> reply); a pack disables it with email_assistant.enabled: false.
import * as fs from 'fs';
import * as path from 'path';
import { EmailToPiWebModule, senderAddr, senderDisplayName, type SkillInfo } from './email-to-piweb';
import { renderSkillMap, logger } from '@duckpage/famulus';
import type { EmailPipelineContext } from './types';

export class EmailAssistantModule extends EmailToPiWebModule {
  name = 'email_assistant';
  description = 'Groups emails by sender into a PI Web project, runs an agent session and replies by email';
  requiredConfig = ['processing'];
  dependsOn = ['imap'];

  private language = '';

  isAvailable(config: any): boolean {
    if (config.extra?.email_assistant?.enabled === false) return false;
    return super.isAvailable(config);
  }

  async setup(config: any): Promise<void> {
    this.language = String(config.ai?.language || '').trim();
    await super.setup(config);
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
    return `# Agent instructions — client project: ${clientName}

Each email from this client is in an \`email-*/\` subfolder (named in the
session prompt), with \`email.md\` (text and metadata) and any attachments in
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

  protected async afterSession(ctx: EmailPipelineContext, emailDir: string, _clientName: string, responseText: string): Promise<void> {
    const mailer = ctx.modules.get('mailer') as any;
    if (!mailer?.available) return; // SMTP not configured: no reply

    const replyPath = path.join(emailDir, 'RISPOSTA.md');
    const text = fs.existsSync(replyPath) ? fs.readFileSync(replyPath, 'utf8') : responseText;

    const outDir = path.join(emailDir, 'output');
    const attachments = fs.existsSync(outDir)
      ? fs.readdirSync(outDir)
          .filter((f) => fs.statSync(path.join(outDir, f)).isFile())
          .map((f) => ({ filename: f, path: path.join(outDir, f) }))
      : [];

    try {
      await mailer.sendReply(ctx.email, text, attachments);
    } catch (exc: any) {
      logger.error(`${this.name}: email reply failed: ${exc?.message}`);
    }
  }
}

export const EMAIL_ASSISTANT = new EmailAssistantModule();
