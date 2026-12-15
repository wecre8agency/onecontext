<p align="center">
  <a href="https://onecontext.wecre8agency.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="web/logo.svg" />
      <img src="web/logo-black.svg" alt="OneContext logo" width="96" height="96" />
    </picture>
  </a>
</p>

<h1 align="center">OneContext</h1>

<p align="center"><strong>Local context, self-healing procedural playbooks, and a cache-safe token firewall for Claude Code.</strong></p>

Everything lives **100% locally on your machine** as plain, Obsidian-compatible Markdown (`[[wikilinks]]`, YAML frontmatter, `index.md`, `log.md`) indexed by Node's built-in SQLite FTS5. Zero cloud storage, zero external npm dependencies, zero CDN calls, and loopback-only (`127.0.0.1`) serving.

---

## What It Solves

1. **Declarative Knowledge (`wiki/knowledge/`)** — OneContext keeps immutable sources in `raw/` and compiles notes into `wiki/` using the schema in `CLAUDE.md`. Git commit anchors flag stale notes when the code changes.
2. **Procedural Playbooks ("Teach Once, Run Forever", `wiki/playbooks/`)** — Teach Claude how to do recurring flows once (fetching an OTP from Gmail, navigating an internal dashboard, running a project workflow). OneContext captures user directions, scrubs secrets before writing to disk, recalls playbooks automatically by intent (`UserPromptSubmit`) or domain (`PreToolUse`), and self-heals drifted steps when UIs change (`PostToolUseFailure` → recovery).
3. **Cache-Safe Token Firewall (`PostToolUse` `updatedToolOutput`)** — Spills noisy Bash/test/MCP payloads into local `raw/runs/` and feeds Claude only the diagnostic summary + 1-hop raw file pointer, keeping Anthropic prompt-cache prefixes warm (`$0.10/M` reads vs `$4/M` rebuilds).
4. **Minimal Obsidian-Style Graph & MD Preview UI (`127.0.0.1:41973`)** — Project-specific & Personal vault switcher, interactive force-directed graph with `Global` / `1-Hop` / `2-Hop` traversal, live breadcrumb trails, clickable `[[wikilinks]]`, full Markdown preview + raw edit, and backlinks.

---

## Requirements

- **Node.js >= 22.5** (tested on Node 25.8.0 with built-in `node:sqlite`)
- **Claude Code CLI** (optional for standalone CLI/UI; required for plugin hooks)

---

## Quick Start

```bash
# Install globally: this alone connects every AI tool found on the machine
npm i -g @wecre8agency/onecontext

# Open your local Obsidian-inspired Knowledge Graph UI anytime
onecontext graph
```

A global install runs `onecontext install` for you (npm `postinstall`), so every new session in every connected tool uses OneContext from then on. It skips local/dependency installs, `npx`, CI and `sudo` installs; set `ONECONTEXT_SKIP_POSTINSTALL=1` to opt out, and run `onecontext install` yourself any time (after installing a new AI tool, or with `npm i -g --ignore-scripts`). npm hides script output, so the result is saved to `~/.onecontext/postinstall.log`. npm 11.20+ warns about install scripts not listed in `allowScripts`; if your npm blocks them, use `npm i -g --allow-scripts=@wecre8agency/onecontext @wecre8agency/onecontext` or just run `onecontext install` once.

`install` detects **Claude Code, Codex, Cursor, OpenCode, Gemini CLI and Hermes** and wires each one to your local vaults. Existing settings, hooks, MCP servers, comments and `AGENTS.md` content are preserved, re-running is idempotent, and every OneContext entry is tagged so it can be removed cleanly:

| Harness | What gets wired | Automatic? |
| --- | --- | --- |
| Claude Code (`~/.claude` and `$CLAUDE_CONFIG_DIR`, e.g. an Orca profile) | Hooks tagged `ONECONTEXT_MANAGED=1` in `settings.json`, `env.ONECONTEXT_ROOT`, verified playbooks exported as skills | Yes: hooks inject context before each prompt and tool call |
| Codex (`~/.codex`) | Hooks appended to `hooks.json`, `[mcp_servers.onecontext]` in `config.toml`, an auto-recall directive in `AGENTS.md` | Yes, after you trust the hooks once in `/hooks` |
| Cursor (`~/.cursor`) | `mcpServers.onecontext` in `mcp.json`, project `.cursor/rules/onecontext.mdc` (`alwaysApply: true`); the Cursor CLI is approved for your home folder and the project | Via MCP + always-on rule; the Cursor CLI asks once per new folder |
| OpenCode (`~/.config/opencode`) | `mcp.onecontext` in `opencode.json` or `opencode.jsonc` (edited in place, comments kept) + a directive in the global `AGENTS.md` | Via MCP + global rule |
| Gemini CLI (`~/.gemini`) | `mcpServers.onecontext` in `settings.json` (comments kept) + a directive in `GEMINI.md` | Via MCP + global context file |
| Hermes (`~/.hermes`) | `mcp_servers.onecontext` in `config.yaml` (between `# onecontext:start/end` markers) | Via MCP |

```bash
onecontext install --dry-run                 # preview, writes nothing
onecontext install --only claude,codex       # just these harnesses
onecontext install --no-daemon --project ~/code/app
onecontext uninstall                         # removes only OneContext entries; vaults untouched
```

Run `onecontext uninstall` **before** `npm uninstall -g @wecre8agency/onecontext`: npm no longer runs uninstall scripts, so the tools would keep pointing at the removed package.

Config dirs can be redirected with `ONECONTEXT_CLAUDE_DIR`, `ONECONTEXT_CODEX_DIR`, `ONECONTEXT_CURSOR_DIR`, `ONECONTEXT_OPENCODE_DIR`, `ONECONTEXT_GEMINI_DIR` and `ONECONTEXT_HERMES_DIR` (the test suite relies on this and never touches your real configs).

### Local MCP server

`onecontext mcp` is a zero-dependency stdio MCP server (JSON-RPC 2.0, newline-delimited) that any MCP-capable tool can launch:

- `onecontext_recall { query, domain?, tool?, scope?, limit? }`: verified playbooks and knowledge cards with compact steps
- `onecontext_read { id }`: full redacted page plus backlinks and outlinks
- `onecontext_teach { title, steps?, body?, type?, scope?, domains?, triggers?, tags?, gotchas? }`: saves a playbook; secrets and OTPs are redacted before disk
- `onecontext_lint { projectDir? }`: Git-SHA freshness, drift and orphan lint
- Resource `onecontext://index`: the compact personal + project index

```bash
node ./bin/onecontext.mjs daemon start      # Graph + MD preview UI at http://127.0.0.1:41973
claude --plugin-dir "$(pwd)/plugin"         # alternative: load only the Claude Code plugin for one session
```

---

## CLI Commands

```bash
onecontext update                      # Update to the latest npm version, re-wire AI tools, restart daemon
                                       # (also: onecontext --update / upgrade; check with onecontext -v)
onecontext install [--dry-run] [--no-daemon] [--project dir] [--only claude,codex,cursor,opencode,gemini,hermes]
                                       # Init vaults, start daemon, auto-wire every detected LLM harness
onecontext uninstall [--dry-run] [--only ..]   # Remove only OneContext entries (vaults untouched)
onecontext mcp                         # Local stdio MCP server (recall / read / teach / lint)
onecontext init [dir]                  # Create personal + project vaults with starter wiki
onecontext daemon start|stop|status    # Manage the 127.0.0.1 local daemon + Graph/MD UI
onecontext open                        # Print the local UI URL
onecontext install-plugin [--apply]    # Claude-only plugin setup via the plugin marketplace
onecontext teach --title "..." \
  --steps "Open Gmail; Search OTP; Copy 6-digit code" \
  --domains "mail.google.com" \
  --triggers "get otp,gmail otp" \
  --scope personal                  # Save a verified playbook (auto-redacted)
onecontext search <query>              # Hybrid BM25 + domain/trigger search
onecontext lint                        # Audit Git-SHA staleness, drifted playbooks, orphans & broken links
onecontext status                      # Vault counts, queue status & token-firewall telemetry
onecontext export-skills               # Export verified playbooks to Claude Code SKILL.md files
onecontext db set <postgres-url>       # Mirror all memory to Postgres (Neon or any Postgres); alias: set-database
onecontext db status|sync|push|pull|unset
```

---

## Postgres Memory Store (optional)

Keep your memory in your own PostgreSQL database (Neon, Supabase, RDS, or any self-hosted Postgres) so it follows you across machines and can be queried with SQL.

```bash
onecontext db set "postgresql://user:password@ep-xxx.us-east-2.aws.neon.tech/neondb?sslmode=require"
# or paste the URL on stdin so it never lands in shell history:
onecontext db set
```

- **Zero dependencies.** OneContext ships its own Postgres client (TLS with SNI, SCRAM-SHA-256 / MD5 auth, parameterized queries). `sslmode` follows libpq: `require` (default for remote hosts), `verify-full`, `prefer` (default for localhost), `disable`.
- **Tables are created if missing:** `onecontext_vaults`, `onecontext_pages` (one row per wiki page or raw evidence file, with `type`, `title`, `status`, `triggers`, `domains`, `tags`, `tools`, `frontmatter` as JSONB, `body`, `content`, `content_hash`, soft-delete flag, `updated_at`, `updated_by`), and `onecontext_meta`.
- **Two-way sync.** Markdown on disk stays the source of truth. The daemon syncs every 30 s and about 2.5 s after each save. `db sync` / `db push` / `db pull` sync on demand. Remote changes are pulled into the vault and the local index is rebuilt. Local edits and deletes are pushed. If a file changed on both sides, the local edit wins and is pushed.
- **Same memory everywhere.** The personal vault maps to `personal`. A project vault maps to its git remote (`repo:github.com/org/repo`), so the same repo on two machines shares one project memory. A project without a remote uses its local id.
- **Security.** The URL is stored in `~/.onecontext/database.json` with mode `600` and is never printed unmasked. `ONECONTEXT_DATABASE_URL` overrides it. Content is redacted before it reaches disk, so it is also redacted in Postgres. `db unset` stops syncing and leaves remote data untouched.

```sql
-- Query your memory directly
SELECT title, status, domains FROM onecontext_pages
WHERE vault_key = 'personal' AND type = 'playbook' AND NOT deleted ORDER BY updated_at DESC;
```

---

## How memory is organised (topic tree) and searched

Knowledge is a **tree of topic pages**, not a flat list. Each page can have a `parent`
(e.g. *Architecture › Backend › Rate limiting*), shown as an indented tree in `wiki/index.md`.

**Saving goes into the right node.** A new fact (from `onecontext teach --type knowledge`, the
`onecontext_teach` MCP tool, a rule you teach in chat, or a decision from a compacted session)
is routed by walking the tree from the best-matching top-level topic down to the deepest
subtopic that still fits, then:

- **updated in place**: appended to that page, inside its best-matching `## Section`,
  deduplicated (repeating a fact writes nothing);
- **added as a subtopic**: a distinct, multi-line subject gets its own page under that topic,
  linked from the parent's `## Subtopics`;
- **new top-level topic**: only when nothing in the vault fits.

Auto-captured lines are tagged `(auto, date)`; session workflows hang under the topic they
belong to. `--parent <slug>` places a page explicitly.

**Searching follows the graph.** `onecontext_recall` / `onecontext search` match on stemmed
terms (no stopwords, so "tests" finds "test"), then walk the memory graph from the matches 1-2
hops (`depth`): parent topic, subtopics and linked notes come back as `related`, each saying how
it was reached (`part of "Rate limiting"`, 2 hops). Every result shows its topic path.
`onecontext_read` returns a page plus its connected pages with one-line excerpts.

**Relations between any two nodes.** Pages at any depth can be related with a named relation:
`onecontext_link` (MCP), `links` on `onecontext_teach`, or
`onecontext link "Backend caching" "Decision: use Redis" --as "decided by"`. The link is written to
both pages' `## Related` sections (`- decided by: [[...]]` on one, `- decides: [[...]]` on the
other), drawn as a labelled edge in the graph, and returned by recall (`decided by "Backend
caching"`), so a topic and the decisions, APIs or gotchas it depends on come back together.
Re-linking a pair relabels it; nothing is duplicated.

## Architecture & Vault Layout

```text
~/.onecontext/
├── personal/          # Strictly local personal vault (never committed to repos)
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

<your-repo>/.onecontext/       # Project-scoped vault (.gitignore ignores raw/)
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
