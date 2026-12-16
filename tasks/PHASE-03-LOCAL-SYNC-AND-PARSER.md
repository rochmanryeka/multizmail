# Phase 03 — Local Sync Engine, MIME Ingest, Thread Resolver & SSE Hub

## Tujuan
Membangun mesin sinkronisasi di `apps/server` yang menarik email dari Cloudflare Edge (atau terpicu oleh Hybrid Push Tunnel), mem-parsing MIME secara lokal, menyimpan file `.eml` & lampiran ke disk, menyusun *conversation threads* bergaya Gmail, melakukan `ACK` penghapusan cache Cloudflare, dan memancarkan event real-time (SSE) ke UI.

## Daftar Pekerjaan
1. **Edge HTTP Client (`src/sync/edge-client.ts`):**
   * Method: `checkHealth()`, `fetchPending(limit)`, `downloadRawEml(edgeId)`, `ackEmails(edgeIds)`.
   * Gunakan timeout wajar (15s untuk metadata, 60s untuk download lampiran besar).
2. **Thread Resolver (`src/sync/thread-resolver.ts`):**
   * Implementasi algoritma di `docs/05-SYNC-ENGINE-AND-TUNNEL.md` Bagian 4:
     1. Match `In-Reply-To` dalam `business_id` yang sama.
     2. Match `References` (reverse order).
     3. Match `normalized_subject` (strip `Re:/Fwd:/Fw:/Bls:`) dalam 14 hari terakhir dengan minimal 1 peserta sama.
     4. Buat thread baru jika tidak cocok.
   * Helper `recalculateThreadStats(db, threadId)` untuk menjaga akurasi `message_count`, `unread_count`, `has_attachments`, `snippet`, `participants_json`, `last_message_at`.
   * Otomatis kembalikan folder `archive` → `inbox` saat pesan inbound baru tiba.
3. **MIME Ingest Pipeline (`src/sync/mime-ingest.ts`):**
   * Parse buffer `.eml` menggunakan `postal-mime`.
   * Ekstrak header `Authentication-Results` menjadi struktur `AuthResults` (`spf`, `dkim`, `dmarc`).
   * Tentukan `business_id` dari domain penerima (`envelope_to` atau header `To`/`Delivered-To`); fallback ke sistem `unassigned` jika domain belum terdaftar.
   * Tentukan `identity_id` jika alamat tujuan cocok dengan salah satu record di tabel `identities`.
   * Tulis file `.eml` atomik (`.tmp` → `rename`) ke `${DATA_DIR}/maildir/${bizSlug}/${YYYY}/${MM}/${edgeId}.eml`.
   * Sanitasi nama file lampiran dan simpan ke `${DATA_DIR}/attachments/${messageId}/${attachmentId}_${safeName}`.
   * Commit seluruh insert/update dalam satu transaksi SQLite, sekaligus upsert pengirim ke tabel `contacts`.
4. **Sync Manager (`src/sync/sync-manager.ts`):**
   * Mutex `isSyncing` mencegah race condition antara interval polling, tombol manual UI, dan webhook push.
   * Loop `pending` → ingest lokal → kumpulkan `ackIds` yang berhasil → panggil `ackEmails(ackIds)` → update `sync_state` → broadcast SSE.
5. **Hybrid Push Webhook Route (`src/routes/sync.ts`) & SSE Hub (`src/sse/hub.ts`):**
   * `POST /api/webhooks/edge-push` dengan validasi HMAC-SHA256 & anti-replay timestamp 5 menit.
   * `GET /api/events` (SSE) dengan keep-alive ping tiap 25 detik.
   * `GET /api/sync/status` & `POST /api/sync/trigger`.

## Verification Gate (Wajib Lulus)
- [ ] Integration tests (`vitest`) menggunakan fixture `.eml` nyata:
  - [ ] Email inbound dengan HTML, plain text, dan 1 attachment sukses tersimpan di Maildir, folder attachments, dan tabel `messages` + `attachments`.
  - [ ] Re-ingest `edge_id` yang sama bersikap **idempotent** (tidak membuat duplikat pesan atau menaikkan `message_count`).
  - [ ] Email balasan dengan header `In-Reply-To` otomatis masuk ke `thread_id` yang sama dan meng-unarchive thread dari `archive` ke `inbox`.
  - [ ] Header `Authentication-Results: mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass` ter-parse akurat.
  - [ ] Endpoint `/api/webhooks/edge-push` menolak signature invalid (`401`) dan timestamp kadaluarsa (`401`), serta menerima signature valid (`202`).
