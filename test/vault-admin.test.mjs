// Vault picker backend: rename, set parent, delete. Temp ONECONTEXT_HOME and invented folders only.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { getOneContextHome, getProjectVaultDir, isRemovedProject, listProjects, registerProject, updateProject } from '../src/core/paths.mjs';
import { ensureVault, savePage } from '../src/core/wiki.mjs';
import { refreshStructure } from '../src/core/structure.mjs';
import { cleanVaultName, deleteVault, editVault } from '../src/core/vault-admin.mjs';
import { startDaemonServer } from '../src/daemon/server.mjs';

let tmp, saved;
const vault = (rel) => {
  const dir = path.join(tmp, rel); fs.mkdirSync(dir, { recursive: true });
  const p = registerProject(dir); ensureVault(getProjectVaultDir(dir), { scope: 'project', projectId: p.id });
  savePage(getProjectVaultDir(dir), { scope: 'project', projectId: p.id, type: 'knowledge', title: 'Note in ' + p.name, body: 'text' });
  return p;
};
const rec = (id) => listProjects().find((p) => p.id === id);
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-vaults-')));
  saved = { ONECONTEXT_HOME: process.env.ONECONTEXT_HOME, ONECONTEXT_PROJECT_DIR: process.env.ONECONTEXT_PROJECT_DIR };
  process.env.ONECONTEXT_HOME = path.join(tmp, 'user', '.onecontext'); delete process.env.ONECONTEXT_PROJECT_DIR;
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('rename keeps the id and folder, survives re-registering, and refuses bad names', () => {
  const p = vault('alpha');
  assert.equal(editVault(p.id, { name: '  Alpha  shop ' }).project.name, 'Alpha shop');
  assert.equal(registerProject(p.rootPath).name, 'Alpha shop');
  assert.ok(fs.existsSync(p.rootPath));
  for (const bad of ['', '   ', 'a|b', 'a]]', 'x'.repeat(61), 'a\nb', 7]) assert.throws(() => cleanVaultName(bad), { status: 400 });
  assert.throws(() => editVault('nope', { name: 'x' }), { status: 404 });
});

test('delete moves notes to trash, leaves project files, and frees child projects', () => {
  const p = vault('beta'), child = vault('kid');
  updateProject(child.rootPath, { parentId: p.id });
  fs.writeFileSync(path.join(p.rootPath, 'code.js'), '1');
  const r = deleteVault(p.id);
  assert.ok(fs.existsSync(path.join(r.trashDir, 'wiki/knowledge/note-in-beta.md')));
  assert.ok(!fs.existsSync(getProjectVaultDir(p.rootPath)));
  assert.ok(fs.existsSync(path.join(p.rootPath, 'code.js')));
  assert.equal(rec(p.id), undefined);
  assert.equal(rec(child.id).parentId, null);
});

test('the vault that is the OneContext home itself can never be deleted', () => {
  const p = vault('user');
  assert.equal(getProjectVaultDir(p.rootPath), getOneContextHome());
  assert.throws(() => deleteVault(p.id), { status: 409 });
  assert.ok(fs.existsSync(path.join(getOneContextHome(), 'projects.json')));
});

test('a deleted child repo is not recreated by the structure sweep, only by opening it', () => {
  const root = path.join(tmp, 'acme');
  for (const n of ['web', 'api', 'docs']) {
    const d = path.join(root, n); fs.mkdirSync(d, { recursive: true });
    execFileSync('git', ['init', '-q', d]); execFileSync('git', ['-C', d, 'remote', 'add', 'origin', 'https://example.com/acme/' + n + '.git']);
    fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: n }));
  }
  vault('acme'); refreshStructure(root);
  const web = listProjects().find((p) => p.rootPath === path.join(root, 'web'));
  assert.ok(web, 'discovered first');
  deleteVault(web.id); refreshStructure(root);
  assert.equal(rec(web.id), undefined);
  assert.ok(!fs.existsSync(getProjectVaultDir(web.rootPath)));
  registerProject(web.rootPath);
  assert.ok(rec(web.id)); assert.ok(!isRemovedProject(web.rootPath));
});

test('daemon: rename shows in the graph, parent is validated, delete drops the pages, active vault is locked', async () => {
  const active = vault('active'), a = vault('one'), b = vault('two');
  const d = await startDaemonServer({ port: 0, projectDir: active.rootPath });
  const call = async (method, route, body) => {
    const r = await fetch(d.url + route, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  try {
    assert.equal((await call('POST', '/api/vault', { id: a.id, name: 'First' })).status, 200);
    const g = (await call('GET', '/api/graph?vault=project:' + a.id)).body;
    assert.ok(g.nodes.length && g.nodes.every((n) => n.projectName === 'First'));
    assert.equal((await call('POST', '/api/vault', { id: a.id, name: '[x]' })).status, 400);
    assert.equal((await call('POST', '/api/vault', { id: a.id, parentId: a.id })).status, 400);
    const rows = (await call('GET', '/api/projects')).body.projects;
    assert.deepEqual(rows.map((p) => p.locked), rows.map((p) => p.id === active.id));
    assert.equal((await call('DELETE', '/api/vault?id=' + active.id)).status, 409);
    const cross = await fetch(d.url + '/api/vault?id=' + b.id, { method: 'DELETE', headers: { origin: 'https://evil.example' } });
    assert.equal(cross.status, 403);
    assert.equal((await call('DELETE', '/api/vault?id=' + b.id)).status, 200);
    assert.equal((await call('GET', '/api/graph?vault=project:' + b.id)).body.nodes.length, 0);
    assert.equal((await call('DELETE', '/api/vault?id=' + b.id)).status, 404);
  } finally { await d.close(); }
});

test('a deleted vault stays deleted while AI tools keep working in the folder; only init brings it back', async () => {
  const { ensureRepoMemory, resolveRepoDir } = await import('../src/core/repo-snapshot.mjs');
  const { processEvent } = await import('../src/core/compiler.mjs');
  const { openIndexDb } = await import('../src/core/index-db.mjs');
  const { daemonProjectDir } = await import('../src/cli/commands.mjs');
  const { deletedVault } = await import('../src/core/paths.mjs');
  const root = path.join(tmp, 'company'), repo = path.join(root, 'site'), lone = path.join(tmp, 'lone');
  for (const d of [repo, lone]) { fs.mkdirSync(d, { recursive: true }); execFileSync('git', ['init', '-q', d]); }
  vault('company');
  for (const d of [repo, lone]) { assert.equal(ensureRepoMemory(d), d); deleteVault(listProjects().find((p) => p.rootPath === d).id); }
  const db = openIndexDb(':memory:');
  for (const d of [repo, lone]) {
    ensureRepoMemory(d); // a session starts, resumes or is compacted there, or an MCP call comes in
    for (const type of ['post_tool_use', 'post_compact', 'session_complete', 'repo_refresh']) processEvent(db, { type, scope: 'project', projectDir: d, cwd: d, sessionId: 's', tool: 'Bash', input: { command: 'npm test' }, ok: true, compact_summary: 'We decided to ship weekly.' });
    assert.ok(!fs.existsSync(getProjectVaultDir(d)), d + ' has no vault');
    assert.ok(!listProjects().some((p) => p.rootPath === d) && isRemovedProject(d));
  }
  assert.equal(resolveRepoDir(repo), root, 'the company vault takes over');
  assert.equal(resolveRepoDir(lone), null);
  assert.notEqual(daemonProjectDir(lone, [], deletedVault), lone, 'the service does not start one there either');
  registerProject(lone); assert.equal(ensureRepoMemory(lone), lone, 'init brings it back');
  db.close();
});
