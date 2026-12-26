---
id: "project:onecontext-8a8aa5:playbook:workflow-graph-popup-vault-selection-options"
slug: "workflow-graph-popup-vault-selection-options"
title: "Graph popup vault selection options"
type: "playbook"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "draft"
triggers:
  - "Graph popup vault selection options"
  - "default edit option delete option rename option something like this in the thing"
domains: []
tools:
  - "Bash"
anchors: []
evidence:
  - "raw/traces/event-49d94879f1d75f5fc0541c3b.json"
  - "raw/traces/event-9bd4f01272dea6e651006e21.json"
  - "raw/traces/event-8fdc9ef0abd4d354cab16b74.json"
  - "raw/traces/event-dc6f3d0391ed94ff6a3718cb.json"
  - "raw/traces/event-eb936b0e107df2bc52524e48.json"
  - "raw/traces/event-76fb0ebb82749acf252db587.json"
  - "raw/traces/event-9c5bec9a65758eab2dd74e03.json"
  - "raw/traces/event-273d42f4af9bf91d37e89e8e.json"
  - "raw/traces/event-96a05558fc5e72ecd76ae170.json"
  - "raw/traces/event-689a2fdd3b20be6ef16a0362.json"
  - "raw/traces/event-32c604ee27a5e863caea1003.json"
  - "raw/traces/event-d896711a0edb601b9fa2fba8.json"
  - "raw/traces/event-84625603c75ec297c129e2e6.json"
  - "raw/traces/event-257dc377275f835671887dab.json"
  - "raw/traces/event-dd517ca3ff05019fd29801a3.json"
tags:
  - "auto-captured"
parent: "module-src-daemon"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-24T13:59:33.986Z"
---

# Graph popup vault selection options

Auto-captured from a session in `onecontext` on 2026-12-24. Draft: these steps ran successfully but were not reviewed; check before relying on them.

Part of [[module-src-daemon]].

**Goal:** default edit option delete option rename option something like this in the thing

## Steps

1. `for r in 1385,1425 2515,2545 2782,2798 3055,3110 3985,3987 1225,1262 1295,1345 && do echo "== $r" && done`
2. `f=src/ui/index.html && (for r in 1400,1412 2524,2546 2784,2798 3060,3108 4166,4182 1306,1322 1336,1343 && do echo "== $r" && done`
3. `node --test test/vault-admin.test.mjs`
4. `node --test test/*.test.mjs`
5. `node --test test/*.test.mjs && node $S/drive.mjs && rm -rf $S/base && git branch --show-current`
6. `node --test --test-name-pattern="hud=1 mode is self-contained" test/share-card.test.mjs`
7. `-rl "mode is self-contained" test) && node --test $F`
8. `git add src test .onecontext && git commit -q -m 'Vault picker with rename, edit and delete, also in the pop-up graph' -m 'Deleted vaults move to the OneContex…`
9. `python3 $S/kebab.py && node $S/drive.mjs && node --test test/*.test.mjs`
10. `s/`
11. `f=src/ui/index.html && for id in localBtn lintBtn exportBtn themeBtn topRefreshBtn learnBtn brainBtn rb-dot && do echo "== $id" && done`
12. `f=src/ui/index.html && -n "^function placePop" $f && -n "^function closeOverlays" $f`
13. `f=src/ui/index.html`
14. `python3 $S/nav.py`
15. `node $S/nav.mjs && node $S/drive.mjs && node --test test/*.test.mjs`

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
