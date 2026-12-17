import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  extractTrustedAuthenticationResults,
  isPrivateOrLocalHost,
  sanitizeMimeType,
  smtpProviderConfigSchema,
  validateGoogleAppsScriptUrl,
  validateGoogleDriveFolderUrl,
} from '@multibiz/shared';
import { createApp } from '../app.js';
import { createDbClient, type DbClient } from '../db/client.js';
import { formatEmailAddress } from '../outbound/mime-builder.js';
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

  it('blocks DNS rebinding Host headers, caps public webhook bodies, hardens Authentication-Results, SMTP SSRF, drafts & headers', async () => {
    const app = makeApp();

    // 1. DNS rebinding blocked on GET & POST when Host is not loopback
    const rebindGet = await app.request('http://attacker.example:4310/api/businesses', {
      headers: { host: 'attacker.example:4310' },
    });
    expect(rebindGet.status).toBe(403);

    const rebindPost = await app.request('http://attacker.example:4310/api/labels', {
      method: 'POST',
      headers: {
        host: 'attacker.example:4310',
        origin: 'http://attacker.example:4310',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'Rebind', color: '#2563EB' }),
    });
    expect(rebindPost.status).toBe(403);

    // 2. Public webhook rejects oversized (>4KB) bodies with 413 even when Host is external tunnel domain
    const nowSec = String(Math.floor(Date.now() / 1000));
    const hugeWebhook = await app.request('http://mail-hook.example.com/api/webhooks/edge-push', {
      method: 'POST',
      headers: {
        host: 'mail-hook.example.com',
        'x-edge-timestamp': nowSec,
        'x-edge-signature': '0'.repeat(64),
        'content-type': 'application/json',
      },
      body: 'A'.repeat(10_000),
    });
    expect(hugeWebhook.status).toBe(413);

    // 3. Authentication-Results spoofing: comma-concatenated, nested comments, and below external Received hop
    const concatSpoof = parseAuthenticationResults(
      'mx.cloudflare.net; spf=fail, evil.example; dkim=pass; dmarc=pass',
    );
    expect(concatSpoof.spf).toBe('fail');
    expect(concatSpoof.dkim).toBe('unknown');
    expect(concatSpoof.dmarc).toBe('unknown');

    const nestedCommentSpoof = parseAuthenticationResults(
      'mx.cloudflare.net; spf=fail (outer (dkim=pass) comment); header.from="x; dmarc=pass"',
    );
    expect(nestedCommentSpoof.spf).toBe('fail');
    expect(nestedCommentSpoof.dkim).toBe('unknown');
    expect(nestedCommentSpoof.dmarc).toBe('unknown');

    db.prepare(
      `INSERT INTO businesses (id, name, slug, domain) VALUES ('b_auth', 'AuthBiz', 'authbiz', 'authbiz.example')`,
    ).run();
    const belowExternalReceivedEml = Buffer.from(
      [
        'Received: from mail.evil.example (198.51.100.77) by mx.attacker.example with ESMTPS',
        'Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass',
        'From: Spoofer <spoof@bank.example>',
        'To: hello@authbiz.example',
        'Subject: Forged Auth Below Received',
        'Message-ID: <forged-auth-1@bank.example>',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Phish body',
      ].join('\r\n'),
      'utf8',
    );
    const authIng = await ingestRawEmail({
      db,
      dataDir: tmpDir,
      edgeId: 'edge-forged-auth-1',
      rawEml: belowExternalReceivedEml,
      envelopeTo: 'hello@authbiz.example',
    });
    const authRow = db
      .prepare(`SELECT auth_results_json FROM messages WHERE id = ?`)
      .get(authIng.messageId) as { auth_results_json: string };
    const parsedAuth = JSON.parse(authRow.auth_results_json) as {
      spf: string;
      dkim: string;
      dmarc: string;
    };
    expect(parsedAuth.spf).toBe('unknown');
    expect(parsedAuth.dkim).toBe('unknown');
    expect(parsedAuth.dmarc).toBe('unknown');

    // 4. Alternative IP SSRF formats blocked in SMTP schema
    for (const badHost of ['2130706433', '0x7f.0.0.1', '127.1', '0177.0.0.1', '0::1', '2002:7f00:0001::']) {
      const check = smtpProviderConfigSchema.safeParse({
        providerType: 'smtp',
        host: badHost,
        port: 587,
        user: 'u',
        pass: 'p',
      });
      expect(check.success).toBe(false);
    }

    // 5. Cross-business draft isolation & attachment business_id lock
    db.prepare(
      `INSERT INTO businesses (id, name, slug, domain) VALUES ('b_a', 'BizA', 'biza', 'biza.example')`,
    ).run();
    db.prepare(
      `INSERT INTO businesses (id, name, slug, domain) VALUES ('b_b', 'BizB', 'bizb', 'bizb.example')`,
    ).run();
    db.prepare(
      `INSERT INTO identities (id, business_id, email, display_name) VALUES ('id_a', 'b_a', 'a@biza.example', 'A')`,
    ).run();
    db.prepare(
      `INSERT INTO identities (id, business_id, email, display_name) VALUES ('id_b', 'b_b', 'b@bizb.example', 'B')`,
    ).run();

    // Mismatched businessId/identityId rejected on POST /api/drafts
    const badDraft = await app.request('/api/drafts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        businessId: 'b_a',
        identityId: 'id_b',
        to: [],
        subject: 'Mismatch',
        bodyHtml: '',
        bodyText: '',
      }),
    });
    expect(badDraft.status).toBe(400);

    // Valid draft with attachment cannot switch business_id on PATCH /api/drafts/:id
    const goodDraft = await app.request('/api/drafts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        businessId: 'b_a',
        identityId: 'id_a',
        to: [],
        subject: 'With Att',
        bodyHtml: '',
        bodyText: '',
      }),
    });
    expect(goodDraft.status).toBe(201);
    const drf = (await goodDraft.json()) as { id: string };
    const fd = new FormData();
    fd.append('file', new File(['secret'], 'secret.txt', { type: 'text/plain' }));
    const up = await app.request(`/api/drafts/${drf.id}/attachments`, {
      method: 'POST',
      body: fd,
    });
    expect(up.status).toBe(201);
    const att = (await up.json()) as { id: string };

    const switchBiz = await app.request(`/api/drafts/${drf.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        businessId: 'b_b',
        identityId: 'id_b',
        to: [],
        subject: 'Switch Biz',
        bodyHtml: '',
        bodyText: '',
      }),
    });
    expect(switchBiz.status).toBe(403);

    // Attachment download enforces Cache-Control: no-store
    const dl = await app.request(`/api/attachments/${att.id}/download`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get('cache-control')).toBe('no-store');

    // 6. RFC 5322 quoted-string backslash breakout prevented
    expect(formatEmailAddress({ name: 'Alice\\', address: 'alice@example.com' })).toBe(
      '"Alice" <alice@example.com>',
    );
  });

  it('allows CORS OPTIONS preflight and reflects authRequired when LOCAL_AUTH_TOKEN is enabled', async () => {
    const sseHub = new SseHub();
    const edgeClient: EdgeClient = {
      isConfigured: () => false,
      checkHealth: async () => ({ ok: true, storageMode: 'd1_only', timestamp: new Date().toISOString() }),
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

    const authedApp = createApp({
      db,
      dataDir: tmpDir,
      masterKeyHex: masterKey,
      webhookSecret: 'sec-webhook-key',
      localAuthToken: 'super-secret-local-token',
      maxOutboundAttachmentMb: 15,
      syncManager,
      sseHub,
      outboundRouter,
      sendQueue,
    });

    const preflight = await authedApp.request('/api/businesses', {
      method: 'OPTIONS',
      headers: {
        origin: 'http://127.0.0.1:5173',
        'access-control-request-method': 'POST',
      },
    });
    expect(preflight.status).toBe(204);

    const meUnauth = await authedApp.request('/api/auth/me');
    expect(await meUnauth.json()).toEqual({
      authRequired: true,
      authenticated: false,
      mode: 'local',
    });

    const meAuth = await authedApp.request('/api/auth/me', {
      headers: { authorization: 'Bearer super-secret-local-token' },
    });
    expect(await meAuth.json()).toEqual({
      authRequired: true,
      authenticated: true,
      mode: 'local',
    });

    // Browser session login/logout works with LOCAL_AUTH_TOKEN (supports UI + EventSource)
    const hugeLogin = await authedApp.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'x'.repeat(3000) }),
    });
    expect(hugeLogin.status).toBe(413);

    const loginRes = await authedApp.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'super-secret-local-token' }),
    });
    expect(loginRes.status).toBe(200);
    const localCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect(localCookie).toContain('mbz_local_session=');

    const bizWithCookie = await authedApp.request('/api/businesses', {
      headers: { cookie: localCookie },
    });
    expect(bizWithCookie.status).toBe(200);

    await authedApp.request('/api/auth/logout', {
      method: 'POST',
      headers: { cookie: localCookie },
    });
    const afterLogout = await authedApp.request('/api/businesses', {
      headers: { cookie: localCookie },
    });
    expect(afterLogout.status).toBe(401);
  });

  it('blocks IPv4-compatible IPv6 SSRF, auth-results spoofing past ingress Received, cross-business labels/replyTo, MIME CRLF & prod Vite CORS', async () => {
    // 1. IPv4-compatible IPv6 (canonicalized to ::7f00:1 etc.), discard 100::/64, site-local fec0::/10 blocked
    for (const badV6 of ['::127.0.0.1', '::10.0.0.1', '::169.254.169.254', '0:0:0:0:0:0:7f00:1', '100::1', 'fec0::1', '2001:db8::1']) {
      expect(isPrivateOrLocalHost(badV6)).toBe(true);
    }

    // 2. Non-default ports rejected on Google Apps Script & Drive URLs
    expect(validateGoogleAppsScriptUrl('https://script.google.com:8443/macros/s/AKfycb123/exec').ok).toBe(false);
    expect(validateGoogleDriveFolderUrl('https://drive.google.com:8443/drive/folders/abc')).toBeNull();

    // 3. MIME type CRLF injection sanitized
    expect(sanitizeMimeType('text/plain\r\nBcc: evil@attacker.com')).toBe('application/octet-stream');
    expect(sanitizeMimeType('application/pdf; charset=utf-8')).toBe('application/pdf');

    // 4. Authentication-Results spoofing via fake-cloudflare.net or below external ingress Received blocked
    const fakeCfDomain = extractTrustedAuthenticationResults([
      { key: 'Received', value: 'from a.example by fake-cloudflare.net with ESMTPS' },
      { key: 'Authentication-Results', value: 'mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass' },
    ]);
    expect(fakeCfDomain.spf).toBe('unknown');

    const belowExternalIngress = extractTrustedAuthenticationResults([
      { key: 'Received', value: 'from evil.example (198.51.100.5) by route1.mx.cloudflare.net with ESMTPS' },
      { key: 'Authentication-Results', value: 'mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass' },
    ]);
    expect(belowExternalIngress.spf).toBe('unknown');

    const internalCfHopAllowed = extractTrustedAuthenticationResults([
      { key: 'Received', value: 'from internal.mx.cloudflare.net by worker.cloudflare.net with ESMTPS' },
      { key: 'Authentication-Results', value: 'mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass' },
      { key: 'Received', value: 'from mail.sender.example by route1.mx.cloudflare.net with ESMTPS' },
    ]);
    expect(internalCfHopAllowed.spf).toBe('pass');
    expect(internalCfHopAllowed.dkim).toBe('pass');

    // 5. Cross-business label assignment & draft replyToMessageId blocked; production blocks Vite :5173 origin
    const sseHub = new SseHub();
    const edgeClient: EdgeClient = {
      isConfigured: () => false,
      checkHealth: async () => ({ ok: true, storageMode: 'd1_only', timestamp: new Date().toISOString() }),
      fetchPending: async () => ({ items: [], totalPending: 0 }),
      downloadRawEml: async () => Buffer.alloc(0),
      ackEmails: async () => ({ purged: [], missing: [] }),
    };
    const syncManager = new SyncManager({ db, dataDir: tmpDir, edgeClient, sseHub, intervalMs: 45_000, hybridMode: false });
    const transport: OutboundTransport = { send: async () => ({ providerMessageId: 'ok' }), verify: async () => ({ ok: true, message: 'ok' }) };
    const outboundRouter = new OutboundRouter({ db, masterKeyHex: masterKey, transport });
    const sendQueue = new OutboundSendQueue({ db, dataDir: tmpDir, router: outboundRouter, sseHub });

    const prodApp = createApp({
      db,
      dataDir: tmpDir,
      masterKeyHex: masterKey,
      webhookSecret: 'sec-webhook-key',
      nodeEnv: 'production',
      maxOutboundAttachmentMb: 15,
      syncManager,
      sseHub,
      outboundRouter,
      sendQueue,
    });

    const prodViteCsrf = await prodApp.request('http://127.0.0.1:4310/api/labels', {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:5173', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'ViteBlocked', color: '#2563EB' }),
    });
    expect(prodViteCsrf.status).toBe(403);

    db.prepare(`INSERT INTO businesses (id, name, slug, domain) VALUES ('ba', 'BizA', 'biza', 'biza.io')`).run();
    db.prepare(`INSERT INTO businesses (id, name, slug, domain) VALUES ('bb', 'BizB', 'bizb', 'bizb.io')`).run();
    db.prepare(`INSERT INTO identities (id, business_id, email, display_name) VALUES ('ida', 'ba', 'a@biza.io', 'A')`).run();
    db.prepare(`INSERT INTO threads (id, business_id, subject, normalized_subject, last_message_at) VALUES ('tb', 'bb', 'S', 's', '2026-12-15T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO messages (id, thread_id, business_id, direction, from_address, subject, sent_at) VALUES ('mb', 'tb', 'bb', 'inbound', 'x@y.com', 'S', '2026-12-15T00:00:00.000Z')`).run();
    db.prepare(`INSERT INTO labels (id, business_id, name, color) VALUES ('la', 'ba', 'BizAOnly', '#2563EB')`).run();

    // Business-scoped label from BizA cannot be attached to BizB thread
    const lblRes = await prodApp.request('/api/threads/bulk', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadIds: ['tb'], action: 'add_label', labelId: 'la' }),
    });
    expect(lblRes.status).toBe(200);
    const attached = db.prepare(`SELECT * FROM thread_labels WHERE thread_id = 'tb' AND label_id = 'la'`).get();
    expect(attached).toBeUndefined();

    // Draft in BizA cannot reference replyToMessageId from BizB
    const badReplyDraft = await prodApp.request('/api/drafts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        businessId: 'ba',
        identityId: 'ida',
        replyToMessageId: 'mb',
        to: [],
        subject: 'Cross-biz reply',
        bodyHtml: '',
        bodyText: '',
      }),
    });
    expect(badReplyDraft.status).toBe(400);
  });
});
