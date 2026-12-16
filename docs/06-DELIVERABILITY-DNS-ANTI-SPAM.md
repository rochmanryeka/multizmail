# 06 — Deliverability, Multi-Domain DNS & Anti-Spam Guide

Bagian ini memastikan setiap email yang dikirim dari MultiBiz Webmail mencapai skor **10/10 di mail-tester.com** dan lulus **`SPF: PASS`, `DKIM: PASS`, `DMARC: PASS`** di Gmail, Outlook, dan Yahoo.

---

## 1. Prinsip Emas: Pisahkan Jalur Masuk (Cloudflare) & Jalur Keluar (Relay)

Untuk setiap domain bisnis (misal `bisnisA.com` dan `bisnisB.id`):
* **Inbound (MX Record):** Arahkan ke **Cloudflare Email Routing** (`route1/2/3.mx.cloudflare.net`).
* **Outbound (SMTP / API Relay):** Arahkan ke penyedia bereputasi bersih (misal **Resend**, **Brevo**, **SMTP2GO**, atau **Amazon SES**).

---

## 2. Konfigurasi DNS Wajib per Domain Bisnis

### A. MX Records (Otomatis dibuat oleh Cloudflare Email Routing)
```text
@   MX  priority 13  route1.mx.cloudflare.net
@   MX  priority 69  route2.mx.cloudflare.net
@   MX  priority 86  route3.mx.cloudflare.net
```
*(Gunakan angka prioritas aktual yang ditampilkan dashboard Cloudflare Anda.)*

### B. SPF Record (HANYA BOLEH SATU TXT RECORD `v=spf1` PER DOMAIN!)
**Kesalahan paling umum:** membuat dua record TXT SPF terpisah (satu untuk Cloudflare, satu untuk Brevo/SMTP2GO). Itu akan menyebabkan **SPF PermError** dan langsung masuk spam!

**Cara yang benar — gabungkan dalam 1 baris:**
* Contoh Cloudflare + Brevo:
  ```text
  @   TXT  "v=spf1 include:_spf.mx.cloudflare.net include:spf.brevo.com ~all"
  ```
* Contoh Cloudflare + SMTP2GO:
  ```text
  @   TXT  "v=spf1 include:_spf.mx.cloudflare.net include:spf.smtp2go.com ~all"
  ```
* Contoh Cloudflare + Resend (Resend memakai subdomain *Return-Path* seperti `send.bisnisA.com`, sehingga SPF utama cukup untuk Cloudflare, sedangkan SPF Resend dipasang di subdomain `send`):
  ```text
  @      TXT  "v=spf1 include:_spf.mx.cloudflare.net ~all"
  send   TXT  "v=spf1 include:amazonses.com ~all"
  ```

### C. DKIM Record (Wajib)
Tambahkan record `CNAME` atau `TXT` DKIM yang diberikan oleh penyedia SMTP/API Relay Anda (misal `resend._domainkey`, `mail._domainkey`, atau `em123._domainkey`).
Pastikan statusnya **DNS Only (awan abu-abu / non-proxied)** di Cloudflare!

### D. DMARC Record (Wajib)
Mulai dengan pemantauan (`p=none`) selama 7 hari pertama, lalu naikkan ke `p=quarantine`:
```text
_dmarc  TXT  "v=DMARC1; p=quarantine; pct=100; adkim=r; aspf=r; rua=mailto:dmarc@bisnisA.com"
```

---

## 3. Aturan MIME Builder di Backend (`apps/server/src/outbound/mime-builder.ts`)

Agar email buatan aplikasi sendiri tidak dicurigai oleh SpamAssassin / filter Gmail, `mime-builder.ts` WAJIB menerapkan aturan berikut:

1. **Custom Domain `Message-ID`:**
   * Jangan biarkan Nodemailer menghasilkan `Message-ID` berakhiran `@localhost` atau `@DESKTOP-XYZ` (itu bendera merah spam!).
   * Selalu set: `messageId: \`<${crypto.randomUUID()}@${senderDomain}>\``.
2. **Multipart Alternative (`text/plain` + `text/html`):**
   * Setiap email HTML WAJIB menyertakan versi `text/plain` yang bersih (konversi dari HTML/TipTap text), dengan rasio teks-ke-gambar yang sehat.
3. **Header Threading Lengkap saat Reply:**
   * `In-Reply-To`: `<original-message-id>`
   * `References`: daftar seluruh `Message-ID` sebelumnya dalam thread + `<original-message-id>` (dipisahkan spasi).
   * Prefix subject `Re: ` (jangan duplikasi menjadi `Re: Re: `).
4. **Kesesuaian `From` & `Reply-To`:**
   * Header `From` harus persis `"Display Name" <user@verified-domain.com>` sesuai domain yang sudah terverifikasi DKIM di provider bisnis tersebut.
5. **Hindari Pola Spam:**
   * Jangan sisipkan JavaScript, form HTML, atau link URL shortener (`bit.ly`, dll.) di signature bisnis.
   * Pastikan encoding `UTF-8` dan `Date` header valid sesuai RFC 2822.

---

## 4. Fitur Built-in DNS Health Checker (`apps/server/src/dns/checker.ts`)

Backend menyediakan endpoint `GET /api/businesses/:id/dns-check` menggunakan modul bawaan Node `dns/promises`:
* **MX Check:** Memastikan MX record mengandung `mx.cloudflare.net`.
* **SPF Check:** Memastikan tepat **1** TXT record diawali `v=spf1` (menampilkan error merah jika ditemukan >1 record SPF atau tidak ada).
* **DMARC Check:** Memeriksa `_dmarc.<domain>` diawali `v=DMARC1;` dan merekomendasikan naik dari `p=none` ke `p=quarantine` setelah warm-up.
* **DKIM Check:** Memeriksa selector yang diinput user (atau daftar selector umum: `resend._domainkey`, `mail._domainkey`, `s1._domainkey`, `default._domainkey`).

---

## 5. Checklist Domain Warm-up (Untuk Domain Baru <30 Hari)
1. Hari 1–3: Kirim 3–5 email normal per hari ke akun pribadi (Gmail, Outlook, Yahoo) dan **balas** email tersebut dari sisi penerima.
2. Uji ke `https://www.mail-tester.com` dan pastikan skor minimal **9.5/10** atau **10/10**.
3. Daftarkan domain ke **Google Postmaster Tools** untuk memantau reputasi domain jangka panjang.
