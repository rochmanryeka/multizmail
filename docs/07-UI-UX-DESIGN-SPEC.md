# 07 — UI/UX Design Specification

## 1. Estetika & Filosofi Desain
* **Minimalis, Cepat, Produktif:** Menggabungkan keakraban tata letak **Gmail** dengan kebersihan visual ala **Apple Mail / Linear** (tipografi tajam, spasi lega, tanpa dekorasi berlebihan).
* **Warna & Tema:** Mendukung **Light Mode (default)** dan **Dark Mode**. Warna latar netral (`zinc` / `slate` lembut), warna aksen bisnis tampil sebagai *dot* atau *pill badge* halus agar mudah dibedakan tanpa terlihat ramai.
* **Tipografi:** `Inter` atau system UI sans-serif; `JetBrains Mono` / monospace untuk raw headers & DNS records.

---

## 2. Tata Letak 3-Pane (Desktop) & Responsif

```text
┌───────────────────┬──────────────────────────────────┬─────────────────────────────────────────┐
│  LEFT SIDEBAR     │  THREAD LIST PANE (360–420px)    │  READING PANE (Flex-1)                  │
│  (240px)          │                                  │                                         │
│                   │  [🔍 Search mail (from:, biz:)]  │  Subject Thread  [Badge: Bisnis A]      │
│  [+ Compose]      │  [☐] [↻ Sync] [Archive] [Trash]  │  [Archive] [Spam] [Trash] [Star] [⋮]    │
│                   │ ──────────────────────────────── │ ─────────────────────────────────────── │
│  WORKSPACES       │  ● Budi Santoso          10:42   │  ┌───────────────────────────────────┐  │
│  ● All Businesses │    [Bisnis A] Revisi Kontrak...  │  │ Budi Santoso <budi@client.com>    │  │
│  ● Zavi Digital 4 │    Halo mas, terlampir revisi... │  │ to sales@zavidigital.com · 10:42  │  │
│  ● Produk SaaS  1 │ ──────────────────────────────── │  │ [SPF✓ DKIM✓ DMARC✓] [Show Orig]   │  │
│                   │    Invoice Hosting       Kemarin │  ├───────────────────────────────────┤  │
│  FOLDERS          │    [Bisnis B] Tagihan Bulan...   │  │ 🛡 Remote images blocked [Load]    │  │
│  📥 Inbox      (5)│    ...                           │  │                                   │  │
│  ⭐ Starred       │                                  │  │ (Sandboxed iframe HTML email)     │  │
│  📤 Sent          │                                  │  │                                   │  │
│  📝 Drafts     (2)│                                  │  │ 📎 Kontrak_v2.pdf (420 KB) [↓]    │  │
│  📦 Archive       │                                  │  └───────────────────────────────────┘  │
│  ⚠ Spam           │                                  │                                         │
│  🗑 Trash         │                                  │  [↩ Reply]  [↩↩ Reply All]  [↪ Forward] │
│                   │                                  │                                         │
│  LABELS       [+] │                                  │         ┌─────────────────────────────┐ │
│  🏷 VIP           │                                  │         │ Floating Composer (Gmail)   │ │
│  🏷 Invoice       │                                  │         │ From: sales@zavidigital.com │ │
│                   │                                  │         │ To: budi@client.com         │ │
│  ─────────────────│                                  │         │ [TipTap Rich Text Body...]  │ │
│  🟢 Synced 12s ago│                                  │         │ [Send] [📎] [🗑]            │ │
│  ⚙ Settings       │                                  │         └─────────────────────────────┘ │
└───────────────────┴──────────────────────────────────┴─────────────────────────────────────────┘
```

*(Sediakan toggle tampilan di header: **Split 3-Pane** [default desktop] vs **Classic Gmail Full-Width List** bagi yang lebih suka list lebar).*

---

## 3. Komponen Kunci & Interaksi

### A. Business Switcher (Sidebar)
* Baris teratas selalu **"All Businesses"** dengan total unread badge.
* Di bawahnya daftar setiap bisnis dengan indikator titik warna (`#3B82F6`, `#10B981`, `#8B5CF6`, dll.) dan badge angka unread masing-masing.
* Klik bisnis → memfilter thread list + mengubah konteks tombol **Compose** agar default `From:` memakai bisnis yang sedang aktif.

### B. Smart Floating Composer
* Muncul di pojok kanan bawah seperti Gmail (bisa di-minimize, maximize modal, atau ditutup sambil auto-save ke Drafts).
* **From Dropdown:** Dikelompokkan berdasarkan bisnis dengan warna badge. Jika user membalas email ke `sales@bisnisA.com`, field ini terkunci otomatis ke `sales@bisnisA.com` dan menampilkan signature `sales@bisnisA.com`.
* **Undo Send Toast:** Setelah klik **Send**, composer menutup dan muncul toast di pojok kiri bawah: *"Sending from sales@bisnisA.com... (5s)"* dengan tombol **[Undo]**.

### C. Sandboxed Email Viewer (`SandboxedEmailFrame.tsx`)
* HTML email dibersihkan dengan `DOMPurify` (memblokir `<script>`, `<iframe>`, `object`, `form`, `on*` handlers).
* Secara default, semua `<img src="http...">` eksternal diubah menjadi placeholder aman untuk memblokir *tracking pixel* pengirim. Muncul bar tipis: *"Remote images are hidden to protect your privacy — [Load images]"*.
* Inline attachment (`cid:...`) di-resolve otomatis ke URL lokal `/api/attachments/:id/download` sehingga gambar inline tetap tampil mulus.
* Di-render dalam `<iframe srcDoc={...} sandbox="allow-popups allow-popups-to-escape-sandbox" />` yang otomatis menyesuaikan tingginya (`auto-resize`) sehingga CSS email tidak pernah merusak layout aplikasi utama.

### D. Keyboard Shortcuts (Gaya Gmail)
Aktif ketika fokus tidak berada di `<input>`, `<textarea>`, atau TipTap editor:
* `c` — Compose email baru
* `j` / `k` — Pindah ke thread berikutnya / sebelumnya
* `Enter` / `o` — Buka thread
* `e` — Archive thread aktif
* `#` — Move to Trash
* `s` — Toggle Star
* `r` — Reply | `a` — Reply All | `f` — Forward
* `Shift + u` — Mark as Unread
* `/` — Fokus ke kotak Search
* `Cmd/Ctrl + K` — Buka Command Palette (pindah bisnis cepat, cari email, buat bisnis baru, trigger sync)
* `?` — Tampilkan modal daftar keyboard shortcuts

### E. Halaman Settings (4 Tab Bersih)
1. **Businesses & Identities:** Kelola bisnis, domain, warna, tambah/edit alias, editor signature HTML.
2. **Outbound Providers:** Konfigurasi SMTP / Resend / Brevo per bisnis + tombol **Test Connection & Send Test Email**.
3. **DNS & Deliverability:** Live checker MX, SPF, DKIM, DMARC per bisnis dengan instruksi salin-tempel ke Cloudflare DNS.
4. **Sync & Tunnel:** Konfigurasi URL Edge Worker, status penyimpanan (`D1-only` vs `R2`), interval polling, status Hybrid Tunnel Webhook, dan tombol **Export Backup (.zip / .eml)**.
