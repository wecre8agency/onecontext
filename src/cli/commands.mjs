// OneContext CLI. Core modules are imported lazily so `help` and `install-plugin`
// work even before the vault exists. Zero dependencies. Network only for `skill add|find|auto` and the
// paid-plan commands (plan, cloud, team, support, skill packs, savings --history).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import * as UI from './ui.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cmdInstall as runInstall, cmdUninstall as runUninstall } from './installer.mjs';
import { makePlanCommands } from './plan-commands.mjs';
import { PROXY_URL_RE, forgetWiring, keepWired, optOutFile, readMarker, wiredSettingsFile, writeSettings } from '../core/proxy-wiring.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
const DEFAULT_PORT = 41973;
const VERSION = '0.4.59';

const home = () => path.resolve(process.env.ONECONTEXT_HOME || path.join(os.homedir(), '.onecontext'));
const personalDir = () => path.join(home(), 'personal');
const port = () => Number(process.env.ONECONTEXT_PORT) || (() => { try { return JSON.parse(fs.readFileSync(path.join(home(), 'daemon.json'), 'utf8')).port; } catch { return DEFAULT_PORT; } })();

async function core(rel) {
  return import(pathToFileURL(path.join(ROOT, 'src', rel)).href);
}

/** Nearest ancestor with a .onecontext vault; else the given/cwd directory. */
function projectDirFor(explicit) {
  const start = path.resolve(explicit || process.env.ONECONTEXT_PROJECT_DIR || process.cwd());
  if (explicit || process.env.ONECONTEXT_PROJECT_DIR) return start;
  let d = start;
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(d, '.onecontext', 'wiki'))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return start;
}

function csv(v) {
  if (v === undefined || v === true) return [];
  return String(v).split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
}
function stepsOf(v) {
  if (!v || v === true) return [];
  return String(v).split(/\s*(?:;|\n|\s->\s)\s*/).map((s) => s.replace(/^\s*(?:\d+[.)]|[-*])\s*/, '').trim()).filter(Boolean);
}
/** `--steps -`: one step/rule per line from stdin, so rules may contain ";" or "," (what agents pipe in). */
function linesFromStdin() {
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); } catch { return []; }
  return raw.split(/\r?\n/).map((s) => s.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim()).filter(Boolean);
}

function httpJson(method, urlPath, body, timeout = 1500) {
  return new Promise((resolve) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: port(), method, path: urlPath, agent: false,
      headers: payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* */ } resolve({ status: res.statusCode, json }); });
    });
    req.setTimeout(timeout, () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    if (payload) req.write(payload);
    req.end();
  });
}
async function daemonHealth() {
  const r = await httpJson('GET', '/api/health', undefined, 600);
  return r && r.status === 200 && r.json?.ok ? r.json : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ io helpers
function makeIo(io = {}) {
  return {
    out: io.out || ((s) => process.stdout.write(s + '\n')),
    err: io.err || ((s) => process.stderr.write(s + '\n')),
    fetchImpl: typeof io.fetchImpl === 'function' ? io.fetchImpl : globalThis.fetch,
  };
}

const HELP = `onecontext ${VERSION} - local context, playbooks and token firewall for Claude Code

Usage: onecontext <command> [options]

  login [--no-browser] [--force]   Log in with Google in your browser (required once in the terminal; agents never wait on it)
  logout | whoami [--json]         Log out of this machine / show who is logged in
  telemetry [on|off]               Show exactly what the anonymous daily usage ping sends; turn it off
  update [--dry-run] [--force]      Update to the latest version from npm, re-wire your AI tools, restart the daemon
                                   (also: onecontext --update, onecontext upgrade)
  version                          Print the installed version (also: -v, --version)
  install [--dry-run] [--no-daemon] [--no-menubar] [--no-proxy] [--no-learn] [--project dir] [--only <tools>]
                                   One command (also: connect, setup): init vaults, start the daemon, auto-wire every
                                   detected AI tool (42 targets): claude, claude-desktop, codex, antigravity, cursor,
                                   windsurf, vscode, copilot, cline, roo, gemini, opencode, zed, continue, kiro, factory,
                                   goose, amp, hermes, pi, omp, muse, fx, qwen, kimi, auggie, cortex, crow, deepagents,
                                   codewhale, fast-agent, junie, kilo, minion, vibe, poolside, qoder, sigit, stakpak,
                                   vtcode, autohand, grok.
                                   Also routes Claude Code through the compression proxy (unless a custom base URL is set)
                                   and learns a fresh repo once (0 LLM tokens). macOS: daemon + OneContext Bar start at login
  uninstall [--dry-run] [--only ..]  Remove only OneContext entries from those harnesses (vaults untouched)
  mcp                              Run the local stdio MCP server (recall/read/teach/lint tools)
  init [dir]                       Create personal + project vaults with starter pages
  learn [--yes] [--dry-run] [--json]  Read this project once (docs, manifests, CI, git, agent rules) and write real
                                   notes: Architecture overview, Dev runbook, Conventions, Decision log, modules
  learn --auto on|off|status        Auto-Learn (on by default, 0 LLM tokens): re-learn when git HEAD or a key
                                   manifest/rule file changes; user-edited notes are never overwritten
  start                            Start OneContext and show the Mac bar (also after you quit or hid it)
  daemon start|stop|status         Run the 127.0.0.1-only server (UI + API)
  on | off | toggle                Resume, pause or switch all automatic hooks
  share [--range today|7d|30d|all] [--no-browser]
                                   Open the local savings card (default: all)
  menubar [--build-only]           Build and launch the macOS menu bar app + floating HUD pill
  graph|ui|open [--no-browser]     Start daemon if needed and open the local Knowledge Graph UI
  install-plugin [--apply]         Claude-only: load the Claude Code plugin (like install --only claude, via plugin marketplace)
  teach --title T --steps "a; b"   Save a playbook/knowledge page (--steps - reads one step/rule per line from stdin)
        [--into page] [--review-by YYYY-MM-DD] [--private] [--keep-title]
                                   --into updates an existing page; --review-by flags it in lint once the date
                                   passes; --private keeps it on this machine (no cloud/team/remote mirror)
        [--domains d1,d2] [--triggers t1,t2] [--tools x,y] [--tags a,b] [--gotchas "g1; g2"]
        [--links page-a,page-b] [--type playbook|knowledge] [--scope personal|project] [--status verified|draft]
        [--parent topic-slug]       Knowledge is routed into the topic it belongs to (updated in place,
                                   or added as a subtopic); --parent places it explicitly
  search <query> [--domain d] [--limit n] [--depth 0|1|2] [--json]
                                   Matches plus pages linked to them (parent topic, subtopics, links)
  link <from> <to> [--as relation] Relate two pages, e.g. link "Backend caching" "Decision: use Redis" --as "decided by"
                                   (written to both pages; the other end gets the inverse: "decides")
  structure [--json]               Parent project > child projects > components, found and linked automatically
        [link <child> <parent> | unlink <child> | init [dir]]   Correct it by hand (folders or project names)
  import [--from claude,claude-md,cursor] [--apply] [--json]
                                   One-way import of Claude Code memory, CLAUDE.md sections and Cursor rules
                                   (preview first; duplicates and already-imported notes are skipped; personal
                                   data is saved --private)
  merge <note> <into> [--dry-run]  Fold a duplicate note into another (new lines added, links updated, old note removed)
  lint [--json] [--fix]            --fix cleans messy titles and lists what needs your call. Checks: stale anchors, drifted playbooks, orphans, unresolved links,
                                   passed review dates, duplicates, titles to clean up
  prune [--days 14] [--noisy] [--apply]  Preview or archive old auto-captured drafts in personal and current project vaults
  doctor [--fix] [--json]          Check daemon, proxy, hooks, version and memory; print the fix for each problem
  status [--json]                  Daemon, vault counts, queue, telemetry and tool capabilities
  banner [--compact] [--plain]     Print the session banner (memory graph, latest notes, savings) in any terminal or CLI
  savings [--range today|7d|30d|all] [--json]
                                   Token meter: tokens saved by the firewall, tokens added as context, net (alias: tokens)
  proxy [status|enable|disable|mode] [--mode max|balanced] [--claude] [--json]
                                   Cache-safe local compression proxy on the daemon (tool schemas + stale context);
                                   enable points Claude Code's ANTHROPIC_BASE_URL at it (mode max unless set), disable restores
                                   the previous value; mode max|balanced switches live on the next API request
  usage [--range today|7d|30d|all] [--json] [--force]
                                   Local token usage per agent and model (Claude Code, Codex, Antigravity, ...)
                                   read from their own logs, plus web platform credits saved by the Chrome extension
  export-skills [--to dir] [--user] [--scope personal|project|all]
  brief "<prompt>" [--json] [--project dir]
                                   Deterministic pre-flight brief: intent, gaps, micro-skill, verify cue
  skill list [--json]              Built-in + imported micro-skills
  skill add <owner/repo[/path]|url> [--ref main] [--skill name]
                                   Import SKILL.md files from GitHub (redacted, screened, tagged untrusted)
  skill find "<query>" [--attach] [--offline] [--limit n] [--json]
                                   Find skills in the curated catalog (+ GitHub search unless --offline); --attach installs the best match
  skill auto "<query>|<id>|owner/repo" [--offline] [--json]
                                   Auto-discover and attach the best matching skill (same safety screen as skill add)
  skill remove <id> | skill reindex
  brain status [--json] | brain enable | brain disable
  db set [postgres-url]            Mirror all memory to PostgreSQL (Neon or any Postgres). Creates tables if missing,
                                   then syncs both ways. Omit the URL to paste it on stdin (keeps it out of shell history).
                                   Alias: set-database
  db status [--json]               Connection, remote page counts per vault, last sync
  db sync | db push | db pull      Sync now: both ways, local -> Postgres only, or Postgres -> local only
  db unset                         Stop syncing (remote data is kept)

Plans (Free forever; Pro $9/mo; Team $20/seat/mo):
  plan [status] [--json]           Your plan, what it unlocks, renewal date
  plan buy pro|team [--seats n] [--email e] [--no-browser] [--no-wait]
                                   Secure checkout (Dodo Payments); the license activates here automatically
  plan activate <license-key>      Activate a key from your purchase email on this machine
  plan manage | cancel | resume    Billing portal (invoices, card), cancel at period end, undo the cancel
  plan seats <n> | recover <email> | rotate | logout
  cloud enable [--key ocsk_...]    Pro: end-to-end encrypted multi-device sync of every vault (server sees ciphertext only)
  cloud status | sync | push | pull | key | disable
  team [status]                    Team: members, roles, seats, vaults
  team vault create|delete <name>  Shared repo knowledge vault (synced to every member it is granted to)
  team invite <email> [--role member|viewer|admin] [--vaults a,b]   |   team join <ocinv_code>
  team role <email> <role> | remove <email> | grant|revoke <email> <vault> | policy [--strict on|off]
  teach ... --scope team [--vault name]   Save a team playbook; synced to every member's agents
  skill packs [install <id>|all | update | remove <id> | auto on|off]   Pro: curated auto-skill packs
  savings --history [--months n]   Pro: long-term token savings across all your devices
  support "<message>" [--email e]  Priority support for Pro and Team (standard for Free)

Env: ONECONTEXT_HOME (default ~/.onecontext), ONECONTEXT_PROJECT_DIR, ONECONTEXT_BRAIN=0 (brief off), ONECONTEXT_{CLAUDE,CODEX,CURSOR,OPENCODE}_DIR, ONECONTEXT_PORT (default ${DEFAULT_PORT}),
     ONECONTEXT_DATABASE_URL (overrides the URL saved by db set), ONECONTEXT_LICENSE_KEY, ONECONTEXT_API_URL`;

// ------------------------------------------------------------------ commands
/** Idempotent vault bootstrap shared by `init` and `install`. */
async function initVaults(dir, { seed = true, project = true } = {}) {
  const paths = await core('core/paths.mjs');
  const wiki = await core('core/wiki.mjs');
  const idx = await core('core/index-db.mjs');
  const personal = personalDir();
  wiki.ensureVault(personal, { scope: 'personal', projectId: null, projectName: 'Personal' });
  let seeded = 0, projectVault = null, rec = null;
  if (seed) seeded += wiki.seedStarterExamples(personal, { scope: 'personal', projectId: null })?.length || 0;
  if (project) {
    rec = paths.registerProject(dir);
    projectVault = paths.getProjectVaultDir(dir);
    wiki.ensureVault(projectVault, { scope: 'project', projectId: rec.id, projectName: rec.name });
    if (seed) seeded += wiki.seedStarterExamples(projectVault, { scope: 'project', projectId: rec.id })?.length || 0;
  }
  const db = idx.openIndexDb();
  const indexed = idx.syncAllVaults(db, project ? dir : undefined);
  db.close?.();
  return { personal, projectVault, seeded, indexed };
}

async function cmdInit(args, { out }) {
  const dir = projectDirFor(args.positionals[0] ? path.resolve(args.positionals[0]) : undefined);
  const r = await initVaults(dir, { seed: !args.values['no-seed'] });
  out(`OneContext initialised`);
  out(`  personal vault : ${r.personal}`);
  out(`  project vault  : ${r.projectVault}  (raw/ is git-ignored)`);
  out(`  starter pages  : ${r.seeded} created, ${r.indexed} indexed`);
  out('');
  out('Next:');
  out('  onecontext install             # auto-wire every detected AI tool (Claude, Codex, Cursor, VS Code, Gemini, Zed, ...)');
  out(`  ${LEARN_HINT}`);
  return 0;
}

const LEARN_HINT = 'onecontext learn               # reads this project once so recall works right away';

/** `onecontext learn`: show the one-time plan and cost, confirm, then write real project notes. */
async function cmdLearn(args, { out, err }) {
  const learn = await core('core/learn.mjs');
  // Auto-Learn toggle: `learn --auto on|off|status` or `learn auto on|off|status`.
  const autoFlag = args.values.auto;
  if (autoFlag !== undefined || (args.positionals[0] === 'auto' && (args.positionals.length === 1 || /^(on|off|status|enable|disable)$/i.test(args.positionals[1] || '')))) {
    const pos = args.positionals[0] === 'auto';
    const mode = String((typeof autoFlag === 'string' && autoFlag) || (pos ? args.positionals[1] : (autoFlag === true ? args.positionals[0] : '')) || 'status').toLowerCase();
    if (!/^(on|off|status|enable|disable)$/.test(mode)) { err(`learn --auto: expected on, off or status (got "${mode}")`); return 2; }
    if (mode !== 'status') learn.writeAutoLearn(undefined, mode === 'on' || mode === 'enable');
    const enabled = learn.readAutoLearn();
    const envOff = String(process.env.ONECONTEXT_AUTO_LEARN ?? '') === '0';
    const dirA = projectDirFor(args.values.project);
    const state = learn.readLearnState?.(dirA) || null;
    if (args.values.json) { out(JSON.stringify({ ok: true, autoLearn: enabled && !envOff, enabled, envOverride: envOff, projectDir: dirA, state }, null, 2)); return 0; }
    out(`Auto-Learn: ${enabled ? 'on' : 'off'}${envOff ? ' (paused by ONECONTEXT_AUTO_LEARN=0)' : ''}`);
    out('  Re-reads this project with 0 LLM tokens when git HEAD or a key manifest/rule file changes. Notes you edited are never overwritten.');
    if (state?.lastRunAt) out(`  Last learned: ${state.lastRunAt}${state.head ? ` at ${String(state.head).slice(0, 12)}` : ''}`);
    if (mode === 'status') out(`  Toggle: onecontext learn --auto ${enabled ? 'off' : 'on'}`);
    return 0;
  }
  const dir = projectDirFor(args.positionals[0] ? path.resolve(args.positionals[0]) : undefined);
  const json = !!args.values.json, dry = !!args.values['dry-run'];
  const plan = learn.planLearn(dir);
  if (dry || (json && !args.values.yes)) {
    if (json) out(JSON.stringify({ ok: true, dryRun: true, ...plan }, null, 2));
    else { printLearnPlan(plan, out); out(''); out('Dry run: nothing was written. Run `onecontext learn --yes` to write these notes.'); }
    return 0;
  }
  if (!json) printLearnPlan(plan, out);
  if (!args.values.yes) {
    if (!process.stdin.isTTY) {
      out('');
      out('Not a terminal: nothing was written. Re-run with --yes to write these notes: onecontext learn --yes');
      return 0;
    }
    const answer = await askLine('Proceed? [Y/n] ');
    if (/^\s*n/i.test(answer)) { out('Cancelled. Nothing was written.'); return 0; }
  }
  let r;
  try { r = await learn.runLearn(dir); }
  catch (e) { err(`learn failed: ${String(e?.message || e).split('\n')[0]}`); return 1; }
  try { learn.markLearned?.(dir); } catch { /* auto-learn state is best effort */ }
  if (json) { out(JSON.stringify({ ok: true, ...r }, null, 2)); return 0; }
  out('');
  out(`Learned: ${r.created.length} created, ${r.updated.length} updated, ${r.unchanged.length} unchanged, ${r.preserved.length} preserved (user-edited)`);
  for (const n of r.notes.filter((x) => ['create', 'update', 'replace'].includes(x.action))) out(`  + ${n.title}${n.action === 'replace' ? '  (replaced the generic starter page)' : ''}`);
  for (const t of r.preserved) out(`  = ${t}  (preserved, user-edited)`);
  for (const c of r.children || []) out(`  > ${c.name}: ${c.notesWritten} note${c.notesWritten === 1 ? '' : 's'} (child project)`);
  if (r.parent) out(`  < child of ${r.parent}`);
  if (r.recorded) out(`Token Meter: recorded about ${r.recorded.estimatedTokens.toLocaleString('en-US')} tokens, once`);
  out(`Vault: ${r.vaultDir}`);
  out("Try asking your agent: 'how do I run the tests here?'");
  return 0;
}
function printLearnPlan(plan, out) {
  out(`OneContext learn: ${plan.projectDir}`);
  out(`Sources found (${plan.sources.length}):`);
  for (const s of plan.sources) out(`  - ${s.path}`);
  out('Planned notes:');
  for (const n of plan.notes) out(`  - ${n.title.padEnd(28)} ${n.label}`);
  for (const c of plan.children || []) out(`  > child project ${c.name}: ${c.writes} note${c.writes === 1 ? '' : 's'}`);
  out(`One-time cost: about ${(plan.children || []).reduce((n, c) => n + c.estimatedTokens, plan.estimatedTokens).toLocaleString('en-US')} tokens, once`);
}
function askLine(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    process.stdin.setEncoding('utf8');
    process.stdin.once('data', (d) => { process.stdin.pause(); resolve(String(d)); });
    process.stdin.resume();
  });
}

async function writePidFiles(info) {
  fs.mkdirSync(home(), { recursive: true });
  fs.writeFileSync(path.join(home(), 'daemon.pid'), String(info.pid));
  fs.writeFileSync(path.join(home(), 'daemon.json'), JSON.stringify(info));
}
/** pid: only when the files still name that process (a new daemon may have started while this one finished). */
function removePidFiles(pid = 0) {
  if (pid) try { if (Number(fs.readFileSync(path.join(home(), 'daemon.pid'), 'utf8')) !== pid) return; } catch { /* no pid file */ }
  for (const f of ['daemon.pid', 'daemon.json']) { try { fs.rmSync(path.join(home(), f), { force: true }); } catch { /* */ } }
}

/**
 * The project a background daemon serves. launchd starts it in "/", which is read-only: taking that as the project
 * made the daemon exit on `mkdir /.onecontext` and be restarted every 30 s. A folder that cannot hold a vault is
 * replaced by the project opened last, then by the home folder.
 */
export function daemonProjectDir(dir, projects = [], deleted = () => false) {
  const usable = (d) => {
    if (!d || d === path.parse(d).root || deleted(d)) return false;
    try { fs.accessSync(d, fs.constants.W_OK); return fs.statSync(d).isDirectory(); } catch { return false; }
  };
  if (usable(dir)) return dir;
  const recent = [...projects].sort((a, b) => String(b.lastOpenedAt || '').localeCompare(String(a.lastOpenedAt || '')))
    .find((p) => usable(p.rootPath) && fs.existsSync(path.join(p.rootPath, '.onecontext', 'wiki')));
  return recent ? recent.rootPath : os.homedir();
}

/**
 * Can the service read the projects? Started by macOS at login it has no terminal whose folder permissions it can
 * use, so macOS may first ask the user, and a read hangs until they answer. Async reads, so only this check waits.
 */
export async function projectsReadable(dirs, read = fs.promises.readdir) {
  for (const dir of dirs) {
    try { await read(dir); } catch (e) { if (e?.code === 'EPERM') return false; }
  }
  return true;
}

/** Foreground server process (what `daemon start` spawns detached). */
async function daemonRun(args, { out }) {
  const server = await core('daemon/server.mjs');
  const wantPort = Number(args.values.port) || Number(process.env.ONECONTEXT_PORT) || DEFAULT_PORT;
  const asked = projectDirFor(), P = await core('core/paths.mjs'), projectDir = daemonProjectDir(asked, P.listProjects(), P.deletedVault);
  // Events without a folder fall back to the working directory, so it has to be a usable one too.
  if (projectDir !== asked) process.chdir(projectDir);
  // Before the port is taken: until the user answers macOS, the next AI session starts a service that works.
  if (process.env.XPC_SERVICE_NAME === (await core('cli/menubar.mjs')).DAEMON_LABEL && !(await projectsReadable((await core('core/paths.mjs')).listProjects().map((p) => p.rootPath)))) {
    out('onecontext daemon: macOS does not let node read your project folders at login; the next AI session starts the service instead');
    return 0; // a clean exit, so launchd does not try again and again
  }
  let started;
  try { started = await server.startDaemonServer({ port: wantPort, projectDir, uiDir: path.join(ROOT, 'src', 'ui') }); }
  catch (e) {
    // launchd KeepAlive restarts only after a failure, so a healthy daemon on the port is a clean exit.
    if (e?.code === 'EADDRINUSE' && await daemonHealth()) { if (!args.values.quiet) out(`onecontext daemon already serving port ${wantPort}`); return 0; }
    throw e;
  }
  const info = { pid: process.pid, port: started.port || wantPort, startedAt: new Date().toISOString() };
  await writePidFiles(info);
  if (!args.values.quiet) out(`onecontext daemon listening on http://127.0.0.1:${info.port}`);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try { await started.close?.(); } catch { /* */ }
    removePidFiles(process.pid);
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  await new Promise(() => {}); // run until signalled
}

async function cmdDaemon(args, { out, err }) {
  const sub = args.positionals[0] || 'status';
  if (sub === 'run') return daemonRun(args, { out });
  if (sub === 'start') {
    const health = await daemonHealth();
    if (health && health.version === VERSION) { out(`already running: http://127.0.0.1:${health.port}`); return 0; }
    if (health) {
      // An older (or newer) OneContext daemon still owns the port after an upgrade: it would keep serving the
      // old UI and API. Stop it (stop only ever signals the pid that answers /api/health) and start this version.
      await cmdDaemon({ positionals: ['stop'], values: {} }, { out: () => {}, err });
      if (await daemonHealth()) { err(`a OneContext daemon v${health.version || '?'} is still running on port ${health.port}; stop it manually`); return 1; }
    }
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'onecontext.mjs'), 'daemon', 'run', '--quiet'], {
      detached: true, stdio: 'ignore', env: process.env, cwd: process.cwd(),
    });
    child.unref();
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      const h = await daemonHealth();
      if (h) { out(`http://127.0.0.1:${h.port}`); return 0; }
    }
    err('daemon did not become healthy within 4s (core/daemon modules missing or port busy?)');
    return 1;
  }
  if (sub === 'stop') {
    let pid = 0;
    try { pid = Number(fs.readFileSync(path.join(home(), 'daemon.pid'), 'utf8')); } catch { /* */ }
    // Only ever signal the process that actually answers as a OneContext daemon. A stale pid file may now
    // belong to an unrelated process (PIDs are recycled), so it is never trusted on its own.
    const health = await daemonHealth();
    if (!health) {
      removePidFiles();
      out(pid ? 'daemon is not running (removed stale pid file)' : 'daemon is not running');
      return 0;
    }
    const target = Number(health.pid) || pid;
    if (!target) { err('daemon is running but its pid is unknown; stop it manually'); return 1; }
    // Up to 0.4.58 a daemon that was asked to stop kept answering open connections with a fatal 400. Ended at once,
    // those connections drop instead, and the AI tool tries again.
    const [a, b, c] = String(health.version || '').split('.').map(Number), stuck = a === 0 && (b < 4 || (b === 4 && c < 59));
    try { process.kill(target, stuck ? 'SIGKILL' : 'SIGTERM'); } catch { /* already gone */ }
    for (let i = 0; i < 30; i++) { if (!(await daemonHealth())) break; await sleep(100); }
    removePidFiles(target);
    out('daemon stopped');
    if (!args.values.quiet && claudeProxyRouted()) out('Claude Code sends its API calls through it, so the next prompt starts it again. To stop it for good: onecontext proxy disable, then restart Claude Code.');
    return 0;
  }
  if (sub === 'status') {
    const h = await daemonHealth();
    if (!h) { out('daemon: stopped'); return 0; }
    out(`daemon: running  http://127.0.0.1:${h.port}  (local only, v${h.version})`);
    return 0;
  }
  err(`unknown daemon command: ${sub}`);
  return 2;
}

function openBrowser(url) {
  if (process.env.ONECONTEXT_NO_BROWSER === '1') return false;
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  } catch { return false; }
}

async function ensureDaemon(err) {
  let h = await daemonHealth();
  if (!h || h.version !== VERSION) { // not running, or a stale daemon from before an upgrade: (re)start this version
    const rc = await cmdDaemon({ positionals: ['start'], values: {} }, { out: () => {}, err });
    if (rc !== 0) return null;
    h = await daemonHealth();
  }
  if (!h) err('daemon did not start');
  return h;
}

async function cmdToggle(enabled, { out }) {
  const paths = await core('core/paths.mjs');
  const state = enabled === undefined ? paths.toggleEnabled() : paths.setEnabled(enabled);
  out(state.enabled ? 'OneContext: ON' : 'OneContext: OFF (paused)');
}

async function cmdMenuBar(args, { out, err }) {
  if (process.platform !== 'darwin') {
    out('The menu bar pill is macOS-only. Try onecontext share or onecontext graph.');
    return 0;
  }
  const mb = await core('cli/menubar.mjs');
  const built = mb.compileMenuBar(ROOT, home(), projectDirFor(), VERSION);
  if (!args.values['build-only']) {
    if (!await ensureDaemon(err)) return 1;
    openMenuBar(mb, built, true);
  }
  out(built.app);
  return 0;
}

/** `onecontext start`: the daemon plus the Mac bar, brought back even when it was quit, hidden or folded. */
async function cmdStart(args, { out, err }) {
  const rc = await cmdDaemon({ positionals: ['start'], values: {} }, { out: () => {}, err });
  if (rc) return rc;
  const bar = process.platform === 'darwin' && defaultHome() && process.env.ONECONTEXT_NO_MENUBAR !== '1';
  if (bar) {
    const mb = await core('cli/menubar.mjs');
    openMenuBar(mb, mb.compileMenuBar(ROOT, home(), projectDirFor(), VERSION), true);
  }
  out(bar ? 'OneContext is running. The bar is on your screen.' : 'OneContext is running.');
  return 0;
}

/**
 * Launch the bundle; a copy still running an older binary is quit first so the new build actually starts.
 * Without show (install, update) a bar that is already running is left alone, so a hidden bar stays hidden.
 */
function openMenuBar(mb, built, show = false) {
  const stopped = built.rebuilt ? mb.stopMenuBar(built.binary) : 0;
  const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  if (stopped) wait(250);
  else if (!show && mb.menuBarPids(built.binary).length) return;
  const extra = show ? ['--args', '--show'] : [];
  let result = spawnSync('open', [built.app, ...extra], { encoding: 'utf8' });
  for (let attempt = 0; result.status !== 0 && attempt < 2; attempt++) {
    wait(300);
    result = spawnSync('open', ['-n', built.app, ...extra], { encoding: 'utf8' });
  }
  if (result.status !== 0) throw result.error || new Error(result.stderr.trim() || 'Could not open OneContext Bar');
}

/** `onecontext install` on macOS: build + launch the bar and add its login item. Callers treat errors as fail-open. */
async function installMenuBar() {
  const mb = await core('cli/menubar.mjs');
  const built = mb.compileMenuBar(ROOT, home(), projectDirFor(), VERSION);
  openMenuBar(mb, built);
  const agent = mb.installMenuBarLaunchAgent({ homeDir: home() });
  return { app: built.app, agent };
}

/** macOS login item that restarts the daemon after a crash or reboot (default home only). */
async function installDaemonAgent() {
  const mb = await core('cli/menubar.mjs');
  const r = mb.installDaemonLaunchAgent({ nodeBin: process.execPath, cliPath: path.join(ROOT, 'bin', 'onecontext.mjs'), homeDir: home() });
  return { agent: r.file, ...r };
}
async function uninstallDaemonAgent() {
  const mb = await core('cli/menubar.mjs');
  return mb.uninstallDaemonLaunchAgent({ homeDir: home() });
}

async function uninstallMenuBar() {
  const mb = await core('cli/menubar.mjs');
  return mb.uninstallMenuBarLaunchAgent({ homeDir: home() });
}

const defaultHome = () => path.resolve(home()) === path.resolve(os.homedir(), '.onecontext');

async function cmdOpen(args, { out, err }, share = false) {
  const range = args.values.range ?? 'all';
  if (share && !['today', '7d', '30d', 'all'].includes(range)) {
    err('Choose --range today, 7d, 30d or all');
    return 2;
  }
  const h = await ensureDaemon(err);
  if (!h) return 1;
  const url = `http://127.0.0.1:${h.port}` + (share ? `/?share=1&range=${range}` : '');
  if (!args?.values?.['no-browser']) openBrowser(url);
  out(url);
  return 0;
}

async function cmdInstallPlugin(args, { out, err }) {
  const pluginDir = path.join(ROOT, 'plugin');
  out(`OneContext plugin directory: ${pluginDir}`);
  out('');
  out('Try it for one session (changes nothing in ~/.claude):');
  out(`  claude --plugin-dir "${pluginDir}"`);
  out('');
  out('Validate the manifest, hooks and skills:');
  out(`  claude plugin validate --strict "${pluginDir}"`);
  out('');
  if (!args.values.apply) {
    out('Install for your user account (opt-in, writes to ~/.claude via the claude CLI):');
    out('  onecontext install-plugin --apply');
    out('    1. creates a local marketplace at ' + path.join(home(), 'marketplace'));
    out('    2. claude plugin marketplace add / claude plugin install onecontext@onecontext-local');
    out('    3. sets ONECONTEXT_ROOT in ~/.claude/settings.json so hooks find ' + path.join(ROOT, 'src', 'hooks'));
    out('  Add --dry-run to print those steps without running them.');
    return 0;
  }
  const dry = !!args.values['dry-run'];
  const market = path.join(home(), 'marketplace');
  const manifest = {
    name: 'onecontext-local',
    owner: { name: 'local' },
    plugins: [{ name: 'onecontext', source: './plugin', description: 'Local context, playbooks and token firewall' }],
  };
  const settingsDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const settingsFile = path.join(settingsDir, 'settings.json');
  const steps = [
    `write ${path.join(market, '.claude-plugin', 'marketplace.json')} and symlink ${path.join(market, 'plugin')} -> ${pluginDir}`,
    `claude plugin marketplace add "${market}"`,
    'claude plugin install onecontext@onecontext-local',
    `set env.ONECONTEXT_ROOT=${ROOT} in ${settingsFile} (backup kept as settings.json.onecontext.bak)`,
  ];
  if (dry) { out('Would run:'); steps.forEach((s) => out('  - ' + s)); return 0; }

  fs.mkdirSync(path.join(market, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(market, '.claude-plugin', 'marketplace.json'), JSON.stringify(manifest, null, 2));
  const link = path.join(market, 'plugin');
  try { fs.rmSync(link, { recursive: true, force: true }); } catch { /* */ }
  fs.symlinkSync(pluginDir, link, 'dir');
  const run = (a) => spawnSync('claude', a, { stdio: 'inherit', env: process.env });
  let r = run(['plugin', 'marketplace', 'add', market]);
  if (r.status !== 0) { err('claude plugin marketplace add failed'); return 1; }
  r = run(['plugin', 'install', 'onecontext@onecontext-local']);
  if (r.status !== 0) { err('claude plugin install failed'); return 1; }
  fs.mkdirSync(settingsDir, { recursive: true });
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); fs.copyFileSync(settingsFile, settingsFile + '.onecontext.bak'); } catch { /* new file */ }
  settings.env = { ...(settings.env || {}), ONECONTEXT_ROOT: ROOT };
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n');
  out('Installed onecontext@onecontext-local. Restart Claude Code to load the hooks.');
  return 0;
}

function listExisting(vaultDir, rel, slug) {
  return fs.existsSync(path.join(vaultDir, 'wiki', rel, `${slug}.md`));
}

/** teach --scope team: save into a shared team vault, then push it to every member right away. */
async function cmdTeach(args, io) {
  if (args.values.scope !== 'team') return cmdTeachLocal(args, io);
  const { out, err } = io;
  if (args.values.private) { err('--private notes stay on this machine; they cannot go into a team vault (drop --scope team)'); return 2; }
  const v = args.values;
  const L = await core('core/license.mjs');
  await L.requireFeature('team_playbooks', { version: VERSION, fetchImpl: io.fetchImpl });
  const C = await core('core/cloud-sync.mjs');
  const tv = C.findTeamVault(typeof v.vault === 'string' ? v.vault : undefined);
  if (!tv) {
    const names = C.listTeamVaults().map((t) => t.name);
    err(names.length ? `pick a team vault with --vault (${names.join(', ')})` : 'no team vault on this machine yet: onecontext team vault create <name> (or onecontext cloud sync)');
    return 2;
  }
  if (!tv.canWrite) { err(`you have read-only (viewer) access to "${tv.name}"; ask a team admin for the member role`); return 1; }
  if ((C.getCloudConfig()?.policy || {}).strictRedaction !== false) {
    const G = await core('core/guardrails.mjs');
    const text = [typeof v.title === 'string' ? v.title : args.positionals.join(' '), v.steps === '-' ? '' : v.steps, v.gotchas, v.triggers].filter((x) => typeof x === 'string').join('\n');
    const scan = G.strictScan(text);
    if (!scan.ok) { err(`refused by your team's strict secret guardrail (${G.describeFindings(scan.findings)}). Remove the secret and save again.`); return 1; }
  }
  const rc = await cmdTeachLocal(args, io, { vaultDir: tv.dir, meta: { scope: 'team', projectId: tv.id, projectName: tv.name } });
  if (rc !== 0) return rc;
  try {
    const res = await C.syncCloud({ only: 'team', version: VERSION, fetchImpl: io.fetchImpl });
    const r = res.results.find((x) => x.vault === `team:${tv.name}`);
    for (const b of r?.blocked || []) err(`  not shared (strict secret guardrail): ${b.rel} (${b.reason})`);
    out(`  shared with your team in "${tv.name}"${r?.pushed ? ` (${r.pushed} page(s) pushed)` : ''}`);
  } catch (e) { err(`  saved locally; team sync will retry (${e.message})`); }
  return 0;
}

async function cmdTeachLocal(args, { out, err }, target = null) {
  const v = args.values;
  const rawTitle = typeof v.title === 'string' ? v.title.trim() : args.positionals.join(' ').trim();
  if (!rawTitle) { err('teach needs --title'); return 2; }
  const steps = v.steps === '-' ? linesFromStdin() : stepsOf(v.steps);
  const Q = await core('core/note-quality.mjs');
  // Spoken or pasted titles ("Hello hello. So the thing is ...") get a short clean name;
  // the original words stay in the note as its first line. --keep-title opts out.
  const cleaned = v['keep-title'] ? { title: rawTitle, changed: false } : Q.cleanTitle(rawTitle);
  let title = cleaned.title;
  if (cleaned.changed) { steps.unshift('In your words: ' + rawTitle); out(`title: "${title}" (cleaned from your words; --keep-title keeps them)`); }
  const reviewBy = typeof v['review-by'] === 'string' ? Q.reviewDate(v['review-by']) : '';
  if (typeof v['review-by'] === 'string' && !reviewBy) { err('--review-by needs a date like 2027-01-31'); return 2; }
  if (target && v.private) { err('--private notes stay on this machine; a team note is shared by design. Save it personal or project instead.'); return 2; }
  const flags = { ...(reviewBy ? { review_by: reviewBy } : {}), ...(v.private ? { private: 'local' } : {}) };
  let type = v.type === 'knowledge' ? 'knowledge' : 'playbook';
  const scope = target ? 'team' : v.scope === 'project' ? 'project' : 'personal';
  const paths = await core('core/paths.mjs');
  const wiki = await core('core/wiki.mjs');
  const mdMod = await core('core/markdown.mjs');
  const idx = await core('core/index-db.mjs');

  let vaultDir, meta;
  if (target) ({ vaultDir, meta } = target);
  else if (scope === 'project') {
    const dir = projectDirFor(typeof v.dir === 'string' ? v.dir : undefined);
    if (paths.deletedVault(dir)) { err(paths.DELETED_VAULT_NOTE); return 1; }
    const rec = paths.registerProject(dir);
    vaultDir = paths.getProjectVaultDir(dir);
    meta = { scope: 'project', projectId: rec.id, projectName: rec.name };
  } else {
    vaultDir = personalDir();
    meta = { scope: 'personal', projectId: null, projectName: 'Personal' };
  }
  wiki.ensureVault(vaultDir, meta);

  // --into <page>: this note updates an existing page (merge) instead of becoming a new one.
  if (typeof v.into === 'string' && v.into.trim()) {
    const hit = wiki.listVaultPages(vaultDir, meta).find((p) => p.slug === mdMod.slugify(v.into) || p.title.toLowerCase() === v.into.trim().toLowerCase());
    if (!hit) { err(`--into: no page "${v.into}" in this vault`); return 2; }
    title = hit.title; type = hit.type;
    if (type === 'playbook') {
      // Keep the page's steps; add only the new ones.
      const sec = String(hit.body || '').split(/^#{1,6}\s+(?:Verified )?Steps\s*$/im)[1] || '';
      const old = sec.split(/^#{1,6}\s/m)[0].split('\n').map((l) => l.replace(/^\s*(?:\d+[.)]|[-*])\s*/, '').trim()).filter((l) => l && l !== '(add steps)');
      const seen = new Set(old.map((x) => x.toLowerCase()));
      steps.splice(0, steps.length, ...old, ...steps.filter((x) => !seen.has(x.toLowerCase())));
    }
  } else {
    // Same fact under another title? Say so, with the exact command to merge instead.
    const dup = Q.findNearDuplicate(wiki.listVaultPages(vaultDir, meta).filter((p) => p.type === type), { title, text: steps.join(' ') });
    if (dup && dup.page.slug !== mdMod.slugify(title)) out(`possible duplicate of "${dup.page.title}" (${Math.round(dup.score * 100)}% alike); to update it instead: --into ${dup.page.slug}`);
  }
  const triggers = csv(v.triggers);
  const domains = csv(v.domains).map((d) => d.toLowerCase());
  const slug = mdMod.slugify(typeof v.slug === 'string' ? v.slug : title);
  const related = csv(v.links);
  if (type === 'playbook' && domains.length && listExisting(vaultDir, 'playbooks', 'browser-navigation-rules') && slug !== 'browser-navigation-rules' && !related.includes('browser-navigation-rules')) related.push('browser-navigation-rules');

  const topics = await core('core/topics.mjs');
  const parentSlug = typeof v.parent === 'string' && v.parent.trim() ? mdMod.slugify(v.parent) : '';
  if (type === 'knowledge' && !parentSlug && typeof v.slug !== 'string') {
    // Knowledge goes INTO the topic it belongs to instead of always becoming a new page.
    // An explicit title names its own note: a distinct one becomes a subtopic even with one line,
    // so the agent can relate it by that title afterwards.
    const r = topics.saveToTopic(vaultDir, meta, {
      title, lines: steps.length ? steps : stepsOf(v.gotchas), status: v.status || 'verified',
      triggers, domains, tags: csv(v.tags), minLinesForSubtopic: 1, ...flags,
    });
    if (r.action === 'skipped') { err('teach --type knowledge needs --steps "fact one; fact two"'); return 2; }
    out(`${r.action} ${r.page.id}${r.path ? '  (' + r.path + ')' : ''}`);
    out(`  ${r.page.filePath}`);
    await relateSaved(r.page, related, v.as, { out, err, idx, topics, paths, vaultDir, meta });
    return 0;
  }
  // Playbooks keep their own page, attached under the topic they belong to.
  const exists = listExisting(vaultDir, type === 'playbook' ? 'playbooks' : 'knowledge', slug);
  const topic = parentSlug ? { page: { slug: parentSlug } } : exists ? { page: null }
    : topics.findTopic(topics.topicPages(vaultDir, meta), [title, ...triggers, ...steps].join(' '));

  const lines = [`# ${title}`, ''];
  if (topic.page?.slug && topic.page.slug !== slug) lines.push(`Part of [[${topic.page.slug}]].`, '');
  if (type === 'playbook') {
    if (triggers.length) lines.push('## When to use', '', ...triggers.map((t) => `- ${t}`), '');
    lines.push('## Verified Steps', '', ...(steps.length ? steps.map((s, i) => `${i + 1}. ${s}`) : ['1. (add steps)']), '');
  } else {
    lines.push(...(steps.length ? steps.map((s) => `- ${s}`) : ['(add notes)']), '');
  }
  const gotchas = stepsOf(v.gotchas);
  if (gotchas.length) lines.push('## Gotchas', '', ...gotchas.map((g) => `- ${g}`), '');
  if (related.length) lines.push('## Related', '', related.map((r) => `[[${r}]]`).join(' '), '');

  const page = wiki.savePage(vaultDir, {
    type, title, slug, body: lines.join('\n'), status: v.status || 'verified',
    triggers, domains, tools: csv(v.tools), tags: csv(v.tags), anchors: csv(v.anchors), ...meta, ...flags,
    ...(topic.page?.slug && topic.page.slug !== slug ? { parent: topic.page.slug } : {}),
  });
  out(`saved ${page.id}`);
  out(`  ${page.filePath}`);
  await relateSaved(page, [], v.as, { out, err, idx, topics, paths, vaultDir, meta });
  return 0;
}

/**
 * After a save: relate the note to the pages named in --links (named relation from --as, across
 * projects and the personal vault too), then list notes that may be connected and are not linked yet,
 * each with the exact link command. Linking is never automatic or required: the agent links one only
 * when it truly relates.
 */
async function relateSaved(page, links, relation, { out, err, idx, topics, paths, vaultDir, meta }) {
  const db = idx.openIndexDb();
  const dir = projectDirFor();
  idx.syncVaultToDb(db, vaultDir, meta);
  try {
    idx.syncAllVaults(db, dir);
    for (const to of links) {
      const r = topics.linkPages(db, { from: page.id, to, relation, preferVaultDir: paths.getProjectVaultDir(dir) });
      if (r.error) err(`  not linked: ${r.error}`);
      else out(`  linked: ${r.from.title} -${r.relation}-> ${r.to.title}`);
    }
    const near = topics.suggestRelated(db, page.id);
    if (near.length) {
      out('Optional: notes that may be connected. Link one only if it truly relates; otherwise ignore this:');
      for (const s of near) out(`  - ${s.title} (${s.where}): onecontext link "${page.id}" "${s.id}" --as "<relation>"`);
    }
  } catch { /* relating is a bonus; the note is already saved */ }
  finally { db.close?.(); }
}

async function cmdSearch(args, { out, err }) {
  const query = args.positionals.join(' ').trim();
  if (!query && !args.values.domain) { err('search needs a query'); return 2; }
  const idx = await core('core/index-db.mjs');
  const db = idx.openIndexDb();
  idx.syncAllVaults(db, projectDirFor());
  const wanted = Number(args.values.limit) || 6;
  const rec = await core('core/recall.mjs');
  const { results, related } = rec.recall(db, { query, domain: args.values.domain, limit: wanted, depth: args.values.depth ?? 1 });
  db.close?.();
  if (args.values.json) { out(JSON.stringify([...results, ...related.map((r) => ({ ...r, related: true }))], null, 2)); return 0; }
  if (!results.length) { out('no matches'); return 0; }
  for (const r of results) {
    out(`${r.type.padEnd(9)} ${r.path || r.title}  [${r.supersededBy ? `replaced by ${r.supersededBy}` : r.status}]  ${r.id}`);
    if (r.domains?.length) out(`          domains: ${r.domains.join(', ')}`);
    if (r.snippet) out(`          ${String(r.snippet).replace(/\s+/g, ' ').slice(0, 140)}`);
  }
  if (related.length) {
    out('related (through the memory graph):');
    for (const r of related) out(`  ${r.relation} "${r.via}": ${r.path || r.title}  [${r.status}]  ${r.id}`);
  }
  return 0;
}

async function cmdLink(args, { out, err }) {
  // Two refs: quoted titles, slugs or ids; "from -> to" in one string also works.
  let [from, to] = args.positionals;
  if (args.positionals.length === 1 && /\s->\s/.test(from)) [from, to] = from.split(/\s->\s/);
  if (!from || !to) { err('link needs two pages: onecontext link "<from>" "<to>" [--as relation]'); return 2; }
  const idx = await core('core/index-db.mjs');
  const topics = await core('core/topics.mjs');
  const paths = await core('core/paths.mjs');
  const db = idx.openIndexDb();
  const dir = projectDirFor();
  try {
    idx.syncAllVaults(db, dir);
    const r = topics.linkPages(db, { from, to, relation: args.values.as, preferVaultDir: paths.getProjectVaultDir(dir) });
    if (r.error) { err(r.error); return 1; }
    out(`${r.from.title} -${r.relation}-> ${r.to.title}${r.changed ? '' : '  (already linked)'}`);
    out(`${r.to.title} -${r.inverse}-> ${r.from.title}`);
    return 0;
  } finally { db.close?.(); }
}

/** `onecontext structure`: the parent › child › component tree, and corrections by hand. */
async function cmdStructure(args, { out, err }) {
  const s = await core('core/structure.mjs'), paths = await core('core/paths.mjs');
  const [verb, a, b] = args.positionals;
  // A project is named by folder, or by its registered name when only one project has that name.
  const find = (ref) => {
    const dir = path.resolve(String(ref || ''));
    if (ref && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir;
    const hits = paths.listProjects().filter((p) => p.id === ref || p.name.toLowerCase() === String(ref || '').toLowerCase());
    return hits.length === 1 ? hits[0].rootPath : null;
  };
  let dir = projectDirFor(args.values.project), r = null;
  if (verb === 'link' || verb === 'unlink') {
    const child = find(a), parent = verb === 'link' ? find(b) : null;
    if (!a || (verb === 'link' && !b)) { err(`structure ${verb} needs ${verb === 'link' ? 'two projects: onecontext structure link <child> <parent>' : 'a project: onecontext structure unlink <child>'}`); return 2; }
    if (!child || (verb === 'link' && !parent)) { err(`no folder or single registered project matches "${!child ? a : b}"`); return 1; }
    r = verb === 'link' ? s.setParent(child, parent) : s.clearParent(child);
    dir = child;
  } else if (verb === 'init') { dir = a ? path.resolve(a) : process.cwd(); r = s.markWorkspace(dir); }
  else if (verb) { err('structure: expected link, unlink or init'); return 2; }
  else r = s.refreshStructure(dir);
  if (r?.error) { err(r.error); return 1; }
  const idx = await core('core/index-db.mjs'), db = idx.openIndexDb();
  try { for (const c of r?.changed || []) idx.syncVaultToDb(db, c.vaultDir, { scope: 'project', projectId: c.projectId }); } finally { db.close?.(); }
  const tree = s.structureTree(dir);
  if (args.values.json) { out(JSON.stringify({ ok: true, tree }, null, 2)); return 0; }
  if (!tree) { out('No project memory here yet. Run `onecontext init` in a project, or `onecontext structure init` in the folder that holds your repos.'); return 0; }
  const print = (n, pad) => {
    out(`${pad}${n.name}${n.current ? '  (this project)' : ''}`);
    if (n.components.length) out(`${pad}  components: ${n.components.join(', ')}`);
    for (const c of n.children) print(c, pad + '  ');
  };
  print(tree, '');
  return 0;
}

/** import [--from claude,claude-md,cursor] [--apply] [--json]: one-way import into the vaults (preview by default). */
async function cmdImport(args, { out, err }) {
  const v = args.values;
  const paths = await core('core/paths.mjs');
  const wiki = await core('core/wiki.mjs');
  const imp = await core('core/importer.mjs');
  const idx = await core('core/index-db.mjs');
  const dir = projectDirFor(typeof v.dir === 'string' ? v.dir : undefined);
  const personal = { vaultDir: personalDir(), meta: { scope: 'personal', projectId: null, projectName: 'Personal' } };
  let project = null;
  try {
    const rec = paths.registerProject(dir);
    project = { vaultDir: paths.getProjectVaultDir(dir), meta: { scope: 'project', projectId: rec.id, projectName: rec.name } };
  } catch { /* not a project folder: everything goes personal */ }
  for (const x of [personal, project]) if (x) wiki.ensureVault(x.vaultDir, x.meta);
  const from = typeof v.from === 'string' && v.from.trim() ? v.from.trim() : 'all';
  if (from !== 'all' && from.split(',').some((f) => !['claude', 'claude-md', 'cursor'].includes(f))) { err('--from takes claude, claude-md, cursor (comma-separated) or all'); return 2; }
  const res = imp.runImport({ projectDir: dir, vaults: { personal, project }, from, apply: !!v.apply });
  if (v.apply) {
    const db = idx.openIndexDb();
    try { idx.syncAllVaults(db, dir); } finally { db.close?.(); }
  }
  if (v.json) { out(JSON.stringify(res, null, 2)); return 0; }
  if (!res.length) { out('Nothing to import: no Claude memory, CLAUDE.md sections or Cursor rules found for this folder.'); return 0; }
  const count = (a) => res.filter((r) => r.action === a).length;
  for (const r of res) {
    const tag = r.action === 'new' ? 'new      ' : r.action === 'imported' ? 'imported ' : r.action === 'duplicate' ? 'duplicate' : 'skipped  ';
    const extra = r.action === 'duplicate' ? `  ~ "${r.targetTitle}" (${Math.round(r.score * 100)}% alike)` : r.reason ? `  (${r.reason})` : '';
    out(`${tag} [${r.scope}${r.private ? ', private' : ''}] ${r.title}  <- ${r.source}${extra}`);
  }
  out('');
  if (v.apply) out(`imported ${count('imported')}, duplicates left alone ${count('duplicate')}, already imported ${count('skipped')}. Sources were not changed.`);
  else out(`${count('new')} new, ${count('duplicate')} duplicates, ${count('skipped')} already imported. Preview only: run with --apply to save the new ones.`);
  return 0;
}

async function cmdMerge(args, { out, err }) {
  const [from, into] = args.positionals;
  if (!from || !into) { err('usage: onecontext merge "<note to fold in>" "<note to keep>" [--dry-run]'); return 2; }
  const idx = await core('core/index-db.mjs');
  const lf = await core('core/lint-fix.mjs');
  const db = idx.openIndexDb();
  idx.syncAllVaults(db, projectDirFor());
  const r = lf.mergePages(db, from, into, { dryRun: !!args.values['dry-run'] });
  db.close?.();
  if (r.error) { err('merge: ' + r.error); return 2; }
  out(args.values['dry-run'] ? `would merge "${r.from}" into "${r.into}" (${r.added} new lines)` : `merged "${r.from}" into "${r.into}" (${r.added} new lines added; links updated; "${r.from}" removed)`);
  return 0;
}

async function cmdLint(args, { out }) {
  const idx = await core('core/index-db.mjs');
  const compiler = await core('core/compiler.mjs');
  const db = idx.openIndexDb();
  const dir = projectDirFor();
  idx.syncAllVaults(db, dir);
  let report = await compiler.runLint(db, { projectDir: dir });
  if (args.values.fix) {
    const lf = await core('core/lint-fix.mjs');
    const fixed = lf.fixTitles(db, report.messyTitles);
    for (const f of fixed) out(`fixed title: "${f.from}" -> "${f.to}"`);
    if (!fixed.length) out('nothing to fix automatically');
    idx.syncAllVaults(db, dir);
    report = await compiler.runLint(db, { projectDir: dir });
    const left = [];
    for (const d of report.duplicates || []) {
      const [x, y] = String(d.title).split('  ~  ');
      left.push(`duplicate: onecontext merge "${x}" "${y}"   (keeps the second, adds the first one's new lines)`);
    }
    for (const r of report.reviewDue || []) left.push(`review date passed: "${r.title}" - still true? onecontext teach --into "${r.title}" --review-by YYYY-MM-DD`);
    for (const id of report.driftedPlaybooks || []) left.push(`drifted playbook: ${id} - its code changed; run onecontext learn --yes (auto notes) or re-verify it`);
    if (left.length) { out(''); out('Needs your call:'); for (const l of left) out('  ' + l); }
    db.close?.();
    return 0;
  }
  db.close?.();
  if (args.values.json) { out(JSON.stringify(report, null, 2)); return 0; }
  const show = (label, list) => {
    out(`${label}: ${list?.length || 0}`);
    for (const x of (list || []).slice(0, 25)) out('  - ' + (typeof x === 'string' ? x : x.title || x.id || x.file || x.target || JSON.stringify(x)) + (x?.reason ? `  (${x.reason})` : ''));
  };
  out(`checked ${report.checkedCount ?? 0} pages`);
  show('stale pages', report.stalePages);
  show('drifted playbooks', report.driftedPlaybooks);
  show('orphans', report.orphans);
  show('unresolved links', report.unresolvedLinks);
  show('review date passed', report.reviewDue);
  show('possible duplicates', report.duplicates);
  show('titles to clean up', report.messyTitles);
  const bad = ['stalePages', 'driftedPlaybooks', 'unresolvedLinks', 'reviewDue'].some((k) => report[k]?.length);
  return bad ? 1 : 0;
}

async function cmdPrune(args, {out,err}) {
  const days = Number(args.values.days ?? 14);
  if (!Number.isSafeInteger(days) || days < 0 || !/^\d+$/.test(args.values.days ?? '14')) {
    err('--days requires a non-negative whole number');
    return 2;
  }
  const apply = args.values.apply === true && !args.values['dry-run'];
  const wiki = await core('core/wiki.mjs');
  const paths = await core('core/paths.mjs');
  const { meaningfulCommand } = await core('core/compiler.mjs');
  const cutoff = Date.now() - days * 864e5;
  function eligible(p) {
    if (p.type !== 'playbook' || p.status !== 'draft' || p.last_verified_at ||
        !Array.isArray(p.tags) || !p.tags.includes('auto-captured')) return false;
    if (Date.parse(p.updated_at) < cutoff) return true;
    if (!args.values.noisy) return false;
    const steps = [...p.body.matchAll(/^\s*(?:\d+[.)]|[-*])\s+(.+)$/gm)].map(m => m[1].replace(/^`|`$/g,''));
    return new Set(steps.map(meaningfulCommand).filter(Boolean)).size < 2;
  }
  const results = [];
  for (const dir of [personalDir(),paths.getProjectVaultDir(projectDirFor())]) {
    if (!fs.existsSync(path.join(dir,'wiki'))) continue;
    const candidates = wiki.listVaultPages(dir).filter(eligible);
    if (!candidates.length) continue;
    if (apply) {
      const ids = new Set(candidates.map(p => p.id));
      const archived = wiki.archivePages(dir,p => ids.has(p.id) && eligible(p));
      const idx = await core('core/index-db.mjs'), db = idx.openIndexDb();
      try { idx.syncVaultToDb(db,dir); } finally { db.close(); }
      for (const title of archived) results.push({dir,title});
    } else for (const p of candidates) results.push({dir,title:p.title});
  }
  if (args.values.json) out(JSON.stringify({apply,days,results},null,2));
  else {
    out((apply ? 'Archived' : 'Dry run, eligible to archive') + ' ' + results.length + ' auto-captured draft(s).');
    for (const r of results) out('  ' + r.title + ' (' + r.dir + ')');
    if (!apply && results.length) out('Use --apply to move these pages into archive/playbooks/.');
  }
  return 0;
}

const capabilities = {
  'Claude Code / Codex': 'hooks + Token Firewall + MCP (output replacement depends on host support)',
  Cursor: 'MCP + rules + lifecycle hooks (no shell output rewrite or prompt injection)',
  'OpenCode / Gemini CLI': 'MCP + auto-recall rules',
  Hermes: 'MCP',
};

async function cmdStatus(args, { out }) {
  const health = await daemonHealth();
  const info = { version: VERSION, capabilities, home: home(), daemon: health ? { running: true, url: `http://127.0.0.1:${health.port}` } : { running: false }, vaults: [], queue: 0 };
  try {
    const wiki = await core('core/wiki.mjs');
    const paths = await core('core/paths.mjs');
    const dirs = [{ scope: 'personal', dir: personalDir() }, { scope: 'project', dir: paths.getProjectVaultDir(projectDirFor()) }];
    for (const d of dirs) {
      if (!fs.existsSync(d.dir)) { info.vaults.push({ ...d, exists: false }); continue; }
      const pages = wiki.listVaultPages(d.dir, { scope: d.scope });
      const count = (t) => pages.filter((p) => p.type === t).length;
      info.vaults.push({ ...d, exists: true, knowledge: count('knowledge'), playbooks: count('playbook'), drifted: pages.filter((p) => p.status === 'drifted').length, stale: pages.filter((p) => p.status === 'stale').length });
    }
    const idx = await core('core/index-db.mjs');
    const db = idx.openIndexDb();
    info.telemetry = idx.getTelemetrySummary(db);
    db.close?.();
  } catch (e) { info.coreError = String(e.message || e); }
  try { info.queue = fs.readFileSync(path.join(home(), 'queue.jsonl'), 'utf8').split('\n').filter(Boolean).length; } catch { /* none */ }
  if (args.values.json) { out(JSON.stringify(info, null, 2)); return 0; }
  out(`onecontext ${VERSION}  home: ${info.home}`);
  out(`daemon : ${info.daemon.running ? info.daemon.url : 'stopped (onecontext daemon start)'}`);
  for (const v of info.vaults) out(`${v.scope.padEnd(8)} : ${v.exists ? `${v.knowledge} knowledge, ${v.playbooks} playbooks, ${v.drifted} drifted, ${v.stale} stale` : 'not initialised'}  ${v.dir}`);
  out(`queue  : ${info.queue} pending`);
  out('Supported integrations (installation and trust are host-specific)');
  for (const [tool,features] of Object.entries(capabilities)) out(`  ${tool}  ${features}`);
  if (info.telemetry) out(`telemetry: ${JSON.stringify(info.telemetry)}`);
  try {
    const rdb = await core('core/remote-db.mjs'), pg = await core('core/pg.mjs');
    const cfg = rdb.getDatabaseConfig(), st = rdb.getSyncState();
    out(`database: ${cfg ? `${pg.redactDatabaseUrl(cfg.url)}  last sync ${st.lastSyncAt || 'never'}${st.lastError ? `  error: ${st.lastError}` : ''}` : 'local only (onecontext db set <postgres-url> to mirror to Postgres)'}`);
  } catch { /* optional */ }
  if (info.coreError) out(`core: ${info.coreError}`);
  return 0;
}

// ------------------------------------------------------------------ remote database (Postgres mirror)
async function readUrlFromStdin(out) {
  if (process.stdin.isTTY) out('Paste your Postgres URL (postgres://user:password@host/db) and press Enter:');
  const chunks = [];
  for await (const c of process.stdin) { chunks.push(c); if (Buffer.concat(chunks).includes(10)) break; }
  return Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0].trim();
}
function printSync(out, res) {
  for (const r of res.results) {
    const parts = [`${r.pushed} pushed`, `${r.pulled} pulled`];
    if (r.deletedRemote) parts.push(`${r.deletedRemote} deleted remotely`);
    if (r.deletedLocal) parts.push(`${r.deletedLocal} deleted locally`);
    if (r.conflicts) parts.push(`${r.conflicts} local edits kept over remote`);
    if (r.skipped) parts.push(`${r.skipped} skipped (first: ${r.skippedFile}: ${r.skippedReason})`);
    out(`  ${r.vault.padEnd(40)} ${parts.join(', ')}`);
  }
}
async function cmdDb(args, { out, err }) {
  const rdb = await core('core/remote-db.mjs');
  const pg = await core('core/pg.mjs');
  const [sub = 'status', ...rest] = args.positionals;
  if (sub === 'set' || sub === 'connect') {
    const url = rest[0] || await readUrlFromStdin(out);
    if (!url) { err('usage: onecontext db set <postgres-url>'); return 2; }
    pg.parseDatabaseUrl(url);
    out(`connecting to ${pg.redactDatabaseUrl(url)} ...`);
    const summary = await rdb.remoteSummary(url); // connects, authenticates, creates tables if missing
    rdb.saveDatabaseConfig(url);
    out(`connected  : PostgreSQL ${summary.serverVersion}; tables ready (onecontext_vaults, onecontext_pages, onecontext_meta)`);
    out(`saved      : ${path.join(home(), 'database.json')} (mode 600)`);
    const res = await rdb.syncAll({ url });
    out('first sync :');
    printSync(out, res);
    out('The daemon keeps Postgres in sync every 30s while it runs. Run `onecontext db sync` any time to sync now.');
    if (rdb.getDatabaseConfig()?.source === 'env') out('note: ONECONTEXT_DATABASE_URL is set and takes precedence over the saved URL.');
    return 0;
  }
  if (sub === 'unset' || sub === 'disconnect') {
    const r = rdb.clearDatabaseConfig();
    out(r.removed ? 'database sync disabled (data already in Postgres is untouched)' : 'no database was configured');
    if (process.env.ONECONTEXT_DATABASE_URL) out('note: ONECONTEXT_DATABASE_URL is still set in your environment.');
    return 0;
  }
  const cfg = rdb.getDatabaseConfig();
  if (!cfg) { err('no database configured. Run: onecontext db set <postgres-url>   (Neon or any Postgres URL)'); return 1; }
  if (sub === 'sync' || sub === 'push' || sub === 'pull') {
    const res = await rdb.syncAll({ push: sub !== 'pull', pull: sub !== 'push' });
    if (args.values.json) { out(JSON.stringify(res, null, 2)); return 0; }
    out(`${sub} ${pg.redactDatabaseUrl(cfg.url)}`);
    printSync(out, res);
    return 0;
  }
  if (sub === 'status') {
    const st = rdb.getSyncState();
    let summary = null, error = null;
    try { summary = await rdb.remoteSummary(); } catch (e) { error = e.message; }
    const info = { url: pg.redactDatabaseUrl(cfg.url), source: cfg.source, connected: !!summary, error, ...st, remote: summary };
    if (args.values.json) { out(JSON.stringify(info, null, 2)); return summary ? 0 : 1; }
    out(`database : ${info.url}${cfg.source === 'env' ? '  (from ONECONTEXT_DATABASE_URL)' : ''}`);
    out(`status   : ${summary ? `connected, PostgreSQL ${summary.serverVersion}` : `unreachable: ${error}`}`);
    out(`last sync: ${st.lastSyncAt || 'never'}${st.lastError ? `  (last error: ${st.lastError})` : ''}`);
    for (const r of (st.lastResult || []).filter((x) => x.skipped)) out(`skipped  : ${r.skipped} in ${r.vault} (first: ${r.skippedFile}: ${r.skippedReason})`);
    if (summary) for (const v of summary.vaults) out(`  ${String(v.vault_key).padEnd(40)} ${v.pages} pages, ${v.raw} raw evidence  last change ${v.last_change || '-'}`);
    return summary ? 0 : 1;
  }
  err(`unknown db subcommand: ${sub} (set | status | sync | push | pull | unset)`);
  return 2;
}
const cmdSetDatabase = (args, io) => cmdDb({ ...args, positionals: ['set', ...args.positionals] }, io);

async function cmdExportSkills(args, { out, err }) {
  const wiki = await core('core/wiki.mjs');
  const paths = await core('core/paths.mjs');
  const scope = args.values.scope || 'all';
  const target = typeof args.values.to === 'string'
    ? path.resolve(args.values.to)
    : args.values.user ? path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'skills')
      : path.join(projectDirFor(), '.claude', 'skills');
  const vaults = [];
  if (scope !== 'project') vaults.push(personalDir());
  if (scope !== 'personal') vaults.push(paths.getProjectVaultDir(projectDirFor()));
  const exported = [];
  for (const v of vaults) if (fs.existsSync(v)) exported.push(...(wiki.exportPlaybooksToClaudeSkills(v, target).exported || []));
  if (!exported.length) { err('no verified playbooks to export'); return 0; }
  out(`exported ${exported.length} skill(s) to ${target}`);
  exported.forEach((f) => out('  ' + f));
  return 0;
}

async function cmdBrief(args, { out, err }) {
  const prompt = args.positionals.join(' ').trim();
  if (!prompt) { err('brief needs a prompt, e.g. onecontext brief "fix the login test"'); return 2; }
  const brain = await core('core/brain.mjs');
  const cwd = typeof args.values.project === 'string' ? path.resolve(args.values.project) : projectDirFor();
  const b = brain.buildBrief({ prompt, cwd });
  if (args.values.json) { out(JSON.stringify(b || { brief: null, enabled: brain.isBrainEnabled() }, null, 2)); return 0; }
  out(b ? b.text : brain.isBrainEnabled() ? 'no brief (nothing to add for this prompt)' : 'brain is disabled (onecontext brain enable)');
  return 0;
}

function printCandidates(out, candidates) {
  for (const c of candidates) {
    const tag = c.installed ? 'installed' : c.trusted ? 'curated' : 'github, untrusted';
    out(`${c.id.padEnd(42)} ${`${c.repo}${c.path ? '/' + c.path : ''}`}  [${tag}]${c.stars ? `  ★${c.stars}` : ''}`);
    if (c.summary) out(`${''.padEnd(42)} ${c.summary}`);
  }
}
function printAttach(out, r) {
  if (r.alreadyInstalled) out(`already attached: ${r.skill?.id || r.candidate?.installedId}  (${r.candidate?.repo})`);
  else if (r.attached) out(`attached ${r.added.length} skill(s) from ${r.origin} (tagged untrusted)`);
  else out(r.reason ? `nothing attached: ${r.reason}` : `nothing attached from ${r.origin || r.candidate?.repo || 'GitHub'}`);
  (r.added || []).forEach((s) => out(`  + ${s.id}  ${s.from}`));
  (r.skipped || []).forEach((s) => out(`  - skipped ${s.path}: ${s.reason}`));
}

async function cmdSkill(args, { out, err, fetchImpl }) {
  const [sub = 'list', ...rest] = args.positionals;
  if (sub === 'packs' || sub === 'pack') return paid.cmdSkillPacks({ ...args, positionals: rest }, { out, err, fetchImpl });
  const reg = await core('core/skills-registry.mjs');
  if (sub === 'list') {
    const skills = reg.listSkills();
    if (args.values.json) { out(JSON.stringify(skills, null, 2)); return 0; }
    for (const s of skills) out(`${s.source.padEnd(8)} ${s.id.padEnd(28)} ${s.description || ''}${s.source === 'imported' ? `  (${s.origin}, untrusted${s.manualOnly ? ', manual-only' : ''})` : ''}`);
    out(`${skills.length} skill(s) · ${reg.skillsHome()}`);
    return 0;
  }
  if (sub === 'add') {
    const ref = rest[0];
    if (!ref) { err('skill add needs owner/repo, owner/repo/path or a github.com URL'); return 2; }
    const r = await reg.importFromGithub(ref, { ref: typeof args.values.ref === 'string' ? args.values.ref : undefined, skillName: typeof args.values.skill === 'string' ? args.values.skill : undefined });
    if (args.values.json) { out(JSON.stringify(r, null, 2)); return r.imported.length ? 0 : 1; }
    out(`imported ${r.imported.length} skill(s) from ${r.origin} (tagged untrusted)`);
    r.imported.forEach((s) => out(`  + ${s.id}  ${s.from}`));
    r.skipped.forEach((s) => out(`  - skipped ${s.path}: ${s.reason}`));
    return r.imported.length ? 0 : 1;
  }
  if (sub === 'find' || sub === 'auto') {
    const query = rest.join(' ').trim();
    if (!query) { err(`skill ${sub} needs a query, e.g. onecontext skill ${sub} "react"`); return 2; }
    const includeGithub = !args.values.offline;
    if (sub === 'auto' || args.values.attach) {
      const r = await reg.autoAttachSkill(query, { fetchImpl, includeGithub });
      const code = r.attached || r.alreadyInstalled ? 0 : 1;
      if (args.values.json) { out(JSON.stringify({ ...r, skill: r.skill ? { id: r.skill.id, name: r.skill.name, origin: r.skill.origin, description: r.skill.description } : undefined }, null, 2)); return code; }
      printAttach(out, r);
      return code;
    }
    const r = await reg.discoverSkills(query, { fetchImpl, includeGithub, limit: Number(args.values.limit) || 6 });
    if (args.values.json) { out(JSON.stringify(r, null, 2)); return 0; }
    if (!r.candidates.length) out('no matching skills');
    printCandidates(out, r.candidates);
    if (r.github.queried && !r.github.ok) out(`(GitHub search unavailable: ${r.github.error}; showing curated results)`);
    if (r.candidates.some((c) => !c.installed)) out(`attach with: onecontext skill auto ${r.candidates.find((c) => !c.installed).id}`);
    return 0;
  }
  if (sub === 'remove') {
    if (!rest[0]) { err('skill remove needs an id (see: onecontext skill list)'); return 2; }
    try { out(`removed ${reg.removeSkill(rest[0]).removed}`); return 0; } catch (e) { err(e.message); return 1; }
  }
  if (sub === 'reindex') { const idx = reg.rebuildIndex(); out(`indexed ${idx.skills.length} skill(s) · ${path.join(reg.skillsHome(), 'index.json')}`); return 0; }
  // Shorthand: `onecontext skill "react"` auto-discovers and attaches directly
  if (sub && !sub.startsWith('-')) {
    const query = [sub, ...rest].join(' ').trim();
    const r = await reg.autoAttachSkill(query, { fetchImpl, includeGithub: !args.values.offline });
    const code = r.attached || r.alreadyInstalled ? 0 : 1;
    if (args.values.json) { out(JSON.stringify({ ...r, skill: r.skill ? { id: r.skill.id, name: r.skill.name, origin: r.skill.origin, description: r.skill.description } : undefined }, null, 2)); return code; }
    printAttach(out, r);
    return code;
  }
  err(`unknown skill command: ${sub}`);
  return 2;
}

async function cmdBrain(args, { out, err }) {
  const sub = args.positionals[0] || 'status';
  const brain = await core('core/brain.mjs');
  if (sub === 'enable' || sub === 'disable') {
    brain.setBrainEnabled(sub === 'enable');
    out(`brain ${sub}d${sub === 'enable' && process.env.ONECONTEXT_BRAIN === '0' ? ' (but ONECONTEXT_BRAIN=0 still overrides it in this shell)' : ''}`);
    return 0;
  }
  if (sub !== 'status') { err(`unknown brain command: ${sub}`); return 2; }
  const reg = await core('core/skills-registry.mjs');
  const skills = reg.listSkills();
  const info = {
    version: brain.BRAIN_VERSION, enabled: brain.isBrainEnabled(), envKillSwitch: process.env.ONECONTEXT_BRAIN === '0',
    skills: { builtin: skills.filter((s) => s.source === 'builtin').length, imported: skills.filter((s) => s.source === 'imported').length },
    briefMaxChars: brain.BRIEF_MAX_CHARS, bench: brain.selfBench({ cwd: projectDirFor(), iterations: 5 }),
  };
  if (args.values.json) { out(JSON.stringify(info, null, 2)); return 0; }
  out(`brain ${info.version}  ${info.enabled ? 'enabled' : 'disabled'}${info.envKillSwitch ? ' (ONECONTEXT_BRAIN=0)' : ''}`);
  out(`skills : ${info.skills.builtin} built-in, ${info.skills.imported} imported`);
  out(`bench  : p50 ${info.bench.p50} ms, p95 ${info.bench.p95} ms over ${info.bench.runs} warm briefs (cap ${info.briefMaxChars} chars)`);
  return 0;
}

const installCtx = () => ({
  ROOT, home, personalDir, projectDirFor, core, initVaults,
  startDaemon: (io) => cmdDaemon({ positionals: ['start'], values: {} }, io),
  menuBar: {
    supported: () => process.platform === 'darwin',
    isolated: () => !defaultHome(),
    install: installMenuBar,
    uninstall: uninstallMenuBar,
  },
  daemonAgent: {
    supported: () => process.platform === 'darwin',
    isolated: () => !defaultHome(),
    install: installDaemonAgent,
    uninstall: uninstallDaemonAgent,
  },
  enableProxy: autoEnableProxy,
  disableProxy: restoreClaudeBaseUrl,
});
export const paid = makePlanCommands({ core, home, version: VERSION, openBrowser, projectDirFor });
const cmdInstall = async (args, io) => {
  const rc = await runInstall(args, io, installCtx());
  if (rc === 0 && !args.values['dry-run'] && !args.values.json && (args.values['no-learn'] || args.values.only)) io.out('Learn repo : onecontext learn   (reads this project once so recall works right away)');
  return rc;
};
const cmdUninstall = (args, io) => runUninstall(args, io, installCtx());
/**
 * Daemon POST /api/connect: wire every detected tool now. No daemon restart, no menu bar, no learn, no
 * proxy change, no global npm install, and no project vault (the daemon's cwd is not a project).
 */
export async function connectTools({ only } = {}) {
  const lines = [];
  const io = { out: (s) => lines.push(String(s)), err: (s) => lines.push(String(s)) };
  const values = { 'no-daemon': true, 'no-menubar': true, 'no-learn': true, 'no-proxy': true, project: os.homedir(), ...(only ? { only } : {}) };
  const rc = await runInstall({ values, positionals: [] }, io, { ...installCtx(), skipGlobalCli: true });
  return { rc, lines };
}

/**
 * Self-update: install the latest published version globally, then let the NEW code re-wire
 * every AI tool and restart the daemon (run from $HOME, so no repo gets files written into it).
 * ONECONTEXT_NPM overrides the npm binary (tests).
 */
async function cmdUpdate(args, { out, err }) {
  const npm = process.env.ONECONTEXT_NPM || (process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const pkg = '@wecre8agency/onecontext';
  const run = (argv, opts = {}) => spawnSync(npm, argv, { encoding: 'utf8', shell: process.platform === 'win32', ...opts });
  out(`onecontext ${VERSION}: checking npm for the latest version...`);
  const view = run(['view', pkg, 'version']);
  const latest = String(view.stdout || '').trim().split(/\s+/).pop();
  if (view.status !== 0 || !/^\d+\.\d+\.\d+/.test(latest || '')) {
    err(`could not reach npm (${String(view.stderr || view.error?.message || 'no output').trim().split('\n')[0]}). Try: npm i -g ${pkg}@latest`);
    return 1;
  }
  const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
  if (newer(VERSION, latest)) {
    // npm's "latest" tag lags a fresh publish by minutes: never downgrade, even with --force.
    out(`installed ${VERSION} is newer than npm's latest (${latest}); npm may still be processing a release. Nothing to do.`);
    return 0;
  }
  if (latest === VERSION && !args.values.force) { out(`already up to date (${VERSION}). See what's new: onecontext update --notes`); if (args.values.notes) for (const n of await releaseNotes(VERSION)) out('  - ' + n); return 0; }
  if (args.values['dry-run']) { out(`would update ${VERSION} -> ${latest}`); return 0; }
  out(`updating ${VERSION} -> ${latest} ...`);
  const inst = run(['install', '-g', `${pkg}@${latest}`], { stdio: 'inherit', env: { ...process.env, ONECONTEXT_SKIP_POSTINSTALL: '1' } });
  if (inst.status !== 0) {
    err(`npm install failed. If it was a permissions error (EACCES), run: sudo npm i -g ${pkg}@latest && onecontext install`);
    return 1;
  }
  // The files under this process were just replaced: run the new version as a fresh process.
  const bin = process.argv[1] && fs.existsSync(process.argv[1]) ? process.argv[1] : null;
  const again = (argv) => (bin ? spawnSync(process.execPath, [bin, ...argv], { cwd: os.homedir(), stdio: 'inherit' }) : spawnSync('onecontext', argv, { cwd: os.homedir(), stdio: 'inherit', shell: process.platform === 'win32' }));
  again(['daemon', 'stop', '--quiet']);
  const wired = again(['install', '--quiet']);
  if (wired.status !== 0) { err('updated, but re-wiring failed: run `onecontext install`'); return 1; }
  const notes = await releaseNotes(latest);
  if (notes.length) { out(`\nWhat's new in ${latest}:`); for (const n of notes) out('  - ' + n); out(''); }
  out(`onecontext updated to ${latest}. Restart open agent sessions (Claude Code, Codex, Cursor...) to load the new tools.`);
  return 0;
}

async function cmdBanner(args, { out }) {
  const { renderBanner, bannerColor } = await core('hooks/banner.mjs');
  const tty = !!process.stdout.isTTY;
  out(await renderBanner({
    cwd: process.cwd(), source: 'cli', color: tty && !args.values.plain && bannerColor(),
    style: args.values.compact ? 'compact' : 'sky', columns: tty ? process.stdout.columns || 0 : 0,
  }));
  return 0;
}

async function cmdSavings(args, io) {
  const { out } = io;
  if (args.values.history) return paid.cmdSavingsHistory(args, io);
  const idx = await core('core/index-db.mjs');
  const range = ['today', '7d', '30d', 'all'].includes(args.values.range) ? args.values.range : 'all';
  const db = idx.openIndexDb();
  try {
    const s = idx.getSavings(db, { since: idx.rangeSince(range) });
    try {
      const usage = await core('core/usage.mjs');
      s.contextImpact = await usage.measureContextImpact(idx.getFirewallEvents(db, { since: idx.rangeSince(range) }), { homeDir: home() });
    } catch { /* the meter works without session logs */ }
    if (args.values.json) out(JSON.stringify({ range, ...s }, null, 2));
    else out(idx.formatSavings(s, { today: 'today', '7d': 'last 7 days', '30d': 'last 30 days', all: 'all time' }[range]));
  } finally { db.close?.(); }
  return 0;
}

// ------------------------------------------------------------------ proxy
const claudeSettingsFile = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json');
function readJsonFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw new Error(`${file} is not valid JSON; fix it first`); }
}
/**
 * install: route Claude Code through the compression proxy when nothing else owns its base URL.
 * Never replaces a custom ANTHROPIC_BASE_URL, never runs without a healthy daemon, never after an opt-out.
 */
export async function autoEnableProxy() {
  if (fs.existsSync(optOutFile(home()))) return { enabled: false, reason: 'turned off earlier with onecontext proxy disable' };
  const file = wiredSettingsFile(home());
  if (!file) return { enabled: false, reason: 'custom ONECONTEXT_HOME without a Claude dir' };
  const settings = readJsonFile(file) || {};
  const cur = settings.env?.ANTHROPIC_BASE_URL;
  if (cur && !PROXY_URL_RE.test(cur)) return { enabled: false, reason: `custom ANTHROPIC_BASE_URL ${cur} kept` };
  if (!await daemonHealth()) return { enabled: false, reason: 'daemon not running' };
  const P = await core('core/proxy.mjs');
  if (P.readProxyMode(home(), {}).source !== 'file') P.writeProxyMode(home(), 'max');
  const url = `http://127.0.0.1:${port()}/proxy/anthropic`;
  if (cur !== url) writeSettings(file, { ...settings, env: { ...(settings.env || {}), ANTHROPIC_BASE_URL: url } });
  keepWired({ home: home(), file, port: port() }); // remembered, so the daemon can put it back
  return { enabled: true, file, url };
}
/** uninstall: put Claude Code's base URL back to what it was before OneContext (or drop ours). */
export async function restoreClaudeBaseUrl({ dry = false } = {}) {
  const file = wiredSettingsFile(home());
  if (!file) return { changed: false, file };
  const settings = readJsonFile(file);
  const env = { ...(settings?.env || {}) };
  if (!settings || !env.ANTHROPIC_BASE_URL || !PROXY_URL_RE.test(env.ANTHROPIC_BASE_URL)) return { changed: false, file };
  const prev = env.ONECONTEXT_PREV_ANTHROPIC_BASE_URL;
  delete env.ANTHROPIC_BASE_URL;
  delete env.ONECONTEXT_PREV_ANTHROPIC_BASE_URL;
  if (prev) env.ANTHROPIC_BASE_URL = prev;
  const next = { ...settings, env };
  if (!Object.keys(env).length) delete next.env;
  if (!dry) { writeSettings(file, next); forgetWiring(home()); }
  return { changed: true, file, restored: prev || null };
}

async function cmdProxy(args, { out, err }) {
  const sub = args.positionals[0] || 'status';
  const base = `http://127.0.0.1:${port()}`, anthropicUrl = `${base}/proxy/anthropic`, openaiUrl = `${base}/proxy/openai/v1`;
  const file = claudeSettingsFile();
  const P = await core('core/proxy.mjs');
  const modeArg = args.values.mode === undefined ? undefined : String(args.values.mode).toLowerCase();
  if (modeArg !== undefined && !P.isProxyMode(modeArg)) { err(`unknown proxy mode: ${args.values.mode} (max, balanced)`); return 2; }
  const describeMode = (m) => m === 'max' ? 'max (keeps the last 6 messages, folds smaller bloat when it pays for itself)' : 'balanced (keeps the last 8 messages, folds only large bloat)';
  if (sub === 'mode') {
    const want = modeArg ?? (args.positionals[1] === undefined ? undefined : String(args.positionals[1]).toLowerCase());
    if (want === undefined) {
      const cur = P.readProxyMode(home());
      if (args.values.json) { out(JSON.stringify(cur)); return 0; }
      out(`Proxy mode: ${describeMode(cur.mode)}${cur.source === 'env' ? ' (from ONECONTEXT_PROXY_MODE)' : cur.source === 'default' ? ' (default)' : ''}`);
      return 0;
    }
    if (!P.isProxyMode(want)) { err(`unknown proxy mode: ${want} (max, balanced)`); return 2; }
    const cfg = P.writeProxyMode(home(), want);
    out(`Proxy mode set to ${describeMode(want)} in ${cfg}. It applies to the next API request; no daemon restart needed.`);
    if (process.env.ONECONTEXT_PROXY_MODE && P.isProxyMode(String(process.env.ONECONTEXT_PROXY_MODE).toLowerCase())) out(`Note: ONECONTEXT_PROXY_MODE=${process.env.ONECONTEXT_PROXY_MODE} overrides the file wherever it is set.`);
    return 0;
  }
  if (sub === 'enable') {
    if (!await ensureDaemon(err)) { err('Proxy not enabled: the OneContext daemon is not running, and Claude Code would lose its API.'); return 1; }
    const curMode = P.readProxyMode(home(), {});
    const mode = modeArg ?? (curMode.source === 'file' ? curMode.mode : 'max');
    if (modeArg !== undefined || curMode.source !== 'file') P.writeProxyMode(home(), mode);
    fs.rmSync(optOutFile(home()), { force: true });
    const settings = readJsonFile(file) || {};
    const env = { ...(settings.env || {}) };
    const prev = env.ANTHROPIC_BASE_URL;
    if (prev && !PROXY_URL_RE.test(prev)) env.ONECONTEXT_PREV_ANTHROPIC_BASE_URL = prev;
    env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port()}/proxy/anthropic`;
    writeSettings(file, { ...settings, env });
    forgetWiring(home()); keepWired({ home: home(), file, port: port() });
    out(`Proxy enabled: Claude Code now calls ${env.ANTHROPIC_BASE_URL} (set in ${file}; API key / OAuth untouched).`);
    if (env.ONECONTEXT_PREV_ANTHROPIC_BASE_URL) out(`Previous ANTHROPIC_BASE_URL kept as ONECONTEXT_PREV_ANTHROPIC_BASE_URL (${env.ONECONTEXT_PREV_ANTHROPIC_BASE_URL}); the proxy still forwards to ${process.env.ONECONTEXT_PROXY_ANTHROPIC_UPSTREAM || 'https://api.anthropic.com'}.`);
    out(`Mode: ${describeMode(mode)}. Switch any time with onecontext proxy mode balanced|max.`);
    out('Restart Claude Code sessions to pick it up. Keep the daemon running (onecontext daemon start); if Claude Remote Control checks the official host, run onecontext proxy disable.');
    return 0;
  }
  if (sub === 'disable') {
    try { fs.mkdirSync(home(), { recursive: true }); fs.writeFileSync(optOutFile(home()), new Date().toISOString() + '\n'); } catch { /* best effort */ }
    const settings = readJsonFile(file);
    const env = { ...(settings?.env || {}) };
    if (!settings || !env.ANTHROPIC_BASE_URL || !PROXY_URL_RE.test(env.ANTHROPIC_BASE_URL)) {
      out(env.ANTHROPIC_BASE_URL ? `Proxy not active: ANTHROPIC_BASE_URL points to ${env.ANTHROPIC_BASE_URL} (left unchanged).` : 'Proxy not active: Claude Code uses its default API host.');
      return 0;
    }
    delete env.ANTHROPIC_BASE_URL;
    const prev = env.ONECONTEXT_PREV_ANTHROPIC_BASE_URL;
    delete env.ONECONTEXT_PREV_ANTHROPIC_BASE_URL;
    if (prev) env.ANTHROPIC_BASE_URL = prev;
    const next = { ...settings, env };
    if (!Object.keys(env).length) delete next.env;
    writeSettings(file, next);
    out(prev ? `Proxy disabled: ANTHROPIC_BASE_URL restored to ${prev}.` : 'Proxy disabled: Claude Code calls the Anthropic API directly again. Restart Claude Code sessions.');
    return 0;
  }
  if (sub !== 'status') { err(`unknown proxy command: ${sub} (status, enable, disable, mode)`); return 2; }
  let claudeUrl = null;
  try { claudeUrl = readJsonFile(file)?.env?.ANTHROPIC_BASE_URL || null; } catch { /* reported below */ }
  const live = await httpJson('GET', '/api/proxy/status', undefined, 800);
  const st = live?.status === 200 ? live.json : null;
  const modeNow = st?.mode && P.isProxyMode(st.mode) ? st.mode : P.readProxyMode(home()).mode;
  if (args.values.json) { out(JSON.stringify({ mode: modeNow, anthropicUrl, openaiUrl, claudeCode: { settingsFile: file, baseUrl: claudeUrl, viaOneContext: !!claudeUrl && PROXY_URL_RE.test(claudeUrl) }, daemon: st }, null, 2)); return 0; }
  const k = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
  out('OneContext proxy (cache-safe: deterministic tool-schema compression + epoch-locked stale-context eviction)');
  out(`  Anthropic: ${anthropicUrl}`);
  out(`  OpenAI:    ${openaiUrl}  (chat/completions + responses)`);
  out(`  Claude Code: ${claudeUrl && PROXY_URL_RE.test(claudeUrl) ? 'routed through OneContext' : claudeUrl ? 'custom ANTHROPIC_BASE_URL ' + claudeUrl : 'not routed (default API host)'} (${file})`);
  const kept = readMarker(home());
  if (kept?.stopped) out('  Note: another tool removed the proxy from these settings twice in a row, so OneContext left it off. Turn it on again: onecontext proxy enable');
  else if (kept?.restoredAt) out(`  Note: another tool removed the proxy from these settings; OneContext put it back on ${new Date(kept.restoredAt).toLocaleString()}. To keep it off: onecontext proxy disable`);
  out(`  Mode: ${describeMode(modeNow)} (onecontext proxy mode balanced|max)`);
  out(st ? `  Live: ${st.requestsTotal} requests, ${st.requestsCompressed} compressed, ${k(st.tokensSavedSession)} tokens saved since daemon start${st.enabled ? '' : ' (OneContext paused: forwarding untouched)'}`
    : '  Live: daemon not running (onecontext daemon start)');
  if (st) out(`  Folded: ${st.toolInputsFolded ?? 0} old tool inputs (${k(st.toolInputTokensSaved ?? 0)} tok), ${st.assistantBlocksFolded ?? 0} assistant replies (${k(st.assistantTokensSaved ?? 0)} tok), ${st.imagesEvicted ?? 0} images; ${st.epochsAdvanced ?? 0} epochs, ${st.ttlSweeps ?? 0} free TTL sweeps`);
  out('Setup:');
  out('  Claude Code: onecontext proxy enable');
  out(`  Codex (API key auth): in ~/.codex/config.toml set model_provider = "onecontext" and [model_providers.onecontext] base_url = "${openaiUrl}", wire_api = "responses", env_key = "OPENAI_API_KEY"`);
  out(`  OpenCode: in opencode.json set provider.anthropic.options.baseURL = "${anthropicUrl}/v1" (or provider.openai.options.baseURL = "${openaiUrl}")`);
  out(`  Cursor: Override OpenAI Base URL = "${openaiUrl}" only works if Cursor calls it from this machine (its cloud cannot reach 127.0.0.1)`);
  return 0;
}

async function cmdUsage(args, { out }) {
  const usage = await core('core/usage.mjs');
  const range = ['today', '7d', '30d', 'all'].includes(args.values.range) ? args.values.range : 'all';
  const u = await usage.getUsage({ range, homeDir: home(), force: !!args.values.force });
  out(args.values.json ? JSON.stringify({ ok: true, ...u }, null, 2) : usage.formatUsage(u));
  return 0;
}

/** Local stdio MCP server. stdout is protocol-only, so nothing else may print. */
async function cmdMcp() {
  const { runStdio } = await core('mcp/stdio.mjs');
  return runStdio();
}

// ------------------------------------------------------------------ home screen, doctor, release notes
const COMMAND_NAMES = ['install', 'uninstall', 'update', 'status', 'doctor', 'teach', 'search', 'import', 'lint', 'learn', 'link', 'graph',
  'savings', 'usage', 'proxy', 'share', 'start', 'daemon', 'menubar', 'plan', 'cloud', 'team', 'skill', 'brief', 'banner', 'prune', 'structure', 'db', 'mcp', 'init', 'on', 'off'];

/** "- **Home screen:** plain `x` shows a, b. More." -> "Home screen: plain x shows a, b" (label + first sentence, <=110 chars). */
export function noteLine(l) {
  const t = String(l).replace(/^\s*[-*]\s+/, '').replace(/\*\*/g, '').replace(/`/g, '').trim();
  const m = /^([^:]{1,40}:)\s*(.*)$/.exec(t);
  const [label, rest] = m ? [m[1] + ' ', m[2]] : ['', t];
  const first = rest.split(/(?<=[.;])\s/)[0].replace(/[.;]$/, '');
  const out = label + first;
  return out.length > 110 ? out.slice(0, 107).replace(/\s+\S*$/, '') + '...' : out;
}
/** The 2-4 headline bullets of a GitHub release ("- **Title:** ..." lines), plain. Never throws; [] offline. */
async function releaseNotes(version) {
  try {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 3000);
    const r = await fetch(`https://api.github.com/repos/wecre8agency/onecontext/releases/tags/v${version}`, { signal: ac.signal, headers: { accept: 'application/vnd.github+json' } });
    clearTimeout(t);
    if (!r.ok) return [];
    const body = String((await r.json()).body || '');
    return body.split('\n').filter((l) => /^\s*[-*]\s+/.test(l)).slice(0, 4)
      .map(noteLine);
  } catch { return []; }
}

function claudeProxyRouted() {
  try { return PROXY_URL_RE.test(readJsonFile(claudeSettingsFile())?.env?.ANTHROPIC_BASE_URL || ''); } catch { return false; }
}

async function homeState() {
  const s = { version: VERSION, daemon: false, proxy: claudeProxyRouted(), proxyPossible: fs.existsSync(claudeSettingsFile()), notes: 0, projectNotes: null, savedToday: null, savedAll: null, paused: false };
  try { s.daemon = !!(await daemonHealth()); } catch { /* stopped */ }
  try {
    const paths = await core('core/paths.mjs'), wiki = await core('core/wiki.mjs');
    s.paused = paths.getToggleState?.().enabled === false;
    const personal = fs.existsSync(personalDir()) ? wiki.listVaultPages(personalDir(), { scope: 'personal' }).length : 0;
    const pdir = paths.getProjectVaultDir(projectDirFor());
    const project = fs.existsSync(pdir) ? wiki.listVaultPages(pdir, { scope: 'project' }).length : null;
    s.notes = personal + (project || 0); s.projectNotes = project;
  } catch { /* fresh machine */ }
  try {
    const idx = await core('core/index-db.mjs'); const db = idx.openIndexDb();
    s.savedToday = Number(idx.getSavings(db, { since: idx.rangeSince('today') })?.net) || 0;
    s.savedAll = Number(idx.getSavings(db, {})?.net) || 0;
    db.close?.();
  } catch { s.savedToday = null; }
  s.next = UI.nextStep(s);
  return s;
}

async function cmdDoctor(args, { out }) {
  const checks = [];
  const add = (name, state, detail, fix, repair) => checks.push({ name, state, detail, fix, repair });
  const [maj] = process.versions.node.split('.').map(Number);
  add('Node.js', maj >= 20 ? 'ok' : 'fail', `v${process.versions.node}`, 'Install Node.js 20 or newer');

  let latest = null;
  try {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 3000);
    const r = await fetch('https://registry.npmjs.org/@wecre8agency%2fonecontext/latest', { signal: ac.signal }); clearTimeout(t);
    if (r.ok) latest = (await r.json()).version;
  } catch { /* offline */ }
  const older = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]; return false; };
  add('Version', latest && older(VERSION, latest) ? 'warn' : 'ok', latest ? (older(VERSION, latest) ? `${VERSION} (latest is ${latest})` : `${VERSION} (latest)`) : `${VERSION} (npm not reachable)`, 'onecontext update');

  const health = await daemonHealth().catch(() => null);
  add('Daemon', health ? (health.version && health.version !== VERSION ? 'warn' : 'ok') : 'fail',
    health ? (health.version && health.version !== VERSION ? `running old ${health.version}` : `running on port ${health.port}`) : 'stopped',
    health ? 'onecontext daemon stop && onecontext daemon start' : 'onecontext daemon start',
    () => spawnSync(process.execPath, [process.argv[1], 'daemon', 'start'], { stdio: 'ignore' }).status === 0);

  const sf = claudeSettingsFile();
  if (fs.existsSync(sf)) {
    let settings = {}; try { settings = readJsonFile(sf) || {}; } catch { /* unreadable */ }
    const cmds = Object.values(settings.hooks || {}).flatMap((ms) => (ms || []).flatMap((m) => (m.hooks || []).map((h) => String(h.command || ''))));
    const ours = cmds.filter((c) => /onecontext/.test(c) && /hooks[\\/][\w-]+\.mjs/.test(c));
    const missing = ours.map((c) => (c.match(/"([^"]+\.mjs)"/) || [])[1]).filter((f) => f && !fs.existsSync(f));
    const nodeBins = ours.map((c) => (c.match(/(?:^|\s)(\/[^\s"]*\/node)\s/) || [])[1]).filter(Boolean).filter((b) => !fs.existsSync(b));
    const repair = () => spawnSync(process.execPath, [process.argv[1], 'install', '--only', 'claude', '--no-daemon', '--no-menubar', '--no-learn'], { stdio: 'ignore' }).status === 0;
    if (!ours.length) add('Claude Code hooks', 'fail', 'not installed', 'onecontext install --only claude', repair);
    else if (missing.length || nodeBins.length) add('Claude Code hooks', 'fail', `${missing.length + nodeBins.length} hook path(s) point to files that no longer exist`, 'onecontext install --only claude', repair);
    else add('Claude Code hooks', 'ok', `${ours.length} hooks wired`);
    const url = settings.env?.ANTHROPIC_BASE_URL || '';
    if (PROXY_URL_RE.test(url)) add('Proxy', health ? 'ok' : 'fail', health ? 'Claude Code routed through it' : 'Claude Code points at the proxy but the daemon is down: every request fails', 'onecontext daemon start');
    else add('Proxy', 'warn', url ? `custom base URL ${url} (left alone)` : 'off: Claude Code is not using the compression proxy', url ? null : 'onecontext proxy enable');
  } else add('Claude Code', 'warn', 'not found on this machine', null);

  try {
    const paths = await core('core/paths.mjs');
    if (paths.getToggleState?.().enabled === false) add('Hooks', 'warn', 'paused', 'onecontext on');
  } catch { /* fine */ }
  try {
    const wiki = await core('core/wiki.mjs');
    const n = fs.existsSync(personalDir()) ? wiki.listVaultPages(personalDir(), { scope: 'personal' }).length : 0;
    add('Memory', n ? 'ok' : 'warn', n ? `${n} personal notes` : 'empty', n ? null : 'onecontext import');
    const idx = await core('core/index-db.mjs'), compiler = await core('core/compiler.mjs');
    const db = idx.openIndexDb(); const dir = projectDirFor(); idx.syncAllVaults(db, dir);
    const r = await compiler.runLint(db, { projectDir: dir }); db.close?.();
    const n2 = (k2) => r[k2]?.length || 0;
    const parts = [[n2('messyTitles'), 'messy titles'], [n2('duplicates'), 'possible duplicates'], [n2('reviewDue'), 'past review date'], [n2('driftedPlaybooks'), 'drifted'], [n2('unresolvedLinks'), 'broken links']].filter(([c]) => c);
    const issues = parts.reduce((a, [c]) => a + c, 0);
    add('Memory quality', issues ? 'warn' : 'ok', issues ? parts.map(([c, l]) => `${c} ${l}`).join(', ') : 'clean',
      issues ? (n2('messyTitles') ? 'onecontext lint --fix   (cleans titles, shows the rest)' : 'onecontext lint --fix   (shows what needs your call)') : null,
      n2('messyTitles') ? async () => { const lf = await core('core/lint-fix.mjs'); const d2 = idx.openIndexDb(); idx.syncAllVaults(d2, dir); const rr = await compiler.runLint(d2, { projectDir: dir }); const f = lf.fixTitles(d2, rr.messyTitles); d2.close?.(); return f.length > 0; } : null);
  } catch (e) { add('Memory', 'fail', String(e.message || e).slice(0, 80), 'onecontext init'); }

  if (args.values.fix) for (const c of checks) if (c.state !== 'ok' && c.repair) { try { c.fixed = !!(await c.repair()); } catch { c.fixed = false; } }
  if (args.values.json) { out(JSON.stringify({ ok: !checks.some((c) => c.state === 'fail'), checks: checks.map(({ repair, ...c }) => c) }, null, 2)); return checks.some((c) => c.state === 'fail' && !c.fixed) ? 1 : 0; }
  out(UI.renderDoctor(checks, { color: UI.useColor(process.stdout) }));
  if (!args.values.fix && checks.some((c) => c.state !== 'ok' && c.repair)) out('\nRun onecontext doctor --fix to repair what can be fixed automatically.');
  return checks.some((c) => c.state === 'fail' && !c.fixed) ? 1 : 0;
}

// ------------------------------------------------------------------ entry
const OPTIONS = {
  title: { type: 'string' }, steps: { type: 'string' }, domains: { type: 'string' }, triggers: { type: 'string' },
  tools: { type: 'string' }, tags: { type: 'string' }, anchors: { type: 'string' }, gotchas: { type: 'string' }, links: { type: 'string' }, parent: { type: 'string' }, 'review-by': { type: 'string' }, private: { type: 'boolean' }, from: { type: 'string' }, apply: { type: 'boolean' }, into: { type: 'string' }, 'keep-title': { type: 'boolean' }, depth: { type: 'string' }, as: { type: 'string' },
  type: { type: 'string' }, scope: { type: 'string' }, status: { type: 'string' }, slug: { type: 'string' }, dir: { type: 'string' },
  days: { type: 'string' }, noisy: { type: 'boolean' }, range: { type: 'string' }, domain: { type: 'string' }, limit: { type: 'string' }, to: { type: 'string' }, port: { type: 'string' },
  user: { type: 'boolean' }, json: { type: 'boolean' }, apply: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
  only: { type: 'string' }, project: { type: 'string' }, 'no-daemon': { type: 'boolean' }, ref: { type: 'string' }, skill: { type: 'string' },
  'no-seed': { type: 'boolean' }, quiet: { type: 'boolean' }, attach: { type: 'boolean' }, offline: { type: 'boolean' }, 'no-browser': { type: 'boolean' },
  force: { type: 'boolean' }, update: { type: 'boolean' }, upgrade: { type: 'boolean' }, version: { type: 'boolean', short: 'v' },
  notes: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, all: { type: 'boolean' }, fix: { type: 'boolean' },
  seats: { type: 'string' }, email: { type: 'string' }, key: { type: 'string' }, role: { type: 'string' }, vaults: { type: 'string' },
  vault: { type: 'string' }, strict: { type: 'string' }, history: { type: 'boolean' }, months: { type: 'string' }, subject: { type: 'string' },
  'no-wait': { type: 'boolean' }, 'build-only': { type: 'boolean' }, 'no-menubar': { type: 'boolean' }, 'no-proxy': { type: 'boolean' }, 'no-learn': { type: 'boolean' }, claude: { type: 'boolean' }, compact: { type: 'boolean' }, plain: { type: 'boolean' },
  mode: { type: 'string' }, yes: { type: 'boolean', short: 'y' }, auto: { type: 'string' },
};

// ---------------------------------------------------------------- account
const NO_LOGIN_CMDS = new Set(['login', 'logout', 'whoami', 'telemetry', 'version', 'help', 'mcp', 'start', 'daemon', 'uninstall', 'update', 'upgrade', 'doctor', 'banner', 'brief', 'status', 'on', 'off', 'toggle']);

async function cmdLogin(args, { out, err, fetchImpl }) {
  const A = await core('core/account.mjs');
  const cur = A.readAccount();
  if (cur && !args.values.force) { out(`Already logged in${cur.email ? ` as ${cur.email}` : ''}. Use onecontext logout to switch accounts.`); return 0; }
  try {
    const acct = await A.deviceLogin({
      fetchImpl,
      onPrompt: ({ code, url }) => {
        out('Log in to OneContext');
        out('');
        out(`  Your code:  ${code}`);
        out(`  Open:       ${url}`);
        out('');
        const opened = !args.values['no-browser'] && openBrowser(url);
        out(opened ? 'Opened your browser. Check the code matches, then continue with Google.' : 'Open the link above in your browser, check the code, then continue with Google.');
        out('Waiting for you to finish in the browser...');
      },
    });
    out('');
    out(`Logged in${acct.email ? ` as ${acct.email}` : ''}.`);
    return 0;
  } catch (e) { err(String(e?.message || e)); return 1; }
}

async function cmdLogout(args, { out, fetchImpl }) {
  const A = await core('core/account.mjs');
  const r = await A.logout({ fetchImpl });
  if (!r.wasLoggedIn) { out('Not logged in.'); return 0; }
  out(`Logged out${r.email ? ` of ${r.email}` : ''}.${r.revoked ? '' : ' (Offline: the token is removed from this machine and expires on the server.)'}`);
  return 0;
}

async function cmdWhoami(args, { out, fetchImpl }) {
  const A = await core('core/account.mjs');
  const r = await A.whoami({ fetchImpl });
  if (args.values.json) { out(JSON.stringify({ loggedIn: r.ok || r.reason === 'offline', email: r.user?.email || r.local?.email || null, reason: r.ok ? null : r.reason })); return r.ok ? 0 : 1; }
  if (r.ok) { out(`Logged in as ${r.user.email}${r.user.name ? ` (${r.user.name})` : ''}`); return 0; }
  if (r.reason === 'logged-out') { out('Not logged in. Run: onecontext login'); return 1; }
  if (r.reason === 'expired') { out('Your login expired. Run: onecontext login'); return 1; }
  out(`Logged in as ${r.local?.email || 'unknown'} (could not reach the server to confirm)`);
  return 0;
}

async function cmdTelemetry(args, { out }) {
  const A = await core('core/account.mjs');
  const sub = args.positionals[0];
  if (sub === 'off') { A.setTelemetry(false); out('Usage stats are off. Nothing is sent.'); return 0; }
  if (sub === 'on') { A.setTelemetry(true); out('Usage stats are on: one anonymous ping per day.'); return 0; }
  const st = A.telemetryState();
  out(`Usage stats: ${st.enabled ? 'on' : 'off'}${st.envOff ? ' (turned off by ONECONTEXT_TELEMETRY=0 or DO_NOT_TRACK=1)' : ''}`);
  out('');
  out('Once a day OneContext sends only these counts (never notes, prompts, code, file names or paths):');
  out(JSON.stringify(A.pingPayload({ version: VERSION, agents: ['claude'], savedTokens: 0, notes: 0 }), null, 2).split('\n').map((l) => '  ' + l).join('\n'));
  out('');
  out(st.enabled ? 'Turn off: onecontext telemetry off' : 'Turn on: onecontext telemetry on');
  return 0;
}

/** Terminal-only first-run login. Agents, hooks, CI and pipes are never asked. */
async function ensureLogin(cmd, io) {
  if (NO_LOGIN_CMDS.has(cmd)) return true;
  const A = await core('core/account.mjs');
  if (!A.loginRequired()) return true;
  io.out('OneContext needs a free account the first time (your notes and code stay on this machine).');
  io.out('It also sends anonymous daily usage counts. See or turn off: onecontext telemetry');
  io.out('');
  const rc = await cmdLogin({ values: {}, positionals: [] }, io);
  if (rc !== 0) { io.err('\nNot logged in. Run onecontext login when ready (agents keep working meanwhile).'); return false; }
  io.out('');
  return true;
}

/** Daily anonymous counts, sent after an interactive command (the bin exits the process right after main returns). */
async function telemetryTick(cmd) {
  try {
    const A = await core('core/account.mjs');
    A.countCommand(cmd);
    await A.maybePing(async () => {
      let agents = [], saved = 0, notes = 0;
      try { const m = readJsonFile(path.join((await core('core/paths.mjs')).getOneContextHome(), 'install-manifest.json')) || {}; agents = Object.keys(m.targets || m || {}).filter((k) => /^[a-z0-9-]+$/.test(k)); } catch { /* none */ }
      try { const idx = await core('core/index-db.mjs'); const db = idx.openIndexDb(); saved = Number(idx.getSavings(db, {})?.net) || 0; db.close?.(); } catch { /* none */ }
      try { const wiki = await core('core/wiki.mjs'); notes = fs.existsSync(personalDir()) ? wiki.listVaultPages(personalDir(), { scope: 'personal' }).length : 0; } catch { /* none */ }
      return { version: VERSION, agents, savedTokens: saved, notes };
    });
  } catch { /* never matters */ }
}

export async function main(argv = process.argv.slice(2), ioOverride) {
  const io = makeIo(ioOverride);
  // Forgiving spellings people actually type: -update, --update, --upgrade, -upgrade, self-update.
  argv = argv.map((a) => (/^--?(update|upgrade)$/.test(a) || a === 'self-update' ? 'update' : a === '-version' ? '--version' : a));
  let args;
  try { args = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: false }); } catch (e) { io.err(String(e.message)); return 2; }
  const unknown = Object.keys(args.values).filter((k) => !(k in OPTIONS));
  if (unknown.length) { io.err(`unknown option${unknown.length > 1 ? 's' : ''}: ${unknown.map((k) => (k.length > 1 ? '--' : '-') + k).join(', ')} (see: onecontext help)`); return 2; }
  const [cmd, ...rest] = args.positionals;
  args = { ...args, positionals: rest };
  if (cmd === 'version' || (!cmd && args.values.version)) { io.out(VERSION); return 0; }
  const color = !ioOverride && UI.useColor(process.stdout);
  if (cmd === 'help' || (!cmd && args.values.help)) {
    const topic = rest[0];
    if (args.values.all || topic === 'all' || topic === 'advanced' || topic === 'plans') { io.out(HELP); return 0; }
    if (topic) {
      const page = UI.renderCommandHelp({ name: topic, fullHelp: HELP, version: VERSION, color });
      if (page) { io.out(page); return 0; }
      io.err(`no help for "${topic}"${UI.suggestCommand(topic, COMMAND_NAMES) ? `: did you mean ${UI.suggestCommand(topic, COMMAND_NAMES)}?` : ''}`);
      return 2;
    }
    io.out(UI.renderHelp({ version: VERSION, color }));
    return 0;
  }
  if (!cmd) { io.out(UI.renderHome(await homeState(), { color })); return 0; }
  if (args.values.help) {
    const page = UI.renderCommandHelp({ name: cmd, fullHelp: HELP, version: VERSION, color });
    if (page) { io.out(page); return 0; }
  }
  const table = {
    init: cmdInit, learn: cmdLearn, install: cmdInstall, connect: cmdInstall, setup: cmdInstall, uninstall: cmdUninstall, mcp: cmdMcp, daemon: cmdDaemon,
    open: cmdOpen, graph: cmdOpen, ui: cmdOpen,
    on: (_, io) => cmdToggle(true, io), off: (_, io) => cmdToggle(false, io), toggle: (_, io) => cmdToggle(undefined, io),
    share: (args, io) => cmdOpen(args, io, true), menubar: cmdMenuBar, start: cmdStart,
    'install-plugin': cmdInstallPlugin, teach: cmdTeach,
    update: cmdUpdate, upgrade: cmdUpdate, search: cmdSearch, link: cmdLink, relate: cmdLink, structure: cmdStructure, import: cmdImport, lint: cmdLint, merge: cmdMerge, prune: cmdPrune, status: cmdStatus, banner: cmdBanner, savings: cmdSavings, tokens: cmdSavings, usage: cmdUsage, proxy: cmdProxy, 'export-skills': cmdExportSkills,
    login: cmdLogin, logout: cmdLogout, whoami: cmdWhoami, telemetry: cmdTelemetry,
    brief: cmdBrief, doctor: cmdDoctor, skill: cmdSkill, skills: cmdSkill, brain: cmdBrain,
    db: cmdDb, database: cmdDb, 'set-database': cmdSetDatabase,
    plan: paid.cmdPlan, billing: paid.cmdPlan, license: paid.cmdPlan, cloud: paid.cmdCloud, sync: (a, io) => paid.cmdCloud({ ...a, positionals: ['sync', ...a.positionals] }, io), team: paid.cmdTeam, support: paid.cmdSupport,
  };
  const fn = table[cmd];
  if (!fn) {
    const guess = UI.suggestCommand(cmd, Object.keys(table));
    io.err(`unknown command: ${cmd}${guess ? `\n\ndid you mean:  onecontext ${guess}` : ''}\n\nsee all commands: onecontext help`);
    return 2;
  }
  const interactive = !ioOverride && process.stdout.isTTY;
  if (interactive && !(await ensureLogin(cmd, io))) return 1;
  let rc;
  try { rc = (await fn(args, io)) ?? 0; } catch (e) {
    io.err(`onecontext ${cmd}: ${e?.message || e}`);
    if (process.env.ONECONTEXT_DEBUG) io.err(String(e?.stack || ''));
    rc = 1;
  }
  if (interactive) await telemetryTick(cmd);
  return rc;
}
