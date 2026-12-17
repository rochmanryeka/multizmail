import type {
  EdgeAckRequest,
  EdgeAckResponse,
  EdgePendingResponse,
  EdgeQueueItem,
} from '@multibiz/shared';
import { verifyBearerAuth } from './auth.js';
import {
  insertRawChunksD1,
  MAX_D1_ONLY_BYTES,
  MAX_R2_BYTES,
  purgeRawEmail,
  readRawEmail,
  resolveStorageMode,
  storeRawEmail,
} from './storage.js';
import type { EdgeQueueRow, Env, IncomingEmailMessage } from './types.js';
import { sendHybridPushPing } from './webhook.js';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
    },
  });
}

function extractDomain(emailAddress: string): string {
  const cleaned = emailAddress.trim().toLowerCase();
  const angleMatch = /<([^>]+)>/.exec(cleaned);
  const addr = angleMatch?.[1] ?? cleaned;
  const atIdx = addr.lastIndexOf('@');
  if (atIdx === -1 || atIdx === addr.length - 1) {
    return 'unknown.local';
  }
  return addr.slice(atIdx + 1).trim();
}

function mapQueueRow(row: EdgeQueueRow): EdgeQueueItem {
  return {
    edgeId: row.edge_id,
    recipientDomain: row.recipient_domain,
    envelopeFrom: row.envelope_from,
    envelopeTo: row.envelope_to,
    subjectPreview: row.subject_preview,
    rfcMessageId: row.rfc_message_id,
    sizeBytes: row.size_bytes,
    storageMode: row.storage_mode,
    createdAt: row.created_at,
  };
}

export async function handleEmail(
  message: IncomingEmailMessage,
  env: Env,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const mode = resolveStorageMode(env);
  const maxBytes = mode === 'r2' ? MAX_R2_BYTES : MAX_D1_ONLY_BYTES;
  if (typeof message.rawSize === 'number' && message.rawSize > maxBytes) {
    message.setReject(`Message exceeds maximum allowed size (${Math.floor(maxBytes / (1024 * 1024))} MB)`);
    return;
  }

  const rawBuffer = await new Response(message.raw).arrayBuffer();
  const rawBytes = new Uint8Array(rawBuffer);
  if (rawBytes.byteLength > maxBytes) {
    message.setReject(`Message exceeds maximum allowed size (${Math.floor(maxBytes / (1024 * 1024))} MB)`);
    return;
  }

  const edgeId = crypto.randomUUID();
  const recipientDomain = extractDomain(message.to);
  const subjectPreview = (message.headers.get('subject') ?? '').slice(0, 200);
  const rfcMessageId = message.headers.get('message-id')?.trim() ?? null;

  const stored = await storeRawEmail(env, edgeId, recipientDomain, rawBytes);

  await env.EDGE_DB.prepare(
    `INSERT INTO edge_queue (
      edge_id, recipient_domain, envelope_from, envelope_to,
      subject_preview, rfc_message_id, size_bytes, storage_mode, r2_key, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
  )
    .bind(
      edgeId,
      recipientDomain,
      message.from,
      message.to,
      subjectPreview,
      rfcMessageId,
      rawBytes.byteLength,
      stored.storageMode,
      stored.r2Key,
    )
    .run();

  if (stored.storageMode === 'd1_only') {
    await insertRawChunksD1(env, edgeId, stored.chunks);
  }

  // Optional non-blocking Hybrid Push notification (4s timeout)
  ctx.waitUntil(sendHybridPushPing(env, edgeId, recipientDomain, fetchImpl));
}

export async function handleFetch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;

  if (request.method === 'GET' && pathname === '/api/edge/health') {
    return jsonResponse({
      ok: true,
      storageMode: resolveStorageMode(env),
      timestamp: new Date().toISOString(),
    });
  }

  // All other endpoints require timing-safe Bearer authentication
  const authorized = await verifyBearerAuth(request, env.EDGE_SYNC_TOKEN);
  if (!authorized) {
    return jsonResponse({ error: 'UNAUTHORIZED' }, 401);
  }

  if (request.method === 'GET' && pathname === '/api/edge/pending') {
    const rawLimit = Number(url.searchParams.get('limit') ?? '25');
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(100, Math.floor(rawLimit)))
      : 25;

    const listResult = await env.EDGE_DB.prepare(
      `SELECT * FROM edge_queue
       WHERE status = 'pending'
       ORDER BY created_at ASC
       LIMIT ?`,
    )
      .bind(limit)
      .all<EdgeQueueRow>();

    const countRow = await env.EDGE_DB.prepare(
      `SELECT COUNT(*) AS total FROM edge_queue WHERE status = 'pending'`,
    ).first<{ total: number }>();

    const payload: EdgePendingResponse = {
      items: (listResult.results ?? []).map(mapQueueRow),
      totalPending: countRow?.total ?? 0,
    };
    return jsonResponse(payload);
  }

  const rawMatch = /^\/api\/edge\/raw\/([^/]+)$/.exec(pathname);
  if (request.method === 'GET' && rawMatch?.[1]) {
    let edgeId: string;
    try {
      edgeId = decodeURIComponent(rawMatch[1]);
    } catch {
      return jsonResponse({ error: 'INVALID_EDGE_ID' }, 400);
    }
    const row = await env.EDGE_DB.prepare(`SELECT * FROM edge_queue WHERE edge_id = ?`)
      .bind(edgeId)
      .first<EdgeQueueRow>();

    if (!row) {
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    }

    const bytes = await readRawEmail(env, row);
    if (!bytes) {
      return jsonResponse({ error: 'NOT_FOUND' }, 404);
    }

    const bodyBuffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;

    return new Response(bodyBuffer, {
      status: 200,
      headers: {
        'content-type': 'message/rfc822',
        'content-length': String(bytes.byteLength),
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
      },
    });
  }

  if (request.method === 'POST' && pathname === '/api/edge/ack') {
    let body: EdgeAckRequest;
    try {
      body = (await request.json()) as EdgeAckRequest;
    } catch {
      return jsonResponse({ error: 'INVALID_JSON' }, 400);
    }

    if (!body || !Array.isArray(body.edgeIds) || body.edgeIds.length > 100) {
      return jsonResponse({ error: 'INVALID_PAYLOAD' }, 400);
    }

    const purged: string[] = [];
    const missing: string[] = [];

    for (const edgeId of body.edgeIds) {
      if (typeof edgeId !== 'string' || edgeId.length === 0) {
        continue;
      }
      const row = await env.EDGE_DB.prepare(`SELECT * FROM edge_queue WHERE edge_id = ?`)
        .bind(edgeId)
        .first<EdgeQueueRow>();
      if (!row) {
        missing.push(edgeId);
        continue;
      }
      await purgeRawEmail(env, row);
      purged.push(edgeId);
    }

    const resp: EdgeAckResponse = { purged, missing };
    return jsonResponse(resp);
  }

  return jsonResponse({ error: 'NOT_FOUND' }, 404);
}

export default {
  async email(
    message: IncomingEmailMessage,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    await handleEmail(message, env, ctx);
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    return handleFetch(request, env);
  },
};
