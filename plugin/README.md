# OneContext Claude Code Plugin

OneContext attaches **local context in linked Markdown notes**, **self-healing procedural playbook engine** ("teach once, run forever"), and **cache-safe Token Firewall** directly to Claude Code via native lifecycle hooks and skills.

## Included Components
- **8 Cache-Safe Lifecycle Hooks:** `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PreCompact`, `PostCompact`, and `SessionEnd`.
- **4 Bundled Skills:** `onecontext-ingest`, `onecontext-teach`, `onecontext-lint`, and `onecontext-handoff`.

## Quick Start
1. Initialize vaults: `node ./bin/onecontext.mjs init`
2. Start the `127.0.0.1` local daemon & minimal Obsidian-style Graph/MD UI: `node ./bin/onecontext.mjs daemon start`
3. Run Claude Code with this plugin: `claude --plugin-dir ./plugin`
