// The session banner: what the person sees in the chat when a Claude Code session starts with OneContext on.
// Returned as SessionStart `systemMessage`, which the harness shows to the user and does not send to the model,
// so it costs no context tokens. Node built-ins only, like every hook module.
//
// Left: a map of the memory graph drawn in braille (2×4 dots per character), from the real notes and the
// real links between them. Right: memory first (notes, links, learning, recall), then what it saved.
import fs from 'node:fs';
import path from 'node:path';
import { vaultsFor, scanVaults, isRecallNoise, daemonUp, daemonRequest, daemonPort, loadCore, ROOT } from './hook-runner.mjs';

// ---------------------------------------------------------------- colour
const ESC = '\u001b[';
const HEX = {
  personal: 'ffb86b', project: '6bc6ff', link: 'd29bff', star: 'ffe08a', core: 'ff7a59',
  personalDim: '8a6a4a', projectDim: '3f6f8f', orbit: '3a3f4b', grid: '3b404c', label: '7f8796', good: '7ee787', warn: 'f2cc60', url: '79c0ff',
};
const rgb = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
function paint(on) {
  const fg = (h, bold) => (s) => (on ? `${ESC}${bold ? '1;' : ''}38;2;${rgb(h).join(';')}m${s}${ESC}0m` : String(s));
  const k = { bold: (s) => (on ? `${ESC}1m${s}${ESC}22m` : String(s)), dim: fg(HEX.label), plain: (s) => String(s) };
  for (const [name, h] of Object.entries(HEX)) k[name] = fg(h);
  k.coreBold = fg(HEX.core, true);
  return k;
}

/** Colour unless the person opted out (NO_COLOR, ONECONTEXT_BANNER_COLOR=0). */
export function bannerColor(env = process.env) {
  return !('NO_COLOR' in env) && env.ONECONTEXT_BANNER_COLOR !== '0';
}
/** ONECONTEXT_BANNER=0 turns the banner off; the context injection is unaffected. */
export function bannerEnabled(env = process.env) {
  return env.ONECONTEXT_BANNER !== '0';
}
/** ONECONTEXT_BANNER=compact drops the graph for narrow terminals. */
export function bannerStyle(env = process.env) {
  return env.ONECONTEXT_BANNER === 'compact' ? 'compact' : 'sky';
}

// ---------------------------------------------------------------- small helpers
export function compactNumber(n) {
  const v = Number(n) || 0, size = Math.abs(v);
  if (size < 1000) return String(Math.round(v));
  const unit = size >= 1e6 ? 1e6 : 1000;
  return Number((v / unit).toFixed(size < 10 * unit ? 1 : 0)) + (unit === 1e6 ? 'M' : 'k');
}
export const stripAnsi = (s) => String(s).replace(/\u001b\[[0-9;]*m/g, '');
const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…'; };
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const DAY = 864e5;

export function packageVersion(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || ''; } catch { return ''; }
}

/** Wiki-link targets in a page body (`[[scope:type:slug|Title]]` → slug). */
export function linkTargets(body) {
  const out = new Set();
  for (const m of String(body || '').matchAll(/\[\[([^\]|]+)/g)) out.add(m[1].split(':').pop().trim());
  return [...out];
}

/**
 * Tally the notes the session will recall. `pages` comes from scanVaults() with noise already removed.
 * Returns counts per vault and type, notes learned in the last 7 days, links between the notes,
 * the two most recently verified titles, and the per-note facts the graph is drawn from.
 */
export function tallyNotes(pages, now = Date.now()) {
  const t = { personal: 0, project: 0, team: 0, playbooks: 0, total: 0, learnedThisWeek: 0, links: 0, latest: [], nodes: [], edges: [] };
  const bySlug = new Map(pages.map((p) => [p.slug, p]));
  const pairs = new Set();
  for (const p of pages) {
    const scope = p.scope === 'project' || p.scope === 'team' ? p.scope : 'personal';
    t[scope]++;
    t.total++;
    if (p.type === 'playbook') t.playbooks++;
    const at = Date.parse(p.verifiedAt || '');
    if (Number.isFinite(at) && now - at <= 7 * DAY) t.learnedThisWeek++;
    for (const target of [...linkTargets(p.body), p.parent].filter(Boolean)) {
      if (target === p.slug || !bySlug.has(target)) continue;
      const key = [p.slug, target].sort().join('\u0000');
      if (!pairs.has(key)) { pairs.add(key); t.edges.push([p.slug, target]); }
    }
  }
  t.links = pairs.size;
  const recent = [...pages].sort((a, b) => String(b.verifiedAt || '').localeCompare(String(a.verifiedAt || '')) || String(a.title).localeCompare(String(b.title)));
  t.latest = recent.slice(0, 2).map((p) => p.title);
  const latestSlugs = new Set(recent.slice(0, 2).map((p) => p.slug));
  t.nodes = recent.map((p) => ({ slug: p.slug, title: p.title, side: p.scope === 'project' || p.scope === 'team' ? 'project' : 'personal', type: p.type, latest: latestSlugs.has(p.slug) }));
  return t;
}

/** A ten-cell bar for the share of tokens saved. */
export function meter(pct, k, cells = 10) {
  const on = Math.max(0, Math.min(cells, Math.round((Number(pct) || 0) / (100 / cells))));
  return k.good('▰'.repeat(on)) + k.orbit('▱'.repeat(cells - on));
}

// ---------------------------------------------------------------- braille graph
const DOTS = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]];
// Odd sizes, so the core sits on the exact centre cell between the two sides.
export const GRAPH_COLS = 27, GRAPH_ROWS = 9;
const PER_SIDE = 9;

function brailleCanvas(cols, rows) {
  const n = cols * rows, bits = new Uint8Array(n), pri = new Int8Array(n).fill(-1), tone = new Array(n).fill(null), glyph = new Array(n).fill(null);
  const W = cols * 2, H = rows * 4;
  const cell = (x, y) => (y >> 2) * cols + (x >> 1);
  const dot = (x, y, c, p) => {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = cell(x, y);
    bits[i] |= DOTS[y & 3][x & 1];
    if (p >= pri[i]) { pri[i] = p; tone[i] = c; }
  };
  return {
    W, H,
    dot,
    line(x0, y0, x1, y1, c, p, every = 1) {
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
      for (let s = 0; s <= steps; s += every) dot(x0 + ((x1 - x0) * s) / steps, y0 + ((y1 - y0) * s) / steps, c, p);
    },
    /** Place a glyph at a dot position; returns false when that character cell is taken. */
    put(x, y, ch, c) {
      const cx = Math.floor(x) >> 1, cy = Math.floor(y) >> 2;
      if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return false;
      const i = cy * cols + cx;
      if (glyph[i]) return false;
      glyph[i] = [ch, c];
      return true;
    },
    free(cx, cy) { const i = cy * cols + cx; return !glyph[i] && !bits[i]; },
    setGlyph(cx, cy, ch, c) { glyph[cy * cols + cx] = [ch, c]; },
    render(k) {
      const out = [];
      for (let r = 0; r < rows; r++) {
        let line = '';
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          if (glyph[i]) line += k[glyph[i][1]](glyph[i][0]);
          else if (bits[i]) line += k[tone[i]](String.fromCharCode(0x2800 + bits[i]));
          else line += ' ';
        }
        out.push(line);
      }
      return out;
    },
  };
}

/**
 * Draw the memory graph: the OneContext core in the middle, personal notes on the left arc and project
 * notes on the right (up to 9 a side, most recent first), every node a circle, dotted spokes to the core, solid lines for the
 * real links between notes, on a faint dot grid like a design canvas. One string per row.
 */
export function memoryGraph(notes, k, cols = GRAPH_COLS, rows = GRAPH_ROWS) {
  const cv = brailleCanvas(cols, rows);
  const cx = cv.W / 2, cy = cv.H / 2;
  // Half-dot radii keep every point off a cell boundary, so the left and right sides mirror exactly.
  const outer = [cv.W / 2 - 2.5, cv.H / 2 - 2.5], inner = [cv.W / 4 + 0.5, cv.H / 4 + 0.5];

  const pos = new Map();
  for (const side of ['personal', 'project']) {
    const list = (notes.nodes || []).filter((n) => n.side === side).slice(0, PER_SIDE).sort((a, b) => String(a.title).localeCompare(String(b.title)));
    const [from, to] = side === 'personal' ? [118, 242] : [-62, 62];
    list.forEach((n, i) => {
      const a = ((from + ((to - from) * (i + 0.5)) / list.length) * Math.PI) / 180;
      const [rx, ry] = i % 2 ? inner : outer;
      pos.set(n.slug, { x: cx + rx * Math.cos(a), y: cy - ry * Math.sin(a), n });
    });
  }
  for (const { x, y, n } of pos.values()) cv.line(cx, cy, x, y, n.side === 'personal' ? 'personalDim' : 'projectDim', 1);
  for (const [a, b] of notes.edges || []) {
    const p = pos.get(a), q = pos.get(b);
    if (p && q) cv.line(p.x, p.y, q.x, q.y, p.n.side === q.n.side ? p.n.side : 'link', 3);
  }
  // Every node is a plain circle: the core in the brand colour, notes in their side's colour.
  cv.put(cx, cy, '●', 'coreBold');
  for (const { x, y, n } of pos.values()) {
    cv.put(x, y, '●', n.side);
  }
  // Dot grid behind the graph, like a design canvas: every other column on every row (character cells are
  // about twice as tall as wide, so this spacing reads as square), aligned on the core so it stays symmetric.
  const mid = (cols - 1) / 2;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if ((c - mid) % 2 === 0 && cv.free(c, r)) cv.setGlyph(c, r, '·', 'grid');
  return cv.render(k);
}

// ---------------------------------------------------------------- banner
/**
 * Build the banner text.
 *   source    startup | resume | clear | compact | fork, or cli for `onecontext banner`
 *   notes     tallyNotes() result
 *   project   project folder name or ''
 *   daemon    'running' | 'starting' | 'off'
 *   savings   /api/savings payload ({net, percentSaved}) or null
 *   style     'sky' (graph, default) | 'compact' (text rows only)
 *   columns   terminal width (Claude Code passes COLUMNS to hooks); the graph falls back to compact when it would wrap
 */
export function buildBanner({ source = 'startup', version = '', notes, project = '', daemon = 'off', savings = null, port = 41973, color = true, style = 'sky', columns = 0, alert = '' }) {
  const k = paint(color);
  const n = { personal: 0, project: 0, team: 0, playbooks: 0, total: 0, learnedThisWeek: 0, links: 0, latest: [], nodes: [], edges: [], ...(notes || {}) };
  const net = Number(savings?.net), pct = Number(savings?.percentSaved);
  const hasSaved = Number.isFinite(net) && net > 0, hasPct = hasSaved && Number.isFinite(pct) && pct > 0;
  const saved = hasSaved ? `${compactNumber(net)} tokens saved${hasPct ? ` (${Math.round(pct)}%)` : ''}` : '';
  const head = `${k.coreBold('◆ OneContext')}${version ? k.dim(` v${version}`) : ''}`;

  // Resumed or compacted sessions already saw the full banner: one line is enough.
  if (source === 'resume' || source === 'compact') {
    const what = source === 'compact' ? 'memory reloaded after compaction' : 'memory still on';
    return [head, k.dim('·'), what, k.dim('·'), plural(n.total, 'note'), saved ? `${k.dim('·')} ${saved}` : '', alert ? `${k.dim('·')} ${k.warn(alert)}` : ''].filter(Boolean).join(' ');
  }

  const label = (s) => k.dim(s.padEnd(8));
  const pad = ' '.repeat(8);
  const memory = [
    `${k.personal('●')} ${k.bold(n.personal)} personal`,
    project || n.project ? `${k.project('●')} ${k.bold(n.project)} project${project ? k.dim(` (${short(project, 24)})`) : ''}` : '',
    n.team ? `${k.project('●')} ${k.bold(n.team)} team` : '',
  ].filter(Boolean).join('   ');
  const kinds = k.dim(`${n.total ? `${plural(n.total - n.playbooks, 'note')} · ${plural(n.playbooks, 'playbook')} · ` : ''}teach once, recalled everywhere`);
  const latest = n.latest.length
    ? n.latest.map((t, i) => `${i ? pad : label('Latest')}${k.star('✦')} ${short(t, 44)}`)
    : [`${label('Latest')}${k.dim('nothing yet: tell Claude a rule to keep')}`];
  const savedRow = hasSaved
    ? `${label('Saved')}${hasPct ? `${meter(pct, k)} ${k.bold(`${Math.round(pct)}%`)}  ` : ''}${k.dim(`${compactNumber(net)} tokens`)}`
    : `${label('Saved')}${k.dim('meter starts on the first long output')}`;
  const dot = daemon === 'running' ? k.good('●') : daemon === 'starting' ? k.warn('●') : k.orbit('○');
  const engineRow = `${label('Engine')}${dot} ${daemon === 'running' ? 'running' : daemon === 'starting' ? 'starting' : 'off'}${k.dim('  ·  graph ')}${k.url(`http://127.0.0.1:${port}`)}`;
  const header = `${head} ${k.dim('·')} ${k.good(source === 'cli' ? 'memory on' : 'active in this session')}`;

  const alertRow = alert ? [`  ${k.warn('!')} ${alert}`] : [];
  const compact = () => [header, `  ${label('Memory')}${memory}`, ...latest.map((l) => `  ${l}`), `  ${savedRow}`, `  ${engineRow}`, ...alertRow].join('\n');
  if (style === 'compact') return compact();

  // The text block (7 rows) sits vertically centred beside the 9-row graph.
  const rowsRight = ['', `${label('Memory')}${memory}`, `${pad}${kinds}`, '', ...latest.slice(0, 2), ...(latest.length < 2 ? [''] : []), savedRow, engineRow];
  const graph = memoryGraph(n, k);
  const text = [header, ...graph.map((g, i) => `${g}   ${rowsRight[i] || ''}`.trimEnd()), ...alertRow].join('\n');
  // Claude Code indents the message by 5 columns and puts a 27-column label before its first line.
  const widest = Math.max(...text.split('\n').map((l, i) => [...stripAnsi(l)].length + (i ? 5 : 32)));
  return Number(columns) > 0 && widest > Number(columns) ? compact() : text;
}

/**
 * Gather everything the banner shows for a folder and build it: the hook and `onecontext banner` share this.
 * `daemon` may be passed in when the caller already knows it ('running' | 'starting' | 'off').
 */
export async function renderBanner({ cwd = process.cwd(), source = 'startup', daemon, color = true, style = 'sky', columns = 0 } = {}) {
  const project = vaultsFor(cwd).find((v) => v.scope === 'project');
  const pages = scanVaults(cwd).filter((p) => !isRecallNoise(p) && ['verified', 'active'].includes(p.status));
  if (daemon === undefined) daemon = (await daemonUp()) ? 'running' : 'off';
  const savings = daemon === 'running' ? (await daemonRequest('GET', '/api/savings?range=all&wait=0', undefined, 600))?.json : null;
  let alert = '';
  try { if ((await loadCore('core/proxy-wiring.mjs'))?.readMarker?.()?.stopped) alert = 'Another tool turned the proxy off: run onecontext proxy enable'; } catch { /* never wired */ }
  try { if ((await loadCore('core/remote-db.mjs'))?.getSyncState?.().failing) alert = 'Database copy is out of date: run onecontext db status'; } catch { /* no database */ }
  return buildBanner({
    alert, source, version: packageVersion(ROOT), notes: tallyNotes(pages), daemon, savings, port: daemonPort(),
    project: project ? path.basename(project.projectDir) : '', color, style, columns,
  });
}
