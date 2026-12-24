---
id: "project:onecontext-8a8aa5:knowledge:module-src-core"
slug: "module-src-core"
title: "Module: src/core"
type: "knowledge"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "verified"
triggers:
  - "src/core"
  - "core module"
  - "core"
domains: []
tools: []
anchors: []
evidence:
  - "raw/traces/event-5271097ca92be89ea0fadc3d.json"
tags:
  - "learned"
parent: "architecture-overview"
origin: "learned"
learned_hash: "2685dee6dcbc5a84366d41ee83d1fae5a7eab800c7dce322c8a5b05b84e6a8d1"
anchorCommits: {}
last_verified_at: "2026-12-18T12:44:28.495Z"
updated_at: "2026-12-21T07:56:15.662Z"
---

# Module: src/core

Account login for the CLI (device flow, like `gh auth login`): `onecontext login` opens the website, the user signs in with Google, the CLI polls and stores a token in ~/.onecontext/account.json (mode 600). Also the anonymous daily usage ping: counts only (never notes, prompts, code, paths or file n

- Path: `src/core/`
- Size: 38 code files (JavaScript)

## Key files

- `src/core/account.mjs`
- `src/core/brain.mjs`
- `src/core/cloud-crypto.mjs`
- `src/core/cloud-sync.mjs`
- `src/core/command-filters.mjs`
- `src/core/compiler.mjs`
- `src/core/discover.mjs`
- `src/core/event-store.mjs`

Part of [[architecture-overview]]. Commands: [[dev-runbook]].

## Notes

- `src/core/wiki.mjs`: persist `review_by` and `private: local`. _(auto, 2026-12-21)_
- `src/mcp/stdio.mjs`: teach schema `into`, `reviewBy`, `private`; `possibleDuplicate`; description updated. _(auto, 2026-12-21)_
