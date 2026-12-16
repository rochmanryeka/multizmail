# Phase 01 — Monorepo Scaffold, Shared Contracts, SQLite DB & Crypto Vault

## Tujuan
Menyiapkan pondasi monorepo TypeScript yang bersih, library kontrak bersama (`packages/shared`), koneksi Local SQLite dengan WAL + FTS5, serta modul enkripsi AES-256-GCM untuk kredensial SMTP/API bisnis.

## Daftar Pekerjaan
1. **Inisialisasi Monorepo Root:**
   * Buat `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore` (wajib mengabaikan `.env`, `data/`, `node_modules/`, `dist/`, `.wrangler/`).
   * Tambahkan root scripts: `dev`, `build`, `typecheck`, `test`.
2. **Buat `packages/shared`:**
   * Salin tipe dari `schemas/api-types.ts` ke `packages/shared/src/types.ts`.
   * Buat `packages/shared/src/schemas.ts` menggunakan `zod` untuk validasi input (create/update business, identity, provider, send email, bulk thread action).
   * Buat `packages/shared/src/search-query.ts`: parser query pencarian gaya Gmail (`from:`, `to:`, `biz:`, `has:attachment`, `is:unread`, `is:starred`, `in:inbox|sent|archive|trash|spam`, plus `freeText`).
3. **Buat Fondasi `apps/server`:**
   * `src/config.ts`: validasi `.env` via Zod (`PORT=4310`, `HOST=127.0.0.1`, `DATA_DIR=./data`, `APP_MASTER_KEY`, `EDGE_WORKER_URL`, `EDGE_SYNC_TOKEN`, `EDGE_WEBHOOK_SECRET`, `SYNC_INTERVAL_MS=45000`).
   * `src/db/client.ts`: inisialisasi `better-sqlite3`, aktifkan `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`, jalankan migrasi dari `schemas/local-sqlite.sql`, dan seed bisnis sistem `unassigned` (`is_system = 1`).
   * `src/crypto/vault.ts`: fungsi `encryptJson(obj, masterKeyHex)` dan `decryptJson(encrypted, iv, authTag, masterKeyHex)` menggunakan `aes-256-gcm` dengan IV acak 12-byte.
4. **Buat `PROGRESS.md`** di root proyek.

## Verification Gate (Wajib Lulus)
- [ ] `pnpm install` selesai tanpa error.
- [ ] `pnpm typecheck` lolos 100% di semua workspace.
- [ ] Unit test (`vitest`):
  - [ ] `search-query.test.ts`: memverifikasi parsing `from:budi@x.com biz:zavi has:attachment is:unread invoice` menghasilkan struktur token yang akurat.
  - [ ] `vault.test.ts`: encrypt → decrypt mengembalikan objek identik; tampering `authTag` atau `iv` melempar error.
  - [ ] `db.test.ts`: migrasi berjalan di `:memory:` SQLite, insert ke `messages` otomatis terindeks dan dapat dicari via `messages_fts`.
