---
id: "project:onecontext-8a8aa5:playbook:dev-runbook"
slug: "dev-runbook"
title: "Dev runbook"
type: "playbook"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "verified"
triggers:
  - "run tests"
  - "how do i run the tests"
  - "test command"
  - "run the app"
  - "dev server"
  - "install"
  - "build"
  - "lint"
  - "deploy"
  - "runbook"
  - "env vars"
domains: []
tools: []
anchors: []
evidence: []
tags:
  - "learned"
origin: "learned"
learned_hash: "b7c02fe0b582e546c751a77788b540d6a52e7e914d9c7b3f1ee9cb872e530a4e"
anchorCommits: {}
last_verified_at: "2026-12-15T07:08:51.123Z"
updated_at: "2026-12-18T12:44:28.484Z"
---

# Dev runbook

To run the tests here: `npm test`.

Exact commands for this repository, copied from its manifests and CI. Copy and paste them as written.

## Verified Steps

1. Install: `npm install` (from `package.json`)
2. Test: `npm test` (from `package.json`)

## All package scripts

- `npm test`: `node --test test/*.test.mjs`
- `npm run daemon`: `node ./bin/onecontext.mjs daemon start`
- `npm run postinstall`: `node bin/postinstall.mjs`

See [[architecture-overview]] for how the pieces fit together.
