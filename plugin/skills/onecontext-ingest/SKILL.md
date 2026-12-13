---
name: onecontext-ingest
description: Compile the current session's decisions, architecture notes and verified procedures into the local OneContext. Use after finishing a feature, a debugging session, or a non-obvious flow, or when the user asks to "save this to the wiki".
---

Turn what was learned in this session into durable wiki pages.

1. Pick what is durable: architecture decisions, module responsibilities, verified command sequences, symbol anchors (`path/to/file.ts:symbolName`). Skip transient chatter and anything secret.
2. Knowledge facts: `onecontext teach --title "<title>" --steps "<fact or step>; <fact or step>" --scope project`. Use `--scope personal` for facts that apply across projects.
3. Link related pages with `[[wikilinks]]` by editing the page under `.onecontext/wiki/knowledge/` (project) or `~/.onecontext/personal/wiki/` (personal).
4. Run `onecontext lint` to confirm no unresolved links or stale anchors were introduced.
5. Reply with the list of pages written.
