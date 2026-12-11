/** Dichiarazioni di tipo per i pacchetti senza types ufficiali. */
declare module 'mailparser' {
  export interface ParsedMailAttachment {
    filename?: string;
    contentType?: string;
    content: any;
  }
  export interface ParsedMail {
    text?: string;
    html?: any;
    subject?: string;
    messageId?: string;
    date?: Date;
    from?: { text?: string; value?: Array<{ address?: string }> };
    to?: { text?: string; value?: Array<{ address?: string }> };
    attachments?: ParsedMailAttachment[];
  }
  export function simpleParser(input?: any, options?: any): Promise<ParsedMail>;
}
