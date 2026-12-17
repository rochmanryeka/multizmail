import crypto from 'node:crypto';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { edgePushWebhookSchema } from '@multibiz/shared';
import type { SseHub } from '../sse/hub.js';
import type { SyncManager } from '../sync/sync-manager.js';

const ANTI_REPLAY_WINDOW_SEC = 300; // 5 minutes

export function verifyWebhookSignature(
  secret: string,
  timestampHeader: string | undefined,
  signatureHeader: string | undefined,
  rawBody: string,
  nowMs: number = Date.now(),
): { ok: true } | { ok: false; reason: string } {
  if (!secret) {
    return { ok: false, reason: 'Webhook secret not configured' };
  }
  if (!timestampHeader || !signatureHeader) {
    return { ok: false, reason: 'Missing signature headers' };
  }

  const tsSec = Number(timestampHeader);
  if (!Number.isFinite(tsSec) || tsSec <= 0) {
    return { ok: false, reason: 'Invalid timestamp header' };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - tsSec) > ANTI_REPLAY_WINDOW_SEC) {
    return { ok: false, reason: 'Timestamp outside anti-replay window' };
  }

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(`${timestampHeader}.${rawBody}`)
    .digest('hex');

  const providedBuf = Buffer.from(signatureHeader.trim().toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');

  if (providedBuf.length !== expectedBuf.length) {
    return { ok: false, reason: 'Invalid signature' };
  }

  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, reason: 'Invalid signature' };
  }

  return { ok: true };
}

export function createSyncRoutes(options: {
  syncManager: SyncManager;
  sseHub: SseHub;
  webhookSecret: string;
}): Hono {
  const app = new Hono();
  const { syncManager, sseHub, webhookSecret } = options;

  app.get('/sync/status', (c) => {
    return c.json(syncManager.getStatus());
  });

  app.post('/sync/trigger', async (c) => {
    const result = await syncManager.triggerPull();
    return c.json({
      ...result,
      status: syncManager.getStatus(),
    });
  });

const MAX_WEBHOOK_BODY_BYTES = 4096;

async function readBoundedText(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false }> {
  const contentLength = Number(req.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false };
  }
  const body = req.body;
  if (!body) {
    return { ok: true, text: '' };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(combined) };
}

  app.post('/webhooks/edge-push', async (c) => {
    const tsHeader = c.req.header('x-edge-timestamp');
    const sigHeader = c.req.header('x-edge-signature');

    // Fast-fail missing/stale headers BEFORE reading request body to prevent memory DoS
    if (!webhookSecret) {
      return c.json({ error: 'UNAUTHORIZED', message: 'Webhook secret not configured' }, 401);
    }
    if (!tsHeader || !sigHeader) {
      return c.json({ error: 'UNAUTHORIZED', message: 'Missing signature headers' }, 401);
    }
    const tsSec = Number(tsHeader);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(tsSec) || tsSec <= 0 || Math.abs(nowSec - tsSec) > ANTI_REPLAY_WINDOW_SEC) {
      return c.json({ error: 'UNAUTHORIZED', message: 'Timestamp outside anti-replay window' }, 401);
    }

    const bounded = await readBoundedText(c.req.raw, MAX_WEBHOOK_BODY_BYTES);
    if (!bounded.ok) {
      return c.json({ error: 'PAYLOAD_TOO_LARGE', message: 'Webhook payload exceeds 4 KB limit' }, 413);
    }
    const rawBody = bounded.text;

    const check = verifyWebhookSignature(webhookSecret, tsHeader, sigHeader, rawBody);
    if (!check.ok) {
      return c.json({ error: 'UNAUTHORIZED', message: check.reason }, 401);
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }

    const validated = edgePushWebhookSchema.safeParse(parsedJson);
    if (!validated.success) {
      return c.json({ error: 'INVALID_PAYLOAD', details: validated.error.flatten() }, 400);
    }

    // Trigger asynchronous pull immediately and return 202 Accepted
    void syncManager.triggerPull();

    return c.json(
      {
        accepted: true,
        edgeId: validated.data.edgeId,
      },
      202,
    );
  });

  app.get('/events', (c) => {
    return streamSSE(c, async (stream) => {
      const clientId = crypto.randomUUID();
      let closed = false;

      sseHub.addClient({
        id: clientId,
        send: (event, data) => {
          if (closed) return;
          void stream.writeSSE({
            event,
            data: JSON.stringify(data),
          });
        },
      });

      await stream.writeSSE({
        event: 'ping',
        data: JSON.stringify({ connected: true, timestamp: new Date().toISOString() }),
      });

      const keepAlive = setInterval(() => {
        if (closed) return;
        void stream.writeSSE({
          event: 'ping',
          data: JSON.stringify({ timestamp: new Date().toISOString() }),
        });
      }, 25_000);

      stream.onAbort(() => {
        closed = true;
        clearInterval(keepAlive);
        sseHub.removeClient(clientId);
      });

      // Keep stream open until client disconnects
      await new Promise<void>((resolve) => {
        stream.onAbort(() => resolve());
      });
    });
  });

  return app;
}
