// One-way import: Claude Code memory files, CLAUDE.md and Cursor rules -> OneContext notes.
//
// Sources (all read-only; nothing is written back):
//   claude   ~/.claude/projects/<this project>/memory/*.md   (MEMORY.md index skipped)
//   claude-md  ~/.claude/CLAUDE.md (personal) and <project>/CLAUDE.md (project), one note per ## section
//   cursor   <project>/.cursor/rules/*.mdc|*.md and <project>/.cursorrules (project)
// Each candidate is checked against the vault: already imported (same source in evidence) or a near
// duplicate of an existing note is skipped, so a re-run only adds what is new. Personal data (address,
// bank, PAN, phone, identity) is saved private: local so it never leaves the machine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { listVaultPages, savePage } from './wiki.mjs';
import { slugify } from './markdown.mjs';
import { cleanTitle, findNearDuplicate } from './note-quality.mjs';

const MAX_BYTES = 64 * 1024;
const SENSITIVE = /\b(?:address|bank|account number|ifsc|pan\b|aadhaar|passport|mobile|phone number|identity|salary|password|ssn|home address)\b/i;
const sha = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 12);

function readSmall(file) {
  try { const st = fs.statSync(file); if (!st.isFile() || st.size > MAX_BYTES) return null; return fs.readFileSync(file, 'utf8'); } catch { return null; }
}
function frontmatter(md) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(md);
  if (!m) return { fm: {}, body: md };
  const fm = {};
  let parent = null;
  for (const line of m[1].split('\n')) {
    const top = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    const nested = /^\s+([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (top) { parent = top[2] ? null : top[1]; fm[top[1]] = top[2].replace(/^["']|["']$/g, ''); }
    else if (nested && parent) fm[parent + '.' + nested[1]] = nested[2].replace(/^["']|["']$/g, '');
  }
  return { fm, body: md.slice(m[0].length) };
}
/** Body text -> short note lines: bullets and sentences, wikilinks and headings stripped. */
function linesOf(body) {
  const out = [];
  for (const raw of String(body).split('\n')) {
    const l = raw.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, '$1').trim();
    if (!l || /^#{1,6}\s/.test(l) || /^```/.test(l) || /^>\s*$/.test(l)) continue;
    out.push(l);
  }
  return out.slice(0, 20);
}
/** Claude memory dir for a project folder: ~/.claude/projects/<path with / and . as ->/memory. */
export function claudeMemoryDir(projectDir, home = os.homedir()) {
  const enc = path.resolve(projectDir).replace(/[/.]/g, '-');
  return path.join(home, '.claude', 'projects', enc, 'memory');
}

/** Candidates from every source, in a stable order. */
export function collectSources({ projectDir, home = os.homedir(), from = 'all' } = {}) {
  const want = (k) => from === 'all' || String(from).split(',').includes(k);
  const out = [];
  if (want('claude')) {
    const dir = claudeMemoryDir(projectDir, home);
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md').sort(); } catch { /* none */ }
    for (const f of files) {
      const md = readSmall(path.join(dir, f));
      if (!md) continue;
      const { fm, body } = frontmatter(md);
      const kind = fm['metadata.type'] || fm.type || '';
      const title = fm.description && fm.description.length <= 70 ? fm.description : (fm.name || f.replace(/\.md$/, '')).replace(/-/g, ' ');
      out.push({ source: 'claude', file: path.join(dir, f), title, lines: [...(fm.description ? [fm.description] : []), ...linesOf(body)],
        scope: kind === 'project' ? 'project' : 'personal', sensitive: SENSITIVE.test(f + ' ' + (fm.description || '')) });
    }
  }
  if (want('claude-md')) {
    for (const [file, scope] of [[path.join(home, '.claude', 'CLAUDE.md'), 'personal'], [path.join(projectDir, 'CLAUDE.md'), 'project']]) {
      const md = readSmall(file);
      if (!md) continue;
      const parts = md.split(/^##\s+/m).slice(1);
      for (const part of parts) {
        const [head, ...rest] = part.split('\n');
        const lines = linesOf(rest.join('\n'));
        if (!head.trim() || !lines.length) continue;
        out.push({ source: 'claude-md', file, section: head.trim(), title: head.trim(), lines, scope, sensitive: SENSITIVE.test(head) });
      }
    }
  }
  if (want('cursor')) {
    const dir = path.join(projectDir, '.cursor', 'rules');
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => /\.(?:mdc|md)$/.test(f)).sort(); } catch { /* none */ }
    for (const f of files) {
      const md = readSmall(path.join(dir, f));
      if (!md) continue;
      const { fm, body } = frontmatter(md);
      const lines = linesOf(body);
      if (lines.length) out.push({ source: 'cursor', file: path.join(dir, f), title: fm.description || f.replace(/\.(?:mdc|md)$/, '').replace(/[-_]/g, ' '), lines, scope: 'project', sensitive: false });
    }
    const legacy = readSmall(path.join(projectDir, '.cursorrules'));
    if (legacy && linesOf(legacy).length) out.push({ source: 'cursor', file: path.join(projectDir, '.cursorrules'), title: 'Cursor rules', lines: linesOf(legacy), scope: 'project', sensitive: false });
  }
  return out;
}

/**
 * Plan (and with apply, save) the import. vaults: { personal: {vaultDir, meta}, project: {vaultDir, meta} | null }.
 * Returns [{ title, scope, source, file, action: 'new'|'imported'|'duplicate'|'skipped', target?, reason?, id? }].
 */
export function runImport({ projectDir, vaults, home = os.homedir(), from = 'all', apply = false } = {}) {
  const results = [];
  const pagesBy = {};
  const pages = (scope) => (pagesBy[scope] ||= vaults[scope] ? listVaultPages(vaults[scope].vaultDir, vaults[scope].meta) : []);
  for (const c of collectSources({ projectDir, home, from })) {
    // OneContext's own installed instructions (CLAUDE.md block, Cursor rule) are not user memory.
    if (c.lines.some((l) => /onecontext_(?:recall|brief|teach)|onecontext:start/.test(l))) continue;
    const scope = c.scope === 'project' && vaults.project ? 'project' : 'personal';
    const v = vaults[scope];
    const ref = 'import:' + c.source + ':' + c.file.replace(home, '~') + (c.section ? '#' + slugify(c.section) : '');
    const t0 = cleanTitle(c.title).title || c.title;
    const title = t0.charAt(0).toUpperCase() + t0.slice(1);
    const base = { title, scope, source: c.source, file: c.file, ...(c.section ? { section: c.section } : {}) };
    const all = pages(scope);
    if (all.some((p) => (p.evidence || p.frontmatter?.evidence || []).some((e) => String(e).startsWith(ref)))) { results.push({ ...base, action: 'skipped', reason: 'already imported' }); continue; }
    const dup = findNearDuplicate(all, { title, text: c.lines.join(' ') });
    if (dup) { results.push({ ...base, action: 'duplicate', target: dup.page.slug, targetTitle: dup.page.title, score: dup.score }); continue; }
    if (!apply) { results.push({ ...base, action: 'new', private: !!c.sensitive }); continue; }
    const body = ['# ' + title, '', ...c.lines.map((l) => '- ' + l), '', `Imported from ${c.source} (${c.file.replace(home, '~')}).`, ''].join('\n');
    const page = savePage(v.vaultDir, {
      type: 'knowledge', title, body, status: 'verified', tags: ['imported', c.source], evidence: [ref + '@' + sha(c.lines.join('\n'))],
      ...(c.sensitive ? { private: 'local' } : {}), ...v.meta,
    });
    all.push(page);
    results.push({ ...base, action: 'imported', id: page.id, private: !!c.sensitive });
  }
  return results;
}
