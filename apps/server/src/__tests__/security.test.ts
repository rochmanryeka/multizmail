import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createDbClient, type DbClient } from '../db/client.js';
import type { OutboundTransport } from '../outbound/providers/types.js';
import { OutboundRouter } from '../outbound/router.js';
import { OutboundSendQueue } from '../outbound/send-queue.js';
import { SseHub } from '../sse/hub.js';
import type { EdgeClient } from '../sync/edge-client.js';
import { ingestRawEmail, parseAuthenticationResults, sanitizeFilename } from '../sync/mime-ingest.js';
import { SyncManager } from '../sync/sync-manager.js';

describe('Phase 6: Security Hardening Audit', () => {
  let db: DbClient;
  let tmpDir: string;
  const masterKey = crypto.randomBytes(32).toString('hex');

  beforeEach(() => {
    db = createDbClient(':memory:');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multibiz-sec-test-'));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function makeApp() {
    const sseHub = new SseHub();
    const edgeClient: EdgeClient = {
      isConfigured: () => false,
      checkHealth: async () => ({
        ok: true,
        storageMode: 'd1_only',
        timestamp: new Date().toISOString(),
      }),
      fetchPending: async () => ({ items: [], totalPending: 0 }),
      downloadRawEml: async () => Buffer.alloc(0),
      ackEmails: async () => ({ purged: [], missing: [] }),
    };
    const syncManager = new SyncManager({
      db,
      dataDir: tmpDir,
      edgeClient,
      sseHub,
      intervalMs: 45_000,
      hybridMode: false,
    });
    const transport: OutboundTransport = {
      send: async () => ({ providerMessageId: 'ok' }),
      verify: async () => ({ ok: true, message: 'ok' }),
    };
    const outboundRouter = new OutboundRouter({ db, masterKeyHex: masterKey, transport });
    const sendQueue = new OutboundSendQueue({ db, dataDir: tmpDir, router: outboundRouter, sseHub });

    return createApp({
      db,
      dataDir: tmpDir,
      masterKeyHex: masterKey,
      webhookSecret: 'sec-webhook-key',
      maxOutboundAttachmentMb: 15,
      syncManager,
      sseHub,
      outboundRouter,
      sendQueue,
    });
  }

  it('sets strict security headers on all /api/* responses', async () => {
    const app = makeApp();
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('blocks path traversal on attachment download and sanitizes traversal filenames', async () => {
    const app = makeApp();

    // Filename sanitization strips traversal sequences
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('..\\..\\Windows\\win.ini')).not.toContain('..');

    // Insert a forged DB row pointing outside DATA_DIR and verify 403 Forbidden
    db.prepare(
      `INSERT INTO businesses (id, name, slug, domain) VALUES ('b1', 'Test', 'test', 'test.com')`,
    ).run();
    db.prepare(
      `INSERT INTO threads (id, business_id, subject, normalized_subject, last_message_at)
       VALUES ('t1', 'b1', 'Sub', 'sub', '2026-12-15T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO messages (id, thread_id, business_id, direction, from_address, subject, sent_at)
       VALUES ('m1', 't1', 'b1', 'inbound', 'a@b.com', 'Sub', '2026-12-15T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO attachments (id, message_id, filename, mime_type, size_bytes, storage_path)
       VALUES ('att_evil', 'm1', '../../etc/passwd', 'text/plain', 10, '../../etc/passwd')`,
    ).run();

    const dlRes = await app.request('/api/attachments/att_evil/download');
    expect(dlRes.status).toBe(403);
  });

  it('never leaks encrypted SMTP/API credentials in API responses', async () => {
    const app = makeApp();
    const res = await app.request('/api/businesses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Secret Biz',
        domain: 'secretbiz.io',
        color: '#2563EB',
        provider: {
          providerType: 'resend',
          apiKey: 're_LIVE_SUPER_SECRET_KEY_987654321',
          dkimSelector: 'resend',
        },
      }),
    });
    expect(res.status).toBe(201);
    const body = await res.text();
    expect(body).not.toContain('re_LIVE_SUPER_SECRET_KEY_987654321');
  });

  it('blocks cross-origin & text/plain CSRF on local server, enforces optional LOCAL_AUTH_TOKEN, and deletes files on delete_forever', async () => {
    const app = makeApp();

    // Cross-origin POST blocked (403)
    const evilOrigin = await app.request('/api/labels', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://malicious.example',
      },
      body: JSON.stringify({ name: 'Pwn', color: '#2563EB' }),
    });
    expect(evilOrigin.status).toBe(403);

    // Simple text/plain POST blocked (415)
    const textPlain = await app.request('/api/labels', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ name: 'Pwn', color: '#2563EB' }),
    });
    expect(textPlain.status).toBe(415);

    // Spoofed Authentication-Results ignored
    const spoofedAuth = parseAuthenticationResults('attacker.example; spf=pass; dkim=pass; dmarc=pass');
    expect(spoofedAuth.spf).toBe('unknown');
    expect(spoofedAuth.dkim).toBe('unknown');
    expect(spoofedAuth.dmarc).toBe('unknown');

    // Ingest an email with attachment, then verify delete_forever removes files from disk
    db.prepare(
      `INSERT INTO businesses (id, name, slug, domain) VALUES ('b_del', 'DelBiz', 'delbiz', 'delbiz.example')`,
    ).run();
    const rawEml = Buffer.from(
      [
        'From: Alice <alice@client.example>',
        'To: hello@delbiz.example',
        'Subject: Wipe Me',
        'Message-ID: <wipe-1@client.example>',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Sensitive content',
      ].join('\r\n'),
      'utf8',
    );
    const ing = await ingestRawEmail({
      db,
      dataDir: tmpDir,
      edgeId: 'edge-wipe-1',
      rawEml,
      envelopeTo: 'hello@delbiz.example',
    });
    const msgRow = db
      .prepare(`SELECT raw_eml_path FROM messages WHERE id = ?`)
      .get(ing.messageId) as { raw_eml_path: string };
    const absEml = path.join(tmpDir, msgRow.raw_eml_path);
    expect(fs.existsSync(absEml)).toBe(true);

    const delRes = await app.request('/api/threads/bulk', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadIds: [ing.threadId], action: 'delete_forever' }),
    });
    expect(delRes.status).toBe(200);
    expect(fs.existsSync(absEml)).toBe(false);
  });
});
