# 08 — Security, Privacy & Local Operations

## 1. Model Ancaman & Mitigasi Wajib

| Risiko | Mitigasi yang Diimplementasikan |
| :--- | :--- |
| **Kebocoran API Edge Worker** | Token 256-bit acak (`EDGE_SYNC_TOKEN`) dicek dengan *constant-time comparison*; HTTPS wajib (Cloudflare TLS). |
| **Spoofing Webhook Tunnel** | Setiap ping dari Cloudflare Worker ke local tunnel ditandatangani **HMAC-SHA256** (`X-Edge-Signature` + `X-Edge-Timestamp`) dengan jendela anti-replay 5 menit. |
| **Kredensial SMTP/API Bocor di DB** | Seluruh `encrypted_config` di tabel `outbound_providers` dienkripsi menggunakan **AES-256-GCM** dengan IV unik 12-byte per record, memakai `APP_MASTER_KEY` (32-byte hex) dari `.env` (file `.env` di-`.gitignore`). |
| **XSS dari Email HTML Berbahaya** | Sanitasi server/client dengan `DOMPurify` + render terisolasi di `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` + CSP ketat. |
| **Email Tracking Pixels** | Semua URL gambar eksternal (`http://`, `https://`) diblokir secara default sampai user mengklik **"Load remote images"**. |
| **Attachment Berbahaya / Path Traversal** | Nama file lampiran disanitasi (hapus `../`, karakter kontrol); file disimpan menggunakan UUID sebagai nama disk, disajikan dengan `X-Content-Type-Options: nosniff` dan `Content-Disposition: attachment`. |
| **Data Email Mengendap di Cloud** | Segera setelah laptop memverifikasi penulisan lokal (Maildir + SQLite commit), `POST /api/edge/ack` langsung menghapus isi email dari Cloudflare D1 dan R2. |
| **Akses Lokal Tidak Sah** | Local backend bind ke `127.0.0.1` saja (bukan `0.0.0.0`), sehingga perangkat lain di jaringan Wi-Fi publik tidak bisa mengakses webmail Anda. Hanya endpoint `/api/webhooks/edge-push` (berproteksi HMAC) yang diekspos bila user mengaktifkan Cloudflare Tunnel. |

---

## 2. Operasional Harian & Backup Lokal

### Menjalankan di Laptop (Auto-Start)
* **Development:** `pnpm dev` menjalankan `apps/server` (port 4310) dan `apps/web` (port 5173) secara bersamaan.
* **Production Lokal:** Build frontend (`pnpm --filter @multibiz/web build`) lalu sajikan file statis `apps/web/dist` langsung dari `apps/server`, sehingga cukup satu proses ringan di `http://127.0.0.1:4310` (bisa dijalankan otomatis via PM2, Windows Task Scheduler, atau macOS `launchd`).

### Backup Data (Zero Lock-in)
Semua data lokal berada dalam satu folder `./data/`:
* `./data/mail.db` — Database SQLite (gunakan `sqlite3 data/mail.db ".backup 'backup.db'"` agar aman saat WAL aktif).
* `./data/maildir/` — File mentah `.eml` standar RFC 5322 yang bisa dibuka kapan saja oleh Thunderbird, Apple Mail, atau Outlook jika suatu saat Anda ingin migrasi.
* `./data/attachments/` — File lampiran asli.

### Pengaturan Cloudflare Tunnel Opsional (Khusus Mode Hybrid Push)
Jika ingin email masuk tampil dalam hitungan detik saat laptop menyala:
1. Pasang `cloudflared` di laptop.
2. Gunakan template `templates/cloudflared-config.yml.example`.
3. **Penting untuk keamanan:** Di konfigurasi ingress Cloudflare Tunnel, **hanya ekspos path `/api/webhooks/edge-push`**, dan arahkan seluruh path lain ke `http_status:404`! Dengan begitu, antarmuka Webmail lokal Anda **tidak pernah** terekspos ke internet publik.
