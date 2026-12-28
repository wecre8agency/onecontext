// OneContext hook runtime: tiny, dependency-free, never throws, always exits 0.
// Static imports are Node built-ins only; core modules are loaded lazily so a
// missing/broken core can never break Claude Code.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const DEFAULT_PORT = 41973;
export const CTX_LIMIT = 9500;

// ---------------------------------------------------------------- paths
export function memHome() {
  return process.env.ONECONTEXT_HOME || path.join(os.homedir(), '.onecontext');
}
export function personalVault() {
  return path.join(memHome(), 'personal');
}
/** Nearest ancestor of `cwd` that contains a `.onecontext` vault (or null). */
export function findProjectDir(cwd) {
  const start = path.resolve(process.env.ONECONTEXT_PROJECT_DIR || cwd || process.cwd());
  let dir = start;
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, '.onecontext', 'wiki'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return process.env.ONECONTEXT_PROJECT_DIR ? start : null;
}
/** How an agent runs the CLI here: `onecontext` when it is on PATH, else this install's bin. */
export function cliCommand() {
  const names = process.platform === 'win32' ? ['onecontext.cmd', 'onecontext.exe', 'onecontext'] : ['onecontext'];
  for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    if (names.some((n) => fs.existsSync(path.join(dir, n)))) return 'onecontext';
  }
  return `node "${path.join(ROOT, 'bin', 'onecontext.mjs')}"`;
}
/** Registered projects above a project, nearest first (src/core/paths.mjs projectFamily, built-ins only). */
function parentProjects(dir) {
  let rows = [];
  try { rows = JSON.parse(fs.readFileSync(path.join(memHome(), 'projects.json'), 'utf8')); } catch { return []; }
  const out = [], me = rows.find((p) => p.rootPath === dir);
  for (let p = rows.find((r) => r.id === me?.parentId); p && p !== me && !out.includes(p); p = rows.find((r) => r.id === p.parentId)) out.push(p);
  return out;
}
export function vaultsFor(cwd) {
  const out = [];
  const pd = findProjectDir(cwd);
  if (pd) out.push({ scope: 'project', dir: path.join(pd, '.onecontext'), projectDir: pd });
  out.push({ scope: 'personal', dir: personalVault(), projectDir: null });
  // The projects this one belongs to (company folder, monorepo root): their notes apply here too.
  if (pd) for (const p of parentProjects(pd)) out.push({ scope: 'parent', dir: path.join(p.rootPath, '.onecontext'), projectDir: null, name: p.name, projectId: p.id });
  // Shared team vaults synced by OneContext Cloud (Team plan): recalled like personal memory.
  try {
    const c = JSON.parse(fs.readFileSync(path.join(memHome(), 'cloud.json'), 'utf8'));
    for (const t of c.teamVaults || []) {
      if (t && /^[A-Za-z0-9._-]+$/.test(t.dirName || '')) out.push({ scope: 'team', dir: path.join(memHome(), 'teams', t.dirName), projectDir: null, name: t.name, projectId: t.id });
    }
  } catch { /* no cloud */ }
  return out.filter((v) => fs.existsSync(v.dir));
}

// ---------------------------------------------------------------- io
export function readStdin(timeoutMs = 700) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    const chunks = [];
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const t = setTimeout(finish, timeoutMs);
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => { clearTimeout(t); finish(); });
    process.stdin.on('error', () => { clearTimeout(t); finish(); });
  });
}

export function writeOut(text) {
  if (!text) return;
  try {
    fs.writeSync(1, text);
  } catch {
    try { process.stdout.write(text); } catch { /* ignore */ }
  }
}

export function clip(s, n) {
  s = String(s ?? '');
  return s.length <= n ? s : s.slice(0, Math.max(0, n - 1)).trimEnd() + '…';
}

function logError(name, err) {
  try {
    const file = path.join(memHome(), 'hook-errors.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file) && fs.statSync(file).size > 200_000) fs.truncateSync(file, 0);
    fs.appendFileSync(file, `${new Date().toISOString()} ${name} ${String(err?.stack || err).slice(0, 600)}\n`);
  } catch { /* ignore */ }
}

/**
 * Run a hook. handler(input, ctx) may return:
 *   - undefined/null      -> no output
 *   - string              -> written verbatim (plain-text stdout hooks)
 *   - object              -> JSON.stringify'd
 * Never throws; always exits 0 within the budget.
 */
/**
 * This session sends its API calls through the daemon, and the next call comes right after this hook: when the daemon
 * is gone (a crash, a reboot, an upgrade), start it first. Also while OneContext is paused: the proxy still forwards.
 */
async function keepApiReachable(left) {
  if (!(await reviveDaemon())) return;
  while (left() > 300) { if (await daemonUp()) return; await new Promise((r) => setTimeout(r, 60)); }
}
/** Start the daemon when an AI tool on this machine needs its proxy and it is gone. True when it was started. */
export async function reviveDaemon() {
  const m = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/proxy\/(?:anthropic|openai)\b/.exec(process.env.ANTHROPIC_BASE_URL || process.env.OPENAI_BASE_URL || '');
  if (!(m && Number(m[1]) === daemonPort()) && !(await loadCore('core/proxy-wiring.mjs'))?.proxyInUse?.(memHome())) return false;
  return !(await daemonUp()) && autostartDaemon();
}
// Hooks right before an API call, in every tool that has hooks (Codex uses the same files as Claude Code).
const BEFORE_API_CALL = new Set(['session-start', 'user-prompt-submit', 'post-tool-use', 'post-tool-failure', 'cursor-hook', 'gemini-hook', 'antigravity-hook']);

export async function runHook(name, handler, { budgetMs = 2500, fallback } = {}) {
  const started = Date.now();
  const deadline = started + budgetMs;
  let responded = false;
  const failOpen = () => { if (!responded && fallback) writeOut(JSON.stringify(fallback)); };
  const watchdog = setTimeout(() => { failOpen(); process.exit(0); }, budgetMs + 150);
  watchdog.unref?.();
  try {
    if (BEFORE_API_CALL.has(name)) await keepApiReachable(() => deadline - Date.now());
    const toggle = await loadCore('core/toggle.mjs');
    if (toggle?.getToggleState().paused) {
      failOpen();
      process.exit(0);
    }
    const raw = await readStdin(Math.min(700, Math.max(100, budgetMs / 3)));
    let input = {};
    try { input = raw.trim() ? JSON.parse(raw) : {}; } catch { input = {}; }
    // Harnesses always send an object; `null`, arrays or scalars must degrade to an empty payload, not a TypeError.
    if (!input || typeof input !== 'object' || Array.isArray(input)) input = {};
    const ctx = { name, started, deadline, left: () => deadline - Date.now() };
    const result = await handler(input, ctx);
    if (typeof result === 'string') writeOut(result);
    else if (result && typeof result === 'object') writeOut(JSON.stringify(result));
    responded = true;
    await meterInjected(name, input, result);
  } catch (err) {
    failOpen();
    logError(name, err);
  }
  clearTimeout(watchdog);
  process.exit(0);
}

/**
 * Token meter, "spent" side: every hook that injects context into the model records its real byte size,
 * so the savings meter can show what OneContext added next to what its firewall trimmed. Never blocks.
 */
async function meterInjected(name, input, result) {
  try {
    const text = result?.hookSpecificOutput?.additionalContext;
    if (!text || typeof text !== 'string' || process.env.ONECONTEXT_METER === '0') return;
    await enqueue({
      type: 'context_injected', sessionId: input.session_id || null, projectDir: findProjectDir(input.cwd || process.cwd()),
      bytesIn: 0, bytesOut: Buffer.byteLength(text), estTokensSaved: 0,
      detail: { hook: name, sessionId: input.session_id || null, agentId: input.agent_id || null },
    }, { timeoutMs: 150 });
  } catch { /* metering never affects the hook */ }
}

// ---------------------------------------------------------------- lazy core
const coreCache = new Map();
export async function loadCore(rel) {
  if (coreCache.has(rel)) return coreCache.get(rel);
  let mod = null;
  try {
    const file = path.join(ROOT, 'src', rel);
    if (fs.existsSync(file)) mod = await import(pathToFileURL(file).href);
  } catch (err) { logError(`load:${rel}`, err); }
  coreCache.set(rel, mod);
  return mod;
}

// ---------------------------------------------------------------- redaction
const FALLBACK_RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED:private-key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[REDACTED:jwt]'],
  [/\b(?:sk-ant-|sk-|ghp_|gho_|ghs_|github_pat_|xox[abprs]-|AKIA|ASIA|sk_live_|rk_live_|pk_live_)[A-Za-z0-9_\-]{10,}/g, '[REDACTED:api-key]'],
  [/\bBearer\s+[A-Za-z0-9._~+\/=-]{12,}/gi, 'Bearer [REDACTED:token]'],
  [/^(\s*(?:Set-)?Cookie:).*$/gim, '$1 [REDACTED:cookie]'],
  [/\b(password|passwd|pwd|secret|api[_-]?key|token)\s*[=:]\s*["']?[^\s"'&]{4,}/gi, '$1=[REDACTED]'],
  [/([?&](?:token|access_token|auth|key|code|sig|signature|session)=)[^&\s#]+/gi, '$1[REDACTED]'],
  [/\b(?:otp|code|pin|verification|verify|passcode)\b([^\n]{0,24}?)\b\d{4,8}\b/gi, (m) => m.replace(/\b\d{4,8}\b/g, '[REDACTED:otp]')],
  [/\b\d{4,8}\b(?=[^\n]{0,24}\b(?:otp|code|pin|passcode)\b)/gi, '[REDACTED:otp]'],
];
function simpleRedact(text) {
  let count = 0;
  let s = String(text ?? '');
  for (const [re, rep] of FALLBACK_RULES) {
    s = s.replace(re, (...a) => {
      count++;
      if (typeof rep === 'function') return rep(...a);
      // expand $1 style templates manually
      return rep.replace(/\$(\d)/g, (_, i) => (typeof a[Number(i)] === 'string' ? a[Number(i)] : ''));
    });
  }
  return { text: s, redactedCount: count };
}

/** Redact free text using core redactor when available, inline rules otherwise. */
export async function redact(text) {
  const mod = await loadCore('core/redactor.mjs');
  try {
    if (mod?.redactText) {
      const r = mod.redactText(String(text ?? ''));
      return { text: r.text, redactedCount: r.redactedCount || 0 };
    }
  } catch { /* fall through */ }
  return simpleRedact(text);
}
export async function redactDeep(value) {
  const mod = await loadCore('core/redactor.mjs');
  try {
    if (mod?.redactObject) {
      const r = mod.redactObject(value);
      return { value: r.value, redactedCount: r.redactedCount || 0 };
    }
  } catch { /* fall through */ }
  let count = 0;
  const walk = (v) => {
    if (typeof v === 'string') { const r = simpleRedact(v); count += r.redactedCount; return r.text; }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value), redactedCount: count };
}

// ---------------------------------------------------------------- daemon
export function daemonPort() {
  if (Number(process.env.ONECONTEXT_PORT) > 0) return Number(process.env.ONECONTEXT_PORT);
  try {
    const j = JSON.parse(fs.readFileSync(path.join(memHome(), 'daemon.json'), 'utf8'));
    if (j?.port) return Number(j.port);
  } catch { /* ignore */ }
  return DEFAULT_PORT;
}

/** HTTP to the local daemon. Resolves { status, json } or null on any failure. */
export function daemonRequest(method, urlPath, body, timeoutMs = 400) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    try {
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const req = http.request({
        host: '127.0.0.1', port: daemonPort(), method, path: urlPath, agent: false,
        headers: payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {},
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
          done({ status: res.statusCode, json });
        });
        res.on('error', () => done(null));
      });
      req.setTimeout(timeoutMs, () => { req.destroy(); done(null); });
      req.on('error', () => done(null));
      if (payload) req.write(payload);
      req.end();
      setTimeout(() => { try { req.destroy(); } catch { /* ignore */ } done(null); }, timeoutMs + 50).unref?.();
    } catch { done(null); }
  });
}

export async function daemonUp() {
  const r = await daemonRequest('GET', '/api/health', undefined, 250);
  return !!(r && r.status === 200 && r.json?.ok);
}

/** Start the daemon detached (best effort, never blocks). */
export function autostartDaemon() {
  if (process.env.ONECONTEXT_AUTOSTART === '0' || process.env.ONECONTEXT_NO_AUTOSTART === '1') return false;
  try {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'onecontext.mjs'), 'daemon', 'run', '--quiet'], {
      detached: true, stdio: 'ignore', env: process.env, cwd: ROOT,
    });
    child.unref();
    return true;
  } catch { return false; }
}

// ---------------------------------------------------------------- events
/**
 * Redact + enqueue a background event. Daemon first (async drain), durable
 * queue.jsonl fallback. Never throws.
 */
export async function enqueue(event, { timeoutMs = 350 } = {}) {
  try {
    const { value } = await redactDeep({ id: crypto.randomUUID(), ts: new Date().toISOString(), ...event });
    const r = await daemonRequest('POST', '/api/ingest/event', value, timeoutMs);
    if (r && r.status >= 200 && r.status < 300) return 'daemon';
    const q = await loadCore('daemon/queue.mjs');
    if (q?.enqueueEvent) { q.enqueueEvent(value); return 'queue'; }
    fs.mkdirSync(memHome(), { recursive: true });
    fs.appendFileSync(path.join(memHome(), 'queue.jsonl'), JSON.stringify(value) + '\n');
    return 'file';
  } catch (err) { logError('enqueue', err); return null; }
}

// ---------------------------------------------------------------- session state
function stateFile(sessionId) {
  const safe = String(sessionId || 'nosession').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'nosession';
  return path.join(memHome(), 'sessions', `${safe}.json`);
}
export function readState(sessionId) {
  try { return JSON.parse(fs.readFileSync(stateFile(sessionId), 'utf8')); } catch { return { injected: [], failures: [], active: {} }; }
}
export function writeState(sessionId, state) {
  try {
    const file = stateFile(sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------- vault scan (self-contained)
function unquote(v) {
  v = v.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  return v;
}
/** Minimal YAML subset: scalars, `- item` lists, inline [a, b], [] and {}. */
export function parseFrontmatter(raw) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!m) return { fm: {}, body: raw };
  const fm = {};
  let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const li = /^\s+-\s+(.*)$/.exec(line);
    if (li && key) { if (!Array.isArray(fm[key])) fm[key] = []; fm[key].push(unquote(li[1])); continue; }
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    key = kv[1];
    const val = kv[2].trim();
    if (val === '') fm[key] = [];
    else if (val === '[]') fm[key] = [];
    else if (val === '{}') fm[key] = {};
    else if (val.startsWith('[') && val.endsWith(']')) fm[key] = val.slice(1, -1).split(',').map((s) => unquote(s)).filter(Boolean);
    else fm[key] = val === 'null' ? null : unquote(val);
  }
  return { fm, body: raw.slice(m[0].length) };
}
const arr = (v) => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : []);

export function scanVaults(cwd, { types = ['playbooks', 'knowledge'] } = {}) {
  const pages = [], own = new Set();
  for (const v of vaultsFor(cwd)) {
    for (const t of types) {
      const dir = path.join(v.dir, 'wiki', t);
      let files = [];
      try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && !/\.conflict-[^/]+\.md$/i.test(f)); } catch { continue; }
      for (const f of files) {
        try {
          const filePath = path.join(dir, f);
          const raw = fs.readFileSync(filePath, 'utf8');
          const { fm, body } = parseFrontmatter(raw);
          const slug = fm.slug || f.replace(/\.md$/, '');
          // The nearest page wins: a parent's "Dev runbook" or repo snapshot never stands in for this project's.
          if (v.scope === 'project') own.add(slug);
          else if (v.scope === 'parent' && (own.has(slug) || arr(fm.tags).some((t) => t === 'repo-snapshot' || t === 'starter'))) continue;
          pages.push({
            id: fm.id || `${v.scope}:${t === 'playbooks' ? 'playbook' : 'knowledge'}:${slug}`,
            slug, title: fm.title || slug,
            type: fm.type || (t === 'playbooks' ? 'playbook' : 'knowledge'),
            scope: fm.scope || v.scope, status: fm.status || 'draft',
            triggers: arr(fm.triggers), domains: arr(fm.domains).map((d) => d.toLowerCase()),
            tools: arr(fm.tools), tags: arr(fm.tags), anchors: arr(fm.anchors),
            verifiedAt: fm.last_verified_at || fm.updated_at || null, parent: fm.parent || '', review_by: fm.review_by || '',
            body, filePath, vaultDir: v.dir, ...(v.scope === 'parent' ? { inherited: true } : {}),
          });
        } catch { /* skip bad file */ }
      }
    }
  }
  return pages;
}

const STOP = new Set('the and for with that this from have has into when how what where can you your are was were not but out all any use using need want get got set make run its about then than them they will would could should just like some more also here there their over under after before while does did'.split(' '));
export function tokens(text) {
  return String(text || '').toLowerCase().split(/[^a-z0-9_.@-]+/).map((w) => w.replace(/^[.-]+|[.-]+$/g, '')).filter((w) => w.length > 2 && !STOP.has(w));
}

/** Notes that are often recalled but never followed drift down; notes that get used hold their place. */
function weighByUse(hits) {
  try {
    const f = path.join(process.env.ONECONTEXT_HOME || path.join(os.homedir(), '.onecontext'), 'note-usage.json');
    const notes = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')).notes || {} : {};
    for (const h of hits) {
      const u = notes[h.id];
      if (!u) continue;
      h.used = Number(u.used) || 0;
      const r = Number(u.recalled) || 0, rate = r ? h.used / r : 0;
      if (r >= 6) h.score *= rate >= 1 / 6 ? Math.min(1.15, 1 + rate * 0.15) : Math.max(0.6, 1 - (1 / 6 - rate) * 2.4);
    }
  } catch { /* ranking unchanged */ }
}

/** Score pages against free text (+ optional domains/tool). Pure FS fallback. */
export function scorePages(pages, { text = '', domains = [], tool = '' }) {
  const lower = String(text).toLowerCase();
  const words = new Set(tokens(text));
  const toolL = String(tool || '').toLowerCase();
  const out = [];
  for (const p of pages) {
    let score = 0;
    const why = [];
    for (const d of p.domains) {
      if (domains.some((h) => h === d || h.endsWith('.' + d) || d.endsWith('.' + h)) || (d && lower.includes(d))) { score += 8; why.push(d); }
    }
    for (const t of p.triggers) {
      const tl = t.toLowerCase();
      if (tl && (tl.includes(' ') ? lower.includes(tl) : words.has(tl))) { score += 6; why.push(t); continue; }
      const tw = tokens(tl);
      if (tw.length && tw.every((w) => words.has(w))) { score += 4; why.push(t); }
    }
    if (toolL && p.tools.some((t) => toolL.includes(t.toLowerCase()) || t.toLowerCase().includes(toolL))) score += 2;
    let tOverlap = 0;
    for (const w of tokens(p.title)) if (words.has(w)) tOverlap++;
    score += tOverlap * 1.5;
    for (const tg of p.tags) if (words.has(tg.toLowerCase())) score += 1;
    if (p.type === 'playbook') score += score > 0 ? 0.5 : 0;
    if (p.inherited) score -= 0.5;             // on a tie, this project's own note goes first
    if (score > 0) out.push({ ...p, score, why });
  }
  weighByUse(out);
  out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return out;
}

/** Pull the "Verified Steps" (or first lines) of a page body, compact. */
export function stepsOf(body, max = 6, lineMax = 200) {
  const m = /^#{1,4}\s*(?:Verified\s+)?Steps[^\n]*\n([\s\S]*?)(?=^#{1,4}\s|\s*$(?![\s\S]))/im.exec(body);
  const src = m ? m[1] : body.replace(/^#.*$/gm, '');
  return src.split('\n').map((l) => l.trim()).filter((l) => /^(\d+[.)]|[-*])\s+/.test(l) || (!m && l)).slice(0, max).map((l) => clip(l.replace(/^[-*]\s+/, '- '), lineMax));
}

/** Extract the hostnames mentioned in free text / JSON. */
export function hostsIn(text) {
  const hosts = new Set();
  const s = String(text || '');
  for (const m of s.matchAll(/\b(?:https?|wss?):\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?/gi)) hosts.add(m[1].toLowerCase());
  return [...hosts];
}

/**
 * Local search. Filesystem scoring is authoritative and always fresh; the daemon's
 * FTS5/BM25 index adds body-text matches that clear a high bar (trigger/domain boost).
 */
/** Pages never auto-injected. Mirrors src/core/recall-filter.mjs (hooks import Node built-ins only, so it is copied here). */
export function isJunkPage(p) {
  const title = String(p?.title || ''), slug = String(p?.slug || '');
  if (/^(?:session-workflow|architecture-notes)-[0-9a-f]{8}-/.test(slug)) return true;
  if (/^(?:orca-rules-update|orca-your-other-chats|look-around-find-what-is-waiting-on-your-owner|system-reminder|task-notification)/.test(slug)) return true;
  if (/^\s*[<[]/.test(title) || /cross-session-message|system-reminder|task-notification/i.test(title + ' ' + slug)) return true;
  return false;
}
export function isRecallNoise(p) {
  const tags = Array.isArray(p?.tags) ? p.tags : [];
  return tags.includes('auto-captured') || isJunkPage(p);
}
/** Topic path ("Architecture › Backend") and connected page titles for a hit, from scanned pages. */
export function connections(hit, pages) {
  const bySlug = new Map([...pages.filter((p) => p.vaultDir !== hit.vaultDir), ...pages.filter((p) => p.vaultDir === hit.vaultDir)].map((p) => [p.slug, p]));
  const chain = [];
  let cur = hit, guard = 0;
  while (cur && guard++ < 8) { chain.unshift(cur.title); cur = cur.parent ? bySlug.get(cur.parent) : null; }
  const linked = new Set();
  for (const m of String(hit.body || '').matchAll(/\[\[([^\]|]+)/g)) {
    const target = m[1].split(':').pop();
    const p = bySlug.get(target);
    if (p && p.slug !== hit.slug && p.slug !== hit.parent && !isRecallNoise(p)) linked.add(p.title);
  }
  for (const p of pages) if (p.parent === hit.slug && !isRecallNoise(p)) linked.add(p.title);
  return { path: chain.length > 1 ? chain.join(' › ') : '', linked: [...linked].slice(0, 4) };
}
/**
 * A note whose title is just the first words of a dictated or pasted message ("Hello hello. So the thing is…").
 * It is kept and searchable, but its long title matches many prompts by word overlap, so auto-recall asks more of it.
 */
export function isTranscriptTitled(p) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const title = norm(p?.title);
  // A cleaned-up title does not make it a named note: its only trigger is still the opening of the message.
  if (title.length < 60) return !!p?.triggers?.length && p.triggers.every((t) => norm(t).length >= 60);
  return norm(String(p?.body || '').slice(0, 4000)).includes(title) || (p?.triggers || []).some((t) => norm(t) === title);
}
export const TRANSCRIPT_MIN_SCORE = 10;

/**
 * The user's own words in a prompt: harness/system blocks (task notifications, system reminders,
 * cross-session messages) are dropped. Recall on machine text injects notes nobody asked for.
 */
export function userText(prompt) {
  return String(prompt || '')
    .replace(/<(system-reminder|task-notification|cross-session-message|local-command-stdout|command-message|onecontext_brief)\b[\s\S]*?(?:<\/\1>|$)/gi, ' ')
    .replace(/^\s*\[(?:SYSTEM NOTIFICATION|Orca|Cross-session)[^\n]*$/gim, ' ')
    .replace(/\s+/g, ' ').trim();
}
/**
 * Nothing to search on ("ok", "go", "y"): no content words (claude-mem skips prompts under 20 chars for the
 * same reason). A single word still recalls, but only on an exact trigger or domain: the score bar is 6.
 */
export function tooShortToRecall(text) {
  return tokens(text).length === 0;
}

/**
 * Session recall budget (chars of recalled notes, all hooks together). Past it, recall sends
 * index lines (title + file) instead of steps; the agent reads a file only when it needs it.
 * Research: more injected context hurts accuracy, not only cost (Chroma "Context Rot", 2025).
 */
export function recallBudget(env = process.env) {
  const n = Number(env.ONECONTEXT_RECALL_BUDGET);
  return Number.isFinite(n) && n >= 0 ? n : 16000;
}
/** Re-inject a note in full only after this many prompts (it has likely scrolled out of focus). */
export const REINJECT_AFTER_TURNS = 12;

/** Ids/slugs already in this session's context, whichever hook put them there. */
export function seenInSession(state) {
  return new Set([...(state?.injected || []), ...(state?.pre || []), ...(state?.injectedSlugs || []).map((s) => `slug:${s}`)]);
}
export function wasSeen(seen, hit) {
  return seen.has(hit.id) || seen.has(`slug:${hit.slug}`);
}

/**
 * Graph-aware folding: when a lower hit is linked to a higher one (parent, child or [[wikilink]]),
 * it is listed by title on the higher hit's "connected" line instead of repeating its steps.
 * The agent can open it by file; the link itself already says how they relate.
 */
export function foldLinked(hits) {
  const out = [];
  for (const h of hits) {
    const host = out.find((o) => (o.linked || []).includes(h.title) || (h.linked || []).includes(o.title) || h.parent === o.slug || o.parent === h.slug);
    if (host) {
      host.linked = [...new Set([...(host.linked || []), h.title])].slice(0, 5);
      host.folded = [...(host.folded || []), h.id];
      continue;
    }
    out.push({ ...h });
  }
  return out;
}

/** Written by OneContext itself (repo scans), not taught by the user: useful when asked for, not worth attaching unasked. */
export const isAutoWritten = (p) => (p?.tags || []).some((t) => t === 'learned' || t === 'repo-snapshot');
/** A newer note took this one's place ("- superseded by: [[...]]" under Related): never recall the old advice unasked. */
export const isSuperseded = (p) => /^\s*[-*]\s+(?:superseded|replaced) by:\s*\[\[/im.test(String(p?.body || ''));
const REPO_QUESTION = /\b(?:repo(?:sitory)?|codebase|project|module|architecture|stack|folder structure|entry points?)\b/i;
/**
 * Notes to put in front of the agent for this prompt, unasked: a trigger phrase or website the user named, or notes
 * that really concern the prompt (core/relevance.mjs). Local files only, no daemon round trip.
 */
export async function promptRecall(text, cwd, { limit = 3 } = {}) {
  const core = await loadCore('core/relevance.mjs');
  if (!core) return [];
  const { relevanceIndex, relevantNotes, topicTerms, MIN_RELEVANCE } = core;
  const pages = scanVaults(cwd).filter((p) => !isRecallNoise(p) && !isSuperseded(p) && ['verified', 'active'].includes(p.status));
  const index = relevanceIndex(pages), lower = String(text).toLowerCase(), found = new Map();
  const words = new Set(topicTerms(text));
  for (const h of scorePages(pages, { text, domains: hostsIn(text) })) {
    // One everyday word that happens to be a trigger ("web", "test") is not the user naming the note.
    const named = h.why.some((w) => h.domains.includes(w) || topicTerms(w).length > 1
      || (!isAutoWritten(h) && topicTerms(w).some((t) => index.weight(t) >= MIN_RELEVANCE && words.has(t))));
    if (named && h.score >= 6 && (!isTranscriptTitled(h) || h.score >= TRANSCRIPT_MIN_SCORE)) found.set(h.id, h);
  }
  const about = relevantNotes(text, index).filter((r) => !isAutoWritten(r.page) || REPO_QUESTION.test(lower))
    .filter((r) => !isTranscriptTitled(r.page) || r.relevance >= 3 * MIN_RELEVANCE).map((r) => ({ ...r.page, score: r.rank, why: r.terms }));
  weighByUse(about);
  for (const h of about.sort((a, b) => b.score - a.score)) if (!found.has(h.id)) found.set(h.id, h);
  return [...found.values()].slice(0, limit).map((h) => ({ ...h, ...connections(h, pages) }));
}
export async function searchKnowledge({ text, domains = [], tool = '', cwd, limit = 3, types = ['playbooks', 'knowledge'] }) {
  const all = scanVaults(cwd, { types });
  const pages = all.filter((p) => !isRecallNoise(p) && ['verified','active'].includes(p.status));
  const hits = scorePages(pages, { text, domains, tool }).filter((p) => p.score >= 4);
  try {
    const r = await daemonRequest('POST', '/api/search', { query: text, domain: domains[0], tool: tool || undefined, notesOnly:true, limit: limit + 2 }, 450);
    const list = r?.json?.results || r?.json?.pages || (Array.isArray(r?.json) ? r.json : []);
    const byId = new Map(pages.map(p => [p.id,p]));
    const have = new Set(hits.map(h => h.id));
    for (const h of list) {
      const page = byId.get(h.id);
      if (!page || have.has(h.id) || (h.signal ?? h.score ?? 0) < 10) continue;
      hits.push({...page,score:h.signal ?? h.score,why:[]});
      have.add(h.id);
    }
  } catch { /* fs result stands */ }
  return hits.slice(0, limit).map(h => ({...h, ...connections(h, pages)}));
}

/** Compose compact, factual context lines for matching pages. */
export function formatHits(hits, { header, maxChars, withSteps = true, stepMax = 5, reminders = [] }) {
  if (!hits.length && !reminders.length) return '';
  // Only notes already in context: one short line, no header, no paths.
  if (!hits.length) return clip(`OneContext: ${reminders.map((p) => `"${p.title}"`).join(', ')} (recalled earlier in this session) applies again.`, maxChars);
  const lines = [header];
  for (const p of hits) {
    const auto = isAutoWritten(p);
    const usedNote = p.used >= 3 ? ` (used ${p.used} times)` : '';
    const review = String(p.frontmatter?.review_by || p.review_by || '');
    const overdue = /^\d{4}-\d{2}-\d{2}$/.test(review) && review < new Date().toISOString().slice(0, 10);
    const flag = overdue ? ` [review date ${review} passed: may be outdated, confirm before relying on it]`
      : p.status && p.status !== 'verified' ? ` [${p.status}: may be outdated]` : auto ? ' [written by OneContext from the repo]' : p.status === 'verified' ? ' [verified]' : '';
    const kind = p.type === 'playbook' ? 'Playbook' : 'Note';
    // Index-only lines (over budget) carry just enough to open the file.
    const meta = !withSteps ? '' : [p.domains?.length ? `domains: ${p.domains.slice(0, 3).join(', ')}` : '', p.triggers?.length ? `triggers: ${p.triggers.slice(0, 3).join(' | ')}` : ''].filter(Boolean).join('; ');
    lines.push(`- ${kind} "${p.title}"${flag}${usedNote}${meta ? ` (${meta})` : ''}`);
    if (withSteps && p.path) lines.push(`    topic: ${p.path}`);
    if (withSteps) for (const s of stepsOf(p.body || '', stepMax)) lines.push(`    ${s}`);
    if (p.linked?.length) lines.push(`    connected: ${p.linked.join(' | ')}`);
    if (p.filePath) lines.push(`    file: ${p.filePath}`);
  }
  // A note already in context earlier this session: one pointer line, not its steps again.
  for (const p of reminders) lines.push(`- "${p.title}" applies again (recalled earlier in this session)`);
  return clip(lines.join('\n'), maxChars);
}

export { crypto, pathToFileURL };

// ---------------------------------------------------------------- session naming
/**
 * The session's human name from its transcript: a user-set title wins, then the
 * harness's AI title (Claude Code writes `custom-title` / `ai-title` records).
 * Reads only the transcript tail so big sessions stay fast. '' when unknown.
 */
export function sessionTitle(transcriptPath) {
  if (!transcriptPath) return '';
  let text = '';
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    try {
      const size = fs.fstatSync(fd).size, len = Math.min(size, 4 * 1024 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
  let custom = '', ai = '';
  for (const m of text.matchAll(/"type":"(custom-title|ai-title|summary)"[^\n]*/g)) {
    const line = m[0];
    const v = (line.match(/"(?:customTitle|aiTitle|summary)":"((?:[^"\\]|\\.)*)"/) || [])[1];
    if (!v) continue;
    let s; try { s = JSON.parse(`"${v}"`); } catch { s = v; }
    if (m[1] === 'custom-title') custom = s; else ai = s;
  }
  return cleanTitle(custom || ai);
}
/** A short topic from a user prompt: first sentence, no paths/URLs/code, <= 80 chars. '' when it says nothing. */
export function topicFrom(prompt) {
  let t = String(prompt || '');
  if (t.length > 1500 || /<(?:cross-session-message|system-reminder|task-notification|command-name|pasted_content)|^\s*\[(?:Orca|SYSTEM)/i.test(t)) return '';
  t = t.replace(/```[\s\S]*?```/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/(?:~|\.{0,2})\/[\w./@-]+/g, ' ').replace(/\[Image[^\]]*\]/gi, ' ');
  t = t.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).find((s) => s.split(/\s+/).length >= 3) || '';
  return cleanTitle(t);
}
function cleanTitle(s) {
  let t = String(s || '').replace(/\s+/g, ' ').replace(/^[\s"'`*#>-]+|[\s"'`*#:,;.-]+$/g, '').trim();
  if (t.length > 80) t = t.slice(0, 80).replace(/\s+\S*$/, '') + '…';
  return t.length >= 6 ? t : '';
}
