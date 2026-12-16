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
updated_at: "2026-12-16T09:18:31.237Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `908fb03fd7`
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.18 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
- **Node:** >=22.5.0
- **Scripts:** `npm run test` (node --test test/*.test.mjs), `npm run daemon` (node ./bin/onecontext.mjs daemon start), `npm run postinstall` (node bin/postinstall.mjs)
- **Dependencies:** none (zero-dependency)
- **CLI:** `onecontext`, `oc`

## What it is

---
- **Learns once.** Tell your AI tool a rule or preference ("keep in mind…", "from now on…", "whenever you…", "I prefer…", a list, or a screenshot of rules) and it is saved. Every later session recalls it; you never repeat yourself.
- **Connects what it learns.** Agents relate notes inside a project, across projects and with your personal notes (`onecontext link "Checkout flow" "Payments API" --as "depends on"`).
- **Remembers.** Project knowledge, decisions and step-by-step workflows, saved as plain Markdown on your machine.
- **Recalls on its own.** The right notes are handed to your AI tool before each prompt and tool call. You don't have to ask.
- **Saves tokens.** Long command and te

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
- `pitch-deck/` — OneContext-Nosana-Grants-Deck.pdf, assets/, build-deck.mjs, fonts/, philosophy.md
- `plugin/` — README.md, hooks/, skills/
- `src/` — cli/, core/, daemon/, hooks/, mcp/, ui/
- `test/` — brain.test.mjs, core.test.mjs, e2e-hooks-and-ui.test.mjs, mcp-and-installer.test.mjs, qa-hardening.test.mjs, relations.test.mjs, remote-db.test.mjs, repo-snapshot.test.mjs, savings.test.mjs, teaching.test.mjs, … (11 entries)
- `web/` — api/, docs/, evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, index.html, launch/, logo-black.svg, logo.svg, … (13 entries)
- Root files: `BENCHMARKS.md`, `CONTRACT.md`, `LICENSE`, `README.md`, `package.json`

## Recent commits

- 908fb03 2026-12-16 Release 0.4.18: learn preferences in any wording, relate notes across projects
- baf6196 2026-12-16 Release 0.4.17: learn rules from screenshots, lists and "keep in mind"
- 52f08ad 2026-12-16 Pitch deck: update Shreyash photo/bio/links and use hello@wecre8agency.com only
- d5c435e 2026-12-16 Pitch deck: remove footer stamp and benchmark caveats for cleaner slides
- 1c813d4 2026-12-16 Pitch deck: add 5-page Obsidian Ledger Nosana Grants PDF and host on /launch/
- 75107c1 2026-12-16 Update project memory snapshot
- 381b602 2026-12-16 Update project memory: session notes and snapshot
- 4725f63 2026-12-16 Update project memory snapshot
- c285dc3 2026-12-16 Update project memory snapshot
- 2a1b46a 2026-12-16 Release 0.4.16
- 29aba4e 2026-12-16 Website: make the 04 graph and token meter match the local app
- 761da99 2026-12-16 UI: a little colour in the token meter

<!-- onecontext:repo-head 908fb03fd72e8818c58aba9a33dce70d0a7ee2d0 -->
