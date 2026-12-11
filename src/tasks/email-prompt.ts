// Boilerplate comune ai task 'llm' su email: parsing payload, prompt con allegati, chiamata AI.
import { attachmentSection } from '@duckpage/famulus';

export interface EmailTaskPayload {
  email_uid?: number;
  subject?: string;
  from_addr?: string;
  body?: string;
  input_dir?: string;
  attachment_filenames?: string[];
  [key: string]: any;
}

// Prompt comune: istruzioni + oggetto/mittente/corpo + sezione allegati.
export function buildEmailPrompt(instructions: string, payload: EmailTaskPayload): string {
  return [
    instructions,
    '',
    `Oggetto: ${payload.subject || '(nessuno)'}`,
    `Da: ${payload.from_addr || '(sconosciuto)'}`,
    '',
    payload.body || '(corpo vuoto)',
    attachmentSection(payload.attachment_filenames, payload.input_dir),
  ].join('\n');
}

// Esegue il prompt con cwd sugli allegati, cosi' il modello puo' leggerli con gli strumenti.
export async function analyzeEmail(agent: any, instructions: string, payload: EmailTaskPayload) {
  return agent.ai.analyze(buildEmailPrompt(instructions, payload), { cwd: payload.input_dir });
}
