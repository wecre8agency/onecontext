---
id: "project:onecontext-8a8aa5:playbook:workflow-claude-mem-context-display-ui"
slug: "workflow-claude-mem-context-display-ui"
title: "Claude-mem context display UI"
type: "playbook"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "draft"
triggers:
  - "Claude-mem context display UI"
  - "deleted claude mem It had a feature"
domains: []
tools:
  - "Bash"
anchors: []
evidence:
  - "raw/traces/event-bf8065371a872cf7966eae03.json"
  - "raw/traces/event-5b8fa1d650d7f3b6d27bea0f.json"
  - "raw/traces/event-141c7d8897eca65031d6372a.json"
  - "raw/traces/event-91ef7fd06232c80ee917f429.json"
  - "raw/traces/event-1a442fcc0738a77a5916a2ce.json"
  - "raw/traces/event-7f94915fe0e2cd5b2c8824f1.json"
  - "raw/traces/event-5e074bf0d6d15034e9319b31.json"
  - "raw/traces/event-0bbc854afc9ce3a1b640996b.json"
  - "raw/traces/event-161c0af41eb7b68621f7db54.json"
  - "raw/traces/event-91b885abee273b0bd76551c0.json"
  - "raw/traces/event-5794d1628c9300bdc4377e67.json"
  - "raw/traces/event-8fa88cff4a44b9fe949f1c70.json"
  - "raw/traces/event-d8b780ca1b7279e81203233f.json"
  - "raw/traces/event-010b46f4b92777d5ada91eaf.json"
  - "raw/traces/event-0058758add0e14ac8c69249c.json"
tags:
  - "auto-captured"
parent: "decision-log"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-18T04:57:41.192Z"
---

# Claude-mem context display UI

Auto-captured from a session in `onecontext` on 2026-12-18. Draft: these steps ran successfully but were not reviewed; check before relying on them.

Part of [[decision-log]].

**Goal:** deleted claude mem It had a feature

## Steps

1. `d=json.load(open('/Users/shreyash/.claude/settings.json')) && for k,v in h.items(): for e in v: for x in e.get('hooks',[]): print(k, e.get('matcher',''), x.get…`
2. `for src in startup resume compact && do echo "{\"session_id\":\"banner-test-$src\",\"cwd\":\"/Users/shreyash/Documents/wecre8\",\"source\":\"$src\",\"prompt_ca…`
3. `node --test test/session-banner.test.mjs`
4. `npm test`
5. `d=json.load(sys.stdin) && print(d['dist-tags'], sorted(d['versions'])[-3:])"`
6. `for f in package.json test/core.test.mjs test/usage.test.mjs test/proxy.test.mjs test/brain.test.mjs src/cli/commands.mjs src/daemon/server.mjs src/mcp/stdio.m…`
7. `npm publish`
8. `for i in $(seq 1 60) && do v=$(curl -s https://registry.npmjs.org/@wecre8agency%2fonecontext && print(json.load(sys.stdin)['dist-tags']['latest'])" && { echo "…`
9. `npm install -g @wecre8agency/onecontext@0.4.25 --prefer-online && onecontext daemon stop && onecontext daemon start`
10. `git add .onecontext/wiki && git -c user.name="ShreyashSingh1" -c user.email="$(git log -1 --format=%ae)" commit -q -m "Update project memory snapshot" -m "Co-A…`
11. `pip3 install -q --user pyte && print('pyte ok')"`
12. `python3 -`
13. `t=d.pop('telemetry',None) && print(json.dumps(d)[:1500]) && print('TELEMETRY', json.dumps(t)[:800])"`
14. `print(PIL.__version__)"`
15. `git add .onecontext/wiki && (git diff --cached --quiet && git -c user.name="ShreyashSingh1" -c user.email="$(git log -1 --format=%ae)" commit -q -m "Update pro…`

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
