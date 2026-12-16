import type { StorageMode } from '@multibiz/shared';

export interface Env {
  EDGE_DB: D1Database;
  MAIL_BUCKET?: R2Bucket;
  STORAGE_MODE?: StorageMode;
  EDGE_SYNC_TOKEN: string;
  EDGE_WEBHOOK_SECRET?: string;
  TUNNEL_WEBHOOK_URL?: string;
}

export interface EdgeQueueRow {
  edge_id: string;
  recipient_domain: string;
  envelope_from: string;
  envelope_to: string;
  subject_preview: string;
  rfc_message_id: string | null;
  size_bytes: number;
  storage_mode: StorageMode;
  r2_key: string | null;
  status: 'pending' | 'acked';
  push_attempts: number;
  last_push_error: string | null;
  created_at: string;
}

export interface IncomingEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize?: number;
  setReject(reason: string): void;
}
