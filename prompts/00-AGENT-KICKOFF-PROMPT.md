# Prompt Kickoff — Copy & Paste ke AI Coding Agent Anda

Salin teks di dalam blok kode di bawah ini dan kirimkan ke AI Coding Agent Anda (Claude Code, Gemini CLI, OpenCode, Cursor, dll.) di dalam folder proyek hasil ekstrak `.zip` ini:

```text
You are tasked with building the complete **MultiBiz Webmail** application defined in this repository blueprint.

First, read `AGENTS.md`, `tasks/MASTER-EXECUTION-PLAN.md`, all specification files in `docs/`, and all schema contracts in `schemas/`.

Then execute the implementation **strictly phase-by-phase** starting with `tasks/PHASE-01-MONOREPO-AND-DB.md` through `tasks/PHASE-06-TESTING-HARDENING-OPS.md`.

Rules:
1. Follow the locked tech stack and engineering guardrails in `AGENTS.md` strictly.
2. Do NOT skip any Verification Gate. After finishing each phase, run typecheck, tests, and build commands, report the exact results, update `PROGRESS.md`, and then proceed to the next phase (or pause if you need a decision from me).
3. Prioritize zero-data-loss sync, clean Gmail-like multi-business UX, strict HTML email sanitization (XSS + tracking-pixel blocking), and RFC 5322 anti-spam outbound compliance.

Start now by reading the specs, summarizing your implementation plan briefly, and executing Phase 01.
```
