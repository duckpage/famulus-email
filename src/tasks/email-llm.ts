// Fallback when the email assistant is off: text and attachments straight to the model.
import { AiTask, logger, loadSkillBody, type TaskContext } from '@duckpage/famulus';
import { analyzeEmail } from './email-prompt';

// The skill body when present (the user's SKILLS_DIR, then the modules' skills), else null.
function skillBody(name: string): string | null {
  const body = loadSkillBody(process.env.SKILLS_DIR || '/app/skills', name);
  if (!body) logger.warn(`email_llm: skill '${name}' not found, using the built-in instructions`);
  return body;
}

const FALLBACK_INSTRUCTIONS = `Sei l'assistente che legge le email in arrivo per questo agente.
Analizza il testo dell'email e gli eventuali allegati (leggili con gli strumenti a tua disposizione)
e rispondi con una sintesi di cosa contiene il messaggio.
Questo e' un comportamento di default: personalizza la skill 'email-generico' o sostituisci questo
task nel tuo fork per il tuo caso d'uso specifico.`;

export class EmailLlmTask extends AiTask {
  name = 'email_llm';
  kind = 'llm';
  trigger = 'llm';
  description = 'Fallback generico: inoltra testo email + allegati al modello, senza logica di business';
  requiredConfig = ['ai'];

  buildPrompt(_ctx: TaskContext): string {
    throw new Error('EmailLlmTask usa execute(), non buildPrompt');
  }
  handleResponse(): void {
    throw new Error('EmailLlmTask usa execute(), non handleResponse');
  }

  async execute(task: Record<string, any>, agent: any): Promise<void> {
    const payload = JSON.parse(task.payload || '{}');
    const instructions = skillBody('email-generico') || FALLBACK_INSTRUCTIONS;

    const response = await analyzeEmail(agent, instructions, payload);
    logger.info(`Email LLM [UID ${payload.email_uid}]: ${response.content.slice(0, 500)}`);
  }
}


