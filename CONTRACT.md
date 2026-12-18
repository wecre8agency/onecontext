# OneContext v0.1 — Internal Module & API Contract

**Hard constraints (both builders must obey):**
- Pure **Node.js ESM** (`"type": "module"`, Node 25.8.0 installed, compatible with Node >=22.5).
- **ZERO external npm dependencies** — use Node built-ins only (`node:fs`, `node:path`, `node:os`, `node:http`, `node:crypto`, `node:child_process`, `node:sqlite`, `node:test`, `node:assert`).
- **100% Local-First:** Never make outbound network requests by default. Daemon binds strictly to `127.0.0.1` (default port `41973`, override via `ONECONTEXT_PORT`).
- All filesystem roots honor env overrides for isolated testing:
  - `ONECONTEXT_HOME` (default: `path.join(os.homedir(), '.onecontext')`)
  - `ONECONTEXT_PROJECT_DIR` (default: `process.cwd()`)

---

## 1. Vault Directory Layout on Disk (Local Context and Procedural Playbooks)

- Personal vault: `${ONECONTEXT_HOME}/personal/`
  - `CLAUDE.md` (schema & rules)
  - `raw/traces/`, `raw/corrections/`, `raw/runs/` (immutable, redacted)
  - `wiki/index.md` (catalog, <=10K chars)
  - `wiki/log.md` (append-only `## [YYYY-MM-DD HH:MM] op | title`)
  - `wiki/knowledge/<slug>.md`
  - `wiki/playbooks/<slug>.md`
- Project vault: `${projectDir}/.onecontext/`
  - Same `raw/`, `wiki/index.md`, `wiki/log.md`, `wiki/knowledge/`, `wiki/playbooks/`, plus `.gitignore` ignoring `raw/` so raw logs/traces stay local while `wiki/` can optionally be Git-tracked.
- Registry & Index under `${ONECONTEXT_HOME}/`:
  - `projects.json` — array of `{ id, name, rootPath, addedAt, lastOpenedAt }`
  - `index.sqlite` — SQLite FTS5 + telemetry + pages metadata (rebuildable from Markdown)
  - `queue.jsonl` — fast append-only async queue for background compilation
  - `daemon.pid` / `daemon.json` — `{ pid, port, startedAt }`

---

## 2. Canonical Page Model & Frontmatter

Every Markdown file under `wiki/knowledge/*.md` or `wiki/playbooks/*.md` uses YAML frontmatter:
```yaml
---
id: personal:playbook:gmail-otp-fetch
slug: gmail-otp-fetch
title: Fetch OTP from Gmail
type: playbook          # knowledge | playbook | raw | index
scope: personal         # personal | project
projectId: null         # null for personal, project slug/hash for project
status: verified        # verified | drifted | stale | draft
triggers:
  - get OTP
  - verification code
  - gmail otp
domains:
  - mail.google.com
tools:
  - playwright
  - preview_act
anchors: []             # repo-relative file paths or path:symbol for Git freshness
anchorCommits: {}       # { "src/auth.js": "<git-sha>" }
evidence: []            # relative paths to raw/ files
tags:
  - browser
  - auth
last_verified_at: 2026-12-13T00:00:00Z
updated_at: 2026-12-13T00:00:00Z
---
```

---

## 3. Core Exports (`src/core/*` & `src/daemon/*`) — Owned by Delegate A (Codex)

### `src/core/paths.mjs`
- `getOneContextHome()`
- `getPersonalVaultDir()`
- `getProjectVaultDir(projectDir)`
- `getProjectId(projectDir)` -> deterministic short id (`<basename>-<6char-sha>`)
- `registerProject(projectDir)` -> updates `${ONECONTEXT_HOME}/projects.json`, returns project record
- `listProjects()` -> returns array of project records

### `src/core/redactor.mjs`
- `redactText(text, options?)` -> `{ text, redactions: [{ kind, count }], redactedCount }`
  - Deterministically scrubs: OTP / verification codes (4–8 digits near OTP/code/verify/pin keywords), OpenAI/Anthropic/AWS/GitHub/Stripe/generic API keys & bearer tokens, JWTs (`eyJ...`), private key blocks (`-----BEGIN ... PRIVATE KEY-----`), `Cookie:` / `Set-Cookie:` headers, `password=` / `passwd` / `secret=` assignments, and sensitive auth query params.
- `redactObject(obj)` -> deep-clones & redacts string values recursively, returns `{ value, redactedCount, redactions }`.

### `src/core/markdown.mjs`
- `slugify(str)`
- `parseMarkdownPage(rawContent)` -> `{ frontmatter, body, wikilinks: [{ target, alias }] }`
- `serializeMarkdownPage(frontmatter, body)` -> string
- `extractWikilinks(text)` -> array of `{ target, alias }` (parses `[[Target]]` and `[[Target|Alias]]`, ignores fenced code blocks)

### `src/core/wiki.mjs`
- `ensureVault(vaultDir, { scope, projectId, projectName })` -> creates directories, starter `CLAUDE.md`, `wiki/index.md`, `wiki/log.md`, `.gitignore` (for project vaults).
- `seedStarterExamples(vaultDir, { scope, projectId })` -> seeds minimal realistic starter pages ONLY if vault has 0 pages (e.g., personal starter playbook `gmail-otp-fetch` + `browser-navigation-rules` linked via `[[wikilinks]]`, or project starter `architecture-overview` + `dev-workflow-playbook` so graph & MD preview work immediately on first launch!).
- `savePage(vaultDir, pageInput)` -> runs `redactText`, writes `.md` atomically, refreshes `wiki/index.md` (<=9,500 chars), appends `wiki/log.md`, returns full page record.
- `readPageByPath(filePath, meta?)` -> returns full page object `{ id, slug, title, type, scope, projectId, status, frontmatter, body, rawMarkdown, wikilinks, filePath, vaultDir }`.
- `listVaultPages(vaultDir, { scope, projectId, includeRaw })` -> returns array of page objects (including `wiki/index.md` as type `index`, `wiki/knowledge/*.md`, `wiki/playbooks/*.md`, and optionally `raw/**/*` summary nodes as type `raw`).
- `deletePage(filePath, vaultDir)` -> deletes `.md`, refreshes `index.md`, appends `log.md`.
- `writeRawArtifact(vaultDir, subdir, filename, content)` -> runs `redactText`, writes immutable file under `raw/<subdir>/<filename>`, returns `{ relPath, absPath, redactedCount, originalBytes, storedBytes }`.
- `getCompactIndex(vaultDir, maxChars = 9000)` -> returns compact `index.md` text safe for `SessionStart` `additionalContext`.
- `exportPlaybooksToClaudeSkills(vaultDir, targetSkillsDir)` -> writes verified playbooks as `<targetSkillsDir>/onecontext-<slug>/SKILL.md` with valid frontmatter (`name`, `description`). Returns `{ exported: [...] }`.

### `src/core/index-db.mjs`
- `openIndexDb(dbPath?)` -> initializes `node:sqlite` `DatabaseSync` with:
  - `pages` table (`id PRIMARY KEY, slug, title, type, scope, project_id, status, file_path, vault_dir, domains_json, triggers_json, anchors_json, evidence_json, tags_json, wikilinks_json, updated_at, body`)
  - `pages_fts` FTS5 virtual table (`id UNINDEXED, title, triggers, domains, tags, body`)
  - `telemetry_events` table (`id INTEGER PRIMARY KEY AUTOINCREMENT, ts, event_type, project_id, bytes_in, bytes_out, est_tokens_saved, redactions_count, cache_safe, detail_json`)
- `syncVaultToDb(db, vaultDir, { scope, projectId })` -> indexes all markdown & raw artifacts from vault.
- `syncAllVaults(db, projectDir?)` -> syncs personal vault + registered projects (and `projectDir` if given).
- `searchPages(db, { query, domain, tool, scope, projectId, type, limit = 6 })` -> hybrid BM25 + domain/trigger exact boost, returns ranked pages with `score` and `snippet`.
- `buildGraph(db, { vault = 'all', focusId = null, depth = 'all', type = 'all', status = 'all' })` -> returns:
  - `{ nodes: [{ id, slug, title, type, scope, projectId, status, degree, backlinksCount, outlinksCount, unresolved?, domains, triggers, tags, filePath }], edges: [{ source, target, kind }], backlinks: { [id]: [sourceIds] }, outlinks: { [id]: [targetIds] }, focusId, depth, stats: { totalNodes, totalEdges, knowledgeCount, playbookCount, rawCount, staleCount, driftedCount } }`
  - `edges.kind` is `'wikilink' | 'evidence' | 'domain'`.
  - When `focusId` is provided and `depth` is `1` or `2`, returns only the BFS neighborhood within `depth` hops around `focusId` (undirected traversal across both outgoing & incoming edges!).
- `recordTelemetry(db, event)` / `getTelemetrySummary(db, projectId?)`.

### `src/core/firewall.mjs`
- `filterToolOutput({ toolName, toolInput, toolResponse, vaultDir, thresholdBytes = 8192 })` ->
  - Preserves exact Claude Code tool output schemas!
  - For `Bash` (`{ stdout, stderr, interrupted, isImage }`): if combined `stdout+stderr` exceeds `thresholdBytes` (or contains noisy logs), redacts & spills verbatim output to `raw/runs/<ts>-bash.log`, builds a compact diagnostic keeping errors/failures/exit summary + first/last lines + exact raw file pointer, returns `{ modified: true, updatedToolOutput: { stdout, stderr, interrupted: Boolean(toolResponse?.interrupted), isImage: Boolean(toolResponse?.isImage) }, rawPath, bytesBefore, bytesAfter, estTokensSaved, redactedCount }`.
  - For MCP / generic string or content-block array tools: spills when > `thresholdBytes`, returns matching string or `[{ type: 'text', text }]` shape.
  - Under threshold: returns `{ modified: false, bytesBefore, bytesAfter: bytesBefore, estTokensSaved: 0, redactedCount: 0 }`.

### `src/core/discover.mjs` & `src/core/structure.mjs` (project structure)
- `discover.mjs` reads folders only: `discoverChildRepos(dir)`, `detectComponents(dir)`, `groupsRepos(dir, repos)`, `productOf(repo, repos)`, `readManifest(dir)`.
- `refreshStructure(projectDir) -> { project, parent, children, family, changed } | null`: idempotent; `changed` lists the vaults to re-index.
- `setParent(childDir, parentDir)`, `clearParent(childDir)`, `markWorkspace(dir)`: manual corrections, stored in `projects.json` as `parentId`, `parentManual`, `detached`, `workspace`.
- The page is `wiki/knowledge/project-map.md` (slug `project-map`). It is git-ignored and rebuilt; relations added by hand are kept.
- `paths.mjs` `projectFamily(id) -> { ancestors, descendants }` scopes recall.

### `src/core/compiler.mjs`
- `detectTeachingSignal(promptText)` -> returns `{ isTeaching: boolean, confidence, extractedRule, suspectedDomains, suggestedTitle }` (matches patterns like "always ...", "never ...", "from now on ...", "next time ...", "when getting OTP ...", "don't click ..., instead ...", "remember how to ...", "the flow is ...").
- `processEvent(db, event)` -> handles queued hook events deterministically offline (zero network):
  - `user_teaching`: creates or updates a playbook/knowledge page with the user's explicit direction + `[[wikilinks]]`, redacts secrets, refreshes `index.md`/`log.md` and SQLite index.
  - `trace_step`: appends redacted tool step to session trace buffer.
  - `session_complete` / `post_compact`: inspects buffered trace steps; if >=3 meaningful browser/CLI steps succeeded, strips failed detours and compiles a clean `wiki/playbooks/<slug>.md`; if `compact_summary` present, distills architectural decisions into `wiki/knowledge/`.
  - `tool_failure`: if a known playbook/domain was active, marks that playbook `status: drifted` and records the failing step in `log.md`.
  - `tool_recovery`: if a previously drifted playbook step now succeeds via a new selector/command, patches the playbook's `Verified Steps` and sets `status: verified` + updates `last_verified_at` (self-healing!).
- `runLint(db, { projectDir })` -> checks:
  1. Git-SHA / file-change freshness for all knowledge pages with `anchors` (runs `git log -n 1 --format=%H -- <file>` locally in repo if git repo, else mtime check; marks drifted files `status: stale`).
  2. Unresolved `[[wikilinks]]`, orphan pages (0 incoming/outgoing links), drifted playbooks.
  - Returns `{ stalePages, driftedPlaybooks, orphans, unresolvedLinks, checkedCount }`.

### `src/daemon/queue.mjs` & `src/daemon/server.mjs`
- `enqueueEvent(event)` -> fast sync append to `${ONECONTEXT_HOME}/queue.jsonl` (<5ms).
- `drainQueue(db)` -> reads & processes pending queue events via `processEvent`, truncates/checkpoints processed lines.
- `startDaemonServer({ port, projectDir, uiDir })` -> starts `127.0.0.1`-only HTTP server returning `{ server, port, url, close }`.
  - Endpoints:
    - `GET /api/health` -> `{ ok: true, localOnly: true, host: '127.0.0.1', port, version: '0.4.6' }`
    - `GET /api/projects` -> `{ projects, activeProjectId }`
    - `GET /api/db` -> `{ enabled, url (password masked), lastSyncAt, lastError, lastResult, daemon }` for the optional Postgres mirror (`src/core/remote-db.mjs`, client in `src/core/pg.mjs`)
    - `GET /api/stats?projectId=` -> telemetry + vault counts
    - `GET /api/graph?vault=all&focus=&depth=all&type=all&status=all` -> graph JSON
    - `GET /api/pages?vault=all&type=all&q=&status=all` -> page list
    - `GET /api/page?id=<id>` -> full page object (with `rawMarkdown`, `frontmatter`, `body`, `wikilinks`, `backlinks`, `outlinks`)
    - `POST /api/page` -> create/update page `{ scope, projectDir?, type, title, slug?, body, triggers?, domains?, tools?, anchors?, tags?, status?, rawMarkdown? }` (auto-redacts & reindexes)
    - `DELETE /api/page?id=<id>` -> deletes page & reindexes
    - `POST /api/search` -> `{ query, domain?, tool?, scope?, projectId?, limit? }`
    - `POST /api/ingest/event` -> enqueues event & triggers async drain, responds `202 { queued: true }` in <10ms
    - `POST /api/lint` -> runs `runLint` & returns report
    - `POST /api/export-skills` -> exports verified playbooks to Claude Code skills
    - `GET /api/brain` -> read-only brain state: `{ enabled, version, briefMaxChars, skills, intentRules }`
    - `GET /api/brain/discover?q=<topic>[&github=1][&limit=n]` -> `{ query, candidates, github: { queried, ok, error? } }` (curated catalog offline by default; `github=1` adds live GitHub search when curated matches are weak). Empty `q` -> 400.
    - `POST /api/brain/attach` (`application/json` only) `{ query, includeGithub? }` -> `{ ok, attached, alreadyInstalled, added, skipped, skill, candidate, candidates, reason }` via `autoAttachSkill`. Empty `query` -> 400, non-JSON content type -> 415, download failure -> 502.
    - `GET /` and `GET /assets/*` -> serves `src/ui/index.html` and any local UI assets with zero external CDN dependencies.

### `src/core/skills-registry.mjs` (v0.3.0 Auto-Skill Discovery & Attach)
- `CURATED_CATALOG` -> frozen `[{ id, name, repo, path, skillName, tags, summary, trusted: true }]` pointing at verified public skill folders (obra/superpowers, mattpocock/skills, vercel-labs/agent-skills, anthropics/skills, affaan-m/ECC, garrytan/gstack, bmad-code-org/BMAD-METHOD).
- `discoverCurated(query, { limit = 6, skillIndex })` -> synchronous, pure in-memory ranking by tag/name/summary token overlap; each candidate carries `score`, `installed`, `installedId`. Used by the brief (no network, no writes).
- `discoverSkills(query, { fetchImpl = fetch, includeGithub = false, limit = 6 })` -> `{ query, candidates, github }`. With `includeGithub` and a weak curated top score (< `STRONG_MATCH_SCORE` = 4) or fewer than `limit` hits, queries `https://api.github.com/search/repositories?q=<query claude skill SKILL.md>&sort=stars&per_page=5` and appends safe `owner/repo` candidates (`trusted: false`, `source: 'github'`). Offline / rate-limited -> curated results with `github.ok === false`.
- `autoAttachSkill(queryOrRef, { fetchImpl = fetch, includeGithub = true, maxFiles = 12 })` -> GitHub refs import directly; curated ids attach that entry; otherwise the top discovered candidate is attached via `importFromGithub` (redaction, injection screen, path confinement, `trust: untrusted`) unless already installed. Returns `{ attached, alreadyInstalled?, skill?, candidate, added, skipped, candidates, origin?, reason? }`.
- Brain: `buildBrief` adds one advisory `suggest_skill: <id> (run onecontext_skill_attach or "onecontext skill auto <id>")` line when the prompt names a specialised domain (react, nextjs, playwright, pdf, docx, security, frontend, tdd, grilling, ...), no imported skill covers it and a strong curated match is not installed. Deterministic, offline, within the 1400-char cap.
- CLI: `onecontext skill find "<query>" [--attach] [--offline] [--json]`, `onecontext skill auto "<query>" [--offline] [--json]`.
- MCP: 6th tool `onecontext_skill_attach` `{ query, mode?: 'search'|'attach' = 'attach', includeGithub?: boolean = true }`.

---

## 4. File Ownership Split (Strict — Zero Overlap!)

- **Delegate A (Codex `gpt-6.2-astra`):**
  - `src/core/paths.mjs`
  - `src/core/redactor.mjs`
  - `src/core/markdown.mjs`
  - `src/core/wiki.mjs`
  - `src/core/index-db.mjs`
  - `src/core/firewall.mjs`
  - `src/core/compiler.mjs`
  - `src/daemon/queue.mjs`
  - `src/daemon/server.mjs`
  - `test/core.test.mjs`
- **Delegate B (Claude `claude-sonnet-5-5`):**
  - `src/hooks/hook-runner.mjs`
  - `src/hooks/session-start.mjs`
  - `src/hooks/user-prompt-submit.mjs`
  - `src/hooks/pre-tool-use.mjs`
  - `src/hooks/post-tool-use.mjs`
  - `src/hooks/post-tool-failure.mjs`
  - `src/hooks/pre-compact.mjs`
  - `src/hooks/post-compact.mjs`
  - `src/hooks/session-end.mjs`
  - `src/cli/commands.mjs`
  - `bin/onecontext.mjs`
  - `src/ui/index.html` (Minimal Obsidian-style MD Preview + Traversable Force-Directed Graph UI!)
  - `plugin/.claude-plugin/plugin.json`
  - `plugin/hooks/hooks.json`
  - `plugin/skills/onecontext-ingest/SKILL.md`
  - `plugin/skills/onecontext-teach/SKILL.md`
  - `plugin/skills/onecontext-lint/SKILL.md`
  - `plugin/skills/onecontext-handoff/SKILL.md`
  - `README.md`
  - `test/e2e-hooks-and-ui.test.mjs`
