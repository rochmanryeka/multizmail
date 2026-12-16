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
});
