import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EdgeQueueItem } from '@zvmail/shared';
import { createApp } from '../app.js';
import { createDbClient, type DbClient } from '../db/client.js';
import type { BuiltOutboundEmail } from '../outbound/mime-builder.js';
import type { OutboundTransport } from '../outbound/providers/types.js';
import { OutboundRouter } from '../outbound/router.js';
import { OutboundSendQueue } from '../outbound/send-queue.js';
import { SseHub } from '../sse/hub.js';
import type { EdgeClient } from '../sync/edge-client.js';
import { SyncManager } from '../sync/sync-manager.js';

describe('Phase 6: Full Single-Domain zvmail E2E Flow', () => {
  let db: DbClient;
  let tmpDir: string;
  const masterKey = crypto.randomBytes(32).toString('hex');

  beforeEach(() => {
    db = createDbClient(':memory:');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multibiz-e2e-test-'));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('executes full cycle: configure single domain + aliases -> block 2nd domain -> mock edge pull & ACK -> FTS5 search -> Undo-Send & reply', async () => {
    // Prepare mock edge emails (1 for sales@ with attachment, 1 reply for sales@, 1 for hello@)
    const boundary = '----E2E_BOUNDARY';
    const emlA1 = Buffer.from(
      [
        'From: Alice Client <alice@customer.io>',
        'To: sales@zvmail.example',
        'Subject: Project Kickoff Alpha',
        'Date: Tue, 15 Dec 2026 08:00:00 +0000',
        'Message-ID: <a1@customer.io>',
        'Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass',
        'MIME-Version: 1.0',
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Hi Sales team, attached is our kickoff spec.',
        `--${boundary}`,
        'Content-Type: text/plain; name="spec.txt"',
        'Content-Disposition: attachment; filename="spec.txt"',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from('Kickoff Specification v1', 'utf8').toString('base64'),
        `--${boundary}--`,
      ].join('\r\n'),
      'utf8',
    );

    const emlA2Reply = Buffer.from(
      [
        'From: Alice Client <alice@customer.io>',
        'To: sales@zvmail.example',
        'Subject: Re: Project Kickoff Alpha',
        'Date: Tue, 15 Dec 2026 08:30:00 +0000',
        'Message-ID: <a2@customer.io>',
        'In-Reply-To: <a1@customer.io>',
        'References: <a1@customer.io>',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Quick follow-up: can we launch next Monday?',
      ].join('\r\n'),
      'utf8',
    );

    const emlB1 = Buffer.from(
      [
        'From: Bob Buyer <bob@startup.id>',
        'To: hello@zvmail.example',
        'Subject: Enterprise Plan Inquiry',
        'Date: Tue, 15 Dec 2026 09:00:00 +0000',
        'Message-ID: <b1@startup.id>',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Hello team, interested in enterprise pricing.',
      ].join('\r\n'),
      'utf8',
    );

    const edgeStore = new Map<string, { item: EdgeQueueItem; raw: Buffer }>([
      [
        'e2e-1',
        {
          item: {
            edgeId: 'e2e-1',
            recipientDomain: 'zvmail.example',
            envelopeFrom: 'alice@customer.io',
            envelopeTo: 'sales@zvmail.example',
            subjectPreview: 'Project Kickoff Alpha',
            rfcMessageId: '<a1@customer.io>',
            sizeBytes: emlA1.byteLength,
            storageMode: 'd1_only',
            createdAt: '2026-12-15T08:00:00.000Z',
          },
          raw: emlA1,
        },
      ],
      [
        'e2e-2',
        {
          item: {
            edgeId: 'e2e-2',
            recipientDomain: 'zvmail.example',
            envelopeFrom: 'alice@customer.io',
            envelopeTo: 'sales@zvmail.example',
            subjectPreview: 'Re: Project Kickoff Alpha',
            rfcMessageId: '<a2@customer.io>',
            sizeBytes: emlA2Reply.byteLength,
            storageMode: 'd1_only',
            createdAt: '2026-12-15T08:30:00.000Z',
          },
          raw: emlA2Reply,
        },
      ],
      [
        'e2e-3',
        {
          item: {
            edgeId: 'e2e-3',
            recipientDomain: 'zvmail.example',
            envelopeFrom: 'bob@startup.id',
            envelopeTo: 'hello@zvmail.example',
            subjectPreview: 'Enterprise Plan Inquiry',
            rfcMessageId: '<b1@startup.id>',
            sizeBytes: emlB1.byteLength,
            storageMode: 'd1_only',
            createdAt: '2026-12-15T09:00:00.000Z',
          },
          raw: emlB1,
        },
      ],
    ]);

    const ackedByLocal: string[] = [];
    const mockEdgeClient: EdgeClient = {
      isConfigured: () => true,
      checkHealth: async () => ({
        ok: true,
        storageMode: 'd1_only',
        timestamp: new Date().toISOString(),
      }),
      fetchPending: async () => ({
        items: [...edgeStore.values()].map((v) => v.item),
        totalPending: edgeStore.size,
      }),
      downloadRawEml: async (edgeId) => {
        const entry = edgeStore.get(edgeId);
        if (!entry) throw new Error('Not found');
        return entry.raw;
      },
      ackEmails: async (edgeIds) => {
        for (const id of edgeIds) {
          edgeStore.delete(id);
          ackedByLocal.push(id);
        }
        return { purged: edgeIds, missing: [] };
      },
    };

    const sentEmails: BuiltOutboundEmail[] = [];
    const mockTransport: OutboundTransport = {
      async send(_config, email) {
        sentEmails.push(email);
        return { providerMessageId: `mock_${sentEmails.length}` };
      },
      async verify() {
        return { ok: true, message: 'OK' };
      },
    };

    const sseHub = new SseHub();
    const syncManager = new SyncManager({
      db,
      dataDir: tmpDir,
      edgeClient: mockEdgeClient,
      sseHub,
      intervalMs: 45_000,
      hybridMode: false,
    });
    const outboundRouter = new OutboundRouter({
      db,
      masterKeyHex: masterKey,
      transport: mockTransport,
    });
    const sendQueue = new OutboundSendQueue({
      db,
      dataDir: tmpDir,
      router: outboundRouter,
      sseHub,
    });

    const app = createApp({
      db,
      dataDir: tmpDir,
      masterKeyHex: masterKey,
      webhookSecret: 'e2e-secret',
      maxOutboundAttachmentMb: 15,
      syncManager,
      sseHub,
      outboundRouter,
      sendQueue,
    });

    // 1. Configure single domain with 2 sender aliases & verify 2nd domain is rejected (409)
    const domainRes = await app.request('/api/domain', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'zvmail',
        slug: 'zvmail',
        domain: 'zvmail.example',
        color: '#2563EB',
        defaultIdentity: {
          email: 'sales@zvmail.example',
          displayName: 'Sales Team',
          isDefault: true,
        },
        provider: {
          providerType: 'resend',
          apiKey: 're_zvmail_key',
          dkimSelector: 'resend',
        },
      }),
    });
    expect(domainRes.status).toBe(201);
    const { domain: primaryDomain } = (await domainRes.json()) as {
      domain: { id: string; identities: Array<{ id: string }> };
    };

    const secondDomainRes = await app.request('/api/businesses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Second Domain',
        domain: 'other.example',
      }),
    });
    expect(secondDomainRes.status).toBe(409);

    const aliasRes = await app.request(`/api/businesses/${primaryDomain.id}/identities`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'hello@zvmail.example',
        displayName: 'Hello Team',
        isDefault: false,
      }),
    });
    expect(aliasRes.status).toBe(201);

    // 2. Trigger Sync -> pulls 3 messages into 2 threads & ACKs all 3 on Edge
    const syncRes = await app.request('/api/sync/trigger', { method: 'POST' });
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as { importedCount: number; ackedCount: number };
    expect(syncBody.importedCount).toBe(3);
    expect(syncBody.ackedCount).toBe(3);
    expect(ackedByLocal).toEqual(['e2e-1', 'e2e-2', 'e2e-3']);
    expect(edgeStore.size).toBe(0);

    // 3. Verify Inbox has 2 threads under the single domain
    const inboxRes = await app.request('/api/threads?folder=inbox');
    const inbox = (await inboxRes.json()) as {
      totalCount: number;
      items: Array<{ id: string; subject: string; messageCount: number; hasAttachments: boolean }>;
    };
    expect(inbox.totalCount).toBe(2);
    const kickoffThread = inbox.items.find((t) => t.subject === 'Project Kickoff Alpha')!;
    expect(kickoffThread.messageCount).toBe(2);
    expect(kickoffThread.hasAttachments).toBe(true);

    // 4. FTS5 search finds kickoff thread by attachment & body text
    const searchRes = await app.request('/api/threads?folder=all&q=kickoff+has:attachment');
    const search = (await searchRes.json()) as { totalCount: number };
    expect(search.totalCount).toBe(1);

    // 5. Fetch thread detail to get latest message ID for replying
    const threadDetailRes = await app.request(`/api/threads/${kickoffThread.id}`);
    const threadDetail = (await threadDetailRes.json()) as {
      id: string;
      messages: Array<{ id: string; rfcMessageId: string }>;
    };
    const latestMsg = threadDetail.messages[1]!;

    // 6. Send reply -> Undo within 5s window -> verify NOT sent
    const send1 = await app.request('/api/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        businessId: primaryDomain.id,
        identityId: primaryDomain.identities[0]!.id,
        threadId: threadDetail.id,
        replyToMessageId: latestMsg.id,
        to: [{ address: 'alice@customer.io' }],
        subject: 'Re: Project Kickoff Alpha',
        bodyHtml: '<p>Typo wait!</p>',
        bodyText: 'Typo wait!',
      }),
    });
    expect(send1.status).toBe(202);
    const q1 = (await send1.json()) as { queueId: string };

    const undoRes = await app.request(`/api/send/${q1.queueId}/undo`, { method: 'POST' });
    expect(undoRes.status).toBe(200);
    await sendQueue.processDueItems(new Date(Date.now() + 10_000).toISOString());
    expect(sentEmails).toHaveLength(0);

    // 7. Send final reply immediately -> verify outbound MIME headers & thread persistence
    const send2 = await app.request('/api/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        businessId: primaryDomain.id,
        identityId: primaryDomain.identities[0]!.id,
        threadId: threadDetail.id,
        replyToMessageId: latestMsg.id,
        to: [{ address: 'alice@customer.io' }],
        subject: 'Re: Project Kickoff Alpha',
        bodyHtml: '<p>Yes, Monday works great!</p>',
        bodyText: 'Yes, Monday works great!',
        immediate: true,
      }),
    });
    expect(send2.status).toBe(202);
    await sendQueue.processDueItems(new Date(Date.now() + 1_000).toISOString());

    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]?.messageId).toMatch(/@zvmail\.example>$/);
    expect(sentEmails[0]?.inReplyTo).toBe('<a2@customer.io>');
    expect(sentEmails[0]?.references).toContain('<a1@customer.io>');
    expect(sentEmails[0]?.references).toContain('<a2@customer.io>');

    // Verify thread now has 3 messages (2 inbound + 1 outbound)
    const afterReplyRes = await app.request(`/api/threads/${threadDetail.id}`);
    const afterReply = (await afterReplyRes.json()) as { messageCount: number };
    expect(afterReply.messageCount).toBe(3);
  });
});
