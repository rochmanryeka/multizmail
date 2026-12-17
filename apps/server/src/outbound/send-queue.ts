import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SendEmailRequest, SendEmailResponse } from '@multibiz/shared';
import type { DbClient } from '../db/client.js';
import type { SseHub } from '../sse/hub.js';
import {
  recalculateThreadStats,
  resolveOrCreateThread,
} from '../sync/thread-resolver.js';
import { buildOutboundEmail, type OutboundAttachmentInput } from './mime-builder.js';
import type { OutboundRouter } from './router.js';

export const DEFAULT_UNDO_WINDOW_MS = 5_000;
const RETRY_BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000];

export interface SendQueueOptions {
  db: DbClient;
  dataDir: string;
  router: OutboundRouter;
  sseHub: SseHub;
  undoWindowMs?: number;
}

function isPathInsideBase(baseDir: string, targetPath: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  return resolvedTarget === resolvedBase || resolvedTarget.startsWith(resolvedBase + path.sep);
}

export class OutboundSendQueue {
  private readonly db: DbClient;
  private readonly dataDir: string;
  private readonly router: OutboundRouter;
  private readonly sseHub: SseHub;
  private readonly undoWindowMs: number;
  private timer: NodeJS.Timeout | null = null;
  private isProcessing = false;

  constructor(options: SendQueueOptions) {
    this.db = options.db;
    this.dataDir = options.dataDir;
    this.router = options.router;
    this.sseHub = options.sseHub;
    this.undoWindowMs = options.undoWindowMs ?? DEFAULT_UNDO_WINDOW_MS;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.processDueItems();
    }, 1000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  enqueueSend(req: SendEmailRequest): SendEmailResponse {
    // Verify business & identity exist and belong together
    const identity = this.db
      .prepare(
        `SELECT i.id, i.business_id, i.email, i.display_name, i.reply_to
         FROM identities i
         WHERE i.id = ? AND i.business_id = ?`,
      )
      .get(req.identityId, req.businessId) as
      | {
          id: string;
          business_id: string;
          email: string;
          display_name: string;
          reply_to: string | null;
        }
      | undefined;

    if (!identity) {
      throw new Error('Selected identity does not belong to the specified business');
    }

    const queueId = `out_${crypto.randomUUID()}`;
    const delayMs = req.immediate ? 0 : this.undoWindowMs;
    const sendAt = new Date(Date.now() + delayMs).toISOString();

    this.db
      .prepare(
        `INSERT INTO outbound_queue (
          id, business_id, identity_id, draft_id, thread_id,
          payload_json, status, attempts, max_attempts, scheduled_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'scheduled', 0, 5, ?)`,
      )
      .run(
        queueId,
        req.businessId,
        req.identityId,
        req.draftId ?? null,
        req.threadId ?? null,
        JSON.stringify(req),
        sendAt,
      );

    return {
      queueId,
      status: 'scheduled',
      sendAt,
      undoWindowMs: delayMs,
    };
  }

  undoSend(queueId: string): { cancelled: boolean; draftId: string | null; payload?: SendEmailRequest } {
    const row = this.db
      .prepare(
        `SELECT id, status, draft_id, payload_json
         FROM outbound_queue
         WHERE id = ?`,
      )
      .get(queueId) as
      | { id: string; status: string; draft_id: string | null; payload_json: string }
      | undefined;

    if (!row || row.status !== 'scheduled') {
      return { cancelled: false, draftId: row?.draft_id ?? null };
    }

    const updated = this.db
      .prepare(
        `UPDATE outbound_queue
         SET status = 'cancelled', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND status = 'scheduled'`,
      )
      .run(queueId);

    if (updated.changes === 0) {
      return { cancelled: false, draftId: row.draft_id };
    }

    const payload = JSON.parse(row.payload_json) as SendEmailRequest;
    return {
      cancelled: true,
      draftId: row.draft_id,
      payload,
    };
  }

  async processDueItems(nowIso: string = new Date().toISOString()): Promise<number> {
    if (this.isProcessing) return 0;
    this.isProcessing = true;

    let processed = 0;
    try {
      const dueRows = this.db
        .prepare(
          `SELECT id, business_id, identity_id, draft_id, thread_id, payload_json, attempts, max_attempts
           FROM outbound_queue
           WHERE status = 'scheduled' AND scheduled_at <= ?
           ORDER BY scheduled_at ASC
           LIMIT 10`,
        )
        .all(nowIso) as Array<{
        id: string;
        business_id: string;
        identity_id: string;
        draft_id: string | null;
        thread_id: string | null;
        payload_json: string;
        attempts: number;
        max_attempts: number;
      }>;

      for (const row of dueRows) {
        // Atomically claim item
        const claim = this.db
          .prepare(
            `UPDATE outbound_queue
             SET status = 'sending', attempts = attempts + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id = ? AND status = 'scheduled'`,
          )
          .run(row.id);

        if (claim.changes === 0) continue;
        processed += 1;

        try {
          const payload = JSON.parse(row.payload_json) as SendEmailRequest;
          const resultThreadId = await this.dispatchItem(row.id, payload);

          this.db
            .prepare(
              `UPDATE outbound_queue
               SET status = 'sent', last_error = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
               WHERE id = ?`,
            )
            .run(row.id);

          this.sseHub.broadcast('send:completed', {
            queueId: row.id,
            threadId: resultThreadId,
            businessId: row.business_id,
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'Unknown send error';
          const nextAttempt = row.attempts + 1;
          if (nextAttempt >= row.max_attempts) {
            this.db
              .prepare(
                `UPDATE outbound_queue
                 SET status = 'failed', last_error = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = ?`,
              )
              .run(errMsg, row.id);

            this.sseHub.broadcast('send:failed', {
              queueId: row.id,
              businessId: row.business_id,
              error: errMsg,
            });
          } else {
            const backoffMs =
              RETRY_BACKOFF_MS[Math.min(nextAttempt - 1, RETRY_BACKOFF_MS.length - 1)] ??
              600_000;
            const retryAt = new Date(Date.now() + backoffMs).toISOString();
            this.db
              .prepare(
                `UPDATE outbound_queue
                 SET status = 'scheduled', scheduled_at = ?, last_error = ?,
                     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = ?`,
              )
              .run(retryAt, errMsg, row.id);
          }
        }
      }
    } finally {
      this.isProcessing = false;
    }

    return processed;
  }

  private async dispatchItem(queueId: string, req: SendEmailRequest): Promise<string> {
    const biz = this.db
      .prepare(`SELECT id, slug, domain FROM businesses WHERE id = ?`)
      .get(req.businessId) as { id: string; slug: string; domain: string } | undefined;

    if (!biz) {
      throw new Error('Business not found');
    }

    const identity = this.db
      .prepare(
        `SELECT id, email, display_name, reply_to
         FROM identities WHERE id = ? AND business_id = ?`,
      )
      .get(req.identityId, req.businessId) as
      | { id: string; email: string; display_name: string; reply_to: string | null }
      | undefined;

    if (!identity) {
      throw new Error('Identity not found');
    }

    // Resolve threading headers strictly within the same business
    let inReplyTo: string | null = null;
    let references: string[] = [];

    if (req.replyToMessageId) {
      const parent = this.db
        .prepare(
          `SELECT rfc_message_id, references_json, thread_id
           FROM messages WHERE id = ? AND business_id = ?`,
        )
        .get(req.replyToMessageId, req.businessId) as
        | { rfc_message_id: string | null; references_json: string; thread_id: string }
        | undefined;

      if (parent) {
        inReplyTo = parent.rfc_message_id;
        try {
          references = JSON.parse(parent.references_json) as string[];
        } catch {
          references = [];
        }
        if (parent.rfc_message_id && !references.includes(parent.rfc_message_id)) {
          references.push(parent.rfc_message_id);
        }
      }
    }

    // Load attachments strictly from unattached drafts belonging to this business (prevents IDOR & path traversal)
    const attachmentIds = req.attachmentIds ?? [];
    const attachmentInputs: OutboundAttachmentInput[] = [];
    if (attachmentIds.length > 0) {
      const placeholders = attachmentIds.map(() => '?').join(',');
      const attRows = (
        req.draftId
          ? this.db
              .prepare(
                `SELECT a.id, a.filename, a.mime_type, a.storage_path
                 FROM attachments a
                 JOIN drafts d ON d.id = a.draft_id
                 WHERE a.message_id IS NULL AND a.draft_id = ? AND d.business_id = ? AND a.id IN (${placeholders})`,
              )
              .all(req.draftId, req.businessId, ...attachmentIds)
          : this.db
              .prepare(
                `SELECT a.id, a.filename, a.mime_type, a.storage_path
                 FROM attachments a
                 JOIN drafts d ON d.id = a.draft_id
                 WHERE a.message_id IS NULL AND d.business_id = ? AND a.id IN (${placeholders})`,
              )
              .all(req.businessId, ...attachmentIds)
      ) as Array<{
        id: string;
        filename: string;
        mime_type: string;
        storage_path: string;
      }>;

      if (attRows.length !== attachmentIds.length) {
        throw new Error('One or more attachments do not belong to this business draft');
      }

      for (const a of attRows) {
        const absPath = path.resolve(this.dataDir, a.storage_path);
        if (isPathInsideBase(this.dataDir, absPath) && fs.existsSync(absPath)) {
          attachmentInputs.push({
            id: a.id,
            filename: a.filename,
            mimeType: a.mime_type,
            absPath,
          });
        }
      }
    }

    const built = await buildOutboundEmail({
      senderDomain: biz.domain,
      from: { name: identity.display_name, address: identity.email },
      replyTo: identity.reply_to,
      to: req.to,
      cc: req.cc,
      bcc: req.bcc,
      subject: req.subject,
      bodyHtml: req.bodyHtml,
      bodyText: req.bodyText,
      inReplyTo,
      references,
      attachments: attachmentInputs,
    });

    // Send via business's configured provider
    const sendResult = await this.router.sendForBusiness(req.businessId, built);

    this.db
      .prepare(`UPDATE outbound_queue SET provider_message_id = ? WHERE id = ?`)
      .run(sendResult.providerMessageId, queueId);

    // Save raw .eml locally in Maildir
    const year = built.sentAt.slice(0, 4);
    const month = built.sentAt.slice(5, 7);
    const messageId = `msg_${crypto.randomUUID()}`;
    const relEmlPath = path.join('maildir', biz.slug, year, month, `${messageId}.eml`);
    const absEmlPath = path.join(this.dataDir, relEmlPath);
    fs.mkdirSync(path.dirname(absEmlPath), { recursive: true });
    fs.writeFileSync(absEmlPath, built.rawEml);

    const snippet = built.text.replace(/\s+/g, ' ').trim().slice(0, 180);

    const tx = this.db.transaction((): string => {
      let threadId = req.threadId ?? null;
      if (threadId) {
        const exists = this.db
          .prepare(`SELECT id FROM threads WHERE id = ? AND business_id = ?`)
          .get(threadId, req.businessId) as { id: string } | undefined;
        if (!exists) threadId = null;
      }

      if (!threadId) {
        const resolved = resolveOrCreateThread(this.db, {
          businessId: req.businessId,
          businessDomain: biz.domain,
          subject: built.subject,
          inReplyTo: built.inReplyTo ?? null,
          references: built.references,
          participantAddresses: [
            identity.email,
            ...built.to.map((r) => r.address),
            ...built.cc.map((r) => r.address),
          ],
          direction: 'outbound',
          sentAt: built.sentAt,
          snippet,
        });
        threadId = resolved.threadId;
      }

      this.db
        .prepare(
          `INSERT INTO messages (
            id, thread_id, business_id, identity_id, edge_id, direction,
            rfc_message_id, in_reply_to, references_json,
            from_name, from_address, to_json, cc_json, bcc_json, reply_to_json,
            subject, snippet, body_text, body_html,
            has_attachments, is_read, is_starred,
            auth_results_json, headers_json, raw_eml_path, sent_at
          ) VALUES (
            ?, ?, ?, ?, NULL, 'outbound',
            ?, ?, ?,
            ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, 1, 0,
            '{}', '{}', ?, ?
          )`,
        )
        .run(
          messageId,
          threadId,
          req.businessId,
          identity.id,
          built.messageId,
          built.inReplyTo ?? null,
          JSON.stringify(built.references),
          identity.display_name,
          identity.email,
          JSON.stringify(built.to),
          JSON.stringify(built.cc),
          JSON.stringify(built.bcc),
          identity.reply_to ? JSON.stringify([{ address: identity.reply_to }]) : '[]',
          built.subject,
          snippet,
          built.text,
          built.html,
          attachmentInputs.length > 0 ? 1 : 0,
          relEmlPath,
          built.sentAt,
        );

      // Re-associate verified draft attachments to the sent message
      if (attachmentInputs.length > 0) {
        const updateAtt = this.db.prepare(
          `UPDATE attachments SET message_id = ?, draft_id = NULL WHERE id = ? AND message_id IS NULL`,
        );
        for (const att of attachmentInputs) {
          updateAtt.run(messageId, att.id);
        }
      }

      // Delete draft if sent from a draft belonging to this business
      if (req.draftId) {
        this.db
          .prepare(`DELETE FROM drafts WHERE id = ? AND business_id = ?`)
          .run(req.draftId, req.businessId);
      }

      // Harvest outbound recipients into contacts
      const upsertContact = this.db.prepare(
        `INSERT INTO contacts (id, business_id, email, name, interaction_count, last_interacted_at)
         VALUES (?, ?, ?, ?, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(business_id, email) DO UPDATE SET
           name = CASE WHEN excluded.name != '' THEN excluded.name ELSE contacts.name END,
           interaction_count = contacts.interaction_count + 1,
           last_interacted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      );
      for (const recipient of [...built.to, ...built.cc, ...built.bcc]) {
        upsertContact.run(
          `cnt_${crypto.randomUUID()}`,
          req.businessId,
          recipient.address.toLowerCase(),
          recipient.name ?? '',
        );
      }

      recalculateThreadStats(this.db, threadId);
      return threadId;
    });

    return tx();
  }
}
