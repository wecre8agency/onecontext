---
id: "project:onecontext-8a8aa5:knowledge:decisions-onecontext-local-graph-ui"
slug: "decisions-onecontext-local-graph-ui"
title: "Decisions: OneContext local graph UI"
type: "knowledge"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "draft"
triggers:
  - "Decisions: OneContext local graph UI"
  - "and how sreaching works init ??"
domains: []
tools: []
anchors: []
evidence:
  - "raw/traces/event-4060901c5818372ce3078222.json"
tags:
  - "auto-captured"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-15T09:22:41.763Z"
---

# Decisions: OneContext local graph UI

Decisions recorded while compacting a session (auto-captured draft).

- Postgres memory store (`onecontext db set <url>`), shipped in v0.4.0.
- Structure matches (raw/, wiki/, schema CLAUDE.md, index.md, log.md, lint).
- *Page persistence (`savePage`):**
- Persists known fields plus list fields (triggers, domains, tools, anchors, evidence, tags).
- HEAD marker stored in the body: `<!-- onecontext:repo-head <sha> -->`.
- slugs `^(session-workflow|architecture-notes)-[0-9a-f]{8}-`
- `compactTrace(e)`: raw trace evidence stores the step only.
- **trace_step:** stores only meaningful steps; domains are recorded only for browser tools.
- `persist` stores `parent` (slugified; `''` clears it).
- The schema has `depth` 0–2.

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
