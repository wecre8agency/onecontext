// onecontext learn: cold-start project learning. Every test runs in a temp ONECONTEXT_HOME,
// a temp git repo and a temp Claude dir, so no real vault or ~/.claude is ever touched.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/onecontext.mjs', import.meta.url));
const FAKE_STRIPE = 'sk_live_' + '51HxQ2bZ8yWv4Lm9Nq7Rt3Kp6Sd1Fg0Jh';
const FAKE_GH = 'ghp_' + 'Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op56Qr78';
let tmp, repo, home, claudeDir, saved;

const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.test', GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.test' } });
const write = (rel, text) => { const f = path.join(repo, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const pkg = (testCmd) => JSON.stringify({ name: 'widget-shop', version: '1.0.0', description: 'Widget shop with an HTTP API and a web front end', type: 'module',
  scripts: { dev: 'node src/api/server.js', test: testCmd, build: 'tsc -p .', lint: 'eslint .' }, dependencies: { express: '^4.19.0' } }, null, 2);

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-learn-')));
  repo = path.join(tmp, 'widget-shop'); home = path.join(tmp, 'home'); claudeDir = path.join(tmp, 'claude');
  saved = { ...process.env };
  Object.assign(process.env, { ONECONTEXT_HOME: home, ONECONTEXT_CLAUDE_DIR: claudeDir, ONECONTEXT_PROJECT_DIR: repo, HOME: tmp });
  delete process.env.CLAUDE_CONFIG_DIR;
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  write('README.md', '# Widget Shop\n\nWidget Shop sells widgets. The API in src/api serves JSON and the web app in src/web renders the catalogue.\n\n## Setup\n\nRun npm install, then npm run dev.\n');
  write('package.json', pkg('node --test test/'));
  write('.github/workflows/ci.yml', 'name: ci\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n      - run: npm test\n');
  write('.env.example', `STRIPE_KEY=${FAKE_STRIPE}\nDATABASE_URL=postgres://admin:hunter2@db.internal:5432/shop\n# comment\n`);
  write('CLAUDE.md', `# Rules\n\n- Use ES modules only.\n- Never commit .env files.\n- Leaked key ${FAKE_GH} here\n`);
  write('src/api/server.js', '// HTTP API: serves the widget catalogue as JSON.\nexport const start = () => 1;\n');
  write('src/api/routes.js', 'export const routes = [];\n');
  write('src/web/app.js', '// Web front end: renders the catalogue page.\nexport const render = () => 1;\n');
  git('add', '-A'); git('commit', '-q', '-m', 'feat: initial widget shop');
  write('src/api/db.js', 'export const db = {};\n');
  git('add', '-A'); git('commit', '-q', '-m', 'Switch storage to Postgres');
  const enc = repo.replace(/[^a-zA-Z0-9]/g, '-');
  const mem = path.join(claudeDir, 'projects', enc, 'memory');
  fs.mkdirSync(mem, { recursive: true });
  fs.writeFileSync(path.join(mem, 'deploy_rule.md'), '---\nname: Deploy rule\ndescription: Deploys go through staging first\n---\n\nAlways deploy to staging before prod.\n');
});
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function initProject() {
  const wiki = await import('../src/core/wiki.mjs');
  const paths = await import('../src/core/paths.mjs');
  const rec = paths.registerProject(repo);
  const vault = paths.getProjectVaultDir(repo);
  wiki.ensureVault(vault, { scope: 'project', projectId: rec.id, projectName: rec.name });
  wiki.seedStarterExamples(vault, { scope: 'project', projectId: rec.id });
  return { vault, rec, wiki };
}
const readNote = (vault, rel) => fs.readFileSync(path.join(vault, 'wiki', rel), 'utf8');
const allVaultText = (vault) => {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else out.push(fs.readFileSync(f, 'utf8')); } };
  walk(path.join(vault, 'wiki'));
  return out.join('\n');
};

test('planLearn: read-only estimate of sources, tokens and planned notes', async () => {
  const { vault } = await initProject();
  const before = allVaultText(vault);
  const { planLearn } = await import('../src/core/learn.mjs');
  const plan = planLearn(repo);
  assert.ok(plan.bytesRead > 200, 'reads real bytes');
  assert.equal(plan.estimatedTokens, Math.round(plan.bytesRead / 4));
  const kinds = new Set(plan.sources.map((s) => s.kind));
  for (const k of ['docs', 'manifest', 'ci', 'env', 'git', 'rules', 'memory']) assert.ok(kinds.has(k), 'source kind ' + k + ' in ' + [...kinds]);
  const bySlug = Object.fromEntries(plan.notes.map((n) => [n.slug, n.action]));
  assert.equal(bySlug['architecture-overview'], 'replace');
  assert.equal(bySlug['dev-runbook'], 'replace');
  assert.equal(bySlug['decision-log'], 'replace');
  assert.equal(bySlug.conventions, 'create');
  assert.equal(bySlug['module-src-api'], 'create');
  assert.equal(bySlug['module-src-web'], 'create');
  assert.match(plan.summary, /^About [\d,]+ tokens, once \(\d+ sources -> \d+ notes/);
  assert.equal(allVaultText(vault), before, 'plan writes nothing');
  assert.ok(!/[–—]/.test(plan.summary + plan.notes.map((n) => n.label).join(' ')), 'no en or em dashes');
});

test('runLearn: real notes replace starters, secrets never land, nothing counted as injected, recall answers', async () => {
  const { vault } = await initProject();
  assert.match(readNote(vault, 'knowledge/architecture-overview.md'), /Markdown is the source of truth/);
  const { runLearn } = await import('../src/core/learn.mjs');
  const r = await runLearn(repo);
  assert.equal(r.notesWritten, 6);
  assert.deepEqual(r.preserved, []);
  const arch = readNote(vault, 'knowledge/architecture-overview.md');
  assert.doesNotMatch(arch, /Markdown is the source of truth/, 'generic starter replaced');
  assert.match(arch, /origin: "learned"/); assert.match(arch, /learned_hash: "[a-f0-9]{64}"/);
  assert.match(arch, /Widget Shop/); assert.match(arch, /express/); assert.match(arch, /src\/api/);
  const runbook = readNote(vault, 'playbooks/dev-runbook.md');
  for (const cmd of ['`npm install`', '`npm test`', '`npm run dev`', '`npm run build`', '`npm run lint`', '`node --test test/`']) assert.ok(runbook.includes(cmd), cmd);
  assert.match(runbook, /`STRIPE_KEY`/); assert.match(runbook, /`DATABASE_URL`/);
  const conv = readNote(vault, 'knowledge/conventions.md');
  assert.match(conv, /Use ES modules only/); assert.match(conv, /staging before prod/);
  assert.match(readNote(vault, 'knowledge/decision-log.md'), /Switch storage to Postgres/);
  const mod = readNote(vault, 'knowledge/module-src-api.md');
  assert.match(mod, /\[\[architecture-overview\]\]/); assert.match(mod, /\[\[dev-runbook\]\]/); assert.match(mod, /server\.js/);
  fs.statSync(path.join(vault, 'wiki/knowledge/module-src-web.md'));

  // Secrets: env values never stored, leaked keys in docs redacted, strict guardrail clean.
  const all = allVaultText(vault);
  for (const s of [FAKE_STRIPE, FAKE_GH, 'hunter2', 'postgres://']) assert.ok(!all.includes(s), 'leaked ' + s);
  const { strictScan } = await import('../src/core/guardrails.mjs');
  for (const f of ['playbooks/dev-runbook.md', 'knowledge/conventions.md', 'knowledge/architecture-overview.md']) assert.ok(strictScan(readNote(vault, f)).ok, f + ' passes strict scan');

  // Learn reads the repo itself: the meter does not call that context added to the agent.
  const idx = await import('../src/core/index-db.mjs');
  const db = idx.openIndexDb();
  try {
    const s = idx.getSavings(db);
    assert.equal(s.added.tokens, 0);
    assert.ok(r.estimatedTokens > 0 && r.recorded.estimatedTokens === r.estimatedTokens);
    // Done when: recall answers without the user teaching anything.
    const { recall } = await import('../src/core/recall.mjs');
    const tests = recall(db, { query: 'how do I run the tests here?', limit: 5 }).results;
    const rb = tests.find((p) => p.title === 'Dev runbook');
    assert.ok(rb, 'runbook recalled: ' + tests.map((p) => p.title));
    assert.equal(tests[0].title, 'Dev runbook');
    assert.match(rb.snippet + ' ' + JSON.stringify(rb), /npm test/);
    const built = recall(db, { query: 'how is this project built?', limit: 5 }).results;
    const ao = built.find((p) => p.title === 'Architecture overview');
    assert.ok(ao, 'architecture recalled: ' + built.map((p) => p.title));
    assert.match(JSON.stringify(ao), /Widget Shop|express|src\/api/);
  } finally { db.close?.(); }
});

test('re-runs: no duplicates, hand edits and hand-taught notes are never overwritten, only changed notes update', async () => {
  const { vault, wiki } = await initProject();
  const { runLearn, planLearn } = await import('../src/core/learn.mjs');
  await runLearn(repo);
  const files = () => fs.readdirSync(path.join(vault, 'wiki/knowledge')).concat(fs.readdirSync(path.join(vault, 'wiki/playbooks'))).sort();
  const first = files();
  const again = await runLearn(repo);
  assert.equal(again.notesWritten, 0);
  assert.equal(again.unchanged.length, 6);
  assert.deepEqual(files(), first, 'zero duplicates');
  const idx = await import('../src/core/index-db.mjs');
  const db = idx.openIndexDb();
  const added = idx.getSavings(db).added.tokens;
  db.close?.();
  assert.equal(added, 0, 'learning adds nothing to the context meter');

  // A hand edit to a learned note, and a hand-taught note on a slug learn wants, both survive.
  const convFile = path.join(vault, 'wiki/knowledge/conventions.md');
  fs.writeFileSync(convFile, fs.readFileSync(convFile, 'utf8').replace('Use ES modules only.', 'Use ES modules only. Tabs, never spaces.'));
  fs.rmSync(path.join(vault, 'wiki/knowledge/module-src-web.md'));
  wiki.savePage(vault, { scope: 'project', type: 'knowledge', title: 'Module: src/web', slug: 'module-src-web', body: '# Module: src/web\n\nHand-taught: the web app is being rewritten in Svelte.', status: 'verified' });
  // Change the test script: only the runbook should update.
  write('package.json', pkg('vitest run'));
  const plan = planLearn(repo);
  assert.equal(plan.notes.find((n) => n.slug === 'conventions').label, 'preserved (user-edited)');
  const r = await runLearn(repo);
  assert.deepEqual(r.updated, ['Dev runbook']);
  assert.deepEqual(r.created, []);
  assert.deepEqual(r.preserved.sort(), ['Conventions', 'Module: src/web']);
  assert.match(fs.readFileSync(convFile, 'utf8'), /Tabs, never spaces/);
  assert.match(readNote(vault, 'knowledge/module-src-web.md'), /Hand-taught: the web app is being rewritten in Svelte/);
  assert.match(readNote(vault, 'playbooks/dev-runbook.md'), /`vitest run`/);
  assert.deepEqual(files(), first);
});

test('a starter page someone already edited is preserved, not replaced', async () => {
  const { vault } = await initProject();
  const f = path.join(vault, 'wiki/knowledge/decision-log.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8') + '\n- We chose Postgres in March.\n');
  const { runLearn } = await import('../src/core/learn.mjs');
  const r = await runLearn(repo);
  assert.ok(r.preserved.includes('Decision log'));
  assert.match(fs.readFileSync(f, 'utf8'), /We chose Postgres in March/);
});

test('repo without git or docs still learns cleanly; missing Claude memory is skipped', async () => {
  const bare = path.join(tmp, 'bare');
  fs.mkdirSync(path.join(bare, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(bare, 'go.mod'), 'module example.com/bare\n\ngo 1.22\n');
  fs.writeFileSync(path.join(bare, 'lib', 'main.go'), 'package main\nfunc main() {}\n');
  const { planLearn, runLearn } = await import('../src/core/learn.mjs');
  const plan = planLearn(bare);
  assert.ok(!plan.sources.some((s) => s.kind === 'memory' || s.kind === 'git'));
  const r = await runLearn(bare);
  assert.ok(r.created.includes('Dev runbook'));
  assert.match(fs.readFileSync(path.join(bare, '.onecontext/wiki/playbooks/dev-runbook.md'), 'utf8'), /`go test \.\/\.\.\.`/);
});

// ---- MCP tool, daemon endpoints and CLI, end to end -------------------------------------------
const childEnv = () => ({ ...process.env, ONECONTEXT_HOME: home, ONECONTEXT_CLAUDE_DIR: claudeDir, ONECONTEXT_PROJECT_DIR: repo, HOME: tmp, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_AUTOSTART: '0' });

test('MCP onecontext_learn: plan shows the one-time cost, apply writes and indexes notes', async () => {
  await initProject();
  const child = spawn(process.execPath, [BIN, 'mcp'], { env: childEnv(), cwd: repo, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) { const m = JSON.parse(line); pending.get(m.id)?.(m); } }
  });
  let id = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    const n = ++id, t = setTimeout(() => reject(new Error('timeout ' + method)), 15000);
    pending.set(n, (m) => { clearTimeout(t); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
  try {
    await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    const tools = (await call('tools/list')).result.tools;
    const def = tools.find((t) => t.name === 'onecontext_learn');
    assert.ok(def, 'onecontext_learn is listed');
    assert.deepEqual(def.inputSchema.properties.mode.enum, ['plan', 'apply']);
    const plan = JSON.parse((await call('tools/call', { name: 'onecontext_learn', arguments: { mode: 'plan' } })).result.content[0].text);
    assert.equal(plan.mode, 'plan');
    assert.match(plan.summary, /^About [\d,]+ tokens, once/);
    assert.ok(!fs.existsSync(path.join(repo, '.onecontext/wiki/knowledge/conventions.md')), 'plan writes nothing');
    const applied = JSON.parse((await call('tools/call', { name: 'onecontext_learn', arguments: { mode: 'apply' } })).result.content[0].text);
    assert.equal(applied.mode, 'apply');
    assert.ok(applied.created.includes('Conventions') && applied.updated.includes('Dev runbook'));
    const bad = (await call('tools/call', { name: 'onecontext_learn', arguments: { mode: 'nuke' } })).result;
    assert.equal(bad.isError, true);
    const rec = (await call('tools/call', { name: 'onecontext_recall', arguments: { query: 'how do I run the tests here?' } })).result.content[0].text;
    assert.match(rec, /Dev runbook/);
  } finally { child.kill(); }
});

test('daemon: GET /api/learn/plan and POST /api/learn (confirm required); /api/health unchanged', async () => {
  await initProject();
  const { startDaemonServer } = await import('../src/daemon/server.mjs');
  const daemon = await startDaemonServer({ port: 0, projectDir: repo });
  try {
    const health = await (await fetch(daemon.url + '/api/health')).json();
    assert.deepEqual(Object.keys(health), ['ok', 'localOnly', 'host', 'port', 'pid', 'version']);
    assert.equal(health.version, '0.4.56');
    const plan = await (await fetch(daemon.url + '/api/learn/plan')).json();
    assert.equal(plan.ok, true);
    assert.ok(plan.estimatedTokens > 0 && plan.notes.length >= 6);
    const post = (body) => fetch(daemon.url + '/api/learn', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const refused = await post({});
    assert.equal(refused.status, 400, 'no confirm, no run');
    assert.ok(!fs.existsSync(path.join(repo, '.onecontext/wiki/knowledge/conventions.md')));
    assert.equal((await fetch(daemon.url + '/api/learn')).status, 404, 'a GET never runs learn');
    assert.equal((await post({ confirm: true, projectDir: path.join(tmp, 'elsewhere') })).status, 404, 'unregistered dirs are refused');
    const res = await post({ confirm: true });
    assert.equal(res.status, 200);
    const r = await res.json();
    assert.equal(r.ok, true);
    assert.ok(r.created.includes('Conventions'));
    const again = await (await post({ confirm: true })).json();
    assert.equal(again.notesWritten, 0);
  } finally { await daemon.close(); }
});

test('CLI: onecontext learn --dry-run, --yes, --json; init and install offer learn', () => {
  const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { env: childEnv(), cwd: repo, encoding: 'utf8', input: '' });
  const init = run('init', repo);
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /onecontext learn/);
  const dry = run('learn', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /One-time cost: about [\d,]+ tokens, once/);
  assert.ok(!fs.existsSync(path.join(repo, '.onecontext/wiki/knowledge/conventions.md')), 'dry run writes nothing');
  const noTty = run('learn');
  assert.equal(noTty.status, 0, noTty.stderr);
  assert.match(noTty.stdout, /--yes/, 'non-interactive runs print the plan and ask for --yes instead of hanging');
  assert.ok(!fs.existsSync(path.join(repo, '.onecontext/wiki/knowledge/conventions.md')));
  const yes = run('learn', '--yes');
  assert.equal(yes.status, 0, yes.stderr);
  assert.match(yes.stdout, /created/);
  assert.match(yes.stdout, /how do I run the tests here/);
  const j = run('learn', '--yes', '--json');
  assert.equal(j.status, 0, j.stderr);
  const parsed = JSON.parse(j.stdout);
  assert.equal(parsed.notesWritten, 0);
  assert.ok(parsed.unchanged.includes('Dev runbook'));
  for (const out of [init.stdout, dry.stdout, yes.stdout]) assert.ok(!/[–—]/.test(out.split('\n').filter((l) => /learn|cost|Try asking/i.test(l)).join('\n')), 'no em or en dashes in learn output');
  const inst = run('install', '--no-daemon', '--no-menubar', '--only', 'claude');
  assert.equal(inst.status, 0, inst.stderr);
  assert.match(inst.stdout, /onecontext learn/);
});
