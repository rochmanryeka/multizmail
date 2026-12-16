# AGENTS.md — AI Coding Agent Operating Manual

You are implementing **MultiBiz Webmail**, a local-first, multi-business Gmail-like web application powered by **Cloudflare Email Routing + Cloudflare Email Worker (D1/R2 Edge Queue)** for 24/7 inbound reception and **Multi-Domain SMTP/API Relays** for high-deliverability outbound sending.

## 1. Mandatory Reading Order Before Writing Any Code

Before creating or modifying source files, read these documents in order:
1. `docs/01-PRD-PRODUCT-REQUIREMENTS.md`
2. `docs/02-SYSTEM-ARCHITECTURE.md`
3. `docs/03-DATABASE-SCHEMA.md` & `schemas/cloudflare-d1.sql` & `schemas/local-sqlite.sql`
4. `docs/04-API-CONTRACT.md` & `schemas/api-types.ts`
5. `tasks/MASTER-EXECUTION-PLAN.md`

Then execute **strictly one phase at a time** from `tasks/PHASE-01-MONOREPO-AND-DB.md` through `tasks/PHASE-06-TESTING-HARDENING-OPS.md`.

---

## 2. Locked Tech Stack (Do Not Substitute Without Asking)

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| Monorepo & Package Manager | `pnpm` workspaces + TypeScript 5.x (strict mode) | Shared types & Zod validation across edge, server, and web |
| Edge Inbound Worker | Cloudflare Workers (`wrangler`), D1 (SQLite), R2 (optional) | 100% Free Tier compatible, <10ms CPU execution budget |
| Local Backend Server | Node.js 22+ LTS, `hono` (with `@hono/node-server`), `better-sqlite3` | Fast, clean, native TypeScript, WAL mode + FTS5 full-text search |
| MIME Parsing & Building | `postal-mime` (inbound parse), `nodemailer` / `mailcomposer` (outbound) | Battle-tested RFC 5322 & multipart/alternative compliance |
| Encryption & Validation | Node built-in `crypto` (AES-256-GCM, HMAC-SHA256), `zod` | Zero-dependency strong cryptography |
| Frontend Web App | React 19, Vite, TypeScript, Tailwind CSS v4, Shadcn UI (Radix), `lucide-react` | Clean, accessible, Gmail/Linear-inspired product UI |
| State & Data Fetching | `@tanstack/react-query` v5 + SSE (`EventSource`) | Optimistic UI updates & instant inbox sync |
| Rich Text Composer | `@tiptap/react` + `@tiptap/starter-kit` + `@tiptap/extension-link` | Reliable HTML + plain-text dual output |
| HTML Email Sanitization | `dompurify` + strict sandboxed `<iframe>` (`sandbox="allow-popups allow-popups-to-escape-sandbox"`) | Zero-XSS email viewing & remote tracking-pixel blocking |
| Testing | `vitest` (unit + integration) + Playwright (optional E2E smoke) | Fast deterministic verification per phase |

---

## 3. Non-Negotiable Engineering Guardrails

1. **Edge Worker CPU Budget (<10ms Free Tier):**
   - NEVER run heavy MIME/attachment parsing inside `apps/edge-worker`.
   - The Edge Worker MUST only extract lightweight envelope metadata (`from`, `to`, `subject`, `message-id`, `size`), store raw `.eml` bytes into R2 (or base64 chunks in D1 when `STORAGE_MODE=d1_only`), insert a queue row in D1, and optionally fire a 4-second timeout webhook ping via `ctx.waitUntil()`.
2. **Zero Data Loss & Idempotency:**
   - The local server MUST save the raw `.eml` file to local Maildir AND commit the parsed message/thread to SQLite **before** sending `POST /api/edge/ack` to purge Cloudflare cache.
   - All sync ingestion MUST be idempotent on `edge_id` and `rfc_message_id` (re-pulling the same message must never create duplicates).
3. **Strict Multi-Business Isolation & Smart Reply:**
   - Every message, thread, draft, and identity belongs to a `business_id`.
   - Replying to an email MUST default the `From` identity to the exact receiving identity/business of that thread (never leak Business A's address when replying to Business B's client).
4. **Anti-Spam Outbound Compliance:**
   - NEVER attempt direct port 25 SMTP delivery from localhost.
   - All outbound mail MUST go through configured per-business providers (`smtp`, `resend`, `brevo`, `ses`).
   - Every outbound email MUST include: valid RFC 5322 `Message-ID` matching sender domain, `Date`, `MIME-Version`, `multipart/alternative` (both `text/plain` and `text/html`), and proper `In-Reply-To` + `References` headers on replies.
5. **Security & Secrets:**
   - NEVER store plaintext SMTP passwords or API keys in SQLite. Always encrypt with AES-256-GCM using `APP_MASTER_KEY` from `.env`.
   - NEVER render untrusted email HTML directly inside the main React DOM without DOMPurify + sandboxed iframe + remote image blocking by default.
   - Validate HMAC-SHA256 signature on incoming Cloudflare Tunnel webhook pings (`X-Edge-Signature` + timestamp anti-replay window of 5 minutes).

---

## 4. Phase Execution Protocol

For every phase in `tasks/PHASE-0X-*.md`:
1. Announce the phase being implemented and list files to create/modify.
2. Implement the code cleanly with strict TypeScript types (zero `any` unless justified and commented).
3. Run all verification commands listed in the phase's **Verification Gate** (`pnpm typecheck`, `pnpm test`, `pnpm build`, curl smoke tests).
4. Do NOT move to the next phase until the current phase passes 100% of its verification checks.
5. Update `PROGRESS.md` (create it at project root during Phase 1) marking completed items and noting any deviations.
