import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encryptJson } from '../crypto/vault.js';
import { createDbClient, type DbClient } from '../db/client.js';
import type { OutboundTransport } from '../outbound/providers/types.js';
import { OutboundRouter } from '../outbound/router.js';
import { OutboundSendQueue } from '../outbound/send-queue.js';
import { SseHub } from '../sse/hub.js';

describe('Outbound Send Queue (Undo-Send & Retry Backoff)', () => {
  let db: DbClient;
  let tmpDir: string;
  const masterKey = crypto.randomBytes(32).toString('hex');

  beforeEach(() => {
    db = createDbClient(':memory:');
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multibiz-queue-test-'));

    db.prepare(
      `INSERT INTO businesses (id, name, slug, domain, color)
       VALUES ('biz_a', 'Bisnis A', 'bisnis-a', 'bisnisa.com', '#2563EB')`,
    ).run();
    db.prepare(
      `INSERT INTO identities (id, business_id, email, display_name, is_default)
       VALUES ('id_a', 'biz_a', 'founder@bisnisa.com', 'Founder A', 1)`,
    ).run();

    const blob = encryptJson({ providerType: 'resend', apiKey: 're_test_123' }, masterKey);
    db.prepare(
      `INSERT INTO outbound_providers (id, business_id, provider_type, encrypted_config, iv, auth_tag)
       VALUES ('prov_a', 'biz_a', 'resend', ?, ?, ?)`,
    ).run(blob.encryptedConfig, blob.iv, blob.authTag);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('cancels a scheduled email when undone within the 5-second window', async () => {
    let sendCalls = 0;
    const mockTransport: OutboundTransport = {
      async send() {
        sendCalls += 1;
        return { providerMessageId: 'mock-id' };
      },
      async verify() {
        return { ok: true, message: 'ok' };
      },
    };

    const router = new OutboundRouter({ db, masterKeyHex: masterKey, transport: mockTransport });
    const queue = new OutboundSendQueue({
      db,
      dataDir: tmpDir,
      router,
      sseHub: new SseHub(),
      undoWindowMs: 5_000,
    });

    const queued = queue.enqueueSend({
      businessId: 'biz_a',
      identityId: 'id_a',
      to: [{ address: 'client@example.com' }],
      subject: 'Oops draft',
      bodyHtml: '<p>Wait</p>',
      bodyText: 'Wait',
    });

    expect(queued.status).toBe('scheduled');
    expect(queued.undoWindowMs).toBe(5_000);

    const undone = queue.undoSend(queued.queueId);
    expect(undone.cancelled).toBe(true);

    // Even after time passes, cancelled item must never be sent
    const future = new Date(Date.now() + 60_000).toISOString();
    await queue.processDueItems(future);
    expect(sendCalls).toBe(0);
  });

  it('sends due emails into sent folder and schedules retry on temporary failure', async () => {
    let attempts = 0;
    const mockTransport: OutboundTransport = {
      async send() {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('ECONNRESET temporary network error');
        }
        return { providerMessageId: 'resend_ok_99' };
      },
      async verify() {
        return { ok: true, message: 'ok' };
      },
    };

    const router = new OutboundRouter({ db, masterKeyHex: masterKey, transport: mockTransport });
    const queue = new OutboundSendQueue({
      db,
      dataDir: tmpDir,
      router,
      sseHub: new SseHub(),
    });

    const queued = queue.enqueueSend({
      businessId: 'biz_a',
      identityId: 'id_a',
      to: [{ address: 'partner@example.com' }],
      subject: 'Hello Partner',
      bodyHtml: '<p>Hi there</p>',
      bodyText: 'Hi there',
      immediate: true,
    });

    // First attempt fails -> rescheduled for retry
    await queue.processDueItems(new Date(Date.now() + 1000).toISOString());
    const afterFail = db
      .prepare(`SELECT status, attempts, last_error FROM outbound_queue WHERE id = ?`)
      .get(queued.queueId) as { status: string; attempts: number; last_error: string };

    expect(afterFail.status).toBe('scheduled');
    expect(afterFail.attempts).toBe(1);
    expect(afterFail.last_error).toContain('ECONNRESET');

    // Second attempt after backoff succeeds
    await queue.processDueItems(new Date(Date.now() + 120_000).toISOString());
    const afterOk = db
      .prepare(`SELECT status, attempts, provider_message_id FROM outbound_queue WHERE id = ?`)
      .get(queued.queueId) as { status: string; attempts: number; provider_message_id: string };

    expect(afterOk.status).toBe('sent');
    expect(afterOk.attempts).toBe(2);
    expect(afterOk.provider_message_id).toBe('resend_ok_99');

    const sentMsg = db
      .prepare(`SELECT direction, subject, raw_eml_path FROM messages WHERE business_id = 'biz_a'`)
      .get() as { direction: string; subject: string; raw_eml_path: string };

    expect(sentMsg.direction).toBe('outbound');
    expect(sentMsg.subject).toBe('Hello Partner');
    expect(fs.existsSync(path.join(tmpDir, sentMsg.raw_eml_path))).toBe(true);
  });
});
