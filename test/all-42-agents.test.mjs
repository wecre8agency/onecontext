// The 23 newer agents (42 targets in all): detection, install, valid config, idempotency, user-config
// preservation and clean uninstall, in throwaway dirs only. Every run sets ONECONTEXT_HOME,
// ONECONTEXT_NO_EXTERNAL and an explicit ONECONTEXT_<ID>_DIR per agent; the last test proves the real
// home (and this repo) were never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'onecontext.mjs');
const REAL = os.homedir();

const ORIGINAL = ['claude', 'claude-desktop', 'codex', 'antigravity', 'cursor', 'windsurf', 'vscode', 'copilot', 'cline', 'roo', 'gemini', 'opencode', 'zed', 'continue', 'kiro', 'factory', 'goose', 'amp', 'hermes'];
const NEWER = ['pi', 'omp', 'muse', 'fx', 'qwen', 'kimi', 'auggie', 'cortex', 'crow', 'deepagents', 'codewhale', 'fast-agent', 'junie', 'kilo', 'minion', 'vibe', 'poolside', 'qoder', 'sigit', 'stakpak', 'vtcode', 'autohand', 'grok'];
const envName = (id) => `ONECONTEXT_${id.toUpperCase().replace(/-/g, '_')}_DIR`;
const ORIGINAL_ENV = {
  claude: 'ONECONTEXT_CLAUDE_DIR', 'claude-desktop': 'ONECONTEXT_CLAUDE_DESKTOP_DIR', codex: 'ONECONTEXT_CODEX_DIR', cursor: 'ONECONTEXT_CURSOR_DIR',
  windsurf: 'ONECONTEXT_WINDSURF_DIR', vscode: 'ONECONTEXT_VSCODE_DIR', copilot: 'ONECONTEXT_COPILOT_DIR', cline: 'ONECONTEXT_CLINE_DIR', roo: 'ONECONTEXT_ROO_DIR',
  gemini: 'ONECONTEXT_GEMINI_DIR', opencode: 'ONECONTEXT_OPENCODE_DIR', zed: 'ONECONTEXT_ZED_DIR', continue: 'ONECONTEXT_CONTINUE_DIR', kiro: 'ONECONTEXT_KIRO_DIR',
  factory: 'ONECONTEXT_FACTORY_DIR', goose: 'ONECONTEXT_GOOSE_DIR', amp: 'ONECONTEXT_AMP_DIR', hermes: 'ONECONTEXT_HERMES_DIR',
};

// ------------------------------------------------------------------ real-home guard (hashes before any test runs)
const REAL_FILES = [
  '.pi/agent/mcp.json', '.pi/agent/AGENTS.md', '.omp/agent/mcp.json', '.config/muse/settings.json', '.fx/mcp.json', '.fx/AGENTS.md',
  '.qwen/settings.json', '.kimi/mcp.json', '.augment/settings.json', '.snowflake/cortex/mcp.json', '.agents/crow/config.yaml',
  '.deepagents/.mcp.json', '.codewhale/mcp.json', '.junie/mcp/mcp.json', '.junie/AGENTS.md', '.config/kilo/kilo.jsonc', '.config/kilo/kilo.json',
  '.config/kilo/AGENTS.md', '.minion-code/mcp.json', '.vibe/config.toml', '.config/poolside/settings.yaml', '.qoder/settings.json', '.qoder/AGENTS.md',
  '.config/sigit/mcp.toml', '.stakpak/mcp.toml', '.stakpak/mcp.json', '.vtcode/vtcode.toml', '.autohand/config.json', '.grok/config.toml',
  '.fast-agent/fast-agent.yaml', '.onecontext/install-manifest.json', 'Library/LaunchAgents/com.wecre8agency.onecontext.daemon.plist',
].map((f) => path.join(REAL, f)).concat([path.join(ROOT, '.fast-agent', 'fast-agent.yaml'), path.join(ROOT, '.fast-agent')]);
const REAL_DIRS = ['.pi', '.omp', '.config/muse', '.fx', '.qwen', '.kimi', '.augment', '.snowflake/cortex', '.agents/crow', '.deepagents', '.codewhale',
  '.junie', '.config/kilo', '.minion-code', '.vibe', '.config/poolside', '.qoder', '.config/sigit', '.stakpak', '.vtcode', '.autohand', '.grok', '.fast-agent'].map((d) => path.join(REAL, d));
const hashOf = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch (e) { return e.code === 'EISDIR' ? 'dir' : null; } };
const BEFORE = { files: Object.fromEntries(REAL_FILES.map((f) => [f, hashOf(f)])), dirs: Object.fromEntries(REAL_DIRS.map((d) => [d, fs.existsSync(d)])) };

// ------------------------------------------------------------------ fixtures
function mkEnv({ create = true, newer = true, original = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-42-'));
  const mk = (n) => { const p = path.join(base, n); fs.mkdirSync(p, { recursive: true }); return p; };
  const dirs = { home: mk('home'), project: mk('project'), user: mk('user') };
  const env = { ...process.env, HOME: dirs.user, USERPROFILE: dirs.user, ONECONTEXT_HOME: dirs.home, ONECONTEXT_PROJECT_DIR: dirs.project,
    ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1', ONECONTEXT_NO_EXTERNAL: '1', ONECONTEXT_NO_GLOBAL_INSTALL: '1', ONECONTEXT_NO_MENUBAR: '1', TMPDIR: '/tmp' };
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'COPILOT_HOME', 'HERMES_HOME', 'GROK_HOME', 'XDG_CONFIG_HOME', 'APPDATA', 'ONECONTEXT_ANTIGRAVITY_DIR', 'ONECONTEXT_ANTIGRAVITY_APP_DIR', 'ONECONTEXT_CLAUDE_JSON']) delete env[k];
  for (const id of [...ORIGINAL, ...NEWER]) delete env[ORIGINAL_ENV[id] || envName(id)];
  const add = (id, v) => { dirs[id] = path.join(base, 'tools', id); env[v] = dirs[id]; if (create) fs.mkdirSync(dirs[id], { recursive: true }); };
  if (original) {
    for (const [id, v] of Object.entries(ORIGINAL_ENV)) add(id, v);
    dirs.antigravity = path.join(dirs.gemini, 'config');
    if (create) fs.mkdirSync(dirs.antigravity, { recursive: true });
  }
  if (newer) for (const id of NEWER) add(id, envName(id));
  return { base, dirs, env, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
const cli = (args, env) => spawnSync(process.execPath, [BIN, ...args], { env, cwd: env.ONECONTEXT_PROJECT_DIR, encoding: 'utf8', timeout: 90000 });
const INSTALL = ['install', '--no-daemon', '--no-menubar', '--no-learn'];
const read = (f) => fs.readFileSync(f, 'utf8');
const readJ = (f) => JSON.parse(read(f));
const exists = (f) => fs.existsSync(f);
const stripC = (s) => JSON.parse(s.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/,(\s*[}\]])/g, '$1'));
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return s; };
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const inspect = (env) => {
  const code = `import('${path.join(ROOT, 'src', 'cli', 'installer.mjs').replaceAll('\\', '\\\\')}').then((m) => process.stdout.write(JSON.stringify(m.inspectTools({}))))`;
  const r = spawnSync(process.execPath, ['-e', code], { env, cwd: env.ONECONTEXT_PROJECT_DIR, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
/** Every file under a dir with its sha256 (idempotency snapshots). */
function snap(dir) {
  const out = {};
  const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else out[p] = hashOf(p); } };
  if (exists(dir)) walk(dir);
  return out;
}

// Zero-dependency validators for the subsets OneContext writes. They throw on anything malformed.
/** Minimal TOML: [table], [[array.table]], key = string | bool | int | [strings] | { k = "v" }. */
function parseToml(src) {
  const root = {};
  let cur = root;
  const at = (keys, arr) => {
    let o = root;
    keys.slice(0, -1).forEach((k) => { o[k] ??= {}; o = Array.isArray(o[k]) ? o[k][o[k].length - 1] : o[k]; });
    const last = keys[keys.length - 1];
    if (arr) { o[last] ??= []; assert.ok(Array.isArray(o[last]), `[[${keys.join('.')}]] is not an array`); o[last].push({}); return o[last][o[last].length - 1]; }
    assert.ok(!(last in o) || (typeof o[last] === 'object' && !Object.keys(o[last]).length), `table [${keys.join('.')}] defined twice`);
    o[last] ??= {};
    return o[last];
  };
  const value = (v) => {
    v = v.trim();
    if (v.startsWith('{')) return Object.fromEntries(v.slice(1, -1).split(',').filter((p) => p.trim()).map((p) => { const [k, ...r] = p.split('='); return [k.trim(), value(r.join('='))]; }));
    return JSON.parse(v);
  };
  for (const raw of src.split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    let m;
    if ((m = /^\[\[([\w.-]+)\]\]$/.exec(l))) cur = at(m[1].split('.'), true);
    else if ((m = /^\[([\w.-]+)\]$/.exec(l))) cur = at(m[1].split('.'), false);
    else if ((m = /^([\w-]+)\s*=\s*(.+)$/.exec(l))) { assert.ok(!(m[1] in cur), `duplicate key ${m[1]}`); cur[m[1]] = value(m[2]); }
    else throw new Error(`bad TOML line: ${raw}`);
  }
  return root;
}
/** Minimal block-style YAML: nested mappings, "- item" lists of scalars, scalar values (JSON-quoted or bare). */
function parseYaml(src) {
  const lines = src.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
  let i = 0;
  const ind = (l) => /^ */.exec(l)[0].length;
  const scalar = (v) => { v = v.trim(); if (/^".*"$/.test(v)) return JSON.parse(v); if (v === 'true' || v === 'false') return v === 'true'; if (/^-?\d+$/.test(v)) return Number(v); return v; };
  function block(level) {
    if (lines[i].trim().startsWith('- ')) {
      const arr = [];
      while (i < lines.length && ind(lines[i]) === level && lines[i].trim().startsWith('- ')) arr.push(scalar(lines[i++].trim().slice(2)));
      return arr;
    }
    const obj = {};
    while (i < lines.length && ind(lines[i]) === level) {
      const m = /^\s*([\w.-]+):(?:\s+(.*))?$/.exec(lines[i]);
      if (!m) throw new Error(`bad YAML line: ${lines[i]}`);
      assert.ok(!(m[1] in obj), `duplicate YAML key ${m[1]}`);
      i++;
      if (m[2] !== undefined && m[2] !== '') obj[m[1]] = scalar(m[2]);
      else obj[m[1]] = i < lines.length && ind(lines[i]) > level ? block(ind(lines[i])) : null;
    }
    if (i < lines.length && ind(lines[i]) > level) throw new Error(`bad YAML indent: ${lines[i]}`);
    return obj;
  }
  return lines.length ? block(0) : {};
}

const ARGS = [BIN, 'mcp'];
const ENV = (e) => ({ ONECONTEXT_HOME: e.dirs.home });
const plain = (e) => ({ command: 'node', args: ARGS, env: ENV(e) });

/** User files for the newer agents that must survive install, and come back byte for byte on uninstall. */
function seedNewer(e) {
  const d = e.dirs, files = {};
  const s = (f, text) => { files[f] = put(f, text); };
  s(path.join(d.pi, 'mcp.json'), JSON.stringify({ mcpServers: { mine: { command: 'x' } } }, null, 2) + '\n');
  s(path.join(d.pi, 'AGENTS.md'), '# Pi rules\n\nBe brief.\n');
  s(path.join(d.muse, 'settings.json'), JSON.stringify({ theme: 'dark', mcp_servers: { other: { transport: 'stdio', command: 'y' } } }, null, 2) + '\n');
  s(path.join(d.qwen, 'settings.json'), JSON.stringify({ model: { name: 'qwen3-coder' }, mcpServers: { git: { command: 'git-mcp' } } }, null, 2) + '\n');
  s(path.join(d.codewhale, 'mcp.json'), JSON.stringify({ mcpServers: { figma: { command: 'figma' } } }, null, 2) + '\n');
  s(path.join(d.junie, 'mcp', 'mcp.json'), JSON.stringify({ mcpServers: {} }, null, 2) + '\n');
  s(path.join(d.kilo, 'kilo.jsonc'), '{\n  // my kilo config\n  "$schema": "https://kilo.ai/config.json",\n  "mcp": {\n    /* keep me */\n    "mine": { "type": "local", "command": ["x"], "enabled": true },\n  },\n}\n');
  s(path.join(d.kilo, 'AGENTS.md'), 'Kilo rules.\n');
  s(path.join(d.qoder, 'settings.json'), JSON.stringify({ permissions: { allow: ['Read'] } }, null, 2) + '\n');
  s(path.join(d.crow, 'config.yaml'), 'model: claude\nmax_steps: 40\n');
  s(path.join(d['fast-agent'], 'fast-agent.yaml'), 'default_model: haiku\nmcp:\n  servers:\n    fetch:\n      command: "uvx"\n      args:\n        - "mcp-server-fetch"\nlogger:\n  level: info\n');
  s(path.join(d.poolside, 'settings.yaml'), 'theme: dark\nmcp_servers:\n  other:\n    command: "x"\n');
  s(path.join(d.vibe, 'config.toml'), 'active_model = "devstral"\n\n[[mcp_servers]]\nname = "other"\ntransport = "stdio"\ncommand = "x"\n');
  s(path.join(d.sigit, 'mcp.toml'), '[[server]]\nname = "files"\ncommand = "fs-mcp"\nenabled = true\n');
  s(path.join(d.vtcode, 'vtcode.toml'), '[agent]\nprovider = "openai"\n\n[mcp]\nenabled = true\n');
  s(path.join(d.grok, 'config.toml'), 'model = "grok-4"\n\n[mcp_servers.other]\ncommand = "x"\n');
  s(path.join(d.autohand, 'config.json'), JSON.stringify({ provider: 'openrouter', mcp: { servers: [{ name: 'files', transport: 'stdio', command: 'fs' }] }, ui: { theme: 'dark' } }, null, 2) + '\n');
  return files;
}

// Where each newer agent's OneContext entry lives once installed, and how to read it back.
const CONFIG = {
  pi: (d) => ['json', path.join(d, 'mcp.json')], omp: (d) => ['json', path.join(d, 'mcp.json')], muse: (d) => ['json', path.join(d, 'settings.json')],
  fx: (d) => ['json', path.join(d, 'mcp.json')], qwen: (d) => ['json', path.join(d, 'settings.json')], kimi: (d) => ['json', path.join(d, 'mcp.json')],
  auggie: (d) => ['json', path.join(d, 'settings.json')], cortex: (d) => ['json', path.join(d, 'mcp.json')], crow: (d) => ['yaml', path.join(d, 'config.yaml')],
  deepagents: (d) => ['json', path.join(d, '.mcp.json')], codewhale: (d) => ['json', path.join(d, 'mcp.json')], 'fast-agent': (d) => ['yaml', path.join(d, 'fast-agent.yaml')],
  junie: (d) => ['json', path.join(d, 'mcp', 'mcp.json')], kilo: (d) => ['jsonc', path.join(d, 'kilo.jsonc')], minion: (d) => ['json', path.join(d, 'mcp.json')],
  vibe: (d) => ['toml', path.join(d, 'config.toml')], poolside: (d) => ['yaml', path.join(d, 'settings.yaml')], qoder: (d) => ['json', path.join(d, 'settings.json')],
  sigit: (d) => ['toml', path.join(d, 'mcp.toml')], stakpak: (d) => ['toml', path.join(d, 'mcp.toml')], vtcode: (d) => ['toml', path.join(d, 'vtcode.toml')],
  autohand: (d) => ['json', path.join(d, 'config.json')], grok: (d) => ['toml', path.join(d, 'config.toml')],
};
const RULES = ['pi', 'fx', 'junie', 'kilo', 'qoder'];
function load(id, dir) {
  const [kind, file] = CONFIG[id](dir);
  const src = read(file);
  return { file, src, doc: kind === 'json' ? JSON.parse(src) : kind === 'jsonc' ? stripC(src) : kind === 'toml' ? parseToml(src) : parseYaml(src) };
}
/** The OneContext entry each agent should end up with (and only one of it). */
function entryOf(id, doc) {
  const one = (list) => { const m = (list || []).filter((s) => s.name === 'onecontext'); assert.equal(m.length, 1, `${id}: exactly one onecontext entry`); return m[0]; };
  switch (id) {
    case 'muse': return doc.mcp_servers.onecontext;
    case 'codewhale': return (doc.servers || doc.mcpServers).onecontext;
    case 'kilo': return doc.mcp.onecontext;
    case 'crow': return doc.mcpServers.onecontext;
    case 'fast-agent': return doc.mcp.servers.onecontext;
    case 'poolside': return doc.mcp_servers.onecontext;
    case 'vibe': return one(doc.mcp_servers);
    case 'sigit': return one(doc.server);
    case 'vtcode': return one(doc.mcp.providers);
    case 'autohand': return one(doc.mcp.servers);
    case 'grok': return doc.mcp_servers.onecontext;
    default: return doc.mcpServers.onecontext;
  }
}
const EXPECT = (e) => ({
  pi: plain(e), fx: plain(e), qwen: plain(e), kimi: plain(e), auggie: plain(e), deepagents: plain(e), junie: plain(e), qoder: plain(e),
  omp: { type: 'stdio', ...plain(e) }, cortex: { type: 'stdio', ...plain(e) },
  muse: { transport: 'stdio', ...plain(e) },
  codewhale: { ...plain(e), disabled: false }, minion: { ...plain(e), disabled: false },
  kilo: { type: 'local', command: ['node', ...ARGS], enabled: true, environment: ENV(e) },
  crow: { transport: 'stdio', ...plain(e) }, 'fast-agent': plain(e), poolside: plain(e),
  vibe: { name: 'onecontext', transport: 'stdio', ...plain(e) },
  sigit: { name: 'onecontext', command: 'node', args: ARGS, enabled: true, env: ENV(e) },
  stakpak: plain(e),
  vtcode: { name: 'onecontext', enabled: true, ...plain(e) },
  autohand: { name: 'onecontext', transport: 'stdio', ...plain(e) },
  grok: { command: 'node', args: ARGS, enabled: true, env: ENV(e) },
});

// ------------------------------------------------------------------ tests
test('TARGETS has 42 unique ids: the original 19 in order, then the 23 newer agents', async () => {
  const m = await import(path.join(ROOT, 'src', 'cli', 'installer.mjs'));
  assert.deepEqual(m.TARGETS, [...ORIGINAL, ...NEWER]);
  assert.equal(new Set(m.TARGETS).size, 42);
  for (const id of NEWER) {
    assert.equal(m.TARGET_META[id].tier, 'mcp', id);
    assert.deepEqual(m.TARGET_META[id].capabilities, RULES.includes(id) ? ['mcp', 'AGENTS.md'] : ['mcp'], id);
  }
});

test('install wires all 42 in one shot; every new config parses; re-install is a no-op; uninstall restores every user file', () => {
  const e = mkEnv();
  try {
    const user = seedNewer(e);
    const r = cli(INSTALL, e.env);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    for (const t of [...ORIGINAL, ...NEWER]) assert.match(r.stdout, new RegExp(`\\n  ${reEsc(t)}\\s+: wired`), `${t} wired`);
    assert.doesNotMatch(r.stdout, /not detected/);
    assert.doesNotMatch(r.stderr, /FAILED/);

    const want = EXPECT(e);
    for (const id of NEWER) {
      const { doc } = load(id, e.dirs[id]);
      assert.deepEqual(entryOf(id, doc), want[id], id);
    }
    // Sibling config survives install.
    assert.deepEqual(readJ(path.join(e.dirs.pi, 'mcp.json')).mcpServers.mine, { command: 'x' });
    assert.match(read(path.join(e.dirs.pi, 'AGENTS.md')), /^# Pi rules\n\nBe brief\.\n\n<!-- onecontext:start -->/);
    for (const id of RULES) assert.match(read(path.join(e.dirs[id], 'AGENTS.md')), /<!-- onecontext:start -->[\s\S]*onecontext_recall[\s\S]*<!-- onecontext:end -->/, id);
    const muse = readJ(path.join(e.dirs.muse, 'settings.json'));
    assert.equal(muse.schema_version, 1); assert.equal(muse.theme, 'dark'); assert.ok(muse.mcp_servers.other);
    assert.deepEqual(readJ(path.join(e.dirs.qwen, 'settings.json')).model, { name: 'qwen3-coder' });
    const cw = readJ(path.join(e.dirs.codewhale, 'mcp.json'));
    assert.ok(!('servers' in cw), 'CodeWhale: never servers and mcpServers in one file'); assert.ok(cw.mcpServers.figma);
    const kiloSrc = read(path.join(e.dirs.kilo, 'kilo.jsonc'));
    assert.ok(kiloSrc.includes('// my kilo config') && kiloSrc.includes('/* keep me */'), 'Kilo JSONC comments kept');
    assert.ok(stripC(kiloSrc).mcp.mine);
    const fa = load('fast-agent', e.dirs['fast-agent']).doc;
    assert.equal(fa.default_model, 'haiku'); assert.deepEqual(fa.mcp.servers.fetch, { command: 'uvx', args: ['mcp-server-fetch'] }); assert.deepEqual(fa.logger, { level: 'info' });
    assert.equal(load('crow', e.dirs.crow).doc.max_steps, 40);
    assert.deepEqual(load('poolside', e.dirs.poolside).doc.mcp_servers.other, { command: 'x' });
    const vibe = load('vibe', e.dirs.vibe).doc;
    assert.equal(vibe.active_model, 'devstral'); assert.deepEqual(vibe.mcp_servers.map((s) => s.name), ['other', 'onecontext']);
    assert.deepEqual(load('sigit', e.dirs.sigit).doc.server.map((s) => s.name), ['files', 'onecontext']);
    const vt = load('vtcode', e.dirs.vtcode).doc;
    assert.equal(vt.agent.provider, 'openai'); assert.equal(vt.mcp.enabled, true);
    const grok = load('grok', e.dirs.grok).doc;
    assert.equal(grok.model, 'grok-4'); assert.deepEqual(grok.mcp_servers.other, { command: 'x' });
    const ah = readJ(path.join(e.dirs.autohand, 'config.json'));
    assert.equal(ah.provider, 'openrouter'); assert.deepEqual(ah.ui, { theme: 'dark' }); assert.equal(ah.mcp.enabled, true);
    assert.deepEqual(ah.mcp.servers.map((s) => s.name), ['files', 'onecontext']);
    // One .onecontext.bak per user file touched; none for files OneContext created.
    for (const f of Object.keys(user)) if (!f.endsWith('.md')) assert.ok(exists(f + '.onecontext.bak'), `${f} backed up`);
    assert.ok(!exists(path.join(e.dirs.kimi, 'mcp.json.onecontext.bak')));

    // Idempotent: a second install changes no byte in any newer agent's dir (the original 19 are
    // covered by universal-install.test.mjs).
    const snapNew = () => Object.assign({}, ...NEWER.map((id) => snap(e.dirs[id])));
    const first = snapNew();
    const r2 = cli(INSTALL, e.env);
    assert.equal(r2.status, 0, r2.stderr);
    assert.deepEqual(snapNew(), first);
    for (const id of NEWER) entryOf(id, load(id, e.dirs[id]).doc); // still exactly one entry each

    // Uninstall: user files come back byte for byte; files OneContext created are gone.
    const u = cli(['uninstall'], e.env);
    assert.equal(u.status, 0, u.stderr);
    for (const [f, s] of Object.entries(user)) assert.equal(read(f), s, `${f} restored`);
    for (const id of NEWER) {
      const [, file] = CONFIG[id](e.dirs[id]);
      if (!user[file]) assert.ok(!exists(file), `${id}: created ${file} removed`);
    }
    for (const id of RULES) if (!user[path.join(e.dirs[id], 'AGENTS.md')]) assert.ok(!exists(path.join(e.dirs[id], 'AGENTS.md')), `${id} AGENTS.md removed`);
    // Uninstall twice is harmless.
    assert.equal(cli(['uninstall'], e.env).status, 0);
    for (const [f, s] of Object.entries(user)) assert.equal(read(f), s);
  } finally { e.cleanup(); }
});

test('fresh dirs: each newer agent gets a valid config from nothing, and uninstall leaves the dir empty', () => {
  const e = mkEnv({ original: false });
  try {
    const r = cli([...INSTALL, '--only', NEWER.join(',')], e.env);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const want = EXPECT(e);
    for (const id of NEWER) assert.deepEqual(entryOf(id, load(id, e.dirs[id]).doc), want[id], id);
    assert.deepEqual(readJ(path.join(e.dirs.muse, 'settings.json')).schema_version, 1, 'Muse seeded with schema_version 1');
    assert.ok(readJ(path.join(e.dirs.codewhale, 'mcp.json')).servers.onecontext, 'CodeWhale defaults to servers');
    assert.ok(!('mcpServers' in readJ(path.join(e.dirs.codewhale, 'mcp.json'))));
    assert.equal(cli(['uninstall', '--only', NEWER.join(',')], e.env).status, 0);
    for (const id of NEWER) assert.deepEqual(fs.readdirSync(e.dirs[id]).filter((n) => n !== 'mcp'), [], `${id} dir left empty`);
    assert.deepEqual(fs.readdirSync(path.join(e.dirs.junie, 'mcp')), []);
  } finally { e.cleanup(); }
});

test('inspectTools: total 42, newer agents detected only via their override dir, wired after install', () => {
  const e = mkEnv();
  try {
    let tools = inspectTools(e);
    assert.equal(tools.length, 42);
    assert.deepEqual(tools.map((t) => t.id), [...ORIGINAL, ...NEWER]);
    for (const t of tools) {
      assert.deepEqual(Object.keys(t), ['id', 'name', 'detected', 'wired', 'capabilities', 'tier', 'configPath']);
      assert.equal(t.detected, true, t.id);
      assert.equal(t.wired, false, t.id);
    }
    const by = Object.fromEntries(tools.map((t) => [t.id, t]));
    for (const id of NEWER) assert.equal(by[id].configPath, CONFIG[id](e.dirs[id])[1], id);
    assert.equal(by.grok.name, 'Grok Build'); assert.equal(by['fast-agent'].name, 'fast-agent');
    assert.equal(cli(INSTALL, e.env).status, 0);
    tools = inspectTools(e);
    assert.deepEqual(tools.filter((t) => !t.wired).map((t) => t.id), []);
    assert.equal(tools.filter((t) => t.wired).length, 42);
    assert.equal(cli(['uninstall'], e.env).status, 0);
    assert.deepEqual(inspectTools(e).filter((t) => NEWER.includes(t.id) && t.wired).map((t) => t.id), []);
  } finally { e.cleanup(); }
  function inspectTools(env) { return inspect(env.env); }
});

test('isolation: without ONECONTEXT_<ID>_DIR no newer agent is detected, even with its CLI on PATH and its dir in $HOME', () => {
  const e = mkEnv({ newer: false, original: false });
  try {
    const bin = path.join(e.base, 'bin');
    const names = ['pi', 'omp', 'muse', 'fx', 'qwen', 'kimi', 'auggie', 'cortex', 'crow-cli', 'deepagents', 'codewhale', 'fast-agent', 'junie', 'kilo', 'mcode', 'vibe', 'pool', 'qodercli', 'sigit', 'stakpak', 'vtcode', 'autohand', 'grok'];
    for (const n of names) { put(path.join(bin, n), '#!/bin/sh\nexit 0\n'); fs.chmodSync(path.join(bin, n), 0o755); }
    for (const d of ['.qwen', '.kimi', '.grok', '.vibe', '.config/kilo', '.autohand']) fs.mkdirSync(path.join(e.dirs.user, d), { recursive: true });
    fs.mkdirSync(path.join(e.dirs.project, '.fast-agent'), { recursive: true });
    const env = { ...e.env, PATH: `${bin}${path.delimiter}${e.env.PATH}`, GROK_HOME: path.join(e.dirs.user, '.grok') };
    const tools = inspect(env).filter((t) => NEWER.includes(t.id));
    assert.equal(tools.length, 23);
    for (const t of tools) { assert.equal(t.detected, false, t.id); assert.equal(t.wired, false, t.id); }
    const r = cli(INSTALL, env);
    assert.equal(r.status, 0, r.stderr);
    for (const id of NEWER) assert.doesNotMatch(r.stdout, new RegExp(`\\n  ${reEsc(id)}\\s+: wired`), id);
    assert.deepEqual(fs.readdirSync(path.join(e.dirs.project, '.fast-agent')), []);
    for (const d of ['.qwen', '.kimi', '.grok', '.vibe', '.config/kilo', '.autohand']) assert.deepEqual(fs.readdirSync(path.join(e.dirs.user, d)), [], d);
  } finally { e.cleanup(); }
});

test('edge cases: CodeWhale key choice, Muse schema_version, Kilo/Stakpak file choice, hand-written and inline entries', () => {
  const e = mkEnv({ original: false });
  try {
    const d = e.dirs;
    // Muse keeps a schema_version the user already set; uninstall leaves it.
    const muse = put(path.join(d.muse, 'settings.json'), '{\n  "schema_version": 2\n}\n');
    // Kilo uses kilo.json when only kilo.json exists; Stakpak uses mcp.json when only mcp.json exists.
    const kilo = put(path.join(d.kilo, 'kilo.json'), JSON.stringify({ mcp: {} }, null, 2) + '\n');
    const stak = put(path.join(d.stakpak, 'mcp.json'), JSON.stringify({ mcpServers: { a: { command: 'a' } } }, null, 2) + '\n');
    // Hand-written entries outside the markers are left as is.
    const grok = put(path.join(d.grok, 'config.toml'), '[mcp_servers.onecontext]\ncommand = "mine"\n');
    const vibe = put(path.join(d.vibe, 'config.toml'), '[[mcp_servers]]\nname = "onecontext"\ncommand = "mine"\n');
    const pool = put(path.join(d.poolside, 'settings.yaml'), 'mcp_servers:\n  onecontext:\n    command: "mine"\n');
    // Inline server lists cannot take a new table or key: reported as manual, file untouched.
    const sigit = put(path.join(d.sigit, 'mcp.toml'), 'server = []\n');
    const crow = put(path.join(d.crow, 'config.yaml'), 'mcpServers: {}\n');
    // Broken files fail just that agent, untouched.
    const qwen = put(path.join(d.qwen, 'settings.json'), '{ not json');
    const auto = put(path.join(d.autohand, 'config.json'), JSON.stringify({ mcp: { servers: { bad: true } } }));
    // CodeWhale with both keys: writes under servers, never adds a second container.
    put(path.join(d.codewhale, 'mcp.json'), JSON.stringify({ servers: {} }, null, 2) + '\n');

    const r = cli([...INSTALL, '--only', NEWER.join(',')], e.env);
    assert.equal(r.status, 1, 'two broken files fail the run');
    assert.match(r.stderr, /qwen\s+: FAILED .*not valid JSON/);
    assert.match(r.stderr, /autohand\s+: FAILED .*non-array mcp\.servers/);
    assert.equal(read(path.join(d.qwen, 'settings.json')), qwen);
    assert.equal(read(path.join(d.autohand, 'config.json')), auto);
    assert.match(r.stdout, /sigit\s+: manual/); assert.match(r.stdout, /crow\s+: manual/);
    assert.equal(read(path.join(d.sigit, 'mcp.toml')), sigit); assert.equal(read(path.join(d.crow, 'config.yaml')), crow);
    assert.equal(read(path.join(d.grok, 'config.toml')), grok); assert.equal(read(path.join(d.vibe, 'config.toml')), vibe); assert.equal(read(path.join(d.poolside, 'settings.yaml')), pool);
    assert.match(r.stdout, /already defines \[mcp_servers\.onecontext\] by hand/);

    const m = readJ(path.join(d.muse, 'settings.json'));
    assert.equal(m.schema_version, 2); assert.ok(m.mcp_servers.onecontext);
    assert.ok(readJ(path.join(d.kilo, 'kilo.json')).mcp.onecontext); assert.ok(!exists(path.join(d.kilo, 'kilo.jsonc')));
    assert.ok(readJ(path.join(d.stakpak, 'mcp.json')).mcpServers.onecontext); assert.ok(!exists(path.join(d.stakpak, 'mcp.toml')));
    const cw = readJ(path.join(d.codewhale, 'mcp.json'));
    assert.ok(cw.servers.onecontext); assert.ok(!('mcpServers' in cw));

    const tools = Object.fromEntries(inspect(e.env).map((t) => [t.id, t]));
    assert.equal(tools.kilo.configPath, path.join(d.kilo, 'kilo.json'));
    assert.equal(tools.stakpak.configPath, path.join(d.stakpak, 'mcp.json'));
    assert.equal(tools.stakpak.wired, true); assert.equal(tools.kilo.wired, true);

    // The two deliberately broken files make uninstall report FAILED (exit 1) and stay untouched.
    const u = cli(['uninstall', '--only', NEWER.join(',')], e.env);
    assert.equal(u.status, 1, u.stdout + u.stderr);
    assert.match(u.stderr, /qwen\s+: FAILED .*not valid JSON/);
    assert.match(u.stderr, /autohand\s+: FAILED .*non-array mcp\.servers/);
    assert.equal((u.stderr.match(/FAILED/g) || []).length, 2, u.stderr);
    assert.equal(read(path.join(d.qwen, 'settings.json')), qwen);
    assert.equal(read(path.join(d.autohand, 'config.json')), auto);
    assert.equal(read(path.join(d.muse, 'settings.json')), muse);
    assert.equal(read(path.join(d.kilo, 'kilo.json')), kilo);
    assert.equal(read(path.join(d.stakpak, 'mcp.json')), stak);
    assert.equal(read(path.join(d.grok, 'config.toml')), grok, 'hand-written entry never removed');
    assert.equal(read(path.join(d.vibe, 'config.toml')), vibe);
    assert.equal(read(path.join(d.poolside, 'settings.yaml')), pool);
    assert.deepEqual(readJ(path.join(d.codewhale, 'mcp.json')), { servers: {} });
  } finally { e.cleanup(); }
});

test('CodeWhale: uninstall removes the entry from whichever key holds it', () => {
  const e = mkEnv({ original: false });
  try {
    const f = path.join(e.dirs.codewhale, 'mcp.json');
    put(f, JSON.stringify({ servers: { onecontext: { command: 'old' }, keep: { command: 'k' } } }, null, 2) + '\n');
    assert.equal(cli(['uninstall', '--only', 'codewhale'], e.env).status, 0);
    assert.deepEqual(readJ(f), { servers: { keep: { command: 'k' } } });
    put(f, JSON.stringify({ mcpServers: { onecontext: { command: 'old' } }, keep: 1 }, null, 2) + '\n');
    assert.equal(cli(['uninstall', '--only', 'codewhale'], e.env).status, 0);
    assert.deepEqual(readJ(f), { keep: 1 });
  } finally { e.cleanup(); }
});

test('YAML nesting: fast-agent gets mcp.servers created inside the markers, and an existing mcp: without servers is extended', () => {
  const e = mkEnv({ original: false });
  try {
    const f = path.join(e.dirs['fast-agent'], 'fast-agent.yaml');
    const src = put(f, 'default_model: haiku\nmcp:\n  name: x\n');
    assert.equal(cli([...INSTALL, '--only', 'fast-agent'], e.env).status, 0);
    const doc = parseYaml(read(f));
    assert.equal(doc.mcp.name, 'x'); assert.deepEqual(doc.mcp.servers.onecontext, plain(e));
    assert.equal(cli([...INSTALL, '--only', 'fast-agent'], e.env).status, 0);
    assert.equal((read(f).match(/^\s+onecontext:/gm) || []).length, 1, 'no duplicate on re-install');
    assert.equal(cli(['uninstall', '--only', 'fast-agent'], e.env).status, 0);
    assert.equal(read(f), src);
  } finally { e.cleanup(); }
});

test('dry run writes nothing for any newer agent', () => {
  const e = mkEnv({ original: false });
  try {
    const r = cli([...INSTALL, '--dry-run', '--only', NEWER.join(',')], e.env);
    assert.equal(r.status, 0, r.stderr);
    for (const id of NEWER) { assert.match(r.stdout, new RegExp(`\\n  ${reEsc(id)}\\s+: plan`), id); assert.deepEqual(fs.readdirSync(e.dirs[id]), [], id); }
  } finally { e.cleanup(); }
});

test('all 42 stay connected: a running daemon puts back entries another program wiped, but never after an uninstall', async () => {
  const e = mkEnv(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const env = { ...e.env, ONECONTEXT_PORT: String(47000 + (process.pid % 900)), ONECONTEXT_REPO_SWEEP_MS: '400', ONECONTEXT_DB_SYNC: '0' };
  const tools = path.join(e.base, 'tools'), files = () => fs.readdirSync(tools, { recursive: true }).map((f) => path.join(tools, f)).filter((f) => fs.statSync(f).isFile());
  const wired = () => inspect(env).filter((t) => t.wired).map((t) => t.id).sort();
  const until = async (ok, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (ok()) return true; return ok(); };
  put(path.join(e.dirs.cursor, 'mcp.json'), JSON.stringify({ mcpServers: { mine: { command: 'x' } } }));
  const before = new Map(files().map((f) => [f, fs.readFileSync(f)]));
  assert.equal(cli(INSTALL, env).status, 0);
  const all = wired(); assert.equal(all.length, 42);
  const daemon = spawn(process.execPath, [BIN, 'daemon', 'run', '--quiet'], { env, cwd: e.dirs.project, stdio: 'ignore' });
  const state = () => { try { return readJ(path.join(e.dirs.home, 'tools-wired.json')).tools; } catch { return {}; } };
  try {
    assert.ok(await until(() => Object.keys(state()).length === 42, 20000), 'all 42 are watched');
    const pieces = Object.fromEntries(Object.entries(state()).map(([id, t]) => [id, t.pieces]));
    assert.ok(['claude', 'codex', 'antigravity', 'cursor', 'gemini'].every((id) => pieces[id].some((p) => p.startsWith('hooks:'))), 'hooks are watched too');
    // A settings sync puts every tool's files back to how they were before OneContext.
    for (const f of files()) if (before.has(f)) fs.writeFileSync(f, before.get(f)); else fs.rmSync(f);
    assert.deepEqual(wired(), []);
    const back = await until(() => Object.values(state()).every((t) => t.restoredAt), 60000);
    assert.ok(back, 'not back: ' + Object.entries(state()).filter(([, t]) => !t.restoredAt).map(([id]) => id).join(', '));
    assert.deepEqual(wired(), all);
    assert.deepEqual(Object.fromEntries(Object.entries(state()).map(([id, t]) => [id, t.pieces])), pieces, 'hooks came back with it');
    assert.equal(readJ(path.join(e.dirs.cursor, 'mcp.json')).mcpServers.mine.command, 'x', 'your own servers are kept');
    // The user's choice wins.
    assert.equal(cli(['uninstall', '--only', 'cursor,zed'], env).status, 0);
    await sleep(3000);
    assert.deepEqual(wired(), all.filter((id) => !['cursor', 'zed'].includes(id)));
    assert.equal(cli(['uninstall'], env).status, 0);
    await sleep(3000);
    assert.deepEqual(wired(), []);
  } finally { daemon.kill('SIGKILL'); await sleep(200); e.cleanup(); }
});

test('keep connected: one missed look is ignored, a second removal is respected, a broken config is left alone', async () => {
  const { keepToolsWired, readTools } = await import('../src/core/keep-wired.mjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-keep-'));
  try {
    let have = ['mcp', 'hooks:a'], runs = 0, works = true;
    const look = (min) => keepToolsWired({ home, now: min * 60e3, inspect: () => [{ id: 'cursor', detected: true }], pieces: () => have, rewire: async () => { runs++; if (works) have = ['mcp', 'hooks:a']; } });
    await look(1); have = ['mcp']; assert.deepEqual(await look(2), [], 'the tool may be writing its file'); have = ['mcp', 'hooks:a']; await look(3); assert.equal(runs, 0);
    have = ['mcp']; await look(4); assert.deepEqual(await look(5), ['cursor'], 'only the hooks were lost');
    have = []; await look(6); assert.deepEqual(await look(7), []); assert.equal(runs, 1); assert.ok(readTools(home).cursor.stopped);
    for (const m of [8, 30, 90]) await look(m); assert.equal(runs, 1, 'left off for good');
    have = ['mcp', 'hooks:a']; await look(91); assert.ok(!readTools(home).cursor.stopped, 'watched again once the user connects it');
    works = false; have = []; for (let m = 200; m < 220; m++) await look(m); assert.equal(runs, 4, 'three tries, then no more');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('nothing in the real home (or this repo) changed during these tests', () => {
  for (const f of REAL_FILES) assert.equal(hashOf(f), BEFORE.files[f], f);
  for (const d of REAL_DIRS) assert.equal(fs.existsSync(d), BEFORE.dirs[d], d);
});
