---
id: "project:onecontext-8a8aa5:knowledge:conventions"
slug: "conventions"
title: "Conventions"
type: "knowledge"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "verified"
triggers:
  - "conventions"
  - "code style"
  - "house rules"
  - "coding standards"
  - "agent rules"
domains: []
tools: []
anchors: []
evidence: []
tags:
  - "learned"
origin: "learned"
learned_hash: "067d7bdeedd79eabede51ae3bd353474f563dc8e3466301ccec50dc20d4a0b59"
anchorCommits: {}
last_verified_at: "2026-12-29T03:36:04.676Z"
updated_at: "2026-12-29T03:36:04.676Z"
---

# Conventions

House rules for working in this repository, distilled from its agent rule files, tooling config and existing agent memory.

## From `.cursor/rules/onecontext.mdc`

- description: OneContext local context and playbooks
- alwaysApply: true
- At task start, call the `onecontext_brief` MCP tool with the user request for intent, gaps, the matching micro-skill and a verify cue (advisory).
- Before any non-trivial task, call the `onecontext_recall` MCP tool with the task (and the website domain if relevant) and follow returned verified playbooks.
- Before exploring a git repo, read `.onecontext/wiki/knowledge/project-snapshot.md` (rebuilt from the repo whenever git HEAD moves).
- When a task needs a specialized skill (the brief shows `suggest_skill`), call the `onecontext_skill_attach` MCP tool with the topic.
- When the user teaches a repeatable flow, fix, rule or preference (typed, or in a screenshot or file: transcribe it), or you learn a project fact worth keeping, call `onecontext_teach` once, short (title + a few steps/gotchas, no logs or ...

Commands: [[dev-runbook]]. Layout: [[architecture-overview]].
