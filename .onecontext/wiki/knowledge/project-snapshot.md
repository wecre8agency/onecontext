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
updated_at: "2026-12-15T15:09:25.055Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `a32320ceba`
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.10 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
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

- a32320c 2026-12-15 Update project memory snapshot
- 27a721a 2026-12-15 Replace badge icons with Obsidian-style line icons
- 58a7337 2026-12-15 Update project memory snapshot
- fee0240 2026-12-15 Make the graph UI dark mode look like Obsidian
- 055457b 2026-12-15 Launch kit: 5 PH gallery slides, /launch/ kit page, live SMTP waitlist API, MIT LICENSE, and BENCHMARKS.md
- 6825451 2026-12-15 Website: use official SVG brand logos for Claude Code, Codex, Cursor, and OpenCode
- fb30d81 2026-12-15 Website: dial down particle distortion intensity and calm hover data streams
- bbe2fd0 2026-12-15 Website: deep volumetric 3D curl-noise particle field with major cursor distortion and hover data streams
- d1e4fb3 2026-12-15 Website: pure monochrome 3D particle-sphere living memory field
- e1afbd5 2026-12-15 Website: enable trailingSlash in vercel.json so /docs/ and /pricing/ resolve cleanly
- 289d39d 2026-12-15 Website: monochrome spiral/wavy real-vault graph with real CLI logos + separate /pricing page
- 8d57f3c 2026-12-15 Update project memory snapshot

<!-- onecontext:repo-head a32320cebaaec5cfb6b6041e42b574dded28b7a3 -->
