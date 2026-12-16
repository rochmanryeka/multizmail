# Phase 05 — Gmail-Like Multi-Business Web App UI (`apps/web`)

## Tujuan
Membangun antarmuka webmail modern, responsif, dan sangat cepat menggunakan **React 19 + Vite + Tailwind CSS + Shadcn UI + TanStack Query + TipTap**, sesuai desain di `docs/07-UI-UX-DESIGN-SPEC.md`.

## Daftar Pekerjaan
1. **Setup `apps/web`:**
   * Vite + React 19 + TypeScript + Tailwind CSS + Shadcn UI primitives (Button, Input, Dialog, DropdownMenu, Badge, Tooltip, Tabs, Checkbox, ScrollArea, Toast/Sonner).
   * Proxy dev Vite `/api` → `http://127.0.0.1:4310`.
   * Setup `@tanstack/react-query` + hook `useRealtimeEvents()` (SSE `/api/events`) yang otomatis meng-invalidate query thread/business saat email baru tiba atau status kirim berubah.
2. **Layout Utama & Navigasi (`src/components/layout/`):**
   * **Left Sidebar:** Tombol Compose menonjol, Business Switcher (All Businesses + daftar bisnis dengan dot warna & unread counter), Folders (Inbox, Starred, Sent, Drafts, Archive, Spam, Trash), Custom Labels (+ tombol buat label), Sync Status Footer (status sync + tombol Sync Now + tombol Settings).
   * **Top Search Bar:** Mendukung pencarian langsung dengan helper chip filter cepat (`Unread`, `Has attachment`, `Business`) + toggle Dark/Light mode + toggle 3-Pane / Classic view.
3. **Thread List & Bulk Toolbar (`src/components/threads/`):**
   * Checkbox select all / multi-select, Bulk Actions Toolbar (Read/Unread, Archive, Trash, Spam, Apply Label).
   * `ThreadRow`: bold saat unread, avatar/dot warna bisnis + pill nama bisnis (di mode Unified), daftar peserta, subject + snippet 1 baris, ikon klip jika ada lampiran, tombol star, waktu relatif, dan hover quick actions (Archive, Trash, Mark Read).
4. **Thread Reading Pane (`src/components/reader/`):**
   * Header thread: Subject, badge bisnis, daftar label, tombol Archive/Spam/Trash/Star.
   * `MessageCard`: pesan lama terlipat (klik untuk buka), pesan terakhir & unread terbuka. Menampilkan badge verifikasi (`SPF`, `DKIM`, `DMARC`) dan menu `⋮` → **"Show Original"**.
   * `SandboxedEmailFrame`: sanitasi `DOMPurify`, blokir gambar eksternal default + banner *"Load remote images"*, resolve `cid:` inline images, auto-height sandboxed `<iframe>`.
   * `AttachmentList`: kartu file lampiran dengan ikon tipe file, ukuran, dan tombol download.
   * Quick Reply bar di bagian bawah thread (`Reply`, `Reply All`, `Forward`).
5. **Floating Gmail Composer (`src/components/composer/`):**
   * Dapat di-minimize/expand, auto-save draft tiap 3 detik.
   * `IdentitySelector`: dropdown pengirim dikelompokkan per bisnis; otomatis memilih identitas & bisnis yang tepat saat Reply dan mengganti signature otomatis saat user mengganti pengirim.
   * Chip input `To / Cc / Bcc` dengan autocomplete dari `/api/contacts`.
   * `TipTapEditor`: toolbar rapi (Bold, Italic, Underline, Bullet/Numbered list, Link, Quote).
   * Upload & preview attachment.
   * Integrasi **Undo Send Toast (5 detik)**.
6. **Keyboard Shortcuts & Command Palette:**
   * Implementasi `c`, `j`, `k`, `o`/`Enter`, `e`, `#`, `s`, `r`, `a`, `f`, `/`, `?`, `Cmd/Ctrl + K`.
7. **Halaman Settings (`src/components/settings/`):**
   * Onboarding empty-state yang ramah jika belum ada bisnis (guided wizard: tambah bisnis → isi identitas → isi SMTP/API → cek DNS).
   * 4 Tab: **Businesses & Identities**, **Outbound Providers** (dengan form spesifik SMTP / Resend / Brevo + tombol Test), **DNS & Deliverability Checker** (menampilkan kartu hijau/kuning/merah untuk MX, SPF, DKIM, DMARC + tombol copy), dan **Sync & Tunnel**.

## Verification Gate (Wajib Lulus)
- [ ] `pnpm --filter @multibiz/web typecheck` lolos 100%.
- [ ] `pnpm --filter @multibiz/web build` menghasilkan bundle produksi tanpa warning fatal.
- [ ] Verifikasi visual & fungsional lokal:
  - [ ] Tambah 2 bisnis berbeda di Settings → keduanya muncul di Business Switcher.
  - [ ] Simulasi ingest email untuk Bisnis A dan Bisnis B → muncul dengan badge berbeda di Unified Inbox, dan terisolasi saat klik masing-masing bisnis.
  - [ ] Klik Reply pada email Bisnis B → Composer otomatis memilih `From` Bisnis B dan signature Bisnis B.
  - [ ] Email HTML dengan `<script>alert(1)</script>` dan `<img src="https://evil.test/pixel.png">` aman (script terhapus, gambar eksternal terblokir hingga diklik Load).
