---
id: "project:onecontext-8a8aa5:knowledge:module-web"
slug: "module-web"
title: "Module: web"
type: "knowledge"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "verified"
triggers:
  - "web"
  - "web module"
domains: []
tools: []
anchors: []
evidence:
  - "raw/traces/event-5271097ca92be89ea0fadc3d.json"
tags:
  - "learned"
parent: "architecture-overview"
origin: "learned"
learned_hash: "223cce6262025c5dae177fb57d26e93d5bad107673b074392dadcd5f9a655b8b"
anchorCommits: {}
last_verified_at: "2026-12-18T12:44:28.507Z"
updated_at: "2026-12-26T09:52:07.032Z"
---

# Module: web

OneContext billing + cloud API (served at /api/v1/* by api/v1.mjs on Vercel). Payments: Dodo Payments checkout + Standard Webhooks. Licenses: random keys, stored as SHA-256 only. Sync: end-to-end encrypted objects; the server stores ciphertext and enforces plan, role and vault access.

- Path: `web/`
- Size: 13 code files (JavaScript)

## Key files

- `web/api/_lib/app.mjs`
- `web/api/card.mjs`
- `web/api/share.mjs`
- `web/api/v1.mjs`
- `web/api/waitlist.js`
- `web/api/_lib/auth.mjs`
- `web/api/_lib/card.mjs`
- `web/api/_lib/dodo.mjs`

Part of [[architecture-overview]]. Commands: [[dev-runbook]].

## Notes

- `web/api/_lib/store.mjs`: `export const EXTRA_SCHEMA = []`; `client.exec(SCHEMA_SQL + EXTRA_SCHEMA.join('\n'))`. _(auto, 2026-12-21)_

## Subtopics

- [[onecontext-website-phone-layout-and-404-rules|OneContext website: phone layout and 404 rules]]
