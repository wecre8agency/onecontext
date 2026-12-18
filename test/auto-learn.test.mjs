// Auto-Learn (0 LLM tokens) + absolute node path for GUI apps. Every test runs in a temp ONECONTEXT_HOME,
// a temp git repo and a temp Claude dir, so no real vault, ~/.claude or LaunchAgent is ever touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-autolearn-'));
process.env.ONECONTEXT_HOME = path.join(tmp, 'home');
process.env.ONECONTEXT_CLAUDE_DIR = path.join(tmp, 'claude');
process.env.ONECONTEXT_NO_EXTERNAL = '1';
process.env.ONECONTEXT_AUTO_LEARN_INTERVAL_MS = '0';
process.env.ONECONTEXT_CLOUD_SYNC = '0';
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.ONECONTEXT_AUTO_LEARN;
fs.mkdirSync(process.env.ONECONTEXT_CLAUDE_DIR, { recursive: true });

const realHome = path.join(os.homedir(), '.onecontext');
const realAutoLearn = path.join(realHome, 'auto-learn.json');
const realAutoLearnBefore = fs.existsSync(realAutoLearn) ? fs.readFileSync(realAutoLearn, 'utf8') : null;

const learn = await import('../src/core/learn.mjs');
const home = process.env.ONECONTEXT_HOME;

const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
let n = 0;
async function makeRepo() {
  const repo = path.join(tmp, 'repo-' + (++n));
  const w = (rel, s) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), s); };
  w('package.json', JSON.stringify({ name: 'demo-' + n, scripts: { test: 'node --test', build: 'tsc' } }, null, 2));
  w('README.md', '# Demo\n\nA small demo service.\n');
  w('src/web/index.js', 'export const x = 1;\n');
  w('.github/workflows/ci.yml', 'name: ci\non: [push]\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n');
  git(repo, 'init', '-q'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
  const paths = await import('../src/core/paths.mjs');
  paths.registerProject(repo);
  fs.mkdirSync(path.join(repo, '.onecontext', 'wiki'), { recursive: true });
  return { repo, w, vault: path.join(repo, '.onecontext') };
}

test('computeRepoFingerprint: fast, read-only, stable, moves on manifest and HEAD changes', async () => {
  const { repo, w } = await makeRepo();
  const t0 = performance.now();
  const a = learn.computeRepoFingerprint(repo);
  const ms = performance.now() - t0;
  assert.match(a.fingerprint, /^[0-9a-f]{32}$/);
  assert.match(a.head, /^[0-9a-f]{40}$/);
  assert.ok(ms < 50, `fingerprint took ${ms} ms`);
  assert.equal(learn.computeRepoFingerprint(repo).fingerprint, a.fingerprint, 'stable when nothing changed');
  assert.ok(!fs.existsSync(path.join(repo, '.onecontext', 'learn-state.json')), 'fingerprint never writes');
  w('package.json', JSON.stringify({ name: 'demo', scripts: { test: 'vitest' } }));
  const b = learn.computeRepoFingerprint(repo);
  assert.notEqual(b.fingerprint, a.fingerprint, 'manifest change moves fingerprint');
  git(repo, 'commit', '-qam', 'second');
  const c = learn.computeRepoFingerprint(repo);
  assert.notEqual(c.head, a.head);
  assert.notEqual(c.fingerprint, b.fingerprint, 'HEAD change moves fingerprint');
  // A non-git folder still fingerprints.
  const plain = fs.mkdtempSync(path.join(tmp, 'plain-'));
  assert.match(learn.computeRepoFingerprint(plain).fingerprint, /^[0-9a-f]{32}$/);
});

test('maybeAutoLearn: learns once, skips when unchanged (0 writes), re-runs on change, preserves hand edits', async () => {
  const { repo, w, vault } = await makeRepo();
  const first = await learn.maybeAutoLearn({ projectDir: repo, homeDir: home });
  assert.equal(first.skipped, false);
  assert.ok(first.result.created.length > 0);
  const stateFile = path.join(vault, 'learn-state.json');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(state.fingerprint, learn.computeRepoFingerprint(repo).fingerprint);
  assert.ok(state.lastRunAt && state.head);

  const snap = () => { const m = {}; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else m[p] = fs.statSync(p).mtimeMs + ':' + fs.readFileSync(p, 'utf8'); } }; walk(vault); return m; };
  const before = snap();
  const again = await learn.maybeAutoLearn({ projectDir: repo, homeDir: home });
  assert.deepEqual(again, { skipped: true, reason: 'unchanged' });
  assert.deepEqual(snap(), before, 'unchanged fingerprint = 0 disk writes');

  // Hand-edit a learned note: the next auto run must keep it.
  const conv = path.join(vault, 'wiki', 'knowledge', 'architecture-overview.md');
  assert.ok(fs.existsSync(conv), 'architecture note was learned: ' + first.result.created.join(', '));
  fs.writeFileSync(conv, fs.readFileSync(conv, 'utf8') + '\n- My own rule: keep it short.\n');
  w('Cargo.toml', '[package]\nname = "demo"\nversion = "0.1.0"\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'rust');
  const third = await learn.maybeAutoLearn({ projectDir: repo, homeDir: home });
  assert.equal(third.skipped, false, 'manifest + HEAD change re-runs');
  assert.ok(third.result.preserved.includes('Architecture overview'));
  assert.match(fs.readFileSync(conv, 'utf8'), /My own rule: keep it short\./);
  assert.notEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).fingerprint, state.fingerprint);
});

test('maybeAutoLearn: background refreshes do not add Token Meter cost for rewritten notes', async () => {
  const { repo, w } = await makeRepo();
  const idx = await import('../src/core/index-db.mjs');
  const added = () => { const db = idx.openIndexDb(); try { return idx.getSavings(db).added.tokens; } finally { db.close(); } };
  await learn.maybeAutoLearn({ projectDir: repo, homeDir: home }); // first learn creates notes, counted once
  const after1 = added();
  w('README.md', '# Demo\n\nA small demo service, now with a changed description.\n');
  const r = await learn.maybeAutoLearn({ projectDir: repo, homeDir: home });
  assert.equal(r.skipped, false);
  assert.equal(r.result.created.length, 0);
  assert.equal(added(), after1, 'refreshing existing learned notes never double-counts');
});

test('maybeAutoLearn respects opt-outs: auto-learn.json, ONECONTEXT_AUTO_LEARN=0, home dir, missing vault', async () => {
  const { repo } = await makeRepo();
  assert.equal(learn.readAutoLearn(home), true, 'on by default');
  learn.writeAutoLearn(home, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'auto-learn.json'), 'utf8')).enabled, false);
  assert.equal(learn.readAutoLearn(home), false);
  assert.deepEqual(await learn.maybeAutoLearn({ projectDir: repo, homeDir: home }), { skipped: true, reason: 'disabled' });
  learn.writeAutoLearn(home, true);
  assert.equal((await learn.maybeAutoLearn({ projectDir: repo, homeDir: home, env: { ONECONTEXT_AUTO_LEARN: '0' } })).reason, 'disabled-env');
  assert.equal((await learn.maybeAutoLearn({ projectDir: os.homedir(), homeDir: home })).reason, 'home-dir');
  const novault = fs.mkdtempSync(path.join(tmp, 'novault-'));
  assert.equal((await learn.maybeAutoLearn({ projectDir: novault, homeDir: home })).reason, 'no-vault');
  assert.ok(!fs.existsSync(path.join(repo, '.onecontext', 'learn-state.json')), 'no state written while skipped');
});

test('CLI: learn --auto status|off|on and learn auto status', async () => {
  const { repo } = await makeRepo();
  const { main } = await import('../src/cli/commands.mjs');
  const run = async (...argv) => { const lines = []; const code = await main(argv, { out: (s) => lines.push(String(s)), err: (s) => lines.push(String(s)) }); return { code, text: lines.join('\n') }; };
  let r = await run('learn', '--auto', 'status', '--project', repo, '--json');
  assert.equal(r.code, 0); assert.equal(JSON.parse(r.text).enabled, true);
  r = await run('learn', '--auto', 'off', '--project', repo);
  assert.equal(r.code, 0); assert.equal(learn.readAutoLearn(home), false);
  assert.match(r.text, /off/i);
  r = await run('learn', 'auto', 'status', '--project', repo, '--json');
  assert.equal(JSON.parse(r.text).enabled, false);
  r = await run('learn', '--auto=on', '--project', repo);
  assert.equal(r.code, 0); assert.equal(learn.readAutoLearn(home), true);
  r = await run('learn', '--auto', 'maybe', '--project', repo);
  assert.equal(r.code, 2);
  assert.doesNotMatch(r.text, /[\u2013\u2014]/, 'no en or em dashes in CLI output');
});

test('daemon: auto-learn timer is unref\'d, ticks without writes when unchanged, and is cleared on close', async () => {
  const { repo, vault } = await makeRepo();
  await learn.maybeAutoLearn({ projectDir: repo, homeDir: home });
  const stateBefore = fs.readFileSync(path.join(vault, 'learn-state.json'), 'utf8');
  process.env.ONECONTEXT_AUTO_LEARN_INTERVAL_MS = '60000';
  const { startDaemonServer } = await import('../src/daemon/server.mjs');
  const daemon = await startDaemonServer({ port: 0, projectDir: repo });
  try {
    assert.ok(daemon.autoLearnTimer, 'timer created');
    assert.equal(daemon.autoLearnTimer.hasRef(), false, 'never keeps the process alive');
    await daemon.autoLearnTick();
    assert.equal(fs.readFileSync(path.join(vault, 'learn-state.json'), 'utf8'), stateBefore, 'unchanged = no rewrite');
  } finally { await daemon.close(); process.env.ONECONTEXT_AUTO_LEARN_INTERVAL_MS = '0'; }
  assert.equal(daemon.autoLearnTimer._destroyed, true, 'cleared on close');
  const off = await startDaemonServer({ port: 0, projectDir: repo });
  try { assert.equal(off.autoLearnTimer, null, 'ONECONTEXT_AUTO_LEARN_INTERVAL_MS=0 disables the timer'); } finally { await off.close(); }
});

test('installer: nodeBin() is "node" when isolated, absolute execPath otherwise; ownsStatusLine matches both', async () => {
  const inst = await import('../src/cli/installer.mjs');
  assert.equal(inst.nodeBin(), 'node', 'isolated test runs keep bare node');
  const real = inst.nodeBin({ ONECONTEXT_HOME: path.join(os.homedir(), '.onecontext') });
  assert.ok(real === process.execPath || real === 'node', real);
  if (/^node(?:\.exe)?$/i.test(path.basename(process.execPath))) assert.equal(real, process.execPath);
  const ctx = { ROOT: path.join(tmp, 'pkg') };
  const bare = { statusLine: { type: 'command', command: inst.statusCommand(ctx.ROOT, 'node') } };
  const abs = { statusLine: { type: 'command', command: inst.statusCommand(ctx.ROOT, JSON.stringify(process.execPath)) } };
  const other = { statusLine: { type: 'command', command: 'my-own-statusline' } };
  assert.equal(inst.ownsStatusLine(bare, ctx), true);
  assert.equal(inst.ownsStatusLine(abs, ctx), true);
  assert.equal(inst.ownsStatusLine(other, ctx), false);
});

test('no real home mutation from these tests', () => {
  const now = fs.existsSync(realAutoLearn) ? fs.readFileSync(realAutoLearn, 'utf8') : null;
  assert.equal(now, realAutoLearnBefore);
});
