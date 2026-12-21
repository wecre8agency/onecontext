import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { escapeXml, parseCardParams, tokenCount, ORIGIN, ledger as ledgerRows } from './_lib/card.mjs';

// Static instances of the project's Latin Geist fonts. No host font discovery.
const fontFiles = ['Geist-Light.ttf', 'Geist-Regular.ttf', 'GeistMono-Medium.ttf']
  .map(file => fileURLToPath(new URL(`./_lib/fonts/${file}`, import.meta.url)));
const options = { font: { fontFiles, loadSystemFonts: false } };
const logo = 'M 82 10 L 64 10 C 47 10, 38 15, 36 24 C 34 29, 28 31, 19 31 Q 16 31 16 34 L 16 42.5 Q 16 45.5 19 45.5 L 36 45.5 L 36 74 L 19 74 Q 16 74 16 77 L 16 87 Q 16 90 19 90 L 82 90 Q 85 90 85 87 L 85 77 Q 85 74 82 74 L 65 74 C 57 74, 53 69, 53 60 L 53 40 C 53 31, 57 26, 65 26 L 82 26 Q 85 26 85 23 L 85 13 Q 85 10 82 10 Z';
const themes = {
  dark: { bg: '#0a0a0b', ink: '#ececef', secondary: '#b9bbc2', ash: '#9a9da6', faint: '#6e717b', sage: '#7ea895', node: '#7ea895', edge: .14, line: '#ffffff', opacity: .1, panel: '#111113' },
  light: { bg: '#f6f6f4', ink: '#111113', secondary: '#2e3036', ash: '#61646d', faint: '#6e717b', sage: '#2f634f', node: '#4a7562', edge: .16, line: '#111113', opacity: .13, panel: '#fcfcfa' },
};
const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675">${body}</svg>`;
const mark = (x, y, scale, color) => `<path transform="translate(${x} ${y}) scale(${scale})" fill="${color}" d="${logo}"/>`;
const mono = (x, y, size, spacing, color, value, anchor = 'start') =>
  `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Geist Mono" font-weight="500" font-size="${size}" letter-spacing="${spacing}" fill="${color}">${escapeXml(value)}</text>`;
const sans = (x, y, size, color, value, weight = 400, spacing = -.2) =>
  `<text x="${x}" y="${y}" font-family="Geist" font-weight="${weight}" font-size="${size}" letter-spacing="${spacing}" fill="${color}">${escapeXml(value)}</text>`;

// Measure the actual outlines so the longest allowed counters still fit beside the usage panel.
function width(value, weight = 400, tracking = 0) {
  const text = sans(0, 100, 100, '#000', value, weight, tracking);
  return new Resvg(svg(text), options).getBBox().width / 100;
}

// Ambient ledger dot field behind the right half, fading toward the text column (shScene's grid).
function ledger(c) {
  let art = '';
  for (let x = 668; x <= 1136; x += 28) {
    const alpha = (c.opacity === .1 ? .06 : .08) * Math.min(1, (x - 640) / 360);
    for (let y = 136; y <= 528; y += 28) art += `<rect x="${x}" y="${y}" width="1" height="1" fill="${c.ink}" opacity="${alpha}"/>`;
  }
  return art;
}
const grids = { dark: ledger(themes.dark), light: ledger(themes.light) };

// The settled frame of the app card's USAGE & SAVINGS ledger (shDraw): real totals, agent names and vault counts only.
const LP = { X: 744, Y: 136, W: 392, H: 396 };
// Geist Mono advances 0.6em; the big figure shrinks to its cell like the app's measured shNum.
const bigSize = value => Math.min(36, Math.floor((LP.W / 2 - 40) / (value.length * .6 * 1.02)));
function usagePanel(card, c) {
  const { X, Y, W, H } = LP, cw = W / 2, r1 = Y + 44, r2 = Y + 150, r3 = Y + 340, L = ledgerRows(card);
  let art = `<rect x="${X + .5}" y="${Y + .5}" width="${W - 1}" height="${H - 1}" fill="${c.panel}" stroke="${c.line}" stroke-opacity="${2 * c.opacity}"/>
    <path d="M${X} ${r1 + .5}h${W}M${X} ${r2 + .5}h${W}M${X} ${r3 + .5}h${W}M${X + cw + .5} ${r1}V${r2}" stroke="${c.line}" opacity="${c.opacity}"/>
    <rect x="${X + 20}" y="${Y + 19}" width="6" height="6" fill="${c.sage}"/>
    ${mono(X + 34, Y + 27, 11, 2, c.secondary, 'USAGE & SAVINGS')}
    ${mono(X + 20, r1 + 26, 10, 1.8, c.faint, L.savedLabel || 'SAVED')}${mono(X + cw + 20, r1 + 26, 10, 1.8, c.faint, L.usedLabel)}
    ${mono(X + 20, r1 + 70, bigSize(L.saved), -.5, c.sage, L.saved)}${mono(X + cw + 20, r1 + 70, bigSize(L.used), -.5, c.ink, L.used)}
    ${mono(X + 20, r1 + 94, 12, .4, c.ash, L.savedSub)}${mono(X + cw + 20, r1 + 94, 12, .4, c.ash, L.usedSub)}
    ${mono(X + 20, r2 + 26, 10, 1.8, c.faint, L.title)}`;
  if (L.rows.length) {
    L.rows.forEach((r, i) => {
      const y = r2 + 40 + i * 40;
      art += sans(X + 20, y + 14, 15, c.ink, r.label, 500, -.1) + mono(X + W - 20, y + 14, 13, .4, c.ink, r.val, 'end');
      if (r.share !== null && r.share !== undefined) art += mono(X + W - 28 - r.val.length * 13 * .6, y + 14, 12, .4, c.faint, r.share + '%', 'end');
      if (r.bar) art += `<rect x="${X + 20}" y="${y + 22}" width="${W - 40}" height="4" rx="2" fill="${c.line}" opacity="${c.opacity}"/>
        <rect x="${X + 20}" y="${y + 22}" width="${Math.max(4, Math.round((W - 40) * r.f * 100) / 100)}" height="4" rx="2" fill="${r.sage ? c.sage : c.secondary}"/>`;
    });
    if (L.more) art += mono(X + 20, r2 + 40 + L.rows.length * 40 + 12, 12, .4, c.faint, `+ ${L.more} more`);
  } else {
    art += mono(X + 20, r2 + 60, 12, .4, c.faint, 'Agent usage appears after') + mono(X + 20, r2 + 80, 12, .4, c.faint, 'your first logged session.');
  }
  const counts = L.counts || 'Teach once, recalled everywhere', one = counts.length <= 30;
  art += mono(X + 20, one ? r3 + 33 : r3 + 22, 10, 1.8, c.faint, 'MEMORY VAULT');
  art += one ? mono(X + W - 20, r3 + 33, 13, .4, L.counts ? c.ink : c.faint, counts, 'end') : mono(X + 20, r3 + 44, 13, .4, L.counts ? c.ink : c.faint, counts);
  return art;
}

function pills(card, c) {
  const labels = card.starter ? ['Token Firewall armed', '100% local', 'Keep saving'] : [
    card.p === undefined ? 'Token Firewall' : `${card.p}% less noise`,
    `${card.n.toLocaleString('en-US')} log${card.n === 1 ? '' : 's'} trimmed`, '100% local',
  ];
  let x = 64;
  return labels.map((label, i) => {
    const lead = i === 0 ? 14 : 0, w = Math.round(label.length * 9.4 + 28 + lead);
    const pill = `<rect x="${x + .5}" y="336.5" width="${w - 1}" height="33" fill="none"
      stroke="${i ? c.line : c.sage}" stroke-opacity="${i ? 2 * c.opacity : .55}"/>
      ${i ? '' : `<rect x="${x + 14}" y="350" width="6" height="6" fill="${c.sage}"/>`}
      ${mono(x + 14 + lead, 358, 15, .4, i ? c.secondary : c.ink, label)}`;
    x += w + 10;
    return pill;
  }).join('');
}

function comparison(card, c) {
  const before = tokenCount(card.b), after = tokenCount(card.a);
  const track = `<rect x="64" y="574" width="1072" height="6" fill="${c.ash}" opacity=".42"/>`;
  if (!before || !card.a) {
    return track + mono(64, 562, 13, .8, c.ash, card.starter ? 'Waiting for the first large tool output' : 'Token comparison unavailable');
  }
  return `${track}
    <rect x="64" y="574" width="${Math.max(4, 1072 * Math.min(1, after / before))}" height="6" fill="${c.sage}"/>
    ${mono(64, 562, 13, .8, c.sage, 'With OneContext')}
    ${mono(64 + 16 * 8.6, 562, 13, .8, c.ink, `(${card.a})`)}
    ${mono(1136 - (card.b.length + 3) * 8.6, 562, 13, .8, c.ash, 'Without OneContext', 'end')}
    ${mono(1136, 562, 13, .8, c.secondary, `(${card.b})`, 'end')}`;
}

export function cardSvg(card) {
  const c = themes[card.theme], tag = `TOKEN METER · ${card.range}`;
  const hero = card.starter ? 'Armed' : card.t, label = card.starter ? 'and watching' : 'tokens saved';
  const em = width(hero, 300, -3.5), size = Math.min(168, Math.floor(395 / em));
  const messageSize = Math.min(28, Math.floor(630 / Math.max(...card.lines.map(line => width(line)))));
  return svg(`
    <rect width="1200" height="675" fill="${c.bg}"/>
    ${grids[card.theme]}
    ${usagePanel(card, c)}
    ${mark(64, 52, .28, c.ink)}
    ${mono(104, 71, 15, 3.2, c.ink, 'ONECONTEXT')}
    <rect x="${Math.round(1136 - tag.length * 10.2 - 18)}" y="62" width="6" height="6" fill="${c.sage}"/>
    ${mono(1136, 71, 13, 2.4, c.ash, tag, 'end')}
    <path d="M64 108.5h1072M64 606.5h1072" stroke="${c.line}" opacity="${c.opacity}"/>
    ${sans(60, 300, size, c.ink, hero, 300, -size * .035)}
    ${sans(60 + em * size + 24, 300, 34, c.sage, label)}
    ${pills(card, c)}
    ${card.lines.map((line, i) => sans(64, 440 + i * 38, messageSize, c.secondary, line)).join('')}
    ${comparison(card, c)}
    ${mono(64, 636, 14, .4, c.sage, '$')}
    ${mono(82, 636, 14, .4, c.ash, 'npm i -g @wecre8agency/onecontext')}
    ${mono(1136, 636, 14, .4, c.ash, new URL(ORIGIN).hostname, 'end')}
    <path d="M24 42V24h18M1158 24h18v18M24 633v18h18M1158 651h18v-18" stroke="${c.ash}" stroke-width="1.5" fill="none"/>`);
}

export default function handler(req, res) {
  const png = new Resvg(cardSvg(parseCardParams(req.query)), options).render().asPng();
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.statusCode = 200;
  res.end(png);
}
