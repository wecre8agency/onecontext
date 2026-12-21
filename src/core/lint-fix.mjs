// Lint fixes that are safe to apply automatically, plus an explicit two-page merge.
//
//  fixTitles   - messy titles (raw spoken sentences, typos) get the cleaned title. The slug and file name
//                stay the same, so every [[link]] keeps working; the original words stay in the note.
//  mergePages  - fold one duplicate page into another: its lines are added (no repeats), its triggers,
//                tags and domains are joined, links to it are pointed at the kept page, then it is removed.
import fs from 'node:fs';
import path from 'node:path';
import { readPageByPath, savePage, deletePage } from './wiki.mjs';
import { cleanTitle } from './note-quality.mjs';
import { noteRows, syncVaultToDb } from './index-db.mjs';
import { resolvePageRef } from './topics.mjs';

const pick = (p) => ({ type: p.type, slug: p.slug, title: p.title, status: p.status, triggers: p.triggers, domains: p.domains,
  tools: p.tools, tags: p.tags, evidence: p.evidence, anchors: p.anchors, parent: p.frontmatter?.parent,
  review_by: p.frontmatter?.review_by, private: p.frontmatter?.private });
const metaOf = (row) => ({ scope: row.scope, projectId: row.project_id || null });
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Apply the cleaned title to each messy-title lint finding. Returns [{id, from, to}]. */
export function fixTitles(db, messy, { dryRun = false } = {}) {
  const rows = new Map(noteRows(db).map((r) => [r.id, r]));
  const done = [], touched = new Map();
  for (const m of messy || []) {
    const row = rows.get(m.id);
    if (!row) continue;
    const page = readPageByPath(row.file_path, { vaultDir: row.vault_dir, ...metaOf(row) });
    const c = cleanTitle(page.title);
    if (!c.changed || !c.title) continue;
    const title = cap(c.title);
    if (!dryRun) {
      let body = String(page.body || '');
      let swapped = false;
      body = body.replace(/^#\s+.*$/m, () => { swapped = true; return '# ' + title; });
      if (!swapped) body = '# ' + title + '\n\n' + body;
      // Keep the user's own words: they may hold detail the short title drops.
      if (!body.includes(page.title)) body = body.trimEnd() + '\n\n_Originally saved as: ' + page.title + '_\n';
      savePage(row.vault_dir, { ...metaOf(row), ...pick(page), title, body, logDetail: 'title cleaned' });
      touched.set(row.vault_dir, row);
    }
    done.push({ id: m.id, from: page.title, to: title });
  }
  for (const row of touched.values()) syncVaultToDb(db, row.vault_dir, metaOf(row));
  return done;
}

const lineKey = (l) => l.replace(/^\s*(?:\d+[.)]|[-*])\s*/, '').trim().toLowerCase();

/** Merge page `from` into page `into` (ids, slugs or titles). Returns {from, into, added} or {error}. */
export function mergePages(db, fromRef, intoRef, { dryRun = false } = {}) {
  const a = resolvePageRef(db, fromRef), b = resolvePageRef(db, intoRef);
  if (!a) return { error: `no note matches "${fromRef}"` };
  if (!b) return { error: `no note matches "${intoRef}"` };
  if (a.id === b.id) return { error: 'both names point to the same note' };
  if (a.vault_dir !== b.vault_dir) return { error: 'the two notes are in different vaults; merge works inside one vault' };
  const pa = readPageByPath(a.file_path, { vaultDir: a.vault_dir, ...metaOf(a) });
  const pb = readPageByPath(b.file_path, { vaultDir: b.vault_dir, ...metaOf(b) });
  const have = new Set(String(pb.body || '').split('\n').map(lineKey).filter(Boolean));
  const extra = String(pa.body || '').split('\n')
    .filter((l) => !/^#\s/.test(l))
    .filter((l) => { const k = lineKey(l); return k && !have.has(k) && (have.add(k), true); });
  if (dryRun) return { from: pa.title, into: pb.title, added: extra.length };
  const body = String(pb.body || '').trimEnd() + (extra.length ? `\n\n## Merged from: ${pa.title}\n\n${extra.join('\n')}\n` : '\n');
  const join = (x, y) => [...new Set([...(x || []), ...(y || [])])];
  savePage(b.vault_dir, { ...metaOf(b), ...pick(pb), body,
    triggers: join(pb.triggers, pa.triggers).slice(0, 10), tags: join(pb.tags, pa.tags), domains: join(pb.domains, pa.domains),
    evidence: join(pb.evidence, pa.evidence).slice(-20), logDetail: 'merged ' + pa.title });
  // Point links at the kept page before the old one goes.
  const dirs = ['wiki/knowledge', 'wiki/playbooks'].map((d) => path.join(a.vault_dir, d));
  const re = new RegExp(`\\[\\[${pa.slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\|[^\\]]*)?\\]\\]`, 'g');
  for (const dir of dirs) {
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const file = path.join(dir, f);
      if (!f.endsWith('.md') || file === a.file_path) continue;
      const src = fs.readFileSync(file, 'utf8');
      const next = src.replace(re, (_, alias) => `[[${pb.slug}${alias || ''}]]`);
      if (next !== src) fs.writeFileSync(file, next);
    }
  }
  deletePage(a.file_path, a.vault_dir);
  syncVaultToDb(db, b.vault_dir, metaOf(b));
  return { from: pa.title, into: pb.title, added: extra.length };
}
