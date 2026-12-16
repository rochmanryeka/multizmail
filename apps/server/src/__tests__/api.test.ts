import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createDbClient, type DbClient } from '../db/client.js';
import type { DnsResolverLike } from '../dns/checker.js';
import type { OutboundTransport } from '../outbound/providers/types.js';
import { OutboundRouter } from '../outbound/router.js';
import { OutboundSendQueue } from '../outbound/send-queue.js';
import { SseHub } from '../sse/hub.js';
import type { EdgeClient } from '../sync/edge-client.js';
import { ingestRawEmail } from '../sync/mime-ingest.js';
import { SyncManager } from '../sync/sync-manager.js';

describe('Phase 4: Full REST API Integration', () => {
  let db: DbClient;
  let tmpDir: string;
  const masterKey = crypto.randomBytes(32).toString('hex');

  beforeEach(() => {
    db = createDbClient(':memory:');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multibiz-api-test-'));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function buildTestApp() {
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
      async send() {
        return { providerMessageId: 'mock_sent_1' };
      },
      async verify() {
        return { ok: true, message: 'Verified mock provider' };
      },
    };

    const outboundRouter = new OutboundRouter({
      db,
      masterKeyHex: masterKey,
      transport,
    });

    const sendQueue = new OutboundSendQueue({
      db,
      dataDir: tmpDir,
      router: outboundRouter,
      sseHub,
    });

    const mockDns: DnsResolverLike = {
      async resolveMx() {
        return [{ exchange: 'route1.mx.cloudflare.net', priority: 13 }];
      },
      async resolveTxt(host) {
        if (host.startsWith('_dmarc.')) {
          return [['v=DMARC1; p=quarantine; pct=100']];
        }
        if (host.includes('._domainkey.')) {
          return [['v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A']];
        }
        return [['v=spf1 include:_spf.mx.cloudflare.net include:spf.brevo.com ~all']];
      },
    };

    const app = createApp({
      db,
      dataDir: tmpDir,
      masterKeyHex: masterKey,
      webhookSecret: 'hook-secret',
      maxOutboundAttachmentMb: 15,
      syncManager,
      sseHub,
      outboundRouter,
      sendQueue,
      dnsResolver: mockDns,
    });

    return { app, sendQueue };
  }

  it('supports Business -> Identity -> Encrypted Provider -> Search -> Bulk Actions -> DNS Check', async () => {
    const { app } = buildTestApp();

    // 1. Create business with default identity
    const createBiz = await app.request('/api/businesses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Zavi Digital',
        domain: 'zavidigital.com',
        color: '#2563EB',
        defaultIdentity: {
          email: 'founder@zavidigital.com',
          displayName: 'Rochman Founder',
          signatureHtml: '<p>Best,<br/>Rochman</p>',
          signatureText: 'Best,\nRochman',
          isDefault: true,
        },
      }),
    });
    expect(createBiz.status).toBe(201);
    const biz = (await createBiz.json()) as { id: string; identities: Array<{ id: string }> };
    expect(biz.identities).toHaveLength(1);

    // 2. Save encrypted SMTP provider & ensure plaintext password never leaks
    const putProv = await app.request(`/api/businesses/${biz.id}/provider`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providerType: 'smtp',
        host: 'smtp-relay.brevo.com',
        port: 587,
        secure: false,
        user: 'smtp-user@zavidigital.com',
        pass: 'TOP_SECRET_SMTP_PASS_999',
        dkimSelector: 'mail',
      }),
    });
    expect(putProv.status).toBe(200);
    const provText = await putProv.text();
    expect(provText).not.toContain('TOP_SECRET_SMTP_PASS_999');

    // Verify GET /api/businesses also never leaks secret
    const listBiz = await app.request('/api/businesses');
    expect(listBiz.status).toBe(200);
    const listText = await listBiz.text();
    expect(listText).not.toContain('TOP_SECRET_SMTP_PASS_999');

    // 3. Ingest an inbound email and search via FTS5 + Gmail operators
    const rawEml = Buffer.from(
      [
        'From: Client VIP <vip@acme.co>',
        'To: founder@zavidigital.com',
        'Subject: Kontrak Kerja Sama 2026',
        'Date: Tue, 15 Dec 2026 10:00:00 +0000',
        'Message-ID: <vip-1@acme.co>',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Halo mas, mohon review kontrak proyek tahun 2026.',
      ].join('\r\n'),
      'utf8',
    );
    const ingested = await ingestRawEmail({
      db,
      dataDir: tmpDir,
      edgeId: 'edge-api-1',
      rawEml,
      envelopeTo: 'founder@zavidigital.com',
    });

    const searchRes = await app.request(
      `/api/threads?folder=all&q=${encodeURIComponent('from:vip@acme.co biz:zavi kontrak')}`,
    );
    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as {
      items: Array<{ id: string; subject: string }>;
      totalCount: number;
    };
    expect(searchJson.totalCount).toBe(1);
    expect(searchJson.items[0]?.id).toBe(ingested.threadId);

    // 4. Bulk star & archive
    const bulkRes = await app.request('/api/threads/bulk', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        threadIds: [ingested.threadId],
        action: 'star',
      }),
    });
    expect(bulkRes.status).toBe(200);

    const archiveRes = await app.request('/api/threads/bulk', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        threadIds: [ingested.threadId],
        action: 'archive',
      }),
    });
    expect(archiveRes.status).toBe(200);

    const detailRes = await app.request(`/api/threads/${ingested.threadId}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { folder: string; isStarred: boolean };
    expect(detail.folder).toBe('archive');
    expect(detail.isStarred).toBe(true);

    // 5. DNS Check returns 100/100 score for valid Cloudflare + SPF + DKIM + DMARC
    const dnsRes = await app.request(`/api/businesses/${biz.id}/dns-check`);
    expect(dnsRes.status).toBe(200);
    const dnsJson = (await dnsRes.json()) as {
      score: number;
      mx: { status: string };
      spf: { status: string };
      dkim: { status: string };
      dmarc: { status: string };
    };
    expect(dnsJson.score).toBe(100);
    expect(dnsJson.mx.status).toBe('pass');
    expect(dnsJson.spf.status).toBe('pass');
    expect(dnsJson.dkim.status).toBe('pass');
    expect(dnsJson.dmarc.status).toBe('pass');
  });
});
