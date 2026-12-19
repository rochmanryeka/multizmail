import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { StorageHealthLevel, StorageUsageDTO } from '@zvmail/shared';
import type { DbClient } from './db/client.js';
import type { DnsResolverLike } from './dns/checker.js';
import type { OutboundRouter } from './outbound/router.js';
import type { OutboundSendQueue } from './outbound/send-queue.js';
import {
  createBusinessRoutes,
  ensureConfiguredDomainSqlite,
  type SingleDomainSeed,
} from './routes/businesses.js';
import { createDnsRoutes } from './routes/dns.js';
import { createDraftAndSendRoutes } from './routes/drafts.js';
import { createLabelAndContactRoutes } from './routes/labels.js';
import { createMessageRoutes } from './routes/messages.js';
import { createSyncRoutes } from './routes/sync.js';
import { createThreadRoutes } from './routes/threads.js';
import type { SseHub } from './sse/hub.js';
import type { SyncManager } from './sync/sync-manager.js';

export interface CreateAppOptions {
  db: DbClient;
  dataDir: string;
  masterKeyHex: string;
  webhookSecret: string;
  localAuthToken?: string;
  allowedHosts?: string[];
  nodeEnv?: 'development' | 'production' | 'test';
  maxOutboundAttachmentMb: number;
  syncManager: SyncManager;
  sseHub: SseHub;
  outboundRouter: OutboundRouter;
  sendQueue: OutboundSendQueue;
  dnsResolver?: DnsResolverLike;
  domainSeed?: SingleDomainSeed;
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function isAllowedHostHeader(rawHost: string | undefined, extraAllowedHosts?: string[]): boolean {
  if (!rawHost) return false;
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return false;
  if (extraAllowedHosts?.some((h) => h.toLowerCase() === trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(`http://${trimmed}`);
    if (parsed.pathname !== '/' || parsed.username || parsed.password) {
      return false;
    }
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (LOOPBACK_HOSTNAMES.has(hostname)) return true;
    if (extraAllowedHosts?.some((h) => h.toLowerCase().replace(/^\[|\]$/g, '') === hostname)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

const PROD_LOCAL_ORIGINS = [
  'http://127.0.0.1:4310',
  'http://localhost:4310',
];
const DEV_VITE_ORIGINS = [
  'http://127.0.0.1:5173',
  'http://localhost:5173',
];
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LOCAL_SESSION_COOKIE_NAME = 'mbz_local_session';
const LOCAL_SESSION_TTL_SEC = 7 * 24 * 60 * 60;
const LOCAL_LOGIN_MAX_BODY_BYTES = 2048;
const LOCAL_LOGIN_MAX_FAILURES = 5;
const LOCAL_LOGIN_WINDOW_SEC = 15 * 60;
const LOCAL_SPA_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https: http:; connect-src 'self'; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

function verifyTimingSafeToken(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function getCookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

async function readBoundedJson(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; data: unknown } | { ok: false; reason: 'too_large' | 'invalid_json' }> {
  const contentLength = Number(req.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false, reason: 'too_large' };
  }
  const body = req.body;
  if (!body) return { ok: false, reason: 'invalid_json' };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, data: JSON.parse(new TextDecoder().decode(combined)) };
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
}

export function createApp(options: CreateAppOptions): Hono {
  const app = new Hono();
  const isProd = (options.nodeEnv ?? process.env.NODE_ENV) === 'production';
  const allowedLocalOrigins = new Set<string>(
    isProd ? PROD_LOCAL_ORIGINS : [...PROD_LOCAL_ORIGINS, ...DEV_VITE_ORIGINS],
  );

  // Domain-separated session signing key for optional LOCAL_AUTH_TOKEN cookie login (enables browser UI & SSE)
  const localSessionKey = options.localAuthToken
    ? crypto
        .createHmac('sha256', options.masterKeyHex)
        .update(`zmail:local-session:v1:${options.localAuthToken}`)
        .digest('hex')
    : '';
  const revokedLocalSessions = new Map<string, number>();
  const loginFailures = new Map<string, { count: number; firstAt: number; lockedUntil: number }>();

  const verifyLocalSessionCookie = (
    cookieHeader: string | undefined,
  ): { valid: boolean; sessionId?: string; expiresAt?: number } => {
    if (!localSessionKey) return { valid: false };
    const token = getCookieValue(cookieHeader, LOCAL_SESSION_COOKIE_NAME);
    if (!token) return { valid: false };
    const parts = token.split('.');
    if (parts.length !== 3) return { valid: false };
    const [expStr, sessionId, sig] = parts;
    if (!expStr || !sessionId || !sig) return { valid: false };
    const exp = Number(expStr);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(exp) || exp < nowSec) return { valid: false };
    const expected = crypto
      .createHmac('sha256', localSessionKey)
      .update(`${expStr}.${sessionId}`)
      .digest('hex');
    if (!verifyTimingSafeToken(sig, expected)) return { valid: false };
    if (revokedLocalSessions.has(sessionId)) return { valid: false };
    return { valid: true, sessionId, expiresAt: exp };
  };

  const isLocalRequestAuthenticated = (
    authHeader: string | undefined,
    cookieHeader: string | undefined,
  ): boolean => {
    if (!options.localAuthToken) return true;
    const match = /^Bearer\s+(.+)$/i.exec((authHeader ?? '').trim());
    const bearer = match?.[1]?.trim() ?? '';
    if (bearer && verifyTimingSafeToken(bearer, options.localAuthToken)) {
      return true;
    }
    return verifyLocalSessionCookie(cookieHeader).valid;
  };

  // Defense against DNS Rebinding attacks on unauthenticated local loopback server:
  // reject any request whose Host header is not loopback (or explicitly allowed),
  // except the HMAC-authenticated Cloudflare Tunnel webhook endpoint.
  app.use('*', async (c, next) => {
    const isWebhook = c.req.path === '/api/webhooks/edge-push';
    if (!isWebhook) {
      const hostHeader = c.req.header('host') ?? new URL(c.req.url).host;
      if (!isAllowedHostHeader(hostHeader, options.allowedHosts)) {
        return c.json(
          { error: 'FORBIDDEN_HOST', message: 'Invalid Host header (DNS rebinding blocked)' },
          403,
        );
      }
    }
    return next();
  });

  // Allow local Vite dev server (only in non-production) & local server origins
  app.use(
    '/api/*',
    cors({
      origin: [...allowedLocalOrigins],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
    }),
  );

  // Security headers + CSRF protection (blocks cross-origin simple POST attacks on 127.0.0.1)
  app.use('/api/*', async (c, next) => {
    const method = c.req.method.toUpperCase();
    const isWebhook = c.req.path === '/api/webhooks/edge-push';

    if (!isWebhook && MUTATING_METHODS.has(method)) {
      const requestOrigin = new URL(c.req.url).origin;
      const originHeader = c.req.header('origin')?.trim();
      const refererHeader = c.req.header('referer')?.trim();
      const fetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();

      const isAllowedOrigin = (orig: string) =>
        orig === requestOrigin || allowedLocalOrigins.has(orig);

      if (originHeader && !isAllowedOrigin(originHeader)) {
        return c.json(
          { error: 'CSRF_ORIGIN_MISMATCH', message: 'Cross-origin request blocked' },
          403,
        );
      }
      if (!originHeader && refererHeader) {
        try {
          if (!isAllowedOrigin(new URL(refererHeader).origin)) {
            return c.json(
              { error: 'CSRF_REFERER_MISMATCH', message: 'Cross-origin referer blocked' },
              403,
            );
          }
        } catch {
          return c.json({ error: 'CSRF_REFERER_INVALID', message: 'Invalid referer header' }, 403);
        }
      }
      if (fetchSite === 'cross-site') {
        return c.json(
          { error: 'CSRF_CROSS_SITE_BLOCKED', message: 'Cross-site request blocked' },
          403,
        );
      }

      // Block CORS-safelisted simple requests (e.g. text/plain, form-urlencoded) on non-multipart routes
      const isMultipartRoute = c.req.path.endsWith('/attachments');
      const isBodylessAction =
        method === 'DELETE' ||
        c.req.path === '/api/auth/logout' ||
        c.req.path === '/api/sync/trigger' ||
        c.req.path.endsWith('/undo') ||
        c.req.path.endsWith('/provider/test');
      const ct = (c.req.header('content-type') ?? '').trim().toLowerCase();
      if (!isMultipartRoute) {
        const isForbiddenSimpleType =
          ct.startsWith('text/plain') ||
          ct.startsWith('application/x-www-form-urlencoded') ||
          ct.startsWith('multipart/form-data');
        if (isForbiddenSimpleType || (!isBodylessAction && !ct.includes('application/json'))) {
          return c.json(
            { error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json' },
            415,
          );
        }
      }
    }

    // Optional Bearer token or HttpOnly session cookie enforcement when LOCAL_AUTH_TOKEN is configured
    if (
      options.localAuthToken &&
      method !== 'OPTIONS' &&
      c.req.path !== '/api/health' &&
      !c.req.path.startsWith('/api/auth/') &&
      !isWebhook
    ) {
      if (!isLocalRequestAuthenticated(c.req.header('authorization'), c.req.header('cookie'))) {
        return c.json({ error: 'UNAUTHORIZED', message: 'Valid Bearer token or session required' }, 401);
      }
    }

    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'no-store');
  });

  app.get('/api/health', (c) =>
    c.json({
      ok: true,
      mode: 'local',
      timestamp: new Date().toISOString(),
    }),
  );

  app.get('/api/auth/me', (c) => {
    if (!options.localAuthToken) {
      return c.json({
        authRequired: false,
        authenticated: true,
        mode: 'local',
      });
    }
    const ok = isLocalRequestAuthenticated(c.req.header('authorization'), c.req.header('cookie'));
    return c.json({
      authRequired: true,
      authenticated: ok,
      mode: 'local',
    });
  });

  app.post('/api/auth/login', async (c) => {
    if (!options.localAuthToken) {
      return c.json({ ok: true, authenticated: true });
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const clientKey = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
    const rec = loginFailures.get(clientKey);
    if (rec && rec.lockedUntil > nowSec) {
      const retryAfter = Math.max(1, rec.lockedUntil - nowSec);
      c.header('Retry-After', String(retryAfter));
      return c.json({ error: 'TOO_MANY_ATTEMPTS', message: 'Too many failed attempts' }, 429);
    }

    const parsed = await readBoundedJson(c.req.raw, LOCAL_LOGIN_MAX_BODY_BYTES);
    if (!parsed.ok) {
      return c.json(
        { error: parsed.reason === 'too_large' ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON' },
        parsed.reason === 'too_large' ? 413 : 400,
      );
    }
    const password =
      typeof parsed.data === 'object' && parsed.data !== null
        ? (parsed.data as { password?: unknown }).password
        : undefined;
    if (
      typeof password !== 'string' ||
      password.length === 0 ||
      password.length > 512 ||
      !verifyTimingSafeToken(password, options.localAuthToken)
    ) {
      const prev = loginFailures.get(clientKey);
      const inWindow = prev && nowSec - prev.firstAt <= LOCAL_LOGIN_WINDOW_SEC;
      const count = inWindow ? prev.count + 1 : 1;
      const firstAt = inWindow ? prev.firstAt : nowSec;
      const lockedUntil = count >= LOCAL_LOGIN_MAX_FAILURES ? nowSec + LOCAL_LOGIN_WINDOW_SEC : 0;
      loginFailures.set(clientKey, { count, firstAt, lockedUntil });
      if (lockedUntil > nowSec) {
        c.header('Retry-After', String(LOCAL_LOGIN_WINDOW_SEC));
        return c.json({ error: 'TOO_MANY_ATTEMPTS', message: 'Too many failed attempts' }, 429);
      }
      return c.json({ error: 'INVALID_CREDENTIALS', message: 'Invalid token' }, 401);
    }

    loginFailures.delete(clientKey);
    for (const [sid, exp] of revokedLocalSessions) {
      if (exp < nowSec) revokedLocalSessions.delete(sid);
    }

    const exp = nowSec + LOCAL_SESSION_TTL_SEC;
    const sessionId = crypto.randomBytes(16).toString('hex');
    const sig = crypto
      .createHmac('sha256', localSessionKey)
      .update(`${exp}.${sessionId}`)
      .digest('hex');
    const token = `${exp}.${sessionId}.${sig}`;
    const isHttps = new URL(c.req.url).protocol === 'https:';
    const cookieParts = [
      `${LOCAL_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      `Max-Age=${LOCAL_SESSION_TTL_SEC}`,
    ];
    if (isHttps) cookieParts.push('Secure');
    c.header('Set-Cookie', cookieParts.join('; '));
    return c.json({ ok: true, authenticated: true });
  });

  app.post('/api/auth/logout', (c) => {
    const verified = verifyLocalSessionCookie(c.req.header('cookie'));
    if (verified.valid && verified.sessionId && verified.expiresAt) {
      revokedLocalSessions.set(verified.sessionId, verified.expiresAt);
    }
    const isHttps = new URL(c.req.url).protocol === 'https:';
    const parts = [
      `${LOCAL_SESSION_COOKIE_NAME}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      'Max-Age=0',
    ];
    if (isHttps) parts.push('Secure');
    c.header('Set-Cookie', parts.join('; '));
    return c.json({ ok: true });
  });

  app.get('/api/storage/usage', (c) => {
    const LOCAL_REFERENCE_LIMIT_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB reference bar for local SQLite
    const msgRow = options.db
      .prepare(
        `SELECT
           COUNT(*) AS cnt,
           COALESCE(SUM(LENGTH(body_text) + LENGTH(body_html) + LENGTH(headers_json) + LENGTH(subject)), 0) AS bytes
         FROM messages`,
      )
      .get() as { cnt: number; bytes: number };
    const threadRow = options.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN folder = 'trash' THEN 1 ELSE 0 END), 0) AS trash_cnt,
           COALESCE(SUM(CASE WHEN folder = 'spam' THEN 1 ELSE 0 END), 0) AS spam_cnt
         FROM threads`,
      )
      .get() as { total: number; trash_cnt: number; spam_cnt: number };
    const attRow = options.db
      .prepare(`SELECT COUNT(*) AS cnt, COALESCE(SUM(size_bytes), 0) AS bytes FROM attachments`)
      .get() as { cnt: number; bytes: number };

    const pageCount = Number(options.db.pragma('page_count', { simple: true }) ?? 0);
    const pageSize = Number(options.db.pragma('page_size', { simple: true }) ?? 0);
    const dbBytes = pageCount > 0 && pageSize > 0 ? pageCount * pageSize : Number(msgRow.bytes);
    const usedBytes = dbBytes + Number(attRow.bytes ?? 0);
    const percentUsed = Math.min(
      100,
      Math.round((usedBytes / LOCAL_REFERENCE_LIMIT_BYTES) * 10000) / 100,
    );
    const health: StorageHealthLevel =
      percentUsed >= 85 ? 'critical' : percentUsed >= 70 ? 'warning' : 'healthy';

    const payload: StorageUsageDTO = {
      mode: 'local',
      storageMode: 'd1_only',
      usedBytes,
      limitBytes: LOCAL_REFERENCE_LIMIT_BYTES,
      percentUsed,
      sizeSource: pageCount > 0 && pageSize > 0 ? 'sqlite_pragma' : 'estimated',
      health,
      breakdown: {
        messagesBytes: Number(msgRow.bytes ?? 0),
        rawBlobsBytes: 0,
        attachmentBlobsBytes: Number(attRow.bytes ?? 0),
        otherBytes: Math.max(0, dbBytes - Number(msgRow.bytes ?? 0)),
      },
      counts: {
        threads: Number(threadRow.total ?? 0),
        messages: Number(msgRow.cnt ?? 0),
        attachments: Number(attRow.cnt ?? 0),
        rawBlobCount: 0,
        trashThreads: Number(threadRow.trash_cnt ?? 0),
        spamThreads: Number(threadRow.spam_cnt ?? 0),
        driveSyncedMessages: 0,
        prunableRawBlobBytes: 0,
      },
      measuredAt: new Date().toISOString(),
    };
    return c.json(payload);
  });

  ensureConfiguredDomainSqlite(options.db, options.domainSeed);

  app.route(
    '/api',
    createBusinessRoutes({
      db: options.db,
      dataDir: options.dataDir,
      masterKeyHex: options.masterKeyHex,
      outboundRouter: options.outboundRouter,
      domainSeed: options.domainSeed,
    }),
  );
  app.route('/api', createThreadRoutes(options.db, options.dataDir));
  app.route(
    '/api',
    createMessageRoutes({
      db: options.db,
      dataDir: options.dataDir,
    }),
  );
  app.route(
    '/api',
    createDraftAndSendRoutes({
      db: options.db,
      dataDir: options.dataDir,
      sendQueue: options.sendQueue,
      maxOutboundAttachmentMb: options.maxOutboundAttachmentMb,
    }),
  );
  app.route('/api', createLabelAndContactRoutes(options.db));
  app.route(
    '/api',
    createSyncRoutes({
      syncManager: options.syncManager,
      sseHub: options.sseHub,
      webhookSecret: options.webhookSecret,
    }),
  );
  app.route(
    '/api',
    createDnsRoutes({
      db: options.db,
      resolver: options.dnsResolver,
    }),
  );

  app.onError((err, c) => {
    console.error('[server error]', err.message);
    return c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500);
  });

  // Single-process production mode: serve built apps/web/dist if present
  const webDistDir = resolveWebDistDir();
  if (webDistDir) {
    const indexHtmlPath = path.join(webDistDir, 'index.html');
    app.get('*', (c) => {
      const reqPath = c.req.path;
      if (reqPath.startsWith('/api/')) {
        return c.json({ error: 'NOT_FOUND' }, 404);
      }

      const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const candidate = path.resolve(webDistDir, rel);
      const isSafe =
        candidate === webDistDir || candidate.startsWith(webDistDir + path.sep);

      if (isSafe && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const bytes = fs.readFileSync(candidate);
        const mime = guessMimeType(candidate);
        const headers: Record<string, string> = {
          'content-type': mime,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
        };
        if (mime.startsWith('text/html')) {
          headers['x-frame-options'] = 'DENY';
          headers['content-security-policy'] = LOCAL_SPA_CSP;
          headers['permissions-policy'] = 'camera=(), microphone=(), geolocation=(), payment=()';
        }
        return new Response(bytes, { status: 200, headers });
      }

      if (fs.existsSync(indexHtmlPath)) {
        return new Response(fs.readFileSync(indexHtmlPath), {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'x-content-type-options': 'nosniff',
            'x-frame-options': 'DENY',
            'referrer-policy': 'no-referrer',
            'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
            'content-security-policy': LOCAL_SPA_CSP,
          },
        });
      }

      return c.text('Not Found', 404);
    });
  }

  return app;
}

function resolveWebDistDir(): string | null {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(__dirname, '../../web/dist'),
    path.resolve(process.cwd(), 'apps/web/dist'),
    path.resolve(process.cwd(), '../web/dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'application/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.ico':
      return 'image/x-icon';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.woff2':
      return 'font/woff2';
    default:
      return 'application/octet-stream';
  }
}
