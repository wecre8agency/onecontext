#!/usr/bin/env node
// OneContext · Nosana Grants deck generator (Obsidian Ledger).
// Reproducible: node pitch-deck/build-deck.mjs
// Outputs (all inside pitch-deck/):
//   OneContext-Nosana-Grants-Deck.pdf   primary, 5 pages, 16in x 9in vector
//   OneContext-Pitch-Deck.pdf           identical copy
//   previews/page-1.png .. page-5.png   3840x2160 (2x) screenshots
//   assets/swayam-bw.jpg, assets/shreyash-bw.jpg   true-grayscale portraits embedded in the PDF
//   deck.html                           the exact HTML that was rendered
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT_PDF = path.join(HERE, 'OneContext-Nosana-Grants-Deck.pdf');
const OUT_PDF_COPY = path.join(HERE, 'OneContext-Pitch-Deck.pdf');
const PREVIEWS = path.join(HERE, 'previews');
fs.mkdirSync(PREVIEWS, { recursive: true });

// ---------------------------------------------------------------- sources
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;
if (VERSION !== '0.4.16') console.warn(`! package.json version is ${VERSION}, deck copy says 0.4.16`);

// Exact SVG markup, byte-for-byte from the live site. Never redrawn.
const site = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
const MARK = (site.match(/<svg viewBox="0 0 100 100" fill="none" aria-hidden="true">[\s\S]*?<\/svg>/) || [])[0];
if (!MARK) throw new Error('1C mark not found in web/index.html');
const LOGO = {};
for (const m of site.matchAll(/<span class="tool"><span class="logo">(<svg[\s\S]*?<\/svg>)<\/span>(Claude Code|Codex|Cursor|OpenCode)<\/span>/g)) {
  LOGO[m[2]] ??= m[1];
}
for (const k of ['Claude Code', 'Codex', 'Cursor', 'OpenCode']) if (!LOGO[k]) throw new Error(`logo ${k} not found`);

const b64 = (p) => fs.readFileSync(p).toString('base64');
const FONT_SANS = b64(path.join(HERE, 'fonts', 'Geist.woff2'));
const FONT_MONO = b64(path.join(HERE, 'fonts', 'GeistMono.woff2'));

// ---------------------------------------------------------------- playwright
function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const tries = ['playwright', 'playwright-core', process.env.PLAYWRIGHT_CORE_PATH,
    path.join(os.homedir(), '.local/morphic-control/node_modules/playwright-core')].filter(Boolean);
  for (const t of tries) { try { return req(t); } catch {} }
  throw new Error('Playwright not found. npm i -D playwright, or set PLAYWRIGHT_CORE_PATH.');
}

// ---------------------------------------------------------------- helpers
function rng(seed) { // mulberry32
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const lg = (name, size = 20) => `<span class="lg" style="width:${size}px;height:${size}px">${LOGO[name]}</span>`;
const mark = (size = 22) => `<span class="mk" style="width:${size}px;height:${size}px">${MARK}</span>`;
const n = (x) => x.toLocaleString('en-US');

// ---------------------------------------------------------------- page chrome
function chrome(idx, section, { footer = true } = {}) {
  const ticks = Array.from({ length: 13 }, (_, i) => `<line x1="${i * 144 + 0.5}" y1="0" x2="${i * 144 + 0.5}" y2="${i % 3 === 0 ? 7 : 4}"/>`).join('');
  const corners = [[28, 28, 1, 1], [1892, 28, -1, 1], [28, 1052, 1, -1], [1892, 1052, -1, -1]]
    .map(([x, y, dx, dy]) => `<path d="M${x + 0.5} ${y + 0.5 + 14 * dy}V${y + 0.5}H${x + 0.5 + 14 * dx}"/>`).join('');
  return `
  <svg class="abs" style="left:0;top:0" width="1920" height="1080" viewBox="0 0 1920 1080" fill="none" stroke="#2c2c32" stroke-width="1">${corners}</svg>
  <div class="topbar"><div class="brand">${mark(22)}<span>ONECONTEXT</span></div><div class="meta">${section}</div></div>
  <div class="abs" style="left:96px;top:100px;width:1728px;height:1px;background:var(--line)"></div>
  <svg class="abs" style="left:96px;top:101px" width="1729" height="8" viewBox="0 0 1729 8" fill="none" stroke="#2c2c32">${ticks}</svg>
  ${footer ? `
  <div class="abs" style="left:96px;top:1000px;width:1728px;height:1px;background:var(--line)"></div>
  <div class="footer"><span class="meta">NOSANA GRANTS APPLICATION  /  ONECONTEXT V${VERSION}</span><span class="meta">${idx} / 05</span></div>` : ''}`;
}

// ---------------------------------------------------------------- page 1 plate
function constellation() {
  const W = 768, H = 760, cx = 400, cy = 384, R = 292;
  const r = rng(1607);
  const L = [-0.52, -0.6, 0.6]; const ll = Math.hypot(...L); L.forEach((v, i) => (L[i] = v / ll));
  let dots = '';
  const step = 11;
  for (let y = 24; y < H - 40; y += step) for (let x = 24; x < W - 24; x += step) {
    const jx = x + (r() - 0.5) * 3, jy = y + (r() - 0.5) * 3;
    const dx = (jx - cx) / R, dy = (jy - cy) / R, d = Math.hypot(dx, dy);
    let p, o;
    if (d < 1) {
      const z = Math.sqrt(1 - d * d);
      const shade = Math.max(0, dx * L[0] + dy * L[1] + z * L[2]);
      const rim = Math.pow(d, 6) * 0.35;
      p = 0.2 + 0.66 * shade + rim; o = 0.14 + 0.6 * shade + rim * 0.6;
    } else if (d < 1.45) { p = 0.07 * (1.45 - d) / 0.45; o = 0.14; } else { p = 0.012; o = 0.1; }
    if (r() < p) {
      const s = r() < 0.08 ? 2.2 : 1.5;
      dots += `<rect x="${jx.toFixed(1)}" y="${jy.toFixed(1)}" width="${s}" height="${s}" fill-opacity="${Math.min(0.85, o).toFixed(2)}"/>`;
    }
  }
  const N = { hub: [400, 384], a: [252, 258], b: [548, 262], c: [300, 540], d: [528, 506], e: [404, 184], f: [176, 412], g: [646, 396], h: [436, 620], i: [328, 352], j: [484, 330] };
  const E = [['hub', 'a'], ['hub', 'd'], ['hub', 'f'], ['hub', 'i'], ['a', 'e'], ['e', 'b'], ['c', 'h'], ['d', 'g'], ['i', 'c'], ['d', 'h'], ['f', 'c'], ['g', 'b'], ['j', 'b']];
  const edge = (p, q, cls = '') => {
    const [x1, y1] = N[p], [x2, y2] = N[q]; const len = Math.hypot(x2 - x1, y2 - y1);
    const ux = (x2 - x1) / len, uy = (y2 - y1) / len, r1 = p === 'hub' ? 11 : 8, r2 = q === 'b' ? 13 : 9;
    return `<line class="${cls}" x1="${(x1 + ux * r1).toFixed(1)}" y1="${(y1 + uy * r1).toFixed(1)}" x2="${(x2 - ux * r2).toFixed(1)}" y2="${(y2 - uy * r2).toFixed(1)}" marker-end="url(#${cls ? 'ahs' : 'ah'})"/>`;
  };
  const edges = E.filter(([p, q]) => !(p === 'j' && q === 'b')).map(([p, q]) => edge(p, q)).join('') + edge('hub', 'j', 'sg') + edge('j', 'b', 'sg');
  const nodes = Object.entries(N).filter(([k]) => k !== 'b').map(([k, [x, y]]) =>
    `<circle cx="${x}" cy="${y}" r="${k === 'hub' ? 8 : 5}" fill="#0a0a0b" stroke="#ededed" stroke-width="1"/>${k === 'hub' ? `<circle cx="${x}" cy="${y}" r="2.5" fill="#ededed"/>` : ''}`).join('');
  const [bx, by] = N.b;
  const ret = (x, y, s, l) => `<path d="M${x - s} ${y - s + l}V${y - s}H${x - s + l}M${x + s - l} ${y - s}H${x + s}V${y - s + l}M${x + s} ${y + s - l}V${y + s}H${x + s - l}M${x - s + l} ${y + s}H${x - s}V${y + s - l}"/>`;
  const ruler = Array.from({ length: 31 }, (_, i) => `<line x1="${W - 268 + i * 8 + 0.5}" y1="${H - 22}" x2="${W - 268 + i * 8 + 0.5}" y2="${H - 22 - (i % 5 === 0 ? 8 : 4)}"/>`).join('');
  const lbl = (x, y, t, a = 'start') => `<text x="${x}" y="${y}" text-anchor="${a}" class="nl">${t}</text>`;
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none">
    <defs>
      <marker id="ah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#8e8e96"/></marker>
      <marker id="ahs" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#7ea895"/></marker>
    </defs>
    <g stroke="#2c2c32">${ret(W / 2, H / 2, W / 2 - 0.5, 18).replace('<path', '<path stroke-width="1"')}</g>
    <g fill="#ededed">${dots}</g>
    <g stroke="#8e8e96" stroke-opacity="0.55" stroke-width="1">${edges.replaceAll('class="sg"', 'class="sg" stroke="#7ea895" stroke-opacity="1"')}</g>
    ${nodes}
    <circle cx="${bx}" cy="${by}" r="6" fill="#7ea895"/>
    <g stroke="#7ea895" stroke-width="1">${ret(bx, by, 15, 5)}</g>
    <line x1="${bx + 0.5}" y1="${by - 18}" x2="${bx + 0.5}" y2="134" stroke="#7ea895" stroke-width="1"/>
    <rect x="${bx - 132.5}" y="88.5" width="332" height="45" fill="#111113" stroke="#7ea895" stroke-opacity="0.55"/>
    <text x="${bx - 114}" y="116" class="co"><tspan fill="#ededed">decision-log.md</tspan><tspan fill="#5e616a">  ·  </tspan><tspan fill="#7ea895">recalled 0.41 ms</tspan></text>
    ${lbl(N.hub[0] + 18, N.hub[1] + 4, 'index.md')}
    ${lbl(N.a[0] - 14, N.a[1] - 12, 'architecture-overview.md', 'end')}
    ${lbl(N.d[0] + 14, N.d[1] + 20, 'dev-runbook.md')}
    ${lbl(N.f[0] - 14, N.f[1] + 4, 'raw/runs/*.log', 'end')}
    <text x="24" y="44" class="pl">FIG. 01</text><text x="24" y="62" class="pl dim">LOCAL MEMORY FIELD</text>
    <text x="24" y="${H - 22}" class="pl dim">127.0.0.1  /  23 PAGES INDEXED</text>
    <g stroke="#5e616a">${ruler}</g>
  </svg>`;
}

// ---------------------------------------------------------------- page 3 graph plate
function graphPlate() {
  const W = 520, H = 244, cx = 240, cy = 122;
  const C = { hub: '#d4d4d8', pb: '#7ea895', kn: '#8da2b8', raw: '#b89c74' };
  const pol = (a, rad) => [cx + Math.cos((a * Math.PI) / 180) * rad * 1.0, cy + Math.sin((a * Math.PI) / 180) * rad * 0.5];
  const nodes = [{ id: 'hub', t: 'hub', p: [cx, cy], r: 11 }];
  [-148, -28, 92].forEach((a, i) => nodes.push({ id: 'p' + i, t: 'pb', p: pol(a, 92), r: 7, par: 'hub' }));
  [-92, 26, 152, 208].forEach((a, i) => nodes.push({ id: 'k' + i, t: 'kn', p: pol(a, 150), r: 6, par: 'hub' }));
  const raws = [[0, -118], [0, -70], [1, 4], [1, 46], [2, 132], [2, 172], [3, 228], [3, 190], [1, 70]];
  raws.forEach(([k, a], i) => nodes.push({ id: 'r' + i, t: 'raw', p: pol(a, 218), r: 3.5, par: 'k' + k }));
  const byId = Object.fromEntries(nodes.map((x) => [x.id, x]));
  const extra = [['p0', 'k3'], ['p1', 'k1'], ['p2', 'k2'], ['p1', 'k0']];
  const line = (a, b) => { const [x1, y1] = a.p, [x2, y2] = b.p; return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`; };
  const edges = nodes.filter((x) => x.par).map((x) => line(byId[x.par], x)).join('') + extra.map(([a, b]) => line(byId[a], byId[b])).join('');
  const circles = nodes.map((x) => `<circle cx="${x.p[0].toFixed(1)}" cy="${x.p[1].toFixed(1)}" r="${x.r}" fill="${C[x.t]}"${x.t === 'hub' ? '' : ' fill-opacity="0.92"'}/>`).join('');
  const L = (node, dx, dy, t, a = 'start') => `<text x="${(byId[node].p[0] + dx).toFixed(1)}" y="${(byId[node].p[1] + dy).toFixed(1)}" text-anchor="${a}" class="nl sm">${t}</text>`;
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" overflow="visible">
    <circle cx="${cx}" cy="${cy}" r="19" stroke="#d4d4d8" stroke-opacity="0.28"/>
    <g stroke="#ededed" stroke-opacity="0.2" stroke-width="1">${edges}</g>${circles}
    ${L('hub', 24, 4, 'vault')}
    ${L('p1', 12, -8, 'dev-runbook.md')}
    ${L('k2', -12, 18, 'decision-log.md', 'end')}
    ${L('r1', 10, 4, 'raw trace')}
  </svg>`;
}

// ---------------------------------------------------------------- pages
function page1() {
  const tools = ['Claude Code', 'Codex', 'Cursor', 'OpenCode'].map((t) => `<span class="tool">${lg(t, 20)}<span>${t}</span></span>`).join('');
  return `<section class="page">
  ${chrome('01', 'NOSANA GRANTS APPLICATION  /  V0.4.16  /  MIT OPEN SOURCE', { footer: false })}
  <div class="abs" style="left:96px;top:244px;width:900px">
    <div class="kicker"><span class="kl"></span>01 / ONECONTEXT</div>
    <h1 class="hero">One shared local<br>memory for every<br>AI coding agent.</h1>
    <p class="sub" style="width:700px;margin-top:34px">Local-first agent memory, expanding onto Nosana's decentralized GPU marketplace for private, open-weight memory intelligence.</p>
    <div class="install"><span class="ik">INSTALL</span><span class="iv"><span class="ash">$ </span>npm i -g @wecre8agency/onecontext &amp;&amp; onecontext install</span></div>
  </div>
  <div class="abs" style="left:1056px;top:148px">${constellation()}</div>
  <div class="abs" style="left:96px;top:944px;width:1728px;height:1px;background:var(--line)"></div>
  <div class="abs works" style="left:96px;top:976px;width:1728px">
    <div class="row"><span class="meta">WORKS WITH</span>${tools}<span class="mono ash" style="font-size:14px">+ MCP stdio</span></div>
    <span class="mono ash" style="font-size:14px;letter-spacing:.04em">onecontext.wecre8agency.com</span>
  </div>
</section>`;
}

function page2() {
  const bar = (frac, cls) => `<span class="bar ${cls}" style="width:max(3px, ${(frac * 100).toFixed(2)}%)"></span>`;
  const fx = [['Failing npm test suite (~45 KB)', 11281, 129, '98.86%'], ['535-route git diff + build log', 20772, 102, '99.51%'], ['355-record JSON API response', 14885, 140, '99.06%']];
  const rows = fx.map(([t, b, a, p]) => `<div class="fx"><span class="ft">${t}</span><span class="fb"><span class="track ov">${bar(1, 'b')}${bar(a / b, 'a')}</span></span><span class="fn">${n(b)} <span class="ash">-></span> ${n(a)}</span><span class="fp">${p}</span></div>`).join('');
  const flood = (() => { const r = rng(42); let s = ''; for (let i = 0; i < 9; i++) { let x = 0; const y = i * 6; while (x < 560) { const w = 6 + Math.floor(r() * 46); if (x + w > 560) break; s += `<rect x="${x}" y="${y}" width="${w}" height="2" fill="#8e8e96" fill-opacity="${(0.16 + r() * 0.4).toFixed(2)}"/>`; x += w + 4 + Math.floor(r() * 8); } } return s; })();
  const sess = ['Claude Code', 'Codex', 'Cursor'].map((t, i) => `<span class="sess">${lg(t, 18)}<span class="mono ash" style="font-size:11px;letter-spacing:.12em">SESSION ${i + 1}</span><span class="blank"></span></span>${i < 2 ? '<span class="brk"><span></span><i>x</i><span></span></span>' : ''}`).join('');
  return `<section class="page">
  ${chrome('02', '02 / THE CONTEXT TAX')}
  <div class="abs" style="left:96px;top:140px">
    <div class="crit">GRANT CRITERION  /  LONG-TERM POTENTIAL</div>
    <h2 class="h">Fresh sessions start blank.<br>Tool logs flood the prompt.</h2>
  </div>
  <div class="abs" style="left:96px;top:356px;width:700px">
    <div class="prob">
      <div class="pi"><span class="mono">A</span><span class="meta">CROSS-SESSION AMNESIA</span></div>
      <p class="pt">Every new session forgets the project.</p>
      <p class="pb">Switching between Claude Code, Codex and Cursor wipes decisions, runbooks and project rules. Agents re-read the same files every session.</p>
      <div class="sessrow">${sess}</div>
    </div>
    <div class="prob" style="margin-top:44px">
      <div class="pi"><span class="mono">B</span><span class="meta">RAW OUTPUT BLOAT</span></div>
      <p class="pt">One test run can swallow the window.</p>
      <p class="pb">A failing suite, a large git diff or a JSON payload dumps 10K to 20K+ noisy tokens into context, burning spend and degrading reasoning.</p>
      <svg width="560" height="52" viewBox="0 0 560 52" style="display:block;margin-top:26px">${flood}</svg>
    </div>
  </div>
  <div class="abs panel" style="left:880px;top:356px;width:944px;padding:34px 40px 30px">
    <div class="ph"><span class="meta bone">SHIPPED TODAY: THE LOCAL BASELINE</span><span class="meta">APPLE M4  /  <span style="text-transform:none">BENCHMARKS.md</span></span></div>
    <div class="mrow">
      <div class="big">~76%</div>
      <div class="md">
        <p class="mt">less re-read context across 3 fresh sessions</p>
        <div class="pair"><span class="pl2">BEFORE</span><span class="track">${bar(1, 'b')}</span><span class="pv">12,252</span></div>
        <div class="pair"><span class="pl2">AFTER</span><span class="track">${bar(2872 / 12252, 'a')}</span><span class="pv">2,872</span></div>
        <p class="note">Est. tokens. Expected note ranked #1 in 3/3 recalls.</p>
      </div>
    </div>
    <div class="mrow">
      <div class="big">99.2%</div>
      <div class="md">
        <p class="mt">of noisy tool output kept on disk across 3 fixtures</p>
        ${rows}
        <div class="fx tot"><span class="ft">Total</span><span class="fb"></span><span class="fn">46,938 <span class="ash">-></span> 371</span><span class="fp sage">99.21%</span></div>
      </div>
    </div>
    <div class="mrow last">
      <div class="big">0.41<span class="unit">ms</span></div>
      <div class="md"><p class="mt">p50 local SQLite FTS5 lookup</p><p class="note" style="margin-top:8px">0.47 ms p95  ·  23 indexed pages  ·  excludes process startup</p></div>
    </div>
  </div>
  <p class="abs foot" style="left:880px;top:934px">Measured on Apple M4, Node 25.8, ceil(chars / 4). Actual savings vary with log volume and host replacement.</p>
</section>`;
}

function page3() {
  const logos = ['Claude Code', 'Codex', 'Cursor', 'OpenCode'].map((t) => lg(t, 22)).join('');
  const box = (x, w, k, t, b, extra = '') => `<div class="fbx" style="left:${x}px;width:${w}px"><div class="fk">${k}</div>${extra}<div class="ftt">${t}</div><div class="fbd">${b}</div></div>`;
  // boxes: x positions relative to page
  const B = [[96, 372], [560, 360], [1012, 360], [1464, 360]];
  const arrow = (x1, x2, y, label) => `<line x1="${x1}" y1="${y + 0.5}" x2="${x2 - 2}" y2="${y + 0.5}" marker-end="url(#a3)"/><text x="${(x1 + x2) / 2}" y="${y - 10}" text-anchor="middle" class="al">${label}</text>`;
  const Y = 296, BH = 190, mid = Y + 64;
  const flows = arrow(B[0][0] + B[0][1], B[1][0], mid, 'tool output') + arrow(B[1][0] + B[1][1], B[2][0], mid, 'trimmed') + arrow(B[2][0] + B[2][1], B[3][0], mid, 'FTS5 index');
  const rx1 = B[2][0] + 110, rx2 = B[0][0] + 186, ry = Y + BH + 30;
  const ret = `<path d="M${rx1 + 0.5} ${Y + BH}V${ry + 0.5}H${rx2 + 0.5}V${Y + BH + 4}" marker-end="url(#a3)"/><text x="${(rx1 + rx2) / 2}" y="${ry + 22}" text-anchor="middle" class="al">recall before every prompt  /  hooks + MCP stdio</text>`;
  const nx = B[2][0] + 290;
  const down = `<path d="M${nx + 0.5} ${Y + BH}V${598}" stroke="#7ea895" stroke-dasharray="3 4" marker-end="url(#a3s)"/><text x="${nx + 14}" y="${Y + BH + 40}" class="al sg2">opt-in job</text>`;
  return `<section class="page">
  ${chrome('03', '03 / ARCHITECTURE')}
  <div class="abs" style="left:96px;top:140px">
    <div class="crit">GRANT CRITERION  /  INNOVATION</div>
    <h2 class="h">Local core today. Nosana GPU backbone next.</h2>
  </div>
  <div class="abs zl" style="left:96px;top:266px"><span class="sq bone"></span>RUNS 100% LOCALLY TODAY  ·  DETERMINISTIC  ·  ZERO GPU</div>
  ${box(B[0][0], B[0][1], 'AGENTS  /  HOOKS + MCP', 'Claude Code, Codex,<br>Cursor, OpenCode', 'All four read one vault before each prompt.', `<div class="lgs">${logos}</div>`)}
  ${box(B[1][0], B[1][1], '01  /  PostToolUse hook', 'Token Firewall', 'Keeps raw stdout, diffs and JSON on disk with a recovery pointer. Redacts keys, tokens and OTPs before write.')}
  ${box(B[2][0], B[2][1], '02  /  .onecontext/wiki/', 'Markdown Vault', 'Plain, git-friendly playbooks and decisions, indexed by SQLite FTS5, shared by every tool.')}
  ${box(B[3][0], B[3][1], '03  /  127.0.0.1', 'Live Graph + Token Meter', 'Local knowledge graph and onecontext savings: bytes trimmed vs context added.')}
  <svg class="abs" style="left:0;top:0;pointer-events:none" width="1920" height="1080" fill="none" stroke="#8e8e96" stroke-width="1">
    <defs>
      <marker id="a3" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#8e8e96" stroke="none"/></marker>
      <marker id="a3s" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#7ea895" stroke="none"/></marker>
    </defs>
    ${flows}${ret}${down}
  </svg>

  <div class="abs plate" style="left:96px;top:604px;width:800px;height:348px">
    <div class="ph" style="padding:20px 24px 0"><span class="meta bone">FIG. 03  KNOWLEDGE GRAPH  /  V0.4.16</span><span class="meta">127.0.0.1</span></div>
    <div class="abs" style="left:32px;top:58px">${graphPlate()}</div>
    <div class="legend abs" style="left:24px;bottom:20px">
      <span><i style="background:#d4d4d8"></i>Vault hub</span><span><i style="background:#7ea895"></i>Playbook</span><span><i style="background:#8da2b8"></i>Knowledge</span><span><i style="background:#b89c74"></i>Raw context</span>
    </div>
    <div class="meter abs" style="right:24px;top:62px;width:262px">
      <div class="mh"><span>TOKEN METER</span><span class="ash">3 FIXTURES</span></div>
      <div class="mr"><span>Before firewall</span><span>46,938</span></div>
      <div class="mr"><span>After firewall</span><span>371</span></div>
      <div class="mr"><span>Kept on disk</span><span>46,567</span></div>
      <div class="mr tot"><span>Reduction</span><span class="sage">99.21%</span></div>
      <div class="mbar"><span></span></div>
      <div class="mf">tokens = ceil(chars / 4)</div>
    </div>
  </div>

  <div class="abs nz" style="left:980px;top:604px;width:844px;height:348px">
    <div class="zl" style="position:static"><span class="sq sagebg"></span><span class="bone">OPT-IN NOSANA GPU COMPUTE LAYER</span><span class="ash">  ·  PLANNED</span></div>
    <div class="nflow">
      <div class="nb"><div class="fk">LOCAL VAULT</div><div class="nt">Source of truth stays on device</div></div>
      <svg width="44" height="10" viewBox="0 0 44 10"><line x1="0" y1="5.5" x2="40" y2="5.5" stroke="#8e8e96"/><path d="M36 1.5L44 5.5L36 9.5Z" fill="#8e8e96"/></svg>
      <div class="nb hi"><div class="fk sage">NOSANA GPU NODE</div><div class="nt">TEI / vLLM containers, open weights</div></div>
      <svg width="44" height="10" viewBox="0 0 44 10"><line x1="0" y1="5.5" x2="40" y2="5.5" stroke="#8e8e96"/><path d="M36 1.5L44 5.5L36 9.5Z" fill="#8e8e96"/></svg>
      <div class="nb"><div class="fk">BACK TO MARKDOWN</div><div class="nt">Vectors, playbooks, log digests</div></div>
    </div>
    <div class="prin">
      <div><span class="mono">01</span>Open-weight models only: raw code never enters closed API silos.</div>
      <div><span class="mono">02</span>Secrets redacted locally before any job leaves the machine.</div>
      <div><span class="mono">03</span>Opt-in per vault. The local core never requires a GPU.</div>
    </div>
  </div>
</section>`;
}

function page4() {
  const W = [
    ['W1', 'Embeddings + hybrid retrieval', 'Embedding containers on Nosana GPUs powering dense + FTS5 hybrid recall across repos.', 'TEI  ·  BGE-M3  ·  Qwen3-Embedding  ·  Nomic Embed Code'],
    ['W2', 'Async session distillation', 'Open-weight coding models turn raw traces, diffs and transcripts into deduplicated playbooks with exact file citations.', 'vLLM  ·  open-weight 7B-32B'],
    ['W3', 'GPU Token Firewall summarizer', 'Fast small-model digests of multi-MB CI logs, build failures and JSON dumps. Full logs stay on local disk.', 'vLLM  ·  small open-weight models'],
    ['W4', 'Public recall + efficiency benchmarks', 'Reproducible multi-repo benchmarks executed on Nosana GPU nodes and published openly.', 'precision@k  ·  token reduction  ·  latency'],
  ].map(([k, t, b, tag]) => `<div class="wk"><div class="wkh"><span class="mono bone">${k}</span><span class="meta">NOSANA GPU JOB</span></div><div class="wt">${t}</div><div class="wb">${b}</div><div class="wtag">${tag}</div></div>`).join('');
  const M = [
    ['M0', 'SHIPPED  ·  V0.4.16', 'Local core, live on npm', 'MIT CLI, MCP + hooks, Token Firewall, Token Meter, live graph. 75 passing tests.', true],
    ['M1', 'WEEKS 1-4', 'Nosana embedding pipeline', 'Container pipeline, open-weight embedding jobs (TEI / vLLM), hybrid FTS5 + vector recall.'],
    ['M2', 'WEEKS 5-8', 'Distillation + GPU summarizer', 'Async session-end playbook distillation and the GPU Token Firewall summarizer on Nosana.'],
    ['M3', 'WEEKS 9-12', 'Public benchmarks + paid sync', 'Nosana benchmark suite. Opt-in Pro + Team encrypted sync driving recurring GPU demand.'],
  ].map(([k, w, t, b, done]) => `<div class="ms"><span class="mk2${done ? ' done' : ''}"></span><div class="msh"><span class="mono ${done ? 'sage' : 'bone'}">${k}</span><span class="meta${done ? ' sage' : ''}">${w}</span></div><div class="mst">${t}</div><div class="msb">${b}</div></div>`).join('');
  return `<section class="page">
  ${chrome('04', '04 / NOSANA GPU INTEGRATION')}
  <div class="abs" style="left:96px;top:140px">
    <div class="crit">GRANT CRITERION  /  DEPTH OF NOSANA PLATFORM USAGE</div>
    <h2 class="h">Four Nosana GPU workloads. Milestone-based delivery.</h2>
  </div>
  <div class="abs zl" style="left:96px;top:266px"><span class="sq bone"></span>CONTAINERIZED OPEN-WEIGHT JOBS  ·  TEI / VLLM  ·  7B-32B</div>
  <div class="abs wks" style="left:96px;top:300px;width:1728px">${W}</div>
  <div class="abs zl" style="left:96px;top:614px"><span class="sq bone"></span>MILESTONE PLAN  ·  ALIGNED TO MILESTONE-BASED GRANT RELEASE</div>
  <div class="abs" style="left:96px;top:662px;width:1728px;height:1px;background:#2c2c32"></div>
  <div class="abs mss" style="left:96px;top:656px;width:1728px">${M}</div>
  <div class="abs biz" style="left:96px;top:878px;width:1728px">
    <span class="meta bone">MODEL</span>
    <span><b>Local core</b> $0 / MIT <em class="tagl live">LIVE</em></span>
    <span><b>Pro</b> $9 / mo <em class="tagl">WAITLIST</em></span>
    <span><b>Team</b> $20 / seat / mo <em class="tagl">WAITLIST</em></span>
    <span class="ash">Paid sync tiers fund recurring Nosana GPU jobs.</span>
  </div>
</section>`;
}

function page5(P) {
  const S = [
    ['v0.4.16', 'Live on npm', '@wecre8agency/onecontext', true],
    ['75 pass', '0 failing, 1 skipped', 'node --test  ·  76 tests'],
    ['4 + MCP', 'AI harnesses', 'Claude Code, Codex, Cursor, OpenCode'],
    ['Dec 2026', 'Start: immediate', 'within 1 week of approval'],
  ].map(([v, l, s, hi]) => `<div class="st"><div class="sv">${v}</div><div class="sl">${hi ? '<span class="sq sagebg"></span>' : ''}${l}</div><div class="ss">${s}</div></div>`).join('');
  const person = (img, name, role, bio, handle) => `<div class="pp"><img src="${img}" alt=""><div class="pd"><div class="meta">CO-CREATOR</div><div class="pn">${name}</div><div class="pr">${role}</div><p class="pbio">${bio}</p><div class="ph2">${handle}</div></div></div>`;
  const links = [['Website', 'onecontext.wecre8agency.com'], ['Docs', 'onecontext.wecre8agency.com/docs/'], ['Package', 'npmjs.com/package/@wecre8agency/onecontext'],
    ['Demo trailer  ·  45 s 1080p', 'onecontext.wecre8agency.com/launch/onecontext-launch-1080p.mp4'], ['GitHub', 'github.com/wecre8agency/onecontext'], ['Contact', 'swayamsharma7021@gmail.com  /  hello@wecre8agency.com']]
    .map(([k, v]) => `<div class="lk"><div class="meta">${k}</div><div class="lv">${v}</div></div>`).join('');
  return `<section class="page">
  ${chrome('05', '05 / SHIPPED TODAY & TEAM')}
  <div class="abs" style="left:96px;top:140px">
    <div class="crit">GRANT CRITERION  /  TEAM CAPABILITY</div>
    <h2 class="h">Built in public. Live on npm. Ready to scale.</h2>
  </div>
  <div class="abs sts" style="left:96px;top:262px;width:1728px">${S}</div>
  <div class="abs zl" style="left:96px;top:444px"><span class="sq bone"></span>CO-BUILDERS  ·  WECRE8AGENCY  ·  READY TO START WITHIN 1 WEEK</div>
  <div class="abs pps" style="left:96px;top:480px;width:1728px">
    ${person(P.swayam, 'Swayam Sharma', 'Product architecture, AI agent workflows + UX systems', 'Builds production AI agent workflows and developer tooling. Leads OneContext product design, hook and skill orchestration, knowledge graph UX and ecosystem integrations.', 'swayamsharma7021@gmail.com')}
    ${person(P.shreyash, 'Shreyash Singh', 'Core systems engineering, CLI + storage runtime', 'Leads the Node.js core runtime, SQLite FTS5 indexing, MCP stdio server, Token Firewall, Token Meter telemetry and the test suite.', 'github.com/ShreyashSingh1')}
  </div>
  <div class="abs lks" style="left:96px;top:776px;width:1728px">${links}</div>
</section>`;
}

// ---------------------------------------------------------------- css
const CSS = `
@font-face{font-family:'Geist';src:url(data:font/woff2;base64,${FONT_SANS}) format('woff2');font-weight:100 900;font-display:block}
@font-face{font-family:'Geist Mono';src:url(data:font/woff2;base64,${FONT_MONO}) format('woff2');font-weight:100 900;font-display:block}
@page{size:16in 9in;margin:0}
:root{--bg:#0a0a0b;--panel:#111113;--line:#232327;--line2:#2c2c32;--bone:#ededed;--ash:#8e8e96;--dim:#5e616a;--sage:#7ea895}
*,*::before,*::after{box-sizing:border-box;border-radius:0!important;margin:0;padding:0}
html,body{background:var(--bg)}
body{font-family:'Geist',sans-serif;color:var(--bone);-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision;font-feature-settings:'liga' 0,'calt' 0}
.page{width:1920px;height:1080px;position:relative;overflow:hidden;background:var(--bg);break-after:page;page-break-after:always}
.page:last-child{break-after:auto;page-break-after:auto}
.abs{position:absolute}
.mono{font-family:'Geist Mono',monospace}
.ash{color:var(--ash)}.bone{color:var(--bone)}.sage{color:var(--sage)!important}
.sagebg{background:var(--sage)!important}
.lg,.mk{display:inline-block;flex-shrink:0;color:var(--bone)}
.lg svg,.mk svg{width:100%;height:100%;display:block}
.topbar{position:absolute;left:96px;right:96px;top:50px;height:28px;display:flex;align-items:center;justify-content:space-between}
.brand{display:flex;align-items:center;gap:13px;font:500 14px/1 'Geist';letter-spacing:.22em}
.meta{font:400 12px/1 'Geist Mono';letter-spacing:.16em;text-transform:uppercase;color:var(--ash);white-space:pre}
.footer{position:absolute;left:96px;right:96px;top:1022px;display:flex;justify-content:space-between}
.kicker{display:flex;align-items:center;gap:14px;font:400 12px/1 'Geist Mono';letter-spacing:.18em;color:var(--ash)}
.kl{width:32px;height:1px;background:var(--ash)}
.hero{margin-top:30px;font-weight:300;font-size:86px;line-height:1.0;letter-spacing:-.04em}
.sub{font-weight:300;font-size:23px;line-height:1.48;color:var(--ash);letter-spacing:-.005em}
.install{display:inline-flex;align-items:stretch;margin-top:46px;border:1px solid var(--line2);background:var(--panel)}
.ik{display:flex;align-items:center;padding:0 18px;font:400 11px/1 'Geist Mono';letter-spacing:.18em;color:var(--ash);border-right:1px solid var(--line2)}
.iv{padding:19px 24px;font:400 16px/1 'Geist Mono';letter-spacing:-.005em}
.works{display:flex;justify-content:space-between;align-items:center}
.works .row{display:flex;align-items:center;gap:34px}
.tool{display:flex;align-items:center;gap:10px;font-size:15px;color:var(--bone)}
.nl{font:400 11px 'Geist Mono';fill:#8e8e96;letter-spacing:.02em;paint-order:stroke;stroke:#0a0a0b;stroke-width:5px;stroke-linejoin:miter}
.nl.sm{font-size:10.5px;stroke:#111113}
.co{font:400 13px 'Geist Mono';letter-spacing:.01em}
.pl{font:400 10.5px 'Geist Mono';fill:#ededed;letter-spacing:.16em}
.pl.dim{fill:#8e8e96}
.crit{font:400 11.5px/1 'Geist Mono';letter-spacing:.18em;color:var(--dim);margin-bottom:18px;white-space:pre}
.h{font-weight:300;font-size:56px;line-height:1.07;letter-spacing:-.032em}
.prob{border-top:1px solid var(--line2);padding-top:26px}
.pi{display:flex;align-items:center;gap:14px}
.pi .mono{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border:1px solid var(--line2);font-size:11px;color:var(--bone)}
.pt{margin-top:20px;font-size:27px;font-weight:400;letter-spacing:-.018em}
.pb{margin-top:12px;font-size:17px;line-height:1.55;color:var(--ash);width:610px;font-weight:350}
.sessrow{display:flex;align-items:center;margin-top:26px}
.sess{display:flex;align-items:center;gap:10px;padding:10px 14px;border:1px solid var(--line)}
.blank{width:26px;height:10px;border:1px dashed var(--line2)}
.brk{display:flex;align-items:center;gap:6px;width:44px;justify-content:center}
.brk span{width:12px;height:1px;background:var(--line2)}
.brk i{font:400 11px/1 'Geist Mono';font-style:normal;color:var(--dim)}
.panel{background:var(--panel);border:1px solid var(--line)}
.ph{display:flex;justify-content:space-between;align-items:center}
.mrow{display:grid;grid-template-columns:212px 1fr;gap:24px;padding:26px 0;border-bottom:1px solid var(--line)}
.mrow.last{border-bottom:0;padding-bottom:4px}
.big{font:300 54px/1 'Geist';letter-spacing:-.04em;color:var(--bone)}
.big .unit{font:400 18px/1 'Geist Mono';letter-spacing:0;color:var(--ash);margin-left:6px}
.mt{font-size:18px;color:var(--bone);font-weight:400;margin-top:4px;letter-spacing:-.005em}
.note{margin-top:12px;font:400 12.5px/1.4 'Geist Mono';color:var(--ash)}
.pair{display:grid;grid-template-columns:64px 1fr 72px;align-items:center;gap:14px;margin-top:12px}
.pl2{font:400 10.5px/1 'Geist Mono';letter-spacing:.16em;color:var(--ash)}
.pv{font:400 14px/1 'Geist Mono';text-align:right}
.track{display:block;height:6px;background:#17171a;position:relative}
.bar{display:block;height:6px}
.bar.b{background:#55555c}.bar.a{background:var(--sage)}
.fx{display:grid;grid-template-columns:236px 1fr 138px 60px;align-items:center;gap:16px;margin-top:13px;font-size:14.5px}
.fx .ft{color:var(--ash);white-space:nowrap}
.fx .fb{display:flex;flex-direction:column;gap:3px}
.fx .fb .track{height:5px}.fx .fb .bar{height:5px}.track.ov .bar{position:absolute;left:0;top:0}
.fx .fn{font:400 13.5px/1 'Geist Mono';text-align:right;white-space:nowrap}
.fx .fp{font:400 13.5px/1 'Geist Mono';text-align:right;color:var(--bone)}
.fx.tot{padding-top:12px;border-top:1px solid var(--line)}
.fx.tot .ft{color:var(--bone)}
.foot{font:400 12px/1.4 'Geist Mono';color:var(--dim);letter-spacing:.01em}
.zl{display:flex;align-items:center;gap:12px;font:400 12px/1 'Geist Mono';letter-spacing:.16em;color:var(--bone);white-space:pre}
.sq{display:inline-block;width:8px;height:8px;background:var(--bone);flex-shrink:0}
.sq.bone{background:var(--bone)}
.fbx{position:absolute;top:296px;height:190px;border:1px solid var(--line2);background:var(--panel);padding:22px 24px}
.fk{font:400 11px/1 'Geist Mono';letter-spacing:.14em;color:var(--ash);text-transform:none;white-space:nowrap}
.ftt{margin-top:18px;font-size:23px;line-height:1.15;letter-spacing:-.02em}
.fbd{margin-top:10px;font-size:14.5px;line-height:1.5;color:var(--ash);font-weight:350}
.lgs{display:flex;gap:16px;margin-top:16px}
.fbx .lgs + .ftt{margin-top:14px;font-size:20px}
.al{font:400 11px 'Geist Mono';fill:#8e8e96;letter-spacing:.03em;stroke:none}
.al.sg2{fill:#7ea895}
.plate{border:1px solid var(--line);background:var(--panel)}
.legend{display:flex;gap:22px;font:400 11px/1 'Geist Mono';color:var(--ash);letter-spacing:.04em}
.legend span{display:flex;align-items:center;gap:8px}
.legend i{width:9px;height:9px;display:inline-block;border-radius:50%!important}
.meter{border:1px solid var(--line2);background:#0d0d0f;padding:16px 18px}
.mh{display:flex;justify-content:space-between;font:400 10.5px/1 'Geist Mono';letter-spacing:.16em;margin-bottom:12px}
.mr{display:flex;justify-content:space-between;font:400 12.5px/1 'Geist Mono';padding:9px 0;border-top:1px solid var(--line);color:var(--ash)}
.mr span:last-child{color:var(--bone)}
.mr.tot{color:var(--bone)}
.mbar{height:5px;background:#55555c;margin-top:6px;position:relative}
.mbar span{position:absolute;left:0;top:0;height:5px;width:2px;background:var(--sage)}
.mf{margin-top:12px;font:400 10.5px/1 'Geist Mono';color:var(--dim);letter-spacing:.04em}
.nz{border:1px dashed #3a3c42;padding:22px 28px}
.nflow{display:flex;align-items:center;gap:12px;margin-top:36px}
.nb{flex:1;border:1px solid var(--line2);padding:16px 16px;background:var(--panel);height:92px}
.nb.hi{border-color:rgba(126,168,149,.55)}
.nt{margin-top:12px;font-size:15px;line-height:1.35;color:var(--bone)}
.prin{margin-top:40px;display:flex;flex-direction:column;gap:18px}
.prin div{display:flex;gap:16px;font-size:15.5px;color:var(--ash);font-weight:350}
.prin .mono{font-size:11px;color:var(--dim);padding-top:4px;letter-spacing:.1em}
.wks{display:grid;grid-template-columns:repeat(4,1fr);gap:20px}
.wk{border:1px solid var(--line2);background:var(--panel);padding:24px 26px;height:258px;position:relative}
.wkh{display:flex;justify-content:space-between;align-items:center}
.wkh .mono{font-size:13px;letter-spacing:.08em}
.wt{margin-top:22px;font-size:22px;line-height:1.2;letter-spacing:-.018em}
.wb{margin-top:12px;font-size:15px;line-height:1.5;color:var(--ash);font-weight:350}
.wtag{position:absolute;left:26px;right:26px;bottom:22px;padding-top:14px;border-top:1px solid var(--line);font:400 11px/1.5 'Geist Mono';color:var(--bone);letter-spacing:.02em}
.mss{display:grid;grid-template-columns:repeat(4,1fr);gap:20px}
.ms{position:relative;padding-top:34px;padding-right:24px}
.mk2{position:absolute;left:0;top:0;width:13px;height:13px;border:1px solid var(--ash);background:var(--bg)}
.mk2.done{background:var(--sage);border-color:var(--sage)}
.msh{display:flex;gap:14px;align-items:center}
.msh .mono{font-size:13px;letter-spacing:.08em}
.mst{margin-top:16px;font-size:21px;letter-spacing:-.016em}
.msb{margin-top:10px;font-size:15px;line-height:1.5;color:var(--ash);font-weight:350}
.biz{display:flex;align-items:center;gap:40px;padding:18px 24px;border:1px solid var(--line);background:var(--panel);font:400 13.5px/1 'Geist Mono';color:var(--ash)}
.biz b{font-weight:400;color:var(--bone);margin-right:8px}
.biz .ash:last-child{margin-left:auto;font-family:'Geist';font-size:15px}
.tagl{font-style:normal;font-size:10px;letter-spacing:.16em;border:1px solid var(--line2);padding:4px 7px;margin-left:10px;color:var(--ash);position:relative;top:-1px}
.tagl.live{color:var(--sage);border-color:rgba(126,168,149,.55)}
.sts{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--line);background:var(--panel)}
.st{padding:26px 30px 24px;border-left:1px solid var(--line)}
.st:first-child{border-left:0}
.sv{font:300 40px/1 'Geist Mono';letter-spacing:-.04em}
.sl{margin-top:18px;display:flex;align-items:center;gap:10px;font-size:16px;color:var(--bone)}
.ss{margin-top:8px;font:400 12px/1.3 'Geist Mono';color:var(--ash)}
.pps{display:grid;grid-template-columns:1fr 1fr;gap:48px}
.pp{display:flex;gap:34px;border-top:1px solid var(--line2);padding-top:28px}
.pp img{width:216px;height:216px;object-fit:cover;object-position:center 20%;border:1px solid var(--line2);display:block;flex-shrink:0}
.pd{padding-top:2px}
.pn{margin-top:16px;font-size:32px;letter-spacing:-.025em;font-weight:400}
.pr{margin-top:10px;font-size:15.5px;color:var(--bone);font-weight:350}
.pbio{margin-top:14px;font-size:15px;line-height:1.55;color:var(--ash);font-weight:350;max-width:560px}
.ph2{margin-top:14px;font:400 12.5px/1 'Geist Mono';color:var(--ash)}
.lks{display:grid;grid-template-columns:600px 470px 1fr;border:1px solid var(--line);background:var(--panel)}
.lk{padding:22px 26px;border-left:1px solid var(--line);border-top:1px solid var(--line)}
.lk:nth-child(3n+1){border-left:0}
.lk:nth-child(-n+3){border-top:0}
.lv{margin-top:12px;font:400 14px/1.3 'Geist Mono';color:var(--bone);letter-spacing:-.005em}
`;

// ---------------------------------------------------------------- build
const { chromium } = loadPlaywright();
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const problems = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`console.${m.type()}: ${m.text()}`); });
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('requestfailed', (r) => problems.push(`requestfailed: ${r.url().slice(0, 80)}`));

// 1. Pre-convert portraits to true grayscale JPEGs (R=G=B), crop to matched face scale, tone-match.
await page.setContent('<!doctype html><html><body></body></html>');
const portrait = async (file, crop, target) => page.evaluate(async ({ src, crop, target }) => {
  const img = new Image(); img.src = src; await img.decode();
  const S = 640; const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
  g.drawImage(img, crop[0], crop[1], crop[2], crop[2], 0, 0, S, S);
  const d = g.getImageData(0, 0, S, S); const px = d.data; const L = new Float32Array(S * S);
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const enc = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  for (let i = 0; i < S * S; i++) L[i] = enc(0.2126 * lin(px[i * 4]) + 0.7152 * lin(px[i * 4 + 1]) + 0.0722 * lin(px[i * 4 + 2]));
  const sorted = Float32Array.from(L).sort();
  const lo = sorted[Math.floor(sorted.length * 0.005)], hi = sorted[Math.floor(sorted.length * 0.995)];
  const norm = (v) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  let mean = 0; for (let i = 0; i < L.length; i++) mean += norm(L[i]); mean /= L.length;
  const gamma = Math.log(target) / Math.log(mean);
  const curve = (v) => { v = Math.pow(v, gamma); const k = 1.08; v = 0.5 + (v - 0.5) * k; return 0.035 + Math.min(1, Math.max(0, v)) * 0.925; };
  for (let i = 0; i < L.length; i++) { const x = (i % S) / S - 0.5, y = Math.floor(i / S) / S - 0.42; const dd = Math.hypot(x, y); const t = Math.min(1, Math.max(0, (dd - 0.3) / 0.42)); const vig = 1 - 0.3 * t * t * (3 - 2 * t); const v = Math.round(curve(norm(L[i])) * vig * 255); px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = v; px[i * 4 + 3] = 255; }
  g.putImageData(d, 0, 0);
  return c.toDataURL('image/jpeg', 0.9);
}, { src: 'data:image/png;base64,' + b64(file), crop, target });
const P = {
  swayam: await portrait(path.join(HERE, 'assets', 'swayam.png'), [140, 34, 470], 0.34),
  shreyash: await portrait(path.join(HERE, 'assets', 'shreyash.png'), [96, 46, 610], 0.34),
};
for (const [k, v] of Object.entries(P)) fs.writeFileSync(path.join(HERE, 'assets', `${k}-bw.jpg`), Buffer.from(v.split(',')[1], 'base64'));

// 2. Compose and load deck.
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>OneContext · Nosana Grants Deck</title><style>${CSS}</style></head><body>${page1()}${page2()}${page3()}${page4()}${page5(P)}</body></html>`;
fs.writeFileSync(path.join(HERE, 'deck.html'), html.replace(/data:image\/jpeg;base64,[A-Za-z0-9+/=]+/g, (m) => (m === P.swayam ? 'assets/swayam-bw.jpg' : 'assets/shreyash-bw.jpg')));
await page.setContent(html, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);

// 3. QC: fonts, dashes, bounds, overflow.
const qc = await page.evaluate(() => {
  const out = { fonts: [], errors: [], warnings: [] };
  document.fonts.forEach((f) => out.fonts.push(`${f.family} ${f.weight} ${f.status}`));
  if (!document.fonts.check("300 56px 'Geist'") || !document.fonts.check("400 12px 'Geist Mono'")) out.errors.push('Geist fonts not available');
  const text = document.body.innerText + [...document.querySelectorAll('svg text')].map((t) => t.textContent).join(' ');
  for (const ch of ['—', '–', '→', '≈']) if (text.includes(ch)) out.errors.push(`forbidden glyph U+${ch.codePointAt(0).toString(16)}`);
  if (/filmmaker/i.test(text)) out.errors.push('forbidden word: filmmaker');
  document.querySelectorAll('.page').forEach((pg, i) => {
    const pr = pg.getBoundingClientRect();
    pg.querySelectorAll('*').forEach((el) => {
      if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') return;
      const r = el.getBoundingClientRect(); if (!r.width || !r.height) return;
      const safe = el.matches('.page > svg') ? 0 : 40;
      if (r.left < pr.left + safe - 0.5 || r.right > pr.right - safe + 0.5 || r.top < pr.top + safe - 0.5 || r.bottom > pr.bottom - safe + 0.5)
        out.warnings.push(`p${i + 1} out of safe area: <${el.tagName.toLowerCase()} class="${el.className.baseVal ?? el.className}"> ${Math.round(r.left - pr.left)},${Math.round(r.top - pr.top)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      if (el.children.length === 0 && el.textContent.trim() && (el.scrollWidth > el.clientWidth + 1) && getComputedStyle(el).display !== 'inline')
        out.warnings.push(`p${i + 1} text overflow: "${el.textContent.trim().slice(0, 40)}"`);
    });
  });
  return out;
});
console.log('fonts:', [...new Set(qc.fonts)].join(' | '));
qc.warnings.forEach((w) => console.log('warn:', w));
if (qc.errors.length) throw new Error('QC failed: ' + qc.errors.join('; '));

// 4. PNG previews (2x).
const pages = await page.$$('section.page');
for (let i = 0; i < pages.length; i++) await pages[i].screenshot({ path: path.join(PREVIEWS, `page-${i + 1}.png`) });

// 5. Vector PDF: 1920x1080 CSS px laid out onto 16in x 9in (scale 0.8).
await page.pdf({ path: OUT_PDF, width: '16in', height: '9in', printBackground: true, scale: 0.8, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
await browser.close();
fs.copyFileSync(OUT_PDF, OUT_PDF_COPY);
if (problems.length) { problems.forEach((p) => console.log('problem:', p)); throw new Error('console/page errors during render'); }

// 6. Verify PDF.
const size = fs.statSync(OUT_PDF).size;
let info = '';
try { info = execFileSync('pdfinfo', [OUT_PDF], { encoding: 'utf8' }); } catch { info = ''; }
const pagesN = Number((info.match(/Pages:\s+(\d+)/) || [])[1] || NaN);
const psize = (info.match(/Page size:\s+(.+)/) || [])[1] || '?';
let fontsPdf = '';
try { fontsPdf = execFileSync('pdffonts', [OUT_PDF], { encoding: 'utf8' }); } catch {}
let textLen = -1;
try { textLen = execFileSync('pdftotext', [OUT_PDF, '-'], { encoding: 'utf8' }).replace(/\s+/g, '').length; } catch {}
console.log(`pdf: ${path.relative(ROOT, OUT_PDF)}  ${(size / 1024).toFixed(0)} KB  pages=${pagesN}  size=${psize}  text-chars=${textLen}`);
console.log(fontsPdf.trim());
if (pagesN !== 5) throw new Error(`expected 5 pages, got ${pagesN}`);
if (size > 5 * 1024 * 1024) throw new Error('PDF exceeds 5 MB');
if (textLen === 0) throw new Error('PDF has no selectable text');
console.log('ok');
