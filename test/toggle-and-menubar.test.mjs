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
    ONECONTEXT_CLOUD_SYNC: '0', ONECONTEXT_DB_SYNC: '0', ONECONTEXT_USAGE_HOME: base,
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
    const { range, text, enabled, proxyOn, since, ...savings } = await get('/api/savings?range=7d');
    const { since: refreshSince, ...refreshed } = refresh.savings;
    assert.deepEqual(refreshed, savings);
    assert.ok(Math.abs(Date.parse(refreshSince) - Date.parse(since)) < 60000, 'both cover the same 7 days');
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
  // The floating HUD popup hosts the share card in a WKWebView, so the binary must link WebKit.
  assert.match(spawnSync('otool', ['-L', binary], { encoding: 'utf8' }).stdout, /WebKit\.framework/);
  const before = fs.statSync(binary).mtimeMs;
  assert.equal(cli('menubar', '--build-only'), app);
  assert.equal(fs.statSync(binary).mtimeMs, before);
  assert.ok(!fs.existsSync(path.join(home, 'daemon.json')));
});

test('HUD Swift source compiles cleanly with Cocoa + WebKit and keeps the floating panel contract', { skip: process.platform !== 'darwin' }, t => {
  const source = path.join(root, 'macos', 'OneContextBar.swift');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'oc hud build '));
  t.after(() => fs.rmSync(out, { force: true, recursive: true }));
  const r = spawnSync('swiftc', ['-O', '-framework', 'Cocoa', '-framework', 'WebKit', '-framework', 'Carbon', source, '-o', path.join(out, 'OneContextBar')], { encoding: 'utf8', timeout: 300000 });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /error:/);
  const swift = fs.readFileSync(source, 'utf8');
  for (const needle of ['.nonactivatingPanel', 'level = .statusBar', '.fullScreenAuxiliary', '.canJoinAllSpaces', 'becomesKeyOnlyIfNeeded',
    'hidesOnDeactivate = false', 'name: "onecontext"', '"copyPng"', '"downloadPng"', '"openExternal"', '"stateChanged"', 'hud=1', 'Reset HUD Position']) {
    assert.ok(swift.includes(needle), needle);
  }
  // One pill click opens the compact Data view (no share=1); the menu item still opens the savings card.
  assert.match(swift, /@objc private func togglePopup\(\) \{\s*if popupVisible \{ hidePopup\(\) \} else \{ showPopup\(share: false\) \}/);
  assert.match(swift, /@objc private func share\(\) \{ showPopup\(share: true\) \}/);
  // Opening the full graph in the browser minimizes the popup; share links (X) leave it open.
  assert.match(swift, /NSWorkspace\.shared\.open\(url\)\s*\/\/[^\n]*\n\s*if isLocal\(url\) \|\| body\["minimize"\] as\? Bool == true \{ minimizeForGraph\(\) \}/);
  assert.match(swift, /@objc private func graph\(\) \{\s*minimizeForGraph\(\)\s*open\("\/"\)/);
  // ...and the bar folds back to its edge tab too, not just the card.
  assert.match(swift, /private func minimizeForGraph\(\) \{\s*hidePopup\(\)\s*if hudVisible \{ setCollapsed\(true\) \}\s*\}/);
  // Clicking the docked 1C tab brings the bar back flush against the same edge (no 12px inset).
  assert.match(swift, /peekTab\.onExpand = \{ \[weak self\] in self\?\.setCollapsed\(false\) \}/);
  assert.match(swift, /targetOrigin\.x = hudDockLeft \? visible\.minX : \(visible\.maxX - Self\.pillSize\.width\)/);
  assert.match(swift, /let pad: CGFloat = 0 /);
  assert.ok(swift.includes('let path = share ? "/?share=1&hud=1&range=all" : "/?hud=1"'));
  assert.ok(swift.includes('"Share Savings Card on X..."') && swift.includes('"Open Knowledge Graph"'));
  assert.match(swift, /defaultPopupSize = NSSize\(width: 660, height: 480\)/);
  assert.match(swift, /minPopupSize = NSSize\(width: 520, height: 400\)/);
  assert.ok(swift.includes('.resizable') && swift.includes('panel.minSize = Self.minPopupSize'));
  // Trackpad and keys: the popup activates the app, and gestures macOS sent elsewhere are forwarded to the graph.
  assert.match(swift, /panel\.orderFrontRegardless\(\)\s*focusPopup\(\)/);
  assert.match(swift, /addGlobalMonitorForEvents\(matching: \[\.magnify, \.scrollWheel\]\)/);
  assert.match(swift, /if NSApp\.isActive \{ previousApp\?\.activate\(\) \}/, 'closing gives the focus back');
  assert.doesNotMatch(r.stderr, /warning:/);
});

test('LaunchAgent plist is written and removed only inside an isolated directory', async t => {
  const mb = await import('../src/cli/menubar.mjs');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oc agents '));
  t.after(() => fs.rmSync(base, { force: true, recursive: true }));
  const home = path.join(base, 'home'), agents = path.join(base, 'LaunchAgents');
  const real = path.join(os.homedir(), 'Library', 'LaunchAgents', mb.BAR_LABEL + '.plist');
  const realBefore = fs.existsSync(real) ? fs.readFileSync(real, 'utf8') : null;
  assert.equal(mb.isDefaultHome(home, {}), false);
  assert.equal(mb.isDefaultHome(path.join(os.homedir(), '.onecontext'), { ONECONTEXT_HOME: home }), false);
  assert.equal(mb.isDefaultHome(path.join(os.homedir(), '.onecontext'), {}), true);

  const file = mb.installMenuBarLaunchAgent({ homeDir: home, launchAgentsDir: agents });
  assert.equal(file, path.join(agents, 'com.wecre8agency.onecontext.bar.plist'));
  const xml = fs.readFileSync(file, 'utf8');
  assert.match(xml, /<key>Label<\/key><string>com\.wecre8agency\.onecontext\.bar<\/string>/);
  assert.match(xml, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(xml, /<key>KeepAlive<\/key><false\/>/);
  assert.ok(xml.includes(`<array><string>${path.join(home, 'OneContextBar.app', 'Contents', 'MacOS', 'OneContextBar')}</string></array>`));
  if (process.platform === 'darwin') {
    const lint = spawnSync('plutil', ['-lint', file], { encoding: 'utf8' });
    assert.equal(lint.status, 0, lint.stdout + lint.stderr);
    assert.equal(spawnSync('plutil', ['-extract', 'ProgramArguments.0', 'raw', file], { encoding: 'utf8' }).stdout.trim(),
      path.join(home, 'OneContextBar.app/Contents/MacOS/OneContextBar'));
  }
  assert.match(mb.launchAgentPlist('/a&b<c>'), /<string>\/a&amp;b&lt;c&gt;<\/string>/);

  assert.deepEqual(mb.uninstallMenuBarLaunchAgent({ homeDir: home, launchAgentsDir: agents }), { file, removed: true, stopped: 0 });
  assert.ok(!fs.existsSync(file));
  assert.equal(mb.uninstallMenuBarLaunchAgent({ homeDir: home, launchAgentsDir: agents }).removed, false);
  assert.deepEqual(mb.menuBarPids(path.join(home, 'OneContextBar.app/Contents/MacOS/OneContextBar')), []);
  assert.equal(fs.existsSync(real) ? fs.readFileSync(real, 'utf8') : null, realBefore);
});

test('install and uninstall never touch the login item or the bar for an isolated home', t => {
  const { cli } = fixture(t);
  const real = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.wecre8agency.onecontext.bar.plist');
  const before = fs.existsSync(real) ? fs.statSync(real).mtimeMs : null;
  const installed = cli('install', '--only', 'claude', '--no-daemon');
  const removed = cli('uninstall', '--only', 'claude');
  if (process.platform === 'darwin') {
    assert.match(installed, /menubar {2}: skipped \(custom ONECONTEXT_HOME\)/);
    assert.match(cli('install', '--dry-run', '--no-menubar', '--only', 'claude'), /menubar {2}: skipped \(--no-menubar\)/);
  } else assert.doesNotMatch(installed, /menubar/);
  assert.doesNotMatch(removed, /menubar/);
  assert.equal(fs.existsSync(real) ? fs.statSync(real).mtimeMs : null, before);
});

test('share card ?hud=1 mode is self-contained and only uses the native bridge inside OneContext Bar', () => {
  const html = fs.readFileSync(path.join(root, 'src', 'ui', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.ok(scripts.length > 0);
  for (const code of scripts) assert.doesNotThrow(() => new Function(code));
  assert.doesNotMatch(html, /\d(?:d|s|l)?vh\b/);
  assert.doesNotMatch(html, /[–—]/);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href="(?!data:)/i);
  assert.match(html, /classList\.add\('hud-mode'\)/);
  assert.match(html, /html\.hud-mode #shareModal\{inset:0/);
  for (const type of ['copyPng', 'downloadPng', 'openExternal', 'close', 'stateChanged']) assert.ok(html.includes(`type: '${type}'`), type);
  assert.match(html, /HUD && !!window\.webkit\?\.messageHandlers\?\.onecontext/);
  // ?hud=1 alone is the compact Data | Graph | Share popup; ?hud=1&share=1 stays the share-only card.
  assert.match(html, /html\.hud-share body>:not\(#shareModal\):not\(#toast\)\{display:none!important\}/);
  // A bare project name in the header read like a username, so it only appears as a labelled picker, on the Graph tab.
  assert.match(html, /#hudVault\{display:none\}\s*#hudBar\[data-tab="graph"\] #hudVault\{display:inline-flex\}/, 'the vault picker shows on the Graph tab only');
  assert.match(html, /<button type="button" id="hudVault"[^>]*aria-haspopup="dialog"[^>]*aria-label="Vault: /, 'it is a labelled picker button');
  for (const id of ['hudBar', 'hudOpen', 'hudClose', 'hudBack']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /html\.hud-graph #hudBar\{[^}]*height:44px/);
  for (const id of ['hudTabs', 'hudData', 'hudTabData', 'hudTabGraph', 'hudTabShare', 'hdRange', 'hdRefresh', 'hudToggleBtn', 'hdSavedN', 'hdUsedN', 'hdAgents', 'hdDays', 'hdVaultN']) assert.ok(html.includes(`id="${id}"`), id);
  // One pill click lands on Data; Graph and Share are one tab away and Share returns to the tab it came from.
  assert.match(html, /HudTabs\.set\(HudTabs\.TABS\.includes\(HUD_TAB\) && HUD_TAB !== 'share' \? HUD_TAB : 'data'\)/);
  assert.match(html, /aria-selected="true" aria-controls="hudData">Data</);
  // The popup sits under the bar, whose numbers cover every project: a vault picked in the Graph tab must not filter them.
  const query = (hud, vault) => new Function('HUD', 'S', html.match(/const vaultQuery = [^\n]+/)[0] + '; return vaultQuery();')(hud, { vault });
  assert.equal(query(true, 'project:one'), ''); assert.equal(query(false, 'project:one'), '&projectId=one'); assert.equal(query(false, 'all'), '');
  assert.match(html, /const full = S\.vault === 'all' \? S\.full : this\.whole;/, 'notes and links are counted over every vault too');
  assert.match(html, /const u = Usage\.data && Usage\.data\.range === R \? Usage\.data : null/, 'one failed read never shows as zero use');
  assert.equal(html.match(/class="mt-days"/g).length, 1, 'the 14-day chart has one renderer');
  assert.match(html, /\.mt-days i:hover \.mt-tip\{display:flex\}/, 'hovering a day shows its numbers in the page: native titles are unreliable in the popup');
  assert.match(html, /const days = daily \? Meter\.days\(daily\) : '';\s*if \(days !== this\.daysHtml\)/, 'the Data tab shows the 14-day chart and keeps the hover value across repaints');
  assert.match(html, /fitGraph\(\) \{ requestAnimationFrame\(\(\) => \{ Graph\.resize\(\); Graph\.fit\(\); \}\); \}/);
  assert.match(html, /else if \(typeof HudTabs !== 'undefined'\) HudTabs\.shareClosed\(\)/);
  assert.match(html, /await Promise\.all\(\[api\('GET', `\/api\/savings[^\]]*open \|\| HUD_GRAPH \? Usage\.load\(\) : null\]\)/, 'Data reads real /api/savings and /api/usage, always together');
  assert.match(html, /html\.hud-mode\.hud-graph #shareModal\{top:44px;bottom:0;height:auto\}/, 'the Share tab keeps the tab bar visible');
  assert.match(html, /const url = location\.origin \+ '\/';\s*if \(Native\.post\(\{ type: 'openExternal', url, minimize: true \}\)\) return;/, 'Open full asks the native popup to minimize');
  assert.match(html, /if \(!ShareCard\.isOpen\(\)\) ShareCard\.open\(Meter\.range\)/);
  assert.match(html, /if \(!HUD_GRAPH\) Native\.post\(\{ type: 'close' \}\)/, 'closing the card from the graph popup returns to the graph');
  assert.doesNotMatch(html, /border-radius:(?!0)[^;}]*;[^}]*#hud|#hud[^{]*\{[^}]*border-radius:[1-9]/);
});

test('graph zoom: a two-finger swipe and a pinch both zoom clearly, a mouse notch never jumps', () => {
  const html = fs.readFileSync(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  const src = html.match(/function wheelZoom\(ev\) \{[\s\S]*?\n  \}/)[0];
  const zoom = new Function('clamp', src + '; return wheelZoom;')((v, a, b) => Math.min(b, Math.max(a, v)));
  const total = (n, ev) => zoom({ deltaMode: 0, ctrlKey: false, ...ev }) ** n;
  assert.ok(total(20, { deltaY: -10 }) > 2.5, '200 px swipe');
  assert.ok(total(12, { deltaY: -6, ctrlKey: true }) > 2, 'pinch');
  assert.ok(total(1, { deltaY: -120 }) < 1.4, 'mouse notch');
  assert.ok(Math.abs(total(1, { deltaY: -10 }) * total(1, { deltaY: 10 }) - 1) < 1e-9, 'in and out cancel');
});

test('14-day chart: recall has its own scale, so a 200x bigger day looks 200x bigger next to huge savings', () => {
  const html = fs.readFileSync(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  const src = html.match(/\n  (days\(daily\) \{[\s\S]*?\n  \}),/)[1];
  const meter = new Function('esc', `return { fmt: String, ${src} }`)(String);
  const out = meter.days([{ day: '2026-12-15', saved: 157292, added: 1000 }, { day: '2026-12-18', saved: 0, added: 200000 }, { day: '2026-12-20', saved: 233737207, added: 50000 }, { day: '2026-12-21', saved: 0, added: 0 }]);
  const heights = (cls) => [...out.matchAll(new RegExp(`<b class="${cls}" style="height:([\\d.]+)%`, 'g'))].map((m) => Number(m[1]));
  assert.deepEqual(heights('a'), [0.5, 100, 25, 0]);
  assert.deepEqual(heights(''), [0.1, 0, 100, 0]);
  assert.match(out, /recalled<u>, max<\/u> 200000/, 'each side prints its own maximum');
  assert.doesNotMatch(meter.days([]), /NaN|Infinity/);
});

test('one savings percentage, worked out by the daemon, and no wide default scrollbar in the pop-up', () => {
  const html = fs.readFileSync(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  assert.ok(!/contextImpact|of all tokens used/.test(html), 'no second percentage on another base');
  assert.ok(!/\/ total\) \* 100[^;]*saved/.test(html), 'the page never divides savings by use itself');
  assert.match(html, /\n\*\{[^}]*scrollbar-width:thin;scrollbar-color:var\(--line2\) transparent\}/);
  assert.match(html, /\n\.hd-rows\{[^}]*scrollbar-width:none\}/, 'the agent list scrolls without a bar');
  assert.match(html, /\n\.hd-rows::-webkit-scrollbar\{display:none\}/, 'also where scrollbar-width is unknown');
});

test('bar, menu bar and Refresh all cover the last 7 days and say so', () => {
  const swift = fs.readFileSync(new URL('../macos/OneContextBar.swift', import.meta.url), 'utf8');
  const server = fs.readFileSync(new URL('../src/daemon/server.mjs', import.meta.url), 'utf8');
  assert.ok(swift.includes('fetch("/api/savings?range=7d")'));
  assert.ok(!swift.includes('fetch("/api/savings?range=all")'));
  assert.ok(swift.includes('savings.percentShort + " · 7d"'), 'menu bar names its period');
  assert.equal(swift.split('", last 7 days"').length - 1, 3, 'every hover text names its period');
  assert.ok(server.includes("savings:await savings('7d')"), 'Refresh does not switch the bar to another period');
});
