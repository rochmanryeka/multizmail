import PostalMime from 'postal-mime';
import {
  domainSchema,
  emailAddressSchema,
  hexColorSchema,
  sanitizeAuthResults,
  sanitizeMimeType,
  slugSchema,
  stripHeaderCrlf,
  validateGoogleAppsScriptUrl,
  validateGoogleDriveFolderUrl,
  validateSafeHttpsUrl,
  type AuthResults,
  type DriveMetadataBackupResponse,
  type DriveRestoreLogEntry,
  type DriveRestoreResponse,
  type DriveSyncBackfillResponse,
  type DriveSyncConfigSummaryDTO,
  type DriveSyncTestResponse,
  type EmailAddress,
  type MailFolder,
  type StorageMode,
  type UpsertDriveSyncConfigInput,
} from '@multibiz/shared';
import {
  decodeBase64ToBytes,
  deleteBlob,
  encodeBytesToBase64,
  getBlob,
  putBlob,
} from './blobs.js';
import { decryptJson, encryptJson } from './crypto.js';
import { formatAddr } from './outbound.js';
import {
  cleanMessageId,
  recalculateThreadStatsD1,
  resolveOrCreateThreadD1,
  sanitizeFilename,
} from './threading.js';
import { SYSTEM_UNASSIGNED_BUSINESS_ID, type CloudEnv } from './types.js';

const SETTING_KEY = 'google_drive_sync';
const DRIVE_FETCH_TIMEOUT_MS = 25_000;
const MAX_DRIVE_ATTACHMENT_BYTES = 12 * 1024 * 1024; // 12 MB cumulative cap per Apps Script POST
const MAX_RESTORE_EML_BYTES = 20 * 1024 * 1024; // 20 MB cap on restored raw .eml
const MAX_RESTORE_FUTURE_SKEW_MS = 5 * 60 * 1000;
const SAFE_RESTORE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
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

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

async function sha256Hex(message: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(message));
  return bytesToHex(new Uint8Array(digest));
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

/**
 * Signs the ENTIRE request payload (via canonical JSON SHA-256) with timestamp + random nonce
 * so no field (emlFileId, folderId, snapshot, attachments, etc.) can be tampered or replayed.
 */
async function buildSignedBridgeRequest(
  secretToken: string,
  unsignedPayload: Record<string, unknown> & { action: string },
): Promise<Record<string, unknown>> {
  const timestamp = Math.floor(Date.now() / 1000);
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const bodyHash = await sha256Hex(canonicalJson(unsignedPayload));
  const signature = await signBridgeMessage(
    secretToken,
    `${timestamp}.${nonce}.${unsignedPayload.action}.${bodyHash}`,
  );
  return {
    ...unsignedPayload,
    auth: {
      version: 2,
      timestamp,
      nonce,
      signature,
    },
  };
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
  fileUrl?: string;
  emlFileId?: string;
  accountEmail?: string;
  found?: boolean;
  snapshot?: WorkspaceMetadataSnapshot | null;
  total?: number;
  remaining?: number;
  items?: Array<{
    jsonFileId: string;
    emlFileId: string | null;
    folderId: string;
    prefix: string;
    domain: string;
    direction: 'inbound' | 'outbound';
  }>;
  metadata?: ArchivedMessageMetadata;
  emlBase64?: string | null;
  attachments?: Array<{
    filename: string;
    mimeType: string;
    sizeBytes: number;
    contentBase64: string;
  }>;
}

interface WorkspaceMetadataSnapshot {
  version: number;
  backedUpAt: string;
  businesses: Array<{
    id: string;
    name: string;
    slug: string;
    domain: string;
    color: string;
    isActive: boolean;
  }>;
  identities: Array<{
    id: string;
    businessId: string;
    businessDomain?: string;
    email: string;
    displayName: string;
    replyTo: string | null;
    signatureHtml: string;
    signatureText: string;
    isDefault: boolean;
  }>;
  labels: Array<{
    id: string;
    businessId: string | null;
    name: string;
    color: string;
  }>;
  threadStates: Array<{
    id: string;
    businessId: string;
    folder: MailFolder;
    isStarred: boolean;
    labelIds: string[];
  }>;
  messageStates: Array<{
    id: string;
    threadId: string;
    isRead: boolean;
    isStarred: boolean;
  }>;
}

interface ArchivedMessageMetadata {
  messageId?: string;
  threadId?: string;
  businessName?: string;
  businessDomain?: string;
  direction?: 'inbound' | 'outbound';
  rfcMessageId?: string | null;
  from?: EmailAddress;
  to?: EmailAddress[];
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  subject?: string;
  snippet?: string;
  bodyText?: string;
  authResults?: AuthResults;
  sentAt?: string;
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
    if (
      !redirectCheck.ok ||
      redirectCheck.url.port !== '' ||
      !ALLOWED_REDIRECT_HOSTS.has(redirectCheck.url.hostname.toLowerCase())
    ) {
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

  const signedPayload = await buildSignedBridgeRequest(cfg.secretToken, {
    action: 'ping',
    rootFolderName: cfg.rootFolderName,
  });

  const res = await postToAppsScriptBridge(cfg.webhookUrl, signedPayload, fetchImpl);

  const safeFolderUrl =
    validateGoogleDriveFolderUrl(res.rootFolderUrl) ??
    validateGoogleDriveFolderUrl(res.folderUrl) ??
    validateGoogleDriveFolderUrl(cfg.driveFolderUrl) ??
    null;
  await persistDriveSyncConfig(env, {
    ...cfg,
    driveFolderUrl: safeFolderUrl,
    lastError: null,
  });

  return {
    ok: true,
    message: res.message || `Connected to Google Drive folder "${cfg.rootFolderName}"`,
    folderUrl: safeFolderUrl,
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

    const signedArchive = await buildSignedBridgeRequest(cfg.secretToken, {
      action: 'archive_email',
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
    });

    const res = await postToAppsScriptBridge(cfg.webhookUrl, signedArchive, fetchImpl);

    const safeMsgFolderUrl = validateGoogleDriveFolderUrl(res.folderUrl);
    const safeRootFolderUrl =
      validateGoogleDriveFolderUrl(res.rootFolderUrl) ??
      validateGoogleDriveFolderUrl(cfg.driveFolderUrl) ??
      null;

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
      .bind(msg.id, safeMsgFolderUrl, res.emlFileId ?? null, nowIso)
      .run();

    await persistDriveSyncConfig(env, {
      ...cfg,
      driveFolderUrl: safeRootFolderUrl,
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

  // Opportunistically refresh workspace metadata snapshot alongside backfill
  if (synced > 0) {
    await backupWorkspaceMetadataToDrive(env, fetchImpl).catch(() => {});
  }

  return {
    attempted: rows.length,
    synced,
    failed,
    remainingPending: remainingRow?.total ?? 0,
    errors,
  };
}

/**
 * Backs up non-secret workspace metadata (businesses, identities, labels, and thread/message
 * folder/star/read/label states) to `_backup/workspace-meta.json` in Google Drive.
 * Never exports outbound API keys or passwords.
 */
export async function backupWorkspaceMetadataToDrive(
  env: CloudEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<DriveMetadataBackupResponse> {
  const cfg = await loadDriveSyncConfig(env);
  if (!cfg) {
    throw new Error('Save your Google Drive Sync configuration first');
  }

  const [bizRes, idRes, lblRes, thrRes, tlRes, msgRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, name, slug, domain, color, is_active FROM businesses WHERE is_system = 0 ORDER BY created_at ASC`,
    ).all<{
      id: string;
      name: string;
      slug: string;
      domain: string;
      color: string;
      is_active: number;
    }>(),
    env.DB.prepare(
      `SELECT i.id, i.business_id, b.domain AS business_domain, i.email, i.display_name,
              i.reply_to, i.signature_html, i.signature_text, i.is_default
       FROM identities i
       JOIN businesses b ON b.id = i.business_id
       ORDER BY i.created_at ASC`,
    ).all<{
      id: string;
      business_id: string;
      business_domain: string;
      email: string;
      display_name: string;
      reply_to: string | null;
      signature_html: string;
      signature_text: string;
      is_default: number;
    }>(),
    env.DB.prepare(`SELECT id, business_id, name, color FROM labels ORDER BY created_at ASC`).all<{
      id: string;
      business_id: string | null;
      name: string;
      color: string;
    }>(),
    env.DB.prepare(
      `SELECT id, business_id, folder, is_starred FROM threads ORDER BY last_message_at DESC LIMIT 5000`,
    ).all<{
      id: string;
      business_id: string;
      folder: MailFolder;
      is_starred: number;
    }>(),
    env.DB.prepare(`SELECT thread_id, label_id FROM thread_labels`).all<{
      thread_id: string;
      label_id: string;
    }>(),
    env.DB.prepare(
      `SELECT id, thread_id, is_read, is_starred FROM messages ORDER BY sent_at DESC LIMIT 10000`,
    ).all<{
      id: string;
      thread_id: string;
      is_read: number;
      is_starred: number;
    }>(),
  ]);

  const labelsByThread = new Map<string, string[]>();
  for (const tl of tlRes.results ?? []) {
    const arr = labelsByThread.get(tl.thread_id) ?? [];
    arr.push(tl.label_id);
    labelsByThread.set(tl.thread_id, arr);
  }

  const backedUpAt = new Date().toISOString();
  const snapshot: WorkspaceMetadataSnapshot = {
    version: 1,
    backedUpAt,
    businesses: (bizRes.results ?? []).map((b) => ({
      id: b.id,
      name: b.name,
      slug: b.slug,
      domain: b.domain,
      color: b.color,
      isActive: b.is_active === 1,
    })),
    identities: (idRes.results ?? []).map((i) => ({
      id: i.id,
      businessId: i.business_id,
      businessDomain: i.business_domain,
      email: i.email,
      displayName: i.display_name,
      replyTo: i.reply_to,
      signatureHtml: i.signature_html,
      signatureText: i.signature_text,
      isDefault: i.is_default === 1,
    })),
    labels: (lblRes.results ?? []).map((l) => ({
      id: l.id,
      businessId: l.business_id,
      name: l.name,
      color: l.color,
    })),
    threadStates: (thrRes.results ?? []).map((t) => ({
      id: t.id,
      businessId: t.business_id,
      folder: t.folder,
      isStarred: t.is_starred === 1,
      labelIds: labelsByThread.get(t.id) ?? [],
    })),
    messageStates: (msgRes.results ?? []).map((m) => ({
      id: m.id,
      threadId: m.thread_id,
      isRead: m.is_read === 1,
      isStarred: m.is_starred === 1,
    })),
  };

  const signedBackup = await buildSignedBridgeRequest(cfg.secretToken, {
    action: 'backup_metadata',
    rootFolderName: cfg.rootFolderName,
    snapshot,
  });

  const res = await postToAppsScriptBridge(cfg.webhookUrl, signedBackup, fetchImpl);

  await persistDriveSyncConfig(env, {
    ...cfg,
    driveFolderUrl:
      validateGoogleDriveFolderUrl(res.rootFolderUrl) ??
      validateGoogleDriveFolderUrl(cfg.driveFolderUrl) ??
      null,
    lastSyncAt: backedUpAt,
    lastError: null,
  });

  return {
    ok: true,
    businessesCount: snapshot.businesses.length,
    identitiesCount: snapshot.identities.length,
    labelsCount: snapshot.labels.length,
    threadsCount: snapshot.threadStates.length,
    fileUrl: validateGoogleDriveFolderUrl(res.fileUrl),
    backedUpAt,
  };
}

const VALID_FOLDERS = new Set<MailFolder>(['inbox', 'sent', 'archive', 'spam', 'trash']);

function parseRefsHeader(val: string | undefined): string[] {
  if (!val) return [];
  const matches = val.match(/<[^>]+>/g);
  if (matches && matches.length > 0) return matches.map((m) => m.toLowerCase());
  return val
    .split(/\s+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Safely merges archived emails, attachments, and workspace metadata from Google Drive back
 * into D1. Strictly idempotent: checks existing message IDs and (business_id, rfc_message_id)
 * before inserting so existing emails are NEVER duplicated or overwritten.
 */
export async function restoreFromGoogleDrive(
  env: CloudEnv,
  options: { offset?: number; limit?: number } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<DriveRestoreResponse> {
  const cfg = await loadDriveSyncConfig(env);
  if (!cfg) {
    throw new Error('Save your Google Drive Sync configuration first');
  }

  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const limit = Math.max(1, Math.min(10, Math.floor(options.limit ?? 5)));

  let businessesRestored = 0;
  let identitiesRestored = 0;
  let labelsRestored = 0;
  let messagesScanned = 0;
  let messagesRestored = 0;
  let messagesSkipped = 0;
  let messagesFailed = 0;
  const entries: DriveRestoreLogEntry[] = [];
  const errors: string[] = [];

  // 1. Fetch workspace metadata snapshot (for restoring businesses/identities/labels & message/thread states)
  let snapshot: WorkspaceMetadataSnapshot | null = null;
  try {
    const signedGm = await buildSignedBridgeRequest(cfg.secretToken, {
      action: 'get_metadata',
      rootFolderName: cfg.rootFolderName,
    });
    const gmRes = await postToAppsScriptBridge(cfg.webhookUrl, signedGm, fetchImpl);
    if (gmRes.found && gmRes.snapshot) {
      snapshot = gmRes.snapshot;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to read Drive metadata';
    if (msg.includes('Unsupported action')) {
      throw new Error(
        'Your Google Apps Script deployment is still on v1. Paste the updated scripts/google-drive-bridge.gs and deploy a New version in Manage deployments.',
      );
    }
    errors.push(msg);
  }

  // Merge missing businesses, identities, and labels only on the first batch (offset === 0)
  const bizIdRemap = new Map<string, string>();
  if (snapshot && offset === 0) {
    for (const b of (snapshot.businesses ?? []).slice(0, 100)) {
      if (!b || typeof b.id !== 'string' || b.id === SYSTEM_UNASSIGNED_BUSINESS_ID) continue;
      if (!SAFE_RESTORE_ID_RE.test(b.id)) continue;
      const domRes = domainSchema.safeParse(b.domain);
      const slugRes = slugSchema.safeParse(b.slug);
      const colorRes = hexColorSchema.safeParse(b.color || '#2563EB');
      const cleanName = typeof b.name === 'string' ? b.name.trim().slice(0, 100) : '';
      if (!domRes.success || !slugRes.success || !cleanName) continue;
      const safeColor = colorRes.success ? colorRes.data : '#2563EB';

      const existing = await env.DB.prepare(
        `SELECT id FROM businesses WHERE id = ? OR LOWER(domain) = ? OR LOWER(slug) = ? LIMIT 1`,
      )
        .bind(b.id, domRes.data, slugRes.data)
        .first<{ id: string }>();

      if (existing) {
        bizIdRemap.set(b.id, existing.id);
      } else {
        await env.DB.prepare(
          `INSERT OR IGNORE INTO businesses (id, name, slug, domain, color, is_active, is_system)
           VALUES (?, ?, ?, ?, ?, ?, 0)`,
        )
          .bind(b.id, cleanName, slugRes.data, domRes.data, safeColor, b.isActive ? 1 : 0)
          .run();
        bizIdRemap.set(b.id, b.id);
        businessesRestored += 1;
      }
    }

    for (const i of (snapshot.identities ?? []).slice(0, 500)) {
      if (!i || typeof i.id !== 'string' || !SAFE_RESTORE_ID_RE.test(i.id)) continue;
      const emailRes = emailAddressSchema.shape.address.safeParse(i.email);
      const cleanDisplay = typeof i.displayName === 'string' ? i.displayName.trim().slice(0, 120) : '';
      if (!emailRes.success || !cleanDisplay) continue;
      const safeEmail = emailRes.data.toLowerCase();
      const replyToRes = i.replyTo ? emailAddressSchema.shape.address.safeParse(i.replyTo) : null;
      const safeReplyTo = replyToRes?.success ? replyToRes.data.toLowerCase() : null;

      const existingEmail = await env.DB.prepare(
        `SELECT id FROM identities WHERE id = ? OR LOWER(email) = ? LIMIT 1`,
      )
        .bind(i.id, safeEmail)
        .first<{ id: string }>();
      if (existingEmail) continue;

      let targetBizId = bizIdRemap.get(i.businessId) ?? null;
      if (!targetBizId && i.businessDomain) {
        const domRes = domainSchema.safeParse(i.businessDomain);
        if (domRes.success) {
          const byDom = await env.DB.prepare(
            `SELECT id FROM businesses WHERE LOWER(domain) = ? LIMIT 1`,
          )
            .bind(domRes.data)
            .first<{ id: string }>();
          targetBizId = byDom?.id ?? null;
        }
      }
      if (!targetBizId) continue;

      await env.DB.prepare(
        `INSERT OR IGNORE INTO identities (
          id, business_id, email, display_name, reply_to,
          signature_html, signature_text, is_default
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          i.id,
          targetBizId,
          safeEmail,
          cleanDisplay,
          safeReplyTo,
          typeof i.signatureHtml === 'string' ? i.signatureHtml.slice(0, 20000) : '',
          typeof i.signatureText === 'string' ? i.signatureText.slice(0, 10000) : '',
          i.isDefault ? 1 : 0,
        )
        .run();
      identitiesRestored += 1;
    }

    for (const l of (snapshot.labels ?? []).slice(0, 500)) {
      if (!l || typeof l.id !== 'string' || !SAFE_RESTORE_ID_RE.test(l.id)) continue;
      const cleanLabelName = typeof l.name === 'string' ? l.name.trim().slice(0, 60) : '';
      if (!cleanLabelName) continue;
      const colorRes = hexColorSchema.safeParse(l.color || '#64748B');
      const safeColor = colorRes.success ? colorRes.data : '#64748B';

      const existingLbl = await env.DB.prepare(`SELECT id FROM labels WHERE id = ? LIMIT 1`)
        .bind(l.id)
        .first<{ id: string }>();
      if (existingLbl) continue;

      const mappedBiz = l.businessId ? (bizIdRemap.get(l.businessId) ?? null) : null;
      await env.DB.prepare(
        `INSERT OR IGNORE INTO labels (id, business_id, name, color) VALUES (?, ?, ?, ?)`,
      )
        .bind(l.id, mappedBiz, cleanLabelName, safeColor)
        .run();
      labelsRestored += 1;
    }
  }

  // Lookup maps for restoring read/star/folder/labels on restored messages
  const msgStateById = new Map<string, { threadId: string; isRead: boolean; isStarred: boolean }>();
  const thrStateByOrigId = new Map<
    string,
    { folder: MailFolder; isStarred: boolean; labelIds: string[] }
  >();
  if (snapshot) {
    for (const ms of snapshot.messageStates ?? []) {
      msgStateById.set(ms.id, {
        threadId: ms.threadId,
        isRead: ms.isRead,
        isStarred: ms.isStarred,
      });
    }
    for (const ts of snapshot.threadStates ?? []) {
      if (VALID_FOLDERS.has(ts.folder)) {
        thrStateByOrigId.set(ts.id, {
          folder: ts.folder,
          isStarred: ts.isStarred,
          labelIds: ts.labelIds ?? [],
        });
      }
    }
  }

  // 2. List batch of archived email files in Google Drive
  const signedList = await buildSignedBridgeRequest(cfg.secretToken, {
    action: 'list_archives',
    rootFolderName: cfg.rootFolderName,
    offset,
    limit,
  });
  const listRes = await postToAppsScriptBridge(cfg.webhookUrl, signedList, fetchImpl);

  const archiveItems = listRes.items ?? [];
  const totalFiles = listRes.total ?? offset + archiveItems.length + (listRes.remaining ?? 0);
  const remainingFiles = listRes.remaining ?? 0;

  // 3. Process each archived email idempotently
  for (const item of archiveItems) {
    messagesScanned += 1;
    try {
      const signedGet = await buildSignedBridgeRequest(cfg.secretToken, {
        action: 'get_archive',
        rootFolderName: cfg.rootFolderName,
        jsonFileId: item.jsonFileId,
        emlFileId: item.emlFileId,
        folderId: item.folderId,
      });
      const arch = await postToAppsScriptBridge(cfg.webhookUrl, signedGet, fetchImpl);

      const meta = arch.metadata ?? {};
      const domain = (meta.businessDomain || item.domain || '').trim().toLowerCase();
      const direction: 'inbound' | 'outbound' =
        meta.direction === 'outbound' || item.direction === 'outbound' ? 'outbound' : 'inbound';

      // Resolve target business in D1 (by domain, else Unassigned)
      const bizRow = domain
        ? await env.DB.prepare(`SELECT id, slug, domain FROM businesses WHERE LOWER(domain) = ? LIMIT 1`)
            .bind(domain)
            .first<{ id: string; slug: string; domain: string }>()
        : null;
      const business = bizRow ?? {
        id: SYSTEM_UNASSIGNED_BUSINESS_ID,
        slug: 'unassigned',
        domain: 'unassigned.local',
      };

      const rawCandidateId = typeof meta.messageId === 'string' ? meta.messageId.trim() : '';
      const candidateId = SAFE_RESTORE_ID_RE.test(rawCandidateId)
        ? rawCandidateId
        : `msg_${crypto.randomUUID()}`;
      const rfcMessageId = cleanMessageId(meta.rfcMessageId);

      // STRICT IDEMPOTENCY CHECK: Skip if message already exists by ID or (business_id, rfc_message_id)
      const dupById = await env.DB.prepare(`SELECT id FROM messages WHERE id = ? LIMIT 1`)
        .bind(candidateId)
        .first<{ id: string }>();
      if (dupById) {
        messagesSkipped += 1;
        entries.push({
          prefix: item.prefix,
          domain: domain || business.domain,
          direction,
          subject: meta.subject || item.prefix,
          status: 'skipped',
          detail: 'Already exists in database (matched by message ID)',
        });
        await env.DB.prepare(
          `INSERT OR IGNORE INTO drive_sync_log (message_id, status, synced_at)
           VALUES (?, 'synced', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
        )
          .bind(dupById.id)
          .run();
        continue;
      }

      if (rfcMessageId) {
        const dupByRfc = await env.DB.prepare(
          `SELECT id FROM messages WHERE business_id = ? AND LOWER(rfc_message_id) = ? LIMIT 1`,
        )
          .bind(business.id, rfcMessageId)
          .first<{ id: string }>();
        if (dupByRfc) {
          messagesSkipped += 1;
          entries.push({
            prefix: item.prefix,
            domain: domain || business.domain,
            direction,
            subject: meta.subject || item.prefix,
            status: 'skipped',
            detail: 'Already exists in database (matched by RFC Message-ID)',
          });
          await env.DB.prepare(
            `INSERT OR IGNORE INTO drive_sync_log (message_id, status, synced_at)
             VALUES (?, 'synced', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
          )
            .bind(dupByRfc.id)
            .run();
          continue;
        }
      }

      // Decode & parse .eml if available to recover full HTML, headers, references, and inline parts
      let rawEmlBytes: Uint8Array | null = null;
      let bodyText = meta.bodyText ?? '';
      let bodyHtml = '';
      let inReplyTo: string | null = null;
      let references: string[] = [];
      let headersMap: Record<string, string | string[]> = {};
      const parsedAttachments: Array<{
        filename: string;
        mimeType: string;
        bytes: Uint8Array;
        contentId: string | null;
        isInline: number;
      }> = [];

      const maxBase64Chars = Math.ceil((MAX_RESTORE_EML_BYTES * 4) / 3) + 16;
      if (typeof arch.emlBase64 === 'string' && arch.emlBase64.length <= maxBase64Chars) {
        rawEmlBytes = decodeBase64ToBytes(arch.emlBase64);
        const parser = new PostalMime();
        const parsed = await parser.parse(rawEmlBytes);
        if (parsed.text) bodyText = parsed.text;
        if (parsed.html) bodyHtml = parsed.html;

        for (const h of parsed.headers ?? []) {
          const k = h.key.toLowerCase();
          const prev = headersMap[k];
          if (prev === undefined) headersMap[k] = h.value;
          else if (Array.isArray(prev)) prev.push(h.value);
          else headersMap[k] = [prev, h.value];
        }
        const getH = (k: string) => {
          const v = headersMap[k];
          return Array.isArray(v) ? v[0] : v;
        };
        inReplyTo = cleanMessageId(parsed.inReplyTo ?? getH('in-reply-to'));
        references = parseRefsHeader(parsed.references ?? getH('references')).slice(-25);

        for (const a of (parsed.attachments ?? []).slice(0, 30)) {
          const bytes =
            typeof a.content === 'string'
              ? textEncoder.encode(a.content)
              : a.content instanceof ArrayBuffer
                ? new Uint8Array(a.content)
                : new Uint8Array(a.content);
          const cleanCid = a.contentId ? a.contentId.replace(/^<|>$/g, '').trim() : null;
          parsedAttachments.push({
            filename: sanitizeFilename(a.filename),
            mimeType: sanitizeMimeType(a.mimeType),
            bytes,
            contentId: cleanCid,
            isInline: a.disposition === 'inline' || Boolean(cleanCid) ? 1 : 0,
          });
        }
      }

      // If no attachments were inside .eml (e.g. outbound archive), load from Drive attachments/ folder
      if (parsedAttachments.length === 0 && Array.isArray(arch.attachments)) {
        const maxAttBase64 = Math.ceil((MAX_DRIVE_ATTACHMENT_BYTES * 4) / 3) + 16;
        for (const a of arch.attachments.slice(0, 30)) {
          if (typeof a.contentBase64 !== 'string' || !a.contentBase64 || a.contentBase64.length > maxAttBase64) {
            continue;
          }
          parsedAttachments.push({
            filename: sanitizeFilename(a.filename),
            mimeType: sanitizeMimeType(a.mimeType),
            bytes: decodeBase64ToBytes(a.contentBase64),
            contentId: null,
            isInline: 0,
          });
        }
      }

      const sanitizeAddrList = (rawList: unknown): EmailAddress[] => {
        if (!Array.isArray(rawList)) return [];
        const out: EmailAddress[] = [];
        for (const entry of rawList.slice(0, 100)) {
          const res = emailAddressSchema.safeParse(entry);
          if (res.success) {
            out.push({
              name: res.data.name,
              address: res.data.address.toLowerCase(),
            });
          }
        }
        return out;
      };

      const parsedFrom = emailAddressSchema.safeParse(meta.from);
      const fromAddr = parsedFrom.success
        ? parsedFrom.data.address.toLowerCase()
        : 'unknown@unknown.local';
      const fromName = parsedFrom.success ? (parsedFrom.data.name ?? '') : '';
      const toList = sanitizeAddrList(meta.to);
      const ccList = sanitizeAddrList(meta.cc);
      const bccList = sanitizeAddrList(meta.bcc);
      const subject = (meta.subject || '(No Subject)').slice(0, 998);
      const snippet = (meta.snippet || bodyText || '').replace(/\s+/g, ' ').trim().slice(0, 180);
      const nowMs = Date.now();
      const parsedSent = meta.sentAt ? new Date(meta.sentAt) : null;
      // Clamp future timestamps on restored messages to prevent inbox pinning
      const sentAt =
        parsedSent &&
        !Number.isNaN(parsedSent.getTime()) &&
        parsedSent.getTime() <= nowMs + MAX_RESTORE_FUTURE_SKEW_MS
          ? parsedSent.toISOString()
          : new Date(nowMs).toISOString();

      // Resolve identity within business if matching
      let identityId: string | null = null;
      const candidateIdentityAddrs =
        direction === 'outbound' ? [fromAddr] : toList.map((r) => r.address.toLowerCase());
      for (const addr of candidateIdentityAddrs) {
        const idHit = await env.DB.prepare(
          `SELECT id FROM identities WHERE business_id = ? AND LOWER(email) = ? LIMIT 1`,
        )
          .bind(business.id, addr)
          .first<{ id: string }>();
        if (idHit) {
          identityId = idHit.id;
          break;
        }
      }

      const writtenBlobs: Array<{ key: string; mode: StorageMode }> = [];
      let rawBlobKey: string | null = null;
      let rawStorageMode: StorageMode = 'd1_only';
      if (rawEmlBytes) {
        const key = `raw/${business.slug}/${candidateId}.eml`;
        try {
          rawStorageMode = await putBlob(env, key, rawEmlBytes, 'message/rfc822');
          rawBlobKey = key;
          writtenBlobs.push({ key, mode: rawStorageMode });
        } catch {
          rawBlobKey = null;
        }
      }

      const savedAtts: Array<{
        id: string;
        filename: string;
        mimeType: string;
        sizeBytes: number;
        contentId: string | null;
        isInline: number;
        blobKey: string;
        storageMode: StorageMode;
      }> = [];
      for (const a of parsedAttachments) {
        const attId = `att_${crypto.randomUUID()}`;
        const blobKey = `att/${candidateId}/${attId}_${a.filename}`;
        try {
          const storageMode = await putBlob(env, blobKey, a.bytes, a.mimeType);
          writtenBlobs.push({ key: blobKey, mode: storageMode });
          savedAtts.push({
            id: attId,
            filename: a.filename,
            mimeType: a.mimeType,
            sizeBytes: a.bytes.byteLength,
            contentId: a.contentId,
            isInline: a.isInline,
            blobKey,
            storageMode,
          });
        } catch {
          // skip oversized attachment in d1_only mode
        }
      }

      const { threadId } = await resolveOrCreateThreadD1(env.DB, {
        businessId: business.id,
        businessDomain: business.domain,
        subject,
        inReplyTo,
        references,
        participantAddresses:
          direction === 'inbound'
            ? [fromAddr]
            : [fromAddr, ...toList.map((r) => r.address), ...ccList.map((r) => r.address)],
        direction,
        sentAt,
        snippet,
      });

      const savedMsgState = msgStateById.get(candidateId);
      const isRead = savedMsgState ? (savedMsgState.isRead ? 1 : 0) : direction === 'outbound' ? 1 : 0;
      const isStarred = savedMsgState?.isStarred ? 1 : 0;

      const authResults: AuthResults = sanitizeAuthResults(meta.authResults);

      let headersJsonStr = JSON.stringify(headersMap);
      if (headersJsonStr.length > 64_000) {
        headersJsonStr = JSON.stringify({ _truncated: true });
      }

      try {
        await env.DB.prepare(
          `INSERT INTO messages (
            id, thread_id, business_id, identity_id, direction,
            rfc_message_id, in_reply_to, references_json,
            from_name, from_address, to_json, cc_json, bcc_json, reply_to_json,
            subject, snippet, body_text, body_html,
            has_attachments, is_read, is_starred,
            auth_results_json, headers_json, raw_blob_key, storage_mode, sent_at
          ) VALUES (
            ?, ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?, ?, '[]',
            ?, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?, ?, ?
          )`,
        )
          .bind(
            candidateId,
            threadId,
            business.id,
            identityId,
            direction,
            rfcMessageId,
            inReplyTo,
            JSON.stringify(references),
            fromName,
            fromAddr,
            JSON.stringify(toList),
            JSON.stringify(ccList),
            JSON.stringify(bccList),
            subject,
            snippet,
            bodyText.slice(0, 500_000),
            bodyHtml.slice(0, 1_000_000),
            savedAtts.length > 0 ? 1 : 0,
            isRead,
            isStarred,
            JSON.stringify(authResults),
            headersJsonStr,
            rawBlobKey,
            rawStorageMode,
            sentAt,
          )
          .run();
      } catch (err) {
        for (const b of writtenBlobs) {
          await deleteBlob(env, b.key, b.mode).catch(() => {});
        }
        throw err;
      }

      if (savedAtts.length > 0) {
        await env.DB.batch(
          savedAtts.map((a) =>
            env.DB.prepare(
              `INSERT INTO attachments (
                id, message_id, draft_id, filename, mime_type, size_bytes,
                content_id, is_inline, blob_key, storage_mode
              ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
            ).bind(
              a.id,
              candidateId,
              a.filename,
              a.mimeType,
              a.sizeBytes,
              a.contentId,
              a.isInline,
              a.blobKey,
              a.storageMode,
            ),
          ),
        );
      }

      // Apply saved thread folder/star/labels from workspace-meta.json if available
      const origThreadId = savedMsgState?.threadId ?? meta.threadId;
      const savedThrState = origThreadId ? thrStateByOrigId.get(origThreadId) : undefined;
      if (savedThrState) {
        await env.DB.prepare(
          `UPDATE threads SET folder = ?, is_starred = MAX(is_starred, ?) WHERE id = ?`,
        )
          .bind(savedThrState.folder, savedThrState.isStarred ? 1 : 0, threadId)
          .run();

        for (const lblId of savedThrState.labelIds.slice(0, 50)) {
          if (typeof lblId !== 'string' || !SAFE_RESTORE_ID_RE.test(lblId)) continue;
          const lblExists = await env.DB.prepare(
            `SELECT id FROM labels WHERE id = ? AND (business_id IS NULL OR business_id = ?) LIMIT 1`,
          )
            .bind(lblId, business.id)
            .first();
          if (lblExists) {
            await env.DB.prepare(
              `INSERT OR IGNORE INTO thread_labels (thread_id, label_id) VALUES (?, ?)`,
            )
              .bind(threadId, lblId)
              .run();
          }
        }
      }

      // Mark already synced in drive_sync_log so backfill never re-uploads restored emails
      await env.DB.prepare(
        `INSERT OR REPLACE INTO drive_sync_log (message_id, status, drive_eml_file_id, synced_at)
         VALUES (?, 'synced', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      )
        .bind(candidateId, item.emlFileId ?? null)
        .run();

      await recalculateThreadStatsD1(env.DB, threadId);
      messagesRestored += 1;
      entries.push({
        prefix: item.prefix,
        domain: business.domain,
        direction,
        subject,
        status: 'restored',
        detail:
          savedAtts.length > 0
            ? `Restored with ${savedAtts.length} attachment(s)`
            : 'Restored cleanly',
      });
    } catch (err) {
      messagesFailed += 1;
      const msg = (err instanceof Error ? err.message : 'Restore error').slice(0, 200);
      if (errors.length < 5) errors.push(msg);
      entries.push({
        prefix: item.prefix,
        domain: item.domain,
        direction: item.direction,
        status: 'failed',
        detail: msg,
      });
    }
  }

  return {
    metadataFound: Boolean(snapshot),
    businessesRestored,
    identitiesRestored,
    labelsRestored,
    totalFiles,
    messagesScanned,
    messagesRestored,
    messagesSkipped,
    messagesFailed,
    remainingFiles,
    nextOffset: remainingFiles > 0 ? offset + archiveItems.length : null,
    entries,
    errors,
  };
}
