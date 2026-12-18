---
name: onecontext-learn
description: Cold-start a new project: read the repo once and write real OneContext notes (Architecture overview, Dev runbook, Conventions, Decision log, one note per main module) so recall answers "how do I run the tests here?" right away. Use on a fresh project, when the vault only holds starter pages, or when the user asks to "learn this repo".
---

Teach OneContext this project in one pass, with the user's consent and no extra API key.

1. Plan first: call `onecontext_learn` with `mode: "plan"` (CLI: `onecontext learn --dry-run`). Show the user the sources found, the planned notes and the one-time cost, e.g. "About 4,200 tokens, once (12 sources -> 6 notes)". Ask before going on.
2. On yes, call `onecontext_learn` with `mode: "apply"` (CLI: `onecontext learn --yes`). It reads README and docs, manifests and scripts, CI and Docker config, `.env.example` variable names only (never values), git history, agent rule files (`CLAUDE.md`, `AGENTS.md`, `.cursorrules`, ...) and Claude Code project memory, then writes the notes, reindexes and records the one-time cost in the Token Meter.
3. Trust the safety rules: secrets are redacted before anything is written, generic starter pages are replaced, notes a person wrote or edited are reported as `preserved (user-edited)` and never overwritten, and a re-run with nothing new changes nothing.
4. Optional enrichment: if you already know something durable the scan could not see (a non-obvious flow, why a decision was made), add it with `onecontext_teach` on a separate page and link it to `[[architecture-overview]]` or `[[dev-runbook]]`. Never paste secrets.
5. Reply with the notes created, updated, unchanged and preserved, and suggest a check such as asking "how do I run the tests here?".
