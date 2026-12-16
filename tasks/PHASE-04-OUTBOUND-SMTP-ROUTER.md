# Phase 04 — Outbound Multi-Domain Router, Undo-Send Queue, DNS Checker & Full REST API

## Tujuan
Menyelesaikan seluruh fitur backend `apps/server`: pembuatan email keluar yang patuh standar anti-spam, routing multi-bisnis ke SMTP/Resend/Brevo, antrean Undo-Send 5 detik, DNS Health Checker live, dan seluruh endpoint REST API yang dibutuhkan Web UI.

## Daftar Pekerjaan
1. **RFC 5322 MIME Builder (`src/outbound/mime-builder.ts`):**
   * Gunakan `nodemailer/lib/mail-composer` untuk menghasilkan MIME mentah + struktur kirim:
     * `Message-ID: <${uuid}@${business.domain}>`
     * `From: "${identity.displayName}" <${identity.email}>`
     * `multipart/alternative` (selalu sertakan `text/plain` + `text/html`; generate fallback plain text dari HTML bila kosong).
     * Otomatis isi `In-Reply-To` dan `References` jika membalas pesan tertentu (`replyToMessageId`).
     * Lampirkan attachment dari disk.
2. **Provider Adapters (`src/outbound/providers/`):**
   * `smtp.ts`: Nodemailer transport mendukung port 465 (`secure: true`) dan 587 (`STARTTLS`), autentikasi user/pass, dan `verify()`.
   * `resend.ts`: Pengiriman via `POST https://api.resend.com/emails` (mendukung attachments base64 & custom headers `In-Reply-To`, `References`, `Message-ID`).
   * `brevo.ts`: Pengiriman via `POST https://api.brevo.com/v3/smtp/email`.
   * `router.ts`: Dekripsi kredensial dari `outbound_providers` via `vault.ts` dan dispatch ke adapter sesuai `provider_type`.
3. **Undo-Send & Retry Queue (`src/outbound/send-queue.ts`):**
   * `enqueueSend()`: insert ke `outbound_queue` dengan `status = 'scheduled'` dan `scheduled_at = now + 5000ms` (atau `now` jika `immediate: true`).
   * `undoSend(queueId)`: jika status masih `scheduled`, ubah ke `cancelled` dan kembalikan draft.
   * Worker loop tiap 1 detik: ambil item `scheduled` yang jatuh tempo → kirim via `router.ts` → jika sukses, simpan raw `.eml` ke Maildir lokal, insert pesan `direction='outbound'` ke `messages` & `threads`, hapus draft terkait, broadcast SSE `send:completed`. Jika error jaringan sementara, jadwalkan retry dengan exponential backoff (30s, 2m, 10m, 30m) hingga `max_attempts = 5`.
4. **DNS Health Checker (`src/dns/checker.ts`):**
   * Implementasi cek live `MX`, `SPF` (validasi tepat 1 record `v=spf1`), `DMARC`, dan `DKIM` via `dns/promises` dengan skor 0–100 dan pesan rekomendasi actionable.
5. **Seluruh REST API Routes (`src/routes/`):**
   * `businesses.ts` & `identities.ts` (termasuk `PUT /api/businesses/:id/provider` & `/provider/test`).
   * `threads.ts` (filtering Unified vs Business, Folder, Label, FTS5 + Gmail operators, cursor pagination, bulk actions).
   * `messages.ts` (`GET /api/messages/:id/original`, `GET /api/attachments/:id/download`).
   * `drafts.ts` (CRUD + multipart attachment upload + `POST /api/send` + `POST /api/send/:queueId/undo`).
   * `labels.ts` & `contacts.ts` & `dns.ts`.

## Verification Gate (Wajib Lulus)
- [ ] `pnpm --filter @multibiz/server typecheck` lolos 100%.
- [ ] Unit & Integration tests (`vitest`):
  - [ ] `mime-builder.test.ts`: output memiliki `Message-ID` domain pengirim, `In-Reply-To`, `References`, dan kedua bagian `text/plain` + `text/html`.
  - [ ] `send-queue.test.ts`: Undo dalam jendela 5 detik membatalkan pengiriman; pengiriman sukses masuk ke folder `sent` / thread yang ada; error sementara memicu retry.
  - [ ] `api.test.ts`: test end-to-end CRUD business → identity → encrypted provider → list/search threads → bulk archive/star/trash.
