import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getPersonalVaultDir, getProjectVaultDir, getProjectId } from '../src/core/paths.mjs';
import { ensureVault, savePage, listVaultPages } from '../src/core/wiki.mjs';
import { openIndexDb, syncAllVaults, buildGraph } from '../src/core/index-db.mjs';
import { linkPages } from '../src/core/topics.mjs';
import { recall } from '../src/core/recall.mjs';
import { parseRelations, withRelation, inverseRelation } from '../src/core/relations.mjs';
import { handleMessage } from '../src/mcp/stdio.mjs';

let temp, old;
beforeEach(() => {
  old = [process.env.ONECONTEXT_HOME, process.env.ONECONTEXT_PROJECT_DIR];
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-rel-'));
  process.env.ONECONTEXT_HOME = path.join(temp, 'home');
  process.env.ONECONTEXT_PROJECT_DIR = path.join(temp, 'repo');
  fs.mkdirSync(process.env.ONECONTEXT_PROJECT_DIR);
});
afterEach(() => {
  ['ONECONTEXT_HOME', 'ONECONTEXT_PROJECT_DIR'].forEach((k, i) => (old[i] === undefined ? delete process.env[k] : (process.env[k] = old[i])));
  fs.rmSync(temp, { recursive: true, force: true });
});

function seed() {
  const vault = getProjectVaultDir();
  const meta = { scope: 'project', projectId: getProjectId() };
  ensureVault(vault, meta);
  savePage(vault, { ...meta, type: 'knowledge', slug: 'architecture', title: 'Architecture', body: '# Architecture\n\nSystem shape.\n\n## Subtopics\n\n- [[backend|Backend]]\n' });
  savePage(vault, { ...meta, type: 'knowledge', slug: 'backend', title: 'Backend', parent: 'architecture', body: '# Backend\n\nPart of [[architecture|Architecture]].\n\n- Node API server\n' });
  savePage(vault, { ...meta, type: 'knowledge', slug: 'decision-use-redis', title: 'Decision: use Redis for sessions', body: '# Decision: use Redis for sessions\n\nChosen for TTL support.\n' });
  return { vault, meta };
}

test('relation helpers: parse, inverse, relabel without duplicates, Related kept before Subtopics', () => {
  assert.equal(inverseRelation('decided by'), 'decides');
  assert.equal(inverseRelation('Depends-On'), 'required by');
  assert.equal(inverseRelation('related to'), 'related to');
  let { body } = withRelation('# A\n\ntext\n\n## Subtopics\n\n- [[c|C]]\n', 'b', 'B', 'uses');
  assert.ok(body.indexOf('## Related') < body.indexOf('## Subtopics'));
  assert.deepEqual(parseRelations(body), [{ target: 'b', label: 'uses' }]);
  const again = withRelation(body, 'b', 'B', 'uses');
  assert.equal(again.changed, false);
  body = withRelation(body, 'b', 'B', 'depends on').body;
  assert.deepEqual(parseRelations(body), [{ target: 'b', label: 'depends on' }]);
  assert.equal((body.match(/\[\[b\|/g) || []).length, 1);
});

test('linkPages relates sub-nodes both ways; recall and graph show the named relation', () => {
  const { vault, meta } = seed();
  const db = openIndexDb();
  try {
    syncAllVaults(db, process.env.ONECONTEXT_PROJECT_DIR);
    const r = linkPages(db, { from: 'Backend', to: 'redis sessions decision', relation: 'decided by', preferVaultDir: vault });
    assert.ok(!r.error, r.error);
    assert.equal(r.to.title, 'Decision: use Redis for sessions');
    assert.equal(r.inverse, 'decides');
    const pages = new Map(listVaultPages(vault, meta).map((p) => [p.slug, p]));
    assert.match(pages.get('backend').body, /## Related\n\n- decided by: \[\[decision-use-redis\|/);
    assert.match(pages.get('decision-use-redis').body, /- decides: \[\[backend\|Backend\]\]/);
    assert.equal(pages.get('backend').frontmatter.parent, 'architecture', 'linking keeps the topic tree');

    const { results, related } = recall(db, { query: 'backend api server', limit: 1, depth: 1 });
    assert.equal(results[0].title, 'Backend');
    const dec = related.find((x) => x.title.startsWith('Decision'));
    assert.ok(dec, 'the linked decision comes back with the topic');
    assert.equal(dec.relation, 'decided by');

    const g = buildGraph(db, { vault: 'all' });
    const id = (slug) => g.nodes.find((n) => n.slug === slug && !n.unresolved).id;
    const edge = g.edges.find((e) => e.source === id('backend') && e.target === id('decision-use-redis'));
    assert.equal(edge.label, 'decided by');
    assert.equal(g.edges.find((e) => e.source === id('decision-use-redis') && e.target === id('backend')).label, 'decides');

    assert.equal(linkPages(db, { from: 'backend', to: 'decision-use-redis', relation: 'decided by', preferVaultDir: vault }).changed, false);
    assert.match(linkPages(db, { from: 'nothing like this', to: 'backend' }).error, /no page matches/);
  } finally { db.close(); }
});

test('MCP onecontext_link and teach links relate pages', async () => {
  seed();
  const call = async (name, args) => (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;
  const list = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools.map((t) => t.name);
  assert.ok(list.includes('onecontext_link'));
  const r = await call('onecontext_link', { from: 'Architecture', to: 'Decision: use Redis for sessions', relation: 'depends on' });
  assert.ok(!r.isError, r.content[0].text);
  assert.match(JSON.parse(r.content[0].text).linked, /Architecture -depends on-> Decision/);
  const t = await call('onecontext_teach', { title: 'Session TTL is 24h', type: 'knowledge', scope: 'project', body: 'Redis session keys expire after 24 hours.\nRefresh on every request.', links: [{ to: 'Backend', relation: 'configures' }] });
  const out = JSON.parse(t.content[0].text);
  assert.equal(out.linked[0].relation, 'configures');
  assert.equal(out.linked[0].to, 'Backend');
});
