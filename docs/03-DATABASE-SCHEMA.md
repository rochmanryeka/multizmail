# 03 — Database Schema Specification

Sistem menggunakan dua database SQLite yang terpisah perannya:
1. **Cloudflare D1 (`schemas/cloudflare-d1.sql`):** Antrean sementara (*transient edge queue*) untuk menampung email masuk saat laptop mati/offline.
2. **Local SQLite (`schemas/local-sqlite.sql`):** Penyimpanan permanen utama di perangkat lokal dengan mode **WAL** (`PRAGMA journal_mode = WAL;`), `foreign_keys = ON`, dan **FTS5** untuk pencarian instan.

---

## 1. Cloudflare D1 (Edge Queue)
File siap eksekusi: `schemas/cloudflare-d1.sql`

* **`edge_queue`**: Menyimpan envelope email masuk (`edge_id`, `recipient_domain`, `envelope_from`, `envelope_to`, `subject_preview`, `rfc_message_id`, `size_bytes`, `storage_mode`, `r2_key`, `status`, `push_attempts`, `created_at`).
* **`edge_raw_chunks`**: Hanya terisi saat `STORAGE_MODE = 'd1_only'`. Memecah raw `.eml` menjadi potongan base64 maksimal 500 KB per baris agar tidak pernah menabrak batas ukuran row D1 (1 MB). Di-`ON DELETE CASCADE` dari `edge_queue`.

---

## 2. Local SQLite (Permanent Mailstore)
File siap eksekusi: `schemas/local-sqlite.sql`

### Kelompok Tabel & Relasi

| Tabel | Peran Utama |
| :--- | :--- |
| `businesses` | Daftar bisnis & domain (`bisnisA.com`, `bisnisB.id`), warna badge, status aktif |
| `identities` | Alamat pengirim/penerima per bisnis (`founder@`, `sales@`), nama tampilan, signature HTML/Text |
| `outbound_providers` | Konfigurasi SMTP/API relay per bisnis dengan `encrypted_config` (AES-256-GCM) |
| `threads` | Agregat percakapan gaya Gmail (`business_id`, `subject`, `snippet`, `last_message_at`, `message_count`, `unread_count`, `is_starred`, `folder`) |
| `messages` | Pesan individual (inbound & outbound), menyimpan header RFC 5322 (`rfc_message_id`, `in_reply_to`, `references_json`), `auth_results_json` (SPF/DKIM/DMARC), `body_text`, `body_html`, dan path file mentah `raw_eml_path` |
| `attachments` | Metadata lampiran (filename, mime_type, size_bytes, content_id untuk inline image, `storage_path`) |
| `labels` & `thread_labels` | Label kustom per bisnis atau global (`VIP`, `Invoice`, `Follow-Up`) |
| `drafts` | Penyimpanan auto-save composer & balasan tertunda |
| `outbound_queue` | Antrean pengiriman dengan dukungan **5 detik Undo-Send** (`scheduled_at`) dan **retry backoff** jika koneksi internet terputus |
| `contacts` | Buku alamat otomatis (*auto-harvested* dari email masuk & keluar) untuk autocomplete composer |
| `sync_state` | Status sinkronisasi terakhir, cursor/timestamp, statistik sukses/gagal |
| `messages_fts` | Virtual table **FTS5** (`subject`, `body_text`, `from_address`, `from_name`, `to_addresses`, `attachment_names`) yang di-sinkronkan otomatis via trigger |

---

## 3. Aturan Folder & Status Thread (Gaya Gmail)

Setiap thread memiliki kolom `folder` utama:
* `inbox` — Email masuk aktif (default saat ada pesan inbound baru; otomatis kembali ke `inbox` jika thread yang di-`archive` mendapat balasan baru!).
* `archive` — Diarsipkan dari inbox, tetap tampil di "All Mail" dan hasil pencarian.
* `sent` — Thread yang hanya berisi pesan keluar dan belum ada balasan masuk.
* `spam` — Ditandai spam oleh pengguna atau header spam.
* `trash` — Dihapus sementara (bisa di-restore atau *Empty Trash* permanen).

Status tambahan pada `threads`:
* `is_starred` (`0 | 1`)
* `unread_count` (`INTEGER >= 0`) — dihitung akurat dari pesan di dalam thread.
* `has_attachments` (`0 | 1`)
* `snoozed_until` (`TEXT NULL`, ISO-8601) — opsional untuk fitur Snooze.
