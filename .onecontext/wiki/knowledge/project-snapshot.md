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
updated_at: "2026-12-18T06:42:19.481Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `4e10d59b3b`
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.33 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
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
- Tool support matrix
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
- `test/` — antigravity.test.mjs, billing.test.mjs, brain.test.mjs, command-filters.test.mjs, command-fixtures.mjs, core.test.mjs, dodo-live.test.mjs, e2e-hooks-and-ui.test.mjs, firewall-context.test.mjs, firewall-v2.test.mjs, … (27 entries)
- `web/` — api/, billing/, docs/, evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, index.html, launch/, logo-black.svg, … (16 entries)
- Root files: `BENCHMARKS.md`, `CONTRACT.md`, `LICENSE`, `README.md`, `package.json`

## Recent commits

- 4e10d59 2026-12-18 Release 0.4.33: recall notes once per session, and per-command output filters
- a66acf0 2026-12-18 Update project memory snapshot
- 07a4090 2026-12-18 Send recalled notes once, and trim tool output per command
- 69e40c1 2026-12-18 Release 0.4.32: compact 660x480 pill Data/Graph/Share popup, Usage & Savings card, and onecontext learn
- 01dfc3f 2026-12-18 Add compact 660x480 pill Data/Graph/Share popup, Usage & Savings share card, and onecontext learn
- bb3cab0 2026-12-18 Update project memory snapshot
- bc38873 2026-12-18 Release 0.4.31: session banner in Codex and any terminal
- 2fe9815 2026-12-18 Release 0.4.30: every graph node is a circle
- a4d4440 2026-12-18 Update project memory snapshot
- 11c45a3 2026-12-18 Release 0.4.29: dot-grid canvas behind the memory graph
- 2b67282 2026-12-18 Update project memory snapshot
- 39b1bdd 2026-12-18 Release 0.4.28: centred graph core, solid title, original text rows

<!-- onecontext:repo-head 4e10d59b3b8f95cc3d8ded10aaa781447c7883e6 -->
