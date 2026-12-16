import { formatEmailAddress, type BuiltOutboundEmail } from '../mime-builder.js';
import type { ProviderSendResult, ResendProviderConfig } from './types.js';

export async function sendViaResend(
  config: ResendProviderConfig,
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

  const payload: Record<string, unknown> = {
    from: email.fromFormatted,
    to: email.to.map(formatEmailAddress),
    subject: email.subject,
    html: email.html,
    text: email.text,
    headers,
  };

  if (email.replyTo) payload.reply_to = email.replyTo;
  if (email.cc.length > 0) payload.cc = email.cc.map(formatEmailAddress);
  if (email.bcc.length > 0) payload.bcc = email.bcc.map(formatEmailAddress);
  if (email.attachments.length > 0) {
    payload.attachments = email.attachments.map((a) => ({
      filename: a.filename,
      content: a.content.toString('base64'),
    }));
  }

  const res = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Resend API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as { id?: string };
  return {
    providerMessageId: data.id || email.messageId,
  };
}

export async function verifyResend(
  config: ResendProviderConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  const res = await fetchImpl('https://api.resend.com/domains', {
    headers: { Authorization: `Bearer ${config.apiKey}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Resend verification failed (HTTP ${res.status})`);
  }
  return { ok: true, message: 'Resend API key verified' };
}
