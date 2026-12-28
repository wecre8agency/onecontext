<p align="center">
  <a href="https://onecontext.wecre8agency.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="web/logo.svg" />
      <img src="web/logo-black.svg" alt="OneContext logo" width="96" height="96" />
    </picture>
  </a>
</p>

<h1 align="center">OneContext</h1>

<p align="center">
  <strong>Cross-harness memory and a failure-preserving Token Firewall for your AI coding tools.</strong><br />
  One command connects all 42 AI tools on your machine to one local vault, plus a Chrome extension for web AI.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@wecre8agency/onecontext"><img src="https://img.shields.io/npm/v/@wecre8agency/onecontext" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-brightgreen" alt="Node 20 or newer" />
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" />
</p>

<p align="center">
  <a href="https://onecontext.wecre8agency.com">Website</a> ·
  <a href="https://onecontext.wecre8agency.com/docs/">Documentation</a> ·
  <a href="https://www.npmjs.com/package/@wecre8agency/onecontext">npm</a>
</p>

---

## What it does

- **Travels across tools.** `CLAUDE.md` and `.cursor/rules` only work inside one tool. OneContext is one vault that every connected harness reads, so a rule taught in Claude Code is recalled in Codex, Cursor and OpenCode.
- **Learns once.** Tell your AI tool a rule or preference ("keep in mind…", "from now on…", "whenever you…", "I prefer…", a list, or a screenshot of rules) and it is saved. Every later session recalls it; you never repeat yourself.
- **Connects what it learns, when it matters.** After a save, OneContext points the agent to notes that may be connected (same project, other projects, your personal notes). The agent links one only when it truly relates (`onecontext link "Checkout flow" "Payments API" --as "depends on"`); notes are never linked by guesswork.
- **Knows what belongs to what.** Parent (a company or workspace folder), child (a product or repo) and component (a package, service or module) are found from your folders and linked for you, while learning and while you build. See [Project structure](#project-structure).
- **Remembers.** Project knowledge, decisions and step-by-step workflows, saved as plain Markdown on your machine.
- **Recalls on its own.** The right notes are handed to your AI tool before each prompt and tool call. You don't have to ask.
- **Saves tokens without hiding failures.** The Token Firewall stores long command and test output on disk and hands the AI a short summary that keeps real stack frames, assertion diffs and compiler errors. It runs where the host lets hooks rewrite output: Claude Code and Codex (see the [matrix](#tool-support-matrix)).
- **Shows a graph.** Browse, search and edit your memory in a local web UI.

A one-time Google sign-in, no cloud storage, no extra npm dependencies. Your notes stay on your computer.

---

## Install

You need **Node.js 20 or newer** (check with `node -v`). Node 22.5+ is recommended: it uses the built-in SQLite full-text index (FTS5). On Node 20 LTS, OneContext switches to a built-in pure-JS index automatically, with nothing to install.

```bash
npm i -g @wecre8agency/onecontext
# or, without a global install:
npx @wecre8agency/onecontext connect
```

**One command connects all 42 AI tools on your machine.** It detects and wires each installed AI tool in one shot, starts the local vault and daemon, enables the cache-safe compression proxy for Claude Code (when no custom gateway is set), and learns your repo with zero LLM tokens. **Open a new session in your AI tool** and OneContext is active.

Check that it worked:

```bash
onecontext status
```

> **Nothing connected?** Some npm versions block install scripts. Run `onecontext connect` once and you're set.

### Tool support matrix (42 AI tools + Chrome extension)

Every tool shares the same local Markdown vault. What differs is how much each host lets OneContext do. Claude Code, Codex and Antigravity get the full Token Firewall; the other 39 get memory and recall.

**Full Token Firewall + lifecycle hooks + MCP (3)**

| Tool | What you get |
| --- | --- |
| Claude Code | Lifecycle hooks, Token Firewall, Cache-Safe Proxy (auto-enabled), MCP + `CLAUDE.md` |
| Codex | Lifecycle hooks, Token Firewall, MCP + `AGENTS.md` (trust the hooks once in `/hooks`) |
| Antigravity (IDE, App, CLI & T3 Code) | Lifecycle hooks, Token Firewall (`overwriteResult`), MCP in both `config/` and `antigravity/` |

**Lifecycle hooks + MCP + shared memory (2)**

| Tool | What you get |
| --- | --- |
| Gemini CLI | Lifecycle hooks (`SessionStart`, `BeforeAgent`), MCP + `GEMINI.md`. Gemini does not let hooks rewrite shell output |
| Cursor | Lifecycle hooks (`beforeSubmitPrompt`, `afterShellExecution`), MCP + `.cursor/rules`. Cursor does not let hooks rewrite shell output |

**Shared local vault via MCP, auto-connected in one command (37)**

| Tool | What you get |
| --- | --- |
| Claude Desktop | MCP (`claude_desktop_config.json`) |
| OpenCode | MCP + `AGENTS.md` |
| Windsurf | MCP (`mcp_config.json`) + global rules |
| GitHub Copilot CLI | MCP (`mcp-config.json`) |
| Cline | MCP (`cline_mcp_settings.json`) |
| Roo Code | MCP (`mcp_settings.json`) |
| Zed | MCP (`context_servers` in `settings.json`) |
| Continue | MCP (drop-in YAML) |
| AWS Kiro | MCP (`settings/mcp.json`) |
| Factory Droid | MCP (`mcp.json`) |
| Goose | MCP (`config.yaml`) |
| Amp | MCP (`amp.mcpServers` in `settings.json`) |
| Hermes Agent | MCP |
| Pi Agent | MCP |
| OMP (Oh My Pi) | MCP |
| Muse Code | MCP |
| fx | MCP |
| Qwen Code | MCP |
| Kimi Code CLI | MCP |
| Auggie CLI | MCP |
| Cortex Code | MCP |
| crow-cli | MCP |
| DeepAgents | MCP |
| CodeWhale | MCP |
| fast-agent | MCP |
| Junie (JetBrains) | MCP |
| Kilo Code | MCP |
| Minion Code | MCP |
| Mistral Vibe | MCP |
| Poolside | MCP |
| Qoder CLI | MCP |
| siGit Code | MCP |
| Stakpak | MCP |
| VT Code | MCP |
| Autohand Code | MCP |
| Grok Build | MCP |
| VS Code | MCP (`servers` in `mcp.json`, Copilot) |

**Web AI platforms** (ChatGPT, Claude.ai, Gemini Web, Morphic, Higgsfield, Runway): the local Chrome extension in `extensions/chrome-usage` tracks usage. Load it once with Load Unpacked in Chrome; browsers do not allow CLI auto-install.

The 37 MCP-only tools share the vault through MCP, so they get recall but no Token Firewall. Token Firewall shell-output trimming runs in Claude Code, Codex and Antigravity (plus the Cache-Safe Proxy in Claude Code). Any other MCP agent can use `onecontext mcp` as a local stdio server.

Installed a new AI tool later? Run `onecontext connect` to re-scan (or click **Connect All** in the OneContext popup). It's safe to re-run and never touches your own settings.

---

## Use it

Mostly, you just talk to your AI tool. Tell it a rule or walk it through a workflow and it saves it. Next time, it recalls it.

- **A one-line rule** ("from now on, always run tests") is saved by OneContext straight from your message.
- **Rules in a screenshot, a file or a long list** ("keep these email rules in mind" + an image): OneContext asks the AI tool, which can see them, to transcribe and save every rule.
- **Saving rules yourself:** `onecontext teach --type knowledge --title "Cold email rules" --steps -` reads one rule per line from stdin.

Commands you'll actually use:

| Command | What it does |
| --- | --- |
| `onecontext graph` | Open the memory graph in your browser (`http://127.0.0.1:41973`) |
| `onecontext status` | What's connected, how many notes you have, database sync |
| `onecontext savings` | Token meter: tokens saved, tokens added as context, and the net as a share of everything your agents used (`--range today\|7d\|30d\|all`) |
| `onecontext search "deploy"` | Search your memory |
| `onecontext teach --title "..." --steps "a; b; c"` | Save a workflow yourself |
| `onecontext link "Page A" "Page B" --as "depends on"` | Connect two notes |
| `onecontext structure` | Show the parent, child projects and components around this project |
| `onecontext lint` | Find stale, outdated or broken notes |
| `onecontext prune` | Preview noisy auto-captured drafts; `--apply` archives them |
| `onecontext update` | Update to the latest version |
| `onecontext uninstall` | Disconnect from your AI tools (your notes are kept) |
| `onecontext help` | Every command and option |

### Example: teach a workflow once

```bash
onecontext teach --title "Get Gmail OTP" \
  --steps "Open Gmail; Search 'verification code'; Copy the 6-digit code" \
  --domains mail.google.com \
  --triggers "otp,verification code"
```

From now on, whenever a connected AI tool opens `mail.google.com` or you mention an OTP, it gets these steps. Codes and secrets are removed before anything is saved.

### Keep memory clean

```bash
onecontext prune           # preview: lists the drafts that would be archived
onecontext prune --apply   # archive them (moved to .onecontext/archive/, never deleted)
```

Recall ranks notes you taught or verified above auto-captured drafts, expands common synonyms, and falls back to fuzzy matching, so a typo or a different word still finds the note.

Recall is also careful with tokens:

- **Only notes that concern the prompt.** A note is attached when you name one of its triggers or its website, or when enough of its distinctive words are in your prompt. One shared everyday word ("screen", "free") is not enough. Outlines OneContext wrote from the repo are attached only when you ask about the project.
- **Outdated notes stay out.** Relate the new note to the old one with `onecontext link "<new>" "<old>" --as supersedes`: the old one is no longer attached, and a search lists it last and names its replacement.
- **Once per session.** A note is sent in full once. If it matches again, one short line points back to it. After a compaction it can be sent again.
- **Linked notes are folded.** When two matching notes are linked in the graph, the best match is sent and the other is listed by title on its `connected` line.
- **Your words only.** Task notifications, system reminders and a tool call's own description never trigger recall.
- **A session budget.** After about 16,000 characters of recalled notes, recall sends titles and file paths instead of steps. Change it with `ONECONTEXT_RECALL_BUDGET` (characters).

Web pages and search answers up to 24 KB are never trimmed: they are the text your tool asked for.

When the Token Firewall trims an output, the full text stays on disk. Your AI tool can search it with the `onecontext_search_output` MCP tool, or read the file, which is never trimmed again. To skip trimming for one command, add `# onecontext:raw` to it; set `ONECONTEXT_RAW=1` to turn trimming off.

---

## Database support

OneContext works out of the box with nothing to set up. Postgres is optional, for syncing across machines.

| What | Uses | Setup |
| --- | --- | --- |
| Your notes | Plain Markdown files in `~/.onecontext/` and `<your-repo>/.onecontext/`. Open them in any editor or Obsidian. | None |
| Search index | SQLite full-text search (FTS5) built into Node 22.5+; a pure-JS index on Node 20, chosen automatically | None |
| Sync across machines *(optional)* | Any PostgreSQL: **Neon, Supabase, AWS RDS, or self-hosted** | One command |

The Markdown files are always the source of truth. The search index is rebuilt from them whenever needed.

### Connect PostgreSQL

```bash
onecontext db set
# Paste your connection string when asked, for example:
# postgresql://user:password@host/dbname?sslmode=require
```

Pasting it at the prompt keeps your password out of shell history. You can also pass it directly: `onecontext db set "postgresql://..."`.

What happens next:

- **Tables are created for you:** `onecontext_vaults`, `onecontext_pages`, `onecontext_meta`.
- **Sync runs on its own** in both directions: every 30 seconds, and a few seconds after each save.
- **The same repo on two machines shares one memory**, matched by its git remote.
- **If a note changed in both places, your local edit wins.**

| Command | What it does |
| --- | --- |
| `onecontext db set [url]` | Connect and start syncing |
| `onecontext db status` | Connection, page counts, last sync |
| `onecontext db sync` | Sync both ways now |
| `onecontext db push` | Upload local changes only |
| `onecontext db pull` | Download remote changes only |
| `onecontext db unset` | Stop syncing (your data in Postgres is kept) |

The connection string is saved in `~/.onecontext/database.json`, readable only by you, and is never printed in full. The `ONECONTEXT_DATABASE_URL` environment variable overrides it. SSL is on by default for remote hosts (`sslmode=require`); `verify-full`, `prefer` and `disable` are also supported.

Your memory is plain SQL, so you can query it directly:

```sql
SELECT title, type, updated_at
FROM onecontext_pages
WHERE vault_key = 'personal' AND NOT deleted
ORDER BY updated_at DESC;
```

---

## Pro and Team plans

Everything above is free and stays free. **Pro** ($9/month) and **Team** ($20 per seat/month, minimum 2 seats) add managed sync and team features. Buy on the [pricing page](https://onecontext.wecre8agency.com/pricing/) or from the terminal; payments are handled by Dodo Payments.

```bash
onecontext plan buy pro               # opens checkout, activates this machine once paid
onecontext plan buy team --seats 5
onecontext plan activate oc_live_...  # other machines: paste the key from the email or success page
onecontext plan                       # plan, seats, renewal date and features
```

| Command | What it does | Plan |
| --- | --- | --- |
| `onecontext plan manage` / `cancel` / `resume` / `seats N` / `recover --email` | Billing portal, cancel at period end, undo, change seats, re-send key | Pro, Team |
| `onecontext cloud enable [--key ocsk_...]` · `onecontext sync` | End-to-end encrypted sync across your machines (the daemon syncs every minute) | Pro |
| `onecontext skill packs [install\|update] <pack>` | Curated skill packs, kept up to date automatically | Pro |
| `onecontext savings --history` | Token savings by month across all your devices | Pro |
| `onecontext support "<message>"` | Priority support | Pro |
| `onecontext team vault create <name>` · `team invite <email> --role member` · `team join <code>` | Shared knowledge vaults | Team |
| `onecontext teach --scope team --vault <name> ...` | Team playbooks, recalled by every member's AI tools | Team |
| `onecontext team role` / `grant` / `remove` / `policy --strict on\|off` | Roles (owner, admin, member, viewer), vault access, strict secret guardrails | Team |

- **Conflict-safe.** If a note changed on two machines at once, your local edit stays and the other version is saved next to it as a `.conflict-*.md` file. Nothing is silently overwritten.
- **Encrypted end to end.** Notes are encrypted on your machine (AES-256-GCM) with a key only you hold; the server stores ciphertext. Keep the recovery code (`ocsk_...`) safe: it is the only way to add a new machine.
- **Strict guardrails on shared vaults.** API keys, tokens, `.env` values, credentialed connection strings and high-entropy strings are blocked before they reach a team vault.
- **Nothing is deleted if you cancel.** You drop back to Free and every vault stays on your machine. A failed renewal keeps paid features on for 7 days.

### Why pay when Markdown fits in Git?

Committing `.onecontext/wiki/` works for one repo, and it stays free. Paid plans cover what Git does not:

1. **Zero repo pollution.** Personal preferences, cross-repo playbooks and private workflows sync across your machines with end-to-end encryption, without committing `.onecontext/` into client or open-source repos.
2. **Team guardrails Git does not give you.** Role-based vault access (`owner`, `admin`, `member`, `viewer`), strict secret redaction before anything is shared, conflict-safe sync (`.conflict-*.md`, no silent overwrites), and curated skill packs.
3. **One memory across every repo, with a savings audit.** Verified playbooks follow you into every repo instead of living in one branch history, and token savings are tracked across all your devices over time.

---

## Privacy

- Your notes live on your machine. The graph UI only listens on `127.0.0.1`.
- Passwords, API keys, tokens, cookies, private keys and OTP codes are removed **before** anything is written to disk (and so before anything reaches Postgres).
- Your notes leave your machine only if you connect your own Postgres database, or turn on Pro/Team cloud sync, which is end-to-end encrypted.

---

## Update and uninstall

```bash
onecontext update        # latest version, re-connects your AI tools, restarts the background service
onecontext -v            # show the installed version
```

To remove OneContext, run these two in order:

```bash
onecontext uninstall                          # disconnects your AI tools first
npm uninstall -g @wecre8agency/onecontext
```

Your notes in `~/.onecontext/` stay until you delete them.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| My AI tool doesn't use OneContext | Run `onecontext connect`, then start a **new** session |
| Not sure the install script ran | Read `~/.onecontext/postinstall.log`, or just run `onecontext connect` |
| Want to see changes before they're made | `onecontext install --dry-run` |
| Only want some tools connected | `onecontext install --only claude,codex` |
| A tool lost its OneContext connection | Nothing to do: if an update, a settings sync or another program removes OneContext's entry from any of the 42 tools, it is put back within about two minutes. `onecontext uninstall --only <tool>` keeps it off, `ONECONTEXT_KEEP_WIRED=0` turns the check off |
| `API Error: 400 ... reading 'port'` in Claude Code | Fixed in 0.4.59: run `onecontext update`. Restarts, crashes and upgrades of the background service no longer reach your chat, in any tool |
| The meter shows 0 saved, or a low percentage | It is a share of every token your agents used, cached re-reads included, and most of the saving comes from the proxy. Run `onecontext proxy status`. If another tool rewrites Claude Code's settings and drops the proxy, OneContext puts it back within a minute, also after you tried another provider. `onecontext proxy disable` keeps it off |
| A deleted vault should come back | Run `onecontext init` in that folder. Nothing else recreates it |
| Port 41973 is already in use | Set `ONECONTEXT_PORT` to another port |
| Don't want install to run automatically | Set `ONECONTEXT_SKIP_POSTINSTALL=1` before `npm i -g` |

---

<details>
<summary><strong>How it works (advanced)</strong></summary>

### Where things are stored

```text
~/.onecontext/
├── personal/            # Your personal memory (never committed to any repo)
│   ├── CLAUDE.md        # Rules for how the wiki is written
│   ├── raw/             # Redacted traces and long command output
│   └── wiki/
│       ├── index.md     # Short catalog injected at session start
│       ├── log.md       # Append-only history
│       ├── knowledge/   # Facts, decisions, architecture notes
│       └── playbooks/   # Step-by-step workflows
├── projects.json        # Registered project vaults
├── index.sqlite         # Search index (rebuildable from the Markdown)
├── database.json        # Postgres connection, if you set one (mode 600)
└── queue.jsonl          # Background event queue

<your-repo>/.onecontext/ # Project memory (raw/ and archive/ are git-ignored)
```

### How memory is organised

Knowledge is a tree of topics (for example *Architecture › Backend › Rate limiting*). A new fact is filed into the deepest topic it fits: appended to that page without duplicates, added as a subtopic, or, only if nothing fits, started as a new topic. `--parent <slug>` places a page explicitly.

Search matches word stems and common synonyms, falls back to fuzzy matching for typos, ranks verified notes above drafts, then follows the graph 1 to 2 hops (parent topic, subtopics, linked notes), so related decisions and gotchas come back with the match. `onecontext link` adds a named relation to both pages (for example "decided by" on one side and "decides" on the other), and it shows up as a labelled edge in the graph.

### Project structure

```text
acme                    parent: the folder that holds your repos
  shop                  child: a repo
    components: apps/web, packages/ui
    shop-admin          part of shop (same name prefix, same remote owner)
  site
```

Each project gets a `Project map` page with named links: `child of`, `parent of`, `has component`, and `depends on` when one project declares another as a dependency. They show in the graph and in recall.

- **Parent:** a folder with a OneContext vault that holds two or more repos. Without a vault, a folder is adopted only when its name is specific (not `code` or `projects`) and most of its repos share one remote owner. Home, temp and system folders are never a parent.
- **Child:** a git repo up to two levels down. Each has its own memory. Worktrees, dependency folders and other people's clones in subfolders are left out.
- **Component:** npm, yarn, bun, pnpm, Lerna, Cargo, Go and uv workspace members, and folders with their own manifest. `onecontext learn` writes a note for each one (up to 24).
- **When:** during `onecontext learn`, at session start and end, and within a minute of a new repo or package appearing while the daemon runs.
- **Recall:** a child also sees its parent's notes, and its own page wins when both have one. Siblings stay separate.
- **Privacy:** it is all local, with no model calls. Project maps are git-ignored, so a public repo does not name the private projects around it.

Correct it by hand with `onecontext structure link <child> <parent>`, `structure unlink <child>` or `structure init <folder>`; detection never overrides that. Set `ONECONTEXT_STRUCTURE=0` to turn it off.

### MCP tools

`onecontext mcp` is a local MCP server with no dependencies. `onecontext install` registers it for you.

| Tool | What it does |
| --- | --- |
| `onecontext_recall` | Find notes for a task, website or tool |
| `onecontext_read` | Read one page with its links and backlinks |
| `onecontext_teach` | Save a workflow or fact (secrets removed first) |
| `onecontext_link` | Relate two pages with a named relation |
| `onecontext_lint` | Check for stale, drifted or orphaned pages |
| `onecontext_brief` | Quick pre-flight brief for a task |
| `onecontext_skill_attach` | Find and attach a matching skill |

### Claude Code hooks

| Hook | What it does |
| --- | --- |
| `SessionStart` | Adds the short memory index, built the same way every time so the prompt cache stays warm, and shows you a banner in the chat that OneContext is on |
| `UserPromptSubmit` | Recalls high-confidence matching notes and saves rules you teach |
| `PreToolUse` | Adds workflows for the website or tool being used |
| `PostToolUse` | Token Firewall: stores long output on disk and passes a summary that keeps stack frames, assertion diffs and compiler errors. Git, `ls`/`find`/`tree`, test runners, `tsc`/`eslint` and `gh` have their own filters |
| `PostToolUseFailure` | Marks a workflow as outdated so the next success fixes it |
| `PreCompact` / `PostCompact` | Keeps decisions when the conversation is compacted |
| `SessionEnd` | Queues the session to be filed into memory |

When a session starts, the chat shows a OneContext banner. On the left is a map of your memory graph drawn in braille: each circle is a note (personal on the left, project on the right), the lines are the real links between them, the OneContext core is the circle in the centre, and a faint dot grid fills the canvas behind it.

```
◆ OneContext v0.4.30 · active in this session
 · · · · · · · · · · · · ·
 · · ⡠●⢄ · · · · · ·⡠● · ·    Memory  ● 11 personal   ● 5 project (my-app)
 ·●⣔⡉⡸⠸⡱●⢄ · · · ⢀⠔⠊ · · ·            9 notes · 7 playbooks · teach once, recalled everywhere
 · ·⢸⠉●⣿⠭⣑⡭⣢⡀·⢀⡠⢊⣁⠤● · · ·
 ●⠒⢲⠓⠒⢒⢿⣭⣭⣽⣿⣿●⡷⣭⡥⠤⠤⠤⠤⠤⢤⣤⠤●    Latest  ✦ Browser navigation rules
 · ⡎⢀⣀●⠝⣖⡩⣓⠝⠁·⠈⠑⢌⡉⠒●⡖⠉⠁⢠⠊·            ✦ Cold email rules
 ·●⠉⠁· ⡰●⠊ · · · ⠈⠢⢄⠱⡀⡰⠁ ·    Saved   ▰▰▰▰▰▰▱▱▱▱ 57%  201k tokens
 · · ·●⠊ · · · · · ·⠑● · ·    Engine  ● running  ·  graph http://127.0.0.1:41973
 · · · · · · · · · · · · ·
```

**Other CLIs.** Codex runs the same session-start hook, so it shows the banner too, as plain text (Codex checks hook output strictly, so OneContext sends it only the fields Codex accepts). Codex asks you to trust new hooks once in `/hooks`; the banner and memory recall start after that. In any terminal, or a CLI whose hooks cannot show you text (Cursor, OpenCode, Antigravity), run `onecontext banner` (`--compact` for the text rows only, `--plain` for no colour).

A resumed or compacted session gets a one-line version, and a terminal narrower than about 100 columns gets the same rows without the graph. Only you see the banner: it is sent as the hook's `systemMessage`, so it uses no context tokens. Set `ONECONTEXT_BANNER=compact` to always skip the graph, `ONECONTEXT_BANNER=0` to hide the banner, or `NO_COLOR=1` (or `ONECONTEXT_BANNER_COLOR=0`) to drop the colours.

Hooks leave earlier messages unchanged. Cache hits depend on the provider. Codex runs the same hooks once you trust them in `/hooks`. Cursor gets `beforeSubmitPrompt` (note attribution) and `afterShellExecution` (trace capture), while MCP and `.cursor/rules/onecontext.mdc` deliver notes to the model; Cursor does not let hooks rewrite shell output, so output trimming stays Claude Code and Codex only.

### Install options

```bash
onecontext install --dry-run            # preview, writes nothing
onecontext install --only claude,codex  # claude, codex, cursor, opencode, gemini, hermes
onecontext install --project ~/code/app # project vault for this folder (default: current folder)
onecontext install --no-daemon          # don't start the background service
```

Config folders can be redirected with `ONECONTEXT_CLAUDE_DIR`, `ONECONTEXT_CODEX_DIR`, `ONECONTEXT_CURSOR_DIR`, `ONECONTEXT_OPENCODE_DIR`, `ONECONTEXT_GEMINI_DIR` and `ONECONTEXT_HERMES_DIR`. `ONECONTEXT_HOME` moves the whole data folder.

</details>

---

## Development

```bash
npm test
claude plugin validate --strict ./plugin
```

See [BENCHMARKS.md](./BENCHMARKS.md) for measurements and methodology. Released under the MIT [LICENSE](./LICENSE).
