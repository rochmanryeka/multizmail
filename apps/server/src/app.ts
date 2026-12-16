import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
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
  maxOutboundAttachmentMb: number;
  syncManager: SyncManager;
  sseHub: SseHub;
  outboundRouter: OutboundRouter;
  sendQueue: OutboundSendQueue;
  dnsResolver?: DnsResolverLike;
}

export function createApp(options: CreateAppOptions): Hono {
  const app = new Hono();

  // Security headers on all API responses
  app.use('/api/*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
  });

  // Allow local Vite dev server
  app.use(
    '/api/*',
    cors({
      origin: ['http://127.0.0.1:5173', 'http://localhost:5173', 'http://127.0.0.1:4310'],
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

  app.route(
    '/api',
    createBusinessRoutes({
      db: options.db,
      masterKeyHex: options.masterKeyHex,
      outboundRouter: options.outboundRouter,
    }),
  );
  app.route('/api', createThreadRoutes(options.db));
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
        return new Response(bytes, {
          status: 200,
          headers: {
            'content-type': guessMimeType(candidate),
            'x-content-type-options': 'nosniff',
          },
        });
      }

      if (fs.existsSync(indexHtmlPath)) {
        return new Response(fs.readFileSync(indexHtmlPath), {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'x-content-type-options': 'nosniff',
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
