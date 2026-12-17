import { sanitizeMimeType } from '@multibiz/shared';
import { formatEmailAddress, type BuiltOutboundEmail } from '../mime-builder.js';
import type { ProviderSendResult, Smtp2goProviderConfig } from './types.js';

export async function sendViaSmtp2go(
  config: Smtp2goProviderConfig,
  email: BuiltOutboundEmail,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderSendResult> {
  const customHeaders: Array<{ header: string; value: string }> = [
    { header: 'Message-ID', value: email.messageId },
  ];
  if (email.inReplyTo) customHeaders.push({ header: 'In-Reply-To', value: email.inReplyTo });
  if (email.references.length > 0) {
    customHeaders.push({ header: 'References', value: email.references.join(' ') });
  }
  if (email.replyTo) customHeaders.push({ header: 'Reply-To', value: email.replyTo });

  const payload: Record<string, unknown> = {
    sender: email.fromFormatted,
    to: email.to.map(formatEmailAddress),
    subject: email.subject,
    html_body: email.html,
    text_body: email.text,
    custom_headers: customHeaders,
  };
  if (email.cc.length > 0) payload.cc = email.cc.map(formatEmailAddress);
  if (email.bcc.length > 0) payload.bcc = email.bcc.map(formatEmailAddress);
  if (email.attachments.length > 0) {
    payload.attachments = email.attachments.map((a) => ({
      filename: a.filename,
      fileblob: a.content.toString('base64'),
      mimetype: sanitizeMimeType(a.contentType),
    }));
  }

  const res = await fetchImpl('https://api.smtp2go.com/v3/email/send', {
    method: 'POST',
    headers: {
      'X-Smtp2go-Api-Key': config.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`SMTP2GO API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as { data?: { email_id?: string; error?: string } };
  if (data.data?.error) {
    throw new Error(`SMTP2GO error: ${data.data.error}`);
  }
  return { providerMessageId: data.data?.email_id || email.messageId };
}

export async function verifySmtp2go(
  config: Smtp2goProviderConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  const res = await fetchImpl('https://api.smtp2go.com/v3/stats/email_summary', {
    method: 'POST',
    headers: {
      'X-Smtp2go-Api-Key': config.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`SMTP2GO verification failed (HTTP ${res.status})`);
  }
  return { ok: true, message: 'SMTP2GO API key verified' };
}
