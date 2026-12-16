# Phase 06 — Security Hardening, E2E Verification & Production Ops

## Tujuan
Memastikan aplikasi siap dipakai harian di laptop dengan keamanan ketat, mode produksi single-process yang ringan, skrip backup, dan panduan deployment Cloudflare yang jelas.

## Daftar Pekerjaan
1. **Single-Process Production Mode (`apps/server`):**
   * Tambahkan static file serving di `apps/server` agar ketika `NODE_ENV=production` (atau `apps/web/dist` tersedia), seluruh WebApp bisa diakses langsung di `http://127.0.0.1:4310` tanpa perlu menjalankan Vite dev server.
2. **Security Audit & Hardening:**
   * Pastikan semua response `/api/*` memiliki security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`).
   * Pastikan tidak ada kredensial/secret yang tercetak di console log atau dikembalikan di response API.
   * Uji path traversal pada upload & download attachment (`../../etc/passwd` harus ditolak / disanitasi).
   * Uji sanitasi HTML dengan payload XSS umum (`<img src=x onerror=alert(1)>`, `<svg onload=alert(1)>`, `<a href="javascript:alert(1)">`).
3. **End-to-End Integration Suite:**
   * Buat test E2E yang mensimulasikan siklus lengkap:
     1. Seed 2 bisnis (`bisnisA.com` & `bisnisB.com`).
     2. Mock Edge Worker endpoint dengan 2 email masuk (termasuk 1 email reply ber-thread dan 1 attachment).
     3. Trigger `POST /api/sync/trigger` → verifikasi masuk SQLite + Maildir + FTS5 + `POST /api/edge/ack` terpanggil.
     4. Kirim balasan via `POST /api/send` (mock SMTP/Resend transport) → uji Undo-Send, lalu kirim ulang dan verifikasi pesan outbound tersimpan di thread yang benar dengan `In-Reply-To` valid.
4. **Operational Scripts & Final Docs:**
   * Buat `scripts/backup.sh` (dan versi PowerShell `scripts/backup.ps1` untuk Windows) yang melakukan SQLite online `.backup` + arsip `./data/maildir` dan `./data/attachments` ke file `.zip`/`.tar.gz` bertanggal.
   * Perbarui root `README.md` aplikasi dengan panduan langkah demi langkah: Deploy Edge Worker (`wrangler deploy`), Setup Cloudflare Email Routing untuk multi-domain, Setup SMTP Relay & DNS, dan Menjalankan Aplikasi Lokal (+ opsional `cloudflared` tunnel).

## Verification Gate (Wajib Lulus)
- [ ] `pnpm typecheck` lolos 100% di seluruh workspace.
- [ ] `pnpm test` lulus 100% (unit + integration + security tests).
- [ ] `pnpm build` sukses untuk `shared`, `edge-worker`, `server`, dan `web`.
- [ ] `PROGRESS.md` menandai semua 6 fase selesai `[x]`.
