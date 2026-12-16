# Phase 02 — Cloudflare Edge Email Worker (Inbound + D1/R2 Cache + Hybrid Push)

## Tujuan
Membangun satu Cloudflare Worker (`apps/edge-worker`) yang bisa menerima email untuk **banyak domain bisnis sekaligus**, menyimpannya dengan aman di bawah batas CPU 10 ms Free Tier, menyediakan API Pull terproteksi Bearer Token, dan mengirim webhook ping opsional ke Cloudflare Tunnel lokal.

## Daftar Pekerjaan
1. **Konfigurasi Worker (`apps/edge-worker`):**
   * Buat `package.json` (`wrangler`, `@cloudflare/workers-types`, `vitest`) dan `wrangler.toml` (berdasarkan `templates/wrangler.toml.example`).
   * Salin `schemas/cloudflare-d1.sql` ke `apps/edge-worker/migrations/0001_init.sql`.
2. **Storage Abstraction (`src/storage.ts`):**
   * Implementasi `storeRawEmail(env, edgeId, domain, rawBytes: Uint8Array)`:
     * Jika `env.STORAGE_MODE === 'r2'` dan binding `env.MAIL_BUCKET` tersedia: simpan ke R2 pada key `raw/${domain}/${edgeId}.eml`.
     * Jika `env.STORAGE_MODE === 'd1_only'`: validasi ukuran <= 5 MB, encode base64 secara efisien (tanpa stack overflow pada array besar!), pecah per 500.000 karakter, dan batch-insert ke `edge_raw_chunks`.
   * Implementasi `readRawEmail(env, row)`: mengembalikan `Uint8Array` / `ReadableStream` baik dari R2 maupun dari re-assembly chunk D1.
   * Implementasi `purgeRawEmail(env, row)`: menghapus object R2 (jika `r2`) dan row `edge_queue` (yang otomatis CASCADE hapus `edge_raw_chunks`).
3. **Auth & Security (`src/auth.ts`):**
   * Timing-safe Bearer token verification menggunakan `crypto.subtle.digest('SHA-256', ...)` + pembandingan byte konstan terhadap `env.EDGE_SYNC_TOKEN`.
4. **Hybrid Push Webhook (`src/webhook.ts`):**
   * Jika `env.TUNNEL_WEBHOOK_URL` dan `env.EDGE_WEBHOOK_SECRET` terisi:
     * Buat payload `{ event: 'mail.received', edgeId, recipientDomain, timestamp }`.
     * Hitung HMAC-SHA256 via Web Crypto API (`crypto.subtle.sign`).
     * Kirim `fetch(url, { method: 'POST', signal: AbortSignal.timeout(4000), ... })` di dalam `ctx.waitUntil()`.
     * Jika gagal/timeout (laptop mati), catat di `last_push_error` tanpa melempar exception agar email tidak pernah bounce!
5. **Entrypoint (`src/index.ts`):**
   * `async email(message, env, ctx)`:
     * Baca raw stream via `new Response(message.raw).arrayBuffer()`.
     * Ekstrak header ringan (`message.headers.get('subject')`, `message.headers.get('message-id')`, domain dari `message.to`).
     * Simpan ke storage + insert `edge_queue` + panggil webhook ping opsional.
   * `async fetch(request, env, ctx)`:
     * `GET /api/edge/health`
     * `GET /api/edge/pending?limit=25`
     * `GET /api/edge/raw/:edgeId`
     * `POST /api/edge/ack`

## Verification Gate (Wajib Lulus)
- [ ] `pnpm --filter @multibiz/edge-worker typecheck` lolos 100%.
- [ ] Unit tests (`vitest`) dengan mock D1 & R2 memverifikasi:
  - [ ] Mode `d1_only` sukses memecah file 1.2 MB menjadi 3 chunk dan menyusunnya kembali byte-for-byte identik.
  - [ ] Mode `r2` menyimpan dan menghapus object di key yang benar.
  - [ ] `fetch` mengembalikan `401` tanpa Bearer token atau token salah.
  - [ ] `POST /api/edge/ack` menghapus data dari D1 dan R2.
  - [ ] Kegagalan webhook tunnel (timeout / 502) TIDAK menggagalkan handler `email()`.
