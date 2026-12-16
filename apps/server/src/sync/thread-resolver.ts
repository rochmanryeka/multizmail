import crypto from 'node:crypto';
import type { EmailAddress, MailFolder } from '@multibiz/shared';
import type { DbClient } from '../db/client.js';

export interface ThreadResolutionInput {
  businessId: string;
  businessDomain?: string;
  subject: string;
  inReplyTo: string | null;
  references: string[];
  participantAddresses: string[];
  direction: 'inbound' | 'outbound';
  sentAt: string;
  snippet: string;
}

export interface ThreadResolutionResult {
  threadId: string;
  isNew: boolean;
}

/**
 * Strips repeated Re:, Fwd:, Fw:, Bls: prefixes, collapses whitespace, and lowercases.
 */
export function normalizeSubject(subject: string): string {
  let s = subject.trim();
  const prefixRegex = /^(re|fwd|fw|bls)\s*(\[\d+\])?:\s*/i;
  while (prefixRegex.test(s)) {
    s = s.replace(prefixRegex, '').trim();
  }
  return s.replace(/\s+/g, ' ').toLowerCase();
}

export function cleanMessageId(id: string | null | undefined): string | null {
  if (!id) return null;
  const trimmed = id.trim();
  if (!trimmed) return null;
  const match = /<[^>]+>/.exec(trimmed);
  return match ? match[0].toLowerCase() : trimmed.toLowerCase();
}

export function resolveOrCreateThread(
  db: DbClient,
  input: ThreadResolutionInput,
): ThreadResolutionResult {
  const normSubj = normalizeSubject(input.subject);

  // 1. Match In-Reply-To within same business
  const inReplyTo = cleanMessageId(input.inReplyTo);
  if (inReplyTo) {
    const hit = db
      .prepare(
        `SELECT thread_id FROM messages
         WHERE business_id = ? AND LOWER(rfc_message_id) = ?
         LIMIT 1`,
      )
      .get(input.businessId, inReplyTo) as { thread_id: string } | undefined;

    if (hit) {
      maybeUnarchiveThread(db, hit.thread_id, input.direction);
      return { threadId: hit.thread_id, isNew: false };
    }
  }

  // 2. Match References in reverse order (newest to oldest) within same business
  for (let i = input.references.length - 1; i >= 0; i--) {
    const refId = cleanMessageId(input.references[i]);
    if (!refId) continue;
    const hit = db
      .prepare(
        `SELECT thread_id FROM messages
         WHERE business_id = ? AND LOWER(rfc_message_id) = ?
         LIMIT 1`,
      )
      .get(input.businessId, refId) as { thread_id: string } | undefined;

    if (hit) {
      maybeUnarchiveThread(db, hit.thread_id, input.direction);
      return { threadId: hit.thread_id, isNew: false };
    }
  }

  // 3. Subject fallback within 14 days with >=1 overlapping participant
  if (normSubj.length > 0 && normSubj !== '(no subject)') {
    const fourteenDaysAgo = new Date(
      new Date(input.sentAt).getTime() - 14 * 24 * 60 * 60 * 1000,
    ).toISOString();

    const candidates = db
      .prepare(
        `SELECT id, participants_json FROM threads
         WHERE business_id = ?
           AND normalized_subject = ?
           AND last_message_at >= ?
         ORDER BY last_message_at DESC
         LIMIT 10`,
      )
      .all(input.businessId, normSubj, fourteenDaysAgo) as Array<{
      id: string;
      participants_json: string;
    }>;

    const ownDomain = input.businessDomain?.trim().toLowerCase();
    const externalIncoming = new Set(
      input.participantAddresses
        .map((a) => a.trim().toLowerCase())
        .filter((a) => a && (!ownDomain || !a.endsWith(`@${ownDomain}`))),
    );

    for (const candidate of candidates) {
      try {
        const existing = JSON.parse(candidate.participants_json) as EmailAddress[];
        const overlaps =
          externalIncoming.size > 0 &&
          existing.some((p) => {
            const addr = p.address.trim().toLowerCase();
            return (!ownDomain || !addr.endsWith(`@${ownDomain}`)) && externalIncoming.has(addr);
          });
        if (overlaps) {
          maybeUnarchiveThread(db, candidate.id, input.direction);
          return { threadId: candidate.id, isNew: false };
        }
      } catch {
        // Ignore malformed participants_json
      }
    }
  }

  // 4. Create new thread
  const threadId = `thr_${crypto.randomUUID()}`;
  const initialFolder: MailFolder = input.direction === 'inbound' ? 'inbox' : 'sent';
  const subject = input.subject.trim() || '(No Subject)';

  db.prepare(
    `INSERT INTO threads (
      id, business_id, subject, normalized_subject, snippet,
      participants_json, folder, is_starred, has_attachments,
      message_count, unread_count, last_message_at
    ) VALUES (?, ?, ?, ?, ?, '[]', ?, 0, 0, 0, 0, ?)`,
  ).run(
    threadId,
    input.businessId,
    subject,
    normSubj,
    input.snippet,
    initialFolder,
    input.sentAt,
  );

  return { threadId, isNew: true };
}

/**
 * Gmail behavior: a new inbound message arriving in an archived (or sent-only) thread
 * brings the thread back into `inbox` (unless it is in `spam` or `trash`).
 */
function maybeUnarchiveThread(
  db: DbClient,
  threadId: string,
  direction: 'inbound' | 'outbound',
): void {
  if (direction !== 'inbound') {
    return;
  }
  db.prepare(
    `UPDATE threads
     SET folder = 'inbox', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ? AND folder IN ('archive', 'sent')`,
  ).run(threadId);
}

/**
 * Recomputes thread aggregate columns from its current messages.
 */
export function recalculateThreadStats(db: DbClient, threadId: string): void {
  const rows = db
    .prepare(
      `SELECT from_name, from_address, to_json, snippet, has_attachments, is_read, is_starred, sent_at
       FROM messages
       WHERE thread_id = ?
       ORDER BY sent_at ASC`,
    )
    .all(threadId) as Array<{
    from_name: string;
    from_address: string;
    to_json: string;
    snippet: string;
    has_attachments: number;
    is_read: number;
    is_starred: number;
    sent_at: string;
  }>;

  if (rows.length === 0) {
    return;
  }

  const seen = new Map<string, EmailAddress>();
  let unreadCount = 0;
  let hasAttachments = 0;
  let isStarred = 0;

  for (const r of rows) {
    if (r.is_read === 0) unreadCount += 1;
    if (r.has_attachments === 1) hasAttachments = 1;
    if (r.is_starred === 1) isStarred = 1;

    const fromKey = r.from_address.toLowerCase();
    if (!seen.has(fromKey)) {
      seen.set(fromKey, {
        name: r.from_name || undefined,
        address: r.from_address,
      });
    }
  }

  const latest = rows[rows.length - 1]!;
  const participants = [...seen.values()];

  db.prepare(
    `UPDATE threads
     SET snippet = ?,
         participants_json = ?,
         has_attachments = ?,
         is_starred = MAX(is_starred, ?),
         message_count = ?,
         unread_count = ?,
         last_message_at = ?,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ?`,
  ).run(
    latest.snippet,
    JSON.stringify(participants),
    hasAttachments,
    isStarred,
    rows.length,
    unreadCount,
    latest.sent_at,
    threadId,
  );
}
