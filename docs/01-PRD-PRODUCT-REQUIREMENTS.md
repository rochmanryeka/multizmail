# 01 — Product Requirements Document (PRD)

## 1. Visi Produk
Membangun **MultiBiz Webmail**: aplikasi webmail lokal (*local-first*) bergaya **Gmail modern** yang memungkinkan satu pengguna (founder/solo operator/agency owner) mengelola **banyak email bisnis lintas domain** (misal `halo@bisnisA.com`, `billing@bisnisA.com`, `founder@bisnisB.id`, `support@produkC.io`) dari satu antarmuka web yang cepat, bersih, privat, tanpa biaya langganan per-seat, dan tetap memiliki reputasi pengiriman email **bebas spam**.

---

## 2. Target Pengguna & Skenario Utama

* **Solo Founder / Pemilik Multi-Bisnis:** Punya 2–10 domain bisnis dan ingin semuanya masuk ke satu dashboard tanpa harus login/logout banyak akun webmail atau bayar Google Workspace per domain.
* **Operasional Laptop (Tidak 24/7 Nyala):** Laptop sering sleep/mati, sehingga penerimaan email harus ditampung 24/7 oleh Cloudflare Edge, lalu otomatis tersinkronisasi saat laptop menyala.
* **Kontrol Penuh Data:** Seluruh arsip email tersimpan di perangkat lokal (SQLite + file `.eml` standar) agar mudah di-backup, dicari secara instan, dan tidak mengendap di server pihak ketiga.

---

## 3. Fitur Inti (MVP — Wajib Ada)

### A. Manajemen Multi-Bisnis & Multi-Identitas
1. **Business Workspace:**
   * CRUD bisnis: Nama Bisnis, Slug, Domain Utama (misal `zavidigital.com`), Warna Badge (hex), Inisial/Avatar, Status Aktif.
2. **Sender Identities & Aliases:**
   * Setiap bisnis bisa memiliki banyak identitas pengirim (misal `founder@`, `sales@`, `admin@`, `noreply@`), masing-masing dengan `display_name`, `reply_to` (opsional), `signature_html`, `signature_text`, dan flag `is_default`.
   * Mendukung **catch-all routing**: email masuk ke alamat tak terdaftar (misal `promo123@bisnisA.com`) tetap masuk ke bisnis `bisnisA.com` dan tercatat alamat penerima aslinya.
3. **Outbound Provider per Bisnis:**
   * Setiap bisnis terhubung ke konfigurasi pengirim keluar masing-masing (atau berbagi 1 provider multi-domain):
     * **SMTP Relay** (SMTP2GO, Brevo SMTP, Amazon SES SMTP, Zoho SMTP, custom port 465/587).
     * **HTTP API** (Resend API, Brevo API).
   * Kredensial terenkripsi di database lokal.

### B. Pengalaman Inbox Bergaya Gmail
1. **Navigasi Dual-Mode:**
   * **Unified View ("All Businesses"):** Menampilkan seluruh email lintas bisnis dengan label warna bisnis pada tiap baris.
   * **Scoped View (Per Bisnis):** Klik satu bisnis di sidebar untuk memfilter seluruh folder (Inbox, Sent, Drafts, Starred, Snoozed, Archive, Spam, Trash, Labels) khusus bisnis tersebut.
2. **Conversation Threading:**
   * Email balasan otomatis digabung menjadi satu *thread* kronologis (mengikuti standar RFC 5322 `In-Reply-To` & `References`, plus fallback subject ter-normalisasi).
   * Pesan lama dalam thread default-nya terlipat (*collapsed*), pesan belum dibaca & pesan terakhir terbuka (*expanded*).
3. **Aksi Cepat & Massal (Bulk Actions):**
   * Mark Read/Unread, Star/Unstar, Archive (hilang dari Inbox, tetap di All Mail), Move to Trash, Mark as Spam, Apply/Remove Custom Labels.
   * Hover action icons di setiap baris thread seperti Gmail.
4. **Pencarian Instan (Full-Text Search + Operator):**
   * Didukung SQLite FTS5 dengan dukungan operator gaya Gmail:
     * `from:client@domain.com`
     * `to:sales@bisnisA.com`
     * `biz:bisnisA`
     * `has:attachment`
     * `is:unread` / `is:starred`
     * `in:sent` / `in:archive` / `in:trash`
     * Kata kunci bebas (mencari di subject, body text, nama pengirim, dan nama file lampiran).

### C. Composer & Pengiriman Anti-Spam
1. **Smart Identity Lock:** Saat menekan *Reply* / *Reply All*, dropdown `From:` otomatis memilih identitas & bisnis yang menerima email tersebut, lengkap dengan *signature*-nya. Jika user mengganti `From:` secara manual ke bisnis lain, muncul indikator visual halus dan signature otomatis berganti.
2. **Rich Text Editor + Auto-Draft:**
   * Format dasar (Bold, Italic, Underline, List, Link, Blockquote, Code block).
   * Auto-save draft ke SQLite setiap 3 detik saat mengetik.
   * Upload banyak lampiran (*attachments*) dengan validasi batas ukuran (default 15 MB per email agar aman di semua SMTP relay).
3. **Undo Send (5 Detik):**
   * Saat klik **Send**, email masuk antrean tunda 5 detik dengan toast *"Message sent — Undo"*. Jika diklik Undo, pengiriman dibatalkan dan composer terbuka kembali.
4. **Inspektor Header & Autentikasi:**
   * Tombol **"Show Original"** di setiap pesan masuk untuk melihat raw `.eml` dan status autentikasi (`SPF`, `DKIM`, `DMARC`) yang diterima dari header `Authentication-Results`.

### D. Sinkronisasi Cloudflare Edge & Tunnel
1. **Indikator Status Sync Real-time:**
   * Menampilkan status koneksi ke Cloudflare Edge, jumlah pesan pending di antrean, waktu sinkronisasi terakhir, dan tombol **"Sync Now"**.
2. **Dual Mode:**
   * **Pure Pull (Default):** Polling otomatis tiap 30–60 detik saat aplikasi lokal berjalan.
   * **Hybrid Push (Opsional):** Menerima webhook real-time via Cloudflare Tunnel (`cloudflared`) sehingga email masuk tampil dalam <2 detik saat laptop nyala, dan otomatis jatuh ke cache D1/R2 saat laptop mati.

### E. DNS & Deliverability Self-Check (Built-in)
* Halaman Settings khusus per bisnis yang melakukan pengecekan DNS langsung dari server lokal (`MX`, `SPF`, `DKIM`, `DMARC`), menampilkan status PASS/WARN/FAIL beserta salinan record DNS yang disarankan, serta tombol **"Send Test Email"** (bisa diarahkan ke `mail-tester.com` atau email pribadi).

---

## 4. Non-Goals (Di Luar Ruang Lingkup MVP)
* Tidak membangun server SMTP inbound/IMAP4/POP3 sendiri di laptop (semua email masuk via Cloudflare Email Routing).
* Tidak mengirim email langsung lewat port 25 dari IP lokal.
* Tidak mendukung *bulk cold-email blast* / kampanye marketing massal (fokus pada email bisnis 1-on-1 dan operasional transaksional agar reputasi domain selalu bersih).
* Tidak mendukung multi-user team login dengan RBAC kompleks pada v1 (fokus single owner mengelola banyak bisnis; proteksi lokal menggunakan optional passphrase/local auth).
