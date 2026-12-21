---
id: "project:onecontext-8a8aa5:playbook:workflow-context-pop-up-auto-minimize-on-open-graph"
slug: "workflow-context-pop-up-auto-minimize-on-open-graph"
title: "Context pop-up auto-minimize on open graph"
type: "playbook"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "draft"
triggers:
  - "Context pop-up auto-minimize on open graph"
  - "More thing, when user uses the one context pop-up and clicks on open the graph,…"
domains: []
tools:
  - "Bash"
anchors: []
evidence:
  - "raw/traces/event-ac31ec1b99c98f6e8ffc0592.json"
  - "raw/traces/event-de5d2ed31be21967a313abb6.json"
  - "raw/traces/event-6b88245f6da97f926ffcdd61.json"
  - "raw/traces/event-17f7a9e23fb9f149354b1ab5.json"
  - "raw/traces/event-7eb9b377aa28ca3a7402d126.json"
  - "raw/traces/event-9bcc6231f118564589c72f87.json"
  - "raw/traces/event-0a30a832fb137f5deca49192.json"
  - "raw/traces/event-e67885e95be941984f8d35f4.json"
  - "raw/traces/event-8b6506fe7c7800e158ee9545.json"
  - "raw/traces/event-d19609ea18de40b658e32a32.json"
  - "raw/traces/event-a024b47363f4052bdac23b76.json"
  - "raw/traces/event-e9155ecf9a406aa52b5a5fcb.json"
  - "raw/traces/event-7899cad10bfc2b4703597055.json"
  - "raw/traces/event-5f8edfb0201afd951333f0b3.json"
  - "raw/traces/event-d0fdfc03bddf6dd31dea8993.json"
tags:
  - "auto-captured"
parent: "module-src-core"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-18T14:10:20.357Z"
---

# Context pop-up auto-minimize on open graph

Auto-captured from a session in `onecontext` on 2026-12-18. Draft: these steps ran successfully but were not reviewed; check before relying on them.

Part of [[module-src-core]].

**Goal:** More thing, when user uses the one context pop-up and clicks on open the graph,…

## Steps

1. `npm test`
2. `python3 -`
3. `for i in 0 1 2 3 && do (xargs node --test && wait`
4. `print(json.load(sys.stdin)['dist-tags'])"`
5. `git config user.name && git config user.email && git branch --show-current`
6. `for f in learn core proxy brain usage && do (node --test test/$f.test.mjs && wait`
7. `git add macos/OneContextBar.swift src test package.json && git commit -q -F -`
8. `git tag v0.4.37 9c2c126 && git push -q origin main && git push -q origin v0.4.37 && gh release create v0.4.37 --title "0.4.37" --notes 'Clicking "Open full" in…`
9. `for i in $(seq 1 40) && do v=$(curl -s https://registry.npmjs.org/@wecre8agency%2fonecontext/latest && print(json.load(sys.stdin).get('version'))" && if [ "$v"…`
10. `npm i -g @wecre8agency/onecontext@0.4.37 --prefer-online && onecontext daemon start`
11. `onecontext menubar && pgrep -fl OneContextBar`
12. `strings /Users/shreyash/.onecontext/OneContextBar.app/Contents/MacOS/OneContextBar`
13. `git add .onecontext && git commit -q -m 'Update project memory snapshot' -m 'Co-Authored-By: Claude Opus 5.5 && git push -q origin main`
14. `security find-generic-password -s "Claude Code-credentials" -w && print("keys:", sorted(o.keys())) print("has refresh token:[REDACTED], bool(o.get("refreshToke…`
15. `security find-generic-password -s "Claude Code-credentials" -w && print("refresh token expires:", datetime.datetime.fromtimestamp(e/1000).strftime("%Y-%m-%d %H…`

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
