// The session banner: what the person sees in the chat when a Claude Code session starts with OneContext on.
// Returned as SessionStart `systemMessage`, which the harness shows to the user and does not send to the model,
// so it costs no context tokens. Node built-ins only, like every hook module.
import fs from 'node:fs';
import path from 'node:path';

const ESC = '\u001b[';
const paint = (on) => {
  const c = (code) => (s) => (on ? `${ESC}${code}m${s}${ESC}0m` : String(s));
  return { bold: c('1'), dim: c('2'), brand: c('1;38;5;209'), green: c('32'), yellow: c('33'), cyan: c('36'), personal: c('38;5;215'), project: c('38;5;117'), star: c('38;5;229') };
};

/** Colour unless the person opted out (NO_COLOR, ONECONTEXT_BANNER_COLOR=0). */
export function bannerColor(env = process.env) {
  return !('NO_COLOR' in env) && env.ONECONTEXT_BANNER_COLOR !== '0';
}
/** ONECONTEXT_BANNER=0 turns the banner off; the context injection is unaffected. */
export function bannerEnabled(env = process.env) {
  return env.ONECONTEXT_BANNER !== '0';
}
/** ONECONTEXT_BANNER=compact drops the constellation for narrow terminals. */
export function bannerStyle(env = process.env) {
  return env.ONECONTEXT_BANNER === 'compact' ? 'compact' : 'sky';
}

export function compactNumber(n) {
  const v = Number(n) || 0, size = Math.abs(v);
  if (size < 1000) return String(Math.round(v));
  const unit = size >= 1e6 ? 1e6 : 1000;
  return Number((v / unit).toFixed(size < 10 * unit ? 1 : 0)) + (unit === 1e6 ? 'M' : 'k');
}

export const stripAnsi = (s) => String(s).replace(/\u001b\[[0-9;]*m/g, '');
const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…'; };
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export function packageVersion(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || ''; } catch { return ''; }
}

/**
 * Tally the notes the session will recall: verified/active pages, split by vault scope and type,
 * plus the most recently verified titles. `pages` comes from scanVaults() with noise already removed.
 */
export function tallyNotes(pages) {
  const t = { personal: 0, project: 0, team: 0, playbooks: 0, total: 0, latest: [] };
  for (const p of pages) {
    const scope = p.scope === 'project' || p.scope === 'team' ? p.scope : 'personal';
    t[scope]++;
    t.total++;
    if (p.type === 'playbook') t.playbooks++;
  }
  t.latest = [...pages]
    .sort((a, b) => String(b.verifiedAt || '').localeCompare(String(a.verifiedAt || '')) || String(a.title).localeCompare(String(b.title)))
    .slice(0, 2).map((p) => p.title);
  return t;
}

// The memory constellation: a small star map of the graph. Digits are personal-note slots, letters are
// project-note slots (both listed inner-first in SLOTS), O is the OneContext core. A slot lights up for
// each real note; empty slots stay as faint stars. Edges take the colour of their side of the core.
const SKY = [
  '  ✧     1───2     ·     ',
  '       ╱ ╲   ╲          ',
  '  4───3   ╲   ╲  a───b  ',
  '       ╲   ╲   ╲╱   ╱   ',
  '   ·    5───O───c───d  ✦',
  '       ╱    │    ╲      ',
  '  ✦   6     e     f  ·  ',
];
const SLOTS = { personal: ['5', '3', '1', '4', '6', '2'], project: ['c', 'd', 'a', 'e', 'b', 'f'] };
const CORE_COL = SKY[4].indexOf('O');
export const SKY_WIDTH = Math.max(...SKY.map((r) => [...r].length));

/** Draw the constellation for these note counts: one string per row, coloured unless `k` is plain. */
export function constellation(notes, k) {
  const lit = new Set([
    ...SLOTS.personal.slice(0, Math.min(SLOTS.personal.length, notes.personal || 0)),
    ...SLOTS.project.slice(0, Math.min(SLOTS.project.length, (notes.project || 0) + (notes.team || 0))),
  ]);
  const side = { personal: notes.personal > 0, project: notes.project + notes.team > 0 };
  return SKY.map((row) => [...row.padEnd(SKY_WIDTH)].map((ch, col) => {
    if (ch === 'O') return k.brand('◉');
    if (/[1-6]/.test(ch)) return lit.has(ch) ? k.personal('●') : k.dim('·');
    if (/[a-f]/.test(ch)) return lit.has(ch) ? k.project('●') : k.dim('·');
    if ('─│╱╲'.includes(ch)) {
      if (col === CORE_COL) return k.brand(ch);
      const on = col < CORE_COL ? side.personal : side.project;
      return on ? (col < CORE_COL ? k.personal(ch) : k.project(ch)) : k.dim(ch);
    }
    if (ch === '✦' || ch === '✧') return k.star(ch);
    if (ch === '·') return k.dim(ch);
    return ch;
  }).join(''));
}

/** A ten-cell bar for the share of tokens saved. */
export function meter(pct, k, cells = 10) {
  const on = Math.max(0, Math.min(cells, Math.round((Number(pct) || 0) / (100 / cells))));
  return k.green('▰'.repeat(on)) + k.dim('▱'.repeat(cells - on));
}

/**
 * Build the banner text.
 *   source   startup | resume | clear | compact
 *   notes    tallyNotes() result
 *   project  project folder name or ''
 *   daemon   'running' | 'starting' | 'off'
 *   savings  /api/savings payload ({net, percentSaved}) or null
 *   style    'sky' (constellation, default) | 'compact' (text rows only)
 *   columns  terminal width (Claude Code passes COLUMNS to hooks); the constellation falls back to compact when it would wrap
 */
export function buildBanner({ source = 'startup', version = '', notes, project = '', daemon = 'off', savings = null, port = 41973, color = true, style = 'sky', columns = 0 }) {
  const k = paint(color);
  const n = { personal: 0, project: 0, team: 0, playbooks: 0, total: 0, latest: [], ...(notes || {}) };
  const net = Number(savings?.net), pct = Number(savings?.percentSaved);
  const hasSaved = Number.isFinite(net) && net > 0, hasPct = hasSaved && Number.isFinite(pct) && pct > 0;
  const saved = hasSaved ? `${compactNumber(net)} tokens saved${hasPct ? ` (${Math.round(pct)}%)` : ''}` : '';
  const head = `${k.brand('◆ OneContext')}${version ? k.dim(` v${version}`) : ''}`;
  const dot = daemon === 'running' ? k.green('●') : daemon === 'starting' ? k.yellow('●') : k.dim('○');
  const engine = daemon === 'running' ? 'running' : daemon === 'starting' ? 'starting' : 'off';
  const url = k.cyan(`http://127.0.0.1:${port}`);

  // Resumed or compacted sessions already saw the full banner: one line is enough.
  if (source === 'resume' || source === 'compact') {
    const what = source === 'compact' ? 'memory reloaded after compaction' : 'memory still on';
    const mark = style === 'compact' ? head : `${k.star('✦')}${k.dim('─')}${k.brand('◉')}${k.dim('─')}${k.star('✦')} ${head}`;
    return [mark, k.dim('·'), what, k.dim('·'), plural(n.total, 'note'), saved ? `${k.dim('·')} ${saved}` : ''].filter(Boolean).join(' ');
  }

  const label = (s) => k.dim(s.padEnd(8));
  const memory = [
    `${k.personal('●')} ${k.bold(n.personal)} personal`,
    project || n.project ? `${k.project('●')} ${k.bold(n.project)} project${project ? k.dim(` (${short(project, 24)})`) : ''}` : '',
    n.team ? `${k.project('●')} ${k.bold(n.team)} team` : '',
  ].filter(Boolean).join('   ');
  const kinds = k.dim(`${n.total ? `${plural(n.total - n.playbooks, 'note')} · ${plural(n.playbooks, 'playbook')} · ` : ''}teach once, recalled everywhere`);
  const latest = n.latest.length
    ? n.latest.map((t, i) => `${i ? ' '.repeat(8) : label('Latest')}${k.star('✦')} ${short(t, 44)}`)
    : [`${label('Latest')}${k.dim('nothing yet: tell Claude a rule to keep')}`];
  const savedRow = hasSaved ? `${label('Saved')}${hasPct ? `${meter(pct, k)} ${k.bold(`${Math.round(pct)}%`)}  ` : ''}${k.dim(`${compactNumber(net)} tokens`)}` : `${label('Saved')}${k.dim('meter starts on the first long output')}`;
  const engineRow = `${label('Engine')}${dot} ${engine}${k.dim('  ·  graph ')}${url}`;

  const compact = () => [
    `${head} ${k.dim('·')} ${k.green('active in this session')}`,
    `  ${label('Memory')}${memory}`,
    ...latest.map((l) => `  ${l}`),
    `  ${savedRow}`,
    `  ${engineRow}`,
  ].join('\n');
  if (style === 'compact') return compact();

  const right = [`${label('Memory')}${memory}`, `${' '.repeat(8)}${kinds}`, '', ...latest.slice(0, 2), ...(latest.length < 2 ? [''] : []), savedRow, engineRow];
  const sky = constellation(n, k);
  const text = [
    `${head} ${k.dim('·')} ${k.green('active in this session')}`,
    ...sky.map((row, i) => `${row}   ${right[i] || ''}`.trimEnd()),
  ].join('\n');
  // Claude Code indents the message by 5 columns and puts a 27-column label before its first line.
  const widest = Math.max(...text.split('\n').map((l, i) => [...stripAnsi(l)].length + (i ? 5 : 32)));
  return Number(columns) > 0 && widest > Number(columns) ? compact() : text;
}
