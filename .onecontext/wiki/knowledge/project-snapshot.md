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
updated_at: "2026-12-15T12:38:25.687Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `36e22b3082`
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
- `web/` — docs/, evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, index.html, logo-black.svg, logo.svg
- Root files: `CONTRACT.md`, `README.md`, `package.json`

## Recent commits

- 36e22b3 2026-12-15 Website: add /docs documentation page (install, commands, database support, troubleshooting); link it from the site and README
- 8bb987c 2026-12-15 README: simple plug-and-play guide (install, commands, database support, troubleshooting)
- d5ccf36 2026-12-15 README: use the website's logo mark, with light and dark theme variants
- c3398af 2026-12-15 README: add OneContext logo header
- 6d916c5 2026-12-15 Website: boxy 0px architectural UI, calmer muted palette, simpler rectangular memory graph
- e6e7a82 2026-12-15 Website: horizontal TouchDesigner living memory graph with real multi-CLI example (no scroll hijack)
- 4f6f046 2026-12-15 Commit project memory vault (wiki pages); keep archive/ out of git by default
- e18c614 2026-12-15 0.4.10: onecontext update never downgrades while npm's latest tag lags a release
- 6bfa39d 2026-12-15 0.4.9: onecontext update (also --update, upgrade) and -v/--version
- 9ce495d 2026-12-15 Website: remove em dashes from copy and titles
- e296dd9 2026-12-15 0.4.8: named relations between memory pages (onecontext_link, teach links, CLI link)
- 86bd3df 2026-12-15 0.4.7: label each vault's hub node with the vault name instead of Context Index

<!-- onecontext:repo-head 36e22b3082feed60b4ba66ceb6e15ec7eba6b071 -->
