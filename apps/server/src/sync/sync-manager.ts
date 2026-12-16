import type { SyncStatusDTO } from '@multibiz/shared';
import type { DbClient } from '../db/client.js';
import type { SseHub } from '../sse/hub.js';
import type { EdgeClient } from './edge-client.js';
import { ingestRawEmail } from './mime-ingest.js';

export interface SyncManagerOptions {
  db: DbClient;
  dataDir: string;
  edgeClient: EdgeClient;
  sseHub: SseHub;
  intervalMs: number;
  hybridMode: boolean;
}

export interface SyncRunResult {
  importedCount: number;
  ackedCount: number;
  skipped?: boolean;
  error?: string;
}

export class SyncManager {
  private readonly db: DbClient;
  private readonly dataDir: string;
  private readonly edgeClient: EdgeClient;
  private readonly sseHub: SseHub;
  private readonly intervalMs: number;
  private readonly hybridMode: boolean;

  private isSyncing = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(options: SyncManagerOptions) {
    this.db = options.db;
    this.dataDir = options.dataDir;
    this.edgeClient = options.edgeClient;
    this.sseHub = options.sseHub;
    this.intervalMs = options.intervalMs;
    this.hybridMode = options.hybridMode;
  }

  start(): void {
    if (this.timer) return;
    if (!this.edgeClient.isConfigured()) return;

    // Initial pull shortly after boot
    setTimeout(() => {
      void this.triggerPull();
    }, 1000);

    this.timer = setInterval(() => {
      void this.triggerPull();
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus(): SyncStatusDTO {
    const row = this.db
      .prepare(
        `SELECT last_sync_at, last_success_at, last_error, total_imported, pending_on_edge
         FROM sync_state WHERE id = 1`,
      )
      .get() as
      | {
          last_sync_at: string | null;
          last_success_at: string | null;
          last_error: string | null;
          total_imported: number;
          pending_on_edge: number;
        }
      | undefined;

    return {
      isSyncing: this.isSyncing,
      edgeConfigured: this.edgeClient.isConfigured(),
      mode: this.hybridMode ? 'hybrid' : 'pull',
      lastSyncAt: row?.last_sync_at ?? null,
      lastSuccessAt: row?.last_success_at ?? null,
      lastError: row?.last_error ?? null,
      pendingOnEdge: row?.pending_on_edge ?? 0,
      totalImported: row?.total_imported ?? 0,
    };
  }

  async triggerPull(): Promise<SyncRunResult> {
    if (!this.edgeClient.isConfigured()) {
      return { importedCount: 0, ackedCount: 0, skipped: true };
    }
    if (this.isSyncing) {
      return { importedCount: 0, ackedCount: 0, skipped: true };
    }

    this.isSyncing = true;
    const startedAt = new Date().toISOString();
    this.sseHub.broadcast('sync:started', { timestamp: startedAt });

    let importedCount = 0;
    let ackedCount = 0;

    try {
      const pending = await this.edgeClient.fetchPending(25);
      const ackIds: string[] = [];

      for (const item of pending.items) {
        // Idempotent shortcut if already stored locally
        const existing = this.db
          .prepare(`SELECT id FROM messages WHERE edge_id = ? LIMIT 1`)
          .get(item.edgeId) as { id: string } | undefined;

        if (existing) {
          ackIds.push(item.edgeId);
          continue;
        }

        const rawEml = await this.edgeClient.downloadRawEml(item.edgeId);
        const result = await ingestRawEmail({
          db: this.db,
          dataDir: this.dataDir,
          edgeId: item.edgeId,
          rawEml,
          envelopeFrom: item.envelopeFrom,
          envelopeTo: item.envelopeTo,
        });

        // Only ACK after raw .eml + SQLite transaction succeeded locally
        ackIds.push(item.edgeId);

        if (result.status === 'imported') {
          importedCount += 1;
          this.sseHub.broadcast('thread:new', {
            threadId: result.threadId,
            businessId: result.businessId,
            messageId: result.messageId,
          });
        }
      }

      if (ackIds.length > 0) {
        const ackRes = await this.edgeClient.ackEmails(ackIds);
        ackedCount = ackRes.purged.length;
      }

      const remainingPending = Math.max(0, pending.totalPending - ackIds.length);
      const nowIso = new Date().toISOString();

      this.db
        .prepare(
          `UPDATE sync_state
           SET last_sync_at = ?,
               last_success_at = ?,
               last_error = NULL,
               total_imported = total_imported + ?,
               pending_on_edge = ?
           WHERE id = 1`,
        )
        .run(nowIso, nowIso, importedCount, remainingPending);

      this.sseHub.broadcast('sync:completed', {
        importedCount,
        ackedCount,
        timestamp: nowIso,
      });

      return { importedCount, ackedCount };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Unknown sync error';
      const nowIso = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE sync_state
           SET last_sync_at = ?, last_error = ?
           WHERE id = 1`,
        )
        .run(nowIso, errMsg);
      return { importedCount, ackedCount, error: errMsg };
    } finally {
      this.isSyncing = false;
    }
  }
}
