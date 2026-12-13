# MemWiki

**Local-first Dual-Track Karpathy LLM Wiki, Self-Healing Procedural Playbook Engine, and Cache-Safe Token Firewall for Claude Code.**

Everything lives **100% locally on your machine** as plain, Obsidian-compatible Markdown (`[[wikilinks]]`, YAML frontmatter, `index.md`, `log.md`) indexed by Node's built-in SQLite FTS5. Zero cloud storage, zero external npm dependencies, zero CDN calls, and loopback-only (`127.0.0.1`) serving.

---

## What It Solves

1. **Declarative Knowledge (`wiki/knowledge/`)** — Karpathy's 3-layer LLM Wiki (`raw/` immutable sources → `wiki/` LLM-compiled Markdown → `CLAUDE.md` schema) anchored to Git commit SHAs so code drift auto-flags stale notes.
2. **Procedural Playbooks ("Teach Once, Run Forever", `wiki/playbooks/`)** — Teach Claude how to do recurring flows once (fetching an OTP from Gmail, navigating an internal dashboard, running a project workflow). MemWiki captures user directions, scrubs secrets before writing to disk, recalls playbooks automatically by intent (`UserPromptSubmit`) or domain (`PreToolUse`), and self-heals drifted steps when UIs change (`PostToolUseFailure` → recovery).
3. **Cache-Safe Token Firewall (`PostToolUse` `updatedToolOutput`)** — Spills noisy Bash/test/MCP payloads into local `raw/runs/` and feeds Claude only the diagnostic summary + 1-hop raw file pointer, keeping Anthropic prompt-cache prefixes warm (`$0.10/M` reads vs `$4/M` rebuilds).
4. **Minimal Obsidian-Style Graph & MD Preview UI (`127.0.0.1:41973`)** — Project-specific & Personal vault switcher, interactive force-directed graph with `Global` / `1-Hop` / `2-Hop` traversal, live breadcrumb trails, clickable `[[wikilinks]]`, full Markdown preview + raw edit, and backlinks.

---

## Requirements

- **Node.js >= 22.5** (tested on Node 25.8.0 with built-in `node:sqlite`)
- **Claude Code CLI** (optional for standalone CLI/UI; required for plugin hooks)

---

## Quick Start

```bash
# 1. Initialize personal (~/.memwiki/personal-wiki) + current project (.memwiki) vaults
node ./bin/memwiki.mjs init

# 2. Start the 127.0.0.1-only local daemon & open the minimal Graph + MD Preview UI
node ./bin/memwiki.mjs daemon start
# -> prints http://127.0.0.1:41973

# 3. Load the MemWiki plugin into Claude Code for a session (zero changes to ~/.claude)
claude --plugin-dir "$(pwd)/plugin"

# Or inspect / install globally for your user
node ./bin/memwiki.mjs install-plugin
```

---

## CLI Commands

```bash
memwiki init [dir]                  # Create personal + project vaults with starter wiki
memwiki daemon start|stop|status    # Manage the 127.0.0.1 local daemon + Graph/MD UI
memwiki open                        # Print the local UI URL
memwiki install-plugin [--apply]    # Show or run Claude Code plugin setup
memwiki teach --title "..." \
  --steps "Open Gmail; Search OTP; Copy 6-digit code" \
  --domains "mail.google.com" \
  --triggers "get otp,gmail otp" \
  --scope personal                  # Save a verified playbook (auto-redacted)
memwiki search <query>              # Hybrid BM25 + domain/trigger search
memwiki lint                        # Audit Git-SHA staleness, drifted playbooks, orphans & broken links
memwiki status                      # Vault counts, queue status & token-firewall telemetry
memwiki export-skills               # Export verified playbooks to Claude Code SKILL.md files
```

---

## Architecture & Vault Layout

```text
~/.memwiki/
├── personal-wiki/          # Strictly local personal vault (never committed to repos)
│   ├── CLAUDE.md           # Wiki schema & rules
│   ├── raw/                # Immutable, secret-redacted traces, corrections & spilled logs
│   └── wiki/
│       ├── index.md        # Compact catalog (<=9.5K chars) injected at SessionStart
│       ├── log.md          # Append-only chronological audit trail
│       ├── knowledge/      # Entity, concept & architecture notes
│       └── playbooks/      # Reusable browser, CLI & workflow procedures
├── projects.json           # Registered local project vaults
├── index.sqlite            # Local SQLite FTS5 + telemetry index (rebuildable from .md)
└── queue.jsonl             # Durable async event queue (<50ms hook return)

<your-repo>/.memwiki/       # Project-scoped vault (.gitignore ignores raw/)
```

### Claude Code Hook Lifecycle (`plugin/hooks/hooks.json`)

| Hook | Behavior | Cache Safe? |
|---|---|---|
| `SessionStart` | Injects compact `wiki/index.md` (`≤9.5K` chars) + `watchPaths`; skips re-inject on warm resume | Yes (append-only) |
| `UserPromptSubmit` | Recalls matching playbooks/notes via factual `additionalContext`; detects & queues user teaching | Yes (turn-end append) |
| `PreToolUse` | Injects site/domain playbooks & gotchas when touching known domains (`mail.google.com`, etc.) without mutating `updatedInput` | Yes (auto-mode safe) |
| `PostToolUse` | Token Firewall spills >8KB Bash/MCP noise to `raw/runs/` via `updatedToolOutput`; queues redacted trace/recovery | Yes (deterministic) |
| `PostToolUseFailure` | Flags active playbook as `drifted` so the next successful recovery auto-heals it | Yes |
| `PreCompact` / `PostCompact` | Preserves decisions/anchors during compaction; compiles `compact_summary` into `wiki/knowledge/` | Yes |
| `SessionEnd` | Fast `<50ms` async enqueue (well under the 1.5s budget) to compile session trajectories | Yes |

---

## Privacy & Secret Redaction

Every write to `raw/` or `wiki/` passes through the deterministic local redaction firewall (`src/core/redactor.mjs`) before hitting disk. OTP/verification codes (4–8 digits in OTP/verify contexts), API keys, Bearer tokens, JWTs, `Cookie`/`Set-Cookie` headers, private key blocks, and `password=`/`secret=` values are scrubbed automatically while preserving the reusable workflow steps.

The HTTP server binds strictly to `127.0.0.1` and enforces local `Host`, `Origin`, and `Sec-Fetch-Site` checks.

---

## Running Tests & Plugin Validation

```bash
npm test
claude plugin validate --strict ./plugin
```
