# Prompt Audit QA & Keamanan — Jalankan Setelah Phase 06 Selesai

Salin teks di bawah ini ke AI Coding Agent setelah seluruh fase implementasi selesai untuk melakukan audit menyeluruh:

```text
Perform a comprehensive Security, Deliverability, and Reliability Audit of the implemented MultiBiz Webmail codebase against `AGENTS.md` and `docs/01` through `docs/08`.

Check and verify with automated tests or concrete inspection:
1. **Cloudflare Edge Worker CPU & Data Safety:**
   - Confirm no heavy MIME parsing runs inside `apps/edge-worker`.
   - Confirm both `d1_only` (chunked base64) and `r2` modes work and purge cleanly on `POST /api/edge/ack`.
   - Confirm webhook failure/timeout never causes inbound email bounce.
2. **Sync Idempotency & Threading:**
   - Confirm duplicate `edge_id` pulls do not duplicate messages.
   - Confirm `In-Reply-To` and `References` link replies to the right thread and un-archive archived threads.
3. **Multi-Business Isolation & Smart Reply:**
   - Confirm replying to an email received by Business B defaults `From:` to Business B's matching identity and signature, never Business A.
4. **Anti-Spam Outbound Compliance:**
   - Inspect generated raw MIME from `mime-builder.ts`: confirm custom domain `Message-ID`, `multipart/alternative` (`text/plain` + `text/html`), valid `In-Reply-To`/`References`, and zero `localhost` leakage.
5. **Security Hardening:**
   - Confirm SMTP/API credentials are AES-256-GCM encrypted in SQLite and never logged or returned in plaintext via API.
   - Confirm untrusted HTML emails are sanitized with DOMPurify, rendered in sandboxed `<iframe>`, and external `<img>` tags are blocked by default.
   - Confirm local server binds to `127.0.0.1` and HMAC-SHA256 webhook verification uses constant-time comparison + timestamp anti-replay.

Fix any issues found, re-run `pnpm typecheck`, `pnpm test`, and `pnpm build`, and output a concise final audit report.
```
