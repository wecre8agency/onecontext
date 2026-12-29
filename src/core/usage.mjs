// Local token usage per agent and per model, read from the logs the agents already write
// (Claude Code, Codex, Antigravity, best-effort OpenCode / Gemini CLI), plus web platform
// credits reported by the local Chrome extension. Zero network. Numbers are never invented:
// a source that is missing or has an unknown format simply contributes nothing.
//
// Speed: logs are append-only JSONL, so each file is parsed once and then only its new
// bytes are read (offset + carried parser state). The parsed records live in
// <home>/usage-cache.json for cold starts and in memory for the daemon.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getOneContextHome } from './toggle.mjs';
import { atomicWrite, withFileLock } from './paths.mjs';
import { redactText } from './redactor.mjs';
import { slugify } from './markdown.mjs';
import { dayKey } from './savings-totals.mjs';

const CACHE_VERSION = 3;
const RANGES = ['today', '7d', '30d', 'all'];
const LABELS = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode', gemini: 'Gemini CLI' };
const CHUNK = 4 * 1024 * 1024;
const MAX_WHOLE_FILE = 32 * 1024 * 1024;
const NL = 10;

// Record tuple, kept compact so the cache of ~100k calls stays small:
// [ts, model, uncachedInput, cacheRead, cacheWrite, output, key]
const R_TS = 0, R_MODEL = 1, R_IN = 2, R_CR = 3, R_CW = 4, R_OUT = 5, R_KEY = 6;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const tsOf = (v) => { const t = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v); return Number.isFinite(t) ? t : 0; };

// ------------------------------------------------------------------ ranges
export function usageRangeSince(range, now = Date.now()) {
  if (range === 'today') { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); }
  if (range === '7d') return now - 7 * 864e5;
  if (range === '30d') return now - 30 * 864e5;
  return null;
}
const normRange = (r) => (RANGES.includes(r) ? r : 'all');

// ------------------------------------------------------------------ discovery
export function defaultUsageSources(env = process.env) {
  const base = env.ONECONTEXT_USAGE_HOME || os.homedir();
  const claude = env.ONECONTEXT_CLAUDE_DIR || env.CLAUDE_CONFIG_DIR || path.join(base, '.claude');
  const codex = env.ONECONTEXT_CODEX_DIR || env.CODEX_HOME || path.join(base, '.codex');
  const gemini = env.ONECONTEXT_GEMINI_DIR || path.join(base, '.gemini');
  return {
    claude: [path.join(claude, 'projects')],
    codex: [path.join(codex, 'sessions')],
    antigravity: [path.join(base, '.t3', 'userdata', 'providers', 'antigravity'), path.join(gemini, 'antigravity')],
    opencode: [path.join(base, '.local', 'share', 'opencode')],
    gemini: [path.join(gemini, 'tmp')],
  };
}

// Directory listings are memoised by the directory's own mtime, which changes only when entries are
// added, removed or renamed. A warm scan then costs one stat per directory instead of one readdir.
const dirMemo = new Map();
function listDir(dir) {
  let st; try { st = fs.statSync(dir); } catch { dirMemo.delete(dir); return { files: [], dirs: [] }; }
  if (!st.isDirectory()) return { files: [], dirs: [] };
  const hit = dirMemo.get(dir);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit;
  const files = [], dirs = [];
  try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) (e.isDirectory() ? dirs : e.isFile() ? files : []).push(e.name); } catch { /* unreadable */ }
  const v = { mtimeMs: st.mtimeMs, files, dirs };
  dirMemo.set(dir, v);
  return v;
}

function walk(dir, maxDepth, accept, out, depth = 0, skip = () => false) {
  const { files, dirs } = listDir(dir);
  for (const n of files) if (accept(n)) out.push(path.join(dir, n));
  if (depth < maxDepth) for (const n of dirs) if (!skip(n)) walk(path.join(dir, n), maxDepth, accept, out, depth + 1, skip);
  return out;
}

/** Antigravity keeps one transcript per conversation under brain/<id>/.system_generated/logs. */
function antigravityTranscripts(root) {
  const found = [];
  const fromBrain = (brain) => {
    for (const c of listDir(brain).dirs) {
      const f = path.join(brain, c, '.system_generated', 'logs', 'transcript.jsonl');
      if (fs.existsSync(f)) found.push(f);
    }
  };
  fromBrain(path.join(root, 'brain'));
  for (const d of listDir(root).dirs) {
    fromBrain(path.join(root, d, 'brain'));
    fromBrain(path.join(root, d, 'antigravity-acp', 'brain'));
  }
  if (found.length) return found;
  // Unknown layout: bounded generic walk. transcript_full.jsonl repeats the same steps, so it is skipped.
  return walk(root, 7, (n) => n === 'transcript.jsonl', [], 0, (n) => n === 'node_modules' || n === '.git');
}

function discover(sources) {
  const files = [];
  const add = (agent, list, mode) => { for (const f of list) files.push({ file: f, agent, mode }); };
  for (const root of sources.claude || []) add('claude', walk(root, 7, (n) => n.endsWith('.jsonl'), [], 0, (n) => n === 'tool-results'), 'append');
  for (const root of sources.codex || []) add('codex', walk(root, 5, (n) => n.endsWith('.jsonl'), []), 'append');
  for (const root of sources.antigravity || []) add('antigravity', antigravityTranscripts(root), 'append');
  for (const root of sources.opencode || []) add('opencode', walk(root, 6, (n) => /\.jsonl?$/.test(n), [], 0, (n) => ['node_modules', 'snapshot', 'bin', 'log', 'part'].includes(n)), 'whole');
  for (const root of sources.gemini || []) add('gemini', walk(root, 4, (n) => /\.jsonl?$/.test(n), []), 'whole');
  const seen = new Set();
  return files.filter((f) => !seen.has(f.file) && seen.add(f.file));
}

function sessionKeyOf(agent, file) {
  if (agent === 'claude') {
    const i = file.lastIndexOf(path.sep + 'subagents' + path.sep);
    if (i > 0) return file.slice(0, i); // a subagent belongs to its parent session
    return file.replace(/\.jsonl$/, '');
  }
  if (agent === 'antigravity') return path.dirname(path.dirname(path.dirname(file)));
  return file;
}

// ------------------------------------------------------------------ line scanning
/** Reads `file` from byte `start`, calling onLine(string) for each complete line containing a marker. */
async function scanLines(file, start, markers, onLine, size) {
  const fh = await fs.promises.open(file, 'r');
  let offset = start;
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    let pending = [];
    let pos = start;
    const handle = (line) => {
      for (const m of markers) if (line.indexOf(m) !== -1) { onLine(line.toString('utf8')); return; }
    };
    while (pos < size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, size - pos), pos);
      if (!bytesRead) break;
      const chunk = buf.subarray(0, bytesRead);
      let s = 0, nl;
      while ((nl = chunk.indexOf(NL, s)) !== -1) {
        const piece = chunk.subarray(s, nl);
        handle(pending.length ? Buffer.concat([...pending, piece]) : piece);
        pending = [];
        s = nl + 1;
        offset = pos + s;
      }
      if (s < bytesRead) pending.push(Buffer.from(chunk.subarray(s)));
      pos += bytesRead;
    }
    // A last line without a newline is taken only when it is already complete JSON.
    if (pending.length) {
      const tail = Buffer.concat(pending);
      try { JSON.parse(tail.toString('utf8')); handle(tail); offset = pos; } catch { /* still being written */ }
    }
  } finally { await fh.close(); }
  return offset;
}

/** The JSON object starting at s[start] === '{', or null. */
function objectAt(s, start) {
  let depth = 0, inStr = false;
  for (let i = start; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (inStr) { if (c === 92) i++; else if (c === 34) inStr = false; continue; }
    if (c === 34) inStr = true;
    else if (c === 123) depth++;
    else if (c === 125 && --depth === 0) { try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; } }
  }
  return null;
}
const strAfter = (s, key, from = 0) => {
  const i = s.indexOf(key, from);
  if (i === -1) return null;
  const j = s.indexOf('"', i + key.length);
  return j === -1 ? null : s.slice(i + key.length, j);
};

// ------------------------------------------------------------------ parsers
// Each parser works on (state, record map) so a file can be resumed from its last offset.

/** Claude Code streams one assistant turn as several lines sharing message.id; keep one per id. */
function claudeLine(line, st) {
  let model, id, usage, ts;
  const mi = line.indexOf('"message":{');
  const ui = line.lastIndexOf('"usage":{');
  const head = mi === -1 ? '' : line.slice(mi, mi + 600);
  if (mi !== -1 && ui > mi && head.includes('"role":"assistant"') && head.includes('"model":"')) {
    // Fast path: assistant lines put message.usage last, then the top-level requestId/timestamp.
    usage = objectAt(line, ui + 8);
    model = strAfter(head, '"model":"');
    id = strAfter(head, '"id":"');
    ts = strAfter(line, '"timestamp":"', ui) || strAfter(line, '"timestamp":"');
    if (!id) id = strAfter(line, '"requestId":"', ui);
    if (usage && typeof usage.input_tokens !== 'number' && typeof usage.output_tokens !== 'number') usage = null;
  }
  if (!usage || !model) {
    let d; try { d = JSON.parse(line); } catch { return; }
    const m = d?.message;
    if (!m || typeof m !== 'object' || m.role !== 'assistant' || !m.usage || typeof m.usage !== 'object') return;
    usage = m.usage; model = m.model; id = m.id || d.requestId; ts = d.timestamp;
  }
  if (!model || model === '<synthetic>') return;
  const rec = [tsOf(ts), String(model), num(usage.input_tokens), num(usage.cache_read_input_tokens), num(usage.cache_creation_input_tokens), num(usage.output_tokens), id || null];
  if (!(rec[R_IN] + rec[R_CR] + rec[R_CW] + rec[R_OUT])) return;
  if (!rec[R_KEY]) { st.list.push(rec); return; }
  const prev = st.byKey.get(rec[R_KEY]);
  // Later chunks of the same turn carry the final (largest) output count.
  if (!prev || rec[R_OUT] >= prev[R_OUT]) st.byKey.set(rec[R_KEY], rec);
}

/** Codex logs cumulative total_token_usage; the per-call amount is the delta between snapshots. */
function codexLine(line, st) {
  let d; try { d = JSON.parse(line); } catch { return; }
  const p = d?.payload;
  if (!p || typeof p !== 'object') return;
  if (d.type === 'turn_context') { const m = p.model || p.turn_context?.model; if (m) st.state.model = String(m); return; }
  if (d.type === 'session_meta') { if (!st.state.model && p.model) st.state.model = String(p.model); return; }
  if (d.type !== 'event_msg' || p.type !== 'token_count' || !p.info) return;
  const tot = p.info.total_token_usage, last = p.info.last_token_usage;
  const pick = (u) => ({ input: num(u.input_tokens), cached: num(u.cached_input_tokens), write: num(u.cache_write_input_tokens), output: num(u.output_tokens) });
  let delta;
  if (tot && typeof tot === 'object') {
    const cur = pick(tot);
    const total = num(tot.total_tokens) || cur.input + cur.output;
    const prev = st.state.prev;
    if (prev && total <= prev.total) {
      if (total === prev.total) return; // the same snapshot logged twice
      st.state.prev = { ...cur, total }; // counter restarted: this snapshot is all new
      delta = cur;
    } else {
      delta = prev ? { input: cur.input - prev.input, cached: cur.cached - prev.cached, write: cur.write - prev.write, output: cur.output - prev.output } : cur;
      st.state.prev = { ...cur, total };
    }
  } else if (last && typeof last === 'object') delta = pick(last);
  else return;
  // Codex input_tokens already include cached_input_tokens: split them so nothing is counted twice.
  const cacheRead = Math.max(0, delta.cached), cacheWrite = Math.max(0, delta.write);
  const rec = [tsOf(d.timestamp), st.state.model || 'codex', Math.max(0, delta.input - cacheRead), cacheRead, cacheWrite, Math.max(0, delta.output), null];
  if (rec[R_IN] + rec[R_CR] + rec[R_CW] + rec[R_OUT]) st.list.push(rec);
}

/** Antigravity transcript.jsonl: one line per step; input_tokens excludes cache reads. */
function antigravityLine(line, st) {
  let e; try { e = JSON.parse(line); } catch { return; }
  if (!e || typeof e !== 'object' || (e.input_tokens == null && e.output_tokens == null)) return;
  const rec = [tsOf(e.created_at), String(e.model || 'antigravity'), num(e.input_tokens), num(e.cache_read_tokens), num(e.cache_write_tokens), num(e.output_tokens), e.step_index ?? null];
  if (!(rec[R_IN] + rec[R_CR] + rec[R_CW] + rec[R_OUT])) return;
  if (rec[R_KEY] == null) st.list.push(rec); else st.byKey.set(rec[R_KEY], rec);
}

/** OpenCode / Gemini CLI, best effort: only objects with explicit numeric token fields count. */
function genericRecords(text) {
  const docs = [];
  try { docs.push(JSON.parse(text)); } catch {
    for (const l of text.split('\n')) { if (l.trim()) try { docs.push(JSON.parse(l)); } catch { /* not JSON */ } }
  }
  const out = new Map();
  const visit = (node, model, ts, depth) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) { for (const n of node) visit(n, model, ts, depth + 1); return; }
    model = node.modelID || node.model || model;
    ts = node.timestamp || node.created_at || node.time?.created || ts;
    const t = node.tokens && typeof node.tokens === 'object' ? node.tokens : node.usage && typeof node.usage === 'object' ? node.usage : node;
    const input = t.input_tokens ?? t.input, output = t.output_tokens ?? t.output;
    if (typeof input === 'number' && typeof output === 'number' && Number.isFinite(input) && Number.isFinite(output)) {
      const cached = num(t.cache_read_tokens ?? t.cached ?? t.cache?.read);
      const write = num(t.cache_write_tokens ?? t.cache?.write);
      // Gemini reports cached tokens inside input; OpenCode reports them beside it.
      const insideInput = t.cached != null && t.cache == null;
      const rec = [tsOf(ts), String(model || 'unknown'), Math.max(0, num(input) - (insideInput ? cached : 0)), cached, write, num(output) + num(t.reasoning ?? t.thoughts), node.id ?? null];
      if (rec[R_IN] + rec[R_CR] + rec[R_CW] + rec[R_OUT]) out.set(rec[R_KEY] ?? out.size + ':' + rec[R_TS], rec);
      return;
    }
    for (const k of Object.keys(node)) if (node[k] && typeof node[k] === 'object') visit(node[k], model, ts, depth + 1);
  };
  for (const d of docs) visit(d, null, null, 0);
  return [...out.values()];
}

const PARSERS = {
  claude: { markers: [Buffer.from('"usage":{')], line: claudeLine },
  codex: { markers: [Buffer.from('"token_count"'), Buffer.from('"turn_context"'), Buffer.from('"session_meta"')], line: codexLine },
  antigravity: { markers: [Buffer.from('"input_tokens"'), Buffer.from('"output_tokens"')], line: antigravityLine },
};

async function parseFile(f, stat, prev) {
  if (f.mode === 'whole') {
    if (stat.size > MAX_WHOLE_FILE) return { records: [] };
    let text; try { text = await fs.promises.readFile(f.file, 'utf8'); } catch { return { records: [] }; }
    return { records: genericRecords(text), offset: stat.size };
  }
  const resume = prev && prev.ino === stat.ino && stat.size >= prev.size && prev.offset <= stat.size;
  const st = { byKey: new Map(), list: [], state: resume ? { ...(prev.state || {}) } : {} };
  if (resume) for (const r of prev.records) { if (r[R_KEY] == null) st.list.push(r); else st.byKey.set(r[R_KEY], r); }
  const parser = PARSERS[f.agent];
  const offset = await scanLines(f.file, resume ? prev.offset : 0, parser.markers, (l) => parser.line(l, st), stat.size);
  return { records: [...st.list, ...st.byKey.values()], offset, state: st.state, cuts: resume ? prev.cuts : undefined };
}

// ------------------------------------------------------------------ cache
const memo = new Map(); // homeDir -> { files: Map(path -> entry) }
const inflight = new Map();
const cacheFile = (homeDir) => path.join(homeDir, 'usage-cache.json');

function loadCache(homeDir) {
  let m = memo.get(homeDir);
  if (m) return m;
  m = { files: new Map(), dirty: false };
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile(homeDir), 'utf8'));
    if (raw?.version === CACHE_VERSION && raw.files && typeof raw.files === 'object') {
      for (const [k, v] of Object.entries(raw.files)) if (v && Array.isArray(v.records)) m.files.set(k, v);
    }
  } catch { /* no cache yet */ }
  memo.set(homeDir, m);
  return m;
}
function cacheAge(homeDir) { try { return fs.statSync(cacheFile(homeDir)).mtimeMs; } catch { return 0; } }
function saveCache(homeDir, m) {
  try {
    fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
    atomicWrite(cacheFile(homeDir), JSON.stringify({ version: CACHE_VERSION, files: Object.fromEntries(m.files) }));
    m.dirty = false;
  } catch { /* the cache is an optimisation only */ }
}

/** Drop the in-memory copy so the next read re-checks every file against the disk cache. */
export function invalidateUsageCache(homeDir) {
  if (homeDir) memo.delete(path.resolve(homeDir)); else memo.clear();
}

async function refreshFiles(homeDir, sources, force) {
  const m = force ? { files: new Map(), dirty: true } : loadCache(homeDir);
  if (force) memo.set(homeDir, m);
  const found = discover(sources);
  const keep = new Set(found.map((f) => f.file));
  for (const k of m.files.keys()) if (!keep.has(k)) { m.files.delete(k); m.dirty = true; }
  const todo = [];
  for (const f of found) {
    let stat; try { stat = fs.statSync(f.file); } catch { continue; }
    const prev = m.files.get(f.file);
    if (prev && prev.agent === f.agent && prev.mtimeMs === stat.mtimeMs && prev.size === stat.size) continue;
    todo.push({ f, stat, prev: prev?.agent === f.agent ? prev : null });
  }
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const { f, stat, prev } = todo[next++];
      try {
        const r = await parseFile(f, stat, prev);
        m.files.set(f.file, { agent: f.agent, session: sessionKeyOf(f.agent, f.file), mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino, offset: r.offset ?? stat.size, state: r.state || null, records: r.records, cuts: r.cuts });
      } catch { m.files.delete(f.file); }
      m.dirty = true;
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
  // Live sessions append every few seconds. Skipping a save is safe (the next run re-reads only the
  // bytes after the cached offset), so the cache is rewritten only after real work or once a minute.
  for (const t of todo) m.pendingBytes = (m.pendingBytes || 0) + Math.max(0, t.stat.size - (t.prev?.offset || 0));
  if (m.dirty && (force || m.pendingBytes > 8 * 1024 * 1024 || todo.length > 20 || Date.now() - cacheAge(homeDir) > 60000)) { saveCache(homeDir, m); m.pendingBytes = 0; }
  return m;
}

/** The parsed log cache, refreshed incrementally; concurrent callers share one refresh. */
function loadFiles(homeDir, sources, force = false) {
  const src = sources || defaultUsageSources();
  const key = homeDir + '\0' + JSON.stringify(src);
  let job = inflight.get(key);
  if (!job || force) {
    job = refreshFiles(homeDir, src, force).finally(() => { if (inflight.get(key) === job) inflight.delete(key); });
    inflight.set(key, job);
  }
  return job;
}

// ------------------------------------------------------------------ aggregation
const zero = () => ({ totalTokens: 0, uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0 });
function addRec(t, r) {
  t.uncachedInput += r[R_IN]; t.cacheRead += r[R_CR]; t.cacheWrite += r[R_CW]; t.output += r[R_OUT];
  t.totalTokens += r[R_IN] + r[R_CR] + r[R_CW] + r[R_OUT]; t.calls++;
}

// Which hosts let the Token Firewall rewrite tool output (a PostToolUse hook that can replace the result).
const FIREWALL_SUPPORT = {
  claude: { firewallSupported: true, firewallNote: 'Hooks + Token Firewall active' },
  codex: { firewallSupported: true, firewallNote: 'Hooks + Token Firewall (trust once in /hooks)' },
  antigravity: { firewallSupported: false, firewallNote: 'No host PostToolUse hooks (MCP recall only)' },
  opencode: { firewallSupported: false, firewallNote: 'No host output-rewrite hooks (MCP only)' },
};
/**
 * Antigravity's firewall runs once `onecontext install --only antigravity` wired its hooks: the install
 * manifest under this OneContext home names it AND hooks.json still carries the "onecontext" set.
 */
export function antigravityHooksInstalled(homeDir = getOneContextHome()) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(path.resolve(homeDir), 'install-manifest.json'), 'utf8'));
    if (!manifest?.antigravity) return false;
    const dir = path.resolve(process.env.ONECONTEXT_ANTIGRAVITY_DIR || manifest.antigravity.dir || path.join(os.homedir(), '.gemini', 'config'));
    const hooks = JSON.parse(fs.readFileSync(path.join(dir, 'hooks.json'), 'utf8'));
    return !!(hooks && typeof hooks === 'object' && hooks.onecontext && typeof hooks.onecontext === 'object');
  } catch { return false; }
}
const ANTIGRAVITY_ON = { firewallSupported: true, firewallNote: 'Hooks + Token Firewall active (PostToolUse overwriteResult)' };
export function firewallSupport(agent, { homeDir } = {}) {
  if (agent === 'antigravity' && antigravityHooksInstalled(homeDir)) return { ...ANTIGRAVITY_ON };
  return { ...(FIREWALL_SUPPORT[agent] || { firewallSupported: false, firewallNote: 'No host output-rewrite hooks' }) };
}

/** Calls count(agent, session, record) once for every real call: forks and resumes copy earlier turns into new files. */
function eachCall(files, since, count) {
  const claudeSeen = new Map(); // message id -> record
  for (const e of files.values()) {
    for (const r of e.records) {
      if (since != null && r[R_TS] < since) continue;
      if (e.agent === 'claude' && r[R_KEY]) {
        const seen = claudeSeen.get(r[R_KEY]);
        if (!seen || r[R_OUT] > seen.r[R_OUT]) claudeSeen.set(r[R_KEY], { r, session: seen?.session || e.session });
        continue;
      }
      count(e.agent, e.session, r);
    }
  }
  for (const { r, session } of claudeSeen.values()) count('claude', session, r);
}

function aggregate(files, since, homeDir) {
  const totals = { ...zero(), sessions: 0 };
  const agents = new Map();
  const agentOf = (agent) => {
    let a = agents.get(agent);
    if (!a) { a = { agent, label: LABELS[agent] || agent, ...zero(), sessions: new Set(), models: new Map() }; agents.set(agent, a); }
    return a;
  };
  eachCall(files, since, (agent, session, r) => {
    const a = agentOf(agent);
    addRec(a, r); a.sessions.add(session);
    let mm = a.models.get(r[R_MODEL]);
    if (!mm) { mm = { model: r[R_MODEL], ...zero() }; a.models.set(r[R_MODEL], mm); }
    addRec(mm, r);
  });
  const byDesc = (a, b) => b.totalTokens - a.totalTokens;
  const byAgent = [...agents.values()].map((a) => ({ ...a, sessions: a.sessions.size, models: [...a.models.values()].sort(byDesc), ...firewallSupport(a.agent, { homeDir }) })).sort(byDesc);
  for (const a of byAgent) { for (const k of Object.keys(zero())) totals[k] += a[k]; totals.sessions += a.sessions; }
  const byModel = byAgent.flatMap((a) => a.models.map((m) => ({ agent: a.agent, label: a.label, ...m }))).sort(byDesc);
  return { totals, byAgent, byModel };
}

/**
 * Token usage per agent and model for a range, plus tracked web platform credits.
 * `sources` ({claude, codex, antigravity, opencode, gemini}: arrays of root dirs) replaces auto-discovery.
 * `sessionIds` (a Set) limits it to those sessions and their subagents: the ones OneContext saw in one project.
 */
export async function getUsage({ range = 'all', homeDir = getOneContextHome(), sources, sessionIds = null, now = Date.now(), force = false } = {}) {
  range = normRange(range);
  homeDir = path.resolve(homeDir);
  const m = await loadFiles(homeDir, sources, force);
  const since = usageRangeSince(range, now);
  return {
    range,
    since: since == null ? null : new Date(since).toISOString(),
    updatedAt: new Date(now).toISOString(),
    ...aggregate(filesOf(m, sessionIds), since, homeDir),
    platforms: listPlatformUsage({ range, homeDir, now }),
  };
}

// ------------------------------------------------------------------ savings against use
// The logs count a whole conversation again on every call. A tool output stays in it until the context is compacted, so
// a token the firewall trimmed is one that every later call did not read, and a recalled note is one that every later
// call did. Counted call by call from the logs, savings and use are the same kind of number and can be compared.
const UUID_AT_END = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const SUBAGENT = path.sep + 'subagents' + path.sep;
const AG_CONVERSATION = /[\\/]brain[\\/]([^\\/]+)[\\/]\.system_generated[\\/]logs[\\/]transcript\.jsonl$/;
/** The conversation a log holds: the host's session id, or <session>/<agent id> for a Claude subagent, whose context is its own. */
function conversationIn(agent, file) {
  if (agent === 'claude') {
    const name = path.basename(file, '.jsonl'), i = file.lastIndexOf(SUBAGENT);
    return i < 0 ? name : path.basename(file.slice(0, i)) + '/' + name.replace(/^agent-/, '');
  }
  if (agent === 'codex') return UUID_AT_END.exec(file)?.[1] || null;
  if (agent === 'antigravity') return AG_CONVERSATION.exec(file)?.[1] || null; // = the hook's conversationId
  return null;
}
const sessionOf = (id) => id.split('/')[0];
function filesOf(m, sessionIds) {
  return sessionIds ? new Map([...m.files].filter(([file, e]) => sessionIds.has(sessionOf(conversationIn(e.agent, file) || '')))) : m.files;
}

/** Map<conversation, number[]>: the sorted times (ms) of every real model call in it. */
function callsIn(files) {
  const found = new Map();
  for (const [file, e] of files) {
    const id = conversationIn(e.agent, file);
    if (!id) continue;
    let s = found.get(id);
    if (!s) { s = { keyed: new Map(), list: [], files: 0 }; found.set(id, s); }
    s.files++;
    for (const r of e.records) {
      if (!(r[R_TS] > 0)) continue;
      if (r[R_KEY] != null) s.keyed.set(r[R_KEY], r[R_TS]); else s.list.push(r[R_TS]);
    }
  }
  const out = new Map();
  for (const [id, s] of found) {
    let ts = [...s.list, ...s.keyed.values()];
    if (s.files > 1) ts = [...new Set(ts)]; // a resumed session copied into a second file
    if (ts.length) out.set(id, ts.sort((a, b) => a - b));
  }
  return out;
}

// Compaction boundaries: read only where asked for, only from bytes not seen before, and kept with the cached log.
const COMPACT_MARKERS = { claude: [Buffer.from('"compact_boundary"')], codex: [Buffer.from('"compacted"')], antigravity: [Buffer.from('"CHECKPOINT"')] };
/** Map<conversation, number[]>: the sorted times (ms) at which its context was compacted. */
async function compactionsIn(homeDir, m, files, wanted) {
  const out = new Map();
  let read = 0;
  for (const [file, e] of files) {
    const id = conversationIn(e.agent, file);
    if (!id || !wanted(id) || !COMPACT_MARKERS[e.agent]) continue;
    const cuts = e.cuts || { offset: 0, ts: [] };
    if (e.size > cuts.offset) {
      const ts = [...cuts.ts];
      try {
        const offset = await scanLines(file, cuts.offset, COMPACT_MARKERS[e.agent], (line) => {
          let d; try { d = JSON.parse(line); } catch { return; }
          const real = e.agent === 'claude' ? d?.type === 'system' && d.subtype === 'compact_boundary'
            : e.agent === 'antigravity' ? d?.type === 'CHECKPOINT' : d?.type === 'compacted';
          const t = real ? tsOf(e.agent === 'antigravity' ? d.created_at : d.timestamp) : 0;
          if (t) ts.push(t);
        }, e.size);
        read += offset - cuts.offset;
        e.cuts = { offset, ts }; m.dirty = true;
      } catch { continue; }
    }
    if (e.cuts?.ts.length) out.set(id, [...(out.get(id) || []), ...e.cuts.ts].sort((a, b) => a - b));
  }
  if (read > 8 * 1024 * 1024) saveCache(homeDir, m);
  return out;
}

export async function getSessionCallTimestamps({ homeDir = getOneContextHome(), sources, force = false } = {}) {
  return callsIn((await loadFiles(path.resolve(homeDir), sources, force)).files);
}
export async function getSessionCompactions({ homeDir = getOneContextHome(), sources, sessionIds } = {}) {
  homeDir = path.resolve(homeDir);
  const m = await loadFiles(homeDir, sources, false), want = sessionIds ? new Set(sessionIds) : null;
  return compactionsIn(homeDir, m, m.files, (id) => !want || want.has(id));
}

/** Index of the first element of sorted `a` that is > x (strict) or >= x. */
function bound(a, x, strict) {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (strict ? a[mid] <= x : a[mid] < x) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * What the events ({ts, tokens, sessionId, agentId}) come to in the calls of each window [edges[i], edges[i + 1]): their
 * tokens once for every call of the same conversation after the event, up to its next compaction. An event whose
 * conversation has no log counts once.
 */
export function tokensPerCall(events, edges, calls, compactions = new Map()) {
  const sums = new Array(edges.length - 1).fill(0), subagents = new Map(), FAR = 864e5;
  for (const id of calls.keys()) if (id.includes('/')) subagents.set(sessionOf(id), [...(subagents.get(sessionOf(id)) || []), id]);
  // Events from before 0.4.60 do not name the subagent that made them: take the conversation with calls closest around them.
  const nearest = (session, t) => {
    const gap = (id) => { const c = calls.get(id) || [], i = bound(c, t, true); return (i ? t - c[i - 1] : FAR) + (i < c.length ? c[i] - t : FAR); };
    return [session, ...(subagents.get(session) || [])].reduce((a, b) => (gap(b) < gap(a) ? b : a));
  };
  for (const e of events) {
    const t = Date.parse(e.ts), n = Number(e.tokens) || 0;
    if (!n || !Number.isFinite(t)) continue;
    const id = !e.sessionId ? null : e.agentId ? e.sessionId + '/' + e.agentId : e.agentId === null ? e.sessionId : nearest(e.sessionId, t);
    const c = calls.get(id);
    if (!c) { const i = bound(edges, t, true) - 1; if (i >= 0 && i < sums.length) sums[i] += n; continue; }
    const cuts = compactions.get(id) || [], cut = cuts[bound(cuts, t, true)];
    const from = bound(c, t, true), to = cut === undefined ? c.length : bound(c, cut, false);
    if (from >= to) continue;
    for (let i = Math.max(0, bound(edges, c[from], true) - 1); i < sums.length && edges[i] <= c[to - 1]; i++) {
      sums[i] += n * Math.max(0, Math.min(to, bound(c, edges[i + 1], false)) - Math.max(from, bound(c, edges[i], false)));
    }
  }
  return sums;
}

/**
 * What the agents used since `since`, and what the trimmed outputs and recalled notes come to in those same calls. Also
 * per local day from `first` (when OneContext started) to now, as {day: [used, trimmed, recalled]}.
 */
export async function measureSavings({ trimmed = [], recalled = [], first, since = first, sessionIds = null, homeDir = getOneContextHome(), sources, now = Date.now() }) {
  homeDir = path.resolve(homeDir);
  const m = await loadFiles(homeDir, sources), files = filesOf(m, sessionIds), calls = callsIn(files);
  const seen = new Set([...trimmed, ...recalled].map((e) => e.sessionId));
  const compactions = await compactionsIn(homeDir, m, files, (id) => seen.has(sessionOf(id)));
  const sums = (edges) => {
    const used = new Array(edges.length - 1).fill(0);
    eachCall(files, edges[0], (agent, session, r) => { const i = bound(edges, r[R_TS], true) - 1; if (i < used.length) used[i] += r[R_IN] + r[R_CR] + r[R_CW] + r[R_OUT]; });
    const t = tokensPerCall(trimmed, edges, calls, compactions), a = tokensPerCall(recalled, edges, calls, compactions);
    return used.map((u, i) => [u, t[i], a[i]]);
  };
  const days = [first], end = Infinity; // the last window is open, so it holds exactly the calls getUsage counts
  for (const d = new Date(first); d.setHours(24, 0, 0, 0) <= now;) days.push(+d);
  const [range] = sums([Math.max(first, since), end]);
  return { used: range[0], trimmed: range[1], recalled: range[2], days: Object.fromEntries(sums([...days, end]).map((v, i) => [dayKey(days[i]), v])) };
}

// ------------------------------------------------------------------ web platform credits
const MAX_SNAPSHOTS = 200;
const platformFile = (homeDir) => path.join(homeDir, 'platform-usage.json');
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });

function readStore(homeDir) {
  try {
    const s = JSON.parse(fs.readFileSync(platformFile(homeDir), 'utf8'));
    if (s && typeof s.platforms === 'object' && s.platforms) return s;
  } catch { /* none yet */ }
  return { version: 1, platforms: {} };
}

function amount(v, name) {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'string' && /^\s*\d[\d,]*(\.\d+)?\s*$/.test(v) ? Number(v.replace(/[,\s]/g, '')) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw bad(name + ' must be a finite number >= 0 or null');
  return n;
}

function hostname(v) {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || v.length > 300) throw bad('domain must be a hostname');
  let h = v.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/^www\./, '');
  if (!/^[a-z0-9.-]{0,120}$/.test(h)) throw bad('domain must be a hostname');
  return h;
}

function publicPlatform(p, since) {
  let used = since == null ? p.usedArchived || 0 : 0;
  for (const s of p.snapshots) if (s.used && (since == null || s.t >= since)) used += s.used;
  return {
    id: p.id, platform: p.platform, domain: p.domain,
    creditsRemaining: p.creditsRemaining ?? null, creditsTotal: p.creditsTotal ?? null,
    creditsUsedInRange: Math.round(used * 1e6) / 1e6,
    creditsUsedReported: p.reportedUsed ?? null,
    creditsUnit: p.creditsUnit || 'credits', plan: p.plan || null, note: p.note || null,
    observedAt: p.observedAt,
  };
}

export function listPlatformUsage({ range = 'all', homeDir = getOneContextHome(), now = Date.now() } = {}) {
  const since = usageRangeSince(normRange(range), now);
  return Object.values(readStore(path.resolve(homeDir)).platforms)
    .map((p) => publicPlatform(p, since))
    .sort((a, b) => String(b.observedAt).localeCompare(String(a.observedAt)));
}

/** Save one reading from a platform page. Consumption = drops in credits remaining, or growth in a reported "used" counter. */
export function recordPlatformUsage(payload, { homeDir = getOneContextHome(), now = Date.now() } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw bad('Expected a JSON object');
  const platform = redactText(clean(payload.platform, 200)).text.slice(0, 60).trim();
  if (!platform) throw bad('platform is required (1 to 60 characters)');
  if (typeof payload.platform === 'string' && payload.platform.trim().length > 60) throw bad('platform is required (1 to 60 characters)');
  const domain = hostname(payload.domain);
  const remaining = amount(payload.creditsRemaining, 'creditsRemaining');
  const total = amount(payload.creditsTotal, 'creditsTotal');
  const reported = amount(payload.creditsUsed, 'creditsUsed');
  const unit = clean(payload.creditsUnit, 20) || 'credits';
  const plan = redactText(clean(payload.plan, 200)).text.slice(0, 40).trim() || null;
  const note = redactText(clean(payload.note, 400)).text.slice(0, 120).trim() || null;
  const id = (typeof payload.id === 'string' && /^[a-z0-9-]{1,60}$/.test(payload.id) ? payload.id : slugify(platform).slice(0, 60)) || 'platform';
  homeDir = path.resolve(homeDir);
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  return withFileLock(path.join(homeDir, '.platform-usage-lock.pid'), () => {
    const store = readStore(homeDir);
    const p = store.platforms[id] || { id, snapshots: [], usedArchived: 0, reportedUsed: null, dropsSinceReport: 0 };
    let used = 0;
    if (reported != null) {
      // A reported counter is the page's own truth: count its growth, minus drops already counted since the last report.
      if (p.reportedUsed != null) {
        const grew = reported >= p.reportedUsed ? reported - p.reportedUsed : reported; // smaller = new billing period
        used = Math.max(0, grew - (p.dropsSinceReport || 0));
      }
      p.reportedUsed = reported; p.dropsSinceReport = 0;
    }
    // A drop in the balance is consumption, unless the plan size changed at the same time.
    const sameTotal = total == null || p.creditsTotal == null || total === p.creditsTotal;
    if (reported == null && remaining != null && p.creditsRemaining != null && remaining < p.creditsRemaining && sameTotal) {
      used = p.creditsRemaining - remaining;
      if (p.reportedUsed != null) p.dropsSinceReport = (p.dropsSinceReport || 0) + used;
    }
    const last = p.snapshots[p.snapshots.length - 1];
    const changed = !last || used || last.remaining !== remaining || last.total !== total || last.reported !== reported;
    Object.assign(p, {
      platform, domain: domain || p.domain || '', creditsUnit: unit, plan: plan ?? p.plan ?? null, note: note ?? p.note ?? null,
      creditsRemaining: remaining ?? p.creditsRemaining ?? null, creditsTotal: total ?? p.creditsTotal ?? null,
      observedAt: new Date(now).toISOString(),
    });
    if (changed) {
      p.snapshots.push({ t: now, remaining, total, reported, used: used || 0 });
      while (p.snapshots.length > MAX_SNAPSHOTS) p.usedArchived = (p.usedArchived || 0) + (p.snapshots.shift().used || 0);
    }
    store.platforms[id] = p;
    atomicWrite(platformFile(homeDir), JSON.stringify(store, null, 2) + '\n');
    return publicPlatform(p, null);
  });
}

export function deletePlatformUsage(id, { homeDir = getOneContextHome() } = {}) {
  if (typeof id !== 'string' || !/^[a-z0-9-]{1,60}$/.test(id)) throw bad('id must be a platform slug');
  homeDir = path.resolve(homeDir);
  if (!fs.existsSync(platformFile(homeDir))) return false;
  return withFileLock(path.join(homeDir, '.platform-usage-lock.pid'), () => {
    const store = readStore(homeDir);
    if (!store.platforms[id]) return false;
    delete store.platforms[id];
    atomicWrite(platformFile(homeDir), JSON.stringify(store, null, 2) + '\n');
    return true;
  });
}

// ------------------------------------------------------------------ text
export function formatTokens(n) {
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(a >= 1e10 ? 1 : 2) + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(n);
}
const int = (n) => Math.round(n).toLocaleString('en-US');

export function formatUsage(u, { models = 5 } = {}) {
  const when = { today: 'today', '7d': 'last 7 days', '30d': 'last 30 days', all: 'all time' }[u.range] || u.range;
  const t = u.totals;
  const lines = [`OneContext usage, ${when}`, ''];
  lines.push(`Total   ${formatTokens(t.totalTokens)} tokens   ${int(t.calls)} calls   ${int(t.sessions)} sessions`);
  lines.push(`        input ${formatTokens(t.uncachedInput)}   cache read ${formatTokens(t.cacheRead)}   cache write ${formatTokens(t.cacheWrite)}   output ${formatTokens(t.output)}`);
  lines.push('', 'Agents');
  if (!u.byAgent.length) lines.push('  No local agent logs with token counts found.');
  const w = Math.max(14, ...u.byAgent.flatMap((a) => [a.label.length, ...a.models.slice(0, models).map((m) => m.model.length + 2)]));
  for (const a of u.byAgent) {
    lines.push(`  ${a.label.padEnd(w)}  ${formatTokens(a.totalTokens).padStart(8)}  ${int(a.calls).padStart(9)} calls  ${int(a.sessions).padStart(6)} sessions`);
    for (const m of a.models.slice(0, models)) lines.push(`    ${m.model.padEnd(w - 2)}  ${formatTokens(m.totalTokens).padStart(8)}  ${int(m.calls).padStart(9)} calls`);
    if (a.models.length > models) lines.push(`    + ${a.models.length - models} more models`);
  }
  lines.push('', 'Web platforms');
  if (!u.platforms.length) lines.push('  None tracked yet. The OneContext Chrome extension records credits from platform pages you open.');
  for (const p of u.platforms) {
    const left = p.creditsRemaining == null ? 'balance unknown' : `${int(p.creditsRemaining)}${p.creditsTotal != null ? ' of ' + int(p.creditsTotal) : ''} ${p.creditsUnit} left`;
    const extra = [p.plan, `used ${int(p.creditsUsedInRange)} ${p.creditsUnit} in range`].filter(Boolean).join('   ');
    lines.push(`  ${(p.platform + (p.domain ? ' (' + p.domain + ')' : '')).padEnd(w)}  ${left}   ${extra}`);
  }
  return lines.join('\n');
}
