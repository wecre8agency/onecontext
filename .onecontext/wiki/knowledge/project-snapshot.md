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
updated_at: "2026-12-24T08:32:31.524Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `c4456bc93c`
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.55 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
- **Node:** >=20.0.0
- **Scripts:** `npm run test` (node --test test/*.test.mjs), `npm run daemon` (node ./bin/onecontext.mjs daemon start), `npm run postinstall` (node bin/postinstall.mjs)
- **Dependencies:** none (zero-dependency)
- **CLI:** `onecontext`, `oc`

## What it is

---
- **Travels across tools.** `CLAUDE.md` and `.cursor/rules` only work inside one tool. OneContext is one vault that every connected harness reads, so a rule taught in Claude Code is recalled in Codex, Cursor and OpenCode.
- **Learns once.** Tell your AI tool a rule or preference ("keep in mind…", "from now on…", "whenever you…", "I prefer…", a list, or a screenshot of rules) and it is saved. Every later session recalls it; you never repeat yourself.
- **Connects what it learns, when it matters.** After a save, OneContext points the agent to notes that may be connected (same project, other projects, your personal notes). The agent links one only when it truly relates (`onecontext link "Ch

## README sections

- What it does
- Install
- Tool support matrix (42 AI tools + Chrome extension)
- Use it
- Example: teach a workflow once
- Keep memory clean
- Database support
- Connect PostgreSQL
- Pro and Team plans
- Why pay when Markdown fits in Git?
- Privacy
- Update and uninstall
- Troubleshooting
- Where things are stored

## Layout

- `bin/` — onecontext.mjs, postinstall.mjs
- `extensions/` — chrome-usage/
- `macos/` — OneContextBar.swift
- `pitch-deck/` — OneContext-Nosana-Grants-Deck.pdf, assets/, build-deck.mjs, fonts/, philosophy.md
- `plugin/` — README.md, hooks/, skills/
- `scripts/` — billing-sandbox.mjs
- `src/` — cli/, core/, daemon/, hooks/, mcp/, ui/
- `test/` — account-login.test.mjs, account-web.test.mjs, all-42-agents.test.mjs, antigravity.test.mjs, auto-learn.test.mjs, billing.test.mjs, brain.test.mjs, cli-ui.test.mjs, command-filters.test.mjs, command-fixtures.mjs, … (38 entries)
- `web/` — account.js, api/, assets/, billing/, docs/, evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, index.html, … (21 entries)
- Root files: `BENCHMARKS.md`, `CONTRACT.md`, `LICENSE`, `README.md`, `package.json`

## Recent commits

- c4456bc 2026-12-24 Release 0.4.55: trims survive restarts, 7-day bar, stricter re-fetch rate
- 0a0c472 2026-12-24 14-day chart: recall gets its own scale below the line
- 7bc9ef7 2026-12-24 Update project memory snapshot
- 26a38b0 2026-12-24 Release 0.4.54: pop-up trackpad zoom, onecontext start, cleaner header
- c2f5c25 2026-12-24 Pop-up: named graph, faster trackpad zoom, calmer Share and tools
- a687497 2026-12-24 Update project memory snapshot
- 5a30a3d 2026-12-24 Release 0.4.53: calmer pop-up nav, shorter Mac bar
- 199a0d8 2026-12-24 Mac bar: shorter label, "27% of 1.3B"; full wording on hover
- 36a0121 2026-12-24 Update project memory snapshot
- 57a93f4 2026-12-24 Release 0.4.52: balanced, recoverable token saving; simple "% saved" bar and card
- 1b583e5 2026-12-24 Merge remote-tracking branch 'origin/main' into token-saving-recoverable
- f696d64 2026-12-24 Website: pricing is its own page again

<!-- onecontext:repo-head c4456bc93c8027891f8d5b37ca4a3520a4263459 -->
