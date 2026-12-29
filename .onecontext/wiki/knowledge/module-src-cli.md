---
id: "project:onecontext-8a8aa5:knowledge:module-src-cli"
slug: "module-src-cli"
title: "Module: src/cli"
type: "knowledge"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "verified"
triggers:
  - "src/cli"
  - "cli module"
  - "cli"
domains: []
tools: []
anchors: []
evidence: []
tags:
  - "learned"
parent: "architecture-overview"
origin: "learned"
learned_hash: "7caba84d622fedd505153eaae7d4ed1de0e30fabc5fc79e538ed044f6674d0bf"
anchorCommits: {}
last_verified_at: "2026-12-18T12:44:28.492Z"
updated_at: "2026-12-28T19:11:42.263Z"
---

# Module: src/cli

OneContext CLI. Core modules are imported lazily so `help` and `install-plugin` work even before the vault exists. Zero dependencies. Network only for `skill add|find|auto` and the paid-plan commands (plan, cloud, team, support, skill packs, savings --history).

- Path: `src/cli/`
- Size: 5 code files (JavaScript)

## Key files

- `src/cli/commands.mjs`
- `src/cli/installer.mjs`
- `src/cli/menubar.mjs`
- `src/cli/plan-commands.mjs`
- `src/cli/ui.mjs`

Part of [[architecture-overview]]. Commands: [[dev-runbook]].

## Subtopics

- [[how-the-savings-numbers-are-worked-out|How the savings numbers are worked out]]
