import { validateSafeHttpsUrl, type EdgePushWebhookPayload } from '@multibiz/shared';
import type { Env } from './types.js';

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

export async function signWebhookPayload(
  secret: string,
  timestamp: string,
  payloadJson: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`${timestamp}.${payloadJson}`),
  );
  return toHex(signature);
}

/**
 * Fires an optional lightweight Hybrid Push ping to the local Cloudflare Tunnel.
 * Strictly bounded by a 4-second timeout and NEVER throws so inbound email cannot bounce.
 */
export async function sendHybridPushPing(
  env: Env,
  edgeId: string,
  recipientDomain: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = env.TUNNEL_WEBHOOK_URL?.trim();
  const secret = env.EDGE_WEBHOOK_SECRET?.trim();
  if (!url || !secret) {
    return;
  }
  const safeUrl = validateSafeHttpsUrl(url);
  if (!safeUrl.ok) {
    return;
  }

  const timestampSec = Math.floor(Date.now() / 1000);
  const timestampStr = String(timestampSec);
  const payload: EdgePushWebhookPayload = {
    event: 'mail.received',
    edgeId,
    recipientDomain,
    timestamp: timestampSec,
  };
  const body = JSON.stringify(payload);

  try {
    const signature = await signWebhookPayload(secret, timestampStr, body);
    const response = await fetchImpl(safeUrl.url.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-edge-timestamp': timestampStr,
        'x-edge-signature': signature,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
    });

    if (!response.ok) {
      const errMsg = `HTTP ${response.status}`;
      await env.EDGE_DB.prepare(
        `UPDATE edge_queue
         SET push_attempts = push_attempts + 1, last_push_error = ?
         WHERE edge_id = ?`,
      )
        .bind(errMsg, edgeId)
        .run();
      return;
    }

    await env.EDGE_DB.prepare(
      `UPDATE edge_queue
       SET push_attempts = push_attempts + 1, last_push_error = NULL
       WHERE edge_id = ?`,
    )
      .bind(edgeId)
      .run();
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 200) : 'Unknown webhook error';
    try {
      await env.EDGE_DB.prepare(
        `UPDATE edge_queue
         SET push_attempts = push_attempts + 1, last_push_error = ?
         WHERE edge_id = ?`,
      )
        .bind(message, edgeId)
        .run();
    } catch {
      // Never propagate DB error from background push ping
    }
  }
}
