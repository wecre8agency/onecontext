// Universal installer: the original 19 AI tools wired from one command, in throwaway dirs only
// (the 23 newer agents of the 42 are covered by all-42-agents.test.mjs).
// Every run sets ONECONTEXT_HOME + ONECONTEXT_NO_EXTERNAL and an explicit dir per tool, and the
// last test checks that nothing in the real home changed.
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

// ------------------------------------------------------------------ real-home guard
const REAL_FILES = [
  '.claude/settings.json', '.claude/CLAUDE.md', '.gemini/settings.json', '.gemini/config/mcp_config.json', '.gemini/antigravity/mcp_config.json',
  '.codeium/windsurf/mcp_config.json', '.codeium/windsurf/memories/global_rules.md', '.copilot/mcp-config.json', '.config/zed/settings.json',
  '.continue/mcpServers/onecontext.yaml', '.kiro/settings/mcp.json', '.factory/mcp.json', '.config/goose/config.yaml', '.config/amp/settings.json',
  'Library/Application Support/Code/User/mcp.json', 'Library/LaunchAgents/com.wecre8agency.onecontext.daemon.plist',
  '.onecontext/install-manifest.json', '.onecontext/proxy-optout',
].map((f) => path.join(REAL, f));
const hashOf = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return null; } };
const realOnecontextKeys = () => {
  // ~/.claude.json and Claude Desktop's config are rewritten by the apps themselves; only our key matters.
  const keys = (f, k = 'mcpServers') => { try { return Object.hasOwn(JSON.parse(fs.readFileSync(f, 'utf8'))[k] || {}, 'onecontext'); } catch { return null; } };
  return { claudeJson: keys(path.join(REAL, '.claude.json')), desktop: keys(path.join(REAL, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')) };
};
const BEFORE = { files: Object.fromEntries(REAL_FILES.map((f) => [f, hashOf(f)])), keys: realOnecontextKeys() };

// ------------------------------------------------------------------ fixtures
const DIRS = {
  claude: 'ONECONTEXT_CLAUDE_DIR', 'claude-desktop': 'ONECONTEXT_CLAUDE_DESKTOP_DIR', codex: 'ONECONTEXT_CODEX_DIR', cursor: 'ONECONTEXT_CURSOR_DIR',
  windsurf: 'ONECONTEXT_WINDSURF_DIR', vscode: 'ONECONTEXT_VSCODE_DIR', copilot: 'ONECONTEXT_COPILOT_DIR', cline: 'ONECONTEXT_CLINE_DIR', roo: 'ONECONTEXT_ROO_DIR',
  gemini: 'ONECONTEXT_GEMINI_DIR', opencode: 'ONECONTEXT_OPENCODE_DIR', zed: 'ONECONTEXT_ZED_DIR', continue: 'ONECONTEXT_CONTINUE_DIR', kiro: 'ONECONTEXT_KIRO_DIR',
  factory: 'ONECONTEXT_FACTORY_DIR', goose: 'ONECONTEXT_GOOSE_DIR', amp: 'ONECONTEXT_AMP_DIR', hermes: 'ONECONTEXT_HERMES_DIR',
};
const ALL = ['claude', 'claude-desktop', 'codex', 'antigravity', 'cursor', 'windsurf', 'vscode', 'copilot', 'cline', 'roo', 'gemini', 'opencode', 'zed', 'continue', 'kiro', 'factory', 'goose', 'amp', 'hermes'];

function mkEnv({ create = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-universal-'));
  const mk = (n) => { const p = path.join(base, n); fs.mkdirSync(p, { recursive: true }); return p; };
  const dirs = { home: mk('home'), project: mk('project'), user: mk('user') };
  const env = { ...process.env, HOME: dirs.user, USERPROFILE: dirs.user, ONECONTEXT_HOME: dirs.home, ONECONTEXT_PROJECT_DIR: dirs.project,
    ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1', ONECONTEXT_NO_EXTERNAL: '1', ONECONTEXT_NO_GLOBAL_INSTALL: '1', ONECONTEXT_NO_MENUBAR: '1', TMPDIR: '/tmp' };
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'COPILOT_HOME', 'HERMES_HOME', 'XDG_CONFIG_HOME', 'APPDATA', 'ONECONTEXT_ANTIGRAVITY_DIR', 'ONECONTEXT_ANTIGRAVITY_APP_DIR', 'ONECONTEXT_CLAUDE_JSON']) delete env[k];
  for (const [t, v] of Object.entries(DIRS)) { dirs[t] = path.join(base, 'tools', t); env[v] = dirs[t]; if (create) fs.mkdirSync(dirs[t], { recursive: true }); }
  dirs.antigravity = path.join(dirs.gemini, 'config');
  dirs.antigravityApp = path.join(dirs.gemini, 'antigravity');
  if (create) { fs.mkdirSync(dirs.antigravity, { recursive: true }); fs.mkdirSync(dirs.antigravityApp, { recursive: true }); }
  return { base, dirs, env, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
const cli = (args, env, input) => spawnSync(process.execPath, [BIN, ...args], { env, cwd: env.ONECONTEXT_PROJECT_DIR, encoding: 'utf8', timeout: 60000, input });
const readJ = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const read = (f) => fs.readFileSync(f, 'utf8');
const stripC = (s) => JSON.parse(s.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'));
const count = (s, sub) => s.split(sub).length - 1;

/** User config that must survive install + uninstall byte for byte (or, for JSONC, member for member). */
function seed(e) {
  const d = e.dirs, files = {};
  const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); files[f] = s; };
  put(path.join(d.claude, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'someone@example.com' }, projects: { '/x': { allowedTools: [] } }, mcpServers: { dbhub: { command: 'dbhub' } } }, null, 2) + '\n');
  put(path.join(d.claude, 'CLAUDE.md'), '# My rules\n\nBe brief.\n');
  put(path.join(d['claude-desktop'], 'claude_desktop_config.json'), JSON.stringify({ globalShortcut: 'Cmd+Space', mcpServers: { other: { command: 'x' } } }, null, 2) + '\n');
  put(path.join(d.vscode, 'mcp.json'), '{\n  // my servers\n  "servers": {\n    "mine": { "type": "stdio", "command": "x" },\n  },\n}\n');
  put(path.join(d.zed, 'settings.json'), '// Zed settings\n{\n  "theme": "One Dark",\n  "context_servers": {\n    "mine": { "command": "x", "args": [] }\n  }\n}\n');
  put(path.join(d.amp, 'settings.json'), '{\n  // amp\n  "amp.notifications.enabled": true\n}\n');
  put(path.join(d.goose, 'config.yaml'), 'GOOSE_PROVIDER: openai\nextensions:\n  developer:\n    enabled: true\n    name: developer\n    type: builtin\n');
  put(path.join(d.continue, 'config.yaml'), 'name: My Assistant\nversion: 1.0.0\nschema: v1\n');
  put(path.join(d.gemini, 'settings.json'), '{\n  // my gemini settings\n  "theme": "Dracula",\n  "hooks": {\n    "SessionStart": [{ "hooks": [{ "type": "command", "command": "echo mine" }] }]\n  }\n}\n');
  put(path.join(d.antigravityApp, 'mcp_config.json'), JSON.stringify({ mcpServers: { figma: { command: 'figma' } } }, null, 2) + '\n');
  put(path.join(d.windsurf, 'memories', 'global_rules.md'), 'Always use tabs.\n');
  return files;
}

// ------------------------------------------------------------------ tests
test('install wires the original 19 tools in one shot; re-install is a no-op; uninstall restores every user file', () => {
  const e = mkEnv();
  try {
    const original = seed(e);
    const r = cli(['install', '--no-daemon', '--no-menubar', '--no-learn'], e.env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const t of ALL) assert.match(r.stdout, new RegExp(`\\n  ${t.replace('-', '\\-')}\\s+: wired`), `${t} wired`);
    // Only the newer agents (no ONECONTEXT_<ID>_DIR set here) may be listed as not detected.
    assert.doesNotMatch(r.stdout, new RegExp(`not detected : .*(^|[ ,])(${ALL.join('|')})(,|$)`, 'm'));
    const d = e.dirs;

    // claude: hooks + .claude.json (every other key kept) + CLAUDE.md block
    const cj = readJ(path.join(d.claude, '.claude.json'));
    assert.equal(cj.oauthAccount.emailAddress, 'someone@example.com');
    assert.deepEqual(cj.projects, { '/x': { allowedTools: [] } });
    assert.equal(cj.mcpServers.dbhub.command, 'dbhub');
    assert.equal(cj.mcpServers.onecontext.command, 'node');
    assert.equal(cj.mcpServers.onecontext.env.ONECONTEXT_HOME, d.home);
    const cmd = read(path.join(d.claude, 'CLAUDE.md'));
    assert.ok(cmd.startsWith('# My rules') && cmd.includes('<!-- onecontext:start -->') && cmd.includes('onecontext_recall'));
    assert.ok(readJ(path.join(d.claude, 'settings.json')).hooks.SessionStart);

    // claude-desktop / copilot / cline / roo / kiro / factory: mcpServers.onecontext
    const desk = readJ(path.join(d['claude-desktop'], 'claude_desktop_config.json'));
    assert.equal(desk.globalShortcut, 'Cmd+Space'); assert.ok(desk.mcpServers.other && desk.mcpServers.onecontext);
    const cop = readJ(path.join(d.copilot, 'mcp-config.json')).mcpServers.onecontext;
    assert.equal(cop.type, 'local'); assert.deepEqual(cop.tools, ['*']);
    assert.equal(readJ(path.join(d.cline, 'cline_mcp_settings.json')).mcpServers.onecontext.disabled, false);
    assert.equal(readJ(path.join(d.roo, 'mcp_settings.json')).mcpServers.onecontext.disabled, false);
    assert.equal(readJ(path.join(d.kiro, 'settings', 'mcp.json')).mcpServers.onecontext.disabled, false);
    assert.equal(readJ(path.join(d.factory, 'mcp.json')).mcpServers.onecontext.command, 'node');

    // windsurf: MCP + global rules block after the user's rules
    assert.ok(readJ(path.join(d.windsurf, 'mcp_config.json')).mcpServers.onecontext);
    const rules = read(path.join(d.windsurf, 'memories', 'global_rules.md'));
    assert.ok(rules.startsWith('Always use tabs.') && rules.includes('<!-- onecontext:start -->'));

    // vscode: JSONC comment kept, top-level "servers", stdio type
    const vs = read(path.join(d.vscode, 'mcp.json'));
    assert.ok(vs.includes('// my servers'));
    const vsj = stripC(vs);
    assert.ok(vsj.servers.mine); assert.equal(vsj.servers.onecontext.type, 'stdio');

    // zed: context_servers, comment kept, enabled
    const zed = read(path.join(d.zed, 'settings.json'));
    assert.ok(zed.startsWith('// Zed settings'));
    const zj = stripC(zed);
    assert.equal(zj.theme, 'One Dark'); assert.ok(zj.context_servers.mine); assert.equal(zj.context_servers.onecontext.enabled, true);

    // amp: "amp.mcpServers"
    const amp = read(path.join(d.amp, 'settings.json'));
    assert.ok(amp.includes('// amp'));
    assert.ok(stripC(amp)['amp.mcpServers'].onecontext);

    // continue: standalone managed file, user config untouched
    const cont = read(path.join(d.continue, 'mcpServers', 'onecontext.yaml'));
    assert.match(cont, /^# onecontext:managed\nname: OneContext\nversion: 0\.0\.1\nschema: v1\nmcpServers:\n  - name: onecontext\n    command: "node"/);
    assert.equal(read(path.join(d.continue, 'config.yaml')), original[path.join(d.continue, 'config.yaml')]);

    // goose: marker block inside the existing extensions map, real schema
    const goose = read(path.join(d.goose, 'config.yaml'));
    assert.ok(goose.includes('  developer:') && goose.includes('# onecontext:start'));
    for (const k of ['name: OneContext', 'type: stdio', 'cmd: "node"', 'enabled: true', 'timeout: 300', 'envs:']) assert.ok(goose.includes(k), k);
    assert.equal(count(goose, 'extensions:'), 1);

    // gemini: mcpServers + tagged SessionStart/BeforeAgent after the user's hook, no AfterTool
    const gem = read(path.join(d.gemini, 'settings.json'));
    assert.ok(gem.includes('// my gemini settings'));
    const gj = stripC(gem);
    assert.ok(gj.mcpServers.onecontext);
    assert.equal(gj.hooks.SessionStart.length, 2);
    assert.equal(gj.hooks.SessionStart[0].hooks[0].command, 'echo mine');
    assert.match(gj.hooks.SessionStart[1].hooks[0].command, /^ONECONTEXT_MANAGED=1 node ".*gemini-hook\.mjs"$/);
    assert.equal(gj.hooks.BeforeAgent.length, 1);
    assert.equal(gj.hooks.AfterTool, undefined);

    // antigravity: config/ hooks + MCP, and the app's own antigravity/mcp_config.json
    assert.ok(readJ(path.join(d.antigravity, 'hooks.json')).onecontext);
    assert.ok(readJ(path.join(d.antigravity, 'mcp_config.json')).mcpServers.onecontext);
    const app = readJ(path.join(d.antigravityApp, 'mcp_config.json')).mcpServers;
    assert.ok(app.figma && app.onecontext);

    // idempotent: a second run changes no byte anywhere
    // Bytes for every file, except Claude settings.json whose key order the hook re-merge may shuffle.
    const snap = () => Object.fromEntries(walk(path.join(e.base, 'tools')).filter((f) => !f.endsWith('.onecontext.bak'))
      .map((f) => [f, f === path.join(d.claude, 'settings.json') ? readJ(f) : read(f)]));
    const first = snap();
    const again = cli(['install', '--no-daemon', '--no-menubar', '--no-learn'], e.env);
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(snap(), first);

    // uninstall: every seeded file back to its original content, everything we created is gone
    const u = cli(['uninstall'], e.env);
    assert.equal(u.status, 0, u.stdout + u.stderr);
    for (const [f, s] of Object.entries(original)) {
      if (/\.json$/.test(f) && !s.includes('//')) assert.deepEqual(readJ(f), JSON.parse(s), f);
      else if (/\.json$/.test(f)) { assert.deepEqual(stripC(read(f)), stripC(s), f); for (const c of s.match(/\/\/.*$/gm) || []) assert.ok(read(f).includes(c), `${f} keeps ${c}`); }
      else assert.equal(read(f).trim(), s.trim(), f);
    }
    for (const f of [path.join(d.copilot, 'mcp-config.json'), path.join(d.cline, 'cline_mcp_settings.json'), path.join(d.roo, 'mcp_settings.json'),
      path.join(d.kiro, 'settings', 'mcp.json'), path.join(d.factory, 'mcp.json'), path.join(d.windsurf, 'mcp_config.json'), path.join(d.continue, 'mcpServers', 'onecontext.yaml')]) {
      assert.ok(!fs.existsSync(f), `${f} removed`);
    }
    assert.ok(!fs.existsSync(path.join(d.continue, 'mcpServers')), 'dir OneContext created is removed');
  } finally { e.cleanup(); }
});

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(dir, x.name)) : [path.join(dir, x.name)]));
}

test('isolated runs detect only tools with an explicit dir; --only forces one; undetected tools collapse into one line', () => {
  const e = mkEnv({ create: false });
  try {
    fs.mkdirSync(e.dirs.zed, { recursive: true });
    delete e.env.ONECONTEXT_VSCODE_DIR; // no override: never the real VS Code dir, even if it exists
    const r = cli(['install', '--no-daemon', '--no-menubar', '--no-learn'], e.env);
    assert.match(r.stdout, /zed\s+: wired \(mcp\)/);
    assert.match(r.stdout, /not detected : .*\bvscode\b/);
    assert.equal(count(r.stdout, 'not detected'), 1, 'one compact line');
    assert.ok(!fs.existsSync(e.dirs.kiro));
    const forced = cli(['install', '--no-daemon', '--no-menubar', '--only', 'kiro'], e.env);
    assert.equal(forced.status, 0, forced.stderr);
    assert.ok(fs.existsSync(path.join(e.dirs.kiro, 'settings', 'mcp.json')));
    assert.equal(cli(['uninstall', '--only', 'kiro,zed'], e.env).status, 0);
    assert.ok(!fs.existsSync(path.join(e.dirs.kiro, 'settings', 'mcp.json')));
    assert.ok(!fs.existsSync(path.join(e.dirs.zed, 'settings.json')));
  } finally { e.cleanup(); }
});

test('invalid JSON fails only that tool and is never clobbered; the others are still wired', () => {
  const e = mkEnv();
  try {
    const bad = path.join(e.dirs.kiro, 'settings', 'mcp.json');
    fs.mkdirSync(path.dirname(bad), { recursive: true });
    fs.writeFileSync(bad, '{ broken');
    fs.writeFileSync(path.join(e.dirs.claude, '.claude.json'), '{ also broken');
    fs.writeFileSync(path.join(e.dirs.vscode, 'mcp.json'), '{ "servers": [ }');
    const r = cli(['install', '--no-daemon', '--no-menubar', '--no-learn'], e.env);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /kiro\s+: FAILED/);
    assert.match(r.stderr, /vscode\s+: FAILED/);
    assert.equal(read(bad), '{ broken');
    assert.equal(read(path.join(e.dirs.claude, '.claude.json')), '{ also broken');
    assert.ok(!fs.existsSync(path.join(e.dirs.claude, 'settings.json')), 'claude dir left untouched when .claude.json is malformed');
    assert.match(r.stdout, /zed\s+: wired/);
    assert.match(r.stdout, /goose\s+: wired/);
    assert.ok(readJ(path.join(e.dirs.factory, 'mcp.json')).mcpServers.onecontext);
    const u = cli(['uninstall'], e.env);
    assert.equal(read(bad), '{ broken', 'uninstall never rewrites a broken file');
    assert.match(u.stderr, /kiro\s+: FAILED/);
  } finally { e.cleanup(); }
});

test('Claude plugin on: .claude.json gets no duplicate MCP server; uninstall keeps .claude.json', () => {
  const e = mkEnv();
  try {
    fs.writeFileSync(path.join(e.dirs.claude, 'settings.json'), JSON.stringify({ enabledPlugins: { 'onecontext@onecontext-local': true } }));
    fs.writeFileSync(path.join(e.dirs.claude, '.claude.json'), JSON.stringify({ numStartups: 3 }));
    const r = cli(['install', '--no-daemon', '--no-menubar', '--no-learn', '--only', 'claude'], e.env);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readJ(path.join(e.dirs.claude, '.claude.json')), { numStartups: 3 });
    assert.equal(cli(['uninstall', '--only', 'claude'], e.env).status, 0);
    assert.deepEqual(readJ(path.join(e.dirs.claude, '.claude.json')), { numStartups: 3 });
    assert.ok(!fs.existsSync(path.join(e.dirs.claude, 'CLAUDE.md')), 'CLAUDE.md that only held our block is removed');
  } finally { e.cleanup(); }
});

test('goose: an entry that lost its markers (Goose rewrote the file) is still removed on uninstall', () => {
  const e = mkEnv({ create: false });
  try {
    fs.mkdirSync(e.dirs.goose, { recursive: true });
    assert.equal(cli(['install', '--no-daemon', '--no-menubar', '--only', 'goose'], e.env).status, 0);
    const file = path.join(e.dirs.goose, 'config.yaml');
    fs.writeFileSync(file, 'GOOSE_MODEL: x\n' + read(file).split('\n').filter((l) => !l.includes('onecontext:start') && !l.includes('onecontext:end')).join('\n'));
    assert.equal(cli(['uninstall', '--only', 'goose'], e.env).status, 0);
    const left = read(file);
    assert.ok(left.includes('GOOSE_MODEL: x') && !left.includes('OneContext') && !left.includes('onecontext.mjs'), left);
  } finally { e.cleanup(); }
});

test('gemini-hook: SessionStart + BeforeAgent add context; OneContext off or bad stdin gives {}', () => {
  const e = mkEnv({ create: false });
  try {
    fs.mkdirSync(e.dirs.gemini, { recursive: true });
    assert.equal(cli(['install', '--no-daemon', '--no-menubar', '--no-learn', '--only', 'gemini'], e.env).status, 0);
    const t = cli(['teach', '--title', 'Zanzibar release checklist', '--steps', 'Run npm test; Tag the Zanzibar release', '--triggers', 'zanzibar release', '--scope', 'personal'], e.env);
    assert.equal(t.status, 0, t.stderr);
    const hook = (payload) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'hooks', 'gemini-hook.mjs')], { env: e.env, cwd: e.dirs.project, input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', timeout: 20000 });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout || '{}');
    };
    const start = hook({ hook_event_name: 'SessionStart', session_id: 's1', cwd: e.dirs.project, source: 'startup' });
    assert.equal(start.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.match(start.hookSpecificOutput.additionalContext, /OneContext/);
    const ask = hook({ hook_event_name: 'BeforeAgent', session_id: 's1', cwd: e.dirs.project, prompt: 'run the zanzibar release checklist' });
    assert.equal(ask.hookSpecificOutput.hookEventName, 'BeforeAgent');
    assert.match(ask.hookSpecificOutput.additionalContext, /Zanzibar/);
    assert.deepEqual(hook({ hook_event_name: 'AfterTool', tool_name: 'run_shell_command' }), {});
    assert.deepEqual(hook('not json'), {});
    assert.equal(cli(['off'], e.env).status, 0);
    assert.deepEqual(hook({ hook_event_name: 'BeforeAgent', session_id: 's1', cwd: e.dirs.project, prompt: 'run the zanzibar release checklist' }), {});
    // uninstall strips only our hook groups
    assert.equal(cli(['uninstall', '--only', 'gemini'], e.env).status, 0);
    assert.ok(!fs.existsSync(path.join(e.dirs.gemini, 'settings.json')));
  } finally { e.cleanup(); }
});

test('inspectTools: one row per tool with detected, wired, tier, capabilities and config path', () => {
  const e = mkEnv();
  try {
    cli(['install', '--no-daemon', '--no-menubar', '--no-learn', '--only', 'claude,vscode,goose'], e.env);
    const code = `import('${path.join(ROOT, 'src', 'cli', 'installer.mjs').replaceAll('\\', '\\\\')}').then((m) => process.stdout.write(JSON.stringify({ tools: m.inspectTools({}), meta: m.TARGET_META, targets: m.TARGETS })))`;
    const r = spawnSync(process.execPath, ['-e', code], { env: e.env, encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 0, r.stderr);
    const { tools, meta, targets } = JSON.parse(r.stdout);
    assert.deepEqual(targets.slice(0, ALL.length), ALL);
    assert.deepEqual(Object.keys(meta).sort(), [...targets].sort());
    assert.equal(targets.length, 42);
    assert.equal(tools.length, 42);
    const by = Object.fromEntries(tools.map((t) => [t.id, t]));
    for (const t of tools) {
      assert.deepEqual(Object.keys(t), ['id', 'name', 'detected', 'wired', 'capabilities', 'tier', 'configPath']);
      assert.ok(['firewall+proxy', 'firewall', 'hooks+mcp', 'mcp'].includes(t.tier), t.id);
      assert.equal(t.detected, ALL.includes(t.id), t.id); // newer agents: no override dir set in this env
    }
    assert.equal(by.claude.tier, 'firewall+proxy');
    assert.equal(by.vscode.configPath, path.join(e.dirs.vscode, 'mcp.json'));
    assert.deepEqual(tools.filter((t) => t.wired).map((t) => t.id).sort(), ['claude', 'goose', 'vscode']);
  } finally { e.cleanup(); }
});

test('daemon LaunchAgent: plist keeps the daemon alive at login; isolated dirs never call launchctl', async () => {
  const mb = await import('../src/cli/menubar.mjs');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-agent-'));
  try {
    const agents = path.join(base, 'LaunchAgents'), home = path.join(base, 'home');
    const plist = mb.daemonLaunchAgentPlist('/usr/local/bin/node', '/opt/oc/bin/onecontext.mjs', home);
    for (const s of ['<key>RunAtLoad</key><true/>', '<key>KeepAlive</key>', mb.DAEMON_LABEL, '<string>daemon</string>', '<string>run</string>', '<string>--quiet</string>', path.join(home, 'daemon-launchd.log')]) assert.ok(plist.includes(s), s);
    const r = mb.installDaemonLaunchAgent({ nodeBin: '/usr/local/bin/node', cliPath: '/opt/oc/bin/onecontext.mjs', homeDir: home, launchAgentsDir: agents });
    assert.equal(r.loaded, false, 'never loaded from a temp dir');
    assert.ok(fs.existsSync(path.join(agents, mb.DAEMON_LABEL + '.plist')));
    const u = mb.uninstallDaemonLaunchAgent({ launchAgentsDir: agents, homeDir: home });
    assert.equal(u.removed, true);
    assert.ok(!fs.existsSync(path.join(agents, mb.DAEMON_LABEL + '.plist')));
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('installer proxy step: enables only for wired Claude with a healthy daemon, respects --no-proxy; uninstall restores', async () => {
  const e = mkEnv({ create: false });
  const saved = { ...process.env };
  try {
    fs.mkdirSync(e.dirs.claude, { recursive: true });
    Object.assign(process.env, e.env);
    for (const k of Object.keys(process.env)) if (!(k in e.env)) delete process.env[k];
    const inst = await import('../src/cli/installer.mjs');
    const calls = [];
    const ctx = {
      ROOT, home: () => e.dirs.home, personalDir: () => path.join(e.dirs.home, 'personal'), projectDirFor: () => e.dirs.project,
      core: (rel) => import(path.join(ROOT, 'src', rel)), initVaults: async () => ({ personal: path.join(e.dirs.home, 'personal') }),
      startDaemon: async () => 0, forceProxy: true,
      enableProxy: async () => { calls.push('enable'); return { enabled: true }; },
      disableProxy: async () => { calls.push('disable'); return { changed: true, file: 'settings.json' }; },
    };
    const lines = [], io = { out: (s) => lines.push(s), err: (s) => lines.push(s) };
    const args = (extra = {}) => ({ values: { only: 'claude', 'no-menubar': true, ...extra }, positionals: [] });
    assert.equal(await inst.cmdInstall(args(), io, ctx), 0);
    assert.ok(lines.includes('  proxy    : enabled for Claude Code (max mode, cache-safe)'), lines.join('\n'));
    lines.length = 0;
    assert.equal(await inst.cmdInstall(args({ 'no-proxy': true }), io, ctx), 0);
    assert.ok(!lines.some((l) => l.includes('proxy    :')));
    assert.equal(await inst.cmdInstall(args(), io, { ...ctx, forceProxy: false }), 0);
    assert.deepEqual(calls, ['enable'], 'isolated homes never enable the proxy on their own');
    assert.equal(await inst.cmdUninstall({ values: { only: 'claude' }, positionals: [] }, io, ctx), 0);
    assert.deepEqual(calls, ['enable', 'disable']);
  } finally {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, saved);
    e.cleanup();
  }
});

test('proxy helpers: keep a custom base URL, set ours when free, restore the previous one on uninstall', async () => {
  const e = mkEnv({ create: false });
  const saved = { ...process.env };
  try {
    fs.mkdirSync(e.dirs.claude, { recursive: true });
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, e.env);
    const settings = path.join(e.dirs.claude, 'settings.json');
    const cmds = await import('../src/cli/commands.mjs');
    fs.writeFileSync(settings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://gateway.example/v1' } }));
    assert.match((await cmds.autoEnableProxy()).reason, /custom ANTHROPIC_BASE_URL/);
    assert.equal(readJ(settings).env.ANTHROPIC_BASE_URL, 'https://gateway.example/v1');
    fs.writeFileSync(settings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:4242/proxy/anthropic', ONECONTEXT_PREV_ANTHROPIC_BASE_URL: 'https://gateway.example/v1', KEEP: '1' } }));
    const r = await cmds.restoreClaudeBaseUrl();
    assert.equal(r.changed, true);
    assert.deepEqual(readJ(settings).env, { ANTHROPIC_BASE_URL: 'https://gateway.example/v1', KEEP: '1' });
    assert.equal((await cmds.restoreClaudeBaseUrl()).changed, false, 'a custom URL is never removed');
    delete process.env.ONECONTEXT_CLAUDE_DIR;
    assert.equal((await cmds.restoreClaudeBaseUrl()).file, null, 'a test home never resolves the real ~/.claude');
  } finally {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, saved);
    e.cleanup();
  }
});

test('install auto-learns a fresh repo once (0 LLM tokens); --no-learn and --only skip it', () => {
  const e = mkEnv({ create: false });
  try {
    fs.writeFileSync(path.join(e.dirs.project, 'package.json'), JSON.stringify({ name: 'demo-app', scripts: { test: 'node --test', build: 'tsc' } }, null, 2));
    fs.writeFileSync(path.join(e.dirs.project, 'README.md'), '# Demo app\n\nA small demo service. Run npm test before every push.\n');
    const skipped = cli(['install', '--no-daemon', '--no-menubar', '--no-learn'], e.env);
    assert.doesNotMatch(skipped.stdout, /learn {4}:/);
    const r = cli(['install', '--no-daemon', '--no-menubar'], e.env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /learn {4}: learned \d+ notes? from this repo \(0 LLM tokens\)/);
    const again = cli(['install', '--no-daemon', '--no-menubar'], e.env);
    assert.doesNotMatch(again.stdout, /learn {4}:/, 'a vault that already has notes is never re-learned on install');
  } finally { e.cleanup(); }
});

test('daemon: GET /api/tools lists all 42; POST /api/connect wires newly detected tools; health keeps 6 keys', async () => {
  const e = mkEnv({ create: false });
  const port = String(44000 + Math.floor(Math.random() * 1500));
  const env = { ...e.env, ONECONTEXT_PORT: port };
  const child = spawn(process.execPath, [BIN, 'daemon', 'run', '--quiet'], { env, cwd: e.dirs.project, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  try {
    let health = null;
    for (let i = 0; i < 100 && !health; i++) { try { health = await (await fetch(base + '/api/health')).json(); } catch { await new Promise((r) => setTimeout(r, 100)); } }
    assert.ok(health, 'daemon up');
    assert.deepEqual(Object.keys(health).sort(), ['host', 'localOnly', 'ok', 'pid', 'port', 'version']);
    const tools = await (await fetch(base + '/api/tools')).json();
    assert.equal(tools.ok, true); assert.equal(tools.total, 42); assert.equal(tools.wiredCount, 0); assert.equal(tools.detectedCount, 0);
    const ext = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
    assert.equal((await fetch(base + '/api/tools', { headers: { origin: ext } })).headers.get('access-control-allow-origin'), ext);
    assert.equal((await fetch(base + '/api/tools', { headers: { origin: 'https://evil.example' } })).status, 403);
    fs.mkdirSync(e.dirs.zed, { recursive: true });
    fs.mkdirSync(e.dirs.factory, { recursive: true });
    assert.equal((await fetch(base + '/api/connect', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' })).status, 403);
    const t0 = Date.now();
    const res = await fetch(base + '/api/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true, JSON.stringify(body.log));
    assert.deepEqual(body.newlyWired.sort(), ['factory', 'zed']);
    assert.equal(body.wiredCount, 2); assert.equal(body.detectedCount, 2); assert.equal(body.tools.length, 42);
    assert.ok(Date.now() - t0 < 5000, 'fast: no daemon restart, no GUI, no learn');
    assert.ok(stripC(read(path.join(e.dirs.zed, 'settings.json'))).context_servers.onecontext);
    assert.ok(!fs.existsSync(path.join(e.dirs.home, 'proxy-optout')));
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => { child.once('exit', r); setTimeout(r, 3000); });
    e.cleanup();
  }
});

test('connect and setup are aliases of install; help lists every tool and the new flags', () => {
  const e = mkEnv({ create: false });
  try {
    fs.mkdirSync(e.dirs.amp, { recursive: true });
    for (const alias of ['connect', 'setup']) {
      const r = cli([alias, '--no-daemon', '--no-menubar', '--no-learn', '--no-proxy'], e.env);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /amp\s+: wired/);
    }
    const help = cli(['help', '--all'], e.env).stdout;
    for (const s of ['--no-proxy', '--no-learn', 'connect, setup', 'claude-desktop', 'windsurf', 'goose', 'amp', 'hermes']) assert.ok(help.includes(s), s);
  } finally { e.cleanup(); }
});

test('nothing in the real home changed during these tests', () => {
  for (const f of REAL_FILES) assert.equal(hashOf(f), BEFORE.files[f], f);
  assert.deepEqual(realOnecontextKeys(), BEFORE.keys);
});
