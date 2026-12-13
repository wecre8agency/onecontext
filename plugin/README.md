# MemWiki Claude Code Plugin

MemWiki attaches a **100% local-first Dual-Track Karpathy LLM Wiki**, **self-healing procedural playbook engine** ("teach once, run forever"), and **cache-safe Token Firewall** directly to Claude Code via native lifecycle hooks and skills.

## Included Components
- **8 Cache-Safe Lifecycle Hooks:** `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PreCompact`, `PostCompact`, and `SessionEnd`.
- **4 Bundled Skills:** `memwiki-ingest`, `memwiki-teach`, `memwiki-lint`, and `memwiki-handoff`.

## Quick Start
1. Initialize vaults: `node ./bin/memwiki.mjs init`
2. Start the `127.0.0.1` local daemon & minimal Obsidian-style Graph/MD UI: `node ./bin/memwiki.mjs daemon start`
3. Run Claude Code with this plugin: `claude --plugin-dir ./plugin`
