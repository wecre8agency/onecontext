import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'onecontext.mjs');

function mkEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-mcp-'));
  const d = (n) => { const p = path.join(base, n); fs.mkdirSync(p, { recursive: true }); return p; };
  const dirs = { home: d('home'), project: d('project'), claude: d('claude'), codex: d('codex'), cursor: d('cursor'), opencode: d('opencode'), gemini: d('gemini'), hermes: d('hermes') };
  const env = {
    ...process.env, ONECONTEXT_HOME: dirs.home, ONECONTEXT_PROJECT_DIR: dirs.project, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1',
    ONECONTEXT_CLAUDE_DIR: dirs.claude, ONECONTEXT_CODEX_DIR: dirs.codex, ONECONTEXT_CURSOR_DIR: dirs.cursor, ONECONTEXT_OPENCODE_DIR: dirs.opencode,
    ONECONTEXT_GEMINI_DIR: dirs.gemini, ONECONTEXT_HERMES_DIR: dirs.hermes, ONECONTEXT_NO_EXTERNAL: '1',
  };
  delete env.CLAUDE_CONFIG_DIR;
  return { base, dirs, env, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
const cli = (args, env) => spawnSync(process.execPath, [BIN, ...args], { env, cwd: env.ONECONTEXT_PROJECT_DIR, encoding: 'utf8', timeout: 20000 });
const readJ = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const count = (s, sub) => s.split(sub).length - 1;

test('MCP stdio server: initialize, tools/list, teach (redacted), recall, read, lint, resources/read', async () => {
  const e = mkEnv();
  const child = spawn(process.execPath, [BIN, 'mcp'], { env: e.env, cwd: e.dirs.project, stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  const stdoutLines = [];
  rl.on('line', (line) => {
    stdoutLines.push(line);
    const msg = JSON.parse(line); // every stdout line must be a JSON-RPC frame
    pending.get(msg.id)?.(msg);
  });
  let id = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    const n = ++id;
    const t = setTimeout(() => reject(new Error('timeout ' + method)), 10000);
    pending.set(n, (m) => { clearTimeout(t); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
  const tool = async (name, args) => {
    const r = await call('tools/call', { name, arguments: args });
    assert.ok(!r.error, JSON.stringify(r.error));
    return r.result;
  };
  try {
    const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'onecontext');
    assert.ok(init.result.capabilities.tools && init.result.capabilities.resources);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    assert.deepEqual((await call('ping')).result, {});

    const tools = (await call('tools/list')).result.tools.map((t) => t.name).sort();
    assert.deepEqual(tools, ['onecontext_brief', 'onecontext_learn', 'onecontext_link', 'onecontext_lint', 'onecontext_read', 'onecontext_recall', 'onecontext_savings', 'onecontext_search_output', 'onecontext_skill_attach', 'onecontext_teach']);

    const taught = await tool('onecontext_teach', {
      title: 'Fetch Acme portal login code', type: 'playbook', domains: ['portal.acme.test'], triggers: ['acme login code'],
      steps: ['Open the Acme portal', 'Request the code; verification code is 482913', 'Use token=sk-ant-abcdefgh12345678 never'],
    });
    assert.ok(!taught.isError, taught.content[0].text);
    const saved = JSON.parse(taught.content[0].text);
    const onDisk = fs.readFileSync(saved.file, 'utf8');
    assert.ok(!onDisk.includes('482913') && !onDisk.includes('sk-ant-abcdefgh'), 'secrets must be redacted on disk');
    assert.ok(onDisk.includes('[REDACTED]'));

    const recall = JSON.parse((await tool('onecontext_recall', { query: 'acme login code', domain: 'portal.acme.test' })).content[0].text);
    const hit = recall.results.find((r) => r.id === saved.saved);
    assert.ok(hit, 'taught playbook is recalled');
    assert.ok(hit.steps.some((s) => /Acme portal/.test(s)));
    assert.ok(!JSON.stringify(recall).includes('482913'));

    const read = (await tool('onecontext_read', { id: saved.saved })).content[0].text;
    assert.match(read, /Fetch Acme portal login code/);
    assert.match(read, /connected pages/);
    assert.ok(!read.includes('482913'));
    assert.ok((await tool('onecontext_read', { id: 'nope' })).isError);

    // a knowledge save hints at notes that may be connected; optional, nothing linked on its own
    const note = JSON.parse((await tool('onecontext_teach', { title: 'Acme portal sessions', type: 'knowledge', steps: ['Acme portal sessions expire after an hour'] })).content[0].text);
    assert.ok((note.maybeRelated || []).some((x) => x.id === saved.saved && x.where === 'personal'), JSON.stringify(note));
    assert.match(note.relateHint, /^Optional: .*only if/);
    assert.doesNotMatch(fs.readFileSync(note.file, 'utf8'), /## Related/);

    const lint = JSON.parse((await tool('onecontext_lint', {})).content[0].text);
    assert.ok('stalePages' in lint || 'checkedCount' in lint);

    const res = (await call('resources/list')).result.resources;
    assert.equal(res[0].uri, 'onecontext://index');
    const idx = (await call('resources/read', { uri: 'onecontext://index' })).result.contents[0].text;
    assert.match(idx, /fetch-acme-portal-login-code/);

    assert.equal((await call('nope/method')).error.code, -32601);
    assert.ok(stdoutLines.length >= 8);
  } finally {
    child.stdin.end();
    await new Promise((r) => child.on('close', r));
    e.cleanup();
  }
});

test('install / re-install / uninstall: preserves user config, idempotent, reversible', () => {
  const e = mkEnv();
  try {
    // Pre-existing user config in every harness.
    fs.writeFileSync(path.join(e.dirs.claude, 'settings.json'), JSON.stringify({
      model: 'opus', env: { FOO: 'bar' },
      hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo user-hook' }] }], Stop: [{ hooks: [{ type: 'command', command: 'echo stop' }] }] },
    }, null, 2));
    fs.writeFileSync(path.join(e.dirs.codex, 'config.toml'), 'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "other"\n');
    fs.writeFileSync(path.join(e.dirs.codex, 'AGENTS.md'), '# My rules\n\n- be nice\n');
    const userHooks = {version:1,hooks:{beforeSubmitPrompt:[{command:'echo user'}],afterShellExecution:[{command:'echo audit'}],stop:[{command:'echo stop'}]}};
    fs.writeFileSync(path.join(e.dirs.cursor,'hooks.json'),JSON.stringify(userHooks));
    fs.writeFileSync(path.join(e.dirs.cursor, 'mcp.json'), JSON.stringify({ mcpServers: { existing: { command: 'x', args: ['y'] } } }));
    fs.writeFileSync(path.join(e.dirs.opencode, 'opencode.json'), JSON.stringify({ theme: 'dark', mcp: { keep: { type: 'local', command: ['k'] } } }));
    fs.writeFileSync(path.join(e.dirs.codex, 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo other-tool', timeout: 10 }] }] } }, null, 2));
    fs.writeFileSync(path.join(e.dirs.gemini, 'settings.json'), '{\n  // my gemini settings\n  "theme": "Dracula",\n  "mcpServers": {\n    "mine": { "command": "x" }\n  }\n}\n');
    fs.writeFileSync(path.join(e.dirs.hermes, 'config.yaml'), 'model: hermes-4\nmcp_servers:\n  rea:\n    command: npx\n    args:\n      - -y\n    enabled: true\ndisplay:\n  theme: dark\n');
    const snapshot = Object.fromEntries(['claude/settings.json', 'codex/config.toml', 'codex/AGENTS.md', 'codex/hooks.json', 'cursor/mcp.json', 'opencode/opencode.json', 'gemini/settings.json', 'hermes/config.yaml'].map((f) => [f, fs.readFileSync(path.join(e.base, f), 'utf8')]));

    // dry-run writes nothing
    const dry = cli(['install', '--dry-run'], e.env);
    assert.equal(dry.status, 0, dry.stderr);
    for (const [f, v] of Object.entries(snapshot)) assert.equal(fs.readFileSync(path.join(e.base, f), 'utf8'), v);
    assert.ok(!fs.existsSync(path.join(e.dirs.home, 'personal')));

    for (let i = 0; i < 2; i++) { // second run must be a no-op in effect
      const r = cli(['install', '--no-daemon'], e.env);
      assert.equal(r.status, 0, r.stderr + r.stdout);
    }
    // vaults
    assert.ok(fs.existsSync(path.join(e.dirs.home, 'personal', 'wiki', 'index.md')));
    assert.ok(fs.existsSync(path.join(e.dirs.project, '.onecontext', 'wiki', 'index.md')));

    // claude
    const s = readJ(path.join(e.dirs.claude, 'settings.json'));
    assert.equal(s.model, 'opus'); assert.equal(s.env.FOO, 'bar'); assert.equal(s.env.ONECONTEXT_ROOT, ROOT);
    assert.ok(s.hooks.Stop.length === 1 && s.hooks.PostCompact.length === 1);
    const ss = s.hooks.SessionStart;
    assert.equal(ss.length, 2, 'user hook + exactly one OneContext hook');
    assert.equal(ss[0].hooks[0].command, 'echo user-hook');
    assert.match(ss[1].hooks[0].command, /ONECONTEXT_MANAGED=1 node ".*session-start\.mjs"/);
    assert.ok(fs.existsSync(path.join(e.dirs.claude, 'skills', 'onecontext-gmail-otp-fetch', 'SKILL.md')));

    // codex
    const toml = fs.readFileSync(path.join(e.dirs.codex, 'config.toml'), 'utf8');
    assert.equal(count(toml, '[mcp_servers.onecontext]'), 1);
    assert.ok(toml.includes('model = "gpt-5"') && toml.includes('[mcp_servers.other]'));
    assert.ok(toml.includes(path.join(ROOT, 'bin', 'onecontext.mjs')) && toml.includes('"mcp"'));
    const agents = fs.readFileSync(path.join(e.dirs.codex, 'AGENTS.md'), 'utf8');
    assert.equal(count(agents, '<!-- onecontext:start -->'), 1);
    assert.ok(agents.includes('- be nice') && agents.includes('onecontext_recall'));
    assert.equal(count(agents, 'onecontext_brief'), 1, 'brief directive written once across re-installs');
    assert.equal(count(agents, 'onecontext_skill_attach'), 1, 'skill-attach directive written once across re-installs');
    const skillIndex = readJ(path.join(e.dirs.home, 'skills', 'index.json'));
    assert.equal(skillIndex.skills.filter((x) => x.source === 'builtin').length, 10, 'install pre-warms the skill index');

    // cursor
    const cursorHooks = readJ(path.join(e.dirs.cursor,'hooks.json'));
    assert.equal(cursorHooks.version,1);
    for (const event of ['beforeSubmitPrompt','afterShellExecution']) {
      assert.equal(cursorHooks.hooks[event].length,2);
      assert.deepEqual(cursorHooks.hooks[event][0],userHooks.hooks[event][0]);
      const command = cursorHooks.hooks[event][1].command;
      assert.ok(command.includes('cursor-hook.mjs') && command.endsWith('--event '+event));
      const ran = spawnSync('/bin/sh',['-c',command],{env:e.env,cwd:e.dirs.project,input:'{}',encoding:'utf8'});
      assert.equal(ran.status,0,ran.stderr);
      assert.equal(JSON.parse(ran.stdout).continue,true);
    }
    const cur = readJ(path.join(e.dirs.cursor, 'mcp.json'));
    assert.deepEqual(Object.keys(cur.mcpServers).sort(), ['existing', 'onecontext']);
    assert.deepEqual(cur.mcpServers.onecontext.args.slice(-1), ['mcp']);
    const rule = fs.readFileSync(path.join(e.dirs.project, '.cursor', 'rules', 'onecontext.mdc'), 'utf8');
    assert.match(rule, /alwaysApply: true/);
    assert.match(rule, /onecontext_brief/);
    assert.match(rule, /onecontext_skill_attach/);

    // opencode
    const oc = readJ(path.join(e.dirs.opencode, 'opencode.json'));
    assert.equal(oc.theme, 'dark'); assert.ok(oc.mcp.keep);
    assert.deepEqual(oc.mcp.onecontext.command.slice(-1), ['mcp']);
    const ocAgents = fs.readFileSync(path.join(e.dirs.opencode, 'AGENTS.md'), 'utf8');
    assert.equal(count(ocAgents, 'onecontext_recall'), 1, 'opencode global AGENTS.md directive written once');

    // codex hooks: other tool's hook keeps position 0 (Codex keys trust by position); ours appended once
    const ch = readJ(path.join(e.dirs.codex, 'hooks.json')).hooks;
    assert.equal(ch.SessionStart.length, 2);
    assert.equal(ch.SessionStart[0].hooks[0].command, 'echo other-tool');
    assert.match(ch.SessionStart[1].hooks[0].command, /^ONECONTEXT_MANAGED=1 node ".*session-start\.mjs"$/);
    assert.equal(ch.UserPromptSubmit.length, 1);
    assert.equal(ch.PreToolUse[0].matcher, undefined, 'codex tool hooks match every tool');
    assert.equal(ch.PostToolUseFailure, undefined, 'no Claude-only events in codex hooks');

    // gemini: comment kept, user server kept, ours added once
    const gem = fs.readFileSync(path.join(e.dirs.gemini, 'settings.json'), 'utf8');
    assert.ok(gem.includes('// my gemini settings') && gem.includes('"mine"'));
    assert.equal(count(gem, '"onecontext"'), 1);
    assert.match(fs.readFileSync(path.join(e.dirs.gemini, 'GEMINI.md'), 'utf8'), /onecontext_recall/);

    // hermes: entry nested under the existing mcp_servers, other keys intact
    const hy = fs.readFileSync(path.join(e.dirs.hermes, 'config.yaml'), 'utf8');
    assert.equal(count(hy, '# onecontext:start'), 1);
    assert.equal(count(hy, 'mcp_servers:'), 1);
    assert.match(hy, /mcp_servers:\n  # onecontext:start\n  onecontext:\n    command: "node"\n    args:\n      - ".*onecontext\.mjs"\n      - "mcp"\n    env:\n      ONECONTEXT_HOME: ".*"\n    enabled: true\n  # onecontext:end\n  rea:/);
    assert.ok(hy.includes('display:\n  theme: dark'));

    // vault data written by the user survives uninstall
    const marker = path.join(e.dirs.home, 'personal', 'wiki', 'knowledge', 'my-note.md');
    fs.writeFileSync(marker, '# mine\n');

    const un = cli(['uninstall'], e.env);
    assert.equal(un.status, 0, un.stderr);
    // everything user-owned is restored; backup files aside
    const back = readJ(path.join(e.dirs.claude, 'settings.json'));
    assert.deepEqual(back, JSON.parse(snapshot['claude/settings.json']));
    assert.equal(fs.readFileSync(path.join(e.dirs.codex, 'config.toml'), 'utf8').trim(), snapshot['codex/config.toml'].trim());
    assert.equal(fs.readFileSync(path.join(e.dirs.codex, 'AGENTS.md'), 'utf8').trim(), snapshot['codex/AGENTS.md'].trim());
    assert.deepEqual(readJ(path.join(e.dirs.cursor,'hooks.json')),userHooks);
    assert.deepEqual(readJ(path.join(e.dirs.cursor, 'mcp.json')), JSON.parse(snapshot['cursor/mcp.json']));
    assert.deepEqual(readJ(path.join(e.dirs.opencode, 'opencode.json')), JSON.parse(snapshot['opencode/opencode.json']));
    assert.deepEqual(readJ(path.join(e.dirs.codex, 'hooks.json')), JSON.parse(snapshot['codex/hooks.json']));
    assert.equal(fs.readFileSync(path.join(e.dirs.gemini, 'settings.json'), 'utf8'), snapshot['gemini/settings.json'], 'gemini settings restored byte for byte');
    assert.equal(fs.readFileSync(path.join(e.dirs.hermes, 'config.yaml'), 'utf8'), snapshot['hermes/config.yaml'], 'hermes config restored byte for byte');
    for (const f of ['opencode/AGENTS.md', 'gemini/GEMINI.md']) assert.ok(!fs.existsSync(path.join(e.base, f)), `${f} created by OneContext is removed`);
    assert.ok(!fs.existsSync(path.join(e.dirs.project, '.cursor', 'rules', 'onecontext.mdc')));
    assert.ok(!fs.existsSync(path.join(e.dirs.claude, 'skills', 'onecontext-gmail-otp-fetch')));
    assert.ok(fs.existsSync(marker), 'vault files are never touched');
    assert.ok(fs.existsSync(path.join(e.dirs.project, '.onecontext', 'wiki', 'index.md')));

    // uninstall twice is harmless
    assert.equal(cli(['uninstall'], e.env).status, 0);
  } finally { e.cleanup(); }
});

test('install: undetected harnesses are skipped, --only forces one, invalid JSON is never clobbered', () => {
  const e = mkEnv();
  try {
    fs.rmSync(e.dirs.codex, { recursive: true }); fs.rmSync(e.dirs.cursor, { recursive: true }); fs.rmSync(e.dirs.opencode, { recursive: true });
    fs.writeFileSync(path.join(e.dirs.claude, 'settings.json'), '{ not json');
    const r = cli(['install', '--no-daemon'], e.env);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /not detected : .*\bcodex\b/);
    assert.equal(fs.readFileSync(path.join(e.dirs.claude, 'settings.json'), 'utf8'), '{ not json');
    assert.ok(!fs.existsSync(e.dirs.codex));
    const forced = cli(['install', '--no-daemon', '--only', 'codex'], e.env);
    assert.equal(forced.status, 0, forced.stderr);
    assert.ok(fs.existsSync(path.join(e.dirs.codex, 'config.toml')));
    assert.ok(!fs.existsSync(e.dirs.cursor));
    assert.equal(cli(['uninstall', '--only', 'codex'], e.env).status, 0);
    assert.ok(!fs.existsSync(path.join(e.dirs.codex, 'config.toml')), 'file OneContext created is removed when empty');
  } finally { e.cleanup(); }
});

test('install starts the loopback daemon unless --no-daemon', () => {
  const e = mkEnv();
  const port = String(43000 + Math.floor(Math.random() * 1500));
  const env = { ...e.env, ONECONTEXT_PORT: port };
  try {
    const r = cli(['install', '--only', 'codex'], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`daemon\\s+: http://127\\.0\\.0\\.1:${port}`));
  } finally {
    cli(['daemon', 'stop'], env);
    e.cleanup();
  }
});

test('install supports symlinked ~/.claude/skills, blocks inner symlink escapes, and edits opencode.jsonc in place', () => {
  const e = mkEnv();
  try {
    const sharedSkills = path.join(e.base, 'shared-skills');
    fs.mkdirSync(sharedSkills, { recursive: true });
    fs.writeFileSync(path.join(sharedSkills, 'keep.txt'), 'existing skill data');
    fs.symlinkSync(sharedSkills, path.join(e.dirs.claude, 'skills'), 'dir');
    fs.writeFileSync(path.join(e.dirs.opencode, 'opencode.jsonc'), '// comment\n{\n}\n');

    const r = cli(['install', '--no-daemon', '--only', 'claude,opencode'], e.env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /claude\s+: wired/);
    assert.match(r.stdout, /opencode\s+: wired/);
    const jc = fs.readFileSync(path.join(e.dirs.opencode, 'opencode.jsonc'), 'utf8');
    assert.ok(jc.startsWith('// comment\n{'), 'JSONC comment preserved');
    assert.match(jc, /"mcp": \{\n    "onecontext": \{/);
    assert.ok(!fs.existsSync(path.join(e.dirs.opencode, 'opencode.json')), 'no second config file created');
    assert.equal(cli(['uninstall', '--only', 'opencode'], e.env).status, 0);
    assert.equal(fs.readFileSync(path.join(e.dirs.opencode, 'opencode.jsonc'), 'utf8').replace(/\s/g, ''), '//comment{}');
    assert.ok(fs.existsSync(path.join(sharedSkills, 'onecontext-gmail-otp-fetch', 'SKILL.md')), 'playbook exported through symlinked skills root');
    assert.equal(fs.readFileSync(path.join(sharedSkills, 'keep.txt'), 'utf8'), 'existing skill data');

    // Uninstall removes only OneContext's exported skills and preserves the symlink and user files.
    const un = cli(['uninstall', '--only', 'claude'], e.env);
    assert.equal(un.status, 0, un.stderr);
    assert.ok(fs.lstatSync(path.join(e.dirs.claude, 'skills')).isSymbolicLink());
    assert.ok(!fs.existsSync(path.join(sharedSkills, 'onecontext-gmail-otp-fetch')));
    assert.equal(fs.readFileSync(path.join(sharedSkills, 'keep.txt'), 'utf8'), 'existing skill data');

    // Inner symlink escape inside skills/onecontext-gmail-otp-fetch must still be refused.
    const outside = path.join(e.base, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.symlinkSync(outside, path.join(sharedSkills, 'onecontext-gmail-otp-fetch'), 'dir');
    const bad = cli(['install', '--no-daemon', '--only', 'claude'], e.env);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /Vault symlink refused/);
  } finally { e.cleanup(); }
});

/** A stand-in for an older OneContext daemon: answers /api/health with an old version and its own pid, exits on SIGTERM. */
async function startStaleDaemon(port) {
  const src = `const http=require('node:http');const port=Number(process.argv[1]);
const s=http.createServer((q,r)=>{r.writeHead(200,{'content-type':'application/json'});r.end(JSON.stringify({ok:true,localOnly:true,host:'127.0.0.1',port,pid:process.pid,version:'0.1.0'}));});
s.listen(port,'127.0.0.1',()=>process.stdout.write('ready\\n'));process.on('SIGTERM',()=>s.close(()=>process.exit(0)));`;
  const child = spawn(process.execPath, ['-e', src, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', () => reject(new Error('stale daemon stand-in failed to listen')));
  });
  return { child, exited };
}

test('daemon start and graph restart a stale older-version daemon so upgrades serve the new UI', async () => {
  const e = mkEnv();
  const port = String(44600 + Math.floor(Math.random() * 1200));
  const env = { ...e.env, ONECONTEXT_PORT: port, ONECONTEXT_NO_BROWSER: '1' };
  const { version } = readJ(path.join(ROOT, 'package.json'));
  const cliAsync = (args) => new Promise((resolve) => {
    const c = spawn(process.execPath, [BIN, ...args], { env, cwd: env.ONECONTEXT_PROJECT_DIR });
    let stdout = '', stderr = '';
    c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stderr += d; });
    c.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  try {
    // 1. `onecontext daemon start` replaces the stale daemon instead of reporting "already running"
    let stale = await startStaleDaemon(port);
    const start = await cliAsync(['daemon', 'start']);
    assert.equal(start.status, 0, start.stderr);
    assert.doesNotMatch(start.stdout, /already running/);
    assert.equal(start.stdout.trim(), `http://127.0.0.1:${port}`);
    assert.equal((await stale.exited).signal, 'SIGKILL', 'ended at once: a version up to 0.4.58 answers open connections with a 400 while it stops');
    const status = await cliAsync(['daemon', 'status']);
    assert.match(status.stdout, new RegExp(`running\\s+http://127\\.0\\.0\\.1:${port}.*v${version.replace(/\./g, '\\.')}`));
    // 2. a current-version daemon is left alone
    const again = await cliAsync(['daemon', 'start']);
    assert.match(again.stdout, new RegExp(`already running: http://127\\.0\\.0\\.1:${port}`));
    assert.equal((await cliAsync(['daemon', 'stop'])).status, 0);

    // 3. `onecontext graph` also restarts a stale daemon before handing out the URL
    stale = await startStaleDaemon(port);
    const graph = await cliAsync(['graph', '--no-browser']);
    assert.equal(graph.status, 0, graph.stderr);
    assert.equal(graph.stdout.trim(), `http://127.0.0.1:${port}`);
    assert.equal((await stale.exited).signal, 'SIGKILL');
    assert.match((await cliAsync(['daemon', 'status'])).stdout, new RegExp(`v${version.replace(/\./g, '\\.')}`));
  } finally {
    await cliAsync(['daemon', 'stop']);
    e.cleanup();
  }
});

test('install wires ~/.claude AND $CLAUDE_CONFIG_DIR (e.g. an Orca profile); uninstall clears both', () => {
  const e = mkEnv();
  try {
    const fakeHome = path.join(e.base, 'fake-home');
    const profile = path.join(e.base, 'orca-profile');
    fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });
    fs.mkdirSync(profile, { recursive: true });
    const env = { ...e.env, HOME: fakeHome, CLAUDE_CONFIG_DIR: profile };
    delete env.ONECONTEXT_CLAUDE_DIR;
    const r = cli(['install', '--no-daemon', '--only', 'claude'], env);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    for (const dir of [path.join(fakeHome, '.claude'), profile]) {
      const s = readJ(path.join(dir, 'settings.json'));
      assert.equal(s.hooks.UserPromptSubmit.length, 1, `${dir} wired once`);
      assert.match(s.hooks.UserPromptSubmit[0].hooks[0].command, /^ONECONTEXT_MANAGED=1 node ".*user-prompt-submit\.mjs"$/);
    }
    assert.deepEqual(readJ(path.join(e.dirs.home, 'install-manifest.json')).claude.dirs.sort(), [path.join(fakeHome, '.claude'), profile].sort());
    // Uninstall from a shell without CLAUDE_CONFIG_DIR still finds the profile through the manifest.
    const env2 = { ...env }; delete env2.CLAUDE_CONFIG_DIR;
    assert.equal(cli(['uninstall', '--only', 'claude'], env2).status, 0);
    for (const dir of [path.join(fakeHome, '.claude'), profile]) assert.equal(readJ(path.join(dir, 'settings.json')).hooks, undefined);
  } finally { e.cleanup(); }
});

test('postinstall: runs only for real global installs, never fails npm', () => {
  const e = mkEnv();
  const post = path.join(ROOT, 'bin', 'postinstall.mjs');
  // `onecontext install` run by hand in this repo leaves its Cursor rule here, so look for a write, not for the file.
  const rule = () => fs.statSync(path.join(ROOT, '.cursor', 'rules', 'onecontext.mdc'), { throwIfNoEntry: false })?.mtimeMs, before = rule();
  const run = (extra) => spawnSync(process.execPath, [post], { env: { ...e.env, CI: '', ...extra }, cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  try {
    const local = run({ npm_config_global: '', npm_config_location: '' });
    assert.equal(local.status, 0);
    assert.equal(local.stdout.trim(), '', 'local/dependency installs stay silent and touch nothing');
    assert.ok(!fs.existsSync(path.join(e.dirs.codex, 'config.toml')));

    const optOut = run({ npm_config_global: 'true', ONECONTEXT_SKIP_POSTINSTALL: '1' });
    assert.equal(optOut.status, 0);
    assert.match(optOut.stdout, /skipped auto-setup \(ONECONTEXT_SKIP_POSTINSTALL=1\)/);
    assert.ok(!fs.existsSync(path.join(e.dirs.codex, 'config.toml')));

    const ci = run({ npm_config_global: 'true', CI: 'true' });
    assert.match(ci.stdout, /skipped auto-setup \(CI\)/);

    if (!(typeof process.getuid === 'function' && process.getuid() === 0)) {
      const g = run({ npm_config_location: 'global' });
      assert.equal(g.status, 0, g.stdout + g.stderr);
      assert.match(g.stdout, /codex\s+: wired/);
      assert.equal(count(fs.readFileSync(path.join(e.dirs.codex, 'config.toml'), 'utf8'), '[mcp_servers.onecontext]'), 1);
      assert.ok(fs.existsSync(path.join(e.dirs.home, 'postinstall.log')));
      assert.equal(rule(), before, 'never writes into the package dir');
    }
  } finally { e.cleanup(); }
});

test('JSONC edits keep comments, trailing commas and other members, and round-trip', async () => {
  const { jsoncSet, jsoncDelete, stripJsonc } = await import(path.join(ROOT, 'src', 'cli', 'installer.mjs'));
  const entry = { type: 'local', command: ['node', '/x y/onecontext.mjs', 'mcp'], enabled: true };
  const cases = [
    '{}',
    '{\n}\n',
    '// top\n{\n  "$schema": "https://opencode.ai/config.json", // trailing note\n  "theme": "dark",\n}\n',
    '{\n  "mcp": {\n    // keep me\n    "rea": { "type": "local", "command": ["npx", "rea"] },\n  },\n  /* block */ "x": "a // not a comment"\n}\n',
    '{\n\t"mcp": {}\n}\n',
  ];
  for (const src of cases) {
    const out = jsoncSet(src, 'mcp', 'onecontext', entry);
    const parsed = JSON.parse(stripJsonc(out));
    assert.deepEqual(parsed.mcp.onecontext, entry, src);
    for (const c of ['// top', '// trailing note', '// keep me', '/* block */', '"a // not a comment"']) if (src.includes(c)) assert.ok(out.includes(c), `${c} kept`);
    assert.equal(jsoncSet(out, 'mcp', 'onecontext', entry), out, 'idempotent');
    const back = jsoncDelete(out, 'mcp', 'onecontext');
    const before = JSON.parse(stripJsonc(src)), after = JSON.parse(stripJsonc(back));
    if (before.mcp && !Object.keys(before.mcp).length) delete before.mcp; // an empty "mcp" may be dropped
    assert.deepEqual(after, before, `round trip: ${JSON.stringify(src)}`);
    for (const c of ['// top', '// keep me', '/* block */']) if (src.includes(c)) assert.ok(back.includes(c), `${c} survives removal`);
  }
  assert.equal(jsoncDelete('{ "a": 1 }', 'mcp', 'onecontext'), null);
  assert.throws(() => jsoncSet('{ "mcp": [] }', 'mcp', 'onecontext', entry), /not an object/);
  assert.throws(() => jsoncSet('{ "a": ', 'mcp', 'onecontext', entry), /left untouched/);
});

test('install wires ~/.codex AND $CODEX_HOME; another tool\'s hooks keep their position in both', () => {
  const e = mkEnv();
  try {
    const fakeHome = path.join(e.base, 'fake-home');
    const profile = path.join(e.base, 'orca-codex');
    const other = JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo orca', timeout: 10 }] }] } });
    for (const d of [path.join(fakeHome, '.codex'), profile]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'hooks.json'), other); }
    const env = { ...e.env, HOME: fakeHome, CODEX_HOME: profile };
    delete env.ONECONTEXT_CODEX_DIR;
    const r = cli(['install', '--no-daemon', '--only', 'codex'], env);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /trust the OneContext hooks/);
    for (const d of [path.join(fakeHome, '.codex'), profile]) {
      const h = readJ(path.join(d, 'hooks.json')).hooks.UserPromptSubmit;
      assert.equal(h.length, 2);
      assert.equal(h[0].hooks[0].command, 'echo orca');
      assert.match(h[1].hooks[0].command, /^ONECONTEXT_MANAGED=1 node ".*user-prompt-submit\.mjs"$/);
      assert.equal(count(fs.readFileSync(path.join(d, 'config.toml'), 'utf8'), '[mcp_servers.onecontext]'), 1);
    }
    const env2 = { ...env }; delete env2.CODEX_HOME;
    assert.equal(cli(['uninstall', '--only', 'codex'], env2).status, 0);
    for (const d of [path.join(fakeHome, '.codex'), profile]) {
      assert.deepEqual(readJ(path.join(d, 'hooks.json')), JSON.parse(other));
      assert.ok(!fs.existsSync(path.join(d, 'config.toml')));
    }
  } finally { e.cleanup(); }
});
