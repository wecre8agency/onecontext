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
updated_at: "2026-12-17T02:12:50.083Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `c29cca1639`
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.21 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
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
- `test/` — billing.test.mjs, brain.test.mjs, core.test.mjs, dodo-live.test.mjs, e2e-hooks-and-ui.test.mjs, firewall-context.test.mjs, mcp-and-installer.test.mjs, qa-hardening.test.mjs, relations.test.mjs, remote-db.test.mjs, … (18 entries)
- `web/` — api/, billing/, docs/, evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, index.html, launch/, logo-black.svg, … (16 entries)
- Root files: `BENCHMARKS.md`, `CONTRACT.md`, `LICENSE`, `README.md`, `package.json`

## Recent commits

- c29cca1 2026-12-17 OneContext Bar: make Start actually start the daemon
- a0b7529 2026-12-17 Expand token firewall (4KB, Grep/Glob/Web/Codex) and add measured multi-turn context impact
- 1d4db8b 2026-12-17 Update project memory snapshot
- 831aa2d 2026-12-17 Release 0.4.21: keep the graph readable when dragging the split bar
- 5290beb 2026-12-17 Add real per-agent/model usage scanner, Consumption UI tab, local Chrome credit tracker, and cleaner share card
- 7e36042 2026-12-17 Update project memory snapshot
- fd066ec 2026-12-17 HUD: add 1-click edge collapse tab, global Option+Shift+O hide/unhide hotkey, right-click menu, and LaunchServices relaunch retry
- 437f11d 2026-12-17 Add floating full-screen Obsidian HUD pill, native share popup, and macOS install auto-start
- 890c7ae 2026-12-17 Add dynamic Vercel X share card (/s + /api/card.png) and wire into Post on X
- d3a4703 2026-12-17 Add ON/OFF pause toggle, top-bar & meter refresh, Claude statusLine, macOS menu bar pill, and animated X share card
- b2ebdbe 2026-12-17 Release 0.4.20
- 3218361 2026-12-17 Harden runtime, recall, sync conflicts, Cursor hooks, Node 20 fallback, and honest web/pricing positioning

<!-- onecontext:repo-head c29cca1639e904aea28ae1d1573de371e7d005c1 -->
