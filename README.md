<div align="center">
  <img src="apps/web/public/favicon.svg" alt="zvmail Logo" width="64" height="64" />
  <h1>zvmail</h1>
  <p>
    <strong>Self-hosted, Gmail-inspired single-domain webmail running 100% free on Cloudflare Workers + D1</strong>
  </p>
  <p>
    <a href="#quick-start-cloudflare-free-tier"><img src="https://img.shields.io/badge/Cloudflare-Free_Tier_Ready-F38020?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare Free Tier" /></a>
    <img src="https://img.shields.io/badge/TypeScript-5.x_Strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-188038?style=flat-square" alt="MIT License" /></a>
  </p>
</div>

---

**zvmail** lets you receive, organize, search, and send email for your **custom domain** from a fast, clean, Gmail-like workspace — without paying per-seat Google Workspace or Microsoft 365 fees.

Built as a TypeScript monorepo supporting two deployment architectures:

1. **Full-Cloud Serverless (`apps/cloud-worker`)** — Deploy the React UI, REST API, SQLite D1 database (500 MB per DB / 5 GB account free, no credit card required), and 24/7 Cloudflare Email Routing inbound handler as a **single Cloudflare Worker** accessible from anywhere on your custom domain (e.g., `https://mail.yourdomain.com`).
2. **Local-First Hybrid (`apps/edge-worker` + `apps/server`)** — Buffer inbound mail 24/7 on Cloudflare's free edge queue and sync raw `.eml` archives + SQLite FTS5 locally onto your own machine or home server.

---

## Key Features

- **Gmail-Inspired Material 3 Interface (Light & Dark):** Classic full-width single-line inbox or 3-pane split reading view, collapsible sidebar, floating compose modal with recipient chips & contact autocomplete, and Gmail keyboard shortcuts (`c`, `j`/`k`, `e`, `#`, `s`, `r`, `a`, `f`, `/`, `Cmd/Ctrl+K`).
- **Simple Single-Domain Configuration & Unlimited Aliases:** Configure 1 custom domain (via `wrangler.toml` / `.env` or directly in **Settings → Domain & Identities**) and send/receive with any number of aliases (`hello@`, `sales@`, `support@`, `billing@`, etc.) with automatic reply-identity matching and per-alias signatures.
- **24/7 Catch-All Inbound via Cloudflare Email Routing:** Receive email for any address on your domain, parsed via `postal-mime` with RFC 5322 threading (`In-Reply-To`, `References`, and subject fallback) and automatic un-archive on new replies.
- **Pluggable Outbound Relay APIs:** Bring your own free-tier transactional email relay — built-in support for **Brevo API**, **SMTP2GO API**, **Resend API**, **Custom HTTP Relay API** (configurable endpoint, auth header, and payload format), plus **SMTP** in local mode.
- **Live DNS & Deliverability Checker:** Built-in Cloudflare DNS-over-HTTPS (DoH) checker scoring **MX**, **SPF**, **DKIM**, and **DMARC** (0–100) right inside Settings.
- **Google Drive Archive Sync, Metadata Backup & Chunked Restore (100% Free):** Automatically archive inbound and outbound emails (`.eml` + `.json`) to your personal Google Drive via an HMAC-SHA256-signed Google Apps Script bridge that never expires. Includes one-click metadata backup (domain config, identities, labels, folder/star states) and an **idempotent chunked restore** with configurable chunk size (`3 / 5 / 10` per request), live progress bar, automatic retry, safe Stop control, and real-time activity logs.
- **Real-Time Cloudflare D1 Storage Monitor:** Simple percentage progress bar in the email sidebar (below Labels) with automatic color alerts (`<70%`, `70–84%`, `≥85%`) and a detailed segmented breakdown in **Settings → Cloud & Storage** (Messages, Raw `.eml` Blobs, Attachments, Indexes & Overhead, plus Google Drive backup coverage against the 500 MB D1 Free Tier limit).
- **Full-Text Search & Gmail Operators:** SQLite FTS5 search supporting `from:`, `to:`, `in:`, `has:attachment`, `is:unread`, and `is:starred`.
- **5-Second Undo-Send & Auto-Saved Drafts:** Cancel accidental sends before dispatch, with multi-file attachment uploads and `Ctrl+Enter` send shortcut.

---

## Architecture

### Full-Cloud Mode (Cloudflare Free Tier — $0/mo)

```mermaid
flowchart LR
  Sender["External Senders"] --> CFEmail["Cloudflare Email Routing<br/>(Catch-All Single Domain)"]
  CFEmail --> Worker["zvmail Cloud Worker<br/>(Hono API + Email Handler + SPA Assets)"]
  Browser["Browser (Desktop / Mobile)<br/>https://mail.yourdomain.com"] <--> Worker
  Worker <--> D1["Cloudflare D1 (500 MB / DB Free)<br/>Threads, Messages, FTS5, Chunked Blobs"]
  Worker -. Optional .-> R2["Cloudflare R2 (10 GB Free)<br/>Large Attachments up to 25 MB"]
  Worker -. Optional Sync & Restore .-> GDrive["Google Drive (15 GB Free)<br/>HMAC-Signed Apps Script Bridge"]
  Worker --> Relay["Outbound Relay API<br/>(Brevo / SMTP2GO / Resend / Custom HTTP)"]
  Relay --> Recipient["External Recipients"]
```

---

## Security Architecture

zvmail is hardened for public internet deployment out of the box:

| Layer | Protection |
| :--- | :--- |
| **Credential Vault** | Outbound relay API keys, SMTP credentials, and Google Drive bridge secrets are encrypted at rest with **AES-256-GCM** (random 12-byte IV, 128-bit auth tag) using `APP_MASTER_KEY` stored exclusively in Cloudflare Secrets. |
| **Authentication** | `HttpOnly`, `Secure`, `SameSite=Strict` HMAC-SHA256 session cookies using a domain-separated signing key, backed by **D1 server-side session revocation** on Sign Out. |
| **Brute-Force Protection** | IP-based login rate limiting in D1 (HMAC-hashed IPs; 5 failed attempts trigger a 15-minute `429` lockout with `Retry-After`). |
| **CSRF Defense** | Strict `Origin`, `Referer`, `Sec-Fetch-Site`, and `Content-Type` verification on all state-mutating API requests (`POST`, `PUT`, `PATCH`, `DELETE`). |
| **Email XSS & Privacy Isolation** | Inbound HTML is sanitized with **DOMPurify** and rendered inside `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` (no scripts, no same-origin) with `default-src 'none'` CSP and **remote tracking images blocked by default**. Forwarded HTML and signatures are sanitized before entering the composer. |
| **SSRF & Attachment Safety** | Custom HTTP relays strictly enforce `https://`, reject private/loopback/metadata IP ranges, validate header names, and reject `3xx` redirects (`redirect: 'manual'`). Google Drive bridge requests are signed with HMAC-SHA256 + timestamp anti-replay and only follow allowlisted `script.googleusercontent.com` redirects. Non-image downloads force `application/octet-stream` with `Content-Security-Policy: sandbox`. |
| **HTTP Security Headers** | Enforced on both SPA HTML and API routes: `Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Permissions-Policy`. |

---

## Quick Start (Cloudflare Free Tier)

Deploy your own private instance in ~5 minutes with **zero monthly cost** and **no credit card required** (`STORAGE_MODE = "d1_only"`).

### Prerequisites

- **Node.js 22+** and **pnpm** (`npm i -g pnpm`)
- A free [Cloudflare account](https://dash.cloudflare.com) with your domain using Cloudflare DNS

### 1. Clone & Install

```bash
git clone https://github.com/rochmanryeka/zvmail.git
cd zvmail
pnpm install
```

### 2. Authenticate with Cloudflare & Create D1 Database

```bash
pnpm --filter @zvmail/cloud-worker exec wrangler login
pnpm --filter @zvmail/cloud-worker exec wrangler d1 create zvmail-db
```

Copy the generated `database_id` into `apps/cloud-worker/wrangler.toml` (or copy `wrangler.toml` to a gitignored `wrangler.prod.toml`). Optionally configure your single domain directly in `[vars]` and uncomment `routes` to attach a custom subdomain such as `mail.yourdomain.com`:

```toml
routes = [
  { pattern = "mail.yourdomain.com", custom_domain = true }
]

[vars]
STORAGE_MODE = "d1_only"
MAX_OUTBOUND_ATTACHMENT_MB = "10"
MAIL_DOMAIN = "yourdomain.com"
MAIL_NAME = "zvmail"
MAIL_DEFAULT_EMAIL = "hello@yourdomain.com"
```

### 3. Run D1 Schema Migrations

```bash
pnpm --filter @zvmail/cloud-worker exec wrangler d1 migrations apply zvmail-db --remote
```

### 4. Configure Required Secrets

Generate a 64-character hex master key and store your secrets in Cloudflare Workers:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

pnpm --filter @zvmail/cloud-worker exec wrangler secret put APP_MASTER_KEY
pnpm --filter @zvmail/cloud-worker exec wrangler secret put ADMIN_PASSWORD
```

*(Optional: run `wrangler secret put SESSION_SECRET` to use an explicit session signing secret instead of deriving one from `APP_MASTER_KEY`.)*

### 5. Build & Deploy

```bash
pnpm deploy:cloud
```

*(If you keep a gitignored `apps/cloud-worker/wrangler.prod.toml` for your domain, run `pnpm deploy:cloud:prod`.)*

### 6. Enable Inbound Mail (Cloudflare Email Routing)

In your Cloudflare Dashboard for your domain:
1. Navigate to **Your Domain → Email → Email Routing** and enable it (Cloudflare automatically adds the required `MX` and `SPF` records).
2. Go to **Routing Rules → Catch-all address → Edit**.
3. Set **Action** to **Send to a Worker**, select your deployed Worker (`zvmail-cloud`), toggle **Active**, and **Save**.

Open your deployed URL, sign in with `ADMIN_PASSWORD`, and configure your domain (if not set via `MAIL_DOMAIN`), sender aliases, and outbound relay under **Settings & DNS**.

---

## Outbound Relay Providers (Free Tiers)

Cloudflare Workers do not send mail over raw port 25. zvmail routes outbound mail cleanly over HTTPS APIs with proper `Message-ID`, `In-Reply-To`, `References`, and `multipart/alternative` headers:

| Provider | Free Tier Allowance | Auth Header | Recommended DKIM Selector |
| :--- | :--- | :--- | :--- |
| **Brevo API** | 300 emails / day | `api-key` | `mail` |
| **SMTP2GO API** | 1,000 emails / month | `X-Smtp2go-Api-Key` | `s1` |
| **Resend API** | 3,000 emails / month | `Authorization: Bearer` | `resend` |
| **Custom HTTP Relay** | Any HTTPS relay API | Custom header & prefix | Configurable |
| **SMTP (Local Mode)** | Any SMTP relay (`587`/`465`) | Username & password | Configurable |

### DNS & Deliverability Checklist

Use the built-in **Settings → DNS & Deliverability** tab to verify a **100/100** score for your domain:

- **MX:** Automatically provisioned by Cloudflare Email Routing (`route1/2/3.mx.cloudflare.net`).
- **SPF:** Keep **strictly one** `v=spf1` TXT record for your domain, combining Cloudflare + your outbound relay (e.g., `v=spf1 include:_spf.mx.cloudflare.net include:spf.brevo.com ~all`).
- **DKIM:** Add the CNAME/TXT DKIM records provided by Brevo, SMTP2GO, or Resend.
- **DMARC:** Start with `v=DMARC1; p=none; rua=mailto:dmarc@yourdomain.com`, then upgrade to `p=quarantine` or `p=reject` after warm-up.

---

## Google Drive Archive Sync & Restore (Optional — 100% Free)

Back up every inbound and outbound email plus mailbox metadata to your Google Drive (15 GB free) without OAuth token expiry or Google Cloud billing:

1. Open [script.google.com](https://script.google.com) in your Google account, create a new project, and paste [`scripts/google-drive-bridge.gs`](scripts/google-drive-bridge.gs).
2. In zvmail, open **Settings → Google Drive**, click **Generate** to create a shared secret, and paste it into `FALLBACK_SHARED_SECRET` (or Script Properties `SHARED_SECRET`) in Apps Script.
3. Click **Deploy → New deployment → Web app** (*Execute as: Me*, *Who has access: Anyone*), authorize Drive access, and copy the `/exec` URL back into **Settings → Google Drive**.
4. Click **Save Drive Sync** → **Test Connection**.

**Drive folder layout:**
```text
zvmail Archive/
├── _backup/workspace-meta.json          # Domain config, identities, labels, folder/star states
└── <domain>/<YYYY>/<MM>/
    ├── inbound/<timestamp>_<slug>.eml + .json
    └── outbound/<timestamp>_<slug>.eml + .json
```

- **Safe Idempotent Restore:** Restoring from Drive automatically skips emails already in D1 (matched by `rfc_message_id` / `edge_id` — zero duplicates, never deletes existing mail).
- **Large Dataset Chunking:** Choose `3 / 5 / 10` emails per chunk (default `3` stays well under Cloudflare Free's 50 subrequests/request limit) with live progress bar, auto-retry, Stop button, and real-time activity log.

---

## Local Development & Testing

```bash
# Run typechecking across all workspaces
pnpm typecheck

# Run full unit, integration & security test suite
pnpm test

# Build all packages, web UI, and worker bundles
pnpm build

# Start local development server (API :4310 + Vite UI :5173)
pnpm dev

# Run single-process local production server on http://127.0.0.1:4310
pnpm start
```

---

## Keyboard Shortcuts

| Key | Action | Key | Action |
| :--- | :--- | :--- | :--- |
| `c` | Compose new message | `r` / `a` / `f` | Reply / Reply all / Forward |
| `j` / `k` | Next / Previous thread | `e` | Archive thread |
| `o` / `Enter` | Open selected thread | `#` | Move to Trash |
| `s` | Toggle star | `u` | Mark as unread |
| `/` | Focus search bar | `Ctrl/Cmd + K` | Command palette |
| `Ctrl/Cmd + Enter` | Send message (in composer) | `?` | Show shortcuts help |

---

## Project Structure

```text
zvmail/
├── apps/
│   ├── cloud-worker/   # All-in-one Cloudflare Worker (Hono API, D1, Email Routing, SPA Assets)
│   ├── web/            # React 19 + Vite + Tailwind CSS v4 + TipTap Gmail-like UI
│   ├── server/         # Optional local-first Node.js + better-sqlite3 + Maildir backend
│   └── edge-worker/    # Optional lightweight <10ms edge buffer worker for local hybrid mode
├── packages/
│   └── shared/         # Shared TypeScript DTOs, Zod validation, SSRF guards & search parser
├── schemas/            # Reference SQL schemas & API contracts
├── scripts/            # Google Apps Script Drive bridge (google-drive-bridge.gs) & local backup scripts
└── docs/               # Product requirements, system architecture, DB schema & API docs
```

---

## License

Released under the [MIT License](LICENSE).
