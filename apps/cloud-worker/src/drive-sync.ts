import {
  stripHeaderCrlf,
  validateGoogleAppsScriptUrl,
  validateSafeHttpsUrl,
  type AuthResults,
  type DriveSyncBackfillResponse,
  type DriveSyncConfigSummaryDTO,
  type DriveSyncTestResponse,
  type EmailAddress,
  type StorageMode,
  type UpsertDriveSyncConfigInput,
} from '@multibiz/shared';
import { encodeBytesToBase64, getBlob } from './blobs.js';
import { decryptJson, encryptJson } from './crypto.js';
import { formatAddr } from './outbound.js';
import { sanitizeFilename } from './threading.js';
import type { CloudEnv } from './types.js';

const SETTING_KEY = 'google_drive_sync';
const DRIVE_FETCH_TIMEOUT_MS = 25_000;
const MAX_DRIVE_ATTACHMENT_BYTES = 12 * 1024 * 1024; // 12 MB cumulative cap per Apps Script POST
const ALLOWED_REDIRECT_HOSTS = new Set(['script.google.com', 'script.googleusercontent.com']);

const textEncoder = new TextEncoder();

export interface StoredDriveSyncConfig {
  enabled: boolean;
  webhookUrl: string;
  secretToken: string;
  rootFolderName: string;
  syncInbound: boolean;
  syncOutbound: boolean;
  driveFolderUrl?: string | null;
  lastSyncAt?: string | null;
  lastError?: string | null;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

async function signBridgeMessage(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  return msg.includes('no such table');
}

export async function loadDriveSyncConfig(env: CloudEnv): Promise<StoredDriveSyncConfig | null> {
  try {
    const row = await env.DB.prepare(
      `SELECT encrypted_value, iv, auth_tag FROM app_settings WHERE key = ?`,
    )
      .bind(SETTING_KEY)
      .first<{ encrypted_value: string; iv: string; auth_tag: string }>();
    if (!row) return null;
    return await decryptJson<StoredDriveSyncConfig>(
      row.encrypted_value,
      row.iv,
      row.auth_tag,
      env.APP_MASTER_KEY,
    );
  } catch (err) {
    if (isMissingTableError(err)) return null;
    return null;
  }
}

async function persistDriveSyncConfig(
  env: CloudEnv,
  cfg: StoredDriveSyncConfig,
): Promise<void> {
  const blob = await encryptJson(cfg, env.APP_MASTER_KEY);
  await env.DB.prepare(
    `INSERT INTO app_settings (key, encrypted_value, iv, auth_tag, updated_at)
     VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT(key) DO UPDATE SET
       encrypted_value = excluded.encrypted_value,
       iv = excluded.iv,
       auth_tag = excluded.auth_tag,
       updated_at = excluded.updated_at`,
  )
    .bind(SETTING_KEY, blob.encryptedConfig, blob.iv, blob.authTag)
    .run();
}

export async function saveDriveSyncConfig(
  env: CloudEnv,
  input: UpsertDriveSyncConfigInput,
): Promise<DriveSyncConfigSummaryDTO> {
  const existing = await loadDriveSyncConfig(env);
  const secretToken = input.secretToken?.trim() || existing?.secretToken || '';
  if (!secretToken || secretToken.length < 16) {
    throw new Error('Shared secret token is required (at least 16 characters)');
  }

  const next: StoredDriveSyncConfig = {
    enabled: input.enabled,
    webhookUrl: input.webhookUrl,
    secretToken,
    rootFolderName: input.rootFolderName,
    syncInbound: input.syncInbound,
    syncOutbound: input.syncOutbound,
    driveFolderUrl: existing?.driveFolderUrl ?? null,
    lastSyncAt: existing?.lastSyncAt ?? null,
    lastError: null,
  };

  await persistDriveSyncConfig(env, next);
  return getDriveSyncSummary(env);
}

export async function deleteDriveSyncConfig(env: CloudEnv): Promise<void> {
  try {
    await env.DB.prepare(`DELETE FROM app_settings WHERE key = ?`).bind(SETTING_KEY).run();
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }
}

function buildDirectionFilterSql(syncInbound: boolean, syncOutbound: boolean): string {
  if (syncInbound && syncOutbound) return `direction IN ('inbound', 'outbound')`;
  if (syncInbound) return `direction = 'inbound'`;
  if (syncOutbound) return `direction = 'outbound'`;
  return `1 = 0`;
}

export async function getDriveSyncSummary(env: CloudEnv): Promise<DriveSyncConfigSummaryDTO> {
  const cfg = await loadDriveSyncConfig(env);
  if (!cfg) {
    return {
      configured: false,
      enabled: false,
      webhookUrl: '',
      rootFolderName: 'MultiZmail Archive',
      syncInbound: true,
      syncOutbound: true,
      hasSecret: false,
      driveFolderUrl: null,
      syncedCount: 0,
      failedCount: 0,
      pendingCount: 0,
      lastSyncAt: null,
      lastError: null,
    };
  }

  let syncedCount = 0;
  let failedCount = 0;
  let pendingCount = 0;
  try {
    const dirFilter = buildDirectionFilterSql(cfg.syncInbound, cfg.syncOutbound);
    const [syncedRow, failedRow, pendingRow] = await Promise.all([
      env.DB.prepare(`SELECT COUNT(*) AS total FROM drive_sync_log WHERE status = 'synced'`).first<{
        total: number;
      }>(),
      env.DB.prepare(`SELECT COUNT(*) AS total FROM drive_sync_log WHERE status = 'failed'`).first<{
        total: number;
      }>(),
      env.DB.prepare(
        `SELECT COUNT(*) AS total
         FROM messages m
         LEFT JOIN drive_sync_log l ON l.message_id = m.id
         WHERE m.${dirFilter} AND (l.message_id IS NULL OR l.status = 'failed')`,
      ).first<{ total: number }>(),
    ]);
    syncedCount = syncedRow?.total ?? 0;
    failedCount = failedRow?.total ?? 0;
    pendingCount = pendingRow?.total ?? 0;
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  return {
    configured: true,
    enabled: cfg.enabled,
    webhookUrl: cfg.webhookUrl,
    rootFolderName: cfg.rootFolderName,
    syncInbound: cfg.syncInbound,
    syncOutbound: cfg.syncOutbound,
    hasSecret: Boolean(cfg.secretToken),
    driveFolderUrl: cfg.driveFolderUrl ?? null,
    syncedCount,
    failedCount,
    pendingCount,
    lastSyncAt: cfg.lastSyncAt ?? null,
    lastError: cfg.lastError ?? null,
  };
}

interface BridgeResponseJson {
  ok?: boolean;
  error?: string;
  message?: string;
  folderUrl?: string;
  rootFolderUrl?: string;
  emlFileId?: string;
  accountEmail?: string;
}

/**
 * Posts JSON to Google Apps Script Web App safely:
 * Google Apps Script always responds with a 302 redirect from script.google.com
 * to script.googleusercontent.com/macros/echo?... to deliver the JSON result.
 * We validate BOTH the initial URL and the single allowed redirect target.
 */
async function postToAppsScriptBridge(
  webhookUrl: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<BridgeResponseJson> {
  const urlCheck = validateGoogleAppsScriptUrl(webhookUrl);
  if (!urlCheck.ok) {
    throw new Error(`Invalid Google Apps Script URL: ${urlCheck.reason}`);
  }

  const initialRes = await fetchImpl(urlCheck.url.toString(), {
    method: 'POST',
    headers: { 'content-type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    redirect: 'manual',
    signal: AbortSignal.timeout(DRIVE_FETCH_TIMEOUT_MS),
  });

  let finalRes = initialRes;
  if (
    initialRes.status === 301 ||
    initialRes.status === 302 ||
    initialRes.status === 303 ||
    initialRes.status === 307 ||
    initialRes.status === 308
  ) {
    const location = initialRes.headers.get('location');
    if (!location) {
      throw new Error(`Google Apps Script returned HTTP ${initialRes.status} without Location`);
    }
    const redirectCheck = validateSafeHttpsUrl(location);
    if (!redirectCheck.ok || !ALLOWED_REDIRECT_HOSTS.has(redirectCheck.url.hostname.toLowerCase())) {
      throw new Error('Blocked unexpected redirect target from Google Apps Script');
    }
    finalRes = await fetchImpl(redirectCheck.url.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(DRIVE_FETCH_TIMEOUT_MS),
    });
    if (finalRes.status >= 300 && finalRes.status < 400) {
      throw new Error('Blocked unexpected secondary redirect from Google Apps Script');
    }
  }

  const rawText = await finalRes.text();
  if (!finalRes.ok) {
    throw new Error(`Google Drive Bridge HTTP ${finalRes.status}: ${rawText.slice(0, 240)}`);
  }

  let parsed: BridgeResponseJson;
  try {
    parsed = JSON.parse(rawText) as BridgeResponseJson;
  } catch {
    throw new Error(
      'Google Apps Script returned HTML instead of JSON. Ensure Web App access is set to "Anyone" and the latest deployment URL (/exec) is used.',
    );
  }

  if (!parsed.ok) {
    throw new Error(parsed.error || parsed.message || 'Google Drive Bridge rejected request');
  }

  return parsed;
}

export async function testDriveSyncConnection(
  env: CloudEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<DriveSyncTestResponse> {
  const cfg = await loadDriveSyncConfig(env);
  if (!cfg) {
    throw new Error('Save your Google Apps Script URL & Secret Token first');
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signBridgeMessage(
    cfg.secretToken,
    `${timestamp}.ping.${cfg.rootFolderName}`,
  );

  const res = await postToAppsScriptBridge(
    cfg.webhookUrl,
    {
      action: 'ping',
      auth: { timestamp, signature },
      rootFolderName: cfg.rootFolderName,
    },
    fetchImpl,
  );

  const folderUrl = res.rootFolderUrl || res.folderUrl || cfg.driveFolderUrl || null;
  await persistDriveSyncConfig(env, {
    ...cfg,
    driveFolderUrl: folderUrl,
    lastError: null,
  });

  return {
    ok: true,
    message: res.message || `Connected to Google Drive folder "${cfg.rootFolderName}"`,
    folderUrl,
    accountEmail: res.accountEmail ?? null,
  };
}

function synthesizeOutboundEml(msg: {
  rfc_message_id: string | null;
  in_reply_to: string | null;
  references_json: string;
  from_name: string;
  from_address: string;
  to_json: string;
  cc_json: string;
  subject: string;
  body_text: string;
  body_html: string;
  sent_at: string;
}): Uint8Array {
  const toList = safeJson<EmailAddress[]>(msg.to_json, []);
  const ccList = safeJson<EmailAddress[]>(msg.cc_json, []);
  const refs = safeJson<string[]>(msg.references_json, []);
  const boundary = `----MultiZmail_${crypto.randomUUID().replace(/-/g, '')}`;

  const headers: string[] = [
    `From: ${formatAddr({ name: msg.from_name || undefined, address: msg.from_address })}`,
    `To: ${toList.map(formatAddr).join(', ')}`,
  ];
  if (ccList.length > 0) {
    headers.push(`Cc: ${ccList.map(formatAddr).join(', ')}`);
  }
  headers.push(`Subject: ${stripHeaderCrlf(msg.subject)}`);
  headers.push(`Date: ${new Date(msg.sent_at).toUTCString()}`);
  if (msg.rfc_message_id) headers.push(`Message-ID: ${stripHeaderCrlf(msg.rfc_message_id)}`);
  if (msg.in_reply_to) headers.push(`In-Reply-To: ${stripHeaderCrlf(msg.in_reply_to)}`);
  if (refs.length > 0) headers.push(`References: ${refs.map(stripHeaderCrlf).join(' ')}`);
  headers.push('MIME-Version: 1.0');
  headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);

  const parts = [
    ...headers,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    msg.body_text || '',
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    msg.body_html || '',
    `--${boundary}--`,
    '',
  ].join('\r\n');

  return textEncoder.encode(parts);
}

/**
 * Archives a single message (.eml + metadata .json + attachments) into Google Drive.
 * Safe to invoke inside `ctx.waitUntil(...)` — catches & logs errors to `drive_sync_log`.
 */
export async function syncMessageToDrive(
  env: CloudEnv,
  messageId: string,
  fetchImpl: typeof fetch = fetch,
  options: { force?: boolean } = {},
): Promise<{ status: 'synced' | 'skipped' | 'failed'; error?: string }> {
  const cfg = await loadDriveSyncConfig(env);
  if (!cfg || !cfg.enabled) {
    return { status: 'skipped' };
  }

  try {
    if (!options.force) {
      const existing = await env.DB.prepare(
        `SELECT status FROM drive_sync_log WHERE message_id = ? LIMIT 1`,
      )
        .bind(messageId)
        .first<{ status: string }>();
      if (existing?.status === 'synced') {
        return { status: 'skipped' };
      }
    }

    const msg = await env.DB.prepare(
      `SELECT m.*, b.name AS business_name, b.domain AS business_domain, b.slug AS business_slug
       FROM messages m
       JOIN businesses b ON b.id = m.business_id
       WHERE m.id = ?
       LIMIT 1`,
    )
      .bind(messageId)
      .first<{
        id: string;
        thread_id: string;
        business_id: string;
        business_name: string;
        business_domain: string;
        business_slug: string;
        direction: 'inbound' | 'outbound';
        rfc_message_id: string | null;
        in_reply_to: string | null;
        references_json: string;
        from_name: string;
        from_address: string;
        to_json: string;
        cc_json: string;
        bcc_json: string;
        subject: string;
        snippet: string;
        body_text: string;
        body_html: string;
        auth_results_json: string;
        raw_blob_key: string | null;
        storage_mode: StorageMode;
        sent_at: string;
      }>();

    if (!msg) {
      return { status: 'skipped' };
    }
    if (msg.direction === 'inbound' && !cfg.syncInbound) {
      return { status: 'skipped' };
    }
    if (msg.direction === 'outbound' && !cfg.syncOutbound) {
      return { status: 'skipped' };
    }

    // Load raw .eml bytes (from D1/R2 blob for inbound, or synthesized RFC 5322 for outbound)
    let emlBytes: Uint8Array | null = null;
    if (msg.raw_blob_key) {
      emlBytes = await getBlob(env, msg.raw_blob_key, msg.storage_mode);
    }
    if (!emlBytes) {
      emlBytes = synthesizeOutboundEml(msg);
    }

    // Load attachments (bounded cumulatively so Google Apps Script POST succeeds reliably)
    const attRows = await env.DB.prepare(
      `SELECT id, filename, mime_type, size_bytes, blob_key, storage_mode
       FROM attachments
       WHERE message_id = ?`,
    )
      .bind(msg.id)
      .all<{
        id: string;
        filename: string;
        mime_type: string;
        size_bytes: number;
        blob_key: string;
        storage_mode: StorageMode;
      }>();

    const attachmentsPayload: Array<{
      id: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      contentBase64: string;
    }> = [];
    let attBytesAccum = 0;

    for (const att of attRows.results ?? []) {
      if (attBytesAccum + att.size_bytes > MAX_DRIVE_ATTACHMENT_BYTES) continue;
      const bytes = await getBlob(env, att.blob_key, att.storage_mode);
      if (!bytes) continue;
      attBytesAccum += bytes.byteLength;
      attachmentsPayload.push({
        id: att.id,
        filename: sanitizeFilename(att.filename),
        mimeType: att.mime_type || 'application/octet-stream',
        sizeBytes: bytes.byteLength,
        contentBase64: encodeBytesToBase64(bytes),
      });
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const signature = await signBridgeMessage(
      cfg.secretToken,
      `${timestamp}.archive_email.${msg.id}.${msg.direction}.${msg.business_domain}`,
    );

    const metadata = {
      messageId: msg.id,
      threadId: msg.thread_id,
      businessName: msg.business_name,
      businessDomain: msg.business_domain,
      direction: msg.direction,
      rfcMessageId: msg.rfc_message_id,
      from: { name: msg.from_name || undefined, address: msg.from_address },
      to: safeJson<EmailAddress[]>(msg.to_json, []),
      cc: safeJson<EmailAddress[]>(msg.cc_json, []),
      bcc: safeJson<EmailAddress[]>(msg.bcc_json, []),
      subject: msg.subject,
      snippet: msg.snippet,
      bodyText: msg.body_text,
      authResults: safeJson<AuthResults>(msg.auth_results_json, {
        spf: 'unknown',
        dkim: 'unknown',
        dmarc: 'unknown',
      }),
      attachments: attachmentsPayload.map((a) => ({
        id: a.id,
        filename: a.filename,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
      })),
      sentAt: msg.sent_at,
    };

    const res = await postToAppsScriptBridge(
      cfg.webhookUrl,
      {
        action: 'archive_email',
        auth: { timestamp, signature },
        rootFolderName: cfg.rootFolderName,
        domain: msg.business_domain,
        direction: msg.direction,
        sentAt: msg.sent_at,
        messageId: msg.id,
        subject: msg.subject,
        emlBase64:
          emlBytes.byteLength <= MAX_DRIVE_ATTACHMENT_BYTES
            ? encodeBytesToBase64(emlBytes)
            : null,
        metadata,
        attachments: attachmentsPayload,
      },
      fetchImpl,
    );

    const nowIso = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO drive_sync_log (message_id, status, drive_folder_url, drive_eml_file_id, error_message, synced_at)
       VALUES (?, 'synced', ?, ?, NULL, ?)
       ON CONFLICT(message_id) DO UPDATE SET
         status = 'synced',
         drive_folder_url = excluded.drive_folder_url,
         drive_eml_file_id = excluded.drive_eml_file_id,
         error_message = NULL,
         synced_at = excluded.synced_at`,
    )
      .bind(msg.id, res.folderUrl ?? null, res.emlFileId ?? null, nowIso)
      .run();

    await persistDriveSyncConfig(env, {
      ...cfg,
      driveFolderUrl: res.rootFolderUrl || cfg.driveFolderUrl || null,
      lastSyncAt: nowIso,
      lastError: null,
    });

    return { status: 'synced' };
  } catch (err) {
    const errMsg = (err instanceof Error ? err.message : 'Drive sync failed').slice(0, 300);
    try {
      await env.DB.prepare(
        `INSERT INTO drive_sync_log (message_id, status, error_message, synced_at)
         VALUES (?, 'failed', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(message_id) DO UPDATE SET
           status = 'failed',
           error_message = excluded.error_message,
           synced_at = excluded.synced_at`,
      )
        .bind(messageId, errMsg)
        .run();
      await persistDriveSyncConfig(env, { ...cfg, lastError: errMsg });
    } catch {
      // Never propagate logging errors from background sync
    }
    return { status: 'failed', error: errMsg };
  }
}

export async function syncPendingMessagesToDrive(
  env: CloudEnv,
  limit = 10,
  fetchImpl: typeof fetch = fetch,
): Promise<DriveSyncBackfillResponse> {
  const cfg = await loadDriveSyncConfig(env);
  if (!cfg || !cfg.enabled) {
    throw new Error('Google Drive Sync is not enabled yet');
  }

  const clampedLimit = Math.max(1, Math.min(20, Math.floor(limit)));
  const dirFilter = buildDirectionFilterSql(cfg.syncInbound, cfg.syncOutbound);

  const pendingRes = await env.DB.prepare(
    `SELECT m.id
     FROM messages m
     LEFT JOIN drive_sync_log l ON l.message_id = m.id
     WHERE m.${dirFilter} AND (l.message_id IS NULL OR l.status = 'failed')
     ORDER BY m.sent_at DESC
     LIMIT ?`,
  )
    .bind(clampedLimit)
    .all<{ id: string }>();

  const rows = pendingRes.results ?? [];
  let synced = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const row of rows) {
    const res = await syncMessageToDrive(env, row.id, fetchImpl, { force: true });
    if (res.status === 'synced') synced += 1;
    else if (res.status === 'failed') {
      failed += 1;
      if (res.error && errors.length < 5) errors.push(res.error);
    }
  }

  const remainingRow = await env.DB.prepare(
    `SELECT COUNT(*) AS total
     FROM messages m
     LEFT JOIN drive_sync_log l ON l.message_id = m.id
     WHERE m.${dirFilter} AND (l.message_id IS NULL OR l.status = 'failed')`,
  ).first<{ total: number }>();

  return {
    attempted: rows.length,
    synced,
    failed,
    remainingPending: remainingRow?.total ?? 0,
    errors,
  };
}
