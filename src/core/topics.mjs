// Topic tree: new knowledge goes INTO the page it belongs to, at the right depth.
//
// Pages form a tree through the `parent` frontmatter field (and matching wikilinks, so the
// graph and search see it too). A note is routed by walking that tree: start at the best
// matching top-level topic, descend into the best matching subtopic while one fits, then
//   - update that page in place (inside its best matching section, deduplicated), or
//   - create a subtopic page under it when the note is a distinct, substantial subject, or
//   - create a new top-level topic only when nothing in the vault fits.
// Deterministic, local, no model calls.
import path from 'node:path';
import { slugify } from './markdown.mjs';
import { listVaultPages, savePage, readPageByPath } from './wiki.mjs';
import { isRecallNoise, isJunkPage } from './recall-filter.mjs';
import { searchPages, syncVaultToDb, getPageRow, noteRows } from './index-db.mjs';
import { listProjects } from './paths.mjs';
import { withRelation, inverseRelation, cleanRelation } from './relations.mjs';
import { stem, terms, topicTerms } from './terms.mjs';
import { MAP_SLUG, setParent } from './structure.mjs';
export { stem, terms, topicTerms };

const AUTO_PAGES = new Set(['project-snapshot', MAP_SLUG]);   // rebuilt by OneContext: notes never go in there
const set = (xs) => new Set(xs);
const overlap = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n; };

/** Pages that can hold knowledge: real knowledge/playbook pages, not junk, not auto-rebuilt. */
export function topicPages(vaultDir, meta = {}) {
  return listVaultPages(vaultDir, meta).filter((p) =>
    (p.type === 'knowledge' || p.type === 'playbook') && !isRecallNoise(p) && !AUTO_PAGES.has(p.slug));
}
function headings(body) {
  return (String(body || '').match(/^#{2,6}\s+.+$/gm) || []).map((h) => h.replace(/^#+\s+/, '').trim());
}
/** How well a page fits the note's terms. Title and triggers weigh most, body least. */
export function topicScore(page, q) {
  const title = overlap(q, set(terms(page.title)));
  const trig = overlap(q, set(terms((page.triggers || []).join(' '))));
  const head = overlap(q, set(terms(headings(page.body).join(' '))));
  const body = Math.min(6, overlap(q, set(terms(page.body))));
  return title * 3 + trig * 2 + head * 1.5 + body * 0.5;
}
const MIN_FIT = 3;          // at least a title-term hit (or trigger + body evidence)

/** Parent/child view of a vault's pages. */
export function topicTree(pages) {
  const bySlug = new Map(pages.map((p) => [p.slug, p]));
  const children = new Map();
  for (const p of pages) {
    const parent = p.frontmatter?.parent || p.parent;
    if (parent && bySlug.has(parent) && parent !== p.slug) (children.get(parent) || children.set(parent, []).get(parent)).push(p);
  }
  const roots = pages.filter((p) => !(p.frontmatter?.parent || p.parent) || !bySlug.has(p.frontmatter?.parent || p.parent));
  return { bySlug, children, roots };
}
/** "Architecture › Backend › Database" for a page, from its parent chain. */
export function topicPath(page, bySlug) {
  const out = [];
  let p = page, guard = 0;
  while (p && guard++ < 8) { out.unshift(p.title); p = bySlug.get(p.frontmatter?.parent || p.parent); }
  return out.join(' › ');
}

/**
 * Where a note belongs. Walks the topic tree from the best top-level match into the
 * deepest subtopic that still fits. Returns the chosen page (or null) and its path.
 */
export function findTopic(pages, text, { types = ['knowledge'] } = {}) {
  const q = set(topicTerms(text));
  if (!q.size) return { page: null, score: 0, path: '' };
  const pool = pages.filter((p) => types.includes(p.type));
  const { bySlug, children } = topicTree(pool);
  const scored = new Map(pool.map((p) => [p.slug, topicScore(p, q)]));
  // Start from the best page overall, then climb to its top-level ancestor so the walk
  // always runs top-down (a strong match deep in the tree is still reachable below).
  let best = null;
  for (const p of pool) if (scored.get(p.slug) >= MIN_FIT && (!best || scored.get(p.slug) > scored.get(best.slug))) best = p;
  if (!best) return { page: null, score: 0, path: '' };
  let node = best, guard = 0;
  while ((node.frontmatter?.parent) && bySlug.has(node.frontmatter.parent) && guard++ < 8) node = bySlug.get(node.frontmatter.parent);
  // Descend: move into the best child while it fits at least as well as the current page.
  guard = 0;
  while (guard++ < 8) {
    const kids = (children.get(node.slug) || []).map((c) => [c, scored.get(c.slug)]).filter(([, s]) => s >= MIN_FIT);
    if (!kids.length) break;
    kids.sort((a, b) => b[1] - a[1]);
    const [child, s] = kids[0];
    if (s < scored.get(node.slug)) break;            // a subtopic must fit at least as well as its parent
    node = child;
  }
  if (scored.get(node.slug) < MIN_FIT) node = best;
  return { page: node, score: scored.get(node.slug), path: topicPath(node, bySlug) };
}

const norm = (t) => String(t).toLowerCase().replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim();
const TAIL = /^##\s+(Related|Subtopics)\b/m;   // sections kept last, maintained by the router

/** Append lines into the page section that fits them best (else "## Notes"), skipping known lines. */
export function mergeIntoSections(body, newLines, text) {
  const known = norm(body);
  const core = (l) => norm(String(l).replace(/^[-*]\s+|^\d+[.)]\s+/, '').replace(/\s*_?\((?:auto|via)[^)]*\)_?\s*$/, ''));
  const fresh = [...new Set(newLines.map((l) => String(l).trim()).filter(Boolean))].filter((l) => !known.includes(core(l)));
  if (!fresh.length) return { body, added: 0 };
  const q = set(terms(text));
  const src = String(body || '').replace(/\s+$/, '');
  const tailAt = src.search(TAIL);
  const head = tailAt >= 0 ? src.slice(0, tailAt).replace(/\s+$/, '') : src;
  const tail = tailAt >= 0 ? src.slice(tailAt) : '';
  const parts = head.split(/(?=^##\s)/m);
  let bestI = -1, bestS = 0;
  parts.forEach((part, i) => {
    const h = /^##\s+(.+)$/m.exec(part);
    if (!h || i === 0) return;
    const s = overlap(q, set(terms(h[1])));
    if (s > bestS) { bestS = s; bestI = i; }
  });
  const bullets = fresh.map((l) => (/^([-*]|\d+[.)])\s/.test(l) ? l : '- ' + l)).join('\n');
  if (bestI > 0) parts[bestI] = parts[bestI].replace(/\s+$/, '') + '\n' + bullets + '\n\n';
  else {
    const notes = parts.findIndex((p) => /^##\s+Notes\s*$/m.test(p));
    if (notes > 0) parts[notes] = parts[notes].replace(/\s+$/, '') + '\n' + bullets + '\n\n';
    else parts.push((parts.length ? '\n' : '') + '## Notes\n\n' + bullets + '\n\n');
  }
  const out = parts.map((p) => p.replace(/\s+$/, '')).join('\n\n') + (tail ? '\n\n' + tail : '');
  return { body: out.replace(/\n{3,}/g, '\n\n'), added: fresh.length };
}
/** Make sure a parent page lists a child under "## Subtopics" (a real wikilink, so graph + search see it). */
function linkChild(vaultDir, meta, parent, child) {
  const body = String(parent.body || '');
  if (body.includes('[[' + child.slug)) return;
  const line = '- [[' + child.slug + '|' + child.title.replace(/[|\]]/g, ' ') + ']]';
  const next = /^##\s+Subtopics\s*$/m.test(body)
    ? body.replace(/(^##\s+Subtopics\s*\n(?:\n?[-*].*\n?)*)/m, (m) => m.replace(/\s*$/, '') + '\n' + line + '\n')
    : body.replace(/\s+$/, '') + '\n\n## Subtopics\n\n' + line + '\n';
  savePage(vaultDir, { ...meta, ...pick(parent), body: next, logDetail: 'subtopic ' + child.title });
}
function pick(p) {
  return { type: p.type, slug: p.slug, title: p.title, status: p.status, triggers: p.triggers, domains: p.domains, tools: p.tools,
    tags: p.tags, evidence: p.evidence, anchors: p.anchors, parent: p.frontmatter?.parent };
}
const MAX_BODY = 8000;

/**
 * Save a note where it belongs.
 *  note: { title?, lines: string[], text?, type?: 'knowledge', status?, tags?, triggers?, domains?, evidence?,
 *          allowNewTopic?: true, minLinesForSubtopic?: 2 }
 * Returns { action: 'updated'|'subtopic'|'created'|'unchanged'|'skipped', page, path }.
 */
export function saveToTopic(vaultDir, meta, note) {
  const lines = (note.lines || []).map((l) => String(l).trim()).filter(Boolean);
  if (!lines.length) return { action: 'skipped' };
  const type = note.type === 'playbook' ? 'playbook' : 'knowledge';
  const pages = topicPages(vaultDir, meta);
  const text = [note.title, note.text, ...lines].filter(Boolean).join(' ');
  const { bySlug } = topicTree(pages);
  const sameTitle = note.title ? pages.find((p) => p.type === type && (p.slug === slugify(note.title) || p.title.toLowerCase() === note.title.toLowerCase())) : null;
  const hit = sameTitle ? { page: sameTitle, path: topicPath(sameTitle, bySlug) } : findTopic(pages, text, { types: note.types || ['knowledge'] });
  const target = hit.page;
  const extra = (p) => ({
    triggers: [...new Set([...(p?.triggers || []), ...(note.triggers || [])])].slice(0, 10),
    domains: [...new Set([...(p?.domains || []), ...(note.domains || [])])],
    tags: [...new Set([...(p?.tags || []), ...(note.tags || [])])],
    evidence: [...new Set([...(p?.evidence || []), ...(note.evidence || [])])].slice(-20),
    // A review date or the local-only flag on any fact applies to the page holding it.
    ...(note.review_by ? { review_by: note.review_by } : {}),
    ...(note.private ? { private: 'local' } : {}),
  });

  // A distinct, substantial subject under a fitting topic becomes a subtopic page.
  const titleTerms = set(terms(note.title || ''));
  const distinct = note.title && target && !sameTitle && target.type === 'knowledge' && type === 'knowledge'
    && overlap(titleTerms, set(terms(target.title))) < titleTerms.size
    && lines.length >= (note.minLinesForSubtopic ?? 2);
  const tooBig = target && String(target.body || '').length > MAX_BODY;
  if (target && (distinct || tooBig) && !sameTitle) {
    const title = note.title || (target.title + ': notes');
    const existing = pages.find((p) => p.slug === slugify(title) && p.type === type);
    if (existing) return updateIn(vaultDir, meta, existing, lines, text, extra, note, bySlug);
    const page = savePage(vaultDir, { ...meta, type, title, slug: slugify(title), parent: target.slug,
      status: note.status || 'verified', ...extra(null),
      body: '# ' + title + '\n\nPart of [[' + target.slug + '|' + target.title.replace(/[|\]]/g, ' ') + ']].\n\n' + lines.map((l) => (/^([-*]|\d+[.)])\s/.test(l) ? l : '- ' + l)).join('\n') + '\n' });
    linkChild(vaultDir, meta, target, page);
    return { action: 'subtopic', page, path: (hit.path ? hit.path + ' › ' : '') + title };
  }
  if (target) return updateIn(vaultDir, meta, target, lines, text, extra, note, bySlug);
  if (note.allowNewTopic === false) return { action: 'skipped' };
  const title = note.title || lines[0].slice(0, 80);
  const page = savePage(vaultDir, { ...meta, type, title, slug: slugify(title), status: note.status || 'verified', ...extra(null),
    body: '# ' + title + '\n\n' + lines.map((l) => (/^([-*]|\d+[.)])\s/.test(l) ? l : '- ' + l)).join('\n') + '\n' });
  return { action: 'created', page, path: title };
}
function updateIn(vaultDir, meta, target, lines, text, extra, note, bySlug) {
  const { body, added } = mergeIntoSections(target.body, lines, text);
  if (!added) return { action: 'unchanged', page: target, path: topicPath(target, bySlug) };
  // An auto-captured note never upgrades or downgrades a page's status.
  const page = savePage(vaultDir, { ...meta, ...pick(target), ...extra(target), body, logDetail: note.logDetail || 'updated in place' });
  return { action: 'updated', page, path: topicPath(target, bySlug) };
}

// ------------------------------------------------------------------ relations between nodes
/**
 * Find a page from what an agent would type: a page id, a slug, a title, or a few words.
 * Prefers pages in `preferVaultDir` (the current project) when names collide.
 */
export function resolvePageRef(db, ref, { preferVaultDir } = {}) {
  const r = String(ref || '').trim();
  if (!r) return null;
  const rows = noteRows(db)
    .filter((x) => !isJunkPage({ slug: x.slug, title: x.title }));
  const prefer = (xs) => xs.find((x) => x.vault_dir === preferVaultDir) || xs[0] || null;
  const byId = rows.find((x) => x.id === r);
  if (byId) return byId;
  const slug = slugify(r.replace(/\.md$/i, ''));
  const exact = prefer(rows.filter((x) => x.slug === slug || x.title.toLowerCase() === r.toLowerCase()));
  if (exact) return exact;
  // A few words work too, but only when every meaningful word is in the page's title or slug:
  // a loose search hit would relate the wrong page ("API rate limits" is not "Payments API").
  const want = terms(r);
  if (!want.length) return null;
  const byRow = new Map(rows.map((x) => [x.id, x]));
  const hits = searchPages(db, { query: r, limit: 20 }).filter((h) => byRow.has(h.id))
    .filter((h) => { const t = set(terms(h.title + ' ' + h.slug.replace(/-/g, ' '))); return want.every((w) => t.has(w)); });
  if (!hits.length) return null;
  const top = hits.filter((h) => h.score >= hits[0].score * 0.999);
  return prefer(top.map((h) => byRow.get(h.id)));
}
/** Titles of the closest pages to a reference that matched nothing, for a "did you mean" hint. */
function nearTitles(db, ref, limit = 3) {
  return searchPages(db, { query: String(ref || ''), limit: 12 })
    .filter((h) => (h.type === 'knowledge' || h.type === 'playbook') && !isRecallNoise(h))
    .slice(0, limit).map((h) => h.title);
}

/**
 * Notes elsewhere in OneContext that look connected to a page and are not linked to it yet:
 * the same project, other projects and the personal vault. A candidate must share a title word
 * with the page in one direction or the other, so a common body word alone never suggests it.
 * The agent decides which really connect and relates them with link.
 * @returns {{id, title, where}[]}
 */
export function suggestRelated(db, pageId, { limit = 3 } = {}) {
  const me = getPageRow(db,pageId);
  if (!me) return [];
  const body = String(me.body || '');
  const myText = set(topicTerms(me.title + ' ' + body));
  const myTitle = set(topicTerms(me.title));
  const linked = new Set([...body.matchAll(/\[\[([^\]|]+)/g)].map((m) => m[1].trim()));
  const names = projectNames();
  const query = (me.title + ' ' + body.replace(/^#.*$/gm, ' ').replace(/\[\[[^\]]*\]\]/g, ' ')).slice(0, 600);
  const out = [];
  for (const h of searchPages(db, { query, limit: 30 })) {
    if (h.id === me.id || (h.type !== 'knowledge' && h.type !== 'playbook') || h.status !== 'verified' || isRecallNoise(h)) continue;
    if (AUTO_PAGES.has(h.slug) || linked.has(h.id) || (h.vaultDir === me.vault_dir && linked.has(h.slug))) continue;
    const row = getPageRow(db,h.id);
    if (String(row?.body || '').includes('[[' + me.id) || (h.vaultDir === me.vault_dir && String(row?.body || '').includes('[[' + me.slug))) continue;
    const theirTitle = topicTerms(h.title), theirText = set(topicTerms(h.title + ' ' + (row?.body || '')));
    const shares = theirTitle.some((t) => myText.has(t)) || [...myTitle].some((t) => theirText.has(t));
    if (!shares) continue;
    out.push({ id: h.id, title: h.title, where: h.scope === 'personal' ? 'personal' : 'project ' + (names.get(h.projectId) || h.projectId) });
    if (out.length >= limit) break;
  }
  return out;
}
function projectNames() {
  try { return new Map(listProjects().map((p) => [p.id, p.name || p.id])); } catch { return new Map(); }
}

/**
 * Relate two pages with a named relation, written to BOTH pages' "## Related" sections
 * ("decided by" on one, "decides" on the other), so the link is visible from either end,
 * in the graph and in recall. Re-linking with a new label relabels instead of duplicating.
 * @returns {{from, to, relation, inverse, changed} | {error, candidates?}}
 */
export function linkPages(db, { from, to, relation, preferVaultDir } = {}) {
  const a = resolvePageRef(db, from, { preferVaultDir }), b = resolvePageRef(db, to, { preferVaultDir });
  if (!a || !b) {
    const ref = !a ? from : to, near = nearTitles(db, ref);
    return { error: `no page matches ${JSON.stringify(ref)}${near.length ? '; closest: ' + near.map((t) => JSON.stringify(t)).join(', ') : ''}. Use an exact title or id (onecontext search / onecontext_recall), or save that note first`, candidates: near };
  }
  if (a.id === b.id) return { error: 'a page cannot be related to itself' };
  const rel = cleanRelation(relation), inv = inverseRelation(rel);
  const brief = (x) => ({ id: x.id, title: x.title, type: x.type });
  // Two project maps related as parent and child: that is the project structure itself, so record it there.
  if (a.slug === MAP_SLUG && b.slug === MAP_SLUG && (rel === 'child of' || rel === 'parent of')) {
    const dir = (row) => path.dirname(row.vault_dir);
    const r = rel === 'child of' ? setParent(dir(a), dir(b)) : setParent(dir(b), dir(a));
    if (r.error) return { error: r.error };
    for (const c of r.changed) syncVaultToDb(db, c.vaultDir, { scope: 'project', projectId: c.projectId });
    return { from: brief(a), to: brief(b), relation: rel, inverse: inv, changed: r.changed.length > 0 };
  }
  const write = (row, other, label) => {
    const meta = { vaultDir: row.vault_dir, scope: row.scope, projectId: row.project_id };
    const page = readPageByPath(row.file_path, meta);
    // Same vault: link by slug (Obsidian-friendly). Across vaults: by page id, which the graph resolves globally.
    const target = row.vault_dir === other.vault_dir ? other.slug : other.id;
    const { body, changed } = withRelation(page.body, target, other.title, label);
    if (!changed) return false;
    savePage(row.vault_dir, { scope: row.scope, projectId: row.project_id, ...pick(page), body, logDetail: label + ' ' + other.title });
    return true;
  };
  const c1 = write(a, b, rel), c2 = write(b, a, inv);
  for (const row of new Map([[a.vault_dir, a], [b.vault_dir, b]]).values()) syncVaultToDb(db, row.vault_dir, { scope: row.scope, projectId: row.project_id });
  return { from: brief(a), to: brief(b), relation: rel, inverse: inv, changed: c1 || c2 };
}
