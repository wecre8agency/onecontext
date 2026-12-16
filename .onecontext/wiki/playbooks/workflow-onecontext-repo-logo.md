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
  - "dark mode should be obsidion like"
  - "Can you make the readme very easy and simple to use?"
  - "add logo to onecontext repo plss"
domains: []
tools:
  - "Bash"
anchors: []
evidence:
  - "raw/traces/event-7d7122386660d0beb0209ed8.json"
  - "raw/traces/event-2364d9a481e1922ee088c1b7.json"
  - "raw/traces/event-36846eb039333c26ec8b607f.json"
  - "raw/traces/event-9428cafb26cd0c9747b19ae6.json"
  - "raw/traces/event-65c276a961df31f2a78f1b4f.json"
  - "raw/traces/event-910d5d00c9a19f12cef68829.json"
  - "raw/traces/event-c3799be5787ae08ea61185fd.json"
  - "raw/traces/event-06ec5fd7ed0871d9cdda7b01.json"
  - "raw/traces/event-ec2a3e45743fb72e9f26e96e.json"
  - "raw/traces/event-ea5ee546b48cf472cbb22cee.json"
  - "raw/traces/event-efd37766bf53a7b91484aab9.json"
  - "raw/traces/event-cdb017639d4fe912a670a68f.json"
  - "raw/traces/event-6984509dedbe64213e45cd93.json"
  - "raw/traces/event-1a7d3d95aae39a0d5af6b5b7.json"
  - "raw/traces/event-d491ee91666f400b4502a874.json"
tags:
  - "auto-captured"
parent: "decision-log"
anchorCommits: {}
last_verified_at: null
updated_at: "2026-12-15T16:20:11.230Z"
---

# Onecontext repo logo

Auto-captured from a session in `onecontext` on 2026-12-15. Draft: these steps ran successfully but were not reviewed; check before relying on them.

Part of [[decision-log]].

**Goal:** dark mode should be obsidion like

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
