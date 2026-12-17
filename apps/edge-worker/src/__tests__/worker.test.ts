import { describe, expect, it } from 'vitest';
import { handleEmail, handleFetch } from '../index.js';
import type { EdgeQueueRow, Env, IncomingEmailMessage } from '../types.js';

/**
 * Lightweight in-memory mock for Cloudflare D1Database supporting the exact SQL
 * statements used by the edge worker.
 */
function createMockD1() {
  const queue = new Map<string, EdgeQueueRow>();
  const chunks = new Map<string, Array<{ chunk_index: number; data_base64: string }>>();

  function makeStatement(sql: string, params: unknown[] = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    const stmt = {
      bind(...nextParams: unknown[]) {
        return makeStatement(sql, nextParams);
      },
      async run() {
        if (normalized.startsWith('INSERT INTO edge_queue')) {
          const [
            edge_id,
            recipient_domain,
            envelope_from,
            envelope_to,
            subject_preview,
            rfc_message_id,
            size_bytes,
            storage_mode,
            r2_key,
          ] = params as [
            string,
            string,
            string,
            string,
            string,
            string | null,
            number,
            'r2' | 'd1_only',
            string | null,
          ];
          queue.set(edge_id, {
            edge_id,
            recipient_domain,
            envelope_from,
            envelope_to,
            subject_preview,
            rfc_message_id,
            size_bytes,
            storage_mode,
            r2_key,
            status: 'pending',
            push_attempts: 0,
            last_push_error: null,
            created_at: new Date().toISOString(),
          });
        } else if (normalized.startsWith('INSERT INTO edge_raw_chunks')) {
          const [edge_id, chunk_index, data_base64] = params as [string, number, string];
          const list = chunks.get(edge_id) ?? [];
          list.push({ chunk_index, data_base64 });
          chunks.set(edge_id, list);
        } else if (normalized.startsWith('DELETE FROM edge_raw_chunks')) {
          const [edge_id] = params as [string];
          chunks.delete(edge_id);
        } else if (normalized.startsWith('DELETE FROM edge_queue')) {
          const [edge_id] = params as [string];
          queue.delete(edge_id);
        } else if (normalized.startsWith('UPDATE edge_queue SET push_attempts')) {
          if (normalized.includes('last_push_error = NULL')) {
            const [edge_id] = params as [string];
            const row = queue.get(edge_id);
            if (row) {
              row.push_attempts += 1;
              row.last_push_error = null;
            }
          } else {
            const [errMsg, edge_id] = params as [string, string];
            const row = queue.get(edge_id);
            if (row) {
              row.push_attempts += 1;
              row.last_push_error = errMsg;
            }
          }
        }
        return { success: true };
      },
      async first<T>() {
        if (normalized.includes('COUNT(*) AS total')) {
          const total = [...queue.values()].filter((r) => r.status === 'pending').length;
          return { total } as T;
        }
        if (normalized.startsWith('SELECT * FROM edge_queue WHERE edge_id = ?')) {
          const [edge_id] = params as [string];
          return (queue.get(edge_id) ?? null) as T;
        }
        return null as T;
      },
      async all<T>() {
        if (normalized.startsWith("SELECT * FROM edge_queue WHERE status = 'pending'")) {
          const [limit] = params as [number];
          const items = [...queue.values()]
            .filter((r) => r.status === 'pending')
            .sort((a, b) => a.created_at.localeCompare(b.created_at))
            .slice(0, limit);
          return { results: items as T[] };
        }
        if (normalized.startsWith('SELECT chunk_index, data_base64 FROM edge_raw_chunks')) {
          const [edge_id] = params as [string];
          const list = [...(chunks.get(edge_id) ?? [])].sort(
            (a, b) => a.chunk_index - b.chunk_index,
          );
          return { results: list as T[] };
        }
        return { results: [] as T[] };
      },
    };
    return stmt;
  }

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      const results = [];
      for (const s of statements) {
        results.push(await s.run());
      }
      return results;
    },
  };

  return {
    db: db as unknown as D1Database,
    queue,
    chunks,
  };
}

function createMockR2() {
  const objects = new Map<string, Uint8Array>();
  const bucket = {
    async put(key: string, value: Uint8Array | ArrayBuffer | string) {
      if (value instanceof Uint8Array) {
        objects.set(key, new Uint8Array(value));
      } else if (value instanceof ArrayBuffer) {
        objects.set(key, new Uint8Array(value));
      } else {
        objects.set(key, new TextEncoder().encode(value));
      }
    },
    async get(key: string) {
      const data = objects.get(key);
      if (!data) return null;
      return {
        async arrayBuffer() {
          return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        },
      };
    },
    async delete(key: string) {
      objects.delete(key);
    },
  };

  return {
    bucket: bucket as unknown as R2Bucket,
    objects,
  };
}

function makeIncomingEmail(
  rawBytes: Uint8Array,
  from = 'client@example.com',
  to = 'sales@zavidigital.com',
  subject = 'Test Subject',
  messageId = '<msg-1@example.com>',
): IncomingEmailMessage {
  const headers = new Headers();
  headers.set('subject', subject);
  headers.set('message-id', messageId);

  const raw = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(rawBytes);
      controller.close();
    },
  });

  return {
    from,
    to,
    headers,
    raw,
    rawSize: rawBytes.byteLength,
    setReject() {},
  };
}

describe('Cloudflare Edge Worker', () => {
  const SYNC_TOKEN = 'test-edge-sync-token-256bit';

  it('splits a 1.2 MB email into chunks in d1_only mode and reassembles byte-for-byte identically', async () => {
    const mockD1 = createMockD1();
    const env: Env = {
      EDGE_DB: mockD1.db,
      STORAGE_MODE: 'd1_only',
      EDGE_SYNC_TOKEN: SYNC_TOKEN,
    };

    // Deterministic 1.2 MB binary payload (all byte values 0..255)
    const rawBytes = new Uint8Array(1_200_000);
    for (let i = 0; i < rawBytes.length; i++) {
      rawBytes[i] = i % 256;
    }

    const waitUntilPromises: Promise<unknown>[] = [];
    await handleEmail(makeIncomingEmail(rawBytes), env, {
      waitUntil: (p) => waitUntilPromises.push(p),
    });
    await Promise.all(waitUntilPromises);

    expect(mockD1.queue.size).toBe(1);
    const [edgeId] = [...mockD1.queue.keys()];
    expect(edgeId).toBeDefined();

    // Verify chunk count and max chunk size <= 500,000 chars
    const storedChunks = mockD1.chunks.get(edgeId!) ?? [];
    expect(storedChunks.length).toBeGreaterThanOrEqual(3);
    for (const c of storedChunks) {
      expect(c.data_base64.length).toBeLessThanOrEqual(500_000);
    }

    // Fetch raw via HTTP API
    const rawResp = await handleFetch(
      new Request(`https://edge.test/api/edge/raw/${edgeId}`, {
        headers: { Authorization: `Bearer ${SYNC_TOKEN}` },
      }),
      env,
    );
    expect(rawResp.status).toBe(200);
    expect(rawResp.headers.get('content-type')).toBe('message/rfc822');

    const downloaded = new Uint8Array(await rawResp.arrayBuffer());
    expect(downloaded.byteLength).toBe(rawBytes.byteLength);
    expect(downloaded).toEqual(rawBytes);
  });

  it('stores and purges objects cleanly in r2 mode', async () => {
    const mockD1 = createMockD1();
    const mockR2 = createMockR2();
    const env: Env = {
      EDGE_DB: mockD1.db,
      MAIL_BUCKET: mockR2.bucket,
      STORAGE_MODE: 'r2',
      EDGE_SYNC_TOKEN: SYNC_TOKEN,
    };

    const rawBytes = new TextEncoder().encode('Subject: R2 Test\r\n\r\nHello R2!');
    const waitUntilPromises: Promise<unknown>[] = [];
    await handleEmail(makeIncomingEmail(rawBytes, 'a@b.com', 'hello@bisnisb.id'), env, {
      waitUntil: (p) => waitUntilPromises.push(p),
    });
    await Promise.all(waitUntilPromises);

    const [edgeId] = [...mockD1.queue.keys()];
    const expectedKey = `raw/bisnisb.id/${edgeId}.eml`;
    expect(mockR2.objects.has(expectedKey)).toBe(true);

    // Pending endpoint returns the item
    const pendingResp = await handleFetch(
      new Request('https://edge.test/api/edge/pending?limit=10', {
        headers: { Authorization: `Bearer ${SYNC_TOKEN}` },
      }),
      env,
    );
    expect(pendingResp.status).toBe(200);
    const pendingJson = (await pendingResp.json()) as {
      items: Array<{ edgeId: string; storageMode: string }>;
      totalPending: number;
    };
    expect(pendingJson.totalPending).toBe(1);
    expect(pendingJson.items[0]?.storageMode).toBe('r2');

    // ACK purges both D1 and R2
    const ackResp = await handleFetch(
      new Request('https://edge.test/api/edge/ack', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${SYNC_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ edgeIds: [edgeId, 'non-existent-id'] }),
      }),
      env,
    );
    expect(ackResp.status).toBe(200);
    const ackJson = (await ackResp.json()) as { purged: string[]; missing: string[] };
    expect(ackJson.purged).toEqual([edgeId]);
    expect(ackJson.missing).toEqual(['non-existent-id']);
    expect(mockD1.queue.size).toBe(0);
    expect(mockR2.objects.size).toBe(0);
  });

  it('enforces Bearer token auth on protected routes and allows public health check', async () => {
    const mockD1 = createMockD1();
    const env: Env = {
      EDGE_DB: mockD1.db,
      STORAGE_MODE: 'd1_only',
      EDGE_SYNC_TOKEN: SYNC_TOKEN,
    };

    const healthResp = await handleFetch(new Request('https://edge.test/api/edge/health'), env);
    expect(healthResp.status).toBe(200);

    const noAuth = await handleFetch(new Request('https://edge.test/api/edge/pending'), env);
    expect(noAuth.status).toBe(401);

    const wrongAuth = await handleFetch(
      new Request('https://edge.test/api/edge/pending', {
        headers: { Authorization: 'Bearer wrong-token' },
      }),
      env,
    );
    expect(wrongAuth.status).toBe(401);
  });

  it('does not fail email() when Hybrid Push tunnel webhook returns 502 or throws', async () => {
    const mockD1 = createMockD1();
    const env: Env = {
      EDGE_DB: mockD1.db,
      STORAGE_MODE: 'd1_only',
      EDGE_SYNC_TOKEN: SYNC_TOKEN,
      TUNNEL_WEBHOOK_URL: 'https://tunnel.example.com/api/webhooks/edge-push',
      EDGE_WEBHOOK_SECRET: 'super-secret-hmac',
    };

    const failingFetch: typeof fetch = async () => new Response('Bad Gateway', { status: 502 });
    const rawBytes = new TextEncoder().encode('Subject: Offline laptop\r\n\r\nBody');
    const waitUntilPromises: Promise<unknown>[] = [];

    await expect(
      handleEmail(
        makeIncomingEmail(rawBytes),
        env,
        { waitUntil: (p) => waitUntilPromises.push(p) },
        failingFetch,
      ),
    ).resolves.toBeUndefined();

    await Promise.all(waitUntilPromises);

    expect(mockD1.queue.size).toBe(1);
    const [row] = [...mockD1.queue.values()];
    expect(row?.push_attempts).toBe(1);
    expect(row?.last_push_error).toBe('HTTP 502');
  });

  it('sets strict security headers and handles malformed percent-encoded edgeId safely', async () => {
    const mockD1 = createMockD1();
    const env: Env = {
      EDGE_DB: mockD1.db,
      STORAGE_MODE: 'd1_only',
      EDGE_SYNC_TOKEN: SYNC_TOKEN,
    };

    const health = await handleFetch(new Request('https://edge.test/api/edge/health'), env);
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('x-frame-options')).toBe('DENY');

    const badPct = await handleFetch(
      new Request('https://edge.test/api/edge/raw/%E0%A4%A', {
        headers: { Authorization: `Bearer ${SYNC_TOKEN}` },
      }),
      env,
    );
    expect(badPct.status).toBe(400);
  });
});
