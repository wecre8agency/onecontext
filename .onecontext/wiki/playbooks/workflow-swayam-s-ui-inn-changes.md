---
id: "project:onecontext-8a8aa5:playbook:workflow-swayam-s-ui-inn-changes"
slug: "workflow-swayam-s-ui-inn-changes"
title: "Swayam's UI inn changes"
type: "playbook"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "draft"
triggers:
  - "Swayam's UI inn changes"
  - "swayam made some changes in ui inn too pull that"
domains: []
tools:
  - "Bash"
anchors: []
evidence:
  - "raw/traces/event-fac294b0efb676be2df6119c.json"
  - "raw/traces/event-495fc23c5192518f74787c20.json"
  - "raw/traces/event-d3eb670ad24473e4a605b435.json"
  - "raw/traces/event-4a0f6e586a688a1ff222c5e8.json"
  - "raw/traces/event-3c9a849fa5209828dd7b457d.json"
  - "raw/traces/event-e7b7ac0b83725c0d0faada4c.json"
  - "raw/traces/event-eb3caafac85de0276f94a828.json"
  - "raw/traces/event-c5a204ae616c6a8e06b2557c.json"
  - "raw/traces/event-94375ca62b0f11080983c7bc.json"
  - "raw/traces/event-b2efc1e6ba3ce24dd56ce7b7.json"
  - "raw/traces/event-8e20d09500168ef9d868f475.json"
  - "raw/traces/event-b0eacacc71d0665b9619e590.json"
  - "raw/traces/event-984e1c2a5aa0cd8626e14896.json"
  - "raw/traces/event-63d513d682d73897d16f9a03.json"
  - "raw/traces/event-d832bca9e3286f213acc93bb.json"
tags:
  - "auto-captured"
parent: "decision-log"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-16T06:36:46.901Z"
---

# Swayam's UI inn changes

Auto-captured from a session in `onecontext` on 2026-12-16. Draft: these steps ran successfully but were not reviewed; check before relying on them.

Part of [[decision-log]].

**Goal:** swayam made some changes in ui inn too pull that

## Steps

1. `sed -i '' 's/0\.4\.13/0.4.14/g' package.json src/mcp/stdio.mjs src/cli/commands.mjs src/daemon/server.mjs test/brain.test.mjs test/core.test.mjs && npm test`
2. `mkdir -p /tmp/oc-uicheck && const h=fs.readFileSync("src/ui/index.html","utf8") && const re=/ && let m,i=0 && while((m=re.exec(h))){ if(/type=["\x27](applicati…`
3. `git config user.name && git add -A package.json src test .onecontext/wiki && git commit -q -m "Release 0.4.14" && git tag v0.4.14 && git push -q origin main &&…`
4. `gh release create v0.4.14 --title "v0.4.14" --notes-file -`
5. `npm publish`
6. `for i in $(seq 1 60) && do v=$(curl -s https://registry.npmjs.org/@wecre8agency%2fonecontext && process.stdin.on("data",d= j=JSON.parse(s) && console.log(j["di…`
7. `npm install -g @wecre8agency/onecontext@0.4.14 --prefer-online && onecontext daemon stop && onecontext daemon start && process.stdin.on("data",d= && onecontext…`
8. `onecontext install --no-daemon --project ~`
9. `git add .onecontext/wiki/knowledge/project-snapshot.md .onecontext/wiki/log.md && git commit -q -m "Update project memory snapshot" && git push -q origin main`
10. `sed -i '' '/^#legend .lg-dot.hollow{/d && /^#legend .lg-dot.frame{/d' src/ui/index.html`
11. `{"command":"mkdir -p /tmp/oc-preview`
12. `node /tmp/oc-preview/proxy.mjs /Users/shreyash/Documents/wecre8/onecontext/src/ui/index.html`
13. `pkill -f "/tmp/oc-preview/proxy.mjs" && npm test`
14. `{"command":"git add src/ui/index.html && git commit -q -m \"UI: fill graph nodes in a muted hue per type so kinds are distinguishable again\n\nHub brass, playb…`
15. `{"command":"gh release create v0.4.15 --title \"v0.4.15\" --notes-file -`

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
