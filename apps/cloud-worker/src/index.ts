import { Hono } from 'hono';
import {
  bulkThreadRequestSchema,
  createBusinessSchema,
  createIdentityInputSchema,
  createLabelSchema,
  dkimSelectorSchema,
  escapeHtmlText,
  escapeLikePattern,
  parseSearchQuery,
  sanitizeMimeType,
  sendEmailRequestSchema,
  testProviderSchema,
  updateBusinessSchema,
  updateIdentityInputSchema,
  updateLabelSchema,
  upsertDraftSchema,
  upsertDriveSyncConfigSchema,
  upsertProviderSchema,
  type AttachmentDTO,
  type AuthResults,
  type AuthStatusDTO,
  type BusinessDTO,
  type ContactDTO,
  type DraftDTO,
  type EmailAddress,
  type IdentityDTO,
  type LabelDTO,
  type MailFolder,
  type MessageDTO,
  type OriginalMessageDTO,
  type OutboundProviderSummaryDTO,
  type ProviderType,
  type SendEmailResponse,
  type StorageHealthLevel,
  type StorageMode,
  type StorageUsageDTO,
  type SyncStatusDTO,
  type ThreadDetailDTO,
  type ThreadListResponse,
  type ThreadSummaryDTO,
  type UpsertProviderInput,
} from '@zvmail/shared';
import { deleteBlob, getBlob, putBlob, resolveStorageMode } from './blobs.js';
import {
  createSessionToken,
  decryptJson,
  deriveSessionSigningKey,
  encryptJson,
  getCookieValue,
  hashClientIp,
  HOST_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  verifyAdminPassword,
  verifySessionToken,
} from './crypto.js';
import { checkDomainDnsCloud } from './dns.js';
import { ensureConfiguredDomainD1 } from './domain-config.js';
import {
  backupWorkspaceMetadataToDrive,
  deleteDriveSyncConfig,
  getDriveSyncSummary,
  restoreFromGoogleDrive,
  saveDriveSyncConfig,
  syncMessageToDrive,
  syncPendingMessagesToDrive,
  testDriveSyncConnection,
} from './drive-sync.js';
import { handleCloudInboundEmail } from './email-handler.js';
import {
  dispatchCloudOutbound,
  htmlToPlainText,
  normalizeReplySubject,
  verifyCloudProvider,
  type CloudOutboundAttachment,
  type CloudOutboundEmail,
} from './outbound.js';
import {
  recalculateThreadStatsD1,
  resolveOrCreateThreadD1,
  sanitizeFilename,
} from './threading.js';
import type {
  CloudEnv,
  DecryptedCloudProviderConfig,
  IncomingEmailMessage,
} from './types.js';

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s.length >= 2 ? s : `biz-${crypto.randomUUID().slice(0, 6)}`;
}

function escapeFtsTerm(term: string): string {
  const tokens = term
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter(Boolean)
    .slice(0, 15);
  return tokens.map((t) => `"${t}"`).join(' ');
}

const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_SEC = 15 * 60; // 15 minutes
const LOGIN_LOCKOUT_SEC = 15 * 60; // 15 minutes
const MAX_LOGIN_BODY_BYTES = 2048; // 2 KB cap on unauthenticated login requests
const SAFE_INLINE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const D1_IN_CHUNK_SIZE = 50;

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function readJsonBody(
  req: Request,
): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    return { ok: true, data: await req.json() };
  } catch {
    return { ok: false };
  }
}

async function readBoundedJsonBody(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; data: unknown } | { ok: false; reason: 'too_large' | 'invalid_json' }> {
  const contentLength = Number(req.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false, reason: 'too_large' };
  }
  const body = req.body;
  if (!body) {
    return { ok: false, reason: 'invalid_json' };
  }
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

async function getSessionSigningKey(env: CloudEnv): Promise<string> {
  return deriveSessionSigningKey(env.SESSION_SECRET, env.APP_MASTER_KEY, env.ADMIN_PASSWORD);
}

function getClientIp(req: Request): string {
  // Only trust Cloudflare's edge-injected header (never spoofable X-Forwarded-For)
  const cfIp = req.headers.get('cf-connecting-ip')?.trim();
  return cfIp || 'unknown';
}

async function isSessionRevoked(db: D1Database, sessionId: string): Promise<boolean> {
  try {
    const row = await db
      .prepare(`SELECT session_id FROM revoked_sessions WHERE session_id = ? LIMIT 1`)
      .bind(sessionId)
      .first<{ session_id: string }>();
    return Boolean(row);
  } catch (err) {
    // Always fail-closed (never silently skip session revocation if security migration is missing)
    console.error('[cloud-worker auth] revoked_sessions check failed:', err instanceof Error ? err.message : err);
    return true;
  }
}

async function verifyActiveSession(
  env: CloudEnv,
  cookieHeader: string | undefined,
  isHttps: boolean,
): Promise<{ authenticated: boolean; sessionId?: string; expiresAt?: number }> {
  const signingKey = await getSessionSigningKey(env);
  if (!signingKey) return { authenticated: false };
  // Over HTTPS, strictly require __Host- prefix (never fall back to unprefixed cookie)
  const token = isHttps
    ? getCookieValue(cookieHeader, HOST_SESSION_COOKIE_NAME)
    : getCookieValue(cookieHeader, SESSION_COOKIE_NAME);
  const verified = await verifySessionToken(token, signingKey);
  if (!verified.valid || !verified.sessionId) {
    return { authenticated: false };
  }
  if (await isSessionRevoked(env.DB, verified.sessionId)) {
    return { authenticated: false };
  }
  return {
    authenticated: true,
    sessionId: verified.sessionId,
    expiresAt: verified.expiresAt,
  };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function summarizeProvider(
  row: {
    id: string;
    provider_type: ProviderType;
    encrypted_config: string;
    iv: string;
    auth_tag: string;
    dkim_selector: string | null;
    is_verified: number;
    last_tested_at: string | null;
  },
  masterKeyHex: string,
): Promise<OutboundProviderSummaryDTO> {
  let summaryLabel: string = row.provider_type.toUpperCase();
  try {
    const cfg = await decryptJson<DecryptedCloudProviderConfig>(
      row.encrypted_config,
      row.iv,
      row.auth_tag,
      masterKeyHex,
    );
    if (cfg.providerType === 'brevo') {
      summaryLabel = `Brevo API (${cfg.apiKey.slice(0, 5)}••••)`;
    } else if (cfg.providerType === 'smtp2go') {
      summaryLabel = `SMTP2GO API (${cfg.apiKey.slice(0, 5)}••••)`;
    } else if (cfg.providerType === 'resend') {
      summaryLabel = `Resend API (${cfg.apiKey.slice(0, 5)}••••)`;
    } else if (cfg.providerType === 'custom_http') {
      const host = new URL(cfg.endpointUrl).host;
      summaryLabel = `Custom HTTP (${host})`;
    } else if (cfg.providerType === 'smtp') {
      summaryLabel = `SMTP (${cfg.host}:${cfg.port})`;
    }
  } catch {
    summaryLabel = `${row.provider_type.toUpperCase()} (encrypted)`;
  }

  return {
    id: row.id,
    providerType: row.provider_type,
    dkimSelector: row.dkim_selector ?? 'default',
    isVerified: row.is_verified === 1,
    lastTestedAt: row.last_tested_at,
    summaryLabel,
  };
}

async function saveEncryptedProviderD1(
  env: CloudEnv,
  businessId: string,
  input: UpsertProviderInput,
): Promise<OutboundProviderSummaryDTO> {
  let secretObj: DecryptedCloudProviderConfig;
  if (input.providerType === 'brevo') {
    secretObj = { providerType: 'brevo', apiKey: input.apiKey };
  } else if (input.providerType === 'smtp2go') {
    secretObj = { providerType: 'smtp2go', apiKey: input.apiKey };
  } else if (input.providerType === 'resend') {
    secretObj = { providerType: 'resend', apiKey: input.apiKey };
  } else if (input.providerType === 'custom_http') {
    secretObj = {
      providerType: 'custom_http',
      endpointUrl: input.endpointUrl,
      authHeaderName: input.authHeaderName,
      authHeaderPrefix: input.authHeaderPrefix,
      apiKey: input.apiKey,
      payloadFormat: input.payloadFormat,
    };
  } else {
    secretObj = {
      providerType: 'smtp',
      host: input.host,
      port: input.port,
      secure: input.secure,
      user: input.user,
      pass: input.pass,
    };
  }

  const blob = await encryptJson(secretObj, env.APP_MASTER_KEY);
  const existing = await env.DB.prepare(
    `SELECT id FROM outbound_providers WHERE business_id = ?`,
  )
    .bind(businessId)
    .first<{ id: string }>();

  const id = existing?.id ?? `prov_${crypto.randomUUID()}`;

  if (existing) {
    await env.DB.prepare(
      `UPDATE outbound_providers
       SET provider_type = ?, encrypted_config = ?, iv = ?, auth_tag = ?,
           dkim_selector = ?, is_verified = 0,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    )
      .bind(
        input.providerType,
        blob.encryptedConfig,
        blob.iv,
        blob.authTag,
        input.dkimSelector,
        id,
      )
      .run();
  } else {
    await env.DB.prepare(
      `INSERT INTO outbound_providers (
        id, business_id, provider_type, encrypted_config, iv, auth_tag, dkim_selector
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        businessId,
        input.providerType,
        blob.encryptedConfig,
        blob.iv,
        blob.authTag,
        input.dkimSelector,
      )
      .run();
  }

  const saved = await env.DB.prepare(`SELECT * FROM outbound_providers WHERE id = ?`)
    .bind(id)
    .first<{
      id: string;
      provider_type: ProviderType;
      encrypted_config: string;
      iv: string;
      auth_tag: string;
      dkim_selector: string | null;
      is_verified: number;
      last_tested_at: string | null;
    }>();

  return summarizeProvider(saved!, env.APP_MASTER_KEY);
}

export function createCloudApp(fetchImpl: typeof fetch = fetch) {
  const app = new Hono<{ Bindings: CloudEnv }>();

  // Global error handler — never leak raw SQL/stack traces to clients
  app.onError((err, c) => {
    console.error('[cloud-worker error]', err.message);
    return c.json({ error: 'INTERNAL_ERROR', message: 'Internal server error' }, 500);
  });

  // Security headers + Origin/Referer/Content-Type CSRF defense-in-depth on all API responses
  app.use('/api/*', async (c, next) => {
    const method = c.req.method.toUpperCase();
    // Defense-in-depth CSRF check for browser state-mutating requests
    if (MUTATING_METHODS.has(method)) {
      const requestOrigin = new URL(c.req.url).origin;
      const originHeader = c.req.header('origin')?.trim();
      const refererHeader = c.req.header('referer')?.trim();
      const fetchSite = c.req.header('sec-fetch-site')?.trim().toLowerCase();

      if (originHeader && originHeader !== requestOrigin) {
        return c.json(
          { error: 'CSRF_ORIGIN_MISMATCH', message: 'Cross-origin request blocked' },
          403,
        );
      }
      if (!originHeader && refererHeader) {
        try {
          if (new URL(refererHeader).origin !== requestOrigin) {
            return c.json(
              { error: 'CSRF_REFERER_MISMATCH', message: 'Cross-origin referer blocked' },
              403,
            );
          }
        } catch {
          return c.json(
            { error: 'CSRF_REFERER_INVALID', message: 'Invalid referer header' },
            403,
          );
        }
      }
      if (fetchSite === 'cross-site') {
        return c.json(
          { error: 'CSRF_CROSS_SITE_BLOCKED', message: 'Cross-site request blocked' },
          403,
        );
      }

      // Reject CORS-safelisted simple content types (e.g. text/plain, form-urlencoded) on all non-multipart routes
      const isMultipartRoute = c.req.path.endsWith('/attachments');
      const isBodylessAction =
        method === 'DELETE' ||
        c.req.path === '/api/auth/logout' ||
        c.req.path === '/api/sync/trigger' ||
        c.req.path === '/api/drive-sync/test' ||
        c.req.path === '/api/drive-sync/backfill' ||
        c.req.path === '/api/drive-sync/backup-metadata' ||
        c.req.path === '/api/drive-sync/restore' ||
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

    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'no-store');
    if (new URL(c.req.url).protocol === 'https:') {
      c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  });

  // Public health endpoint
  app.get('/api/health', (c) =>
    c.json({
      ok: true,
      mode: 'cloud',
      storageMode: resolveStorageMode(c.env),
      timestamp: new Date().toISOString(),
    }),
  );

  // --- Cloud Authentication (HttpOnly HMAC-Signed Cookie + D1 Rate Limit + Server-Side Revocation) ---

  app.get('/api/auth/me', async (c) => {
    const isHttps = new URL(c.req.url).protocol === 'https:';
    const session = await verifyActiveSession(c.env, c.req.header('cookie'), isHttps);
    const dto: AuthStatusDTO = {
      authRequired: true,
      authenticated: session.authenticated,
      mode: 'cloud',
    };
    return c.json(dto);
  });

  app.post('/api/auth/login', async (c) => {
    const signingKey = await getSessionSigningKey(c.env);
    if (!c.env.ADMIN_PASSWORD || !signingKey) {
      return c.json(
        {
          error: 'SERVER_NOT_CONFIGURED',
          message:
            'Set ADMIN_PASSWORD and APP_MASTER_KEY via wrangler secret put before logging in.',
        },
        503,
      );
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const ipHash = await hashClientIp(getClientIp(c.req.raw), signingKey);

    type LimitRow = { failed_count: number; first_failed_at: number; locked_until: number };
    // Per-IP rate limit (no global lockout so remote attackers cannot DoS-lock the owner)
    let currentLimit: LimitRow | null = null;
    try {
      currentLimit = await c.env.DB.prepare(
        `SELECT failed_count, first_failed_at, locked_until FROM login_rate_limits WHERE ip_hash = ?`,
      )
        .bind(ipHash)
        .first<LimitRow>();
    } catch (err) {
      console.error('[cloud-worker auth] login_rate_limits query failed:', err instanceof Error ? err.message : err);
      return c.json(
        { error: 'SERVICE_UNAVAILABLE', message: 'Auth service temporarily unavailable' },
        503,
      );
    }

    const activeLockUntil = currentLimit?.locked_until ?? 0;
    if (activeLockUntil > nowSec) {
      const retryAfter = Math.max(1, activeLockUntil - nowSec);
      c.header('Retry-After', String(retryAfter));
      return c.json(
        {
          error: 'TOO_MANY_ATTEMPTS',
          message: `Too many failed login attempts. Try again in ${Math.ceil(retryAfter / 60)} minute(s).`,
        },
        429,
      );
    }

    const parsedBody = await readBoundedJsonBody(c.req.raw, MAX_LOGIN_BODY_BYTES);
    if (!parsedBody.ok) {
      if (parsedBody.reason === 'too_large') {
        return c.json({ error: 'PAYLOAD_TOO_LARGE', message: 'Login payload too large' }, 413);
      }
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    if (typeof parsedBody.data !== 'object' || parsedBody.data === null) {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const rawPassword = (parsedBody.data as { password?: unknown }).password;
    if (typeof rawPassword !== 'string' || rawPassword.length === 0 || rawPassword.length > 512) {
      return c.json({ error: 'INVALID_CREDENTIALS', message: 'Incorrect password' }, 401);
    }

    const ok = await verifyAdminPassword(rawPassword, c.env.ADMIN_PASSWORD);
    if (!ok) {
      try {
        // Atomic SQL upsert prevents TOCTOU burst race conditions bypassing the 5-attempt cap
        await c.env.DB.prepare(
          `INSERT INTO login_rate_limits (ip_hash, failed_count, first_failed_at, locked_until)
           VALUES (?, 1, ?, 0)
           ON CONFLICT(ip_hash) DO UPDATE SET
             failed_count = CASE
               WHEN (? - login_rate_limits.first_failed_at) <= ?
                 THEN login_rate_limits.failed_count + 1
               ELSE 1
             END,
             first_failed_at = CASE
               WHEN (? - login_rate_limits.first_failed_at) <= ?
                 THEN login_rate_limits.first_failed_at
               ELSE ?
             END,
             locked_until = CASE
               WHEN (
                 CASE
                   WHEN (? - login_rate_limits.first_failed_at) <= ?
                     THEN login_rate_limits.failed_count + 1
                   ELSE 1
                 END
               ) >= ? THEN ?
               ELSE 0
             END`,
        )
          .bind(
            ipHash,
            nowSec,
            nowSec,
            LOGIN_WINDOW_SEC,
            nowSec,
            LOGIN_WINDOW_SEC,
            nowSec,
            nowSec,
            LOGIN_WINDOW_SEC,
            LOGIN_MAX_FAILURES,
            nowSec + LOGIN_LOCKOUT_SEC,
          )
          .run();

        const updatedLimit = await c.env.DB.prepare(
          `SELECT locked_until FROM login_rate_limits WHERE ip_hash = ?`,
        )
          .bind(ipHash)
          .first<{ locked_until: number }>();

        // Opportunistically prune expired rate-limit rows to prevent D1 table bloat under spray attacks
        await c.env.DB.prepare(
          `DELETE FROM login_rate_limits
           WHERE (locked_until > 0 AND locked_until < ?)
              OR (locked_until = 0 AND first_failed_at < ?)`,
        )
          .bind(nowSec, nowSec - LOGIN_WINDOW_SEC)
          .run()
          .catch(() => {});

        if ((updatedLimit?.locked_until ?? 0) > nowSec) {
          c.header('Retry-After', String(LOGIN_LOCKOUT_SEC));
          return c.json(
            {
              error: 'TOO_MANY_ATTEMPTS',
              message: 'Too many failed login attempts. Try again in 15 minutes.',
            },
            429,
          );
        }
      } catch (err) {
        console.error('[cloud-worker auth] login_rate_limits update failed:', err instanceof Error ? err.message : err);
        return c.json(
          { error: 'SERVICE_UNAVAILABLE', message: 'Auth service temporarily unavailable' },
          503,
        );
      }
      return c.json({ error: 'INVALID_CREDENTIALS', message: 'Incorrect password' }, 401);
    }

    // Clear failed login record & purge expired rate-limit/revocation rows opportunistically
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(`DELETE FROM login_rate_limits WHERE ip_hash = ?`).bind(ipHash),
        c.env.DB.prepare(
          `DELETE FROM login_rate_limits
           WHERE (locked_until > 0 AND locked_until < ?)
              OR (locked_until = 0 AND first_failed_at < ?)`,
        ).bind(nowSec, nowSec - LOGIN_WINDOW_SEC),
        c.env.DB.prepare(`DELETE FROM revoked_sessions WHERE expires_at < ?`).bind(nowSec),
      ]);
    } catch {
      // Non-fatal cleanup error after successful password verification
    }

    const created = await createSessionToken(signingKey, nowSec);
    const isHttps = new URL(c.req.url).protocol === 'https:';
    const cookieName = isHttps ? HOST_SESSION_COOKIE_NAME : SESSION_COOKIE_NAME;
    const cookieParts = [
      `${cookieName}=${encodeURIComponent(created.token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      `Max-Age=${7 * 24 * 60 * 60}`,
    ];
    if (isHttps) cookieParts.push('Secure');

    c.header('Set-Cookie', cookieParts.join('; '));
    return c.json({ ok: true, authenticated: true });
  });

  app.post('/api/auth/logout', async (c) => {
    const isHttps = new URL(c.req.url).protocol === 'https:';
    // Immediately revoke current session server-side so stolen cookies cannot be replayed
    const session = await verifyActiveSession(c.env, c.req.header('cookie'), isHttps);
    if (session.authenticated && session.sessionId && session.expiresAt) {
      try {
        await c.env.DB.prepare(
          `INSERT OR REPLACE INTO revoked_sessions (session_id, expires_at) VALUES (?, ?)`,
        )
          .bind(session.sessionId, session.expiresAt)
          .run();
      } catch (err) {
        console.error('[cloud-worker auth] logout revoke failed:', err instanceof Error ? err.message : err);
        return c.json({ error: 'SERVICE_UNAVAILABLE', message: 'Failed to revoke session' }, 503);
      }
    }

    const cookieName = isHttps ? HOST_SESSION_COOKIE_NAME : SESSION_COOKIE_NAME;
    const parts = [
      `${cookieName}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      'Max-Age=0',
    ];
    if (isHttps) parts.push('Secure');
    c.header('Set-Cookie', parts.join('; '));
    return c.json({ ok: true });
  });

  // Protect all remaining /api/* endpoints
  app.use('/api/*', async (c, next) => {
    const p = c.req.path;
    if (p === '/api/health' || p.startsWith('/api/auth/')) {
      return next();
    }
    const signingKey = await getSessionSigningKey(c.env);
    if (!c.env.ADMIN_PASSWORD || !signingKey) {
      return c.json(
        { error: 'SERVER_NOT_CONFIGURED', message: 'ADMIN_PASSWORD secret is not set' },
        503,
      );
    }
    const isHttps = new URL(c.req.url).protocol === 'https:';
    const session = await verifyActiveSession(c.env, c.req.header('cookie'), isHttps);
    if (!session.authenticated) {
      return c.json({ error: 'UNAUTHORIZED', message: 'Please sign in' }, 401);
    }
    return next();
  });

  // --- Single-Domain & Identities ---

  async function loadAllBusinesses(env: CloudEnv): Promise<BusinessDTO[]> {
    await ensureConfiguredDomainD1(env);

    const bizRes = await env.DB.prepare(
      `SELECT b.*,
        COALESCE((SELECT SUM(t.unread_count) FROM threads t WHERE t.business_id = b.id AND t.folder = 'inbox'), 0) AS unread_count
       FROM businesses b
       ORDER BY b.is_system ASC, b.created_at ASC`,
    ).all<{
      id: string;
      name: string;
      slug: string;
      domain: string;
      color: string;
      is_active: number;
      is_system: number;
      unread_count: number;
    }>();

    const idRes = await env.DB.prepare(
      `SELECT * FROM identities ORDER BY is_default DESC, created_at ASC`,
    ).all<{
      id: string;
      business_id: string;
      email: string;
      display_name: string;
      reply_to: string | null;
      signature_html: string;
      signature_text: string;
      is_default: number;
    }>();

    const provRes = await env.DB.prepare(`SELECT * FROM outbound_providers`).all<{
      id: string;
      business_id: string;
      provider_type: ProviderType;
      encrypted_config: string;
      iv: string;
      auth_tag: string;
      dkim_selector: string | null;
      is_verified: number;
      last_tested_at: string | null;
    }>();

    const idsByBiz = new Map<string, IdentityDTO[]>();
    for (const r of idRes.results ?? []) {
      const list = idsByBiz.get(r.business_id) ?? [];
      list.push({
        id: r.id,
        businessId: r.business_id,
        email: r.email,
        displayName: r.display_name,
        replyTo: r.reply_to,
        signatureHtml: r.signature_html,
        signatureText: r.signature_text,
        isDefault: r.is_default === 1,
      });
      idsByBiz.set(r.business_id, list);
    }

    const provByBiz = new Map<string, OutboundProviderSummaryDTO>();
    for (const p of provRes.results ?? []) {
      provByBiz.set(p.business_id, await summarizeProvider(p, env.APP_MASTER_KEY));
    }

    return (bizRes.results ?? []).map((b) => ({
      id: b.id,
      name: b.name,
      slug: b.slug,
      domain: b.domain,
      color: b.color,
      isActive: b.is_active === 1,
      isSystem: b.is_system === 1,
      unreadCount: b.unread_count,
      identities: idsByBiz.get(b.id) ?? [],
      provider: provByBiz.get(b.id) ?? null,
    }));
  }

  app.get('/api/domain', async (c) => {
    const items = await loadAllBusinesses(c.env);
    const domain = items.find((b) => !b.isSystem) ?? null;
    return c.json({ domain });
  });

  app.put('/api/domain', async (c) => {
    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);

    await ensureConfiguredDomainD1(c.env);
    const existing = await c.env.DB.prepare(
      `SELECT id, name, domain, color, is_active FROM businesses WHERE is_system = 0 ORDER BY created_at ASC LIMIT 1`,
    ).first<{ id: string; name: string; domain: string; color: string; is_active: number }>();

    if (existing) {
      const parsed = updateBusinessSchema.safeParse(raw.data);
      if (!parsed.success) {
        return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
      }
      const d = parsed.data;
      try {
        await c.env.DB.prepare(
          `UPDATE businesses
           SET name = ?, domain = ?, color = ?, is_active = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ?`,
        )
          .bind(
            d.name ?? existing.name,
            d.domain ?? existing.domain,
            d.color ?? existing.color,
            d.isActive !== undefined ? (d.isActive ? 1 : 0) : existing.is_active,
            existing.id,
          )
          .run();
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('UNIQUE')) {
          return c.json({ error: 'CONFLICT', message: 'Domain already exists' }, 409);
        }
        return c.json({ error: 'INTERNAL_ERROR', message: 'Failed to update domain' }, 500);
      }
      const items = await loadAllBusinesses(c.env);
      const updated = items.find((b) => b.id === existing.id) ?? null;
      return c.json({ domain: updated });
    }

    const parsed = createBusinessSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }
    const d = parsed.data;
    const bizId = `biz_${crypto.randomUUID()}`;
    const slug = d.slug ?? slugify(d.name);

    try {
      await c.env.DB.prepare(
        `INSERT INTO businesses (id, name, slug, domain, color, is_active, is_system)
         VALUES (?, ?, ?, ?, ?, 1, 0)`,
      )
        .bind(bizId, d.name, slug, d.domain, d.color)
        .run();

      if (d.defaultIdentity) {
        const idId = `id_${crypto.randomUUID()}`;
        await c.env.DB.prepare(
          `INSERT INTO identities (
            id, business_id, email, display_name, reply_to,
            signature_html, signature_text, is_default
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
        )
          .bind(
            idId,
            bizId,
            d.defaultIdentity.email,
            d.defaultIdentity.displayName,
            d.defaultIdentity.replyTo ?? null,
            d.defaultIdentity.signatureHtml,
            d.defaultIdentity.signatureText,
          )
          .run();
      }

      if (d.provider) {
        await saveEncryptedProviderD1(c.env, bizId, d.provider);
      }

      const items = await loadAllBusinesses(c.env);
      const created = items.find((b) => b.id === bizId) ?? null;
      return c.json({ domain: created }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        return c.json({ error: 'CONFLICT', message: 'Slug, domain, or email already exists' }, 409);
      }
      return c.json({ error: 'INTERNAL_ERROR', message: 'Failed to configure domain' }, 500);
    }
  });

  app.get('/api/businesses', async (c) => {
    const items = await loadAllBusinesses(c.env);
    return c.json({ items });
  });

  app.post('/api/businesses', async (c) => {
    await ensureConfiguredDomainD1(c.env);
    const existingPrimary = await c.env.DB.prepare(
      `SELECT id FROM businesses WHERE is_system = 0 LIMIT 1`,
    ).first<{ id: string }>();
    if (existingPrimary) {
      return c.json(
        {
          error: 'SINGLE_DOMAIN_ONLY',
          message: 'zvmail supports a single domain. Update your existing domain configuration instead.',
        },
        409,
      );
    }

    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = createBusinessSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const d = parsed.data;
    const bizId = `biz_${crypto.randomUUID()}`;
    const slug = d.slug ?? slugify(d.name);

    try {
      await c.env.DB.prepare(
        `INSERT INTO businesses (id, name, slug, domain, color, is_active, is_system)
         VALUES (?, ?, ?, ?, ?, 1, 0)`,
      )
        .bind(bizId, d.name, slug, d.domain, d.color)
        .run();

      const identities: IdentityDTO[] = [];
      if (d.defaultIdentity) {
        const idId = `id_${crypto.randomUUID()}`;
        await c.env.DB.prepare(
          `INSERT INTO identities (
            id, business_id, email, display_name, reply_to,
            signature_html, signature_text, is_default
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
        )
          .bind(
            idId,
            bizId,
            d.defaultIdentity.email,
            d.defaultIdentity.displayName,
            d.defaultIdentity.replyTo ?? null,
            d.defaultIdentity.signatureHtml,
            d.defaultIdentity.signatureText,
          )
          .run();

        identities.push({
          id: idId,
          businessId: bizId,
          email: d.defaultIdentity.email,
          displayName: d.defaultIdentity.displayName,
          replyTo: d.defaultIdentity.replyTo ?? null,
          signatureHtml: d.defaultIdentity.signatureHtml,
          signatureText: d.defaultIdentity.signatureText,
          isDefault: true,
        });
      }

      const provider = d.provider
        ? await saveEncryptedProviderD1(c.env, bizId, d.provider)
        : null;

      const dto: BusinessDTO = {
        id: bizId,
        name: d.name,
        slug,
        domain: d.domain,
        color: d.color,
        isActive: true,
        isSystem: false,
        unreadCount: 0,
        identities,
        provider,
      };
      return c.json(dto, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        return c.json({ error: 'CONFLICT', message: 'Slug, domain, or email already exists' }, 409);
      }
      return c.json({ error: 'INTERNAL_ERROR', message: 'Failed to create business' }, 500);
    }
  });

  app.patch('/api/businesses/:id', async (c) => {
    const id = c.req.param('id');
    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = updateBusinessSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }
    const existing = await c.env.DB.prepare(`SELECT * FROM businesses WHERE id = ?`)
      .bind(id)
      .first<{ id: string; name: string; domain: string; color: string; is_active: number }>();
    if (!existing) return c.json({ error: 'NOT_FOUND' }, 404);

    const d = parsed.data;
    await c.env.DB.prepare(
      `UPDATE businesses
       SET name = ?, domain = ?, color = ?, is_active = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    )
      .bind(
        d.name ?? existing.name,
        d.domain ?? existing.domain,
        d.color ?? existing.color,
        d.isActive !== undefined ? (d.isActive ? 1 : 0) : existing.is_active,
        id,
      )
      .run();

    return c.json({ ok: true, id });
  });

  app.delete('/api/businesses/:id', async (c) => {
    const id = c.req.param('id');
    if (c.req.query('confirm') !== 'true') {
      return c.json({ error: 'CONFIRMATION_REQUIRED' }, 400);
    }
    const biz = await c.env.DB.prepare(`SELECT id, is_system FROM businesses WHERE id = ?`)
      .bind(id)
      .first<{ id: string; is_system: number }>();
    if (!biz) return c.json({ error: 'NOT_FOUND' }, 404);
    if (biz.is_system === 1) return c.json({ error: 'FORBIDDEN' }, 403);

    // Purge stored raw .eml & attachment blobs before cascade-deleting DB rows
    const [msgBlobs, attBlobs] = await Promise.all([
      c.env.DB.prepare(
        `SELECT raw_blob_key, storage_mode FROM messages WHERE business_id = ? AND raw_blob_key IS NOT NULL`,
      )
        .bind(id)
        .all<{ raw_blob_key: string; storage_mode: StorageMode }>(),
      c.env.DB.prepare(
        `SELECT a.blob_key, a.storage_mode
         FROM attachments a
         LEFT JOIN messages m ON m.id = a.message_id
         LEFT JOIN drafts d ON d.id = a.draft_id
         WHERE m.business_id = ? OR d.business_id = ?`,
      )
        .bind(id, id)
        .all<{ blob_key: string; storage_mode: StorageMode }>(),
    ]);
    for (const b of msgBlobs.results ?? []) {
      await deleteBlob(c.env, b.raw_blob_key, b.storage_mode);
    }
    for (const a of attBlobs.results ?? []) {
      await deleteBlob(c.env, a.blob_key, a.storage_mode);
    }

    await c.env.DB.prepare(`DELETE FROM businesses WHERE id = ?`).bind(id).run();
    return c.json({ ok: true, deletedId: id });
  });

  // --- Identities ---

  app.post('/api/businesses/:id/identities', async (c) => {
    const businessId = c.req.param('id');
    const biz = await c.env.DB.prepare(`SELECT id FROM businesses WHERE id = ?`)
      .bind(businessId)
      .first();
    if (!biz) return c.json({ error: 'NOT_FOUND' }, 404);

    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = createIdentityInputSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }
    const d = parsed.data;
    const id = `id_${crypto.randomUUID()}`;

    try {
      if (d.isDefault) {
        await c.env.DB.prepare(`UPDATE identities SET is_default = 0 WHERE business_id = ?`)
          .bind(businessId)
          .run();
      }
      await c.env.DB.prepare(
        `INSERT INTO identities (
          id, business_id, email, display_name, reply_to,
          signature_html, signature_text, is_default
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          id,
          businessId,
          d.email,
          d.displayName,
          d.replyTo ?? null,
          d.signatureHtml,
          d.signatureText,
          d.isDefault ? 1 : 0,
        )
        .run();

      const dto: IdentityDTO = {
        id,
        businessId,
        email: d.email,
        displayName: d.displayName,
        replyTo: d.replyTo ?? null,
        signatureHtml: d.signatureHtml,
        signatureText: d.signatureText,
        isDefault: d.isDefault,
      };
      return c.json(dto, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        return c.json({ error: 'CONFLICT', message: 'Identity email already exists' }, 409);
      }
      return c.json({ error: 'INTERNAL_ERROR', message: 'Failed to create identity' }, 500);
    }
  });

  app.patch('/api/identities/:id', async (c) => {
    const id = c.req.param('id');
    const existing = await c.env.DB.prepare(`SELECT * FROM identities WHERE id = ?`)
      .bind(id)
      .first<{
        id: string;
        business_id: string;
        display_name: string;
        reply_to: string | null;
        signature_html: string;
        signature_text: string;
        is_default: number;
      }>();
    if (!existing) return c.json({ error: 'NOT_FOUND' }, 404);

    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = updateIdentityInputSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }
    const d = parsed.data;

    if (d.isDefault) {
      await c.env.DB.prepare(`UPDATE identities SET is_default = 0 WHERE business_id = ?`)
        .bind(existing.business_id)
        .run();
    }
    await c.env.DB.prepare(
      `UPDATE identities
       SET display_name = ?, reply_to = ?, signature_html = ?, signature_text = ?,
           is_default = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
    )
      .bind(
        d.displayName ?? existing.display_name,
        d.replyTo !== undefined ? d.replyTo : existing.reply_to,
        d.signatureHtml ?? existing.signature_html,
        d.signatureText ?? existing.signature_text,
        d.isDefault !== undefined ? (d.isDefault ? 1 : 0) : existing.is_default,
        id,
      )
      .run();

    return c.json({ ok: true, id });
  });

  app.delete('/api/identities/:id', async (c) => {
    const id = c.req.param('id');
    await c.env.DB.prepare(`DELETE FROM identities WHERE id = ?`).bind(id).run();
    return c.json({ ok: true, deletedId: id });
  });

  // --- Outbound Providers ---

  app.put('/api/businesses/:id/provider', async (c) => {
    const businessId = c.req.param('id');
    const biz = await c.env.DB.prepare(`SELECT id FROM businesses WHERE id = ?`)
      .bind(businessId)
      .first();
    if (!biz) return c.json({ error: 'NOT_FOUND' }, 404);

    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = upsertProviderSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const summary = await saveEncryptedProviderD1(c.env, businessId, parsed.data);
    return c.json(summary);
  });

  app.post('/api/businesses/:id/provider/test', async (c) => {
    const businessId = c.req.param('id');
    const biz = await c.env.DB.prepare(`SELECT id, name, domain FROM businesses WHERE id = ?`)
      .bind(businessId)
      .first<{ id: string; name: string; domain: string }>();
    if (!biz) return c.json({ error: 'NOT_FOUND' }, 404);

    let body: unknown = {};
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const parsed = testProviderSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const provRow = await c.env.DB.prepare(
      `SELECT encrypted_config, iv, auth_tag FROM outbound_providers WHERE business_id = ?`,
    )
      .bind(businessId)
      .first<{ encrypted_config: string; iv: string; auth_tag: string }>();

    if (!provRow) {
      return c.json({ ok: false, message: 'No outbound provider configured for this business' }, 400);
    }

    try {
      const cfg = await decryptJson<DecryptedCloudProviderConfig>(
        provRow.encrypted_config,
        provRow.iv,
        provRow.auth_tag,
        c.env.APP_MASTER_KEY,
      );

      const verified = await verifyCloudProvider(cfg, fetchImpl);
      if (verified.ok) {
        await c.env.DB.prepare(
          `UPDATE outbound_providers
           SET is_verified = 1, last_tested_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE business_id = ?`,
        )
          .bind(businessId)
          .run();
      }

      if (parsed.data.testEmail) {
        const defId = await c.env.DB.prepare(
          `SELECT email, display_name, reply_to FROM identities
           WHERE business_id = ? ORDER BY is_default DESC LIMIT 1`,
        )
          .bind(businessId)
          .first<{ email: string; display_name: string; reply_to: string | null }>();

        const email: CloudOutboundEmail = {
          messageId: `<${crypto.randomUUID()}@${biz.domain}>`,
          from: defId
            ? { name: defId.display_name, address: defId.email }
            : { name: biz.name, address: `noreply@${biz.domain}` },
          replyTo: defId?.reply_to ?? undefined,
          to: [{ address: parsed.data.testEmail }],
          cc: [],
          bcc: [],
          subject: `zvmail Cloud Test — ${biz.name}`,
          html: `<p>Hello! This is an anti-spam deliverability test email from <strong>${escapeHtmlText(biz.name)}</strong> (${escapeHtmlText(biz.domain)}) running on Cloudflare Free Tier.</p>`,
          text: `Hello! This is an anti-spam deliverability test email from ${biz.name} (${biz.domain}) running on Cloudflare Free Tier.`,
          references: [],
          attachments: [],
          sentAt: new Date().toISOString(),
        };

        const sent = await dispatchCloudOutbound(cfg, email, fetchImpl);
        return c.json({
          ok: true,
          message: `${verified.message}. Test email sent to ${parsed.data.testEmail}.`,
          providerMessageId: sent.providerMessageId,
        });
      }

      return c.json(verified);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Provider verification failed';
      return c.json({ ok: false, error: 'PROVIDER_TEST_FAILED', message: msg }, 400);
    }
  });

  // --- DNS Checker (Cloudflare DoH) ---

  app.get('/api/businesses/:id/dns-check', async (c) => {
    const id = c.req.param('id');
    const biz = await c.env.DB.prepare(
      `SELECT b.domain, p.dkim_selector
       FROM businesses b
       LEFT JOIN outbound_providers p ON p.business_id = b.id
       WHERE b.id = ?`,
    )
      .bind(id)
      .first<{ domain: string; dkim_selector: string | null }>();

    if (!biz) return c.json({ error: 'NOT_FOUND' }, 404);
    const rawSelector = c.req.query('dkimSelector')?.trim() || biz.dkim_selector || 'default';
    const parsedSelector = dkimSelectorSchema.safeParse(rawSelector);
    if (!parsedSelector.success) {
      return c.json({ error: 'VALIDATION_ERROR', message: 'Invalid DKIM selector' }, 400);
    }
    const result = await checkDomainDnsCloud(biz.domain, parsedSelector.data, fetchImpl);
    return c.json(result);
  });

  // --- Threads & Messages ---

  app.get('/api/threads', async (c) => {
    const businessId = c.req.query('businessId')?.trim() || '';
    const folderParam = c.req.query('folder')?.trim().toLowerCase() || 'inbox';
    const labelId = c.req.query('labelId')?.trim() || '';
    const q = (c.req.query('q')?.trim() || '').slice(0, 300);
    const cursor = c.req.query('cursor')?.trim() || '';
    const rawLimit = Number(c.req.query('limit') ?? '50');
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(100, Math.floor(rawLimit)))
      : 50;

    const where: string[] = [];
    const params: unknown[] = [];

    if (businessId) {
      where.push('t.business_id = ?');
      params.push(businessId);
    }

    const parsedQ = parseSearchQuery(q);
    const effectiveFolder = parsedQ.folder ?? folderParam;

    if (effectiveFolder === 'starred') {
      where.push("t.is_starred = 1 AND t.folder NOT IN ('trash', 'spam')");
    } else if (effectiveFolder === 'all') {
      where.push("t.folder NOT IN ('trash', 'spam')");
    } else if (
      effectiveFolder === 'inbox' ||
      effectiveFolder === 'sent' ||
      effectiveFolder === 'archive' ||
      effectiveFolder === 'spam' ||
      effectiveFolder === 'trash'
    ) {
      if (effectiveFolder === 'sent') {
        where.push(
          `(t.folder = 'sent' OR EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.direction = 'outbound')) AND t.folder NOT IN ('trash', 'spam')`,
        );
      } else {
        where.push('t.folder = ?');
        params.push(effectiveFolder);
      }
    }

    if (labelId) {
      where.push(
        `EXISTS (SELECT 1 FROM thread_labels tl WHERE tl.thread_id = t.id AND tl.label_id = ?)`,
      );
      params.push(labelId);
    }

    if (parsedQ.hasAttachment) where.push('t.has_attachments = 1');
    if (parsedQ.isUnread === true) where.push('t.unread_count > 0');
    else if (parsedQ.isUnread === false) where.push('t.unread_count = 0');
    if (parsedQ.isStarred === true) where.push('t.is_starred = 1');

    for (const bizFilter of parsedQ.biz.slice(0, 5)) {
      where.push(
        "(LOWER(b.slug) LIKE ? ESCAPE '\\' OR LOWER(b.domain) LIKE ? ESCAPE '\\' OR LOWER(b.name) LIKE ? ESCAPE '\\')",
      );
      const pat = `%${escapeLikePattern(bizFilter)}%`;
      params.push(pat, pat, pat);
    }
    for (const fromFilter of parsedQ.from.slice(0, 5)) {
      where.push(
        `EXISTS (SELECT 1 FROM messages mf WHERE mf.thread_id = t.id AND (LOWER(mf.from_address) LIKE ? ESCAPE '\\' OR LOWER(mf.from_name) LIKE ? ESCAPE '\\'))`,
      );
      const pat = `%${escapeLikePattern(fromFilter)}%`;
      params.push(pat, pat);
    }
    for (const toFilter of parsedQ.to.slice(0, 5)) {
      where.push(
        `EXISTS (SELECT 1 FROM messages mt WHERE mt.thread_id = t.id AND LOWER(mt.to_json) LIKE ? ESCAPE '\\')`,
      );
      params.push(`%${escapeLikePattern(toFilter)}%`);
    }

    if (parsedQ.freeText) {
      const ftsMatch = escapeFtsTerm(parsedQ.freeText);
      if (ftsMatch) {
        where.push(
          `(t.id IN (SELECT thread_id FROM messages_fts WHERE messages_fts MATCH ?)
            OR EXISTS (SELECT 1 FROM attachments a JOIN messages ma ON ma.id = a.message_id WHERE ma.thread_id = t.id AND LOWER(a.filename) LIKE ? ESCAPE '\\'))`,
        );
        params.push(ftsMatch, `%${escapeLikePattern(parsedQ.freeText.toLowerCase())}%`);
      }
    }

    const whereCount = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const countRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS total FROM threads t JOIN businesses b ON b.id = t.business_id ${whereCount}`,
    )
      .bind(...params)
      .first<{ total: number }>();

    const cursorWhere = [...where];
    const cursorParams = [...params];
    if (cursor) {
      cursorWhere.push('t.last_message_at < ?');
      cursorParams.push(cursor);
    }
    const whereList = cursorWhere.length > 0 ? `WHERE ${cursorWhere.join(' AND ')}` : '';

    const rowsRes = await c.env.DB.prepare(
      `SELECT t.*, b.name AS business_name, b.color AS business_color
       FROM threads t
       JOIN businesses b ON b.id = t.business_id
       ${whereList}
       ORDER BY t.last_message_at DESC
       LIMIT ?`,
    )
      .bind(...cursorParams, limit + 1)
      .all<{
        id: string;
        business_id: string;
        business_name: string;
        business_color: string;
        subject: string;
        snippet: string;
        participants_json: string;
        folder: MailFolder;
        is_starred: number;
        has_attachments: number;
        message_count: number;
        unread_count: number;
        last_message_at: string;
      }>();

    const rows = rowsRes.results ?? [];
    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? (sliced[sliced.length - 1]?.last_message_at ?? null) : null;

    const labelsByThread = new Map<string, LabelDTO[]>();
    if (sliced.length > 0) {
      for (const idChunk of chunkArray(sliced.map((r) => r.id), D1_IN_CHUNK_SIZE)) {
        const ph = idChunk.map(() => '?').join(',');
        const lblRes = await c.env.DB.prepare(
          `SELECT tl.thread_id, l.id, l.business_id, l.name, l.color
           FROM thread_labels tl
           JOIN labels l ON l.id = tl.label_id
           WHERE tl.thread_id IN (${ph})`,
        )
          .bind(...idChunk)
          .all<{
            thread_id: string;
            id: string;
            business_id: string | null;
            name: string;
            color: string;
          }>();

        for (const lr of lblRes.results ?? []) {
          const list = labelsByThread.get(lr.thread_id) ?? [];
          list.push({ id: lr.id, businessId: lr.business_id, name: lr.name, color: lr.color });
          labelsByThread.set(lr.thread_id, list);
        }
      }
    }

    const items: ThreadSummaryDTO[] = sliced.map((r) => ({
      id: r.id,
      businessId: r.business_id,
      businessName: r.business_name,
      businessColor: r.business_color,
      subject: r.subject,
      snippet: r.snippet,
      participants: safeJson<EmailAddress[]>(r.participants_json, []),
      folder: r.folder,
      isStarred: r.is_starred === 1,
      hasAttachments: r.has_attachments === 1,
      messageCount: r.message_count,
      unreadCount: r.unread_count,
      labels: labelsByThread.get(r.id) ?? [],
      lastMessageAt: r.last_message_at,
    }));

    const resp: ThreadListResponse = {
      items,
      nextCursor,
      totalCount: countRow?.total ?? 0,
    };
    return c.json(resp);
  });

  app.get('/api/threads/:id', async (c) => {
    const id = c.req.param('id');
    const threadRow = await c.env.DB.prepare(
      `SELECT t.*, b.name AS business_name, b.color AS business_color
       FROM threads t
       JOIN businesses b ON b.id = t.business_id
       WHERE t.id = ?`,
    )
      .bind(id)
      .first<{
        id: string;
        business_id: string;
        business_name: string;
        business_color: string;
        subject: string;
        snippet: string;
        participants_json: string;
        folder: MailFolder;
        is_starred: number;
        has_attachments: number;
        message_count: number;
        unread_count: number;
        last_message_at: string;
      }>();

    if (!threadRow) return c.json({ error: 'NOT_FOUND' }, 404);

    const [lblRes, msgRes, attRes] = await Promise.all([
      c.env.DB.prepare(
        `SELECT l.id, l.business_id, l.name, l.color
         FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
         WHERE tl.thread_id = ?`,
      )
        .bind(id)
        .all<{ id: string; business_id: string | null; name: string; color: string }>(),
      c.env.DB.prepare(`SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC`)
        .bind(id)
        .all<{
          id: string;
          thread_id: string;
          business_id: string;
          identity_id: string | null;
          direction: 'inbound' | 'outbound';
          rfc_message_id: string | null;
          from_name: string;
          from_address: string;
          to_json: string;
          cc_json: string;
          bcc_json: string;
          subject: string;
          body_text: string;
          body_html: string;
          has_attachments: number;
          is_read: number;
          is_starred: number;
          auth_results_json: string;
          sent_at: string;
        }>(),
      c.env.DB.prepare(
        `SELECT a.id, a.message_id, a.filename, a.mime_type, a.size_bytes, a.content_id, a.is_inline
         FROM attachments a
         JOIN messages m ON m.id = a.message_id
         WHERE m.thread_id = ?`,
      )
        .bind(id)
        .all<{
          id: string;
          message_id: string;
          filename: string;
          mime_type: string;
          size_bytes: number;
          content_id: string | null;
          is_inline: number;
        }>(),
    ]);

    const attsByMsg = new Map<string, AttachmentDTO[]>();
    for (const a of attRes.results ?? []) {
      const list = attsByMsg.get(a.message_id) ?? [];
      list.push({
        id: a.id,
        filename: a.filename,
        mimeType: a.mime_type,
        sizeBytes: a.size_bytes,
        contentId: a.content_id,
        isInline: a.is_inline === 1,
        downloadUrl: `/api/attachments/${a.id}/download`,
      });
      attsByMsg.set(a.message_id, list);
    }

    const messages: MessageDTO[] = (msgRes.results ?? []).map((m) => ({
      id: m.id,
      threadId: m.thread_id,
      businessId: m.business_id,
      identityId: m.identity_id,
      direction: m.direction,
      rfcMessageId: m.rfc_message_id,
      from: { name: m.from_name || undefined, address: m.from_address },
      to: safeJson<EmailAddress[]>(m.to_json, []),
      cc: safeJson<EmailAddress[]>(m.cc_json, []),
      bcc: safeJson<EmailAddress[]>(m.bcc_json, []),
      subject: m.subject,
      bodyText: m.body_text,
      bodyHtml: m.body_html,
      hasAttachments: m.has_attachments === 1,
      isRead: m.is_read === 1,
      isStarred: m.is_starred === 1,
      authResults: safeJson<AuthResults>(m.auth_results_json, {
        spf: 'unknown',
        dkim: 'unknown',
        dmarc: 'unknown',
      }),
      attachments: attsByMsg.get(m.id) ?? [],
      sentAt: m.sent_at,
    }));

    const detail: ThreadDetailDTO = {
      id: threadRow.id,
      businessId: threadRow.business_id,
      businessName: threadRow.business_name,
      businessColor: threadRow.business_color,
      subject: threadRow.subject,
      snippet: threadRow.snippet,
      participants: safeJson<EmailAddress[]>(threadRow.participants_json, []),
      folder: threadRow.folder,
      isStarred: threadRow.is_starred === 1,
      hasAttachments: threadRow.has_attachments === 1,
      messageCount: threadRow.message_count,
      unreadCount: threadRow.unread_count,
      labels: (lblRes.results ?? []).map((l) => ({
        id: l.id,
        businessId: l.business_id,
        name: l.name,
        color: l.color,
      })),
      lastMessageAt: threadRow.last_message_at,
      messages,
    };

    return c.json(detail);
  });

  app.patch('/api/threads/bulk', async (c) => {
    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = bulkThreadRequestSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const { threadIds, action, labelId } = parsed.data;
    // Chunk IN(...) clauses to stay safely below Cloudflare D1's 100 bound parameter limit
    const chunks = chunkArray(threadIds, D1_IN_CHUNK_SIZE);

    switch (action) {
      case 'read':
        for (const chunk of chunks) {
          const ph = chunk.map(() => '?').join(',');
          await c.env.DB.prepare(`UPDATE messages SET is_read = 1 WHERE thread_id IN (${ph})`)
            .bind(...chunk)
            .run();
        }
        for (const tid of threadIds) await recalculateThreadStatsD1(c.env.DB, tid);
        break;
      case 'unread':
        for (const tid of threadIds) {
          await c.env.DB.prepare(
            `UPDATE messages SET is_read = 0
             WHERE id = (SELECT id FROM messages WHERE thread_id = ? ORDER BY sent_at DESC LIMIT 1)`,
          )
            .bind(tid)
            .run();
          await recalculateThreadStatsD1(c.env.DB, tid);
        }
        break;
      case 'star':
        for (const chunk of chunks) {
          const ph = chunk.map(() => '?').join(',');
          await c.env.DB.prepare(
            `UPDATE threads SET is_starred = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id IN (${ph})`,
          )
            .bind(...chunk)
            .run();
        }
        break;
      case 'unstar':
        for (const chunk of chunks) {
          const ph = chunk.map(() => '?').join(',');
          await c.env.DB.batch([
            c.env.DB.prepare(
              `UPDATE threads SET is_starred = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
               WHERE id IN (${ph})`,
            ).bind(...chunk),
            c.env.DB.prepare(`UPDATE messages SET is_starred = 0 WHERE thread_id IN (${ph})`).bind(
              ...chunk,
            ),
          ]);
        }
        break;
      case 'archive':
      case 'inbox':
      case 'trash':
      case 'spam':
        for (const chunk of chunks) {
          const ph = chunk.map(() => '?').join(',');
          await c.env.DB.prepare(
            `UPDATE threads SET folder = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id IN (${ph})`,
          )
            .bind(action, ...chunk)
            .run();
        }
        break;
      case 'delete_forever': {
        for (const chunk of chunks) {
          const ph = chunk.map(() => '?').join(',');
          const msgBlobs = await c.env.DB.prepare(
            `SELECT raw_blob_key, storage_mode FROM messages WHERE thread_id IN (${ph}) AND raw_blob_key IS NOT NULL`,
          )
            .bind(...chunk)
            .all<{ raw_blob_key: string; storage_mode: StorageMode }>();

          const attBlobs = await c.env.DB.prepare(
            `SELECT a.blob_key, a.storage_mode
             FROM attachments a JOIN messages m ON m.id = a.message_id
             WHERE m.thread_id IN (${ph})`,
          )
            .bind(...chunk)
            .all<{ blob_key: string; storage_mode: StorageMode }>();

          for (const b of msgBlobs.results ?? []) {
            await deleteBlob(c.env, b.raw_blob_key, b.storage_mode);
          }
          for (const a of attBlobs.results ?? []) {
            await deleteBlob(c.env, a.blob_key, a.storage_mode);
          }
          await c.env.DB.prepare(`DELETE FROM threads WHERE id IN (${ph})`)
            .bind(...chunk)
            .run();
        }
        break;
      }
      case 'add_label':
        if (labelId) {
          const lblRow = await c.env.DB.prepare(
            `SELECT id, business_id FROM labels WHERE id = ? LIMIT 1`,
          )
            .bind(labelId)
            .first<{ id: string; business_id: string | null }>();
          if (!lblRow) {
            return c.json({ error: 'NOT_FOUND', message: 'Label not found' }, 404);
          }
          for (const chunk of chunks) {
            if (lblRow.business_id === null) {
              await c.env.DB.batch(
                chunk.map((tid) =>
                  c.env.DB.prepare(
                    `INSERT OR IGNORE INTO thread_labels (thread_id, label_id)
                     SELECT id, ? FROM threads WHERE id = ?`,
                  ).bind(labelId, tid),
                ),
              );
            } else {
              // Enforce business isolation: business-scoped labels can only be applied to threads of that business
              await c.env.DB.batch(
                chunk.map((tid) =>
                  c.env.DB.prepare(
                    `INSERT OR IGNORE INTO thread_labels (thread_id, label_id)
                     SELECT id, ? FROM threads WHERE id = ? AND business_id = ?`,
                  ).bind(labelId, tid, lblRow.business_id),
                ),
              );
            }
          }
        }
        break;
      case 'remove_label':
        if (labelId) {
          for (const chunk of chunks) {
            const ph = chunk.map(() => '?').join(',');
            await c.env.DB.prepare(
              `DELETE FROM thread_labels WHERE label_id = ? AND thread_id IN (${ph})`,
            )
              .bind(labelId, ...chunk)
              .run();
          }
        }
        break;
    }

    return c.json({ ok: true, action, affectedCount: threadIds.length });
  });

  app.get('/api/messages/:id/original', async (c) => {
    const id = c.req.param('id');
    const row = await c.env.DB.prepare(
      `SELECT id, raw_blob_key, storage_mode, auth_results_json, headers_json FROM messages WHERE id = ?`,
    )
      .bind(id)
      .first<{
        id: string;
        raw_blob_key: string | null;
        storage_mode: StorageMode;
        auth_results_json: string;
        headers_json: string;
      }>();

    if (!row) return c.json({ error: 'NOT_FOUND' }, 404);

    let rawEml = '';
    if (row.raw_blob_key) {
      const bytes = await getBlob(c.env, row.raw_blob_key, row.storage_mode);
      if (bytes) rawEml = new TextDecoder().decode(bytes);
    }

    const dto: OriginalMessageDTO = {
      messageId: row.id,
      rawEml,
      authResults: safeJson<AuthResults>(row.auth_results_json, {
        spf: 'unknown',
        dkim: 'unknown',
        dmarc: 'unknown',
      }),
      headers: safeJson<Record<string, string | string[]>>(row.headers_json, {}),
    };
    return c.json(dto);
  });

  app.get('/api/attachments/:id/download', async (c) => {
    const id = c.req.param('id');
    const row = await c.env.DB.prepare(
      `SELECT id, filename, mime_type, blob_key, storage_mode, is_inline FROM attachments WHERE id = ?`,
    )
      .bind(id)
      .first<{
        id: string;
        filename: string;
        mime_type: string;
        blob_key: string;
        storage_mode: StorageMode;
        is_inline: number;
      }>();

    if (!row) return c.json({ error: 'NOT_FOUND' }, 404);
    const bytes = await getBlob(c.env, row.blob_key, row.storage_mode);
    if (!bytes) return c.json({ error: 'NOT_FOUND' }, 404);

    const safeName = sanitizeFilename(row.filename);
    const normalizedMime = (row.mime_type || '').split(';')[0]?.trim().toLowerCase() ?? '';
    const isSafeInlineImage = row.is_inline === 1 && SAFE_INLINE_IMAGE_TYPES.has(normalizedMime);
    const disposition = isSafeInlineImage
      ? `inline; filename="${safeName}"`
      : `attachment; filename="${safeName}"`;
    const responseContentType = isSafeInlineImage ? normalizedMime : 'application/octet-stream';

    return new Response(toArrayBuffer(bytes), {
      status: 200,
      headers: {
        'content-type': responseContentType,
        'content-disposition': disposition,
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  });

  // --- Drafts & Sending ---

  app.get('/api/drafts', async (c) => {
    const businessId = c.req.query('businessId')?.trim();
    const res = businessId
      ? await c.env.DB.prepare(`SELECT * FROM drafts WHERE business_id = ? ORDER BY updated_at DESC`)
          .bind(businessId)
          .all<{
            id: string;
            business_id: string;
            identity_id: string;
            thread_id: string | null;
            reply_to_message_id: string | null;
            mode: 'new' | 'reply' | 'reply_all' | 'forward';
            to_json: string;
            cc_json: string;
            bcc_json: string;
            subject: string;
            body_html: string;
            body_text: string;
            updated_at: string;
          }>()
      : await c.env.DB.prepare(`SELECT * FROM drafts ORDER BY updated_at DESC`).all<{
          id: string;
          business_id: string;
          identity_id: string;
          thread_id: string | null;
          reply_to_message_id: string | null;
          mode: 'new' | 'reply' | 'reply_all' | 'forward';
          to_json: string;
          cc_json: string;
          bcc_json: string;
          subject: string;
          body_html: string;
          body_text: string;
          updated_at: string;
        }>();

    const items: DraftDTO[] = [];
    for (const d of res.results ?? []) {
      const attRes = await c.env.DB.prepare(
        `SELECT id, filename, mime_type, size_bytes, content_id, is_inline FROM attachments WHERE draft_id = ?`,
      )
        .bind(d.id)
        .all<{
          id: string;
          filename: string;
          mime_type: string;
          size_bytes: number;
          content_id: string | null;
          is_inline: number;
        }>();

      items.push({
        id: d.id,
        businessId: d.business_id,
        identityId: d.identity_id,
        threadId: d.thread_id,
        replyToMessageId: d.reply_to_message_id,
        mode: d.mode,
        to: safeJson<EmailAddress[]>(d.to_json, []),
        cc: safeJson<EmailAddress[]>(d.cc_json, []),
        bcc: safeJson<EmailAddress[]>(d.bcc_json, []),
        subject: d.subject,
        bodyHtml: d.body_html,
        bodyText: d.body_text,
        attachments: (attRes.results ?? []).map((a) => ({
          id: a.id,
          filename: a.filename,
          mimeType: a.mime_type,
          sizeBytes: a.size_bytes,
          contentId: a.content_id,
          isInline: a.is_inline === 1,
          downloadUrl: `/api/attachments/${a.id}/download`,
        })),
        updatedAt: d.updated_at,
      });
    }

    return c.json({ items });
  });

  app.post('/api/drafts', async (c) => {
    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = upsertDraftSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }
    const d = parsed.data;
    // Enforce strict multi-business isolation: identity & thread must belong to businessId
    const validIdentity = await c.env.DB.prepare(
      `SELECT id FROM identities WHERE id = ? AND business_id = ?`,
    )
      .bind(d.identityId, d.businessId)
      .first();
    if (!validIdentity) {
      return c.json(
        { error: 'BAD_REQUEST', message: 'Selected identity does not belong to the specified business' },
        400,
      );
    }
    if (d.threadId) {
      const validThread = await c.env.DB.prepare(
        `SELECT id FROM threads WHERE id = ? AND business_id = ?`,
      )
        .bind(d.threadId, d.businessId)
        .first();
      if (!validThread) {
        return c.json(
          { error: 'BAD_REQUEST', message: 'Selected thread does not belong to the specified business' },
          400,
        );
      }
    }
    if (d.replyToMessageId) {
      const validParent = await c.env.DB.prepare(
        `SELECT id FROM messages WHERE id = ? AND business_id = ?`,
      )
        .bind(d.replyToMessageId, d.businessId)
        .first();
      if (!validParent) {
        return c.json(
          { error: 'BAD_REQUEST', message: 'Selected reply-to message does not belong to the specified business' },
          400,
        );
      }
    }

    const id = `drf_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    await c.env.DB.prepare(
      `INSERT INTO drafts (
        id, business_id, identity_id, thread_id, reply_to_message_id,
        mode, to_json, cc_json, bcc_json, subject, body_html, body_text, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        d.businessId,
        d.identityId,
        d.threadId ?? null,
        d.replyToMessageId ?? null,
        d.mode,
        JSON.stringify(d.to),
        JSON.stringify(d.cc),
        JSON.stringify(d.bcc),
        d.subject,
        d.bodyHtml,
        d.bodyText,
        now,
      )
      .run();

    const dto: DraftDTO = {
      id,
      businessId: d.businessId,
      identityId: d.identityId,
      threadId: d.threadId ?? null,
      replyToMessageId: d.replyToMessageId ?? null,
      mode: d.mode,
      to: d.to,
      cc: d.cc,
      bcc: d.bcc,
      subject: d.subject,
      bodyHtml: d.bodyHtml,
      bodyText: d.bodyText,
      attachments: [],
      updatedAt: now,
    };
    return c.json(dto, 201);
  });

  app.patch('/api/drafts/:id', async (c) => {
    const id = c.req.param('id');
    const existing = await c.env.DB.prepare(`SELECT id, business_id FROM drafts WHERE id = ?`)
      .bind(id)
      .first<{ id: string; business_id: string }>();
    if (!existing) return c.json({ error: 'NOT_FOUND' }, 404);

    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = upsertDraftSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }
    const d = parsed.data;
    const validIdentity = await c.env.DB.prepare(
      `SELECT id FROM identities WHERE id = ? AND business_id = ?`,
    )
      .bind(d.identityId, d.businessId)
      .first();
    if (!validIdentity) {
      return c.json(
        { error: 'BAD_REQUEST', message: 'Selected identity does not belong to the specified business' },
        400,
      );
    }
    if (d.threadId) {
      const validThread = await c.env.DB.prepare(
        `SELECT id FROM threads WHERE id = ? AND business_id = ?`,
      )
        .bind(d.threadId, d.businessId)
        .first();
      if (!validThread) {
        return c.json(
          { error: 'BAD_REQUEST', message: 'Selected thread does not belong to the specified business' },
          400,
        );
      }
    }
    if (d.replyToMessageId) {
      const validParent = await c.env.DB.prepare(
        `SELECT id FROM messages WHERE id = ? AND business_id = ?`,
      )
        .bind(d.replyToMessageId, d.businessId)
        .first();
      if (!validParent) {
        return c.json(
          { error: 'BAD_REQUEST', message: 'Selected reply-to message does not belong to the specified business' },
          400,
        );
      }
    }
    if (d.businessId !== existing.business_id) {
      const attCount = await c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM attachments WHERE draft_id = ?`,
      )
        .bind(id)
        .first<{ cnt: number }>();
      if ((attCount?.cnt ?? 0) > 0) {
        return c.json(
          {
            error: 'FORBIDDEN_BUSINESS_CHANGE',
            message: 'Cannot change draft business while attachments are attached',
          },
          403,
        );
      }
    }

    const now = new Date().toISOString();

    await c.env.DB.prepare(
      `UPDATE drafts
       SET business_id = ?, identity_id = ?, thread_id = ?, reply_to_message_id = ?,
           mode = ?, to_json = ?, cc_json = ?, bcc_json = ?,
           subject = ?, body_html = ?, body_text = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(
        d.businessId,
        d.identityId,
        d.threadId ?? null,
        d.replyToMessageId ?? null,
        d.mode,
        JSON.stringify(d.to),
        JSON.stringify(d.cc),
        JSON.stringify(d.bcc),
        d.subject,
        d.bodyHtml,
        d.bodyText,
        now,
        id,
      )
      .run();

    return c.json({ ok: true, id, updatedAt: now });
  });

  app.post('/api/drafts/:id/attachments', async (c) => {
    const draftId = c.req.param('id');
    const existing = await c.env.DB.prepare(`SELECT id FROM drafts WHERE id = ?`)
      .bind(draftId)
      .first();
    if (!existing) return c.json({ error: 'NOT_FOUND' }, 404);

    const maxMb = Number(c.env.MAX_OUTBOUND_ATTACHMENT_MB ?? '10');
    const maxBytes = maxMb * 1024 * 1024;
    // Reject obviously oversized multipart bodies before buffering into Worker memory
    const contentLength = Number(c.req.header('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxBytes + 256 * 1024) {
      return c.json({ error: 'PAYLOAD_TOO_LARGE', message: `Max attachment size is ${maxMb} MB` }, 413);
    }

    const formData = await c.req.formData();
    const fileEntry = formData.get('file');
    if (!(fileEntry instanceof File)) {
      return c.json({ error: 'MISSING_FILE' }, 400);
    }

    const current = await c.env.DB.prepare(
      `SELECT COALESCE(SUM(size_bytes), 0) AS total FROM attachments WHERE draft_id = ?`,
    )
      .bind(draftId)
      .first<{ total: number }>();

    if ((current?.total ?? 0) + fileEntry.size > maxBytes) {
      return c.json({ error: 'PAYLOAD_TOO_LARGE', message: `Max attachment size is ${maxMb} MB` }, 413);
    }

    const attId = `att_${crypto.randomUUID()}`;
    const safeName = sanitizeFilename(fileEntry.name);
    const safeMime = sanitizeMimeType(fileEntry.type);
    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    const blobKey = `att/${draftId}/${attId}_${safeName}`;

    try {
      const storageMode = await putBlob(
        c.env,
        blobKey,
        bytes,
        safeMime,
      );

      await c.env.DB.prepare(
        `INSERT INTO attachments (
          id, message_id, draft_id, filename, mime_type, size_bytes,
          content_id, is_inline, blob_key, storage_mode
        ) VALUES (?, NULL, ?, ?, ?, ?, NULL, 0, ?, ?)`,
      )
        .bind(
          attId,
          draftId,
          safeName,
          safeMime,
          bytes.byteLength,
          blobKey,
          storageMode,
        )
        .run();

      const dto: AttachmentDTO = {
        id: attId,
        filename: safeName,
        mimeType: safeMime,
        sizeBytes: bytes.byteLength,
        contentId: null,
        isInline: false,
        downloadUrl: `/api/attachments/${attId}/download`,
      };
      return c.json(dto, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed';
      return c.json({ error: 'UPLOAD_FAILED', message: msg }, 413);
    }
  });

  app.delete('/api/drafts/:id', async (c) => {
    const id = c.req.param('id');
    const atts = await c.env.DB.prepare(
      `SELECT blob_key, storage_mode FROM attachments WHERE draft_id = ?`,
    )
      .bind(id)
      .all<{ blob_key: string; storage_mode: StorageMode }>();

    for (const a of atts.results ?? []) {
      await deleteBlob(c.env, a.blob_key, a.storage_mode);
    }
    await c.env.DB.prepare(`DELETE FROM drafts WHERE id = ?`).bind(id).run();
    return c.json({ ok: true, deletedId: id });
  });

  app.post('/api/send', async (c) => {
    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = sendEmailRequestSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }
    const req = parsed.data;

    const biz = await c.env.DB.prepare(`SELECT id, slug, domain FROM businesses WHERE id = ?`)
      .bind(req.businessId)
      .first<{ id: string; slug: string; domain: string }>();
    if (!biz) return c.json({ error: 'NOT_FOUND', message: 'Business not found' }, 404);

    const identity = await c.env.DB.prepare(
      `SELECT id, email, display_name, reply_to FROM identities WHERE id = ? AND business_id = ?`,
    )
      .bind(req.identityId, req.businessId)
      .first<{ id: string; email: string; display_name: string; reply_to: string | null }>();
    if (!identity) {
      return c.json({ error: 'BAD_REQUEST', message: 'Identity does not belong to business' }, 400);
    }

    const provRow = await c.env.DB.prepare(
      `SELECT encrypted_config, iv, auth_tag FROM outbound_providers WHERE business_id = ?`,
    )
      .bind(req.businessId)
      .first<{ encrypted_config: string; iv: string; auth_tag: string }>();
    if (!provRow) {
      return c.json(
        { error: 'PROVIDER_REQUIRED', message: 'Configure an outbound HTTP API relay in Settings first.' },
        400,
      );
    }

    // Resolve threading headers strictly within the same business
    let inReplyTo: string | undefined;
    let references: string[] = [];
    if (req.replyToMessageId) {
      const parent = await c.env.DB.prepare(
        `SELECT rfc_message_id, references_json FROM messages WHERE id = ? AND business_id = ?`,
      )
        .bind(req.replyToMessageId, req.businessId)
        .first<{ rfc_message_id: string | null; references_json: string }>();
      if (parent) {
        inReplyTo = parent.rfc_message_id ?? undefined;
        references = safeJson<string[]>(parent.references_json, []);
        if (parent.rfc_message_id && !references.includes(parent.rfc_message_id)) {
          references.push(parent.rfc_message_id);
        }
      }
    }

    // Load attachments strictly from unattached drafts belonging to this business (prevents cross-business IDOR)
    const attachments: CloudOutboundAttachment[] = [];
    const verifiedAttIds: string[] = [];
    const attIds = req.attachmentIds ?? [];
    if (attIds.length > 0) {
      const ph = attIds.map(() => '?').join(',');
      const attRows = req.draftId
        ? await c.env.DB.prepare(
            `SELECT a.id, a.filename, a.mime_type, a.blob_key, a.storage_mode
             FROM attachments a
             JOIN drafts d ON d.id = a.draft_id
             WHERE a.message_id IS NULL AND a.draft_id = ? AND d.business_id = ? AND a.id IN (${ph})`,
          )
            .bind(req.draftId, req.businessId, ...attIds)
            .all<{
              id: string;
              filename: string;
              mime_type: string;
              blob_key: string;
              storage_mode: StorageMode;
            }>()
        : await c.env.DB.prepare(
            `SELECT a.id, a.filename, a.mime_type, a.blob_key, a.storage_mode
             FROM attachments a
             JOIN drafts d ON d.id = a.draft_id
             WHERE a.message_id IS NULL AND d.business_id = ? AND a.id IN (${ph})`,
          )
            .bind(req.businessId, ...attIds)
            .all<{
              id: string;
              filename: string;
              mime_type: string;
              blob_key: string;
              storage_mode: StorageMode;
            }>();

      if ((attRows.results ?? []).length !== attIds.length) {
        return c.json(
          { error: 'FORBIDDEN_ATTACHMENT', message: 'One or more attachments do not belong to this business draft' },
          403,
        );
      }

      for (const a of attRows.results ?? []) {
        const bytes = await getBlob(c.env, a.blob_key, a.storage_mode);
        if (bytes) {
          attachments.push({ filename: a.filename, mimeType: a.mime_type, bytes });
          verifiedAttIds.push(a.id);
        }
      }
    }

    const sentAt = new Date().toISOString();
    const html =
      req.bodyHtml.trim() ||
      `<div>${req.bodyText
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br/>')}</div>`;
    const text = req.bodyText.trim() || htmlToPlainText(html) || ' ';
    const subject = normalizeReplySubject(req.subject, Boolean(inReplyTo));
    const rfcMessageId = `<${crypto.randomUUID()}@${biz.domain.toLowerCase()}>`;

    const outboundEmail: CloudOutboundEmail = {
      messageId: rfcMessageId,
      from: { name: identity.display_name, address: identity.email },
      replyTo: identity.reply_to ?? undefined,
      to: req.to,
      cc: req.cc ?? [],
      bcc: req.bcc ?? [],
      subject,
      html,
      text,
      inReplyTo,
      references,
      attachments,
      sentAt,
    };

    try {
      const cfg = await decryptJson<DecryptedCloudProviderConfig>(
        provRow.encrypted_config,
        provRow.iv,
        provRow.auth_tag,
        c.env.APP_MASTER_KEY,
      );
      const sent = await dispatchCloudOutbound(cfg, outboundEmail, fetchImpl);

      const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 180);
      let threadId = req.threadId ?? null;
      if (threadId) {
        const exists = await c.env.DB.prepare(
          `SELECT id FROM threads WHERE id = ? AND business_id = ?`,
        )
          .bind(threadId, req.businessId)
          .first();
        if (!exists) threadId = null;
      }
      if (!threadId) {
        const resolved = await resolveOrCreateThreadD1(c.env.DB, {
          businessId: req.businessId,
          businessDomain: biz.domain,
          subject,
          inReplyTo: inReplyTo ?? null,
          references,
          participantAddresses: [
            identity.email,
            ...req.to.map((r) => r.address),
            ...(req.cc ?? []).map((r) => r.address),
          ],
          direction: 'outbound',
          sentAt,
          snippet,
        });
        threadId = resolved.threadId;
      }

      const messageId = `msg_${crypto.randomUUID()}`;
      await c.env.DB.prepare(
        `INSERT INTO messages (
          id, thread_id, business_id, identity_id, direction,
          rfc_message_id, in_reply_to, references_json,
          from_name, from_address, to_json, cc_json, bcc_json, reply_to_json,
          subject, snippet, body_text, body_html,
          has_attachments, is_read, is_starred,
          auth_results_json, headers_json, raw_blob_key, storage_mode, sent_at
        ) VALUES (
          ?, ?, ?, ?, 'outbound',
          ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, 1, 0,
          '{}', '{}', NULL, ?, ?
        )`,
      )
        .bind(
          messageId,
          threadId,
          req.businessId,
          identity.id,
          rfcMessageId,
          inReplyTo ?? null,
          JSON.stringify(references),
          identity.display_name,
          identity.email,
          JSON.stringify(req.to),
          JSON.stringify(req.cc ?? []),
          JSON.stringify(req.bcc ?? []),
          identity.reply_to ? JSON.stringify([{ address: identity.reply_to }]) : '[]',
          subject,
          snippet,
          text,
          html,
          verifiedAttIds.length > 0 ? 1 : 0,
          resolveStorageMode(c.env),
          sentAt,
        )
        .run();

      if (verifiedAttIds.length > 0) {
        await c.env.DB.batch(
          verifiedAttIds.map((aid) =>
            c.env.DB.prepare(
              `UPDATE attachments SET message_id = ?, draft_id = NULL WHERE id = ? AND message_id IS NULL`,
            ).bind(messageId, aid),
          ),
        );
      }

      if (req.draftId) {
        await c.env.DB.prepare(`DELETE FROM drafts WHERE id = ? AND business_id = ?`)
          .bind(req.draftId, req.businessId)
          .run();
      }

      const recipients = [...req.to, ...(req.cc ?? []), ...(req.bcc ?? [])];
      if (recipients.length > 0) {
        await c.env.DB.batch(
          recipients.map((r) =>
            c.env.DB.prepare(
              `INSERT INTO contacts (id, business_id, email, name, interaction_count, last_interacted_at)
               VALUES (?, ?, ?, ?, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
               ON CONFLICT(business_id, email) DO UPDATE SET
                 name = CASE WHEN excluded.name != '' THEN excluded.name ELSE contacts.name END,
                 interaction_count = contacts.interaction_count + 1,
                 last_interacted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
            ).bind(`cnt_${crypto.randomUUID()}`, req.businessId, r.address.toLowerCase(), r.name ?? ''),
          ),
        );
      }

      await recalculateThreadStatsD1(c.env.DB, threadId);

      // Non-blocking automatic Google Drive archive sync for outbound email
      const driveJob = syncMessageToDrive(c.env, messageId, fetchImpl);
      try {
        c.executionCtx.waitUntil(driveJob);
      } catch {
        void driveJob;
      }

      const response: SendEmailResponse = {
        queueId: sent.providerMessageId,
        status: 'sending',
        sendAt: sentAt,
        undoWindowMs: 0,
      };
      return c.json(response, 202);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Outbound send failed';
      return c.json({ error: 'SEND_FAILED', message: msg }, 502);
    }
  });

  // --- Labels & Contacts ---

  app.get('/api/labels', async (c) => {
    const businessId = c.req.query('businessId')?.trim();
    const res = businessId
      ? await c.env.DB.prepare(
          `SELECT id, business_id, name, color FROM labels WHERE business_id IS NULL OR business_id = ? ORDER BY name ASC`,
        )
          .bind(businessId)
          .all<{ id: string; business_id: string | null; name: string; color: string }>()
      : await c.env.DB.prepare(
          `SELECT id, business_id, name, color FROM labels ORDER BY name ASC`,
        ).all<{ id: string; business_id: string | null; name: string; color: string }>();

    const items: LabelDTO[] = (res.results ?? []).map((r) => ({
      id: r.id,
      businessId: r.business_id,
      name: r.name,
      color: r.color,
    }));
    return c.json({ items });
  });

  app.post('/api/labels', async (c) => {
    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = createLabelSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }
    const id = `lbl_${crypto.randomUUID()}`;
    await c.env.DB.prepare(`INSERT INTO labels (id, business_id, name, color) VALUES (?, ?, ?, ?)`)
      .bind(id, parsed.data.businessId ?? null, parsed.data.name, parsed.data.color)
      .run();

    const dto: LabelDTO = {
      id,
      businessId: parsed.data.businessId ?? null,
      name: parsed.data.name,
      color: parsed.data.color,
    };
    return c.json(dto, 201);
  });

  app.patch('/api/labels/:id', async (c) => {
    const id = c.req.param('id');
    const existing = await c.env.DB.prepare(`SELECT id, name, color FROM labels WHERE id = ?`)
      .bind(id)
      .first<{ id: string; name: string; color: string }>();
    if (!existing) return c.json({ error: 'NOT_FOUND' }, 404);

    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = updateLabelSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    await c.env.DB.prepare(`UPDATE labels SET name = ?, color = ? WHERE id = ?`)
      .bind(parsed.data.name ?? existing.name, parsed.data.color ?? existing.color, id)
      .run();
    return c.json({ ok: true, id });
  });

  app.delete('/api/labels/:id', async (c) => {
    const id = c.req.param('id');
    await c.env.DB.prepare(`DELETE FROM labels WHERE id = ?`).bind(id).run();
    return c.json({ ok: true, deletedId: id });
  });

  app.get('/api/contacts', async (c) => {
    const q = (c.req.query('q')?.trim().toLowerCase() || '').slice(0, 120);
    const businessId = c.req.query('businessId')?.trim() || '';
    const where: string[] = [];
    const params: unknown[] = [];

    if (businessId) {
      where.push('(business_id = ? OR business_id IS NULL)');
      params.push(businessId);
    }
    if (q) {
      where.push("(LOWER(email) LIKE ? ESCAPE '\\' OR LOWER(name) LIKE ? ESCAPE '\\')");
      const pat = `%${escapeLikePattern(q)}%`;
      params.push(pat, pat);
    }
    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const res = await c.env.DB.prepare(
      `SELECT id, business_id, email, name, interaction_count, last_interacted_at
       FROM contacts ${whereClause}
       ORDER BY interaction_count DESC, last_interacted_at DESC
       LIMIT 50`,
    )
      .bind(...params)
      .all<{
        id: string;
        business_id: string | null;
        email: string;
        name: string;
        interaction_count: number;
        last_interacted_at: string;
      }>();

    // Deduplicate by email (case-insensitive), preferring entries with a non-empty name & higher interactions
    const byEmail = new Map<string, ContactDTO>();
    for (const r of res.results ?? []) {
      const key = r.email.trim().toLowerCase();
      const prev = byEmail.get(key);
      if (!prev) {
        byEmail.set(key, {
          id: r.id,
          businessId: r.business_id,
          email: key,
          name: r.name,
          interactionCount: r.interaction_count,
          lastInteractedAt: r.last_interacted_at,
        });
      } else {
        prev.interactionCount += r.interaction_count;
        if (!prev.name && r.name) prev.name = r.name;
        if (r.last_interacted_at > prev.lastInteractedAt) {
          prev.lastInteractedAt = r.last_interacted_at;
        }
      }
    }
    const items = [...byEmail.values()].slice(0, 20);
    return c.json({ items });
  });

  app.get('/api/storage/usage', async (c) => {
    const D1_FREE_LIMIT_BYTES = 500 * 1024 * 1024; // 500 MB per D1 database on Cloudflare Free Tier
    const storageMode = resolveStorageMode(c.env);

    const msgAll = await c.env.DB.prepare(
      `SELECT
         COUNT(*) AS cnt,
         COALESCE(SUM(LENGTH(body_text) + LENGTH(body_html) + LENGTH(headers_json) + LENGTH(subject)), 0) AS bytes
       FROM messages`,
    ).all<{ cnt: number; bytes: number }>();

    const blobRow = await c.env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN blob_key LIKE 'raw/%' THEN LENGTH(data_base64) ELSE 0 END), 0) AS raw_bytes,
         COALESCE(SUM(CASE WHEN blob_key NOT LIKE 'raw/%' THEN LENGTH(data_base64) ELSE 0 END), 0) AS att_bytes,
         COUNT(DISTINCT CASE WHEN blob_key LIKE 'raw/%' THEN blob_key END) AS raw_count
       FROM blob_chunks`,
    ).first<{ raw_bytes: number; att_bytes: number; raw_count: number }>();

    const threadRow = await c.env.DB.prepare(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(CASE WHEN folder = 'trash' THEN 1 ELSE 0 END), 0) AS trash_cnt,
         COALESCE(SUM(CASE WHEN folder = 'spam' THEN 1 ELSE 0 END), 0) AS spam_cnt
       FROM threads`,
    ).first<{ total: number; trash_cnt: number; spam_cnt: number }>();

    const attRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM attachments`,
    ).first<{ cnt: number }>();

    let driveSyncedMessages = 0;
    let prunableRawBlobBytes = 0;
    try {
      const driveRow = await c.env.DB.prepare(
        `SELECT
           COUNT(*) AS synced_cnt,
           COALESCE(SUM(
             (SELECT SUM(LENGTH(bc.data_base64)) FROM blob_chunks bc WHERE bc.blob_key = m.raw_blob_key)
           ), 0) AS prunable_bytes
         FROM drive_sync_log d
         JOIN messages m ON m.id = d.message_id
         WHERE d.status = 'synced'`,
      ).first<{ synced_cnt: number; prunable_bytes: number }>();
      driveSyncedMessages = Number(driveRow?.synced_cnt ?? 0);
      prunableRawBlobBytes = Number(driveRow?.prunable_bytes ?? 0);
    } catch {
      // Migration 0003 may not be applied yet on older DBs
    }

    const messagesCount = Number(msgAll.results[0]?.cnt ?? 0);
    const messagesBytes = Number(msgAll.results[0]?.bytes ?? 0);
    const rawBlobsBytes = Number(blobRow?.raw_bytes ?? 0);
    const attachmentBlobsBytes = Number(blobRow?.att_bytes ?? 0);
    const rawBlobCount = Number(blobRow?.raw_count ?? 0);
    const logicalSum = messagesBytes + rawBlobsBytes + attachmentBlobsBytes;

    // Prefer exact Cloudflare D1 database size from D1Result.meta.size_after; fallback to SQLite PRAGMA
    const metaSizeAfter = (msgAll as { meta?: { size_after?: unknown } }).meta?.size_after;
    let usedBytes = 0;
    let sizeSource: StorageUsageDTO['sizeSource'] = 'estimated';

    if (typeof metaSizeAfter === 'number' && Number.isFinite(metaSizeAfter) && metaSizeAfter > 0) {
      usedBytes = metaSizeAfter;
      sizeSource = 'd1_meta';
    } else {
      try {
        const pcRow = await c.env.DB.prepare('PRAGMA page_count').first<{ page_count?: number }>();
        const psRow = await c.env.DB.prepare('PRAGMA page_size').first<{ page_size?: number }>();
        const pageCount = Number(pcRow?.page_count ?? 0);
        const pageSize = Number(psRow?.page_size ?? 0);
        if (pageCount > 0 && pageSize > 0) {
          usedBytes = pageCount * pageSize;
          sizeSource = 'sqlite_pragma';
        }
      } catch {
        // PRAGMA unsupported or restricted; fall through to estimated logical sum
      }
    }

    if (usedBytes <= 0) {
      usedBytes = logicalSum;
      sizeSource = 'estimated';
    }

    const otherBytes = Math.max(0, usedBytes - logicalSum);
    const percentUsed = Math.min(
      100,
      Math.round((usedBytes / D1_FREE_LIMIT_BYTES) * 10000) / 100,
    );
    const health: StorageHealthLevel =
      percentUsed >= 85 ? 'critical' : percentUsed >= 70 ? 'warning' : 'healthy';

    const payload: StorageUsageDTO = {
      mode: 'cloud',
      storageMode,
      usedBytes,
      limitBytes: D1_FREE_LIMIT_BYTES,
      percentUsed,
      sizeSource,
      health,
      breakdown: {
        messagesBytes,
        rawBlobsBytes,
        attachmentBlobsBytes,
        otherBytes,
      },
      counts: {
        threads: Number(threadRow?.total ?? 0),
        messages: messagesCount,
        attachments: Number(attRow?.cnt ?? 0),
        rawBlobCount,
        trashThreads: Number(threadRow?.trash_cnt ?? 0),
        spamThreads: Number(threadRow?.spam_cnt ?? 0),
        driveSyncedMessages,
        prunableRawBlobBytes,
      },
      measuredAt: new Date().toISOString(),
    };

    return c.json(payload);
  });

  // --- Cloud Status (always live, no local sync queue needed) ---

  app.get('/api/sync/status', async (c) => {
    const countRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS total FROM messages WHERE direction = 'inbound'`,
    ).first<{ total: number }>();

    const status: SyncStatusDTO = {
      isSyncing: false,
      edgeConfigured: true,
      mode: 'hybrid',
      lastSyncAt: new Date().toISOString(),
      lastSuccessAt: new Date().toISOString(),
      lastError: null,
      pendingOnEdge: 0,
      totalImported: countRow?.total ?? 0,
    };
    return c.json(status);
  });

  app.post('/api/sync/trigger', async (c) => {
    const countRow = await c.env.DB.prepare(
      `SELECT COUNT(*) AS total FROM messages WHERE direction = 'inbound'`,
    ).first<{ total: number }>();

    return c.json({
      importedCount: 0,
      ackedCount: 0,
      status: {
        isSyncing: false,
        edgeConfigured: true,
        mode: 'hybrid',
        lastSyncAt: new Date().toISOString(),
        lastSuccessAt: new Date().toISOString(),
        lastError: null,
        pendingOnEdge: 0,
        totalImported: countRow?.total ?? 0,
      },
    });
  });

  // --- Google Drive Archive Sync (Apps Script Bridge, AES-256-GCM encrypted config) ---

  app.get('/api/drive-sync', async (c) => {
    const summary = await getDriveSyncSummary(c.env);
    return c.json(summary);
  });

  app.put('/api/drive-sync', async (c) => {
    const raw = await readJsonBody(c.req.raw);
    if (!raw.ok) return c.json({ error: 'INVALID_JSON' }, 400);
    const parsed = upsertDriveSyncConfigSchema.safeParse(raw.data);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }
    try {
      const summary = await saveDriveSyncConfig(c.env, parsed.data);
      return c.json(summary);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save Google Drive config';
      return c.json({ error: 'VALIDATION_ERROR', message: msg }, 400);
    }
  });

  app.delete('/api/drive-sync', async (c) => {
    await deleteDriveSyncConfig(c.env);
    return c.json({ ok: true });
  });

  app.post('/api/drive-sync/test', async (c) => {
    try {
      const result = await testDriveSyncConnection(c.env, fetchImpl);
      return c.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Drive connection test failed';
      return c.json({ ok: false, error: 'DRIVE_TEST_FAILED', message: msg }, 400);
    }
  });

  app.post('/api/drive-sync/backfill', async (c) => {
    let limit = 10;
    try {
      const body = (await c.req.json()) as { limit?: number };
      if (typeof body?.limit === 'number' && Number.isFinite(body.limit)) {
        limit = body.limit;
      }
    } catch {
      // empty body is allowed
    }
    try {
      const result = await syncPendingMessagesToDrive(c.env, limit, fetchImpl);
      return c.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Drive backfill failed';
      return c.json({ error: 'DRIVE_BACKFILL_FAILED', message: msg }, 400);
    }
  });

  app.post('/api/drive-sync/backup-metadata', async (c) => {
    try {
      const result = await backupWorkspaceMetadataToDrive(c.env, fetchImpl);
      return c.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Metadata backup failed';
      return c.json({ error: 'DRIVE_METADATA_FAILED', message: msg }, 400);
    }
  });

  app.post('/api/drive-sync/restore', async (c) => {
    let offset = 0;
    let limit = 5;
    try {
      const body = (await c.req.json()) as { offset?: number; limit?: number };
      if (typeof body?.offset === 'number' && Number.isFinite(body.offset)) {
        offset = body.offset;
      }
      if (typeof body?.limit === 'number' && Number.isFinite(body.limit)) {
        limit = body.limit;
      }
    } catch {
      // empty body is allowed
    }
    try {
      const result = await restoreFromGoogleDrive(c.env, { offset, limit }, fetchImpl);
      return c.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Drive restore failed';
      return c.json({ error: 'DRIVE_RESTORE_FAILED', message: msg }, 400);
    }
  });

  // Fallback: serve React SPA static assets from Cloudflare Workers Assets with strict security headers
  app.all('*', async (c) => {
    if (c.req.path.startsWith('/api/')) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }
    if (c.env.ASSETS) {
      const assetRes = await c.env.ASSETS.fetch(c.req.raw);
      const headers = new Headers(assetRes.headers);
      headers.set('X-Frame-Options', 'DENY');
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Referrer-Policy', 'no-referrer');
      headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
      headers.set(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https: http:; connect-src 'self'; frame-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
      );
      if (new URL(c.req.url).protocol === 'https:') {
        headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }
      return new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      });
    }
    return c.text('zvmail Cloud Webmail API', 200);
  });

  return app;
}

const defaultApp = createCloudApp();

export default {
  async email(
    message: IncomingEmailMessage,
    env: CloudEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    const res = await handleCloudInboundEmail(message, env);
    if (res.status === 'imported' && res.messageId) {
      // Non-blocking background sync to Google Drive so inbound email never bounces or delays
      ctx.waitUntil(syncMessageToDrive(env, res.messageId));
    }
  },

  async fetch(request: Request, env: CloudEnv, ctx: ExecutionContext): Promise<Response> {
    return defaultApp.fetch(request, env, ctx);
  },
};
