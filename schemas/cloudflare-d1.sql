-- Cloudflare D1 Schema: Transient Edge Inbound Queue
-- Run with: wrangler d1 migrations apply multibiz-edge-queue --remote

CREATE TABLE IF NOT EXISTS edge_queue (
  edge_id TEXT PRIMARY KEY,
  recipient_domain TEXT NOT NULL,
  envelope_from TEXT NOT NULL,
  envelope_to TEXT NOT NULL,
  subject_preview TEXT NOT NULL DEFAULT '',
  rfc_message_id TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  storage_mode TEXT NOT NULL CHECK (storage_mode IN ('r2', 'd1_only')),
  r2_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'acked')),
  push_attempts INTEGER NOT NULL DEFAULT 0,
  last_push_error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_edge_queue_status_created
  ON edge_queue (status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_edge_queue_domain
  ON edge_queue (recipient_domain);

-- Used only when STORAGE_MODE = 'd1_only' (no R2 / no credit card required)
-- Stores raw RFC 5322 email split into <=500KB base64 chunks to stay safely below D1 1MB row limit
CREATE TABLE IF NOT EXISTS edge_raw_chunks (
  edge_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  data_base64 TEXT NOT NULL,
  PRIMARY KEY (edge_id, chunk_index),
  FOREIGN KEY (edge_id) REFERENCES edge_queue(edge_id) ON DELETE CASCADE
);
