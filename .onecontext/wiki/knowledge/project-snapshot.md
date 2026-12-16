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
updated_at: "2026-12-16T04:14:16.334Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `1b53f315fc`
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.13 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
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
- `test/` — brain.test.mjs, core.test.mjs, e2e-hooks-and-ui.test.mjs, mcp-and-installer.test.mjs, qa-hardening.test.mjs, relations.test.mjs, remote-db.test.mjs, repo-snapshot.test.mjs, savings.test.mjs, update.test.mjs
- `web/` — api/, docs/, evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, index.html, launch/, logo-black.svg, logo.svg, … (13 entries)
- Root files: `BENCHMARKS.md`, `CONTRACT.md`, `LICENSE`, `README.md`, `package.json`

## Recent commits

- 1b53f31 2026-12-16 Update project memory snapshot
- 0626450 2026-12-16 UI: polish Black & White theme contrast, clean circular graph clarity, and mobile bottom sheet
- e825cf3 2026-12-16 UI: tighten boxy Obsidian Ledger right inspector, Token Meter card, and legend plate
- bfe6808 2026-12-16 Launch kit: embed 45s 1080p 60fps launch video player and download on /launch/
- f30463f 2026-12-16 Launch kit: add X brand kit assets, OG social card, and full multi-channel war room on /launch/
- b137dfb 2026-12-15 UI: switch graph nodes and legend markers to circular across landing page and local app
- 362beeb 2026-12-15 Web: upgrade Section 04 to interactive 5-vault Obsidian Ledger knowledge graph and Token Meter
- f86bb9b 2026-12-15 UI: full-page ambient dot field, monumental footer, and Obsidian Ledger local graph app
- 7378a1c 2026-12-15 Website: remove duplicate hero logo, frameless particle field, no extra boxes, keep pricing on /pricing/
- 9333d4b 2026-12-15 Website: rebuild main landing page in Obsidian Ledger style matching /launch/ plates
- d4f4a1c 2026-12-15 Update project memory snapshot
- 76dd749 2026-12-15 Update project memory snapshot

<!-- onecontext:repo-head 1b53f315fcdb21448adf91df4830e7e84c2062ad -->
