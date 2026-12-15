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
  - "Can you make the readme very easy and simple to use?"
  - "add logo to onecontext repo plss"
domains: []
tools:
  - "Bash"
anchors: []
evidence:
  - "raw/traces/event-8d6cc666999c11a1de8b9e75.json"
  - "raw/traces/event-730fef2dbad03ba60f234222.json"
  - "raw/traces/event-8098842e173fe41fac0de229.json"
  - "raw/traces/event-3eb68191c686b8a44068f6b8.json"
  - "raw/traces/event-bf153ad37a878374ca485774.json"
  - "raw/traces/event-b65a74d36e3f5df156a0c499.json"
  - "raw/traces/event-06b37dcdcb1e2c2a82b3a4d2.json"
  - "raw/traces/event-4006ba63b848275e6e2cd5ff.json"
  - "raw/traces/event-8b56914d6d6fa84cf9eab563.json"
  - "raw/traces/event-ff1a27d9a291b26e86567a9d.json"
  - "raw/traces/event-c261675372894263b2e3860c.json"
  - "raw/traces/event-c7815c58307f6f0098d5f36a.json"
  - "raw/traces/event-31b170b41f2c25944f605952.json"
  - "raw/traces/event-72658490a71136fb5d876ea4.json"
  - "raw/traces/event-47fe217fdbae9c79910554ed.json"
tags:
  - "auto-captured"
parent: "decision-log"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-15T13:27:45.763Z"
---

# Onecontext repo logo

Auto-captured from a session in `onecontext` on 2026-12-15. Draft: these steps ran successfully but were not reviewed; check before relying on them.

Part of [[decision-log]].

**Goal:** Can you make the readme very easy and simple to use?

## Steps

1. `git branch --show-current && git config user.name && git config user.email`
2. `git rebase -q origin/main && git push -q origin main`
3. `git add README.md web/logo-black.svg .onecontext/wiki`
4. `node bin/onecontext.mjs status`
5. `{"command":"echo \"em dashes: $(grep -c '—' README.md)\" && gh api -X POST markdown -f mode=gfm -f context=wecre8agency/onecontext -F text=@README.md`
6. `git add README.md .onecontext/wiki && git commit -q -m "README: simple plug-and-play guide (install, commands, database support, troubleshooting)" && git pull …`
7. `git pull -q --rebase origin main`
8. `python3 -m http.server 8765 --bind 127.0.0.1`
9. `{"command":"S=/private/tmp/claude-501/-Users-shreyash-Documents-wecre8/e0a28f20-c391-41cd-b78e-464f474c06bf/scratchpad && Chrome.app/Contents/MacOS/Google Chro…`
10. `{"command":"cd /Users/shreyash/Documents/wecre8/onecontext/web/docs && python3 -`
11. `{"command":"S=/private/tmp/claude-501/-Users-shreyash-Documents-wecre8/e0a28f20-c391-41cd-b78e-464f474c06bf/scratchpad && mkdir -p \"$S/frame\"`
12. `{"command":"python3 -`
13. `pkill -f "http.server 8765"`
14. `git add web/docs/index.html web/index.html README.md .onecontext/wiki && git commit -q -m "Website: add /docs documentation page (install, commands, database s…`
15. `{"command":"for i in $(seq 1 30) && do code=$(curl -s -o /tmp/oc-docs.html -w '%{http_code}' https://onecontext.wecre8agency.com/docs/) && if [ \"$code\" = \"2…`

Related: [[project:onecontext-8a8aa5:knowledge:architecture-overview|Architecture overview]]
