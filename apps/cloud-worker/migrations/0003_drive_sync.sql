-- Google Drive Archive Sync configuration (AES-256-GCM encrypted) & per-message sync log

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  encrypted_value TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS drive_sync_log (
  message_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('synced', 'failed')),
  drive_folder_url TEXT,
  drive_eml_file_id TEXT,
  error_message TEXT,
  synced_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_drive_sync_status ON drive_sync_log (status, synced_at DESC);
