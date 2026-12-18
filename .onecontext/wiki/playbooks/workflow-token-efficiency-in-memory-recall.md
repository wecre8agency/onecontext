---
id: "project:onecontext-8a8aa5:playbook:workflow-token-efficiency-in-memory-recall"
slug: "workflow-token-efficiency-in-memory-recall"
title: "Token efficiency in memory recall"
type: "playbook"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "draft"
triggers:
  - "Token efficiency in memory recall"
  - "I want you to research about how we can save tokens during the execution or…"
domains: []
tools:
  - "Bash"
anchors: []
evidence:
  - "raw/traces/event-a046caf348363d50dc4b9e70.json"
  - "raw/traces/event-5f4bfbd7c85cf810ef67b1b3.json"
  - "raw/traces/event-3cc62f5ca33b270c3a0590e0.json"
  - "raw/traces/event-aa14c60fdcd0cf7b6797321a.json"
  - "raw/traces/event-b967bb130390d2c1df2c26b4.json"
  - "raw/traces/event-81df64dc495f97fcea2f5918.json"
  - "raw/traces/event-7b8879525d492f9f7d37923c.json"
  - "raw/traces/event-63ed6933f68a30e7b75e0098.json"
  - "raw/traces/event-de4220c4020da82aed90f8b0.json"
  - "raw/traces/event-b30d732b5fee9ea3f815ddf3.json"
  - "raw/traces/event-63ed168322607f887b887398.json"
  - "raw/traces/event-58d684e3ce41a71354bbd3c4.json"
  - "raw/traces/event-fa8fcbd96d2e245a33fb6c38.json"
  - "raw/traces/event-43448ca1ce430b25d0021ca1.json"
  - "raw/traces/event-5f67f99bf084d1829641a7e5.json"
tags:
  - "auto-captured"
parent: "decision-log"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-18T06:58:37.534Z"
---

# Token efficiency in memory recall

Auto-captured from a session in `onecontext` on 2026-12-18. Draft: these steps ran successfully but were not reviewed; check before relying on them.

Part of [[decision-log]].

**Goal:** I want you to research about how we can save tokens during the execution or…

## Steps

1. `git config user.name && git config user.email`
2. `git pull --ff-only && (TMPDIR=/tmp npm test`
3. `mkdir -p $S && { grep -rn "tools.length\|tools/list" test && }`
4. `(TMPDIR=/tmp npm test)`
5. `{ ls && }`
6. `{ ls rtk/src/filters rtk/src/cmds && }`
7. `{ ls rtk/src/cmds/git rtk/src/cmds/js && }`
8. `caveman -type d -name trim2`
9. `node --test test/recall-efficiency.test.mjs`
10. `{ sed -n 57,62p test/mcp-and-installer.test.mjs && }`
11. `npm test`
12. `node --test test/recall-efficiency.test.mjs test/runtime-hardening.test.mjs test/brain.test.mjs test/e2e-hooks-and-ui.test.mjs test/teaching.test.mjs test/savi…`
13. `rm -rf $S/old && git worktree add -q --detach $S/old HEAD`
14. `node --test test/command-filters.test.mjs test/firewall-v2.test.mjs`
15. `/assert.equal(tools.length, 9) && /' test/brain.test.mjs && /assert.equal(tools.length, 9) && /' test/qa-hardening.test.mjs`

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
