import PostalMime from 'postal-mime';
import type { AuthResults, AuthVerdict, EmailAddress } from '@multibiz/shared';
import { deleteBlob, putBlob } from './blobs.js';
import {
  cleanMessageId,
  recalculateThreadStatsD1,
  resolveOrCreateThreadD1,
  sanitizeFilename,
} from './threading.js';
import {
  SYSTEM_UNASSIGNED_BUSINESS_ID,
  type CloudEnv,
  type IncomingEmailMessage,
} from './types.js';

const VALID_VERDICTS = new Set<AuthVerdict>([
  'pass',
  'fail',
  'softfail',
  'neutral',
  'none',
  'unknown',
]);

function isTrustedAuthServId(authServId: string): boolean {
  const id = authServId.trim().toLowerCase().replace(/\.$/, '');
  return (
    id === 'mx.cloudflare.net' ||
    id === 'cloudflare.net' ||
    id.endsWith('.mx.cloudflare.net') ||
    id.endsWith('.cloudflare.net') ||
    id === 'cloudflare'
  );
}

/**
 * Parses RFC 8601 Authentication-Results strictly from trusted Cloudflare MTA headers
 * and strips parenthesized comments so senders cannot forge SPF/DKIM/DMARC verdicts.
 */
export function parseAuthenticationResults(
  rawHeader: string | string[] | undefined,
): AuthResults {
  const candidates = Array.isArray(rawHeader)
    ? rawHeader
    : rawHeader
      ? [rawHeader]
      : [];

  const trustedHeader = candidates.find((hdr) => {
    const semiIdx = hdr.indexOf(';');
    if (semiIdx <= 0) return false;
    const authServId = hdr.slice(0, semiIdx).replace(/\([^)]*\)/g, '').trim();
    return isTrustedAuthServId(authServId);
  });

  const result: AuthResults = {
    spf: 'unknown',
    dkim: 'unknown',
    dmarc: 'unknown',
    rawHeader: trustedHeader,
  };
  if (!trustedHeader) return result;

  // Strip RFC 5322 comments and inspect clauses after authserv-id
  const withoutComments = trustedHeader
    .slice(trustedHeader.indexOf(';') + 1)
    .replace(/\([^)]*\)/g, ' ');

  const extract = (key: 'spf' | 'dkim' | 'dmarc'): AuthVerdict => {
    const match = new RegExp(`(?:^|[;\\s])${key}\\s*=\\s*([a-zA-Z]+)`, 'i').exec(withoutComments);
    const val = match?.[1]?.toLowerCase() as AuthVerdict | undefined;
    return val && VALID_VERDICTS.has(val) ? val : 'unknown';
  };

  result.spf = extract('spf');
  result.dkim = extract('dkim');
  result.dmarc = extract('dmarc');
  return result;
}

function extractDomain(address: string): string | null {
  const cleaned = address.trim().toLowerCase();
  const angle = /<([^>]+)>/.exec(cleaned);
  const addr = angle?.[1] ?? cleaned;
  const atIdx = addr.lastIndexOf('@');
  if (atIdx === -1 || atIdx === addr.length - 1) return null;
  return addr.slice(atIdx + 1).trim();
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeSnippet(text: string, html: string): string {
  return (text.trim() || stripHtmlTags(html)).replace(/\s+/g, ' ').trim().slice(0, 180);
}

function normalizeAddresses(
  list: Array<{ name?: string; address?: string }> | undefined,
): EmailAddress[] {
  if (!list) return [];
  const out: EmailAddress[] = [];
  for (const item of list) {
    if (item.address && item.address.trim()) {
      out.push({
        name: item.name?.trim() || undefined,
        address: item.address.trim().toLowerCase(),
      });
    }
  }
  return out;
}

function parseReferencesHeader(val: string | undefined): string[] {
  if (!val) return [];
  const matches = val.match(/<[^>]+>/g);
  if (matches && matches.length > 0) return matches.map((m) => m.toLowerCase());
  return val
    .split(/\s+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// Guard Worker memory and D1 free-tier quota against abusive oversized inbound emails
const MAX_INBOUND_EMAIL_BYTES = 20 * 1024 * 1024; // 20 MB hard cap
const MAX_INBOUND_ATTACHMENTS = 30;
const MAX_BODY_TEXT_CHARS = 500_000;
const MAX_BODY_HTML_CHARS = 1_000_000;
const MAX_HEADERS_JSON_CHARS = 64_000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

function extractEmailAddressOnly(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  const angle = /<([^>]+)>/.exec(cleaned);
  return (angle?.[1] ?? cleaned).trim();
}

/**
 * Full-cloud Cloudflare Email Routing handler:
 * Parses inbound RFC 5322 email directly on Cloudflare Edge with `postal-mime`
 * and stores structured thread/message/attachments in D1 (+ optional R2).
 */
export async function handleCloudInboundEmail(
  message: IncomingEmailMessage,
  env: CloudEnv,
): Promise<{ status: 'imported' | 'duplicate' | 'rejected'; messageId: string; threadId: string }> {
  if (typeof message.rawSize === 'number' && message.rawSize > MAX_INBOUND_EMAIL_BYTES) {
    message.setReject('Message exceeds maximum allowed size (20 MB)');
    return { status: 'rejected', messageId: '', threadId: '' };
  }

  const rawBuf = await new Response(message.raw).arrayBuffer();
  const rawBytes = new Uint8Array(rawBuf);
  if (rawBytes.byteLength > MAX_INBOUND_EMAIL_BYTES) {
    message.setReject('Message exceeds maximum allowed size (20 MB)');
    return { status: 'rejected', messageId: '', threadId: '' };
  }

  const parser = new PostalMime();
  const parsed = await parser.parse(rawBytes);

  const headersMap: Record<string, string | string[]> = {};
  for (const h of parsed.headers ?? []) {
    const key = h.key.toLowerCase();
    const prev = headersMap[key];
    if (prev === undefined) headersMap[key] = h.value;
    else if (Array.isArray(prev)) prev.push(h.value);
    else headersMap[key] = [prev, h.value];
  }

  const getHeader = (name: string): string | undefined => {
    const v = headersMap[name.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  };

  const toList = normalizeAddresses(parsed.to);
  const ccList = normalizeAddresses(parsed.cc);
  const bccList = normalizeAddresses(parsed.bcc);
  const replyToList = normalizeAddresses(parsed.replyTo);

  const fromAddress =
    parsed.from?.address?.trim().toLowerCase() ||
    message.from.trim().toLowerCase() ||
    'unknown@unknown.local';
  const fromName = parsed.from?.name?.trim() || '';

  // Strict multi-business isolation: resolve the owning business strictly from the
  // SMTP envelope recipient (`message.to`), NEVER allowing untrusted To/Cc/Delivered-To
  // headers to route an email into a different business.
  const envelopeRecipient = extractEmailAddressOnly(message.to);
  let businessRow: { id: string; slug: string; domain: string } | null = null;
  let identityId: string | null = null;

  if (envelopeRecipient) {
    const exactHit = await env.DB.prepare(
      `SELECT i.id AS identity_id, b.id AS business_id, b.slug, b.domain
       FROM identities i
       JOIN businesses b ON b.id = i.business_id
       WHERE LOWER(i.email) = ?
       LIMIT 1`,
    )
      .bind(envelopeRecipient)
      .first<{ identity_id: string; business_id: string; slug: string; domain: string }>();

    if (exactHit) {
      identityId = exactHit.identity_id;
      businessRow = { id: exactHit.business_id, slug: exactHit.slug, domain: exactHit.domain };
    } else {
      const envDomain = extractDomain(envelopeRecipient);
      if (envDomain) {
        const bizHit = await env.DB.prepare(
          `SELECT id, slug, domain FROM businesses WHERE LOWER(domain) = ? LIMIT 1`,
        )
          .bind(envDomain)
          .first<{ id: string; slug: string; domain: string }>();

        if (bizHit) {
          businessRow = bizHit;
          // Optionally match an alias identity ONLY within this same owning business
          const headerRecipients: string[] = [];
          const deliveredTo = getHeader('delivered-to');
          if (deliveredTo) headerRecipients.push(extractEmailAddressOnly(deliveredTo));
          for (const r of toList) headerRecipients.push(r.address);
          for (const r of ccList) headerRecipients.push(r.address);

          for (const addr of headerRecipients) {
            if (!addr) continue;
            const idHit = await env.DB.prepare(
              `SELECT id FROM identities WHERE business_id = ? AND LOWER(email) = ? LIMIT 1`,
            )
              .bind(bizHit.id, addr)
              .first<{ id: string }>();
            if (idHit) {
              identityId = idHit.id;
              break;
            }
          }
        }
      }
    }
  }

  if (!businessRow) {
    businessRow = {
      id: SYSTEM_UNASSIGNED_BUSINESS_ID,
      slug: 'unassigned',
      domain: 'unassigned.local',
    };
  }

  const rfcMessageId = cleanMessageId(
    parsed.messageId ?? message.headers.get('message-id') ?? getHeader('message-id'),
  );

  // Idempotency check on (business_id, rfc_message_id)
  if (rfcMessageId) {
    const existing = await env.DB.prepare(
      `SELECT id, thread_id FROM messages
       WHERE business_id = ? AND LOWER(rfc_message_id) = ?
       LIMIT 1`,
    )
      .bind(businessRow.id, rfcMessageId)
      .first<{ id: string; thread_id: string }>();

    if (existing) {
      return { status: 'duplicate', messageId: existing.id, threadId: existing.thread_id };
    }
  }

  const messageId = `msg_${crypto.randomUUID()}`;
  const nowMs = Date.now();
  const parsedDate = parsed.date ? new Date(parsed.date) : null;
  // Clamp future Date headers to prevent inbox pinning attacks
  const validSentAt =
    parsedDate && !Number.isNaN(parsedDate.getTime()) && parsedDate.getTime() <= nowMs + MAX_FUTURE_SKEW_MS
      ? parsedDate.toISOString()
      : new Date(nowMs).toISOString();

  // Track blobs written so we can clean up on DB failure (prevent orphaned D1/R2 blobs)
  const writtenBlobs: Array<{ key: string; mode: 'r2' | 'd1_only' }> = [];

  // Store raw .eml in R2 or D1 chunked blobs (skip gracefully if d1_only and >5MB so text still lands)
  let rawBlobKey: string | null = `raw/${businessRow.slug}/${messageId}.eml`;
  let rawStorageMode: 'r2' | 'd1_only' = 'd1_only';
  try {
    rawStorageMode = await putBlob(env, rawBlobKey, rawBytes, 'message/rfc822');
    writtenBlobs.push({ key: rawBlobKey, mode: rawStorageMode });
  } catch {
    rawBlobKey = null;
  }

  const subject = (
    parsed.subject?.trim() ||
    message.headers.get('subject')?.trim() ||
    '(No Subject)'
  ).slice(0, 998);
  const bodyText = (parsed.text ?? '').slice(0, MAX_BODY_TEXT_CHARS);
  const bodyHtml = (parsed.html ?? '').slice(0, MAX_BODY_HTML_CHARS);
  const snippet = makeSnippet(bodyText, bodyHtml);
  const inReplyTo = cleanMessageId(parsed.inReplyTo ?? getHeader('in-reply-to'));
  const references = parseReferencesHeader(parsed.references ?? getHeader('references')).slice(-25);

  const authHeaderCandidates: string[] = [];
  const edgeAuthHdr = message.headers.get('authentication-results');
  if (edgeAuthHdr) authHeaderCandidates.push(edgeAuthHdr);
  const parsedAuthHdr = headersMap['authentication-results'];
  if (Array.isArray(parsedAuthHdr)) authHeaderCandidates.push(...parsedAuthHdr);
  else if (typeof parsedAuthHdr === 'string') authHeaderCandidates.push(parsedAuthHdr);
  const authResults = parseAuthenticationResults(authHeaderCandidates);

  let headersJsonStr = JSON.stringify(headersMap);
  if (headersJsonStr.length > MAX_HEADERS_JSON_CHARS) {
    headersJsonStr = JSON.stringify({ _truncated: true, from: fromAddress, subject });
  }

  const { threadId } = await resolveOrCreateThreadD1(env.DB, {
    businessId: businessRow.id,
    businessDomain: businessRow.domain,
    subject,
    inReplyTo,
    references,
    participantAddresses: [fromAddress],
    direction: 'inbound',
    sentAt: validSentAt,
    snippet,
  });

  // Persist attachments to D1/R2 blobs (capped to prevent subrequest/quota exhaustion)
  const savedAttachments: Array<{
    id: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    contentId: string | null;
    isInline: number;
    blobKey: string;
    storageMode: 'r2' | 'd1_only';
  }> = [];

  for (const att of (parsed.attachments ?? []).slice(0, MAX_INBOUND_ATTACHMENTS)) {
    const attId = `att_${crypto.randomUUID()}`;
    const safeName = sanitizeFilename(att.filename);
    const bytes =
      typeof att.content === 'string'
        ? new TextEncoder().encode(att.content)
        : att.content instanceof ArrayBuffer
          ? new Uint8Array(att.content)
          : new Uint8Array(att.content);

    const blobKey = `att/${messageId}/${attId}_${safeName}`;
    try {
      const storageMode = await putBlob(
        env,
        blobKey,
        bytes,
        att.mimeType || 'application/octet-stream',
      );
      writtenBlobs.push({ key: blobKey, mode: storageMode });
      const cleanCid = att.contentId ? att.contentId.replace(/^<|>$/g, '').trim() : null;
      savedAttachments.push({
        id: attId,
        filename: safeName,
        mimeType: att.mimeType || 'application/octet-stream',
        sizeBytes: bytes.byteLength,
        contentId: cleanCid,
        isInline: att.disposition === 'inline' || Boolean(cleanCid) ? 1 : 0,
        blobKey,
        storageMode,
      });
    } catch {
      // Skip oversized attachment in d1_only mode rather than bouncing the whole email
    }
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
        ?, ?, ?, ?, 'inbound',
        ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, 0, 0,
        ?, ?, ?, ?, ?
      )`,
    )
      .bind(
        messageId,
        threadId,
        businessRow.id,
        identityId,
        rfcMessageId,
        inReplyTo,
        JSON.stringify(references),
        fromName,
        fromAddress,
        JSON.stringify(toList),
        JSON.stringify(ccList),
        JSON.stringify(bccList),
        JSON.stringify(replyToList),
        subject,
        snippet,
        bodyText,
        bodyHtml,
        savedAttachments.length > 0 ? 1 : 0,
        JSON.stringify(authResults),
        headersJsonStr,
        rawBlobKey,
        rawStorageMode,
        validSentAt,
      )
      .run();
  } catch (err) {
    for (const b of writtenBlobs) {
      await deleteBlob(env, b.key, b.mode).catch(() => {});
    }
    throw err;
  }

  if (savedAttachments.length > 0) {
    await env.DB.batch(
      savedAttachments.map((a) =>
        env.DB.prepare(
          `INSERT INTO attachments (
            id, message_id, draft_id, filename, mime_type, size_bytes,
            content_id, is_inline, blob_key, storage_mode
          ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          a.id,
          messageId,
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

  // Upsert sender into contacts
  await env.DB.prepare(
    `INSERT INTO contacts (id, business_id, email, name, interaction_count, last_interacted_at)
     VALUES (?, ?, ?, ?, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT(business_id, email) DO UPDATE SET
       name = CASE WHEN excluded.name != '' THEN excluded.name ELSE contacts.name END,
       interaction_count = contacts.interaction_count + 1,
       last_interacted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  )
    .bind(`cnt_${crypto.randomUUID()}`, businessRow.id, fromAddress, fromName)
    .run();

  await recalculateThreadStatsD1(env.DB, threadId);

  return { status: 'imported', messageId, threadId };
}
