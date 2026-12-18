---
id: "project:onecontext-8a8aa5:knowledge:module-src-hooks"
slug: "module-src-hooks"
title: "Module: src/hooks"
type: "knowledge"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "verified"
triggers:
  - "src/hooks"
  - "hooks module"
  - "hooks"
domains: []
tools: []
anchors: []
evidence: []
tags:
  - "learned"
parent: "architecture-overview"
origin: "learned"
learned_hash: "06cba4ec57f832394d082abdf70d3ac6b7bf33a418caec34039bd9df71f67f49"
anchorCommits: {}
last_verified_at: "2026-12-18T12:44:28.503Z"
updated_at: "2026-12-18T12:44:28.503Z"
---

# Module: src/hooks

Antigravity native hooks (App, CLI, IDE and ACP clients; ~/.gemini/config/hooks.json). One script serves SessionStart, PreInvocation, PostToolUse and Stop: SessionStart  -> the same cache-safe vault index as Claude's session-start hook, as injectSteps.

- Path: `src/hooks/`
- Size: 14 code files (JavaScript)

## Key files

- `src/hooks/antigravity-hook.mjs`
- `src/hooks/banner.mjs`
- `src/hooks/cursor-hook.mjs`
- `src/hooks/gemini-hook.mjs`
- `src/hooks/hook-runner.mjs`
- `src/hooks/post-compact.mjs`
- `src/hooks/post-tool-failure.mjs`
- `src/hooks/post-tool-use.mjs`

Part of [[architecture-overview]]. Commands: [[dev-runbook]].
