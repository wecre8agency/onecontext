---
name: onecontext-teach
description: Save a procedure, rule, preference or hard-won gotcha to the local OneContext so it is recalled automatically. Use when the user says "remember...", "keep in mind...", "from now on...", "always/never...", "follow these rules", shares rules in a screenshot or file, or when you just completed a multi-step browser or CLI flow worth repeating.
---

Save what the user taught to OneContext so every later session recalls it on its own.

1. Collect: a short title, then the content. For rules or preferences, every rule, one per line (transcribe rules that are in screenshots or attached files). For a flow, the ordered steps that actually worked, the domains involved (for example `mail.google.com`), trigger phrases a user would say, and gotchas that cost time.
2. Never include secrets, codes, cookies, tokens or passwords. OneContext redacts on write, but leave them out anyway.
3. Save rules or facts as knowledge, one per line on stdin (add `--scope project` for repo-only rules):

```bash
onecontext teach --type knowledge --title "<topic, e.g. Cold email rules>" --steps - <<'EOF'
<rule 1>
<rule 2>
EOF
```

   Save a flow as a playbook:

```bash
onecontext teach --title "<title>" --steps "<step 1>; <step 2>; <step 3>" --domains "<domain>" --triggers "<phrase>, <phrase>"
```

4. If `onecontext` is not on PATH, run `node "${ONECONTEXT_ROOT:-${CLAUDE_PLUGIN_ROOT}/..}/bin/onecontext.mjs" teach ...` with the same arguments.
5. Report the saved page path in one line.
