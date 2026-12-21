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
updated_at: "2026-12-21T07:11:01.189Z"
---

# Project snapshot: @wecre8agency/onecontext

Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.

## Repository

- **Path:** `/Users/shreyash/Documents/wecre8/onecontext`
- **Branch:** `main` at `abc0d977b7`
- **Remote:** https://github.com/wecre8agency/onecontext.git
- **Package:** `@wecre8agency/onecontext` v0.4.46 — Local context, procedural playbooks, and a cache-safe token firewall for every LLM harness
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
- `test/` — all-42-agents.test.mjs, antigravity.test.mjs, auto-learn.test.mjs, billing.test.mjs, brain.test.mjs, cli-ui.test.mjs, command-filters.test.mjs, command-fixtures.mjs, core.test.mjs, dodo-live.test.mjs, … (35 entries)
- `web/` — api/, assets/, billing/, docs/, evolution-dark.png, evolution.png, favicon.svg, hero-quiet.jpg, index.html, launch/, … (17 entries)
- Root files: `BENCHMARKS.md`, `CONTRACT.md`, `LICENSE`, `README.md`, `package.json`

## Recent commits

- abc0d97 2026-12-21 Release 0.4.46: remove the close button from the floating bar
- e91feca 2026-12-21 Release 0.4.45: cleaner note card in the popup
- e1756ea 2026-12-21 Release 0.4.44: one-command memory fixes, shorter update, popup fixes
- f29254b 2026-12-21 Release 0.4.43: friendlier CLI
- c56f5de 2026-12-21 Release 0.4.42: proxy retries network blips; never evicts a Read a later stub points to
- 09099ef 2026-12-21 Update project memory snapshot
- c6657e1 2026-12-21 Release 0.4.41: clean titles, duplicate warnings, corrections, review dates, private notes, import, note usage, firewall keeps short output whole
- 7ab930b 2026-12-21 Update project memory snapshot
- 602717f 2026-12-21 Memory quality, privacy and firewall upgrades
- 4e87d3b 2026-12-19 Remove legend and footnote paragraph below 42-agent grid on landing page
- df87217 2026-12-19 Upgrade 42-agent showcase grid with all 42 official monochrome SVG logos and Top-12 expand toggle
- 1150380 2026-12-18 Release 0.4.40: universal one-command connect for 42 verified AI agents + website 42-agent showcase grid

<!-- onecontext:repo-head abc0d977b70cd9b7cd232ef09d6b55597f272511 -->
