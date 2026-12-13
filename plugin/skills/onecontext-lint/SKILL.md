---
name: onecontext-lint
description: Health-check the local OneContext for stale anchors, drifted playbooks, orphan pages and unresolved wikilinks, then fix what it finds. Use when the user asks to check, clean or audit the wiki.
---

Audit the wiki and repair it.

1. Run `onecontext lint` (or `node "${ONECONTEXT_ROOT:-${CLAUDE_PLUGIN_ROOT}/..}/bin/onecontext.mjs" lint`).
2. For each drifted playbook, re-run the flow once; if it still works, update its `Verified Steps` with `onecontext teach` using the same title.
3. For each stale knowledge page, re-read the anchored files and update the page or remove the dead anchor.
4. For unresolved `[[wikilinks]]`, either create the target page or fix the link text. For orphans, link them from `index` or a related page.
5. Re-run lint and report what changed in a few lines.
