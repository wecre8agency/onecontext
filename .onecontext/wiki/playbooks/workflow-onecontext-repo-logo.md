---
id: "project:onecontext-8a8aa5:playbook:workflow-onecontext-repo-logo"
slug: "workflow-onecontext-repo-logo"
title: "Onecontext repo logo"
type: "playbook"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "draft"
triggers:
  - "Onecontext repo logo"
  - "add logo to onecontext repo plss"
domains: []
tools:
  - "Bash"
anchors: []
evidence:
  - "raw/traces/event-6cf2b9c7c11c8b329ef4d0fc.json"
  - "raw/traces/event-f5610f500aa22572cc602720.json"
  - "raw/traces/event-1b04229321b39d5f2755e05f.json"
tags:
  - "auto-captured"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-15T12:25:43.526Z"
---

# Onecontext repo logo

Auto-captured from a session in `onecontext` on 2026-12-15. Draft: these steps ran successfully but were not reviewed; check before relying on them.

**Goal:** add logo to onecontext repo plss

## Steps

1. `git branch --show-current && git config user.name && git config user.email`
2. `git rebase -q origin/main && git push -q origin main`
3. `git add README.md web/logo-black.svg .onecontext/wiki`

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
