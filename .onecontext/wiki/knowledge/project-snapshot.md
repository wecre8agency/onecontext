---
id: "project:onecontext-8a8aa5:knowledge:project-snapshot"
slug: "project-snapshot"
title: "Project snapshot"
type: "knowledge"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "verified"
triggers:
  - "project snapshot"
  - "project structure"
  - "repo structure"
  - "architecture"
  - "how to run"
  - "how to test"
  - "recent commits"
  - "what is this repo"
  - "@wecre8agency/onecontext"
domains: []
tools: []
anchors: []
evidence: []
tags:
  - "repo-snapshot"
  - "auto"
anchorCommits: {}
last_verified_at: "2026-12-15T08:54:02.557Z"
updated_at: "2026-12-16T14:58:29.176Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `d415122201`
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.19 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
- **Node:** >=22.5.0
- **Scripts:** `npm run test` (node --test test/*.test.mjs), `npm run daemon` (node ./bin/onecontext.mjs daemon start), `npm run postinstall` (node bin/postinstall.mjs)
- **Dependencies:** none (zero-dependency)
- **CLI:** `onecontext`, `oc`

## What it is

---
- **Learns once.** Tell your AI tool a rule or preference ("keep in mind…", "from now on…", "whenever you…", "I prefer…", a list, or a screenshot of rules) and it is saved. Every later session recalls it; you never repeat yourself.
- **Connects what it learns, when it matters.** After a save, OneContext points the agent to notes that may be connected (same project, other projects, your personal notes). The agent links one only when it truly relates (`onecontext link "Checkout flow" "Payments API" --as "depends on"`); nothing is linked automatically.
- **Remembers.** Project knowledge, decisions and step-by-step workflows, saved as plain Markdown on your machine.
- **Recalls on its own.**

## README sections

- What it does
- Install
- Supported AI tools
- Use it
- Example: teach a workflow once
- Database support
- Connect PostgreSQL
- Pro and Team plans
- Privacy
- Update and uninstall
- Troubleshooting
- Where things are stored
- How memory is organised
- MCP tools

## Layout

- `bin/` — onecontext.mjs, postinstall.mjs
- `pitch-deck/` — OneContext-Nosana-Grants-Deck.pdf, assets/, build-deck.mjs, fonts/, philosophy.md
- `plugin/` — README.md, hooks/, skills/
- `scripts/` — billing-sandbox.mjs
- `src/` — cli/, core/, daemon/, hooks/, mcp/, ui/
- `test/` — billing.test.mjs, brain.test.mjs, core.test.mjs, dodo-live.test.mjs, e2e-hooks-and-ui.test.mjs, mcp-and-installer.test.mjs, qa-hardening.test.mjs, relations.test.mjs, remote-db.test.mjs, repo-snapshot.test.mjs, … (13 entries)
- `web/` — api/, billing/, docs/, evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, index.html, launch/, logo-black.svg, … (14 entries)
- Root files: `BENCHMARKS.md`, `CONTRACT.md`, `LICENSE`, `README.md`, `package.json`

## Recent commits

- d415122 2026-12-16 Update project memory snapshot
- de31e88 2026-12-16 Add paid plans: Dodo Payments billing, encrypted cloud sync, team vaults
- b1dff59 2026-12-16 Update project memory snapshot
- 14c7e11 2026-12-16 Release 0.4.19: agents relate notes when it matters (optional), never the wrong page
- ad12beb 2026-12-16 Update project memory snapshot
- 908fb03 2026-12-16 Release 0.4.18: learn preferences in any wording, relate notes across projects
- baf6196 2026-12-16 Release 0.4.17: learn rules from screenshots, lists and "keep in mind"
- 52f08ad 2026-12-16 Pitch deck: update Shreyash photo/bio/links and use hello@wecre8agency.com only
- d5c435e 2026-12-16 Pitch deck: remove footer stamp and benchmark caveats for cleaner slides
- 1c813d4 2026-12-16 Pitch deck: add 5-page Obsidian Ledger Nosana Grants PDF and host on /launch/
- 75107c1 2026-12-16 Update project memory snapshot
- 381b602 2026-12-16 Update project memory: session notes and snapshot

<!-- onecontext:repo-head d4151222012b038a66d8f032a084db38357540ca -->
