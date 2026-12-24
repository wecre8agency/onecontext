---
id: "project:onecontext-8a8aa5:playbook:workflow-token-saving-without-accuracy-loss"
slug: "workflow-token-saving-without-accuracy-loss"
title: "Token saving without accuracy loss"
type: "playbook"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "draft"
triggers:
  - "Token saving without accuracy loss"
  - "how can we maek the token saveing part more effevg in onc ect wowth lossing…"
domains: []
tools:
  - "Bash"
anchors: []
evidence:
  - "raw/traces/event-debbcc2a5c0e40325c47efec.json"
  - "raw/traces/event-c05a3202d0a207f3cc5a4872.json"
  - "raw/traces/event-4ce22c435f9e3b32a625198a.json"
  - "raw/traces/event-c037bb895ac2d10960394244.json"
  - "raw/traces/event-91fc5652390a06a1d8ed9814.json"
  - "raw/traces/event-9fb4c942445700ea62653cf8.json"
  - "raw/traces/event-fc744f5a5053eb11e6ad5986.json"
  - "raw/traces/event-91efa3f3c323feea237211be.json"
  - "raw/traces/event-bdfee2b535d6e910930ade06.json"
  - "raw/traces/event-c0c2a571e2b6d2d6b0dc0214.json"
  - "raw/traces/event-569b027c08610c71b2712b68.json"
  - "raw/traces/event-62c3d0209a36b5638495f2df.json"
  - "raw/traces/event-016e66497d11b4f64cb65e8f.json"
  - "raw/traces/event-4e5210c1de5615ffc9040ee8.json"
  - "raw/traces/event-a5da7d38a1fd7cbd5547b8b1.json"
tags:
  - "auto-captured"
parent: "module-src-core"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-24T08:46:39.293Z"
---

# Token saving without accuracy loss

Auto-captured from a session in `onecontext` on 2026-12-24. Draft: these steps ran successfully but were not reviewed; check before relying on them.

Part of [[module-src-core]].

**Goal:** how can we maek the token saveing part more effevg in onc ect wowth lossing…

## Steps

1. `for f in $(find ~/.onecontext -maxdepth 3 \( -name '*.db' -o -name '*.sqlite*' \) && do echo "== $f" && sqlite3 -readonly "$f" ".schema" && done`
2. `git branch --show-current`
3. `git worktree list`
4. `git config user.name && git config user.email`
5. `d=json.load(sys.stdin) && print({k:d.get(k) for k in ('requestsTotal','requestsCompressed','failOpen','upstreamErrors','tokensSavedSession','outputsCompacted')…`
6. `git pull --ff-only && git add .onecontext/wiki/knowledge/project-snapshot.md .onecontext/wiki/log.md && git commit -q -m 'Update project memory snapshot' -m 'C…`
7. `node --test test/toggle-and-menubar.test.mjs`
8. `git add macos .onecontext/wiki/knowledge/project-snapshot.md .onecontext/wiki/log.md && git commit -q -F -`
9. `git push && defaults read com.wecre8agency.onecontext.bar`
10. `pkill -f OneContextBar.app/Contents/MacOS/OneContextBar && defaults write com.wecre8agency.onecontext.bar hudCollapsed -bool false && $S/win && '$3==34{print $…`
11. `command -v orca # onecontext:raw`
12. `git grep -lF "0.4.52" -- package.json src test && npm test`
13. `git add package.json src test .onecontext/wiki/knowledge/project-snapshot.md .onecontext/wiki/log.md && git commit -q -m 'Release 0.4.53: calmer pop-up nav, sh…`
14. `git add .onecontext/wiki/knowledge/project-snapshot.md .onecontext/wiki/log.md && git commit -q -m 'Update project memory snapshot' -m 'Co-Authored-By: Claude …`
15. `-n 'SHARE YOUR SAVINGS\|Share your savings' src/ui/index.html`

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
