import {
  sanitizeMimeType,
  stripHeaderCrlf,
  validateSafeHttpsUrl,
  type CustomHttpPayloadFormat,
  type EmailAddress,
} from '@multibiz/shared';
import { encodeBytesToBase64 } from './blobs.js';
import type { DecryptedCloudProviderConfig } from './types.js';

export interface CloudOutboundAttachment {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface CloudOutboundEmail {
  messageId: string;
  from: EmailAddress;
  replyTo?: string;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  subject: string;
  html: string;
  text: string;
  inReplyTo?: string;
  references: string[];
  attachments: CloudOutboundAttachment[];
  sentAt: string;
}

export function formatAddr(addr: EmailAddress): string {
  const clean = addr.address.trim();
  if (!addr.name?.trim()) return clean;
  const safeName = addr.name.trim().replace(/[\\"\r\n]/g, '');
  return safeName ? `"${safeName}" <${clean}>` : clean;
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

function buildCustomHeaders(email: CloudOutboundEmail): Record<string, string> {
  const headers: Record<string, string> = {
    'Message-ID': stripHeaderCrlf(email.messageId),
  };
  if (email.inReplyTo) headers['In-Reply-To'] = stripHeaderCrlf(email.inReplyTo);
  if (email.references.length > 0) {
    const cleanRefs = email.references.map(stripHeaderCrlf).filter(Boolean);
    if (cleanRefs.length > 0) headers['References'] = cleanRefs.join(' ');
  }
  return headers;
}

function buildBrevoPayload(email: CloudOutboundEmail): Record<string, unknown> {
  const cleanName = (n?: string) => (n ? stripHeaderCrlf(n) || undefined : undefined);
  const payload: Record<string, unknown> = {
    sender: {
      email: email.from.address,
      name: cleanName(email.from.name) || email.from.address,
    },
    to: email.to.map((r) => ({ email: r.address, name: cleanName(r.name) })),
    subject: email.subject,
    htmlContent: email.html,
    textContent: email.text,
    headers: buildCustomHeaders(email),
  };
  if (email.replyTo) payload.replyTo = { email: stripHeaderCrlf(email.replyTo) };
  if (email.cc.length > 0) payload.cc = email.cc.map((r) => ({ email: r.address, name: cleanName(r.name) }));
  if (email.bcc.length > 0) payload.bcc = email.bcc.map((r) => ({ email: r.address, name: cleanName(r.name) }));
  if (email.attachments.length > 0) {
    payload.attachment = email.attachments.map((a) => ({
      name: a.filename,
      content: encodeBytesToBase64(a.bytes),
    }));
  }
  return payload;
}

function buildSmtp2goPayload(
  email: CloudOutboundEmail,
  apiKey?: string,
): Record<string, unknown> {
  const customHeaders = Object.entries(buildCustomHeaders(email)).map(([header, value]) => ({
    header,
    value,
  }));
  if (email.replyTo) {
    customHeaders.push({ header: 'Reply-To', value: stripHeaderCrlf(email.replyTo) });
  }

  const payload: Record<string, unknown> = {
    sender: formatAddr(email.from),
    to: email.to.map(formatAddr),
    subject: email.subject,
    html_body: email.html,
    text_body: email.text,
    custom_headers: customHeaders,
  };
  if (apiKey) payload.api_key = apiKey;
  if (email.cc.length > 0) payload.cc = email.cc.map(formatAddr);
  if (email.bcc.length > 0) payload.bcc = email.bcc.map(formatAddr);
  if (email.attachments.length > 0) {
    payload.attachments = email.attachments.map((a) => ({
      filename: a.filename,
      fileblob: encodeBytesToBase64(a.bytes),
      mimetype: sanitizeMimeType(a.mimeType),
    }));
  }
  return payload;
}

function buildResendPayload(email: CloudOutboundEmail): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    from: formatAddr(email.from),
    to: email.to.map(formatAddr),
    subject: email.subject,
    html: email.html,
    text: email.text,
    headers: buildCustomHeaders(email),
  };
  if (email.replyTo) payload.reply_to = email.replyTo;
  if (email.cc.length > 0) payload.cc = email.cc.map(formatAddr);
  if (email.bcc.length > 0) payload.bcc = email.bcc.map(formatAddr);
  if (email.attachments.length > 0) {
    payload.attachments = email.attachments.map((a) => ({
      filename: a.filename,
      content: encodeBytesToBase64(a.bytes),
    }));
  }
  return payload;
}

function buildStandardPayload(email: CloudOutboundEmail): Record<string, unknown> {
  return {
    from: email.from,
    fromFormatted: formatAddr(email.from),
    replyTo: email.replyTo ?? null,
    to: email.to,
    cc: email.cc,
    bcc: email.bcc,
    subject: email.subject,
    html: email.html,
    text: email.text,
    headers: buildCustomHeaders(email),
    attachments: email.attachments.map((a) => ({
      filename: a.filename,
      mimeType: sanitizeMimeType(a.mimeType),
      contentBase64: encodeBytesToBase64(a.bytes),
    })),
  };
}

function buildPayloadForFormat(
  format: CustomHttpPayloadFormat,
  email: CloudOutboundEmail,
): Record<string, unknown> {
  switch (format) {
    case 'brevo':
      return buildBrevoPayload(email);
    case 'smtp2go':
      return buildSmtp2goPayload(email);
    case 'resend':
      return buildResendPayload(email);
    case 'standard':
    default:
      return buildStandardPayload(email);
  }
}

const OUTBOUND_FETCH_TIMEOUT_MS = 15_000;

export async function dispatchCloudOutbound(
  config: DecryptedCloudProviderConfig,
  email: CloudOutboundEmail,
  fetchImpl: typeof fetch = fetch,
): Promise<{ providerMessageId: string }> {
  if (config.providerType === 'smtp') {
    throw new Error(
      'Raw SMTP sockets are not supported on Cloudflare Workers Free Tier. Please select Brevo API, SMTP2GO API, Resend API, or Custom HTTP Relay API.',
    );
  }

  if (config.providerType === 'brevo') {
    const res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': config.apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify(buildBrevoPayload(email)),
      signal: AbortSignal.timeout(OUTBOUND_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`Brevo API error (${res.status}): ${(await res.text()).slice(0, 300)}`);
    }
    const json = (await res.json()) as { messageId?: string };
    return { providerMessageId: json.messageId || email.messageId };
  }

  if (config.providerType === 'smtp2go') {
    const res = await fetchImpl('https://api.smtp2go.com/v3/email/send', {
      method: 'POST',
      headers: {
        'X-Smtp2go-Api-Key': config.apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify(buildSmtp2goPayload(email)),
      signal: AbortSignal.timeout(OUTBOUND_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`SMTP2GO API error (${res.status}): ${(await res.text()).slice(0, 300)}`);
    }
    const json = (await res.json()) as { data?: { email_id?: string; error?: string } };
    if (json.data?.error) {
      throw new Error(`SMTP2GO error: ${json.data.error}`);
    }
    return { providerMessageId: json.data?.email_id || email.messageId };
  }

  if (config.providerType === 'resend') {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(buildResendPayload(email)),
      signal: AbortSignal.timeout(OUTBOUND_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`Resend API error (${res.status}): ${(await res.text()).slice(0, 300)}`);
    }
    const json = (await res.json()) as { id?: string };
    return { providerMessageId: json.id || email.messageId };
  }

  // Custom HTTP Relay API — re-validate HTTPS + SSRF protections before dispatch
  const safeCheck = validateSafeHttpsUrl(config.endpointUrl);
  if (!safeCheck.ok) {
    throw new Error(`Blocked Custom HTTP Relay URL: ${safeCheck.reason}`);
  }
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    [config.authHeaderName]: `${config.authHeaderPrefix}${config.apiKey}`,
  };
  const res = await fetchImpl(safeCheck.url.toString(), {
    method: 'POST',
    headers,
    body: JSON.stringify(buildPayloadForFormat(config.payloadFormat, email)),
    redirect: 'manual',
    signal: AbortSignal.timeout(OUTBOUND_FETCH_TIMEOUT_MS),
  });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`Blocked unexpected HTTP redirect (${res.status}) from Custom HTTP Relay`);
  }
  if (!res.ok) {
    throw new Error(`Custom HTTP Relay error (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  let providerMessageId = email.messageId;
  try {
    const json = (await res.json()) as { id?: string; messageId?: string; data?: { email_id?: string } };
    providerMessageId = json.id || json.messageId || json.data?.email_id || email.messageId;
  } catch {
    // Non-JSON 2xx response is fine
  }
  return { providerMessageId };
}

export async function verifyCloudProvider(
  config: DecryptedCloudProviderConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  if (config.providerType === 'smtp') {
    throw new Error(
      'Raw SMTP is only supported in Local mode. Switch to Brevo API, SMTP2GO API, Resend API, or Custom HTTP Relay for Cloudflare Cloud.',
    );
  }

  if (config.providerType === 'brevo') {
    const res = await fetchImpl('https://api.brevo.com/v3/account', {
      headers: { 'api-key': config.apiKey },
      signal: AbortSignal.timeout(OUTBOUND_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Brevo API verification failed (HTTP ${res.status})`);
    return { ok: true, message: 'Brevo API key verified' };
  }

  if (config.providerType === 'smtp2go') {
    const res = await fetchImpl('https://api.smtp2go.com/v3/stats/email_summary', {
      method: 'POST',
      headers: {
        'X-Smtp2go-Api-Key': config.apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(OUTBOUND_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`SMTP2GO API verification failed (HTTP ${res.status})`);
    return { ok: true, message: 'SMTP2GO API key verified' };
  }

  if (config.providerType === 'resend') {
    const res = await fetchImpl('https://api.resend.com/domains', {
      headers: { Authorization: `Bearer ${config.apiKey}` },
      signal: AbortSignal.timeout(OUTBOUND_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Resend API verification failed (HTTP ${res.status})`);
    return { ok: true, message: 'Resend API key verified' };
  }

  // Custom HTTP: verify endpoint is a valid public HTTPS URL (no SSRF / plaintext HTTP)
  const safeCheck = validateSafeHttpsUrl(config.endpointUrl);
  if (!safeCheck.ok) {
    throw new Error(safeCheck.reason);
  }
  return {
    ok: true,
    message: `Custom HTTP Relay configured (${safeCheck.url.host}). Enter a test email to send a live test.`,
  };
}
