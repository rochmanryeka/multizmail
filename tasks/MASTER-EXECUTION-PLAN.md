# Master Execution Plan — MultiBiz Webmail

AI Agent wajib mengeksekusi proyek ini secara berurutan dari **Phase 1** hingga **Phase 6**. Jangan melompat fase sebelum seluruh *Verification Gate* pada fase aktif lulus 100%.

---

## Ringkasan Fase & Estimasi Struktur

| Fase | File Instruksi | Fokus Utama | Verification Gate |
| :--- | :--- | :--- | :--- |
| **Phase 1** | `tasks/PHASE-01-MONOREPO-AND-DB.md` | Setup `pnpm` monorepo, `packages/shared`, SQLite client + WAL + FTS5 migration, AES-256-GCM vault | `pnpm typecheck` & unit test DB + FTS5 + Vault lulus |
| **Phase 2** | `tasks/PHASE-02-CLOUDFLARE-EDGE-WORKER.md` | Cloudflare Email Worker (`email()` + `fetch()`), dual storage (`r2` & `d1_only`), Bearer auth, HMAC webhook ping | Unit test Worker (`email`, `pending`, `raw`, `ack`, chunking) lulus |
| **Phase 3** | `tasks/PHASE-03-LOCAL-SYNC-AND-PARSER.md` | Sync Engine, `postal-mime` parser, Maildir & Attachment writer, ThreadResolver, Hybrid Tunnel webhook endpoint, SSE hub | Integration test ingest `.eml` multipesan + idempotency + threading lulus |
| **Phase 4** | `tasks/PHASE-04-OUTBOUND-SMTP-ROUTER.md` | RFC 5322 MIME builder, Multi-domain router (SMTP/Resend/Brevo), 5s Undo-Send queue, Retry backoff, DNS Health Checker, full REST API | Unit & integration test MIME headers, Undo-Send, & REST API CRUD lulus |
| **Phase 5** | `tasks/PHASE-05-GMAIL-WEBAPP-UI.md` | React 19 + Vite + Tailwind + Shadcn 3-pane Gmail UI, Business Switcher, Sandboxed Reader, TipTap Composer, Shortcuts, Settings & DNS UI | `pnpm build` tanpa error + UI smoke test berjalan mulus |
| **Phase 6** | `tasks/PHASE-06-TESTING-HARDENING-OPS.md` | Security audit (XSS, HMAC, Path Traversal), E2E mock sync flow, backup script, static serving mode, final README | Seluruh test suite hijau + checklist keamanan 100% |

---

## Aturan Pelacakan Progres
Buat file `PROGRESS.md` di root proyek pada awal Phase 1 dan perbarui status `[x]` setiap selesai satu fase beserta ringkasan hasil test.
