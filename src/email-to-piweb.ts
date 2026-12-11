// Base for "email -> PI Web project and session" modules: a project implements only its domain logic (the abstract hooks below).
import * as fs from 'fs';
import * as path from 'path';
import { BaseModule, logger, scaffoldSkillsToProject, PiWebProjectClient, loadPiWebProjectConfig } from '@duckpage/famulus';
import type { SkillInfo, PiWebProjectClientConfig } from '@duckpage/famulus';
import { EmailStatus } from './store';
import type { EmailPipelineContext } from './types';

export type { SkillInfo };
export type EmailToPiWebConfig = PiWebProjectClientConfig;

export function slugify(s: string, max = 48): string {
  return (s || 'soggetto')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max) || 'soggetto';
}

// Estrae l'indirizzo da un header "Nome <indirizzo>" (o l'header intero se non nel formato atteso).
export function senderAddr(fromAddr: string): string {
  const m = (fromAddr || '').match(/<([^>]+)>/);
  return (m ? m[1] : fromAddr || '').trim().toLowerCase();
}

// Estrae il nome visualizzato da un header "Nome <indirizzo>" (stringa vuota se assente).
export function senderDisplayName(fromAddr: string): string {
  const m = (fromAddr || '').match(/^(.*?)\s*<([^>]*)>$/);
  return (m ? m[1] : '').replace(/^"|"$/g, '').trim();
}

export abstract class EmailToPiWebModule extends BaseModule {
  protected _piweb: PiWebProjectClient | null = null;

  // Takes every email that reaches it in the pipeline (after @duckpage/famulus-odoo, priority 10).
  hooks = { 'email.received': (ctx: any) => this.onEmail(ctx) };

  /** Chiave della sezione di config (extra.<key>): url/projects_root/local_root/enabled/api_timeout_ms. */
  protected configKey(): string {
    return 'piweb';
  }

  async setup(config: any): Promise<void> {
    const cfg = loadPiWebProjectConfig(config, this.configKey(), this.name);
    if (!cfg) return;
    this._piweb = new PiWebProjectClient(cfg, this.name);
    logger.info(`${this.name}: attivo (PI Web ${cfg.url})`);
  }

  /** Directory delle skill del fork da scaffoldare nel progetto (default: env SKILLS_DIR, coerente con src/utils/skills.ts). */
  protected skillsDir(): string {
    return process.env.SKILLS_DIR || '/app/skills';
  }

  /** Contenuto di email.md: generico (metadati + testo + allegati), override-abile se un fork vuole un formato diverso. */
  protected buildEmailMd(email: any): string {
    const lines = [
      `# Email`,
      ``,
      `- **Da**: ${email.fromAddr || ''}`,
      `- **A**: ${email.toAddr || ''}`,
      `- **Oggetto**: ${email.subject || ''}`,
      `- **Data**: ${email.date || ''}`,
      `- **UID**: ${email.uid}`,
      ``,
      `## Testo`,
      ``,
      email.body || '(nessun testo)',
      ``,
    ];
    if (email.attachments?.length) {
      lines.push(`## Allegati`, ``);
      for (const a of email.attachments) {
        lines.push(`- \`${a.filename}\` (${a.size} byte)`);
      }
      lines.push(``, `I file sono in \`attachments/\`.`);
    }
    return lines.join('\n');
  }

  /** Nome del cliente per raggruppare il progetto (lookup CRM, dominio, ecc.: a carico del fork). */
  protected abstract resolveClientName(ctx: EmailPipelineContext, email: any): Promise<string>;

  /** Contenuto di AGENTS.md (istruzioni di dominio per l'agente): a carico del fork. */
  protected abstract buildAgentsMd(clientName: string, skills: SkillInfo[]): string;

  /** Prompt iniziale della sessione: a carico del fork. Anteporre un identificativo leggibile aiuta il titolo auto-generato da PI Web. */
  protected abstract initialPromptText(emailSlug: string, email: any, clientName: string): string;

  /** Punto di estensione opzionale per scrivere file extra di progetto (es. tool CLI custom). No-op di default. */
  protected async extraProjectFiles(clientDir: string): Promise<void> {
    // no-op: i fork che servono tool extra (es. client Odoo per lo script AI) sovrascrivono questo hook
  }

  /** Hook opzionale dopo la sessione (Odoo, risposta email, ecc.): no-op di default. */
  protected async afterSession(ctx: EmailPipelineContext, emailDir: string, clientName: string, responseText: string): Promise<void> {
    // no-op: i fork che servono logica di dominio deterministica post-sessione sovrascrivono questo hook
  }

  async onEmail(ctx: EmailPipelineContext): Promise<void> {
    if (!this._piweb || ctx.handled) return;
    const piweb = this._piweb;
    const email = ctx.email as any;

    // Mai una sessione sopra una gia' attiva (hardware condiviso).
    if (await piweb.isAnyBusy()) {
      ctx.deferred = true;
      ctx.handlerName = this.name;
      ctx.note = 'PI Web occupato';
      if (ctx.store) await ctx.store.updateStatus(email.uid, EmailStatus.PENDING);
      return;
    }

    const clientName = await this.resolveClientName(ctx, email);
    const clientSlug = slugify(clientName, 64);
    const clientDir = path.join(piweb.config.localRoot, clientSlug);
    const pwClientPath = path.join(piweb.config.projectsRoot, clientSlug);

    const stamp = (email.date ? new Date(email.date) : new Date())
      .toISOString()
      .replace(/[-:]/g, '')
      .slice(0, 15);
    const emailSlug = `email-${stamp}-${email.uid}-${slugify(email.subject)}`;
    const emailDir = path.join(clientDir, emailSlug);

    try {
      // 1) risorse condivise di progetto (una volta per cliente, sovrascritte a ogni email: idempotenti)
      const skills = scaffoldSkillsToProject(this.skillsDir(), clientDir);
      fs.writeFileSync(path.join(clientDir, 'AGENTS.md'), this.buildAgentsMd(clientName, skills));
      await this.extraProjectFiles(clientDir);

      // 2) risorse specifiche dell'email, in una sottocartella del progetto cliente
      fs.mkdirSync(path.join(emailDir, 'attachments'), { recursive: true });
      for (const f of fs.readdirSync(ctx.inputDir)) {
        const src = path.join(ctx.inputDir, f);
        if (fs.statSync(src).isFile()) {
          fs.copyFileSync(src, path.join(emailDir, 'attachments', f));
        }
      }
      fs.writeFileSync(path.join(emailDir, 'email.md'), this.buildEmailMd(email));

      // 3) registra (o riusa) il progetto cliente su PI Web, marca il workspace trusted
      const projectId = await piweb.findOrCreateProject(pwClientPath, clientName);
      await piweb.trustMainWorkspace(projectId);

      // 4) sessione dedicata per l'email, con heartbeat sul DB: una sessione lenta ma viva non deve mai scadere per timeout, solo un processo morto deve farlo.
      const heartbeat = setInterval(() => { ctx.store?.markProcessing(email.uid).catch(() => {}); }, 3 * 60 * 1000);
      try {
        const responseText = await piweb.runSession(pwClientPath, this.initialPromptText(emailSlug, email, clientName));
        await this.afterSession(ctx, emailDir, clientName, responseText);
      } finally {
        clearInterval(heartbeat);
      }

      ctx.handled = true;
      ctx.handlerName = this.name;
      ctx.note = `progetto PI Web ${clientSlug}/${emailSlug}, sessione completata`;
      logger.info(`${this.name}: email UID ${email.uid} -> ${ctx.note}`);
    } catch (exc: any) {
      // Non segnare handled: la pipeline interna di FamulusAgent riprende l'email.
      logger.error(`${this.name}: errore su email UID ${email.uid}: ${exc?.message}`);
      throw exc;
    }
  }
}
