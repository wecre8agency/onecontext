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
evidence: []
tags:
  - "learned"
parent: "architecture-overview"
origin: "learned"
learned_hash: "82f6c0abd3868aed50c0b61f976a2a637bfa63383595db753afcd50af6337447"
anchorCommits: {}
last_verified_at: "2026-12-18T12:44:28.507Z"
updated_at: "2026-12-18T12:44:28.507Z"
---

# Module: web

OneContext billing + cloud API (served at /api/v1/* by api/v1.mjs on Vercel). Payments: Dodo Payments checkout + Standard Webhooks. Licenses: random keys, stored as SHA-256 only. Sync: end-to-end encrypted objects; the server stores ciphertext and enforces plan, role and vault access.

- Path: `web/`
- Size: 12 code files (JavaScript)

## Key files

- `web/api/_lib/app.mjs`
- `web/api/card.mjs`
- `web/api/share.mjs`
- `web/api/v1.mjs`
- `web/api/waitlist.js`
- `web/api/_lib/card.mjs`
- `web/api/_lib/dodo.mjs`
- `web/api/_lib/mail.mjs`

Part of [[architecture-overview]]. Commands: [[dev-runbook]].
