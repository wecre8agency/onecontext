---
id: "project:onecontext-8a8aa5:knowledge:how-the-savings-numbers-are-worked-out"
slug: "how-the-savings-numbers-are-worked-out"
title: "How the savings numbers are worked out"
type: "knowledge"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "verified"
triggers: []
domains: []
tools: []
anchors: []
evidence: []
tags: []
parent: "module-src-cli"
anchorCommits: {}
last_verified_at: "2026-12-28T19:11:42.259Z"
updated_at: "2026-12-28T19:11:42.259Z"
---

# How the savings numbers are worked out

Part of [[module-src-cli|Module: src/cli]].

- The percentage is always net saved / (tokens the agents used + net saved). Never a share of only the text OneContext handled: with the proxy off that base shrinks to almost nothing
- Every screen (pop-up, menu bar, browser, share card, status line, CLI, MCP) takes it from src/core/savings.mjs. The page never works out a percentage itself
- Use comes from the agents' own logs, which count the whole conversation again on every call. So a trimmed output or recalled note counts once per later call of the same conversation, up to its compaction. A subagent is its own conversation
- Finished days are kept in savings-days.json in the OneContext home, because Claude Code deletes its logs after 30 days
- A sudden drop in the percentage usually means the proxy is off: check onecontext proxy status first
- Check the pop-up for scrollbars in the native engine (WKWebView started with -AppleShowScrollBars Always). Headless Chrome does not show them
