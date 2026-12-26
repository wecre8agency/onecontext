// Graph-aware recall: find the best pages for a query, then walk the memory graph from them
// (wikilinks both ways, which include topic parent/child links) so an agent also gets the
// pages a match depends on: its parent topic, its subtopics, the gotchas and decisions it
// links to. Each hop counts for less than a direct match; every related result says how it
// was reached.
import { searchPages, noteRows } from './index-db.mjs';
import { isJunkPage } from './recall-filter.mjs';
import { parseRelations, inverseRelation } from './relations.mjs';

const HOP_DECAY = [1, 0.5, 0.25];

/** Undirected adjacency over knowledge/playbook pages, with how each edge reads from both ends. */
export function memoryGraph(db) {
  const rows = noteRows(db).filter((r) => !isJunkPage({ slug: r.slug, title: r.title }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const bySlug = new Map();
  for (const r of rows) (bySlug.get(r.slug) || bySlug.set(r.slug, []).get(r.slug)).push(r);
  const resolve = (from, target) => {
    const t = String(target || '').trim();
    if (byId.has(t)) return byId.get(t);
    const same = (bySlug.get(t) || []);
    return same.find((r) => r.vault_dir === from.vault_dir) || same[0] || null;
  };
  const parentOf = new Map();
  const adj = new Map(rows.map((r) => [r.id, new Map()]));
  const add = (a, b, rel) => { if (a.id !== b.id && !adj.get(a.id).has(b.id)) adj.get(a.id).set(b.id, rel); };
  for (const r of rows) {
    const part = /^Part of \[\[([^\]|]+)/m.exec(r.body || '');
    if (part) { const p = resolve(r, part[1]); if (p) parentOf.set(r.id, p.id); }
  }
  // Named relations first ("decided by", "depends on"...), so they win over generic link labels.
  for (const r of rows) {
    for (const { target, label } of parseRelations(r.body)) {
      const to = resolve(r, target);
      if (!to) continue;
      add(r, to, label);
      add(to, r, inverseRelation(label));
    }
  }
  for (const r of rows) {
    for (const link of JSON.parse(r.wikilinks_json || '[]')) {
      const to = resolve(r, link.target);
      if (!to) continue;
      const isParent = parentOf.get(r.id) === to.id;
      add(r, to, isParent ? 'part of' : 'links to');
      add(to, r, isParent ? 'subtopic' : 'linked from');
    }
  }
  const crumb = (id) => {
    const out = [];
    let cur = id, guard = 0;
    while (cur && guard++ < 8) { out.unshift(byId.get(cur)?.title); cur = parentOf.get(cur); }
    return out.filter(Boolean).join(' › ');
  };
  return { byId, adj, parentOf, crumb };
}

/** The page that took this one's place, from its "superseded by" / "replaced by" relation. */
export const supersededBy = (body) => parseRelations(body).find((r) => ['superseded by', 'replaced by'].includes(r.label))?.target || null;

/**
 * Recall with graph expansion.
 * @returns {{results: object[], related: object[]}} results = direct matches; related =
 *   pages reached through the graph (each with `via` and `relation`), never duplicates.
 */
export function recall(db, { query = '', domain, tool, scope, projectId, limit = 5, depth = 1, include = (p) => true } = {}) {
  const hops = Math.max(0, Math.min(2, Number.isFinite(Number(depth)) ? Number(depth) : 1));
  const bodies = new Map(noteRows(db).map((r) => [r.id, r.body]));
  const found = searchPages(db, { query, domain, tool, scope, projectId, notesOnly: true, limit: 60 })
    .filter((p) => ['verified','active','draft'].includes(p.status) && !isJunkPage(p) && include(p))
    .map((p) => { const by = supersededBy(bodies.get(p.id)); return by ? { ...p, supersededBy: by } : p; });
  // A note a newer one replaced stays findable, after every current note, and names its replacement.
  const direct = [...found.filter((p) => !p.supersededBy), ...found.filter((p) => p.supersededBy)]
    .slice(0, Math.max(1, Math.min(20, Number(limit) || 5)));
  const graph = memoryGraph(db);
  const results = direct.map((p) => ({ ...p, path: graph.crumb(p.id) }));
  if (!hops || !results.length) return { results, related: [] };
  const top = Math.max(1,...results.map(r => r.score));
  const best = new Map();                    // id -> {score, via, relation, hop}
  const taken = new Set(results.map((r) => r.id));
  let frontier = results.map((r) => ({ id: r.id, score: Math.max(1,r.score) / top, title: r.title }));
  for (let hop = 1; hop <= hops; hop++) {
    const next = [];
    for (const f of frontier) {
      for (const [to, relation] of graph.adj.get(f.id) || []) {
        if (taken.has(to)) continue;
        const row = graph.byId.get(to);
        if (!row || !include({ ...row, tags: JSON.parse(row.tags_json || '[]') })) continue;
        const score = f.score * HOP_DECAY[hop];
        if (!best.has(to) || best.get(to).score < score) best.set(to, { score, via: f.title, relation, hop });
        next.push({ id: to, score, title: row.title });
      }
    }
    frontier = next;
  }
  const related = [...best.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, Math.max(4, Math.min(10, Number(limit) || 5)))
    .map(([id, m]) => {
      const r = graph.byId.get(id);
      return { id, title: r.title, type: r.type, scope: r.scope, status: r.status, path: graph.crumb(id), via: m.via, relation: m.relation, hop: m.hop,
        snippet: String(r.body || '').replace(/^#.*$/m, '').replace(/\s+/g, ' ').trim().slice(0, 200) };
    });
  return { results, related };
}

/** A page's neighbours with one-line excerpts, without rebuilding the whole UI graph. */
export function neighbours(db, id) {
  const graph = memoryGraph(db);
  return [...(graph.adj.get(id) || [])].map(([to, relation]) => {
    const r = graph.byId.get(to);
    return { id: to, title: r.title, type: r.type, relation, excerpt: String(r.body || '').replace(/^#.*$/m, '').replace(/\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_, a, b) => b || a).replace(/\s+/g, ' ').trim().slice(0, 160) };
  });
}
