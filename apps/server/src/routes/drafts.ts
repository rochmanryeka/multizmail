import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import {
  sendEmailRequestSchema,
  upsertDraftSchema,
  type AttachmentDTO,
  type DraftDTO,
  type EmailAddress,
} from '@multibiz/shared';
import type { DbClient } from '../db/client.js';
import type { OutboundSendQueue } from '../outbound/send-queue.js';
import { sanitizeFilename } from '../sync/mime-ingest.js';

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function createDraftAndSendRoutes(options: {
  db: DbClient;
  dataDir: string;
  sendQueue: OutboundSendQueue;
  maxOutboundAttachmentMb: number;
}): Hono {
  const app = new Hono();
  const { db, dataDir, sendQueue, maxOutboundAttachmentMb } = options;
  const maxBytes = maxOutboundAttachmentMb * 1024 * 1024;

  function loadDraftAttachments(draftId: string): AttachmentDTO[] {
    const rows = db
      .prepare(`SELECT id, filename, mime_type, size_bytes, content_id, is_inline FROM attachments WHERE draft_id = ?`)
      .all(draftId) as Array<{
      id: string;
      filename: string;
      mime_type: string;
      size_bytes: number;
      content_id: string | null;
      is_inline: number;
    }>;

    return rows.map((a) => ({
      id: a.id,
      filename: a.filename,
      mimeType: a.mime_type,
      sizeBytes: a.size_bytes,
      contentId: a.content_id,
      isInline: a.is_inline === 1,
      downloadUrl: `/api/attachments/${a.id}/download`,
    }));
  }

  app.get('/drafts', (c) => {
    const businessId = c.req.query('businessId')?.trim();
    const rows = (
      businessId
        ? db
            .prepare(`SELECT * FROM drafts WHERE business_id = ? ORDER BY updated_at DESC`)
            .all(businessId)
        : db.prepare(`SELECT * FROM drafts ORDER BY updated_at DESC`).all()
    ) as Array<{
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
    }>;

    const items: DraftDTO[] = rows.map((d) => ({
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
      attachments: loadDraftAttachments(d.id),
      updatedAt: d.updated_at,
    }));

    return c.json({ items });
  });

  app.post('/drafts', async (c) => {
    const raw = await c.req.json();
    const parsed = upsertDraftSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const d = parsed.data;
    const id = `drf_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO drafts (
        id, business_id, identity_id, thread_id, reply_to_message_id,
        mode, to_json, cc_json, bcc_json, subject, body_html, body_text, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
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
    );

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

  app.patch('/drafts/:id', async (c) => {
    const id = c.req.param('id');
    const existing = db.prepare(`SELECT id FROM drafts WHERE id = ?`).get(id);
    if (!existing) return c.json({ error: 'NOT_FOUND' }, 404);

    const raw = await c.req.json();
    const parsed = upsertDraftSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    const d = parsed.data;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE drafts
       SET business_id = ?, identity_id = ?, thread_id = ?, reply_to_message_id = ?,
           mode = ?, to_json = ?, cc_json = ?, bcc_json = ?,
           subject = ?, body_html = ?, body_text = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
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
    );

    return c.json({ ok: true, id, updatedAt: now });
  });

  app.post('/drafts/:id/attachments', async (c) => {
    const draftId = c.req.param('id');
    const existing = db.prepare(`SELECT id FROM drafts WHERE id = ?`).get(draftId);
    if (!existing) return c.json({ error: 'NOT_FOUND' }, 404);

    const formData = await c.req.formData();
    const fileEntry = formData.get('file');
    if (!(fileEntry instanceof File)) {
      return c.json({ error: 'MISSING_FILE', message: 'Expected multipart field "file"' }, 400);
    }

    // Check cumulative size for draft attachments
    const currentTotal = db
      .prepare(`SELECT COALESCE(SUM(size_bytes), 0) AS total FROM attachments WHERE draft_id = ?`)
      .get(draftId) as { total: number };

    if (currentTotal.total + fileEntry.size > maxBytes) {
      return c.json(
        {
          error: 'PAYLOAD_TOO_LARGE',
          message: `Total attachment size exceeds ${maxOutboundAttachmentMb} MB limit`,
        },
        413,
      );
    }

    const attId = `att_${crypto.randomUUID()}`;
    const safeName = sanitizeFilename(fileEntry.name);
    const relPath = path.join('attachments', draftId, `${attId}_${safeName}`);
    const absPath = path.join(dataDir, relPath);

    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const buf = Buffer.from(await fileEntry.arrayBuffer());
    fs.writeFileSync(absPath, buf);

    db.prepare(
      `INSERT INTO attachments (
        id, message_id, draft_id, filename, mime_type, size_bytes, content_id, is_inline, storage_path
      ) VALUES (?, NULL, ?, ?, ?, ?, NULL, 0, ?)`,
    ).run(
      attId,
      draftId,
      safeName,
      fileEntry.type || 'application/octet-stream',
      buf.byteLength,
      relPath,
    );

    const dto: AttachmentDTO = {
      id: attId,
      filename: safeName,
      mimeType: fileEntry.type || 'application/octet-stream',
      sizeBytes: buf.byteLength,
      contentId: null,
      isInline: false,
      downloadUrl: `/api/attachments/${attId}/download`,
    };

    return c.json(dto, 201);
  });

  app.delete('/drafts/:id', (c) => {
    const id = c.req.param('id');
    const attRows = db
      .prepare(`SELECT storage_path FROM attachments WHERE draft_id = ?`)
      .all(id) as Array<{ storage_path: string }>;
    const res = db.prepare(`DELETE FROM drafts WHERE id = ?`).run(id);
    if (res.changes === 0) return c.json({ error: 'NOT_FOUND' }, 404);
    const resolvedBase = path.resolve(dataDir);
    for (const a of attRows) {
      const absPath = path.resolve(dataDir, a.storage_path);
      if (absPath.startsWith(resolvedBase + path.sep)) {
        try {
          fs.rmSync(absPath, { force: true });
        } catch {
          // ignore missing file
        }
      }
    }
    return c.json({ ok: true, deletedId: id });
  });

  // --- Send & Undo-Send ---

  app.post('/send', async (c) => {
    const raw = await c.req.json();
    const parsed = sendEmailRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: 'VALIDATION_ERROR', details: parsed.error.flatten() }, 400);
    }

    try {
      const response = sendQueue.enqueueSend(parsed.data);
      return c.json(response, 202);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to enqueue email';
      return c.json({ error: 'BAD_REQUEST', message: msg }, 400);
    }
  });

  app.post('/send/:queueId/undo', (c) => {
    const queueId = c.req.param('queueId');
    const result = sendQueue.undoSend(queueId);
    if (!result.cancelled) {
      return c.json(
        { ok: false, error: 'UNDO_EXPIRED', message: 'Email has already been sent or cancelled' },
        409,
      );
    }
    return c.json({ ok: true, ...result });
  });

  return app;
}
