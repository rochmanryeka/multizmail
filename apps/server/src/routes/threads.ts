import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import {
  bulkThreadRequestSchema,
  escapeLikePattern,
  parseSearchQuery,
  type AttachmentDTO,
  type AuthResults,
  type EmailAddress,
  type LabelDTO,
  type MailFolder,
  type MessageDTO,
  type ThreadDetailDTO,
  type ThreadListResponse,
  type ThreadSummaryDTO,
} from '@multibiz/shared';
import type { DbClient } from '../db/client.js';
import { recalculateThreadStats } from '../sync/thread-resolver.js';

function safeUnlinkInside(baseDir: string | undefined, relPath: string | null): void {
  if (!baseDir || !relPath) return;
  const resolvedBase = path.resolve(baseDir);
  const absPath = path.resolve(baseDir, relPath);
  if (absPath.startsWith(resolvedBase + path.sep)) {
    try {
      fs.rmSync(absPath, { force: true });
    } catch {
      // ignore missing/locked file
    }
  }
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function escapeFtsTerm(term: string): string {
  // Wrap individual tokens safely for FTS5 MATCH so punctuation doesn't cause syntax errors
  const tokens = term
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter(Boolean)
    .slice(0, 15);
  return tokens.map((t) => `"${t}"`).join(' ');
}

export function createThreadRoutes(db: DbClient, dataDir?: string): Hono {
  const app = new Hono();

  app.get('/threads', (c) => {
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
      where.push("t.is_starred = 1 AND t.folder != 'trash' AND t.folder != 'spam'");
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

    if (parsedQ.hasAttachment) {
      where.push('t.has_attachments = 1');
    }
    if (parsedQ.isUnread === true) {
      where.push('t.unread_count > 0');
    } else if (parsedQ.isUnread === false) {
      where.push('t.unread_count = 0');
    }
    if (parsedQ.isStarred === true) {
      where.push('t.is_starred = 1');
    }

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

    const whereCountClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS total
         FROM threads t
         JOIN businesses b ON b.id = t.business_id
         ${whereCountClause}`,
      )
      .get(...params) as { total: number };

    const cursorWhere = [...where];
    const cursorParams = [...params];
    if (cursor) {
      cursorWhere.push('t.last_message_at < ?');
      cursorParams.push(cursor);
    }

    const whereListClause = cursorWhere.length > 0 ? `WHERE ${cursorWhere.join(' AND ')}` : '';

    const rows = db
      .prepare(
        `SELECT t.*, b.name AS business_name, b.color AS business_color
         FROM threads t
         JOIN businesses b ON b.id = t.business_id
         ${whereListClause}
         ORDER BY t.last_message_at DESC
         LIMIT ?`,
      )
      .all(...cursorParams, limit + 1) as Array<{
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
    }>;

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? (sliced[sliced.length - 1]?.last_message_at ?? null) : null;

    // Batch fetch labels for these threads
    const labelsByThread = new Map<string, LabelDTO[]>();
    if (sliced.length > 0) {
      const ids = sliced.map((r) => r.id);
      const placeholders = ids.map(() => '?').join(',');
      const labelRows = db
        .prepare(
          `SELECT tl.thread_id, l.id, l.business_id, l.name, l.color
           FROM thread_labels tl
           JOIN labels l ON l.id = tl.label_id
           WHERE tl.thread_id IN (${placeholders})`,
        )
        .all(...ids) as Array<{
        thread_id: string;
        id: string;
        business_id: string | null;
        name: string;
        color: string;
      }>;

      for (const lr of labelRows) {
        const list = labelsByThread.get(lr.thread_id) ?? [];
        list.push({
          id: lr.id,
          businessId: lr.business_id,
          name: lr.name,
          color: lr.color,
        });
        labelsByThread.set(lr.thread_id, list);
      }
    }

    const items: ThreadSummaryDTO[] = sliced.map((r) => ({
      id: r.id,
      businessId: r.business_id,
      businessName: r.business_name,
      businessColor: r.business_color,
      subject: r.subject,
      snippet: r.snippet,
      participants: safeJsonParse<EmailAddress[]>(r.participants_json, []),
      folder: r.folder,
      isStarred: r.is_starred === 1,
      hasAttachments: r.has_attachments === 1,
      messageCount: r.message_count,
      unreadCount: r.unread_count,
      labels: labelsByThread.get(r.id) ?? [],
      lastMessageAt: r.last_message_at,
    }));

    const response: ThreadListResponse = {
      items,
      nextCursor,
      totalCount: countRow.total,
    };

    return c.json(response);
  });

  app.get('/threads/:id', (c) => {
    const id = c.req.param('id');
    const threadRow = db
      .prepare(
        `SELECT t.*, b.name AS business_name, b.color AS business_color
         FROM threads t
         JOIN businesses b ON b.id = t.business_id
         WHERE t.id = ?`,
      )
      .get(id) as
      | {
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
        }
      | undefined;

    if (!threadRow) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }

    const labelRows = db
      .prepare(
        `SELECT l.id, l.business_id, l.name, l.color
         FROM thread_labels tl
         JOIN labels l ON l.id = tl.label_id
         WHERE tl.thread_id = ?`,
      )
      .all(id) as Array<{
      id: string;
      business_id: string | null;
      name: string;
      color: string;
    }>;

    const msgRows = db
      .prepare(`SELECT * FROM messages WHERE thread_id = ? ORDER BY sent_at ASC`)
      .all(id) as Array<{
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
    }>;

    const attRows = db
      .prepare(
        `SELECT a.*
         FROM attachments a
         JOIN messages m ON m.id = a.message_id
         WHERE m.thread_id = ?`,
      )
      .all(id) as Array<{
      id: string;
      message_id: string;
      filename: string;
      mime_type: string;
      size_bytes: number;
      content_id: string | null;
      is_inline: number;
    }>;

    const attsByMsg = new Map<string, AttachmentDTO[]>();
    for (const a of attRows) {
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

    const messages: MessageDTO[] = msgRows.map((m) => ({
      id: m.id,
      threadId: m.thread_id,
      businessId: m.business_id,
      identityId: m.identity_id,
      direction: m.direction,
      rfcMessageId: m.rfc_message_id,
      from: { name: m.from_name || undefined, address: m.from_address },
      to: safeJsonParse<EmailAddress[]>(m.to_json, []),
      cc: safeJsonParse<EmailAddress[]>(m.cc_json, []),
      bcc: safeJsonParse<EmailAddress[]>(m.bcc_json, []),
      subject: m.subject,
      bodyText: m.body_text,
      bodyHtml: m.body_html,
      hasAttachments: m.has_attachments === 1,
      isRead: m.is_read === 1,
      isStarred: m.is_starred === 1,
      authResults: safeJsonParse<AuthResults>(m.auth_results_json, {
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
      participants: safeJsonParse<EmailAddress[]>(threadRow.participants_json, []),
      folder: threadRow.folder,
      isStarred: threadRow.is_starred === 1,
      hasAttachments: threadRow.has_attachments === 1,
      messageCount: threadRow.message_count,
      unreadCount: threadRow.unread_count,
      labels: labelRows.map((l) => ({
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

  app.patch('/threads/bulk', async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }
    const parsed = bulkThreadRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const { threadIds, action, labelId } = parsed.data;
    const placeholders = threadIds.map(() => '?').join(',');

    const tx = db.transaction(() => {
      switch (action) {
        case 'read':
          db.prepare(`UPDATE messages SET is_read = 1 WHERE thread_id IN (${placeholders})`).run(
            ...threadIds,
          );
          for (const tid of threadIds) recalculateThreadStats(db, tid);
          break;
        case 'unread':
          // Mark latest message in each thread as unread
          for (const tid of threadIds) {
            db.prepare(
              `UPDATE messages SET is_read = 0
               WHERE id = (SELECT id FROM messages WHERE thread_id = ? ORDER BY sent_at DESC LIMIT 1)`,
            ).run(tid);
            recalculateThreadStats(db, tid);
          }
          break;
        case 'star':
          db.prepare(
            `UPDATE threads SET is_starred = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id IN (${placeholders})`,
          ).run(...threadIds);
          break;
        case 'unstar':
          db.prepare(
            `UPDATE threads SET is_starred = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id IN (${placeholders})`,
          ).run(...threadIds);
          db.prepare(
            `UPDATE messages SET is_starred = 0 WHERE thread_id IN (${placeholders})`,
          ).run(...threadIds);
          break;
        case 'archive':
        case 'inbox':
        case 'trash':
        case 'spam':
          db.prepare(
            `UPDATE threads SET folder = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id IN (${placeholders})`,
          ).run(action, ...threadIds);
          break;
        case 'delete_forever': {
          const filesToDelete: string[] = [];
          const emlRows = db
            .prepare(
              `SELECT raw_eml_path FROM messages WHERE thread_id IN (${placeholders}) AND raw_eml_path IS NOT NULL`,
            )
            .all(...threadIds) as Array<{ raw_eml_path: string }>;
          const attRows = db
            .prepare(
              `SELECT a.storage_path FROM attachments a JOIN messages m ON m.id = a.message_id WHERE m.thread_id IN (${placeholders})`,
            )
            .all(...threadIds) as Array<{ storage_path: string }>;
          for (const r of emlRows) filesToDelete.push(r.raw_eml_path);
          for (const a of attRows) filesToDelete.push(a.storage_path);
          db.prepare(`DELETE FROM threads WHERE id IN (${placeholders})`).run(...threadIds);
          for (const rel of filesToDelete) safeUnlinkInside(dataDir, rel);
          break;
        }
        case 'add_label':
          if (labelId) {
            const lblRow = db
              .prepare(`SELECT id, business_id FROM labels WHERE id = ? LIMIT 1`)
              .get(labelId) as { id: string; business_id: string | null } | undefined;
            if (!lblRow) {
              throw new Error('LABEL_NOT_FOUND');
            }
            if (lblRow.business_id === null) {
              const stmt = db.prepare(
                `INSERT OR IGNORE INTO thread_labels (thread_id, label_id)
                 SELECT id, ? FROM threads WHERE id = ?`,
              );
              for (const tid of threadIds) stmt.run(labelId, tid);
            } else {
              // Enforce business isolation: business-scoped labels can only be applied to threads of that business
              const stmt = db.prepare(
                `INSERT OR IGNORE INTO thread_labels (thread_id, label_id)
                 SELECT id, ? FROM threads WHERE id = ? AND business_id = ?`,
              );
              for (const tid of threadIds) stmt.run(labelId, tid, lblRow.business_id);
            }
          }
          break;
        case 'remove_label':
          if (labelId) {
            db.prepare(
              `DELETE FROM thread_labels WHERE label_id = ? AND thread_id IN (${placeholders})`,
            ).run(labelId, ...threadIds);
          }
          break;
      }
    });

    try {
      tx();
    } catch (err) {
      if (err instanceof Error && err.message === 'LABEL_NOT_FOUND') {
        return c.json({ error: 'NOT_FOUND', message: 'Label not found' }, 404);
      }
      throw err;
    }
    return c.json({ ok: true, action, affectedCount: threadIds.length });
  });

  return app;
}
