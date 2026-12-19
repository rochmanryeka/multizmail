import path from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createDbClient } from './db/client.js';
import { OutboundRouter } from './outbound/router.js';
import { OutboundSendQueue } from './outbound/send-queue.js';
import { SseHub } from './sse/hub.js';
import { HttpEdgeClient } from './sync/edge-client.js';
import { SyncManager } from './sync/sync-manager.js';

const config = loadConfig();
const dbPath = path.join(config.DATA_DIR_ABS, 'mail.db');
const db = createDbClient(dbPath);

const sseHub = new SseHub();
const edgeClient = new HttpEdgeClient(config.EDGE_WORKER_URL, config.EDGE_SYNC_TOKEN);
const syncManager = new SyncManager({
  db,
  dataDir: config.DATA_DIR_ABS,
  edgeClient,
  sseHub,
  intervalMs: config.SYNC_INTERVAL_MS,
  hybridMode: Boolean(config.EDGE_WEBHOOK_SECRET),
});

const outboundRouter = new OutboundRouter({
  db,
  masterKeyHex: config.APP_MASTER_KEY,
});

const sendQueue = new OutboundSendQueue({
  db,
  dataDir: config.DATA_DIR_ABS,
  router: outboundRouter,
  sseHub,
});

const app = createApp({
  db,
  dataDir: config.DATA_DIR_ABS,
  masterKeyHex: config.APP_MASTER_KEY,
  webhookSecret: config.EDGE_WEBHOOK_SECRET,
  localAuthToken: config.LOCAL_AUTH_TOKEN || undefined,
  allowedHosts: [config.HOST],
  nodeEnv: config.NODE_ENV,
  maxOutboundAttachmentMb: config.MAX_OUTBOUND_ATTACHMENT_MB,
  syncManager,
  sseHub,
  outboundRouter,
  sendQueue,
  domainSeed: config.MAIL_DOMAIN
    ? {
        domain: config.MAIL_DOMAIN,
        name: config.MAIL_NAME || undefined,
        defaultEmail: config.MAIL_DEFAULT_EMAIL || undefined,
      }
    : undefined,
});

syncManager.start();
sendQueue.start();

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.HOST,
    port: config.PORT,
  },
  (info) => {
    console.log(`[zvmail-server] listening on http://${info.address}:${info.port}`);
  },
);

const shutdown = () => {
  syncManager.stop();
  sendQueue.stop();
  server.close();
  db.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
