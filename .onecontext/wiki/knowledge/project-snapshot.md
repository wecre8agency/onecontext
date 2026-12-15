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
updated_at: "2026-12-15T09:36:40.745Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `4f6f04604e`
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.10 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
- **Node:** >=22.5.0
- **Scripts:** `npm run test` (node --test test/*.test.mjs), `npm run daemon` (node ./bin/onecontext.mjs daemon start), `npm run postinstall` (node bin/postinstall.mjs)
- **Dependencies:** none (zero-dependency)
- **CLI:** `onecontext`, `oc`

## What it is

**Local context, self-healing procedural playbooks, and a cache-safe token firewall for Claude Code.**
Everything lives **100% locally on your machine** as plain, Obsidian-compatible Markdown (`[[wikilinks]]`, YAML frontmatter, `index.md`, `log.md`) indexed by Node's built-in SQLite FTS5. Zero cloud storage, zero external npm dependencies, zero CDN calls, and loopback-only (`127.0.0.1`) serving.

## README sections

- What It Solves
- Requirements
- Quick Start
- Local MCP server
- CLI Commands
- Postgres Memory Store (optional)
- How memory is organised (topic tree) and searched
- Architecture & Vault Layout
- Claude Code Hook Lifecycle (`plugin/hooks/hooks.json`)
- Privacy & Secret Redaction
- Running Tests & Plugin Validation

## Layout

- `bin/` — onecontext.mjs, postinstall.mjs
- `plugin/` — README.md, hooks/, skills/
- `src/` — cli/, core/, daemon/, hooks/, mcp/, ui/
- `test/` — brain.test.mjs, core.test.mjs, e2e-hooks-and-ui.test.mjs, mcp-and-installer.test.mjs, qa-hardening.test.mjs, relations.test.mjs, remote-db.test.mjs, repo-snapshot.test.mjs, update.test.mjs
- `web/` — evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, index.html, logo.svg
- Root files: `CONTRACT.md`, `README.md`, `package.json`

## Recent commits

- 4f6f046 2026-12-15 Commit project memory vault (wiki pages); keep archive/ out of git by default
- e18c614 2026-12-15 0.4.10: onecontext update never downgrades while npm's latest tag lags a release
- 6bfa39d 2026-12-15 0.4.9: onecontext update (also --update, upgrade) and -v/--version
- 9ce495d 2026-12-15 Website: remove em dashes from copy and titles
- e296dd9 2026-12-15 0.4.8: named relations between memory pages (onecontext_link, teach links, CLI link)
- 86bd3df 2026-12-15 0.4.7: label each vault's hub node with the vault name instead of Context Index
- 2787fe9 2026-12-15 0.4.6: knowledge goes into the topic tree; recall walks the graph
- 0366358 2026-12-15 0.4.5: save only relevant context, named after what the session was about
- 90f4c17 2026-12-15 0.4.4: lean memory saves
- 3d5bdfb 2026-12-15 0.4.3: every repo and every CLI keeps project memory current
- 853f45f 2026-12-15 Do not export auto-captured or pasted playbooks as Claude skills; remove stale copies
- f5c7fee 2026-12-15 Keep project memory in step with the repo and stop injecting noise

<!-- onecontext:repo-head 4f6f04604ee4350bab10449ebcadbe91e53ea35f -->
