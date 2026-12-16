import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import PostalMime from 'postal-mime';
import type { AuthResults, AuthVerdict, EmailAddress } from '@multibiz/shared';
import { SYSTEM_UNASSIGNED_BUSINESS_ID, type DbClient } from '../db/client.js';
import {
  cleanMessageId,
  recalculateThreadStats,
  resolveOrCreateThread,
} from './thread-resolver.js';

export interface IngestRawEmailOptions {
  db: DbClient;
  dataDir: string;
  edgeId: string;
  rawEml: Buffer;
  envelopeTo?: string;
  envelopeFrom?: string;
}

export interface IngestResult {
  status: 'imported' | 'duplicate';
  messageId: string;
  threadId: string;
  businessId: string;
}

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
  if (!trustedHeader) {
    return result;
  }

  const withoutComments = trustedHeader
    .slice(trustedHeader.indexOf(';') + 1)
    .replace(/\([^)]*\)/g, ' ');

  const extract = (key: 'spf' | 'dkim' | 'dmarc'): AuthVerdict => {
    const match = new RegExp(`(?:^|[;\\s])${key}\\s*=\\s*([a-zA-Z]+)`, 'i').exec(withoutComments);
    const value = match?.[1]?.toLowerCase() as AuthVerdict | undefined;
    if (value && VALID_VERDICTS.has(value)) {
      return value;
    }
    return 'unknown';
  };

  result.spf = extract('spf');
  result.dkim = extract('dkim');
  result.dmarc = extract('dmarc');
  return result;
}

/**
 * Sanitizes an untrusted attachment filename to prevent path traversal and control characters.
 */
export function sanitizeFilename(rawName: string | undefined): string {
  const base = path.basename(rawName ?? 'attachment.bin');
  const cleaned = base
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 180) : 'attachment.bin';
}

function writeFileAtomic(targetPath: string, data: Buffer | Uint8Array): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, targetPath);
}

function extractDomainFromAddress(address: string): string | null {
  const cleaned = address.trim().toLowerCase();
  const angle = /<([^>]+)>/.exec(cleaned);
  const addr = angle?.[1] ?? cleaned;
  const atIdx = addr.lastIndexOf('@');
  if (atIdx === -1 || atIdx === addr.length - 1) {
    return null;
  }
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
  const source = text.trim() || stripHtmlTags(html);
  return source.replace(/\s+/g, ' ').trim().slice(0, 180);
}

function normalizeAddresses(
  list: Array<{ name?: string; address?: string }> | undefined,
): EmailAddress[] {
  if (!list) return [];
  const out: EmailAddress[] = [];
  for (const item of list) {
    if (item.address && item.address.trim().length > 0) {
      out.push({
        name: item.name?.trim() || undefined,
        address: item.address.trim().toLowerCase(),
      });
    }
  }
  return out;
}

function parseReferencesHeader(headerVal: string | undefined): string[] {
  if (!headerVal) return [];
  const matches = headerVal.match(/<[^>]+>/g);
  if (matches && matches.length > 0) {
    return matches.map((m) => m.toLowerCase());
  }
  return headerVal
    .split(/\s+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

const MAX_INBOUND_ATTACHMENTS = 30;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

function extractEmailAddressOnly(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  const angle = /<([^>]+)>/.exec(cleaned);
  return (angle?.[1] ?? cleaned).trim();
}

export async function ingestRawEmail(options: IngestRawEmailOptions): Promise<IngestResult> {
  const { db, dataDir, edgeId, rawEml, envelopeTo, envelopeFrom } = options;

  // 1. Idempotency check by edge_id
  const existingByEdge = db
    .prepare(`SELECT id, thread_id, business_id FROM messages WHERE edge_id = ? LIMIT 1`)
    .get(edgeId) as { id: string; thread_id: string; business_id: string } | undefined;

  if (existingByEdge) {
    return {
      status: 'duplicate',
      messageId: existingByEdge.id,
      threadId: existingByEdge.thread_id,
      businessId: existingByEdge.business_id,
    };
  }

  // 2. Parse MIME locally using postal-mime
  const parser = new PostalMime();
  const parsed = await parser.parse(rawEml);

  const headersMap: Record<string, string | string[]> = {};
  for (const h of parsed.headers ?? []) {
    const key = h.key.toLowerCase();
    const prev = headersMap[key];
    if (prev === undefined) {
      headersMap[key] = h.value;
    } else if (Array.isArray(prev)) {
      prev.push(h.value);
    } else {
      headersMap[key] = [prev, h.value];
    }
  }

  const getHeader = (name: string): string | undefined => {
    const v = headersMap[name.toLowerCase()];
    if (Array.isArray(v)) return v[0];
    return v;
  };

  const toList = normalizeAddresses(parsed.to);
  const ccList = normalizeAddresses(parsed.cc);
  const bccList = normalizeAddresses(parsed.bcc);
  const replyToList = normalizeAddresses(parsed.replyTo);

  const fromAddress =
    parsed.from?.address?.trim().toLowerCase() ||
    envelopeFrom?.trim().toLowerCase() ||
    'unknown@unknown.local';
  const fromName = parsed.from?.name?.trim() || '';

  // 3. Determine recipient business & identity strictly from SMTP envelope recipient first
  // so untrusted To/Cc/Delivered-To headers cannot hijack routing into another business.
  let businessRow:
    | { id: string; slug: string; domain: string }
    | undefined;
  let identityId: string | null = null;

  const envRecipient = envelopeTo ? extractEmailAddressOnly(envelopeTo) : '';
  const headerRecipients: string[] = [];
  const deliveredTo = getHeader('delivered-to');
  if (deliveredTo) headerRecipients.push(extractEmailAddressOnly(deliveredTo));
  for (const t of toList) headerRecipients.push(t.address);
  for (const c of ccList) headerRecipients.push(c.address);

  if (envRecipient) {
    const idHit = db
      .prepare(
        `SELECT i.id AS identity_id, b.id AS business_id, b.slug, b.domain
         FROM identities i
         JOIN businesses b ON b.id = i.business_id
         WHERE LOWER(i.email) = ?
         LIMIT 1`,
      )
      .get(envRecipient) as
      | { identity_id: string; business_id: string; slug: string; domain: string }
      | undefined;

    if (idHit) {
      identityId = idHit.identity_id;
      businessRow = { id: idHit.business_id, slug: idHit.slug, domain: idHit.domain };
    } else {
      const envDomain = extractDomainFromAddress(envRecipient);
      if (envDomain) {
        const bizHit = db
          .prepare(`SELECT id, slug, domain FROM businesses WHERE LOWER(domain) = ? LIMIT 1`)
          .get(envDomain) as { id: string; slug: string; domain: string } | undefined;

        if (bizHit) {
          businessRow = bizHit;
          for (const addr of headerRecipients) {
            if (!addr) continue;
            const aliasHit = db
              .prepare(`SELECT id FROM identities WHERE business_id = ? AND LOWER(email) = ? LIMIT 1`)
              .get(bizHit.id, addr) as { id: string } | undefined;
            if (aliasHit) {
              identityId = aliasHit.id;
              break;
            }
          }
        }
      }
    }
  } else {
    // Only when no SMTP envelopeTo was provided (e.g. direct local .eml import)
    for (const addr of headerRecipients) {
      const idHit = db
        .prepare(
          `SELECT i.id AS identity_id, b.id AS business_id, b.slug, b.domain
           FROM identities i
           JOIN businesses b ON b.id = i.business_id
           WHERE LOWER(i.email) = ?
           LIMIT 1`,
        )
        .get(addr) as
        | { identity_id: string; business_id: string; slug: string; domain: string }
        | undefined;

      if (idHit) {
        identityId = idHit.identity_id;
        businessRow = { id: idHit.business_id, slug: idHit.slug, domain: idHit.domain };
        break;
      }
    }
    if (!businessRow) {
      for (const addr of headerRecipients) {
        const domain = extractDomainFromAddress(addr);
        if (!domain) continue;
        const bizHit = db
          .prepare(`SELECT id, slug, domain FROM businesses WHERE LOWER(domain) = ? LIMIT 1`)
          .get(domain) as { id: string; slug: string; domain: string } | undefined;
        if (bizHit) {
          businessRow = bizHit;
          break;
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

  const rfcMessageId = cleanMessageId(parsed.messageId ?? getHeader('message-id'));

  // Secondary idempotency check by (business_id, rfc_message_id)
  if (rfcMessageId) {
    const existingByRfc = db
      .prepare(
        `SELECT id, thread_id, business_id FROM messages
         WHERE business_id = ? AND LOWER(rfc_message_id) = ?
         LIMIT 1`,
      )
      .get(businessRow.id, rfcMessageId) as
      | { id: string; thread_id: string; business_id: string }
      | undefined;

    if (existingByRfc) {
      return {
        status: 'duplicate',
        messageId: existingByRfc.id,
        threadId: existingByRfc.thread_id,
        businessId: existingByRfc.business_id,
      };
    }
  }

  // 4. Write raw .eml atomically to Maildir BEFORE SQLite commit
  const nowMs = Date.now();
  const parsedDate = parsed.date ? new Date(parsed.date) : null;
  // Clamp future Date headers to prevent inbox pinning attacks
  const validSentAt =
    parsedDate && !Number.isNaN(parsedDate.getTime()) && parsedDate.getTime() <= nowMs + MAX_FUTURE_SKEW_MS
      ? parsedDate.toISOString()
      : new Date(nowMs).toISOString();

  const year = validSentAt.slice(0, 4);
  const month = validSentAt.slice(5, 7);
  const safeEdgeId = sanitizeFilename(edgeId);
  const relEmlPath = path.join('maildir', businessRow.slug, year, month, `${safeEdgeId}.eml`);
  const absEmlPath = path.join(dataDir, relEmlPath);
  writeFileAtomic(absEmlPath, rawEml);

  // 5. Write extracted attachments to disk
  const messageId = `msg_${crypto.randomUUID()}`;
  const attachmentsToInsert: Array<{
    id: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    contentId: string | null;
    isInline: number;
    storagePath: string;
  }> = [];

  for (const att of (parsed.attachments ?? []).slice(0, MAX_INBOUND_ATTACHMENTS)) {
    const attId = `att_${crypto.randomUUID()}`;
    const safeName = sanitizeFilename(att.filename ?? undefined);
    const contentBuf =
      typeof att.content === 'string'
        ? Buffer.from(att.content, 'utf8')
        : att.content instanceof ArrayBuffer
          ? Buffer.from(new Uint8Array(att.content))
          : Buffer.from(att.content);

    const relAttPath = path.join('attachments', messageId, `${attId}_${safeName}`);
    const absAttPath = path.join(dataDir, relAttPath);
    writeFileAtomic(absAttPath, contentBuf);

    const cleanCid = att.contentId ? att.contentId.replace(/^<|>$/g, '').trim() : null;
    attachmentsToInsert.push({
      id: attId,
      filename: safeName,
      mimeType: att.mimeType || 'application/octet-stream',
      sizeBytes: contentBuf.byteLength,
      contentId: cleanCid,
      isInline: att.disposition === 'inline' || Boolean(cleanCid) ? 1 : 0,
      storagePath: relAttPath,
    });
  }

  // 6. Commit message, attachments, thread stats, and contacts in one SQLite transaction
  const subject = parsed.subject?.trim() || '(No Subject)';
  const bodyText = parsed.text ?? '';
  const bodyHtml = parsed.html ?? '';
  const snippet = makeSnippet(bodyText, bodyHtml);
  const inReplyTo = cleanMessageId(parsed.inReplyTo ?? getHeader('in-reply-to'));
  const references = parseReferencesHeader(parsed.references ?? getHeader('references'));
  const authResults = parseAuthenticationResults(headersMap['authentication-results']);

  const participantAddresses = [fromAddress];

  const tx = db.transaction((): string => {
    const { threadId } = resolveOrCreateThread(db, {
      businessId: businessRow!.id,
      businessDomain: businessRow!.domain,
      subject,
      inReplyTo,
      references,
      participantAddresses,
      direction: 'inbound',
      sentAt: validSentAt,
      snippet,
    });

    db.prepare(
      `INSERT INTO messages (
        id, thread_id, business_id, identity_id, edge_id, direction,
        rfc_message_id, in_reply_to, references_json,
        from_name, from_address, to_json, cc_json, bcc_json, reply_to_json,
        subject, snippet, body_text, body_html,
        has_attachments, is_read, is_starred,
        auth_results_json, headers_json, raw_eml_path, sent_at
      ) VALUES (
        ?, ?, ?, ?, ?, 'inbound',
        ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, 0, 0,
        ?, ?, ?, ?
      )`,
    ).run(
      messageId,
      threadId,
      businessRow!.id,
      identityId,
      edgeId,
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
      attachmentsToInsert.length > 0 ? 1 : 0,
      JSON.stringify(authResults),
      JSON.stringify(headersMap),
      relEmlPath,
      validSentAt,
    );

    const insertAtt = db.prepare(
      `INSERT INTO attachments (
        id, message_id, draft_id, filename, mime_type, size_bytes,
        content_id, is_inline, storage_path
      ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
    );

    for (const att of attachmentsToInsert) {
      insertAtt.run(
        att.id,
        messageId,
        att.filename,
        att.mimeType,
        att.sizeBytes,
        att.contentId,
        att.isInline,
        att.storagePath,
      );
    }

    // Harvest sender contact for composer autocomplete
    db.prepare(
      `INSERT INTO contacts (id, business_id, email, name, interaction_count, last_interacted_at)
       VALUES (?, ?, ?, ?, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(business_id, email) DO UPDATE SET
         name = CASE WHEN excluded.name != '' THEN excluded.name ELSE contacts.name END,
         interaction_count = contacts.interaction_count + 1,
         last_interacted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    ).run(`cnt_${crypto.randomUUID()}`, businessRow!.id, fromAddress, fromName);

    recalculateThreadStats(db, threadId);
    return threadId;
  });

  const threadId = tx();

  return {
    status: 'imported',
    messageId,
    threadId,
    businessId: businessRow.id,
  };
}
