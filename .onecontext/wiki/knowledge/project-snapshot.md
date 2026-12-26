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
updated_at: "2026-12-26T18:47:54.417Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `6a677dd5ee`
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.56 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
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
- `test/` — account-login.test.mjs, account-web.test.mjs, all-42-agents.test.mjs, antigravity.test.mjs, auto-learn.test.mjs, billing.test.mjs, brain.test.mjs, cli-ui.test.mjs, command-filters.test.mjs, command-fixtures.mjs, … (40 entries)
- `web/` — 404.html, account.js, api/, assets/, billing/, docs/, evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, … (26 entries)
- Root files: `BENCHMARKS.md`, `CONTRACT.md`, `LICENSE`, `README.md`, `package.json`

## Recent commits

- 6a677dd 2026-12-27 Update project memory snapshot
- 8dd45dc 2026-12-27 Sharper memory, a sync that cannot get stuck, and a cheaper proxy
- 2bafc20 2026-12-27 Website: robots, sitemap, llms.txt, app details, PNG icon and a link to WECRE8
- b52ee00 2026-12-26 Update project memory snapshot
- 060db36 2026-12-26 Update project memory snapshot
- f06dd41 2026-12-26 Website home: bring back some of the text
- 91772f4 2026-12-26 Update project memory snapshot
- 090c0bc 2026-12-26 Website home: far less text
- 890860c 2026-12-26 Update project memory snapshot
- 8c5328d 2026-12-26 Website: phone layout for every page and a real 404
- 728a2ce 2026-12-24 Update project memory snapshot
- 8f429d9 2026-12-24 Update project memory snapshot

<!-- onecontext:repo-head 6a677dd5eebfdfaed0f33a334d3c0dd76884a224 -->
