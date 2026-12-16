# 02 — System Architecture

## 1. Gambaran Topologi Sistem

```text
                       ┌────────────────────────────────────────────────────┐
                       │                 INTERNET / DNS                     │
                       │  bisnisA.com (MX → Cloudflare, SPF/DKIM → Relay)   │
                       │  bisnisB.com (MX → Cloudflare, SPF/DKIM → Relay)   │
                       └─────────────┬──────────────────────────▲───────────┘
                                     │ Inbound SMTP (Port 25)   │ Outbound (TLS 465/587 / HTTPS)
                                     ▼                          │
┌────────────────────────────────────────────────┐   ┌──────────┴───────────────────┐
│              CLOUDFLARE EDGE (24/7)            │   │   MULTI-DOMAIN RELAY LAYER   │
│                                                │   │  • Resend API                │
│  [Email Routing] (Catch-all per Domain)        │   │  • Brevo SMTP / API          │
│         │                                      │   │  • SMTP2GO                   │
│         ▼                                      │   │  • Amazon SES                │
│  [Single Email Worker: multibiz-edge-mail]     │   └──────────▲───────────────────┘
│     ├─► email() handler (<10ms CPU):           │              │
│     │     1. Read raw RFC5322 stream           │              │
│     │     2. Store raw .eml in R2 (or D1)      │              │
│     │     3. Insert queue metadata in D1       │              │
│     │     4. Optional: ctx.waitUntil(POST      │              │
│     │        to Tunnel Webhook, 4s timeout)    │              │
│     └─► fetch() HTTPS API (Bearer Auth):       │              │
│           • GET  /api/edge/health              │              │
│           • GET  /api/edge/pending             │              │
│           • GET  /api/edge/raw/:edgeId         │              │
│           • POST /api/edge/ack (Purge D1 & R2) │              │
└───────────┬───────────────────────┬────────────┘              │
            │ Pull HTTPS (Polling)  │ Optional Push Webhook     │
            │                       │ (via cloudflared Tunnel)  │
            ▼                       ▼                           │
┌───────────────────────────────────────────────────────────────┴───────────────────┐
│                         LOCAL LAPTOP / HOME SERVER                                │
│                                                                                   │
│  ┌─────────────────────────────────────────────────────────────────────────────┐  │
│  │  apps/server (Node.js + Hono + TypeScript — http://127.0.0.1:4310)          │  │
│  │                                                                             │  │
│  │  [Sync Engine] ──► [MIME Parser (postal-mime)] ──► [Thread Resolver]        │  │
│  │        │                                                   │                │  │
│  │        ├─► Write raw .eml → ./data/maildir/                ▼                │  │
│  │        ├─► Write attachments → ./data/attachments/  [SQLite (WAL + FTS5)]   │  │
│  │        └─► POST /api/edge/ack (Delete from CF)             │                │  │
│  │                                                            ▼                │  │
│  │  [Outbound Router] ◄── [Undo-Send Queue (5s)] ◄── [REST API + SSE Stream]   │  │
│  │  [DNS Health Checker]                                      │                │  │
│  └────────────────────────────────────────────────────────────┼────────────────┘  │
│                                                               │ HTTP + SSE        │
│                                                               ▼                   │
│  ┌─────────────────────────────────────────────────────────────────────────────┐  │
│  │  apps/web (React 19 + Vite + Tailwind + Shadcn — http://127.0.0.1:5173)     │  │
│  │  Gmail-like 3-Pane SPA | Unified & Per-Biz Views | TipTap | Sandboxed View  │  │
│  └─────────────────────────────────────────────────────────────────────────────┘  │
└───────────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Struktur Monorepo (`pnpm` workspaces)

```text
multibiz-webmail/
├── package.json                 # Root workspace scripts (dev, build, test, typecheck)
├── pnpm-workspace.yaml          # packages: ["apps/*", "packages/*"]
├── tsconfig.base.json           # Shared strict TypeScript config
├── PROGRESS.md                  # AI Agent phase tracker
├── data/                        # Git-ignored local persistent storage
│   ├── mail.db                  # Local SQLite database (WAL mode)
│   ├── maildir/                 # Raw RFC 5322 .eml archive grouped by business/yyyy/mm
│   └── attachments/             # Extracted binary attachments grouped by message_id
├── packages/
│   └── shared/                  # Shared TS types, Zod schemas, query parser, constants
│       ├── src/
│       │   ├── types.ts
│       │   ├── schemas.ts
│       │   └── search-query.ts  # Parses Gmail-like search operators (from:, biz:, is:unread)
│       └── package.json
├── apps/
│   ├── edge-worker/             # Cloudflare Email Worker + HTTP Queue API
│   │   ├── wrangler.toml
│   │   ├── migrations/
│   │   │   └── 0001_init.sql    # From schemas/cloudflare-d1.sql
│   │   ├── src/
│   │   │   ├── index.ts         # Exports { email, fetch }
│   │   │   ├── auth.ts          # Timing-safe Bearer token verification
│   │   │   ├── storage.ts       # Dual storage driver: R2 vs D1-only chunked fallback
│   │   │   └── webhook.ts       # HMAC-SHA256 signed Hybrid Push notification
│   │   └── package.json
│   ├── server/                  # Local Node.js + Hono Backend
│   │   ├── src/
│   │   │   ├── index.ts         # Entrypoint: boots DB, Sync Daemon, Outbound Queue, HTTP server
│   │   │   ├── config.ts        # Zod-validated .env loader
│   │   │   ├── db/
│   │   │   │   ├── client.ts    # better-sqlite3 init + WAL + pragma + migrations
│   │   │   │   └── migrations/  # From schemas/local-sqlite.sql
│   │   │   ├── crypto/
│   │   │   │   └── vault.ts     # AES-256-GCM encrypt/decrypt for SMTP/API credentials
│   │   │   ├── sync/
│   │   │   │   ├── edge-client.ts     # Pulls pending/raw & ACKs Cloudflare Worker
│   │   │   │   ├── mime-ingest.ts     # postal-mime parsing, Maildir & attachment writer
│   │   │   │   ├── thread-resolver.ts # RFC 5322 + Subject conversation grouping
│   │   │   │   └── sync-manager.ts    # Interval polling, mutex lock, webhook trigger
│   │   │   ├── outbound/
│   │   │   │   ├── router.ts          # Resolves business provider & dispatches
│   │   │   │   ├── mime-builder.ts    # Builds RFC 5322 multipart/alternative + threading headers
│   │   │   │   ├── send-queue.ts      # 5s Undo-Send delay + retry with backoff
│   │   │   │   └── providers/
│   │   │   │       ├── smtp.ts        # Nodemailer adapter (SMTP2GO/Brevo/SES/custom)
│   │   │   │       ├── resend.ts      # Resend REST API adapter
│   │   │   │       └── brevo.ts       # Brevo REST API adapter
│   │   │   ├── dns/
│   │   │   │   └── checker.ts         # Live MX / SPF / DKIM / DMARC DNS verifier
│   │   │   ├── sse/
│   │   │   │   └── hub.ts             # Server-Sent Events broadcaster to connected browsers
│   │   │   └── routes/
│   │   │       ├── businesses.ts
│   │   │       ├── identities.ts
│   │   │       ├── threads.ts
│   │   │       ├── messages.ts
│   │   │       ├── drafts.ts
│   │   │       ├── labels.ts
│   │   │       ├── sync.ts            # Includes POST /api/webhooks/edge-push
│   │   │       └── dns.ts
│   │   └── package.json
│   └── web/                     # React 19 + Vite + Tailwind + Shadcn Gmail WebApp
│       ├── src/
│       │   ├── main.tsx
│       │   ├── App.tsx
│       │   ├── lib/
│       │   │   ├── api.ts             # Typed fetch client + SSE hook
│       │   │   └── shortcuts.ts       # Gmail keyboard shortcuts manager
│       │   ├── components/
│       │   │   ├── layout/            # Sidebar, BusinessSwitcher, TopSearchBar
│       │   │   ├── threads/           # ThreadList, ThreadRow, BulkToolbar
│       │   │   ├── reader/            # ThreadView, MessageCard, SandboxedEmailFrame, OriginalModal
│       │   │   ├── composer/          # FloatingComposer, IdentitySelector, TipTapEditor, UndoToast
│       │   │   └── settings/          # BusinessModal, ProviderForm, DnsHealthCard, SyncStatusPanel
│       │   └── pages/
│       └── package.json
└── scripts/
    └── backup.sh                # Local backup script for SQLite + Maildir + Attachments
```

---

## 3. Strategi Dual Storage Mode di Cloudflare (Tanpa Kartu Kredit vs. Dengan R2)

Agar pengguna bisa langsung menjalankan sistem ini **100% gratis tanpa kartu kredit**, Edge Worker mendukung env var `STORAGE_MODE`:

| Mode | Penyimpanan Raw `.eml` | Batas Ukuran Email | Kartu Kredit? | Kapan Dipakai |
| :--- | :--- | :--- | :--- | :--- |
| **`d1_only`** | Disimpan terpecah (*chunked* 500 KB base64) di tabel `edge_raw_chunks` D1 | Aman s/d ~5 MB per email (batas D1 row 1 MB per chunk) | **Tidak perlu** | Start cepat 100% gratis tanpa aktivasi R2 |
| **`r2`** | Disimpan sebagai binary object `raw/{domain}/{edge_id}.eml` di bucket R2 | Penuh hingga **25 MB** (batas Cloudflare Email Routing) | Perlu verifikasi kartu (gratis s/d 10 GB/bln) | Direkomendasikan jika sering terima lampiran PDF/ZIP besar |

Karena semua data di D1/R2 **langsung dihapus (`ACK + Purge`)** sesaat setelah ditarik oleh laptop, total pemakaian storage Cloudflare nyaris selalu **0 MB** di kedua mode!
