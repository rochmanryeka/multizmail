import crypto from 'node:crypto';
import fs from 'node:fs';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { sanitizeMimeType, stripHeaderCrlf, type EmailAddress } from '@multibiz/shared';

export interface OutboundAttachmentInput {
  id: string;
  filename: string;
  mimeType: string;
  absPath: string;
}

export interface BuildOutboundEmailInput {
  senderDomain: string;
  from: EmailAddress;
  replyTo?: string | null;
  to: EmailAddress[];
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
  inReplyTo?: string | null;
  references?: string[];
  attachments?: OutboundAttachmentInput[];
  date?: Date;
}

export interface BuiltOutboundEmail {
  messageId: string;
  fromFormatted: string;
  from: EmailAddress;
  replyTo?: string;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  text: string;
  html: string;
  inReplyTo?: string;
  references: string[];
  attachments: Array<{
    filename: string;
    contentType: string;
    content: Buffer;
  }>;
  rawEml: Buffer;
  sentAt: string;
}

export function formatEmailAddress(addr: EmailAddress): string {
  const cleanAddr = addr.address.trim();
  if (!addr.name || !addr.name.trim()) {
    return cleanAddr;
  }
  const safeName = addr.name.trim().replace(/[\\"\r\n]/g, '');
  return safeName ? `"${safeName}" <${cleanAddr}>` : cleanAddr;
}

export function htmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeReplySubject(subject: string, isReply: boolean): string {
  const trimmed = stripHeaderCrlf(subject) || '(No Subject)';
  if (!isReply) return trimmed;
  if (/^re:\s*/i.test(trimmed)) {
    return trimmed.replace(/^(re:\s*)+/i, 'Re: ');
  }
  return `Re: ${trimmed}`;
}

export async function buildOutboundEmail(
  input: BuildOutboundEmailInput,
): Promise<BuiltOutboundEmail> {
  const date = input.date ?? new Date();
  const messageId = `<${crypto.randomUUID()}@${input.senderDomain.toLowerCase()}>`;
  const fromFormatted = formatEmailAddress(input.from);

  const html =
    input.bodyHtml.trim() ||
    `<div>${input.bodyText
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>')}</div>`;

  const text = input.bodyText.trim() || htmlToPlainText(html) || ' ';

  const cc = input.cc ?? [];
  const bcc = input.bcc ?? [];
  const references = [...new Set((input.references ?? []).map(stripHeaderCrlf).filter(Boolean))];
  const inReplyTo = input.inReplyTo ? stripHeaderCrlf(input.inReplyTo) || undefined : undefined;
  if (inReplyTo && !references.includes(inReplyTo)) {
    references.push(inReplyTo);
  }

  const subject = normalizeReplySubject(input.subject, Boolean(inReplyTo));

  const attachments = (input.attachments ?? []).map((att) => ({
    filename: att.filename,
    contentType: sanitizeMimeType(att.mimeType),
    content: fs.readFileSync(att.absPath),
  }));

  const composer = new MailComposer({
    from: fromFormatted,
    replyTo: input.replyTo ?? undefined,
    to: input.to.map(formatEmailAddress),
    cc: cc.length > 0 ? cc.map(formatEmailAddress) : undefined,
    bcc: bcc.length > 0 ? bcc.map(formatEmailAddress) : undefined,
    subject,
    text,
    html,
    messageId,
    date,
    inReplyTo,
    references: references.length > 0 ? references.join(' ') : undefined,
    attachments: attachments.map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      content: a.content,
    })),
  });

  const rawEml = await new Promise<Buffer>((resolve, reject) => {
    composer.compile().build((err, message) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(message);
    });
  });

  return {
    messageId,
    fromFormatted,
    from: input.from,
    replyTo: input.replyTo ?? undefined,
    to: input.to,
    cc,
    bcc,
    subject,
    text,
    html,
    inReplyTo,
    references,
    attachments,
    rawEml,
    sentAt: date.toISOString(),
  };
}
