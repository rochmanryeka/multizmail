import { stripHeaderCrlf } from '@multibiz/shared';
import type { BuiltOutboundEmail } from '../mime-builder.js';
import type { BrevoProviderConfig, ProviderSendResult } from './types.js';

export async function sendViaBrevo(
  config: BrevoProviderConfig,
  email: BuiltOutboundEmail,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderSendResult> {
  const headers: Record<string, string> = {
    'Message-ID': email.messageId,
  };
  if (email.inReplyTo) {
    headers['In-Reply-To'] = email.inReplyTo;
  }
  if (email.references.length > 0) {
    headers['References'] = email.references.join(' ');
  }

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
    headers,
  };

  if (email.replyTo) payload.replyTo = { email: email.replyTo };
  if (email.cc.length > 0) {
    payload.cc = email.cc.map((r) => ({ email: r.address, name: cleanName(r.name) }));
  }
  if (email.bcc.length > 0) {
    payload.bcc = email.bcc.map((r) => ({ email: r.address, name: cleanName(r.name) }));
  }
  if (email.attachments.length > 0) {
    payload.attachment = email.attachments.map((a) => ({
      name: a.filename,
      content: a.content.toString('base64'),
    }));
  }

  const res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': config.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Brevo API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as { messageId?: string };
  return {
    providerMessageId: data.messageId || email.messageId,
  };
}

export async function verifyBrevo(
  config: BrevoProviderConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  const res = await fetchImpl('https://api.brevo.com/v3/account', {
    headers: { 'api-key': config.apiKey },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Brevo verification failed (HTTP ${res.status})`);
  }
  return { ok: true, message: 'Brevo API key verified' };
}
