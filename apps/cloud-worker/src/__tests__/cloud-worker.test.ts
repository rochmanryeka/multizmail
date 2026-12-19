import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleCloudInboundEmail } from '../email-handler.js';
import { createCloudApp } from '../index.js';
import type { CloudEnv, IncomingEmailMessage } from '../types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_SQL = [
  fs.readFileSync(path.resolve(__dirname, '../../migrations/0001_cloud_init.sql'), 'utf8'),
  fs.readFileSync(path.resolve(__dirname, '../../migrations/0002_security_hardening.sql'), 'utf8'),
  fs.readFileSync(path.resolve(__dirname, '../../migrations/0003_drive_sync.sql'), 'utf8'),
].join('\n');

/**
 * Real SQLite-backed D1Database adapter for deterministic testing of all SQL & FTS5 queries.
 */
function createSqliteD1(): { db: D1Database; raw: Database.Database } {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  sqlite.exec(MIGRATION_SQL);

  function makePrepared(sql: string, params: unknown[] = []) {
    return {
      bind(...nextParams: unknown[]) {
        return makePrepared(sql, nextParams);
      },
      async run() {
        const info = sqlite.prepare(sql).run(...params);
        return { success: true, meta: { changes: info.changes } };
      },
      async first<T>() {
        const row = sqlite.prepare(sql).get(...params);
        return (row ?? null) as T | null;
      },
      async all<T>() {
        const results = sqlite.prepare(sql).all(...params);
        return { success: true, results: results as T[] };
      },
    };
  }

  const d1 = {
    prepare(sql: string) {
      return makePrepared(sql);
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) {
      const results = [];
      const tx = sqlite.transaction(() => {
        // Executed synchronously below via prepared statements; run sequentially
      });
      tx();
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      return results;
    },
  };

  return { db: d1 as unknown as D1Database, raw: sqlite };
}

function makeIncomingEmail(rawText: string, from: string, to: string): IncomingEmailMessage {
  const bytes = new TextEncoder().encode(rawText);
  const headers = new Headers();
  const raw = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return {
    from,
    to,
    headers,
    raw,
    rawSize: bytes.byteLength,
    setReject() {},
  };
}

describe('Full-Cloud Cloudflare Worker (Free Tier D1 + HTTP Relays)', () => {
  let sqliteDb: Database.Database;
  let env: CloudEnv;
  const masterKey = crypto.randomBytes(32).toString('hex');

  beforeEach(() => {
    const adapter = createSqliteD1();
    sqliteDb = adapter.raw;
    env = {
      DB: adapter.db,
      STORAGE_MODE: 'd1_only',
      MAX_OUTBOUND_ATTACHMENT_MB: '10',
      APP_MASTER_KEY: masterKey,
      ADMIN_PASSWORD: 'cloud-super-password-2026',
    };
  });

  afterEach(() => {
    sqliteDb.close();
  });

  async function loginAndGetCookie(app: ReturnType<typeof createCloudApp>): Promise<string> {
    const res = await app.fetch(
      new Request('https://mail.example.com/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'cloud-super-password-2026' }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('mbz_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    return setCookie.split(';')[0]!;
  }

  it('enforces HttpOnly signed cookie login and blocks unauthenticated API calls', async () => {
    const app = createCloudApp();

    const unauth = await app.fetch(new Request('https://mail.example.com/api/businesses'), env);
    expect(unauth.status).toBe(401);

    const badLogin = await app.fetch(
      new Request('https://mail.example.com/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'wrong-password' }),
      }),
      env,
    );
    expect(badLogin.status).toBe(401);

    const cookie = await loginAndGetCookie(app);
    const okRes = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        headers: { cookie },
      }),
      env,
    );
    expect(okRes.status).toBe(200);
  });

  it('handles inbound multipart email, attachment download, threading, un-archive & FTS5 search on D1', async () => {
    const app = createCloudApp();
    const cookie = await loginAndGetCookie(app);

    // Create business
    const bizRes = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'Zavi Cloud',
          slug: 'zavi-cloud',
          domain: 'zavicloud.com',
          color: '#2563EB',
          defaultIdentity: {
            email: 'sales@zavicloud.com',
            displayName: 'Zavi Sales',
            isDefault: true,
          },
        }),
      }),
      env,
    );
    expect(bizRes.status).toBe(201);

    const boundary = '----CLOUD_BOUNDARY';
    const initialEml = [
      'From: Budi Client <budi@client.io>',
      'To: sales@zavicloud.com',
      'Subject: Quotation Cloud App',
      'Date: Tue, 15 Dec 2026 08:00:00 +0000',
      'Message-ID: <cloud-1@client.io>',
      'Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass',
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Halo Zavi, minta quotation untuk proyek cloud.</p>',
      `--${boundary}`,
      'Content-Type: text/plain; name="spec.txt"',
      'Content-Disposition: attachment; filename="spec.txt"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('Cloud spec contents', 'utf8').toString('base64'),
      `--${boundary}--`,
    ].join('\r\n');

    const first = await handleCloudInboundEmail(
      makeIncomingEmail(initialEml, 'budi@client.io', 'sales@zavicloud.com'),
      env,
    );
    expect(first.status).toBe('imported');

    // Duplicate delivery is idempotent
    const dup = await handleCloudInboundEmail(
      makeIncomingEmail(initialEml, 'budi@client.io', 'sales@zavicloud.com'),
      env,
    );
    expect(dup.status).toBe('duplicate');

    // Archive thread, then receive reply -> unarchives to inbox & merges into same thread
    await app.fetch(
      new Request('https://mail.example.com/api/threads/bulk', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ threadIds: [first.threadId], action: 'archive' }),
      }),
      env,
    );

    const replyEml = [
      'From: Budi Client <budi@client.io>',
      'To: sales@zavicloud.com',
      'Subject: Re: Quotation Cloud App',
      'Date: Tue, 15 Dec 2026 09:00:00 +0000',
      'Message-ID: <cloud-2@client.io>',
      'In-Reply-To: <cloud-1@client.io>',
      'References: <cloud-1@client.io>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Tambahan: mohon estimasi juga.',
    ].join('\r\n');

    const second = await handleCloudInboundEmail(
      makeIncomingEmail(replyEml, 'budi@client.io', 'sales@zavicloud.com'),
      env,
    );
    expect(second.threadId).toBe(first.threadId);

    // Search via FTS5 + Gmail operators
    const searchRes = await app.fetch(
      new Request(
        'https://mail.example.com/api/threads?folder=inbox&q=from:budi@client.io+has:attachment+estimasi',
        { headers: { cookie } },
      ),
      env,
    );
    const searchJson = (await searchRes.json()) as {
      totalCount: number;
      items: Array<{ id: string; messageCount: number }>;
    };
    expect(searchJson.totalCount).toBe(1);
    expect(searchJson.items[0]?.messageCount).toBe(2);

    // Download attachment & Show Original
    const detailRes = await app.fetch(
      new Request(`https://mail.example.com/api/threads/${first.threadId}`, {
        headers: { cookie },
      }),
      env,
    );
    const detail = (await detailRes.json()) as {
      messages: Array<{ id: string; attachments: Array<{ downloadUrl: string }> }>;
    };
    const attUrl = detail.messages[0]!.attachments[0]!.downloadUrl;
    const dlRes = await app.fetch(
      new Request(`https://mail.example.com${attUrl}`, { headers: { cookie } }),
      env,
    );
    expect(dlRes.status).toBe(200);
    expect(await dlRes.text()).toBe('Cloud spec contents');

    const origRes = await app.fetch(
      new Request(`https://mail.example.com/api/messages/${detail.messages[0]!.id}/original`, {
        headers: { cookie },
      }),
      env,
    );
    const origJson = (await origRes.json()) as { rawEml: string; authResults: { spf: string } };
    expect(origJson.rawEml).toContain('Quotation Cloud App');
    expect(origJson.authResults.spf).toBe('pass');
  });

  it('dispatches outbound mail via Brevo, SMTP2GO, and Custom HTTP Relay APIs + DoH DNS check', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();

      // Mock Cloudflare DoH DNS queries
      if (url.startsWith('https://cloudflare-dns.com/dns-query')) {
        if (url.includes('type=MX')) {
          return new Response(
            JSON.stringify({ Status: 0, Answer: [{ data: '13 route1.mx.cloudflare.net.' }] }),
          );
        }
        if (url.includes('_dmarc.')) {
          return new Response(
            JSON.stringify({ Status: 0, Answer: [{ data: '"v=DMARC1; p=quarantine; pct=100"' }] }),
          );
        }
        if (url.includes('._domainkey.')) {
          return new Response(
            JSON.stringify({ Status: 0, Answer: [{ data: '"v=DKIM1; k=rsa; p=ABC123"' }] }),
          );
        }
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ data: '"v=spf1 include:_spf.mx.cloudflare.net include:spf.smtp2go.com ~all"' }],
          }),
        );
      }

      const headersObj: Record<string, string> = {};
      if (init?.headers && typeof init.headers === 'object') {
        for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
          headersObj[k.toLowerCase()] = String(v);
        }
      }
      calls.push({
        url,
        headers: headersObj,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });

      return new Response(JSON.stringify({ id: 'relay_msg_1', data: { email_id: 's2g_1' } }), {
        status: 200,
      });
    };

    const app = createCloudApp(mockFetch);
    const cookie = await loginAndGetCookie(app);

    const bizRes = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'Relay Biz',
          domain: 'relaybiz.id',
          color: '#059669',
          defaultIdentity: {
            email: 'halo@relaybiz.id',
            displayName: 'Halo RelayBiz',
            isDefault: true,
          },
        }),
      }),
      env,
    );
    const biz = (await bizRes.json()) as { id: string; identities: Array<{ id: string }> };

    // 1. Configure SMTP2GO API & send
    const putS2g = await app.fetch(
      new Request(`https://mail.example.com/api/businesses/${biz.id}/provider`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          providerType: 'smtp2go',
          apiKey: 'api-SMTP2GO-SECRET-KEY',
          dkimSelector: 's1',
        }),
      }),
      env,
    );
    expect(putS2g.status).toBe(200);
    expect(await putS2g.text()).not.toContain('api-SMTP2GO-SECRET-KEY');

    const sendS2g = await app.fetch(
      new Request('https://mail.example.com/api/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          businessId: biz.id,
          identityId: biz.identities[0]!.id,
          to: [{ address: 'dest@example.com' }],
          subject: 'Hello via SMTP2GO',
          bodyHtml: '<p>Test SMTP2GO</p>',
          bodyText: 'Test SMTP2GO',
          immediate: true,
        }),
      }),
      env,
    );
    expect(sendS2g.status).toBe(202);
    expect(calls[0]?.url).toBe('https://api.smtp2go.com/v3/email/send');
    expect(calls[0]?.headers['x-smtp2go-api-key']).toBe('api-SMTP2GO-SECRET-KEY');

    // 2. Switch to Custom HTTP Relay & send
    await app.fetch(
      new Request(`https://mail.example.com/api/businesses/${biz.id}/provider`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          providerType: 'custom_http',
          endpointUrl: 'https://my-custom-relay.example.com/v1/send',
          authHeaderName: 'X-Custom-Token',
          authHeaderPrefix: 'Token ',
          apiKey: 'CUSTOM_SECRET_999',
          payloadFormat: 'standard',
          dkimSelector: 's1',
        }),
      }),
      env,
    );

    const sendCustom = await app.fetch(
      new Request('https://mail.example.com/api/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          businessId: biz.id,
          identityId: biz.identities[0]!.id,
          to: [{ address: 'dest2@example.com' }],
          subject: 'Hello via Custom HTTP',
          bodyHtml: '<p>Custom Relay</p>',
          bodyText: 'Custom Relay',
          immediate: true,
        }),
      }),
      env,
    );
    expect(sendCustom.status).toBe(202);
    expect(calls[1]?.url).toBe('https://my-custom-relay.example.com/v1/send');
    expect(calls[1]?.headers['x-custom-token']).toBe('Token CUSTOM_SECRET_999');

    // 3. DNS Check via Cloudflare DoH scores 100/100
    const dnsRes = await app.fetch(
      new Request(`https://mail.example.com/api/businesses/${biz.id}/dns-check`, {
        headers: { cookie },
      }),
      env,
    );
    expect(dnsRes.status).toBe(200);
    const dnsJson = (await dnsRes.json()) as { score: number };
    expect(dnsJson.score).toBe(100);
  });

  it('enforces login brute-force rate limiting, server-side logout revocation, CSRF origin check, SSRF guard & attachment sandboxing', async () => {
    const app = createCloudApp();

    // 1. Login brute-force rate limit (5 failures -> 429 lockout)
    for (let i = 1; i <= 4; i++) {
      const fail = await app.fetch(
        new Request('https://mail.example.com/api/auth/login', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-connecting-ip': '203.0.113.10',
          },
          body: JSON.stringify({ password: `bad-${i}` }),
        }),
        env,
      );
      expect(fail.status).toBe(401);
    }

    const fifth = await app.fetch(
      new Request('https://mail.example.com/api/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '203.0.113.10',
        },
        body: JSON.stringify({ password: 'bad-5' }),
      }),
      env,
    );
    expect(fifth.status).toBe(429);
    expect(fifth.headers.get('retry-after')).toBeTruthy();

    // Locked IP cannot log in even with valid password during lockout
    const blockedValid = await app.fetch(
      new Request('https://mail.example.com/api/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '203.0.113.10',
        },
        body: JSON.stringify({ password: 'cloud-super-password-2026' }),
      }),
      env,
    );
    expect(blockedValid.status).toBe(429);

    // 2. Different IP logs in cleanly, then server-side logout revokes cookie replay
    const loginRes = await app.fetch(
      new Request('https://mail.example.com/api/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '198.51.100.22',
        },
        body: JSON.stringify({ password: 'cloud-super-password-2026' }),
      }),
      env,
    );
    expect(loginRes.status).toBe(200);
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;

    // 3. Cross-origin CSRF mutation is blocked (403)
    const csrfRes = await app.fetch(
      new Request('https://mail.example.com/api/labels', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example',
          cookie,
        },
        body: JSON.stringify({ name: 'Pwned', color: '#2563EB' }),
      }),
      env,
    );
    expect(csrfRes.status).toBe(403);

    // 4. SSRF & plaintext HTTP blocked on Custom HTTP Relay
    const bizRes = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ name: 'SecBiz', domain: 'secbiz.id', color: '#2563EB' }),
      }),
      env,
    );
    const biz = (await bizRes.json()) as { id: string };

    for (const badUrl of [
      'http://relay.example.com/send',
      'https://127.0.0.1/send',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost:8080/send',
    ]) {
      const badProv = await app.fetch(
        new Request(`https://mail.example.com/api/businesses/${biz.id}/provider`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({
            providerType: 'custom_http',
            endpointUrl: badUrl,
            authHeaderName: 'Authorization',
            authHeaderPrefix: 'Bearer ',
            apiKey: 'secret',
            payloadFormat: 'standard',
            dkimSelector: 's1',
          }),
        }),
        env,
      );
      expect(badProv.status).toBe(400);
    }

    // 5. Attachment download forces octet-stream + CSP sandbox on HTML/SVG attachments
    const boundary = '----SEC_BOUNDARY';
    const htmlAttEml = [
      'From: Attacker <att@example.net>',
      'To: hello@secbiz.id',
      'Subject: HTML attachment test',
      'Date: Wed, 16 Dec 2026 08:00:00 +0000',
      'Message-ID: <sec-att-1@example.net>',
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      'See attached.',
      `--${boundary}`,
      'Content-Type: text/html; name="page.html"',
      'Content-Disposition: attachment; filename="page.html"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('<script>alert(1)</script>', 'utf8').toString('base64'),
      `--${boundary}--`,
    ].join('\r\n');

    const ingested = await handleCloudInboundEmail(
      makeIncomingEmail(htmlAttEml, 'att@example.net', 'hello@secbiz.id'),
      env,
    );
    expect(ingested.status).toBe('imported');

    const threadRes = await app.fetch(
      new Request(`https://mail.example.com/api/threads/${ingested.threadId}`, {
        headers: { cookie },
      }),
      env,
    );
    const threadJson = (await threadRes.json()) as {
      messages: Array<{ attachments: Array<{ downloadUrl: string }> }>;
    };
    const dlRes = await app.fetch(
      new Request(`https://mail.example.com${threadJson.messages[0]!.attachments[0]!.downloadUrl}`, {
        headers: { cookie },
      }),
      env,
    );
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(dlRes.headers.get('content-disposition')).toContain('attachment;');
    expect(dlRes.headers.get('content-security-policy')).toContain('sandbox');

    // 6. Oversized inbound email (>20 MB) is rejected before buffering
    let rejectedReason = '';
    const hugeMsg: IncomingEmailMessage = {
      ...makeIncomingEmail('From: a@b.com\r\n\r\nhi', 'a@b.com', 'hello@secbiz.id'),
      rawSize: 25 * 1024 * 1024,
      setReject(reason: string) {
        rejectedReason = reason;
      },
    };
    const hugeRes = await handleCloudInboundEmail(hugeMsg, env);
    expect(hugeRes.status).toBe('rejected');
    expect(rejectedReason).toContain('20 MB');

    // 7. Logout revokes session server-side so replaying old cookie fails with 401
    const logoutRes = await app.fetch(
      new Request('https://mail.example.com/api/auth/logout', {
        method: 'POST',
        headers: { cookie },
      }),
      env,
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Secure');

    const replayRes = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        headers: { cookie },
      }),
      env,
    );
    expect(replayRes.status).toBe(401);
  });

  it('blocks spoofed Authentication-Results, cross-business routing hijack, date pinning, attachment IDOR, password-rotation replay, D1 >100 bulk params & extended SSRF', async () => {
    const app = createCloudApp();
    const cookie = await loginAndGetCookie(app);
    expect(cookie.startsWith('__Host-mbz_session=')).toBe(true);

    // Create Business A and Business B
    const bizARes = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'Biz A',
          domain: 'biza.example',
          color: '#2563EB',
          defaultIdentity: { email: 'info@biza.example', displayName: 'Biz A', isDefault: true },
        }),
      }),
      env,
    );
    const bizA = (await bizARes.json()) as { id: string; identities: Array<{ id: string }> };

    // Seed a legacy secondary row directly in SQLite to verify DB-level isolation defenses
    sqliteDb
      .prepare(
        `INSERT INTO businesses (id, name, slug, domain, color, is_active, is_system)
         VALUES ('biz_legacy_b', 'Biz B', 'biz-b', 'bizb.example', '#059669', 1, 0)`,
      )
      .run();
    sqliteDb
      .prepare(
        `INSERT INTO identities (id, business_id, email, display_name, is_default)
         VALUES ('id_legacy_b', 'biz_legacy_b', 'ceo@bizb.example', 'Biz B CEO', 1)`,
      )
      .run();
    const bizB = { id: 'biz_legacy_b', identities: [{ id: 'id_legacy_b' }] };

    // 1. Cross-business routing hijack + spoofed Authentication-Results + future Date pinning
    const spoofedEml = [
      'From: Phisher <phish@evil.example>',
      'To: ceo@bizb.example',
      'Delivered-To: ceo@bizb.example',
      'Subject: Urgent Wire Transfer',
      'Date: Fri, 01 Jan 2099 00:00:00 +0000',
      'Message-ID: <spoof-1@evil.example>',
      'Authentication-Results: evil.example; spf=pass; dkim=pass; dmarc=pass',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Forged email sent to catch-all on Biz A but claiming To: ceo@bizb.example.',
    ].join('\r\n');

    const ingested = await handleCloudInboundEmail(
      makeIncomingEmail(spoofedEml, 'phish@evil.example', 'catchall@biza.example'),
      env,
    );
    expect(ingested.status).toBe('imported');

    const msgRow = sqliteDb
      .prepare(`SELECT business_id, identity_id, auth_results_json, sent_at FROM messages WHERE id = ?`)
      .get(ingested.messageId) as {
      business_id: string;
      identity_id: string | null;
      auth_results_json: string;
      sent_at: string;
    };
    // Must stay strictly in Biz A, NOT hijacked into Biz B
    expect(msgRow.business_id).toBe(bizA.id);
    expect(msgRow.identity_id).toBeNull();
    // Spoofed auth header from untrusted domain must be ignored
    const auth = JSON.parse(msgRow.auth_results_json) as { spf: string; dkim: string; dmarc: string };
    expect(auth.spf).toBe('unknown');
    expect(auth.dkim).toBe('unknown');
    expect(auth.dmarc).toBe('unknown');
    // Future date 2099 must be clamped near current time
    expect(new Date(msgRow.sent_at).getUTCFullYear()).toBeLessThan(2030);

    // 2. Unrelated external sender using same subject must NOT hijack existing thread
    const secondSenderEml = [
      'From: Other Sender <other@another.example>',
      'To: info@biza.example',
      'Subject: Re: Urgent Wire Transfer',
      'Message-ID: <other-1@another.example>',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Attempting subject-based thread hijack.',
    ].join('\r\n');
    const secondIngested = await handleCloudInboundEmail(
      makeIncomingEmail(secondSenderEml, 'other@another.example', 'info@biza.example'),
      env,
    );
    expect(secondIngested.threadId).not.toBe(ingested.threadId);

    // 3. Cross-business attachment IDOR blocked on POST /api/send
    const draftARes = await app.fetch(
      new Request('https://mail.example.com/api/drafts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          businessId: bizA.id,
          identityId: bizA.identities[0]!.id,
          to: [{ address: 'client@example.com' }],
          subject: 'Secret Draft A',
          bodyHtml: '<p>Secret</p>',
          bodyText: 'Secret',
        }),
      }),
      env,
    );
    const draftA = (await draftARes.json()) as { id: string };
    const fd = new FormData();
    fd.append('file', new File(['confidential-A'], 'secret.txt', { type: 'text/plain' }));
    const upRes = await app.fetch(
      new Request(`https://mail.example.com/api/drafts/${draftA.id}/attachments`, {
        method: 'POST',
        headers: { cookie },
        body: fd,
      }),
      env,
    );
    expect(upRes.status).toBe(201);
    const attA = (await upRes.json()) as { id: string };

    // Configure provider on Biz B then attempt to exfiltrate Biz A's draft attachment
    await app.fetch(
      new Request(`https://mail.example.com/api/businesses/${bizB.id}/provider`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ providerType: 'brevo', apiKey: 'xkeysib-test', dkimSelector: 'mail' }),
      }),
      env,
    );
    const idorSend = await app.fetch(
      new Request('https://mail.example.com/api/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          businessId: bizB.id,
          identityId: bizB.identities[0]!.id,
          to: [{ address: 'exfil@evil.example' }],
          subject: 'Steal attachment',
          bodyHtml: '<p>x</p>',
          bodyText: 'x',
          attachmentIds: [attA.id],
          immediate: true,
        }),
      }),
      env,
    );
    expect(idorSend.status).toBe(403);

    // 4. Extended SSRF & SMTP port 25 / private host checks + invalid dkimSelector + text/plain CSRF
    for (const badUrl of [
      'https://localhost./send',
      'https://metadata.google.internal./send',
      'https://[fe90::1]/send',
      'https://224.0.0.1/send',
    ]) {
      const r = await app.fetch(
        new Request(`https://mail.example.com/api/businesses/${bizA.id}/provider`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({
            providerType: 'custom_http',
            endpointUrl: badUrl,
            authHeaderName: 'Authorization',
            authHeaderPrefix: 'Bearer ',
            apiKey: 'secret',
            payloadFormat: 'standard',
            dkimSelector: 's1',
          }),
        }),
        env,
      );
      expect(r.status).toBe(400);
    }

    const badSmtp = await app.fetch(
      new Request(`https://mail.example.com/api/businesses/${bizA.id}/provider`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          providerType: 'smtp',
          host: 'smtp.example.com',
          port: 25,
          user: 'u',
          pass: 'p',
          dkimSelector: 'default',
        }),
      }),
      env,
    );
    expect(badSmtp.status).toBe(400);

    const badDns = await app.fetch(
      new Request(`https://mail.example.com/api/businesses/${bizA.id}/dns-check?dkimSelector=bad!sel`, {
        headers: { cookie },
      }),
      env,
    );
    expect(badDns.status).toBe(400);

    const simplePostCsrf = await app.fetch(
      new Request('https://mail.example.com/api/labels', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', cookie },
        body: JSON.stringify({ name: 'Sneaky', color: '#2563EB' }),
      }),
      env,
    );
    expect(simplePostCsrf.status).toBe(415);

    const badJson = await app.fetch(
      new Request('https://mail.example.com/api/labels', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: '{not-valid-json',
      }),
      env,
    );
    expect(badJson.status).toBe(400);

    // 5. Bulk action with 120 threadIds succeeds (chunked under D1 100 bind-param limit)
    const manyIds = Array.from({ length: 120 }, (_, i) => `thr_dummy_${i}`);
    const bulkRes = await app.fetch(
      new Request('https://mail.example.com/api/threads/bulk', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ threadIds: manyIds, action: 'archive' }),
      }),
      env,
    );
    expect(bulkRes.status).toBe(200);

    // 6. Rotating ADMIN_PASSWORD immediately invalidates existing sessions
    const rotatedEnv: CloudEnv = { ...env, ADMIN_PASSWORD: 'brand-new-rotated-password-2026' };
    const afterRotate = await app.fetch(
      new Request('https://mail.example.com/api/businesses', { headers: { cookie } }),
      rotatedEnv,
    );
    expect(afterRotate.status).toBe(401);
  });

  it('archives inbound and outbound emails (.eml + json + attachments) to Google Drive via HMAC-signed Apps Script bridge with safe 302 handling', async () => {
    const drivePosts: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();

      // Simulate Google Apps Script POST -> 302 redirect to script.googleusercontent.com
      if (url === 'https://script.google.com/macros/s/AKfycbTestBridge123/exec') {
        const parsedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        drivePosts.push(parsedBody);
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://script.googleusercontent.com/macros/echo?user_content_key=mock',
          },
        });
      }

      if (url.startsWith('https://script.googleusercontent.com/macros/echo')) {
        const last = drivePosts[drivePosts.length - 1]!;
        if (last.action === 'ping') {
          return new Response(
            JSON.stringify({
              ok: true,
              message: 'Connected to Google Drive folder "zvmail Archive"',
              rootFolderUrl: 'https://drive.google.com/drive/folders/root123',
              accountEmail: 'zavigrid@gmail.com',
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            rootFolderUrl: 'https://drive.google.com/drive/folders/root123',
            folderUrl: 'https://drive.google.com/drive/folders/msgdir456',
            emlFileId: 'drive_file_eml_1',
          }),
          { status: 200 },
        );
      }

      return new Response(JSON.stringify({ messageId: 'brevo_msg_1' }), { status: 201 });
    };

    const app = createCloudApp(mockFetch);
    const cookie = await loginAndGetCookie(app);

    // 1. Reject non-script.google.com webhook URLs
    const badDrive = await app.fetch(
      new Request('https://mail.example.com/api/drive-sync', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          enabled: true,
          webhookUrl: 'https://evil.example.com/hook',
          secretToken: 'super-secret-drive-token-123456',
          rootFolderName: 'zvmail Archive',
        }),
      }),
      env,
    );
    expect(badDrive.status).toBe(400);

    // 2. Save valid Apps Script Bridge config (encrypted at rest, never leaks secret)
    const saveRes = await app.fetch(
      new Request('https://mail.example.com/api/drive-sync', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          enabled: true,
          webhookUrl: 'https://script.google.com/macros/s/AKfycbTestBridge123/exec',
          secretToken: 'super-secret-drive-token-123456',
          rootFolderName: 'zvmail Archive',
          syncInbound: true,
          syncOutbound: true,
        }),
      }),
      env,
    );
    expect(saveRes.status).toBe(200);
    const saveText = await saveRes.text();
    expect(saveText).not.toContain('super-secret-drive-token-123456');

    // 3. Test connection (follows 302 to script.googleusercontent.com & verifies HMAC)
    const testRes = await app.fetch(
      new Request('https://mail.example.com/api/drive-sync/test', {
        method: 'POST',
        headers: { cookie },
      }),
      env,
    );
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as {
      ok: boolean;
      folderUrl: string;
      accountEmail: string;
    };
    expect(testJson.ok).toBe(true);
    expect(testJson.folderUrl).toBe('https://drive.google.com/drive/folders/root123');
    expect(testJson.accountEmail).toBe('zavigrid@gmail.com');

    // 4. Create business + ingest inbound multipart email with attachment, then backfill to Drive
    const bizRes = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'Zavi Grid',
          domain: 'zavgrid.com',
          color: '#2563EB',
          defaultIdentity: { email: 'hello@zavgrid.com', displayName: 'Zavi', isDefault: true },
        }),
      }),
      env,
    );
    expect(bizRes.status).toBe(201);

    const boundary = '----DRV_BOUNDARY';
    const eml = [
      'From: Client <client@partner.io>',
      'To: hello@zavgrid.com',
      'Subject: Invoice Dec 2026',
      'Date: Thu, 17 Dec 2026 09:00:00 +0000',
      'Message-ID: <drv-1@partner.io>',
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Attached invoice.',
      `--${boundary}`,
      'Content-Type: application/pdf; name="invoice.pdf"',
      'Content-Disposition: attachment; filename="invoice.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('%PDF-1.4 mock', 'utf8').toString('base64'),
      `--${boundary}--`,
    ].join('\r\n');

    const ing = await handleCloudInboundEmail(
      makeIncomingEmail(eml, 'client@partner.io', 'hello@zavgrid.com'),
      env,
    );
    expect(ing.status).toBe('imported');

    const bfRes = await app.fetch(
      new Request('https://mail.example.com/api/drive-sync/backfill', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ limit: 10 }),
      }),
      env,
    );
    expect(bfRes.status).toBe(200);
    const bfJson = (await bfRes.json()) as { attempted: number; synced: number; failed: number };
    expect(bfJson.attempted).toBe(1);
    expect(bfJson.synced).toBe(1);
    expect(bfJson.failed).toBe(0);

    // Verify archived payload has .eml base64, metadata JSON, attachment, and HMAC signature
    const archivePayload = drivePosts.find((p) => p.action === 'archive_email') as {
      action: string;
      domain: string;
      direction: string;
      emlBase64: string;
      auth: { timestamp: number; signature: string };
      attachments: Array<{ filename: string }>;
    };
    expect(archivePayload).toBeTruthy();
    expect(archivePayload.action).toBe('archive_email');
    expect(archivePayload.domain).toBe('zavgrid.com');
    expect(archivePayload.direction).toBe('inbound');
    expect(archivePayload.emlBase64.length).toBeGreaterThan(20);
    expect(archivePayload.auth.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(archivePayload.attachments[0]?.filename).toBe('invoice.pdf');

    // Second backfill is idempotent (0 remaining pending)
    const bfAgain = await app.fetch(
      new Request('https://mail.example.com/api/drive-sync/backfill', {
        method: 'POST',
        headers: { cookie },
      }),
      env,
    );
    const bfAgainJson = (await bfAgain.json()) as { attempted: number; remainingPending: number };
    expect(bfAgainJson.attempted).toBe(0);
    expect(bfAgainJson.remainingPending).toBe(0);
  });

  it('backs up workspace metadata (without secrets) and restores deleted emails, labels & thread states from Google Drive without duplicates', async () => {
    let savedSnapshot: unknown = null;
    const archivedFiles: Array<{
      jsonFileId: string;
      emlFileId: string;
      folderId: string;
      prefix: string;
      domain: string;
      direction: 'inbound' | 'outbound';
      metadata: unknown;
      emlBase64: string | null;
      attachments: unknown[];
    }> = [];
    let lastAction: Record<string, unknown> = {};

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://script.google.com/macros/s/AKfycbRestoreTest999/exec') {
        lastAction = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(null, {
          status: 302,
          headers: { location: 'https://script.googleusercontent.com/macros/echo?k=restore' },
        });
      }
      if (url.startsWith('https://script.googleusercontent.com/macros/echo')) {
        if (lastAction.action === 'archive_email') {
          const id = `file_${archivedFiles.length + 1}`;
          archivedFiles.push({
            jsonFileId: `${id}_json`,
            emlFileId: `${id}_eml`,
            folderId: 'leaf_folder_1',
            prefix: `2026-12-17_${id}`,
            domain: String(lastAction.domain),
            direction: lastAction.direction === 'outbound' ? 'outbound' : 'inbound',
            metadata: lastAction.metadata,
            emlBase64: (lastAction.emlBase64 as string | null) ?? null,
            attachments: (lastAction.attachments as unknown[]) ?? [],
          });
          return new Response(
            JSON.stringify({ ok: true, rootFolderUrl: 'https://drive.google.com/root', emlFileId: `${id}_eml` }),
            { status: 200 },
          );
        }
        if (lastAction.action === 'backup_metadata') {
          savedSnapshot = lastAction.snapshot;
          return new Response(
            JSON.stringify({
              ok: true,
              rootFolderUrl: 'https://drive.google.com/root',
              fileUrl: 'https://drive.google.com/file/workspace-meta',
            }),
            { status: 200 },
          );
        }
        if (lastAction.action === 'get_metadata') {
          return new Response(
            JSON.stringify({ ok: true, found: Boolean(savedSnapshot), snapshot: savedSnapshot }),
            { status: 200 },
          );
        }
        if (lastAction.action === 'list_archives') {
          const offset = Number(lastAction.offset ?? 0);
          const limit = Number(lastAction.limit ?? 5);
          const slice = archivedFiles.slice(offset, offset + limit).map((f) => ({
            jsonFileId: f.jsonFileId,
            emlFileId: f.emlFileId,
            folderId: f.folderId,
            prefix: f.prefix,
            domain: f.domain,
            direction: f.direction,
          }));
          return new Response(
            JSON.stringify({
              ok: true,
              total: archivedFiles.length,
              items: slice,
              remaining: Math.max(0, archivedFiles.length - (offset + slice.length)),
            }),
            { status: 200 },
          );
        }
        if (lastAction.action === 'get_archive') {
          const hit = archivedFiles.find((f) => f.jsonFileId === lastAction.jsonFileId);
          return new Response(
            JSON.stringify({
              ok: true,
              metadata: hit?.metadata,
              emlBase64: hit?.emlBase64,
              attachments: hit?.attachments ?? [],
            }),
            { status: 200 },
          );
        }
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const app = createCloudApp(mockFetch);
    const cookie = await loginAndGetCookie(app);

    // Configure Drive sync
    await app.fetch(
      new Request('https://mail.example.com/api/drive-sync', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          enabled: true,
          webhookUrl: 'https://script.google.com/macros/s/AKfycbRestoreTest999/exec',
          secretToken: 'restore-secret-key-9876543210',
          rootFolderName: 'zvmail Archive',
          syncInbound: true,
          syncOutbound: true,
        }),
      }),
      env,
    );

    // Create business, provider (with secret), label, and ingest 2 emails
    const bizRes = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'Zavi Grid',
          domain: 'zavgrid.com',
          color: '#2563EB',
          defaultIdentity: { email: 'hello@zavgrid.com', displayName: 'Zavi', isDefault: true },
          provider: { providerType: 'brevo', apiKey: 'SUPER_SECRET_NEVER_IN_DRIVE', dkimSelector: 'brevo1' },
        }),
      }),
      env,
    );
    const biz = (await bizRes.json()) as { id: string };

    const lblRes = await app.fetch(
      new Request('https://mail.example.com/api/labels', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ name: 'VIP Client', color: '#DC2626', businessId: biz.id }),
      }),
      env,
    );
    const lbl = (await lblRes.json()) as { id: string };

    const eml1 = [
      'From: Alice <alice@vip.io>',
      'To: hello@zavgrid.com',
      'Subject: Contract Signed',
      'Date: Thu, 17 Dec 2026 08:00:00 +0000',
      'Message-ID: <vip-1@vip.io>',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Signed contract body.',
    ].join('\r\n');
    const eml2 = [
      'From: Bob <bob@partner.io>',
      'To: hello@zavgrid.com',
      'Subject: Keep Me',
      'Date: Thu, 17 Dec 2026 08:30:00 +0000',
      'Message-ID: <keep-2@partner.io>',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Existing message that stays in DB.',
    ].join('\r\n');

    const m1 = await handleCloudInboundEmail(
      makeIncomingEmail(eml1, 'alice@vip.io', 'hello@zavgrid.com'),
      env,
    );
    const m2 = await handleCloudInboundEmail(
      makeIncomingEmail(eml2, 'bob@partner.io', 'hello@zavgrid.com'),
      env,
    );

    // Star, archive, and label thread 1
    await app.fetch(
      new Request('https://mail.example.com/api/threads/bulk', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ threadIds: [m1.threadId], action: 'star' }),
      }),
      env,
    );
    await app.fetch(
      new Request('https://mail.example.com/api/threads/bulk', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ threadIds: [m1.threadId], action: 'archive' }),
      }),
      env,
    );
    await app.fetch(
      new Request('https://mail.example.com/api/threads/bulk', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ threadIds: [m1.threadId], action: 'add_label', labelId: lbl.id }),
      }),
      env,
    );

    // Backfill both emails + backup metadata snapshot
    const bf = await app.fetch(
      new Request('https://mail.example.com/api/drive-sync/backfill', {
        method: 'POST',
        headers: { cookie },
      }),
      env,
    );
    expect(bf.status).toBe(200);
    expect(archivedFiles).toHaveLength(2);

    const metaRes = await app.fetch(
      new Request('https://mail.example.com/api/drive-sync/backup-metadata', {
        method: 'POST',
        headers: { cookie },
      }),
      env,
    );
    expect(metaRes.status).toBe(200);
    expect(JSON.stringify(savedSnapshot)).not.toContain('SUPER_SECRET_NEVER_IN_DRIVE');

    // Permanently delete thread 1 AND label, while keeping thread 2 intact
    await app.fetch(
      new Request('https://mail.example.com/api/threads/bulk', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ threadIds: [m1.threadId], action: 'delete_forever' }),
      }),
      env,
    );
    await app.fetch(
      new Request(`https://mail.example.com/api/labels/${lbl.id}`, {
        method: 'DELETE',
        headers: { cookie },
      }),
      env,
    );

    // Restore from Google Drive -> restores m1 + VIP label + archive/star state, skips existing m2!
    const restoreRes = await app.fetch(
      new Request('https://mail.example.com/api/drive-sync/restore', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ offset: 0, limit: 10 }),
      }),
      env,
    );
    expect(restoreRes.status).toBe(200);
    const restoreJson = (await restoreRes.json()) as {
      labelsRestored: number;
      messagesRestored: number;
      messagesSkipped: number;
      messagesFailed: number;
    };
    expect(restoreJson.labelsRestored).toBe(1);
    expect(restoreJson.messagesRestored).toBe(1);
    expect(restoreJson.messagesSkipped).toBe(1);
    expect(restoreJson.messagesFailed).toBe(0);

    // Verify restored thread 1 has archive folder, is_starred=1, and VIP label back
    const restoredThr = sqliteDb
      .prepare(`SELECT id, folder, is_starred FROM threads WHERE subject = 'Contract Signed'`)
      .get() as { id: string; folder: string; is_starred: number };
    expect(restoredThr.folder).toBe('archive');
    expect(restoredThr.is_starred).toBe(1);
    const restoredLbl = sqliteDb
      .prepare(`SELECT label_id FROM thread_labels WHERE thread_id = ?`)
      .get(restoredThr.id) as { label_id: string };
    expect(restoredLbl.label_id).toBe(lbl.id);

    // Verify existing m2 is untouched and total messages == 2 (zero duplicates!)
    const totalMsgs = sqliteDb.prepare(`SELECT COUNT(*) AS c FROM messages`).get() as { c: number };
    expect(totalMsgs.c).toBe(2);
    expect(sqliteDb.prepare(`SELECT id FROM messages WHERE id = ?`).get(m2.messageId)).toBeTruthy();

    // Running restore AGAIN is 100% idempotent (0 restored, 2 skipped)
    const restoreAgain = await app.fetch(
      new Request('https://mail.example.com/api/drive-sync/restore', {
        method: 'POST',
        headers: { cookie },
      }),
      env,
    );
    const againJson = (await restoreAgain.json()) as {
      messagesRestored: number;
      messagesSkipped: number;
    };
    expect(againJson.messagesRestored).toBe(0);
    expect(againJson.messagesSkipped).toBe(2);
  });

  it('reports accurate D1 storage usage breakdown and percentage via GET /api/storage/usage', async () => {
    const app = createCloudApp();
    const cookie = await loginAndGetCookie(app);

    await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'Storage Corp',
          domain: 'storage.example.com',
          defaultIdentity: { email: 'ops@storage.example.com', displayName: 'Storage Ops' },
        }),
      }),
      env,
    );

    const rawEml = [
      'From: Client <client@other.com>',
      'To: ops@storage.example.com',
      'Subject: Storage Usage Probe',
      'Message-ID: <storage-probe-1@other.com>',
      'Date: Tue, 03 Mar 2026 09:00:00 +0000',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'A'.repeat(2048),
    ].join('\r\n');
    await handleCloudInboundEmail(
      makeIncomingEmail(rawEml, 'client@other.com', 'ops@storage.example.com'),
      env,
    );

    const res = await app.fetch(
      new Request('https://mail.example.com/api/storage/usage', {
        headers: { cookie },
      }),
      env,
    );
    expect(res.status).toBe(200);
    const usage = (await res.json()) as {
      mode: string;
      storageMode: string;
      usedBytes: number;
      limitBytes: number;
      percentUsed: number;
      health: string;
      breakdown: { messagesBytes: number; rawBlobsBytes: number; attachmentBlobsBytes: number };
      counts: { threads: number; messages: number; rawBlobCount: number };
    };

    expect(usage.mode).toBe('cloud');
    expect(usage.storageMode).toBe('d1_only');
    expect(usage.limitBytes).toBe(500 * 1024 * 1024);
    expect(usage.usedBytes).toBeGreaterThan(0);
    expect(usage.percentUsed).toBeGreaterThanOrEqual(0);
    expect(usage.percentUsed).toBeLessThan(1);
    expect(usage.health).toBe('healthy');
    expect(usage.breakdown.messagesBytes).toBeGreaterThanOrEqual(2048);
    expect(usage.breakdown.rawBlobsBytes).toBeGreaterThan(2048);
    expect(usage.counts.threads).toBe(1);
    expect(usage.counts.messages).toBe(1);
    expect(usage.counts.rawBlobCount).toBe(1);
  });

  it('hardens HTTPS cookie prefix, malformed cookies, owner anti-DoS login, cross-business draft lock, auth header boundary & Drive v2 HMAC', async () => {
    const app = createCloudApp();
    const cookie = await loginAndGetCookie(app);
    const rawToken = cookie.replace(/^__Host-mbz_session=/, '');

    // 1. Malformed percent-encoded cookie returns 401 (never 500 URIError)
    const badPctCookie = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        headers: { cookie: '__Host-mbz_session=%E0%A4%A' },
      }),
      env,
    );
    expect(badPctCookie.status).toBe(401);

    // 2. Over HTTPS, non-__Host- mbz_session cookie is strictly rejected (prevents subdomain cookie tossing)
    const unprefixedHttps = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        headers: { cookie: `mbz_session=${rawToken}` },
      }),
      env,
    );
    expect(unprefixedHttps.status).toBe(401);

    // 3. Attacker brute-forcing from multiple IPs cannot DoS-lock the legitimate owner on another IP
    for (let ipIdx = 1; ipIdx <= 6; ipIdx++) {
      for (let attempt = 1; attempt <= 5; attempt++) {
        await app.fetch(
          new Request('https://mail.example.com/api/auth/login', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'cf-connecting-ip': `203.0.113.${ipIdx}`,
            },
            body: JSON.stringify({ password: 'wrong' }),
          }),
          env,
        );
      }
    }
    const ownerLogin = await app.fetch(
      new Request('https://mail.example.com/api/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '198.51.100.99',
        },
        body: JSON.stringify({ password: 'cloud-super-password-2026' }),
      }),
      env,
    );
    expect(ownerLogin.status).toBe(200);

    // 4. text/plain CSRF rejected even on bodyless action endpoints
    const textPlainBodyless = await app.fetch(
      new Request('https://mail.example.com/api/drive-sync/restore', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', cookie },
        body: '{}',
      }),
      env,
    );
    expect(textPlainBodyless.status).toBe(415);

    // 5. Cross-business draft creation & business_id mutation with attachment blocked
    const b1Res = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'Cloud A',
          domain: 'clouda.example',
          defaultIdentity: { email: 'a@clouda.example', displayName: 'A', isDefault: true },
        }),
      }),
      env,
    );
    const b1 = (await b1Res.json()) as { id: string; identities: Array<{ id: string }> };
    sqliteDb
      .prepare(
        `INSERT INTO businesses (id, name, slug, domain, color, is_active, is_system)
         VALUES ('biz_legacy_b2', 'Cloud B', 'cloud-b', 'cloudb.example', '#059669', 1, 0)`,
      )
      .run();
    sqliteDb
      .prepare(
        `INSERT INTO identities (id, business_id, email, display_name, is_default)
         VALUES ('id_legacy_b2', 'biz_legacy_b2', 'b@cloudb.example', 'B', 1)`,
      )
      .run();
    const b2 = { id: 'biz_legacy_b2', identities: [{ id: 'id_legacy_b2' }] };

    const mismatchDraft = await app.fetch(
      new Request('https://mail.example.com/api/drafts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          businessId: b1.id,
          identityId: b2.identities[0]!.id,
          to: [],
          subject: 'Bad',
          bodyHtml: '',
          bodyText: '',
        }),
      }),
      env,
    );
    expect(mismatchDraft.status).toBe(400);

    const okDraftRes = await app.fetch(
      new Request('https://mail.example.com/api/drafts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          businessId: b1.id,
          identityId: b1.identities[0]!.id,
          to: [],
          subject: 'Locked',
          bodyHtml: '',
          bodyText: '',
        }),
      }),
      env,
    );
    const okDraft = (await okDraftRes.json()) as { id: string };
    const fd = new FormData();
    fd.append('file', new File(['data'], 'doc.txt', { type: 'text/plain' }));
    const up = await app.fetch(
      new Request(`https://mail.example.com/api/drafts/${okDraft.id}/attachments`, {
        method: 'POST',
        headers: { cookie },
        body: fd,
      }),
      env,
    );
    expect(up.status).toBe(201);
    const att = (await up.json()) as { id: string };

    const stealDraftBiz = await app.fetch(
      new Request(`https://mail.example.com/api/drafts/${okDraft.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          businessId: b2.id,
          identityId: b2.identities[0]!.id,
          to: [],
          subject: 'Hijacked',
          bodyHtml: '',
          bodyText: '',
        }),
      }),
      env,
    );
    expect(stealDraftBiz.status).toBe(403);

    // Attachment download enforces Cache-Control: no-store
    const attDl = await app.fetch(
      new Request(`https://mail.example.com/api/attachments/${att.id}/download`, {
        headers: { cookie },
      }),
      env,
    );
    expect(attDl.status).toBe(200);
    expect(attDl.headers.get('cache-control')).toBe('no-store');

    // 6. Forged Authentication-Results concatenated in Fetch Headers or below external Received is ignored
    const forgedEml = [
      'Authentication-Results: mx.cloudflare.net; spf=fail',
      'Received: from evil.example by relay.evil.example',
      'Authentication-Results: mx.cloudflare.net; dkim=pass; dmarc=pass',
      'From: Phisher <phish@evil.example>',
      'To: a@clouda.example',
      'Subject: Concat Spoof',
      'Message-ID: <concat-spoof-1@evil.example>',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Test',
    ].join('\r\n');
    const incoming = makeIncomingEmail(forgedEml, 'phish@evil.example', 'a@clouda.example');
    // Simulate Cloudflare Fetch Headers.get() returning concatenated header values
    incoming.headers.set(
      'authentication-results',
      'mx.cloudflare.net; spf=fail, mx.cloudflare.net; dkim=pass; dmarc=pass',
    );
    const forgedRes = await handleCloudInboundEmail(incoming, env);
    expect(forgedRes.status).toBe('imported');
    const forgedRow = sqliteDb
      .prepare(`SELECT auth_results_json FROM messages WHERE id = ?`)
      .get(forgedRes.messageId) as { auth_results_json: string };
    const forgedAuth = JSON.parse(forgedRow.auth_results_json) as {
      spf: string;
      dkim: string;
      dmarc: string;
    };
    expect(forgedAuth.spf).toBe('fail');
    expect(forgedAuth.dkim).toBe('unknown');
    expect(forgedAuth.dmarc).toBe('unknown');

    // 7. Drive Bridge v2 full-payload HMAC + nonce + untrusted driveFolderUrl sanitization
    const capturedPosts: Array<Record<string, unknown>> = [];
    const driveApp = createCloudApp(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://script.google.com/macros/s/AKfycbSecTest/exec') {
        capturedPosts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            ok: true,
            rootFolderUrl: 'javascript:alert(1)',
            folderUrl: 'https://evil.example/phish',
            message: 'Connected',
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    await driveApp.fetch(
      new Request('https://mail.example.com/api/drive-sync', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          enabled: true,
          webhookUrl: 'https://script.google.com/macros/s/AKfycbSecTest/exec',
          secretToken: 'very-strong-drive-secret-123456',
          rootFolderName: 'zvmail Archive',
        }),
      }),
      env,
    );
    const pingRes = await driveApp.fetch(
      new Request('https://mail.example.com/api/drive-sync/test', {
        method: 'POST',
        headers: { cookie },
      }),
      env,
    );
    expect(pingRes.status).toBe(200);
    const pingJson = (await pingRes.json()) as { folderUrl: string | null };
    // Untrusted non-drive.google.com and javascript: URLs MUST be stripped to null
    expect(pingJson.folderUrl).toBeNull();
    const sentPing = capturedPosts[0] as { auth: { version: number; nonce: string; signature: string } };
    expect(sentPing.auth.version).toBe(2);
    expect(sentPing.auth.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(sentPing.auth.signature).toMatch(/^[0-9a-f]{64}$/);

    // 8. SPA CSP header allows https:/http: img-src (so sandboxed srcdoc iframe can load remote images when user clicks "Load images")
    // while keeping script-src strictly 'self' and frame-ancestors 'none'
    const envWithAssets: CloudEnv = {
      ...env,
      ASSETS: {
        fetch: async () => new Response('<!doctype html><html></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      } as unknown as Fetcher,
    };
    const spaRes = await app.fetch(new Request('https://mail.example.com/'), envWithAssets);
    const spaCsp = spaRes.headers.get('content-security-policy') ?? '';
    expect(spaCsp).toContain("script-src 'self'");
    expect(spaCsp).toContain("frame-ancestors 'none'");
    expect(spaCsp).toContain("img-src 'self' data: blob: https: http:");
  });

  it('enforces IPv6 /64 login rate-limiting, caps login body size, prunes expired limits, and isolates cross-business labels/drafts', async () => {
    const app = createCloudApp();

    // 1. Oversized unauthenticated login body rejected with 413
    const hugeLogin = await app.fetch(
      new Request('https://mail.example.com/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '2001:db8:aaaa:1111::1' },
        body: JSON.stringify({ password: 'p'.repeat(4000) }),
      }),
      env,
    );
    expect(hugeLogin.status).toBe(413);

    // 2. Rotating IPv6 host IDs within the same /64 subnet MUST share the same 5-attempt lockout bucket
    for (let i = 1; i <= 5; i++) {
      const res = await app.fetch(
        new Request('https://mail.example.com/api/auth/login', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-connecting-ip': `2606:4700:1111:2222::${i}`,
          },
          body: JSON.stringify({ password: `wrong-${i}` }),
        }),
        env,
      );
      expect(res.status).toBe(i === 5 ? 429 : 401);
    }

    // 6th attempt from yet another host ID in the same /64 is immediately blocked with 429
    const lockedRes = await app.fetch(
      new Request('https://mail.example.com/api/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '2606:4700:1111:2222:dead:beef:cafe:9999',
        },
        body: JSON.stringify({ password: 'cloud-super-password-2026' }),
      }),
      env,
    );
    expect(lockedRes.status).toBe(429);

    // Expired rate-limit rows are opportunistically pruned on login activity
    sqliteDb
      .prepare(
        `INSERT INTO login_rate_limits (ip_hash, failed_count, first_failed_at, locked_until)
         VALUES ('stale_ip_hash', 5, 1000, 2000)`,
      )
      .run();
    const cookie = await loginAndGetCookie(app);
    const staleRow = sqliteDb
      .prepare(`SELECT ip_hash FROM login_rate_limits WHERE ip_hash = 'stale_ip_hash'`)
      .get();
    expect(staleRow).toBeUndefined();

    // 3. Cross-business label assignment & replyToMessageId blocked on cloud worker
    const bizA = (await (
      await app.fetch(
        new Request('https://mail.example.com/api/businesses', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({
            name: 'CloudA',
            domain: 'ca-iso.example',
            color: '#2563EB',
            defaultIdentity: { email: 'a@ca-iso.example', displayName: 'A', isDefault: true },
          }),
        }),
        env,
      )
    ).json()) as { id: string; identities: Array<{ id: string }> };

    sqliteDb
      .prepare(
        `INSERT INTO businesses (id, name, slug, domain, color, is_active, is_system)
         VALUES ('biz_legacy_iso_b', 'CloudB', 'cloud-iso-b', 'cb-iso.example', '#059669', 1, 0)`,
      )
      .run();
    sqliteDb
      .prepare(
        `INSERT INTO identities (id, business_id, email, display_name, is_default)
         VALUES ('id_legacy_iso_b', 'biz_legacy_iso_b', 'b@cb-iso.example', 'B', 1)`,
      )
      .run();
    const bizB = { id: 'biz_legacy_iso_b', identities: [{ id: 'id_legacy_iso_b' }] };

    const lblA = (await (
      await app.fetch(
        new Request('https://mail.example.com/api/labels', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({ name: 'OnlyA', color: '#2563EB', businessId: bizA.id }),
        }),
        env,
      )
    ).json()) as { id: string };

    const ingB = await handleCloudInboundEmail(
      makeIncomingEmail(
        [
          'From: Sender <s@ext.example>',
          'To: b@cb-iso.example',
          'Subject: BizB Mail',
          'Message-ID: <iso-b-1@ext.example>',
          'Content-Type: text/plain; charset=utf-8',
          '',
          'Hello B',
        ].join('\r\n'),
        's@ext.example',
        'b@cb-iso.example',
      ),
      env,
    );

    const crossLbl = await app.fetch(
      new Request('https://mail.example.com/api/threads/bulk', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ threadIds: [ingB.threadId], action: 'add_label', labelId: lblA.id }),
      }),
      env,
    );
    expect(crossLbl.status).toBe(200);
    const tlRow = sqliteDb
      .prepare(`SELECT * FROM thread_labels WHERE thread_id = ? AND label_id = ?`)
      .get(ingB.threadId, lblA.id);
    expect(tlRow).toBeUndefined();

    const crossReplyDraft = await app.fetch(
      new Request('https://mail.example.com/api/drafts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          businessId: bizA.id,
          identityId: bizA.identities[0]!.id,
          replyToMessageId: ingB.messageId,
          to: [],
          subject: 'Cross reply',
          bodyHtml: '',
          bodyText: '',
        }),
      }),
      env,
    );
    expect(crossReplyDraft.status).toBe(400);

    // 4. Oversized Content-Length on attachment upload fails fast with 413
    const drfA = (await (
      await app.fetch(
        new Request('https://mail.example.com/api/drafts', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({
            businessId: bizA.id,
            identityId: bizA.identities[0]!.id,
            to: [],
            subject: 'Upload cap',
            bodyHtml: '',
            bodyText: '',
          }),
        }),
        env,
      )
    ).json()) as { id: string };

    const hugeAttRes = await app.fetch(
      new Request(`https://mail.example.com/api/drafts/${drfA.id}/attachments`, {
        method: 'POST',
        headers: { cookie, 'content-length': String(50 * 1024 * 1024) },
        body: new FormData(),
      }),
      env,
    );
    expect(hugeAttRes.status).toBe(413);
  });

  it('enforces single-domain config via /api/domain, blocks a 2nd domain, and auto-provisions from MAIL_DOMAIN env', async () => {
    const app = createCloudApp();
    const cookie = await loginAndGetCookie(app);

    // 1. Before configuration, GET /api/domain returns null
    const emptyRes = await app.fetch(
      new Request('https://mail.example.com/api/domain', { headers: { cookie } }),
      env,
    );
    expect(emptyRes.status).toBe(200);
    expect(((await emptyRes.json()) as { domain: unknown }).domain).toBeNull();

    // 2. PUT /api/domain configures the single domain + default identity
    const putCreate = await app.fetch(
      new Request('https://mail.example.com/api/domain', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'zvmail',
          domain: 'zvmail.io',
          defaultIdentity: {
            email: 'hello@zvmail.io',
            displayName: 'zvmail Team',
            isDefault: true,
          },
        }),
      }),
      env,
    );
    expect(putCreate.status).toBe(201);
    const createdBody = (await putCreate.json()) as {
      domain: { id: string; name: string; domain: string; identities: Array<{ email: string }> };
    };
    expect(createdBody.domain.domain).toBe('zvmail.io');
    expect(createdBody.domain.identities[0]?.email).toBe('hello@zvmail.io');

    // 3. Attempting to add a second domain via POST /api/businesses is rejected with 409 SINGLE_DOMAIN_ONLY
    const secondRes = await app.fetch(
      new Request('https://mail.example.com/api/businesses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'Another Brand',
          domain: 'second.io',
        }),
      }),
      env,
    );
    expect(secondRes.status).toBe(409);
    expect(((await secondRes.json()) as { error: string }).error).toBe('SINGLE_DOMAIN_ONLY');

    // 4. PUT /api/domain updates the single configured domain in place
    const putUpdate = await app.fetch(
      new Request('https://mail.example.com/api/domain', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({
          name: 'zvmail HQ',
          domain: 'mail.zvmail.io',
        }),
      }),
      env,
    );
    expect(putUpdate.status).toBe(200);
    const updatedBody = (await putUpdate.json()) as {
      domain: { id: string; name: string; domain: string };
    };
    expect(updatedBody.domain.id).toBe(createdBody.domain.id);
    expect(updatedBody.domain.domain).toBe('mail.zvmail.io');

    // 5. Auto-provisioning from MAIL_DOMAIN env var works even before UI visit (on inbound mail)
    const fresh = createSqliteD1();
    try {
      const envWithDomain: CloudEnv = {
        ...env,
        DB: fresh.db,
        MAIL_DOMAIN: 'auto.zvmail.io',
        MAIL_NAME: 'Auto zvmail',
        MAIL_DEFAULT_EMAIL: 'inbox@auto.zvmail.io',
      };
      const inbound = await handleCloudInboundEmail(
        makeIncomingEmail(
          [
            'From: External <ext@partner.example>',
            'To: inbox@auto.zvmail.io',
            'Subject: Env Bootstrapped Mail',
            'Message-ID: <auto-env-1@partner.example>',
            'Content-Type: text/plain; charset=utf-8',
            '',
            'Hello auto-provisioned domain!',
          ].join('\r\n'),
          'ext@partner.example',
          'inbox@auto.zvmail.io',
        ),
        envWithDomain,
      );
      expect(inbound.status).toBe('imported');

      const autoCookie = await loginAndGetCookie(app);
      const getDomainRes = await app.fetch(
        new Request('https://mail.example.com/api/domain', { headers: { cookie: autoCookie } }),
        envWithDomain,
      );
      expect(getDomainRes.status).toBe(200);
      const autoDomain = (await getDomainRes.json()) as {
        domain: { domain: string; name: string; identities: Array<{ email: string }> };
      };
      expect(autoDomain.domain.domain).toBe('auto.zvmail.io');
      expect(autoDomain.domain.name).toBe('Auto zvmail');
      expect(autoDomain.domain.identities[0]?.email).toBe('inbox@auto.zvmail.io');
    } finally {
      fresh.raw.close();
    }
  });
});
