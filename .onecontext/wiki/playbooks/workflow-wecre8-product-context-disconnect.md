---
id: "project:onecontext-8a8aa5:playbook:workflow-wecre8-product-context-disconnect"
slug: "workflow-wecre8-product-context-disconnect"
title: "Wecre8 product context disconnect"
type: "playbook"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "draft"
triggers:
  - "Wecre8 product context disconnect"
  - "one thing that wecre8 is the company and its product is build and other things…"
domains: []
tools:
  - "Bash"
anchors: []
evidence:
  - "raw/traces/event-bbd61544cd7c0e8d64e21c34.json"
  - "raw/traces/event-df84c8701babe73c02ccc46b.json"
  - "raw/traces/event-06250e4fa656c02bbd864373.json"
  - "raw/traces/event-a7ebb138103af76422a31d44.json"
  - "raw/traces/event-219f027c0db957691de7cd1c.json"
  - "raw/traces/event-b1067be6af897d62e7773a88.json"
  - "raw/traces/event-6fdb4a90f3a614d1a5041082.json"
tags:
  - "auto-captured"
parent: "module-src-cli"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-18T13:23:51.432Z"
---

# Wecre8 product context disconnect

Auto-captured from a session in `onecontext` on 2026-12-18. Draft: these steps ran successfully but were not reviewed; check before relying on them.

Part of [[module-src-cli]].

**Goal:** one thing that wecre8 is the company and its product is build and other things…

## Steps

1. `git pull --ff-only`
2. `(npm test`
3. `git check-ignore .onecontext`
4. `for f in $(git ls-files -o --exclude-standard .onecontext) && do echo "new: $f" && done`
5. `process.stdin.on("data",d= j=JSON.parse(s) && console.log("npm latest:",j["dist-tags"].latest,j.time[j["dist-tags"].latest],"| has 0.4.37:",!!j.versions["0.4.3…`
6. `orca repo list --json && orca repo --help`
7. `O=${ORCA_CLI_COMMAND:-orca} && $O skills get orca-cli && $O repo add --help`

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
