---
name: onecontext-handoff
description: Write a compact session handoff into the local OneContext so the next session starts with the right context. Use before ending a long session, before a manual compaction, or when the user asks for a handoff.
---

Leave the next session a clean starting point.

1. Summarise in under 15 lines: goal, decisions made (with why), files and symbols touched, what is verified versus guessed, open questions, exact next step.
2. Save it as a project knowledge page:

```bash
onecontext teach --scope project --title "Handoff <short topic>" --steps "<decision or state>; <decision or state>; <next step>"
```

3. The context index is injected at the next session start, so keep the title descriptive.
4. Never include secrets or raw tool output; reference `raw/` artifacts by path instead.
