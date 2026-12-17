import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { StorageHealthLevel, StorageUsageDTO } from '@multibiz/shared';
import type { DbClient } from './db/client.js';
import type { DnsResolverLike } from './dns/checker.js';
import type { OutboundRouter } from './outbound/router.js';
import type { OutboundSendQueue } from './outbound/send-queue.js';
import { createBusinessRoutes } from './routes/businesses.js';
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
  maxOutboundAttachmentMb: number;
  syncManager: SyncManager;
  sseHub: SseHub;
  outboundRouter: OutboundRouter;
  sendQueue: OutboundSendQueue;
  dnsResolver?: DnsResolverLike;
}

const ALLOWED_LOCAL_ORIGINS = new Set([
  'http://127.0.0.1:5173',
  'http://localhost:5173',
  'http://127.0.0.1:4310',
  'http://localhost:4310',
]);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const LOCAL_SPA_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

function verifyTimingSafeToken(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function createApp(options: CreateAppOptions): Hono {
  const app = new Hono();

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
        orig === requestOrigin || ALLOWED_LOCAL_ORIGINS.has(orig);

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

      // Block CORS-safelisted simple requests (e.g. text/plain JSON forgery) on JSON routes
      const isMultipartRoute = c.req.path.endsWith('/attachments');
      const isBodylessAction =
        method === 'DELETE' ||
        c.req.path === '/api/sync/trigger' ||
        c.req.path.endsWith('/undo') ||
        c.req.path.endsWith('/provider/test');
      const ct = (c.req.header('content-type') ?? '').toLowerCase();
      if (!isMultipartRoute && !isBodylessAction && !ct.includes('application/json')) {
        return c.json(
          { error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json' },
          415,
        );
      }
    }

    // Optional Bearer token enforcement when bound to a non-loopback host
    if (
      options.localAuthToken &&
      c.req.path !== '/api/health' &&
      c.req.path !== '/api/auth/me' &&
      !isWebhook
    ) {
      const authHeader = c.req.header('authorization')?.trim() ?? '';
      const match = /^Bearer\s+(.+)$/i.exec(authHeader);
      const token = match?.[1]?.trim() ?? '';
      if (!token || !verifyTimingSafeToken(token, options.localAuthToken)) {
        return c.json({ error: 'UNAUTHORIZED', message: 'Valid Bearer token required' }, 401);
      }
    }

    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'no-store');
  });

  // Allow local Vite dev server
  app.use(
    '/api/*',
    cors({
      origin: [...ALLOWED_LOCAL_ORIGINS],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
    }),
  );

  app.get('/api/health', (c) =>
    c.json({
      ok: true,
      mode: 'local',
      timestamp: new Date().toISOString(),
    }),
  );

  app.get('/api/auth/me', (c) =>
    c.json({
      authRequired: false,
      authenticated: true,
      mode: 'local',
    }),
  );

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

  app.route(
    '/api',
    createBusinessRoutes({
      db: options.db,
      dataDir: options.dataDir,
      masterKeyHex: options.masterKeyHex,
      outboundRouter: options.outboundRouter,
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
