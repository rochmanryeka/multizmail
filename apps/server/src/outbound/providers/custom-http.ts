import dns from 'node:dns/promises';
import { isPrivateOrLocalHost, validateSafeHttpsUrl } from '@multibiz/shared';
import { formatEmailAddress, type BuiltOutboundEmail } from '../mime-builder.js';
import type { CustomHttpProviderConfig, ProviderSendResult } from './types.js';

async function assertPublicDnsResolution(hostname: string): Promise<void> {
  const records = await dns.lookup(hostname, { all: true });
  if (records.length === 0) {
    throw new Error('Could not resolve Custom HTTP Relay hostname');
  }
  for (const rec of records) {
    if (isPrivateOrLocalHost(rec.address)) {
      throw new Error('Blocked Custom HTTP Relay URL: hostname resolves to a private or loopback IP');
    }
  }
}

export async function sendViaCustomHttp(
  config: CustomHttpProviderConfig,
  email: BuiltOutboundEmail,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderSendResult> {
  const customHeaders: Record<string, string> = {
    'Message-ID': email.messageId,
  };
  if (email.inReplyTo) customHeaders['In-Reply-To'] = email.inReplyTo;
  if (email.references.length > 0) customHeaders['References'] = email.references.join(' ');

  let payload: Record<string, unknown>;
  if (config.payloadFormat === 'brevo') {
    payload = {
      sender: { email: email.from.address, name: email.from.name || email.from.address },
      to: email.to.map((r) => ({ email: r.address, name: r.name })),
      subject: email.subject,
      htmlContent: email.html,
      textContent: email.text,
      headers: customHeaders,
    };
  } else if (config.payloadFormat === 'smtp2go') {
    payload = {
      sender: email.fromFormatted,
      to: email.to.map(formatEmailAddress),
      subject: email.subject,
      html_body: email.html,
      text_body: email.text,
    };
  } else if (config.payloadFormat === 'resend') {
    payload = {
      from: email.fromFormatted,
      to: email.to.map(formatEmailAddress),
      subject: email.subject,
      html: email.html,
      text: email.text,
      headers: customHeaders,
    };
  } else {
    payload = {
      from: email.from,
      fromFormatted: email.fromFormatted,
      replyTo: email.replyTo ?? null,
      to: email.to,
      cc: email.cc,
      bcc: email.bcc,
      subject: email.subject,
      html: email.html,
      text: email.text,
      headers: customHeaders,
      attachments: email.attachments.map((a) => ({
        filename: a.filename,
        mimeType: a.contentType,
        contentBase64: a.content.toString('base64'),
      })),
    };
  }

  const safeCheck = validateSafeHttpsUrl(config.endpointUrl);
  if (!safeCheck.ok) {
    throw new Error(`Blocked Custom HTTP Relay URL: ${safeCheck.reason}`);
  }
  // Defend against DNS rebinding to private/loopback/metadata IPs on Node.js runtime
  if (fetchImpl === fetch) {
    await assertPublicDnsResolution(safeCheck.url.hostname);
  }

  const res = await fetchImpl(safeCheck.url.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [config.authHeaderName]: `${config.authHeaderPrefix}${config.apiKey}`,
    },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Custom HTTP Relay error (${res.status}): ${errText.slice(0, 300)}`);
  }

  let providerMessageId = email.messageId;
  try {
    const data = (await res.json()) as { id?: string; messageId?: string };
    providerMessageId = data.id || data.messageId || email.messageId;
  } catch {
    // non-JSON 2xx response allowed
  }
  return { providerMessageId };
}

export async function verifyCustomHttp(
  config: CustomHttpProviderConfig,
): Promise<{ ok: boolean; message: string }> {
  const safeCheck = validateSafeHttpsUrl(config.endpointUrl);
  if (!safeCheck.ok) {
    throw new Error(safeCheck.reason);
  }
  await assertPublicDnsResolution(safeCheck.url.hostname);
  return {
    ok: true,
    message: `Custom HTTP Relay configured (${safeCheck.url.host}). Provide a test email to send a live test.`,
  };
}
