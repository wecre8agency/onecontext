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
updated_at: "2026-12-24T06:59:57.305Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `77f89bee92`
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.51 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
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
- `test/` — account-login.test.mjs, account-web.test.mjs, all-42-agents.test.mjs, antigravity.test.mjs, auto-learn.test.mjs, billing.test.mjs, brain.test.mjs, cli-ui.test.mjs, command-filters.test.mjs, command-fixtures.mjs, … (37 entries)
- `web/` — account.js, api/, assets/, billing/, docs/, evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, index.html, … (20 entries)
- Root files: `BENCHMARKS.md`, `CONTRACT.md`, `LICENSE`, `README.md`, `package.json`

## Recent commits

- 77f89be 2026-12-24 Website: pricing on the landing page, account as a card, bill downloads
- 8095305 2026-12-24 0.4.51: website login and account page; usage ping actually sends
- b4d2178 2026-12-24 Release 0.4.50: log in with Google from the CLI
- 3c3b901 2026-12-21 Privacy policy and terms pages; footer and docs reflect sign-in
- dfac216 2026-12-21 CLI login with Google: onecontext login / logout / whoami / telemetry
- 88acd85 2026-12-21 Update project memory snapshot
- 4186679 2026-12-21 Release 0.4.49: full note opens on the right in the popup; share tests match the new card
- e43eaaf 2026-12-21 Release 0.4.48: share card right panel shows where the savings came from
- d36ab90 2026-12-21 Release 0.4.47: notes open in a right-side panel in the popup
- abc0d97 2026-12-21 Release 0.4.46: remove the close button from the floating bar
- e91feca 2026-12-21 Release 0.4.45: cleaner note card in the popup
- e1756ea 2026-12-21 Release 0.4.44: one-command memory fixes, shorter update, popup fixes

<!-- onecontext:repo-head 77f89bee92e264f1eb09422efca2b3439a135ec5 -->
