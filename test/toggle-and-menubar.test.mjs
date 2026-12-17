import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { startDaemonServer } from '../src/daemon/server.mjs';
import { openIndexDb, recordTelemetry } from '../src/core/index-db.mjs';
import { savePage } from '../src/core/wiki.mjs';
import { getToggleState } from '../src/core/paths.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const bin = path.join(root, 'bin', 'onecontext.mjs');
const hookPath = name => path.join(root, 'src', 'hooks', name + '.mjs');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oc controls '));
  const home = path.join(base, 'home'), project = path.join(base, 'project'), claude = path.join(base, 'claude');
  for (const dir of [home, project, claude]) fs.mkdirSync(dir);
  const env = {
    ...process.env, ONECONTEXT_HOME: home, ONECONTEXT_PROJECT_DIR: project, ONECONTEXT_CLAUDE_DIR: claude,
    ONECONTEXT_PORT: '1', ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_NO_EXTERNAL: '1',
    ONECONTEXT_CLOUD_SYNC: '0', ONECONTEXT_DB_SYNC: '0',
  };
  const run = (argv, input = '', status = 0) => {
    const result = spawnSync(process.execPath, argv, { input, env, cwd: project, encoding: 'utf8', timeout: 90000 });
    assert.equal(result.status, status, result.error?.message || result.stderr || result.stdout);
    return result.stdout;
  };
  const cli = (...args) => run([bin, ...args]).trim();
  const hook = (name, payload, ...args) => run([hookPath(name), ...args], typeof payload === 'string' ? payload : JSON.stringify(payload));
  t.after(() => fs.rmSync(base, { force: true, recursive: true }));
  return { home, project, claude, env, run, cli, hook };
}

test('daemon toggle persists CLI changes and refresh reindexes new Markdown with local origin checks', async t => {
  const { home, project, cli } = fixture(t);
  const old = process.env;
  process.env = { ...old, ONECONTEXT_HOME: home, ONECONTEXT_PROJECT_DIR: project, ONECONTEXT_DB_SYNC: '0', ONECONTEXT_CLOUD_SYNC: '0' };
  let daemon;
  try {
    daemon = await startDaemonServer({ port: 0, projectDir: project });
    const get = async route => (await fetch(daemon.url + route)).json();
    const post = async (route, body, status = 200, origin = daemon.url) => {
      const res = await fetch(daemon.url + route, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(res.status, status);
      return res.json();
    };
    assert.deepEqual(await get('/api/toggle'), { ok: true, enabled: true, paused: false, updatedAt: null });
    assert.equal((await get('/api/savings?range=7d')).enabled, true);
    for (const route of ['/api/refresh', '/api/toggle']) await post(route, {}, 403, 'https://example.org');
    for (const enabled of ['false', null, 0]) await post('/api/toggle', { enabled }, 400);
    assert.equal(getToggleState().enabled, true);
    const off = await post('/api/toggle', { enabled: false });
    assert.deepEqual(off, { ok: true, enabled: false, paused: true, updatedAt: new Date(off.updatedAt).toISOString() });
    assert.deepEqual(off, { ok: true, ...read(path.join(home, 'toggle.json')) });
    assert.equal((await get('/api/savings')).enabled, false);
    const page = savePage(path.join(home, 'personal'), { scope: 'personal', type: 'knowledge', title: 'Reindex check', body: 'Live refresh' });
    const hasPage = async () => (await get('/api/pages')).pages.some(p => p.id === page.id);
    assert.equal(await hasPage(), false);
    const refresh = await post('/api/refresh', {});
    assert.equal(refresh.ok, true);
    assert.equal(refresh.paused, true);
    assert.ok(refresh.pagesSynced > 0);
    assert.equal(await hasPage(), true);
    const { range, text, enabled, ...savings } = await get('/api/savings?range=all');
    assert.deepEqual(refresh.savings, savings);
    assert.equal((await post('/api/toggle', {})).enabled, true);
    assert.equal(cli('toggle'), 'OneContext: OFF (paused)');
    assert.equal((await get('/api/toggle')).paused, true);
    assert.equal(cli('on'), 'OneContext: ON');
    assert.equal((await get('/api/savings')).enabled, true);
  } finally {
    await daemon?.close();
    process.env = old;
  }
});

test('concurrent CLI toggles serialize across SQLite and fallback runtimes', async t => {
  const { home, project, env, cli } = fixture(t);
  cli('on');
  const processes = Array.from({ length: 6 }, (_, index) => promisify(execFile)(process.execPath, [bin, 'toggle'], {
    cwd: project, env: { ...env, ONECONTEXT_SQLITE_FALLBACK: String(index % 2) },
  }));
  const results = await Promise.all(processes);
  assert.equal(results.filter(r => r.stdout.trim() === 'OneContext: ON').length, 3);
  assert.equal(read(path.join(home, 'toggle.json')).enabled, true);
  assert.deepEqual(fs.readdirSync(home), ['toggle.json']);
});

test('off bypasses every hook before writes or trimming, on resumes next invocation', t => {
  const { cli, hook, project, home } = fixture(t);
  const payload = {
    cwd: project, session_id: 'pause-test', source: 'startup', prompt: 'Remember to always run project tests before release.',
    tool_name: 'Bash', command: 'npm test', tool_input: { command: 'npm test' },
    tool_response: { stdout: 'Compiling project src/foo.js\n'.repeat(1500), stderr: '', interrupted: false, isImage: false },
  };
  assert.equal(cli('off'), 'OneContext: OFF (paused)');
  const before = fs.readdirSync(home);
  for (const name of ['session-start', 'user-prompt-submit', 'pre-tool-use', 'post-tool-use', 'post-tool-failure', 'pre-compact', 'post-compact', 'session-end']) {
    assert.equal(hook(name, payload), '', name);
  }
  for (const event of ['beforeSubmitPrompt', 'afterShellExecution']) {
    assert.deepEqual(JSON.parse(hook('cursor-hook', payload, '--event', event)), { continue: true });
  }
  assert.deepEqual(fs.readdirSync(home), before);
  assert.deepEqual(fs.readdirSync(project), []);
  assert.equal(cli('on'), 'OneContext: ON');
  assert.ok(JSON.parse(hook('session-start', payload)).hookSpecificOutput.additionalContext);
  const trimmed = JSON.parse(hook('post-tool-use', payload)).hookSpecificOutput.updatedToolOutput.stdout;
  assert.ok(trimmed.length < payload.tool_response.stdout.length);
  assert.deepEqual(JSON.parse(hook('cursor-hook', payload, '--event', 'afterShellExecution')), { continue: true });
  const queue = fs.readFileSync(path.join(home, 'queue.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(queue.some(e => e.type === 'firewall'));
  assert.ok(queue.some(e => e.type === 'trace_step' && e.tool === 'Shell'));
});

function seedSavings(home, forceFallback = false) {
  const db = openIndexDb(path.join(home, 'index.sqlite'), { forceFallback });
  try {
    recordTelemetry(db, { type: 'firewall', bytesIn: 692000, bytesOut: 52000, estTokensSaved: 160000 });
    recordTelemetry(db, { type: 'context_injected', bytesOut: 4000 });
  } finally { db.close(); }
}

for (const fallback of [false, true]) {
  test('statusLine uses net savings offline, tolerates malformed stdin and respects pause (fallback=' + fallback + ')', t => {
    const { cli, hook, home, env } = fixture(t);
    if (fallback) env.ONECONTEXT_SQLITE_FALLBACK = '1';
    assert.equal(hook('statusline', ''), '1C ON · 0 saved\n');
    assert.deepEqual(fs.readdirSync(home), []);
    seedSavings(home, fallback);
    assert.equal(hook('statusline', 'bad JSON'), '1C ON · 159k saved (92%)\n');
    cli('off');
    assert.equal(hook('statusline', {}), '1C OFF · 159k saved\n');
    cli('toggle');
    assert.equal(hook('statusline', null), '1C ON · 159k saved (92%)\n');
  });
}

test('Claude install upgrades only managed status lines and removes only its own command', t => {
  const { cli, claude } = fixture(t);
  const file = path.join(claude, 'settings.json');
  const install = () => cli('install', '--only', 'claude', '--no-daemon');
  const uninstall = () => cli('uninstall', '--only', 'claude');
  const managed = { type: 'command', command: 'node ' + JSON.stringify(hookPath('statusline')) };
  install();
  assert.deepEqual(read(file).statusLine, managed);
  const oldRoot = path.join(claude, 'previous install');
  fs.writeFileSync(file, JSON.stringify({ env: { ONECONTEXT_ROOT: oldRoot }, statusLine: {
    type: 'command', command: 'node ' + JSON.stringify(path.join(oldRoot, 'src/hooks/statusline.mjs')),
  } }));
  install();
  assert.deepEqual(read(file).statusLine, managed);
  uninstall();
  assert.ok(!('statusLine' in read(file)));
  const custom = { type: 'command', command: 'node "/custom/src/hooks/statusline.mjs"', padding: 2 };
  fs.writeFileSync(file, JSON.stringify({ statusLine: custom }));
  install();
  assert.deepEqual(read(file).statusLine, custom);
  uninstall();
  assert.deepEqual(read(file).statusLine, custom);
});

test('share starts the local daemon, reuses its port and serves live statusLine savings', async t => {
  const { home, env, cli, run, hook } = fixture(t);
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  env.ONECONTEXT_PORT = String(socket.address().port);
  await new Promise(resolve => socket.close(resolve));
  run([bin, 'share', '--range', 'bad', '--no-browser'], '', 2);
  assert.ok(!fs.existsSync(path.join(home, 'daemon.json')));
  const base = 'http://127.0.0.1:' + env.ONECONTEXT_PORT;
  try {
    assert.equal(cli('share', '--range', '7d', '--no-browser'), base + '/?share=1&range=7d');
    const daemon = read(path.join(home, 'daemon.json'));
    assert.equal((await (await fetch(base + '/api/health')).json()).pid, daemon.pid);
    assert.equal(cli('share', '--no-browser'), base + '/?share=1&range=all');
    assert.equal(read(path.join(home, 'daemon.json')).pid, daemon.pid);
    seedSavings(home);
    // A separate home contains only the port file, so no offline path can produce the saved amount.
    const view = path.join(home, 'view');
    fs.mkdirSync(view);
    fs.writeFileSync(path.join(view, 'daemon.json'), JSON.stringify(daemon));
    delete env.ONECONTEXT_PORT;
    env.ONECONTEXT_HOME = view;
    assert.equal(hook('statusline', {}), '1C ON · 159k saved (92%)\n');
  } finally {
    env.ONECONTEXT_HOME = home;
    if (fs.existsSync(path.join(home, 'daemon.json'))) cli('daemon', 'stop');
  }
});

test('menubar builds a background-only native bundle and reuses its executable', t => {
  const { cli, home } = fixture(t);
  const app = cli('menubar', '--build-only');
  if (process.platform !== 'darwin') return assert.match(app, /macOS-only.*onecontext share.*onecontext graph/);
  assert.equal(app, path.join(home, 'OneContextBar.app'));
  const binary = path.join(app, 'Contents/MacOS/OneContextBar');
  const plist = path.join(app, 'Contents/Info.plist');
  fs.accessSync(binary, fs.constants.X_OK);
  const check = spawnSync('plutil', ['-extract', 'LSUIElement', 'raw', plist], { encoding: 'utf8' });
  assert.equal(check.stdout.trim(), 'true', check.stderr);
  const before = fs.statSync(binary).mtimeMs;
  assert.equal(cli('menubar', '--build-only'), app);
  assert.equal(fs.statSync(binary).mtimeMs, before);
  assert.ok(!fs.existsSync(path.join(home, 'daemon.json')));
});
