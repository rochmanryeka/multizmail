# 05 — Sync Engine, Idempotency & Cloudflare Tunnel Hybrid Push

Dokumen ini menjelaskan secara rinci bagaimana email mengalir dari Cloudflare Edge ke laptop lokal tanpa kehilangan data meskipun laptop sering mati, sleep, atau berganti jaringan Wi-Fi.

---

## 1. Siklus Hidup Email Masuk (Zero-Loss Pipeline)

```text
[1] Cloudflare Email Routing terima email ke sales@bisnisA.com
          │
          ▼
[2] Edge Worker `email()`
    ├─ Validasi ukuran (<25MB untuk R2, <5MB untuk D1-only)
    ├─ Buat `edgeId = crypto.randomUUID()`
    ├─ Simpan raw `.eml` ke R2 (atau chunk base64 500KB ke D1)
    ├─ INSERT ke `edge_queue` (status = 'pending')
    └─ (Opsional) ctx.waitUntil(pushPingToTunnel(edgeId))  // timeout ketat 4 detik
          │
          ▼
[3] Local Server `SyncManager` (dipicu oleh Timer 30s, Webhook Push, atau tombol UI)
    ├─ Acquire in-memory mutex lock (mencegah 2 pull berjalan bersamaan)
    ├─ GET /api/edge/pending?limit=25
    ├─ Untuk setiap item:
    │    a. Cek apakah `edge_id` sudah ada di tabel lokal `messages` → jika ya, langsung masukkan ke `ackIds` (idempotent!)
    │    b. GET /api/edge/raw/:edgeId → terima Buffer raw `.eml`
    │    c. Tulis raw `.eml` secara atomik (write `.tmp` lalu `rename`) ke `./data/maildir/{bizSlug}/{YYYY}/{MM}/{edgeId}.eml`
    │    d. Parse MIME dengan `postal-mime`
    │    e. Simpan attachment ke `./data/attachments/{messageId}/`
    │    f. Cocokkan `business_id` dari domain penerima (`envelope_to`), buat/temukan `thread_id` via `ThreadResolver`
    │    g. Jalankan SQLite transaction: INSERT `messages`, INSERT `attachments`, UPSERT `threads`, UPDATE `contacts`
    │    h. Tambahkan `edgeId` ke daftar `ackIds`
    ├─ POST /api/edge/ack { edgeIds: ackIds } → Cloudflare menghapus row D1 & object R2
    └─ Broadcast SSE `thread:new` & `sync:completed` ke browser
```

---

## 2. Mengapa Hybrid Push Mengirim "Ping", Bukan Full Payload?

Pada mode **Hybrid Push** (ketika user mengaktifkan Cloudflare Tunnel), Worker **tidak perlu** mengirim seluruh file lampiran 20 MB lewat webhook HTTP POST. Cukup kirim **JSON ping kecil (<500 byte)**:

```json
{
  "event": "mail.received",
  "edgeId": "0194f8a2-...",
  "recipientDomain": "bisnisA.com",
  "timestamp": 1765786500
}
```

**Keuntungan desain "Notify-then-Pull":**
1. Tetap ringan di bawah batas CPU 10 ms Cloudflare Workers Free.
2. Tidak pernah gagal karena batas ukuran payload proxy/timeout tunnel saat ada lampiran besar.
3. Jalur ingest di server lokal hanya ada **satu kode yang sama** (*single source of truth*), sehingga bebas dari bug duplikasi antara jalur push dan jalur pull.
4. Jika laptop mati/sleep saat ping dikirim, Worker mendapat timeout 4 detik atau HTTP 502/530 dari Cloudflare Tunnel, mengabaikannya dengan aman, dan email tetap aman di D1/R2 untuk ditarik otomatis saat laptop menyala lagi.

---

## 3. Keamanan Webhook Hybrid Push (HMAC-SHA256)

Di Edge Worker (`webhook.ts`):
```ts
const timestamp = Math.floor(Date.now() / 1000).toString();
const payload = JSON.stringify({ event: "mail.received", edgeId, timestamp });
// signature = hex(HMAC_SHA256(WEBHOOK_SECRET, `${timestamp}.${payload}`))
```
Kirim header:
* `X-Edge-Timestamp`: `<unix_seconds>`
* `X-Edge-Signature`: `<hex_hmac>`

Di Local Server (`POST /api/webhooks/edge-push`):
1. Tolak dengan `401` jika selisih `Date.now()/1000 - timestamp > 300` (anti-replay 5 menit).
2. Hitung ulang HMAC menggunakan `crypto.timingSafeEqual`.
3. Jika valid, langsung kembalikan `202 Accepted` dan jalankan `syncManager.triggerPull()` secara asynchronous.

---

## 4. Algoritma Conversation Threading (`ThreadResolver`)

Agar tampilan percakapan serapi Gmail, `ThreadResolver` mencari `thread_id` yang cocok dalam `business_id` yang sama dengan prioritas berikut:
1. **Header `In-Reply-To`:** Cari pesan di bisnis yang sama dengan `rfc_message_id === inReplyTo`. Jika ketemu, pakai `thread_id`-nya.
2. **Header `References`:** Iterasi daftar `References` dari belakang ke depan (terbaru ke terlama), cari kecocokan `rfc_message_id`.
3. **Subject Fallback (Khusus klien email yang menghapus header):** Normalisasi subject dengan menghapus prefix `Re:`, `Fwd:`, `Fw:`, `Bls:` secara berulang, trim, dan lowercase. Jika ada thread dalam bisnis yang sama dengan normalized subject identik yang aktif dalam **14 hari terakhir** dan memiliki minimal 1 peserta (pengirim/penerima) yang sama, gabungkan ke thread tersebut.
4. **Thread Baru:** Jika tidak ada yang cocok, buat `thread` baru.

**Aturan Un-archive Otomatis:** Jika pesan **inbound** baru masuk ke sebuah thread yang sebelumnya berada di folder `archive`, ubah folder thread kembali ke `inbox` (persis seperti perilaku Gmail), kecuali thread berada di `spam` atau `trash`.

---

## 5. Penanganan Domain Tak Terdaftar (Catch-All Fallback)

Jika email masuk dari domain yang belum dibuatkan record bisnisnya di tabel `businesses`:
* Jangan buang emailnya!
* Buat atau gunakan bisnis sistem khusus bernama **"Unassigned / Catch-All"** (`slug = 'unassigned'`, `is_system = 1`) sehingga email tetap masuk dan terlihat di UI, lalu tampilkan banner agar pengguna bisa mendaftarkan domain bisnis tersebut.
