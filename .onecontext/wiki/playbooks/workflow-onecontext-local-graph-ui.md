---
id: "project:onecontext-8a8aa5:playbook:workflow-onecontext-local-graph-ui"
slug: "workflow-onecontext-local-graph-ui"
title: "OneContext local graph UI"
type: "playbook"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "draft"
triggers:
  - "OneContext local graph UI"
  - "and how sreaching works init ??"
domains:
  - "core.test"
  - "repo-snapshot.test"
  - "mcp-and-installer.test"
  - "brain.test"
  - "i.test"
  - "app.example.test"
tools:
  - "Bash"
anchors: []
evidence:
  - "raw/traces/event-fd4a3c7c0a4f16756ea493ff.json"
  - "raw/traces/event-f6fa2d5079062c8096e73fba.json"
  - "raw/traces/event-71a5596aa66e5da2faa1bf3d.json"
  - "raw/traces/event-95e5169638e17a10e48e93d3.json"
  - "raw/traces/event-8d30e68eaa67f66a9dc89875.json"
  - "raw/traces/event-c216db96455c27f0673364f0.json"
  - "raw/traces/event-b1639e9e9843e1172c5790b0.json"
  - "raw/traces/event-dde317c63386f02917a2cabd.json"
  - "raw/traces/event-fa69962e004a70646dabed68.json"
  - "raw/traces/event-5c69a6b1bf88000041c94258.json"
  - "raw/traces/event-1b8bb734d6b852fb24a898bf.json"
  - "raw/traces/event-94ea9f9f580407eba0d1e2cd.json"
  - "raw/traces/event-eca3c1710ebf98459e48462b.json"
  - "raw/traces/event-cb0b9a7e7d14364d6f555a72.json"
  - "raw/traces/event-6575d74925c3dc9b3387f06e.json"
tags:
  - "auto-captured"
parent: "decision-log"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-15T09:22:41.739Z"
---

# OneContext local graph UI

Auto-captured from a session in `onecontext` on 2026-12-15. Draft: these steps ran successfully but were not reviewed; check before relying on them.

Part of [[decision-log]].

**Goal:** and how sreaching works init ??

## Steps

1. `grep -n "^export" src/core/paths.mjs src/core/wiki.mjs | head -30; grep -n "trace_step\|session_complete" src/core/compiler.mjs | head; grep -n "ensureVault\|getProjectVaultDir" test/core.test.mjs | head -5`
2. `sed -n 110,150p src/core/compiler.mjs`
3. `node --test test/repo-snapshot.test.mjs > /private/tmp/claude-501/snap.txt 2>&1; grep -E "^# (pass|fail)|not ok|Error|expected|actual" /private/tmp/claude-501/snap.txt | head -40`
4. `grep -nE "^(not )?ok|^# |test at|location" /private/tmp/claude-501/snap.txt | head -30; grep -n -B3 -A12 "not ok" /private/tmp/claude-501/snap.txt | head -60`
5. `cat /private/tmp/claude-501/snap.txt | head -60`
6. `grep -n -A6 "export function looksPasted" src/core/compiler.mjs; grep -n "PASTED_RE" src/hooks/user-prompt-submit.mjs | head -3`
7. `sed -n 82,83p test/repo-snapshot.test.mjs | cut -c1-80 | od -c | head -5`
8. `node -e "import('./src/core/compiler.mjs').then(m=>{const s='<cross-session-message from=\"x\">Always keep</cross-session-message>';console.log(m.looksPasted(s), JSON.stringify(m.detectTeachingSignal(s)))})"`
9. `sed -n 19p src/core/compiler.mjs | cut -c1-60 | od -c | head -4`
10. `grep -n "looksPasted" src/core/*.mjs; node -e "import('./src/core/compiler.mjs').then(m=>console.log(m.looksPasted.toString()))" | od -c | sed -n 1,20p`
11. `grep -rlP "\x08" src test || echo none`
12. `perl -pi -e 's/\x08/\\b/g' src/core/compiler.mjs && grep -cP "\x08" src/core/compiler.mjs; node --test test/ > /private/tmp/claude-501/all.txt 2>&1; grep -E "^ℹ (tests|pass|fail|skipped)|^✖" /private/tmp/claude-501/all.txt`
13. `grep -n -A14 "failing tests" /private/tmp/claude-501/all.txt | head -30`
14. `sed -n 181,200p test/core.test.mjs`
15. `grep -n -A14 "export function refreshRepoSnapshot" src/core/repo-snapshot.mjs; grep -n -A6 "export function snapshotStale" src/core/repo-snapshot.mjs`

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
