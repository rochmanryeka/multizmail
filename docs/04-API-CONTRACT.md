# 04 — API Contract Specification

Semua kontrak tipe data TypeScript tersedia siap pakai di `schemas/api-types.ts`.

---

## Bagian A: Cloudflare Edge Worker API (`https://<worker>.workers.dev`)

Semua endpoint (kecuali `/api/edge/health`) wajib menyertakan header:
```http
Authorization: Bearer <EDGE_SYNC_TOKEN>
```

### 1. `GET /api/edge/health`
Mengecek kesehatan worker (tanpa auth untuk monitoring dasar, tanpa membocorkan data sensitif).
* **Response `200`:** `{ "ok": true, "storageMode": "r2" | "d1_only", "timestamp": "..." }`

### 2. `GET /api/edge/pending?limit=25`
Mengambil daftar email yang belum ditarik oleh laptop, diurutkan FIFO (`created_at ASC`).
* **Response `200`:**
```json
{
  "items": [
    {
      "edgeId": "0194f...",
      "recipientDomain": "zavidigital.com",
      "envelopeFrom": "client@example.com",
      "envelopeTo": "sales@zavidigital.com",
      "subjectPreview": "Request Quotation Website",
      "rfcMessageId": "<abc@mail.gmail.com>",
      "sizeBytes": 42180,
      "storageMode": "d1_only",
      "createdAt": "2026-12-15T08:15:00.000Z"
    }
  ],
  "totalPending": 3
}
```

### 3. `GET /api/edge/raw/:edgeId`
Mengunduh stream mentah RFC 5322 `.eml` dari R2 atau re-assembly chunk D1.
* **Response `200`:** `Content-Type: message/rfc822`, body berupa binary `.eml` utuh.
* **Response `404`:** `{ "error": "NOT_FOUND" }`

### 4. `POST /api/edge/ack`
Menghapus email yang sudah sukses tersimpan di laptop dari D1 dan R2 secara atomik.
* **Request Body:** `{ "edgeIds": ["0194f...", "0194g..."] }`
* **Response `200`:** `{ "purged": ["0194f...", "0194g..."], "missing": [] }`

---

## Bagian B: Local Backend API (`http://127.0.0.1:4310/api`)

### 1. Businesses & Identities
* `GET /api/businesses` — Daftar semua bisnis beserta `identities`, jumlah `unreadCount`, dan status provider (tanpa mengembalikan secret plaintext).
* `POST /api/businesses` — Membuat bisnis baru + default identity + optional outbound provider.
* `PATCH /api/businesses/:id` — Update nama, domain, warna badge, status aktif.
* `DELETE /api/businesses/:id` — Menghapus bisnis (wajib konfirmasi query `?confirm=true`).
* `POST /api/businesses/:id/identities` — Menambah alias/identitas pengirim baru + signature.
* `PATCH /api/identities/:id` — Update display name, signature, `isDefault`.
* `DELETE /api/identities/:id` — Hapus identitas.
* `PUT /api/businesses/:id/provider` — Simpan/update konfigurasi SMTP / Resend / Brevo (otomatis dienkripsi AES-256-GCM).
* `POST /api/businesses/:id/provider/test` — Uji koneksi SMTP/API atau kirim email tes ke alamat tujuan.

### 2. Threads & Messages
* `GET /api/threads` — Query params:
  * `businessId` (opsional; kosong = Unified All Businesses)
  * `folder` (`inbox | sent | archive | spam | trash | all | starred | drafts`)
  * `labelId` (opsional)
  * `q` (opsional; mendukung operator `from:`, `to:`, `biz:`, `has:attachment`, `is:unread`, teks bebas)
  * `cursor` & `limit` (default 50)
* `GET /api/threads/:id` — Mengembalikan detail thread lengkap beserta array `messages` (termasuk `attachments`, `authResults`, `identityId`).
* `PATCH /api/threads/bulk` — Aksi massal:
  * Body: `{ "threadIds": ["..."], "action": "read" | "unread" | "star" | "unstar" | "archive" | "inbox" | "trash" | "spam" | "delete_forever" | "add_label" | "remove_label", "labelId"?: "..." }`
* `GET /api/messages/:id/original` — Mengembalikan raw `.eml` text + parsed authentication results (`SPF`, `DKIM`, `DMARC`).
* `GET /api/attachments/:id/download` — Stream file attachment dengan header `Content-Disposition` yang aman (`nosniff`).

### 3. Drafts & Sending (with Undo-Send)
* `GET /api/drafts` — Daftar draft (bisa difilter `businessId`).
* `POST /api/drafts` / `PATCH /api/drafts/:id` — Auto-save draft (from identity, to/cc/bcc, subject, html, text, replyToMessageId, attachmentIds).
* `POST /api/drafts/:id/attachments` — Multipart file upload untuk lampiran draft.
* `DELETE /api/drafts/:id` — Hapus draft.
* `POST /api/send` — Menjadwalkan pengiriman email ke `outbound_queue` dengan jeda **Undo-Send 5 detik** (atau langsung jika `immediate: true`).
  * **Response `202`:** `{ "queueId": "...", "status": "scheduled", "sendAt": "...", "undoWindowMs": 5000 }`
* `POST /api/send/:queueId/undo` — Membatalkan pengiriman selama masih dalam jendela 5 detik dan mengembalikan isi email ke draft.

### 4. Labels & Contacts
* `GET /api/labels`, `POST /api/labels`, `PATCH /api/labels/:id`, `DELETE /api/labels/:id`
* `GET /api/contacts?q=...` — Autocomplete penerima di composer (diurutkan berdasarkan frekuensi interaksi).

### 5. Sync, Hybrid Tunnel Webhook & SSE
* `GET /api/sync/status` — Status sync terakhir, `pendingOnEdge`, `isSyncing`, `mode` (`pull` / `hybrid`).
* `POST /api/sync/trigger` — Paksa *pull* sekarang juga (tombol Refresh di UI).
* `POST /api/webhooks/edge-push` — Endpoint yang diekspos via Cloudflare Tunnel (`cloudflared`). Memvalidasi header `X-Edge-Timestamp` & `X-Edge-Signature` (HMAC-SHA256), lalu segera memicu `syncManager.triggerPull()`.
* `GET /api/events` — **Server-Sent Events (SSE)** stream ke Web UI:
  * Event `sync:started`, `sync:completed` (`{ importedCount }`)
  * Event `thread:new` (`{ threadId, businessId }`)
  * Event `send:completed` / `send:failed` (`{ queueId, threadId, error? }`)

### 6. DNS Health Checker
* `GET /api/businesses/:id/dns-check?dkimSelector=default` — Menjalankan live DNS query (`MX`, `TXT` SPF, `TXT` DKIM, `TXT` `_dmarc`) dan mengembalikan skor & rekomendasi perbaikan.
