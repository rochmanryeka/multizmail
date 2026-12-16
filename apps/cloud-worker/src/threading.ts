import type { EmailAddress, MailFolder } from '@multibiz/shared';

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

export function sanitizeFilename(rawName: string | undefined | null): string {
  const name = (rawName ?? 'attachment.bin').split(/[/\\]/).pop() ?? 'attachment.bin';
  const cleaned = name
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 180) : 'attachment.bin';
}

export async function resolveOrCreateThreadD1(
  db: D1Database,
  input: {
    businessId: string;
    businessDomain?: string;
    subject: string;
    inReplyTo: string | null;
    references: string[];
    participantAddresses: string[];
    direction: 'inbound' | 'outbound';
    sentAt: string;
    snippet: string;
  },
): Promise<{ threadId: string; isNew: boolean }> {
  const normSubj = normalizeSubject(input.subject);

  // 1. Match In-Reply-To within same business
  const inReplyTo = cleanMessageId(input.inReplyTo);
  if (inReplyTo) {
    const hit = await db
      .prepare(
        `SELECT thread_id FROM messages
         WHERE business_id = ? AND LOWER(rfc_message_id) = ?
         LIMIT 1`,
      )
      .bind(input.businessId, inReplyTo)
      .first<{ thread_id: string }>();

    if (hit) {
      await maybeUnarchiveThreadD1(db, hit.thread_id, input.direction);
      return { threadId: hit.thread_id, isNew: false };
    }
  }

  // 2. Match References in reverse order
  for (let i = input.references.length - 1; i >= 0; i--) {
    const refId = cleanMessageId(input.references[i]);
    if (!refId) continue;
    const hit = await db
      .prepare(
        `SELECT thread_id FROM messages
         WHERE business_id = ? AND LOWER(rfc_message_id) = ?
         LIMIT 1`,
      )
      .bind(input.businessId, refId)
      .first<{ thread_id: string }>();

    if (hit) {
      await maybeUnarchiveThreadD1(db, hit.thread_id, input.direction);
      return { threadId: hit.thread_id, isNew: false };
    }
  }

  // 3. Subject fallback within 14 days with >=1 overlapping participant
  if (normSubj.length > 0 && normSubj !== '(no subject)') {
    const fourteenDaysAgo = new Date(
      new Date(input.sentAt).getTime() - 14 * 24 * 60 * 60 * 1000,
    ).toISOString();

    const candidates = await db
      .prepare(
        `SELECT id, participants_json FROM threads
         WHERE business_id = ?
           AND normalized_subject = ?
           AND last_message_at >= ?
         ORDER BY last_message_at DESC
         LIMIT 10`,
      )
      .bind(input.businessId, normSubj, fourteenDaysAgo)
      .all<{ id: string; participants_json: string }>();

    // Only match on external participants (exclude our own business domain) to prevent
    // an unrelated external sender from hijacking an active thread by guessing its subject.
    const ownDomain = input.businessDomain?.trim().toLowerCase();
    const externalIncoming = new Set(
      input.participantAddresses
        .map((a) => a.trim().toLowerCase())
        .filter((a) => a && (!ownDomain || !a.endsWith(`@${ownDomain}`))),
    );
    for (const candidate of candidates.results ?? []) {
      try {
        const existing = JSON.parse(candidate.participants_json) as EmailAddress[];
        if (
          externalIncoming.size > 0 &&
          existing.some((p) => {
            const addr = p.address.trim().toLowerCase();
            return (!ownDomain || !addr.endsWith(`@${ownDomain}`)) && externalIncoming.has(addr);
          })
        ) {
          await maybeUnarchiveThreadD1(db, candidate.id, input.direction);
          return { threadId: candidate.id, isNew: false };
        }
      } catch {
        // ignore malformed json
      }
    }
  }

  // 4. Create new thread
  const threadId = `thr_${crypto.randomUUID()}`;
  const initialFolder: MailFolder = input.direction === 'inbound' ? 'inbox' : 'sent';
  const subject = input.subject.trim() || '(No Subject)';

  await db
    .prepare(
      `INSERT INTO threads (
        id, business_id, subject, normalized_subject, snippet,
        participants_json, folder, is_starred, has_attachments,
        message_count, unread_count, last_message_at
      ) VALUES (?, ?, ?, ?, ?, '[]', ?, 0, 0, 0, 0, ?)`,
    )
    .bind(
      threadId,
      input.businessId,
      subject,
      normSubj,
      input.snippet,
      initialFolder,
      input.sentAt,
    )
    .run();

  return { threadId, isNew: true };
}

async function maybeUnarchiveThreadD1(
  db: D1Database,
  threadId: string,
  direction: 'inbound' | 'outbound',
): Promise<void> {
  if (direction !== 'inbound') return;
  await db
    .prepare(
      `UPDATE threads
       SET folder = 'inbox', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ? AND folder IN ('archive', 'sent')`,
    )
    .bind(threadId)
    .run();
}

export async function recalculateThreadStatsD1(
  db: D1Database,
  threadId: string,
): Promise<void> {
  const res = await db
    .prepare(
      `SELECT from_name, from_address, snippet, has_attachments, is_read, is_starred, sent_at
       FROM messages
       WHERE thread_id = ?
       ORDER BY sent_at ASC`,
    )
    .bind(threadId)
    .all<{
      from_name: string;
      from_address: string;
      snippet: string;
      has_attachments: number;
      is_read: number;
      is_starred: number;
      sent_at: string;
    }>();

  const rows = res.results ?? [];
  if (rows.length === 0) return;

  const seen = new Map<string, EmailAddress>();
  let unreadCount = 0;
  let hasAttachments = 0;
  let isStarred = 0;

  for (const r of rows) {
    if (r.is_read === 0) unreadCount += 1;
    if (r.has_attachments === 1) hasAttachments = 1;
    if (r.is_starred === 1) isStarred = 1;

    const key = r.from_address.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, { name: r.from_name || undefined, address: r.from_address });
    }
  }

  const latest = rows[rows.length - 1]!;
  await db
    .prepare(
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
    )
    .bind(
      latest.snippet,
      JSON.stringify([...seen.values()]),
      hasAttachments,
      isStarred,
      rows.length,
      unreadCount,
      latest.sent_at,
      threadId,
    )
    .run();
}
