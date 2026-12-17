import dns from 'node:dns/promises';
import https from 'node:https';
import { isPrivateOrLocalHost, sanitizeMimeType, validateSafeHttpsUrl } from '@multibiz/shared';
import { formatEmailAddress, type BuiltOutboundEmail } from '../mime-builder.js';
import type { CustomHttpProviderConfig, ProviderSendResult } from './types.js';

interface ResolvedPublicHost {
  address: string;
  family: number;
}

async function resolvePublicDnsHost(hostname: string): Promise<ResolvedPublicHost> {
  const records = await dns.lookup(hostname, { all: true });
  if (records.length === 0) {
    throw new Error('Could not resolve Custom HTTP Relay hostname');
  }
  for (const rec of records) {
    if (isPrivateOrLocalHost(rec.address)) {
      throw new Error('Blocked Custom HTTP Relay URL: hostname resolves to a private or loopback IP');
    }
  }
  return { address: records[0]!.address, family: records[0]!.family };
}

/**
 * Performs an HTTPS POST pinned directly to the already-validated public IP address
 * (preserving TLS SNI / certificate validation & Host header) to eliminate DNS rebinding TOCTOU.
 */
function postHttpsPinned(
  url: URL,
  pinned: ResolvedPublicHost,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const bodyBuf = Buffer.from(body, 'utf8');
    const req = https.request(
      {
        protocol: 'https:',
        host: pinned.address,
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        servername: url.hostname,
        family: pinned.family,
        headers: {
          ...headers,
          Host: url.host,
          'Content-Length': String(bodyBuf.byteLength),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          reject(new Error(`Blocked unexpected HTTP redirect (${status}) from Custom HTTP Relay`));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        const maxResponseBytes = 64 * 1024;
        res.on('data', (chunk: Buffer) => {
          if (total < maxResponseBytes) {
            chunks.push(chunk.subarray(0, maxResponseBytes - total));
            total += chunk.byteLength;
          }
        });
        res.on('end', () => {
          resolve({ status, text: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('Custom HTTP Relay request timed out'));
    });
    req.on('error', reject);
    req.write(bodyBuf);
    req.end();
  });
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
    if (email.replyTo) payload.replyTo = { email: email.replyTo };
    if (email.cc.length > 0) payload.cc = email.cc.map((r) => ({ email: r.address, name: r.name }));
    if (email.bcc.length > 0) payload.bcc = email.bcc.map((r) => ({ email: r.address, name: r.name }));
    if (email.attachments.length > 0) {
      payload.attachment = email.attachments.map((a) => ({
        name: a.filename,
        content: a.content.toString('base64'),
      }));
    }
  } else if (config.payloadFormat === 'smtp2go') {
    const s2gHeaders = Object.entries(customHeaders).map(([header, value]) => ({ header, value }));
    if (email.replyTo) s2gHeaders.push({ header: 'Reply-To', value: email.replyTo });
    payload = {
      sender: email.fromFormatted,
      to: email.to.map(formatEmailAddress),
      subject: email.subject,
      html_body: email.html,
      text_body: email.text,
      custom_headers: s2gHeaders,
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
  } else if (config.payloadFormat === 'resend') {
    payload = {
      from: email.fromFormatted,
      to: email.to.map(formatEmailAddress),
      subject: email.subject,
      html: email.html,
      text: email.text,
      headers: customHeaders,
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
        mimeType: sanitizeMimeType(a.contentType),
        contentBase64: a.content.toString('base64'),
      })),
    };
  }

  const safeCheck = validateSafeHttpsUrl(config.endpointUrl);
  if (!safeCheck.ok) {
    throw new Error(`Blocked Custom HTTP Relay URL: ${safeCheck.reason}`);
  }

  const reqHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    [config.authHeaderName]: `${config.authHeaderPrefix}${config.apiKey}`,
  };
  const bodyStr = JSON.stringify(payload);

  let status: number;
  let responseText: string;

  if (fetchImpl === fetch) {
    // Resolve & pin IP to prevent DNS rebinding TOCTOU between validation and TCP connect
    const pinned = await resolvePublicDnsHost(safeCheck.url.hostname);
    const res = await postHttpsPinned(safeCheck.url, pinned, reqHeaders, bodyStr, 20_000);
    status = res.status;
    responseText = res.text;
  } else {
    const res = await fetchImpl(safeCheck.url.toString(), {
      method: 'POST',
      headers: reqHeaders,
      body: bodyStr,
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`Blocked unexpected HTTP redirect (${res.status}) from Custom HTTP Relay`);
    }
    status = res.status;
    responseText = await res.text();
  }

  if (status < 200 || status >= 300) {
    throw new Error(`Custom HTTP Relay error (${status}): ${responseText.slice(0, 300)}`);
  }

  let providerMessageId = email.messageId;
  try {
    const data = JSON.parse(responseText) as { id?: string; messageId?: string };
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
  await resolvePublicDnsHost(safeCheck.url.hostname);
  return {
    ok: true,
    message: `Custom HTTP Relay configured (${safeCheck.url.host}). Provide a test email to send a live test.`,
  };
}
