import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDbClient, type DbClient } from '../db/client.js';
import { createSyncRoutes } from '../routes/sync.js';
import { SseHub } from '../sse/hub.js';
import type { EdgeClient } from '../sync/edge-client.js';
import { ingestRawEmail, parseAuthenticationResults } from '../sync/mime-ingest.js';
import { SyncManager } from '../sync/sync-manager.js';

function buildSampleMultipartEml(): Buffer {
  const boundary = '----=_Part_12345';
  const raw = [
    'From: Budi Santoso <budi@client.com>',
    'To: Sales Team <sales@zavidigital.com>',
    'Subject: Proposal Website Q4',
    'Date: Tue, 15 Dec 2026 08:15:00 +0000',
    'Message-ID: <msg-initial-1@client.com>',
    'Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass',
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: multipart/alternative; boundary="alt_boundary"',
    '',
    '--alt_boundary',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Halo tim Zavi, terlampir brief website Q4.',
    '--alt_boundary',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p>Halo tim <strong>Zavi</strong>, terlampir brief website Q4.</p>',
    '--alt_boundary--',
    `--${boundary}`,
    'Content-Type: text/plain; name="brief.txt"',
    'Content-Disposition: attachment; filename="brief.txt"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('Isi dokumen brief Q4', 'utf8').toString('base64'),
    `--${boundary}--`,
    '',
  ].join('\r\n');

  return Buffer.from(raw, 'utf8');
}

function buildReplyEml(): Buffer {
  const raw = [
    'From: Budi Santoso <budi@client.com>',
    'To: Sales Team <sales@zavidigital.com>',
    'Subject: Re: Proposal Website Q4',
    'Date: Tue, 15 Dec 2026 09:30:00 +0000',
    'Message-ID: <msg-reply-2@client.com>',
    'In-Reply-To: <msg-initial-1@client.com>',
    'References: <msg-initial-1@client.com>',
    'Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Tambahan: tolong sertakan estimasi timeline juga ya.',
    '',
  ].join('\r\n');

  return Buffer.from(raw, 'utf8');
}

describe('Phase 3: MIME Ingest, Idempotency, Threading & Webhook', () => {
  let db: DbClient;
  let tmpDir: string;

  beforeEach(() => {
    db = createDbClient(':memory:');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multibiz-sync-test-'));

    db.prepare(
      `INSERT INTO businesses (id, name, slug, domain, color)
       VALUES ('biz_zavi', 'Zavi Digital', 'zavi', 'zavidigital.com', '#2563EB')`,
    ).run();

    db.prepare(
      `INSERT INTO identities (id, business_id, email, display_name, is_default)
       VALUES ('id_sales', 'biz_zavi', 'sales@zavidigital.com', 'Zavi Sales', 1)`,
    ).run();
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('ingests multipart email with HTML, plain text, and attachment into Maildir, attachments, and SQLite', async () => {
    const res = await ingestRawEmail({
      db,
      dataDir: tmpDir,
      edgeId: 'edge-001',
      rawEml: buildSampleMultipartEml(),
      envelopeTo: 'sales@zavidigital.com',
      envelopeFrom: 'budi@client.com',
    });

    expect(res.status).toBe('imported');
    expect(res.businessId).toBe('biz_zavi');

    const msg = db
      .prepare(`SELECT * FROM messages WHERE id = ?`)
      .get(res.messageId) as {
      identity_id: string | null;
      body_text: string;
      body_html: string;
      raw_eml_path: string;
      auth_results_json: string;
      has_attachments: number;
    };

    expect(msg.identity_id).toBe('id_sales');
    expect(msg.body_text).toContain('brief website Q4');
    expect(msg.body_html).toContain('<strong>Zavi</strong>');
    expect(msg.has_attachments).toBe(1);
    expect(fs.existsSync(path.join(tmpDir, msg.raw_eml_path))).toBe(true);

    const auth = JSON.parse(msg.auth_results_json) as {
      spf: string;
      dkim: string;
      dmarc: string;
    };
    expect(auth.spf).toBe('pass');
    expect(auth.dkim).toBe('pass');
    expect(auth.dmarc).toBe('pass');

    const atts = db
      .prepare(`SELECT filename, storage_path, size_bytes FROM attachments WHERE message_id = ?`)
      .all(res.messageId) as Array<{
      filename: string;
      storage_path: string;
      size_bytes: number;
    }>;

    expect(atts).toHaveLength(1);
    expect(atts[0]?.filename).toBe('brief.txt');
    const savedAtt = fs.readFileSync(path.join(tmpDir, atts[0]!.storage_path), 'utf8');
    expect(savedAtt).toBe('Isi dokumen brief Q4');
  });

  it('is idempotent when re-ingesting the same edge_id', async () => {
    const first = await ingestRawEmail({
      db,
      dataDir: tmpDir,
      edgeId: 'edge-dup-1',
      rawEml: buildSampleMultipartEml(),
      envelopeTo: 'sales@zavidigital.com',
    });
    const second = await ingestRawEmail({
      db,
      dataDir: tmpDir,
      edgeId: 'edge-dup-1',
      rawEml: buildSampleMultipartEml(),
      envelopeTo: 'sales@zavidigital.com',
    });

    expect(first.status).toBe('imported');
    expect(second.status).toBe('duplicate');
    expect(second.messageId).toBe(first.messageId);

    const thread = db
      .prepare(`SELECT message_count, unread_count FROM threads WHERE id = ?`)
      .get(first.threadId) as { message_count: number; unread_count: number };
    expect(thread.message_count).toBe(1);
    expect(thread.unread_count).toBe(1);
  });

  it('threads replies via In-Reply-To and unarchives archived threads back to inbox', async () => {
    const first = await ingestRawEmail({
      db,
      dataDir: tmpDir,
      edgeId: 'edge-t1',
      rawEml: buildSampleMultipartEml(),
      envelopeTo: 'sales@zavidigital.com',
    });

    // Archive the thread
    db.prepare(`UPDATE threads SET folder = 'archive' WHERE id = ?`).run(first.threadId);

    const reply = await ingestRawEmail({
      db,
      dataDir: tmpDir,
      edgeId: 'edge-t2',
      rawEml: buildReplyEml(),
      envelopeTo: 'sales@zavidigital.com',
    });

    expect(reply.status).toBe('imported');
    expect(reply.threadId).toBe(first.threadId);

    const thread = db
      .prepare(`SELECT folder, message_count, unread_count FROM threads WHERE id = ?`)
      .get(first.threadId) as { folder: string; message_count: number; unread_count: number };

    expect(thread.folder).toBe('inbox');
    expect(thread.message_count).toBe(2);
    expect(thread.unread_count).toBe(2);
  });

  it('parses Authentication-Results header accurately', () => {
    const auth = parseAuthenticationResults(
      'mx.cloudflare.net; spf=pass (domain of client.com); dkim=pass header.d=client.com; dmarc=pass',
    );
    expect(auth.spf).toBe('pass');
    expect(auth.dkim).toBe('pass');
    expect(auth.dmarc).toBe('pass');
  });

  it('enforces HMAC-SHA256 & 5-min anti-replay on POST /api/webhooks/edge-push', async () => {
    const secret = 'my-webhook-hmac-secret';
    const sseHub = new SseHub();
    const mockEdgeClient: EdgeClient = {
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
      edgeClient: mockEdgeClient,
      sseHub,
      intervalMs: 45_000,
      hybridMode: true,
    });

    const app = new Hono();
    app.route('/api', createSyncRoutes({ syncManager, sseHub, webhookSecret: secret }));

    const nowSec = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({
      event: 'mail.received',
      edgeId: 'edge-hook-1',
      recipientDomain: 'zavidigital.com',
      timestamp: nowSec,
    });

    // 1. Invalid signature -> 401
    const badSigRes = await app.request('/api/webhooks/edge-push', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-edge-timestamp': String(nowSec),
        'x-edge-signature': 'deadbeef',
      },
      body,
    });
    expect(badSigRes.status).toBe(401);

    // 2. Expired timestamp (>5 min old) -> 401
    const oldTs = String(nowSec - 600);
    const oldSig = crypto
      .createHmac('sha256', secret)
      .update(`${oldTs}.${body}`)
      .digest('hex');

    const expiredRes = await app.request('/api/webhooks/edge-push', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-edge-timestamp': oldTs,
        'x-edge-signature': oldSig,
      },
      body,
    });
    expect(expiredRes.status).toBe(401);

    // 3. Valid signature & fresh timestamp -> 202
    const validTs = String(nowSec);
    const validSig = crypto
      .createHmac('sha256', secret)
      .update(`${validTs}.${body}`)
      .digest('hex');

    const okRes = await app.request('/api/webhooks/edge-push', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-edge-timestamp': validTs,
        'x-edge-signature': validSig,
      },
      body,
    });
    expect(okRes.status).toBe(202);
  });
});
