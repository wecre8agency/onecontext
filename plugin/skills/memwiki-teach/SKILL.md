---
name: memwiki-teach
description: Save a procedure, rule, or hard-won gotcha to the local MemWiki as a reusable playbook. Use when the user says "remember how to...", "from now on...", "always/never...", or when you just completed a multi-step browser or CLI flow worth repeating.
---

Save a verified procedure to MemWiki so it is recalled automatically next time.

1. Collect: a short title, the ordered steps that actually worked, the domains involved (for example `mail.google.com`), trigger phrases a user would say, and gotchas that cost time.
2. Never include secrets, codes, cookies, tokens or passwords. MemWiki redacts on write, but leave them out anyway.
3. Save it with the CLI (add `--scope project` for repo-specific procedures):

```bash
memwiki teach --title "<title>" --steps "<step 1>; <step 2>; <step 3>" --domains "<domain>" --triggers "<phrase>, <phrase>"
```

4. If `memwiki` is not on PATH, run `node "${MEMWIKI_ROOT:-${CLAUDE_PLUGIN_ROOT}/..}/bin/memwiki.mjs" teach ...` with the same arguments.
5. Report the saved page path in one line.
