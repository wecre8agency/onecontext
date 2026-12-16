---
id: "project:onecontext-8a8aa5:knowledge:decision-log"
slug: "decision-log"
title: "Decision log"
type: "knowledge"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "verified"
triggers:
  - "project decisions"
domains: []
tools: []
anchors: []
evidence:
  - "raw/runs/starter-359a7e43-0b34-4468-8e97-5370ac1df055.md"
  - "raw/traces/event-4060901c5818372ce3078222.json"
  - "raw/traces/event-f9529df29c2f9297315949f9.json"
  - "raw/traces/event-b20cfb88746da45699ec0c99.json"
tags:
  - "starter"
anchorCommits: {}
last_verified_at: "2026-12-15T07:08:51.124Z"
updated_at: "2026-12-16T06:36:46.908Z"
---

# Decision log

Keep raw evidence local and version the reviewed wiki pages. See [[architecture-overview]].

## Notes

- Only real decision lines are kept (regex on decid/chose/architect/because/design/store/schema/persist). _(auto, 2026-12-15)_
- The deploy was BLOCKED by Vercel: "The deployment was blocked because the commit author doesn't have permission to create deployments for this project." It is unresolved; it needs the user's choice (deploy a no-git copy / Swayam deploys / add the user to the Vercel team). _(auto, 2026-12-15)_
- `onecontext-website-deploy.md`: added that a BLOCKED deploy hangs at "Building…" and can be checked via the API (seen 2026-12-16; the user chose to skip). _(auto, 2026-12-16)_
