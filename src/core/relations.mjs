// Named relations between pages ("Architecture  -decided by->  Decision: use Postgres").
// Stored as plain Markdown in a page's "## Related" section, one per line:
//     - decided by: [[decision-use-postgres|Decision: use Postgres]]
// so they are real wikilinks (graph, search and Obsidian all see them) that carry a label.
// No imports: shared by the index, recall and the topic router.

const PAIRS = [
  ['decided by', 'decides'], ['depends on', 'required by'], ['uses', 'used by'],
  ['implements', 'implemented by'], ['part of', 'has part'], ['causes', 'caused by'],
  ['fixes', 'fixed by'], ['replaces', 'replaced by'], ['extends', 'extended by'],
  ['configures', 'configured by'], ['tests', 'tested by'], ['documents', 'documented by'],
  ['calls', 'called by'], ['owns', 'owned by'], ['blocks', 'blocked by'], ['supersedes', 'superseded by'],
  ['reads from', 'read by'], ['writes to', 'written by'], ['follows', 'followed by'], ['feeds', 'fed by'],
  ['parent of', 'child of'], ['has component', 'component of'],
  ['triggers', 'triggered by'], ['contains', 'contained in'], ['applies to', 'governed by'], ['shares', 'shared with'],
];
const SYMMETRIC = new Set(['related to', 'see also', 'conflicts with', 'alternative to', 'same as', 'syncs with', 'works with']);
const INVERSE = new Map(PAIRS.flatMap(([a, b]) => [[a, b], [b, a]]));

/** Normalise a free-text relation to a short lower-case label ("Decided-By" -> "decided by"). */
export function cleanRelation(rel) {
  const r = String(rel || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return r || 'related to';
}
/**
 * How the relation reads from the other end. Unknown labels read "linked from" there (the precise label
 * stays on the page that set it); a marker like "x (from)" would lose its brackets when saved ("x from").
 */
export function inverseRelation(rel) {
  const r = cleanRelation(rel);
  if (SYMMETRIC.has(r)) return r;
  if (INVERSE.has(r)) return INVERSE.get(r);
  return r.endsWith(' by') ? r.slice(0, -3) : 'linked from';
}
/** Labelled links in a page's "## Related" section: [{target, label}]. Unlabelled lines are skipped. */
export function parseRelations(body) {
  const src = String(body || '');
  const at = src.search(/^##\s+Related\s*$/m);
  if (at < 0) return [];
  const section = src.slice(at).split('\n').slice(1);
  const out = [];
  for (const line of section) {
    if (/^#{1,6}\s/.test(line)) break;
    const m = /^\s*[-*]\s+([^:[\]]{1,40}):\s*\[\[([^\]|]+)/.exec(line);
    if (m) out.push({ target: m[2].trim(), label: cleanRelation(m[1]) });
  }
  return out;
}
/** Add (or relabel) one relation line in a page body; keeps "## Related" before "## Subtopics". */
export function withRelation(body, target, title, rel) {
  const label = cleanRelation(rel);
  const link = '[[' + target + '|' + String(title || target).replace(/[|\]]/g, ' ') + ']]';
  const line = '- ' + label + ': ' + link;
  const src = String(body || '').replace(/\s+$/, '');
  const esc = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const existing = new RegExp('^\\s*[-*]\\s+(?:[^:\\[\\]\\n]{1,40}:\\s*)?\\[\\[' + esc + '(?:\\|[^\\]]*)?\\]\\].*$', 'mi');
  const at = src.search(/^##\s+Related\s*$/m);
  if (at >= 0) {
    const rest = src.slice(at);
    const nl = rest.indexOf('\n');
    const after = nl >= 0 ? rest.slice(nl).search(/^#{1,6}\s/m) : -1;
    const end = after >= 0 ? nl + after - 1 : -1;           // so rest.slice(end + 1) starts at the next heading
    const section = end >= 0 ? rest.slice(0, end + 1) : rest;
    if (existing.test(section)) {
      const cur = section.match(existing)[0];
      if (cur.trim() === line) return { body: src + '\n', changed: false };
      return { body: src.slice(0, at) + section.replace(existing, line) + (end >= 0 ? rest.slice(end + 1) : '') + '\n', changed: true };
    }
    const grown = section.replace(/\s+$/, '') + '\n' + line + '\n' + (end >= 0 ? '\n' : '');
    return { body: (src.slice(0, at) + grown + (end >= 0 ? rest.slice(end + 1) : '')).replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') + '\n', changed: true };
  }
  const sub = src.search(/^##\s+Subtopics\s*$/m);
  const block = '## Related\n\n' + line + '\n';
  if (sub >= 0) return { body: src.slice(0, sub).replace(/\s+$/, '') + '\n\n' + block + '\n' + src.slice(sub) + '\n', changed: true };
  return { body: src + '\n\n' + block, changed: true };
}
