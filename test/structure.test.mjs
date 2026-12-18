// Project structure: parent (company folder) › child (repo) › component (package), linked automatically.
// Invented companies and stacks in a temp ONECONTEXT_HOME; nothing here depends on one user's setup.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listProjects, getProjectVaultDir, getProjectId, registerProject } from '../src/core/paths.mjs';
import { ensureVault, readPageByPath, savePage } from '../src/core/wiki.mjs';
import { openIndexDb, syncAllVaults, buildGraph } from '../src/core/index-db.mjs';
import { recall } from '../src/core/recall.mjs';
import { linkPages } from '../src/core/topics.mjs';
import { processEvent } from '../src/core/compiler.mjs';
import { runLearn, planLearn } from '../src/core/learn.mjs';
import { ensureRepoMemory, refreshRepoSnapshot, snapshotStale } from '../src/core/repo-snapshot.mjs';
import { discoverChildRepos, detectComponents, groupsRepos, isUnsafeParent } from '../src/core/discover.mjs';
import { refreshStructure, structureFingerprint, structureLine, structureTree, clearParent, MAP_SLUG } from '../src/core/structure.mjs';
import { scanVaults } from '../src/hooks/hook-runner.mjs';

const BIN = fileURLToPath(new URL('../bin/onecontext.mjs', import.meta.url));
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t.test'];
let tmp, oldHome;
const git = (dir, ...a) => execFileSync('git', [...ID, ...a], { cwd: dir, stdio: 'ignore' });
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text)); };
function repo(dir, { owner, files = {} } = {}) {
  write(path.join(dir, 'README.md'), `# ${path.basename(dir)}\n\nThis is the ${path.basename(dir)} service of the company.\n`);
  for (const [f, t] of Object.entries(files)) write(path.join(dir, f), t);
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'first');
  if (owner) git(dir, 'remote', 'add', 'origin', `git@github.com:${owner}/${path.basename(dir)}.git`);
  return dir;
}
const vaultIn = (dir) => { fs.mkdirSync(dir, { recursive: true }); const p = registerProject(dir); ensureVault(getProjectVaultDir(dir), { scope: 'project', projectId: p.id }); return dir; };
const map = (dir) => readPageByPath(path.join(getProjectVaultDir(dir), 'wiki/knowledge', MAP_SLUG + '.md'), { vaultDir: getProjectVaultDir(dir) });
const parentName = (dir) => { const rows = listProjects(); return rows.find((p) => p.id === rows.find((x) => x.rootPath === dir)?.parentId)?.name || null; };
const withDb = (fn) => { const db = openIndexDb(); try { syncAllVaults(db); return fn(db); } finally { db.close?.(); } };

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-structure-')));
  oldHome = process.env.ONECONTEXT_HOME; process.env.ONECONTEXT_HOME = path.join(tmp, 'oc-home');
  delete process.env.ONECONTEXT_PROJECT_DIR; delete process.env.ONECONTEXT_STRUCTURE;
});
afterEach(() => {
  if (oldHome === undefined) delete process.env.ONECONTEXT_HOME; else process.env.ONECONTEXT_HOME = oldHome;
  delete process.env.ONECONTEXT_STRUCTURE;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a company folder links its repos both ways, and the graph joins the projects', () => {
  const acme = vaultIn(path.join(tmp, 'acme'));
  repo(path.join(acme, 'build')); repo(path.join(acme, 'services/billing'));        // "build" is a product, not build output
  const r = refreshStructure(acme);
  assert.deepEqual(r.children.map((c) => c.name).sort(), ['billing', 'build']);
  assert.match(map(acme).body, /- parent of: \[\[project:build-[0-9a-f]+:knowledge:project-map\|Project map: build\]\]/);
  assert.match(map(path.join(acme, 'build')).body, /- child of: \[\[project:acme-/);
  git(acme, 'init', '-q');
  assert.equal(spawnSync('git', ['check-ignore', '-q', '.onecontext/wiki/knowledge/project-map.md'], { cwd: acme }).status, 0, 'a committed vault never publishes the map');
  fs.rmSync(path.join(acme, '.git'), { recursive: true });
  assert.ok(fs.readFileSync(path.join(acme, 'build/.git/info/exclude'), 'utf8').includes('.onecontext/'), 'the child repo stays clean');
  const cross = withDb((db) => { const g = buildGraph(db), n = new Map(g.nodes.map((x) => [x.id, x])); return g.edges.filter((e) => n.get(e.source).projectId && n.get(e.target).projectId && n.get(e.source).projectId !== n.get(e.target).projectId); });
  assert.ok(cross.some((e) => e.label === 'parent of') && cross.some((e) => e.label === 'child of'));
  assert.deepEqual(refreshStructure(acme).changed, [], 'a second run writes nothing');
});

test('folders of unrelated clones are never turned into a parent', () => {
  const code = vaultIn(path.join(tmp, 'code'));
  repo(path.join(code, 'left'), { owner: 'ann' }); repo(path.join(code, 'right'), { owner: 'bob' }); repo(path.join(code, 'third'));
  assert.equal(refreshStructure(code).children.length, 0);
  assert.equal(ensureRepoMemory(path.join(code, 'left')), path.join(code, 'left'));
  refreshStructure(path.join(code, 'left'));
  assert.equal(parentName(path.join(code, 'left')), null);
  for (const d of [os.homedir(), os.tmpdir(), path.dirname(os.homedir()), '/']) assert.equal(isUnsafeParent(d), true, d);
});

test('without a vault, a folder is adopted only with a specific name and a shared remote owner', () => {
  const mk = (folder, owners) => owners.map((o, i) => repo(path.join(tmp, folder, 'r' + i), { owner: o }));
  for (const [folder, owners, parent] of [['globex', ['globex', 'globex'], 'globex'], ['initech', ['a', 'b'], null], ['projects', ['me', 'me'], null]]) {
    const [first] = mk(folder, owners);
    ensureRepoMemory(first); refreshStructure(first);
    assert.equal(parentName(first), parent, folder);
    assert.equal(fs.existsSync(path.join(tmp, folder, '.onecontext')), !!parent, folder);
  }
});

test('company › product › part: repos named after a product sit under it; clones and nearer parents are respected', () => {
  const docs = path.join(tmp, 'holding'), acme = vaultIn(path.join(docs, 'acme'));
  for (const n of ['shop', 'shop-admin', 'shop-ios', 'shopping-list', 'site']) repo(path.join(acme, n), { owner: 'acme' });
  repo(path.join(acme, 'shop-theme'), { owner: 'stranger' });                      // same prefix, other owner: not part of shop
  repo(path.join(acme, 'research/some-tool'), { owner: 'stranger' });               // somebody else's repo, cloned for reference
  refreshStructure(acme);
  const at = (n) => path.join(acme, n);
  for (const [n, p] of [['shop', 'acme'], ['shop-admin', 'shop'], ['shop-ios', 'shop'], ['shopping-list', 'acme'], ['site', 'acme'], ['shop-theme', 'acme']]) assert.equal(parentName(at(n)), p, n);
  assert.equal(listProjects().some((p) => p.name === 'some-tool'), false);
  for (const n of ['shop', 'shop-admin', 'site']) assert.deepEqual(refreshStructure(at(n)).changed, [], n + ' agrees from its own side');
  assert.equal(parentName(at('shop-admin')), 'shop');
  assert.match(structureLine(at('shop-admin')), /acme › shop › shop-admin \(this project\)/);
  vaultIn(docs); vaultIn(path.join(docs, 'other'));
  refreshStructure(docs);
  assert.equal(parentName(acme), 'holding');
  assert.equal(parentName(at('shop')), 'acme', 'a folder further up never takes a child from its own parent');
});

test('components: npm, pnpm, Cargo, Go and plain manifest folders, without exclusions or child repos', () => {
  const at = (n) => path.join(tmp, n), dirs = (n) => detectComponents(at(n)).map((c) => c.dir);
  write(at('npm/package.json'), { name: 'root', workspaces: ['packages/*', '!packages/old'] });
  for (const p of ['ui', 'core', 'old']) write(at(`npm/packages/${p}/package.json`), { name: '@x/' + p });
  assert.deepEqual(dirs('npm').filter((d) => d !== 'packages/old'), ['packages/core', 'packages/ui']);
  assert.ok(!dirs('npm').includes('packages/old'), 'excluded by the workspace itself');
  write(at('pnpm/pnpm-workspace.yaml'), 'packages:\n  - "frontend/**"\n'); write(at('pnpm/frontend/a/b/package.json'), { name: 'deep' });
  assert.deepEqual(dirs('pnpm'), ['frontend/a/b']);
  write(at('rust/Cargo.toml'), '[workspace]\nmembers = ["engine", "cli"]\n');
  for (const p of ['engine', 'cli']) write(at(`rust/${p}/Cargo.toml`), `[package]\nname = "${p}"\n`);
  assert.deepEqual(dirs('rust'), ['cli', 'engine']);
  write(at('go/go.work'), 'go 1.22\nuse (\n\t./api\n\t../outside\n)\n'); write(at('go/api/go.mod'), 'module x.test/api\n');
  assert.deepEqual(dirs('go'), ['api']);
  write(at('py/worker/pyproject.toml'), '[project]\nname = "worker"\n'); repo(at('py/lib-repo'), { files: { 'package.json': { name: 'n' } } });
  assert.deepEqual(dirs('py'), ['worker']);
});

test('learn writes a note per component, links them to the project and to each other', async () => {
  const mono = path.join(tmp, 'shop');
  const files = { 'package.json': { name: 'shop', workspaces: ['packages/*'] } };
  for (let i = 0; i < 9; i++) files[`packages/p${i}/package.json`] = { name: `@shop/p${i}`, description: `Part ${i}`, dependencies: i ? { '@shop/p0': '*' } : {} };
  for (let i = 0; i < 9; i++) files[`packages/p${i}/index.js`] = 'export {};\n';
  vaultIn(repo(mono, { files }));
  await runLearn(mono);
  const body = map(mono).body;
  for (let i = 0; i < 9; i++) assert.ok(body.includes(`- has component: [[module-packages-p${i}|`), 'p' + i);
  const p1 = fs.readFileSync(path.join(getProjectVaultDir(mono), 'wiki/knowledge/module-packages-p1.md'), 'utf8');
  assert.match(p1, /- depends on: \[\[module-packages-p0\|/);
  const again = await runLearn(mono);
  assert.equal(again.notesWritten, 0);
});

test('learning a parent learns its children, says so first, and drops the old note that stood in for a child', async () => {
  const acme = vaultIn(path.join(tmp, 'acme'));
  write(path.join(acme, 'web/server.js'), '// Web server\n');
  await runLearn(acme);
  const stale = path.join(getProjectVaultDir(acme), 'wiki/knowledge/module-web.md');
  assert.ok(fs.existsSync(stale));
  repo(path.join(acme, 'web'), { files: { 'package.json': { name: 'web', scripts: { test: 'node --test' }, dependencies: { '@acme/api': '1' } } } });
  repo(path.join(acme, 'api'), { files: { 'package.json': { name: '@acme/api' } } });
  assert.match(planLearn(acme).summary, /plus 2 child projects \(api, web\)/);
  const r = await runLearn(acme);
  assert.deepEqual(r.children.map((c) => c.name), ['api', 'web']);
  assert.ok(!fs.existsSync(stale));
  assert.match(fs.readFileSync(path.join(getProjectVaultDir(path.join(acme, 'web')), 'wiki/playbooks/dev-runbook.md'), 'utf8'), /npm test/);
  assert.match(map(path.join(acme, 'web')).body, /- depends on: \[\[project:api-/, 'sibling dependency read from package.json');
});

test('a repo or package added while building is linked by the next event, and a deleted one is unlinked', () => {
  const acme = vaultIn(path.join(tmp, 'acme'));
  repo(path.join(acme, 'one')); repo(path.join(acme, 'two')); refreshStructure(acme);
  const before = structureFingerprint(acme);
  assert.equal(structureFingerprint(acme), before);
  repo(path.join(acme, 'three'));
  assert.notEqual(structureFingerprint(acme), before);
  withDb((db) => processEvent(db, { id: 'e1', type: 'session_complete', sessionId: 's', projectDir: acme }));
  assert.equal(parentName(path.join(acme, 'three')), 'acme');
  const one = path.join(acme, 'one'), was = structureFingerprint(one);
  write(path.join(one, 'packages/kit/package.json'), { name: 'kit' });
  assert.notEqual(structureFingerprint(one), was);
  withDb((db) => processEvent(db, { id: 'e2', type: 'repo_refresh', scope: 'project', projectDir: one }));
  assert.match(map(one).body, /`packages\/kit\/`/);
  fs.rmSync(path.join(acme, 'two'), { recursive: true });
  refreshStructure(acme);
  assert.ok(!/Project map: two/.test(map(acme).body));
});

test('a child repo gets its own memory; worktrees, hidden and dependency checkouts stay with the vault above', () => {
  const acme = vaultIn(path.join(tmp, 'acme'));
  const web = repo(path.join(acme, 'web')); repo(path.join(acme, 'api'));
  assert.equal(ensureRepoMemory(path.join(web)), web);
  git(web, 'worktree', 'add', '-q', path.join(web, 'wt'), '-b', 'x');
  assert.equal(ensureRepoMemory(path.join(web, 'wt')), web);
  repo(path.join(web, '.cache/dep')); repo(path.join(web, 'node_modules/dep'));
  for (const d of ['.cache/dep', 'node_modules/dep']) assert.equal(ensureRepoMemory(path.join(web, d)), web, d);
  assert.deepEqual(discoverChildRepos(web), []);
  assert.ok(groupsRepos(web, [{ dir: web }]), 'a repo with repos inside it is their parent');
});

test('recall in a child reaches its parent, prefers its own page, and leaves siblings out', () => {
  const acme = vaultIn(path.join(tmp, 'acme')), web = repo(path.join(acme, 'web')), api = repo(path.join(acme, 'api'));
  refreshStructure(acme);
  const note = (dir, title, body) => savePage(getProjectVaultDir(dir), { scope: 'project', projectId: getProjectId(dir), type: 'knowledge', title, body: `# ${title}\n\n${body}`, status: 'verified', triggers: [title.toLowerCase()] });
  note(acme, 'Invoice policy', 'Invoices go out on the first.'); note(acme, 'Release steps', 'Company release.');
  note(web, 'Release steps', 'Web release.'); note(api, 'Invoice secrets of api', 'Api invoice detail.');
  const ids = (dir, query) => withDb((db) => recall(db, { query, projectId: getProjectId(dir), depth: 0 }).results.map((p) => p.id));
  assert.ok(ids(web, 'invoice policy').some((id) => id.startsWith('project:acme-')));
  assert.ok(!ids(web, 'invoice policy').some((id) => id.startsWith('project:api-')));
  assert.deepEqual(ids(web, 'release steps').filter((id) => id.endsWith(':release-steps')), [`project:${getProjectId(web)}:knowledge:release-steps`]);
  assert.ok(ids(acme, 'invoice secrets').some((id) => id.startsWith('project:api-')), 'the parent sees its children');
  const hook = scanVaults(web).filter((p) => p.slug === 'release-steps' || p.slug === 'invoice-policy');
  assert.deepEqual(hook.map((p) => [p.slug, !!p.inherited]).sort(), [['invoice-policy', true], ['release-steps', false]]);
  assert.match(structureLine(web), /acme › web \(this project\)/);
});

test('links made by hand win over detection, survive rebuilds and cannot form a loop', () => {
  const acme = vaultIn(path.join(tmp, 'acme')), web = repo(path.join(acme, 'web')), api = repo(path.join(acme, 'api'));
  const far = vaultIn(path.join(tmp, 'elsewhere/mobile'));
  refreshStructure(acme); refreshStructure(far);
  savePage(getProjectVaultDir(far), { scope: 'project', projectId: getProjectId(far), type: 'knowledge', title: 'Mobile notes', body: '# Mobile notes\n\nx', status: 'verified' });
  const cli = (...a) => spawnSync(process.execPath, [BIN, 'structure', ...a], { cwd: tmp, encoding: 'utf8', env: { ...process.env } });
  const linked = cli('link', far, 'acme');
  assert.equal(linked.status, 0, linked.stderr);
  assert.match(linked.stdout, /^acme\n(?: {2}.*\n)* {2}mobile {2}\(this project\)/m);
  refreshStructure(acme);
  assert.equal(parentName(far), 'acme');
  assert.equal(cli('link', acme, far).status, 1, 'a parent cannot go under its own child');
  withDb((db) => { const r = linkPages(db, { from: 'Project map: web', to: 'Project map: api', relation: 'feeds' }); assert.ok(r.changed, JSON.stringify(r)); });
  refreshStructure(acme);
  assert.match(map(web).body, /- feeds: \[\[project:api-/, 'a relation an agent added is kept');
  withDb((db) => assert.equal(linkPages(db, { from: 'Project map: web', to: 'Project map: api', relation: 'child of' }).error, undefined));
  assert.equal(parentName(web), 'api', 'onecontext_link records the structure itself');
  clearParent(web); refreshStructure(acme); refreshStructure(web);
  assert.equal(parentName(web), null, 'unlinked stays unlinked');
  assert.ok(structureTree(api).children.every((c) => c.name !== 'web'));
});

test('the parent snapshot follows its children, and ONECONTEXT_STRUCTURE=0 turns all of this off', () => {
  const acme = vaultIn(path.join(tmp, 'acme')), web = repo(path.join(acme, 'web')); repo(path.join(acme, 'api'));
  refreshRepoSnapshot(acme);
  assert.equal(snapshotStale(acme), false);
  write(path.join(web, 'a.txt'), 'a'); git(web, 'add', '-A'); git(web, 'commit', '-qm', 'second change');
  assert.equal(snapshotStale(acme), true);
  assert.match(refreshRepoSnapshot(acme).page.body, /\*\*web\*\*.*second change/);
  process.env.ONECONTEXT_STRUCTURE = '0';
  assert.equal(refreshStructure(acme), null);
  assert.equal(ensureRepoMemory(web), acme);
});

test('live: the session hook links a child on its first session, and the daemon links a repo added mid-session', async () => {
  const acme = vaultIn(path.join(tmp, 'acme')), web = repo(path.join(acme, 'web'), { files: { 'package.json': { name: 'web' } } }); repo(path.join(acme, 'api'));
  const env = { ...process.env, ONECONTEXT_PORT: '1', ONECONTEXT_NO_DAEMON: '1', ONECONTEXT_AUTOSTART: '0' };
  const hook = spawnSync(process.execPath, [fileURLToPath(new URL('../src/hooks/session-start.mjs', import.meta.url))], { cwd: web, encoding: 'utf8', env, input: JSON.stringify({ session_id: 's1', cwd: web, source: 'startup' }) });
  const context = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
  assert.match(context, /Project structure: acme › web \(this project\)/);
  assert.match(context, /Parent project vault "acme"|Project vault \(.*acme\/web\/\.onecontext\)/);
  assert.equal(parentName(web), 'acme');
  const { startDaemonServer } = await import('../src/daemon/server.mjs');
  process.env.ONECONTEXT_REPO_SWEEP_MS = '200';
  const daemon = await startDaemonServer({ port: 0, projectDir: acme });
  try {
    repo(path.join(acme, 'late'), { files: { 'packages/kit/package.json': { name: 'kit' } } });
    const until = Date.now() + 15000;
    let edge;
    while (!edge && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 200));
      const g = await (await fetch(`http://127.0.0.1:${daemon.port}/api/graph`)).json();
      edge = g.edges.find((e) => e.label === 'has component' && e.source.startsWith('project:late-')) && g.edges.find((e) => e.label === 'parent of' && e.target.startsWith('project:late-'));
    }
    assert.ok(edge, 'parent, child and component are in the graph without anyone asking');
  } finally { delete process.env.ONECONTEXT_REPO_SWEEP_MS; await (daemon.close?.() ?? daemon.stop?.()); }
});
