// @duckpage/famulus-email: IMAP trigger, SMTP replies, the default email assistant, and the base class for email modules.
import { IMAP } from './imap';
import { MAILER } from './mailer';
import { EMAIL_ASSISTANT } from './email-assistant';

export const MODULES = [IMAP, MAILER, EMAIL_ASSISTANT];

export { ImapModule } from './imap';
export type { ImapEmail, Attachment } from './imap';
export { MailerModule } from './mailer';
export type { ReplyAttachment } from './mailer';
export { EmailToPiWebModule, slugify, senderAddr, senderDisplayName } from './email-to-piweb';
export type { EmailToPiWebConfig } from './email-to-piweb';
export { EmailAssistantModule } from './email-assistant';
export { EmailStore, EmailStatus } from './store';
export { parseMailConfig } from './config';
export type { MailConfig } from './config';
export type { EmailPipelineContext } from './types';
export { EmailLlmTask } from './tasks/email-llm';
export { buildEmailPrompt, analyzeEmail } from './tasks/email-prompt';
