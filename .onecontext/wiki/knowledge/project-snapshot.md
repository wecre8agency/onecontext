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
updated_at: "2026-12-15T15:28:26.901Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `e9b3680c95` (6 uncommitted changes when captured)
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.12 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
- **Node:** >=22.5.0
- **Scripts:** `npm run test` (node --test test/*.test.mjs), `npm run daemon` (node ./bin/onecontext.mjs daemon start), `npm run postinstall` (node bin/postinstall.mjs)
- **Dependencies:** none (zero-dependency)
- **CLI:** `onecontext`, `oc`

## What it is

---
- **Remembers.** Project knowledge, decisions and step-by-step workflows, saved as plain Markdown on your machine.
- **Recalls on its own.** The right notes are handed to your AI tool before each prompt and tool call. You don't have to ask.
- **Saves tokens.** Long command and test output is stored on disk; the AI gets a short summary instead.
- **Shows a graph.** Browse, search and edit your memory in a local web UI.

## README sections

- What it does
- Install
- Supported AI tools
- Use it
- Example: teach a workflow once
- Database support
- Connect PostgreSQL
- Privacy
- Update and uninstall
- Troubleshooting
- Where things are stored
- How memory is organised
- MCP tools
- Claude Code hooks

## Layout

- `bin/` — onecontext.mjs, postinstall.mjs
- `plugin/` — README.md, hooks/, skills/
- `src/` — cli/, core/, daemon/, hooks/, mcp/, ui/
- `test/` — brain.test.mjs, core.test.mjs, e2e-hooks-and-ui.test.mjs, mcp-and-installer.test.mjs, qa-hardening.test.mjs, relations.test.mjs, remote-db.test.mjs, repo-snapshot.test.mjs, update.test.mjs
- `web/` — api/, docs/, evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, index.html, launch/, logo-black.svg, logo.svg, … (12 entries)
- Root files: `BENCHMARKS.md`, `CONTRACT.md`, `LICENSE`, `README.md`, `package.json`

## Recent commits

- e9b3680 2026-12-15 Update project memory snapshot
- 00ee1d0 2026-12-15 Redesign the nav bar as an Obsidian-style ribbon
- 3a23063 2026-12-15 Update project memory snapshot
- 6c2be3a 2026-12-15 Update project memory snapshot
- 3a39e77 2026-12-15 Fix Graph and Doc views stuck at the dragged split width
- 2cba334 2026-12-15 Update project memory snapshot
- 21bf6eb 2026-12-15 Update project memory snapshot
- e2acb6c 2026-12-15 Release 0.4.11
- a32320c 2026-12-15 Update project memory snapshot
- 27a721a 2026-12-15 Replace badge icons with Obsidian-style line icons
- 58a7337 2026-12-15 Update project memory snapshot
- fee0240 2026-12-15 Make the graph UI dark mode look like Obsidian

<!-- onecontext:repo-head e9b3680c95164cdc6329c5906d133461a7c3c5f6 -->
