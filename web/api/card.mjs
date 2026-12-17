import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { escapeXml, parseCardParams, tokenCount, ORIGIN } from './_lib/card.mjs';

// Static instances of the project's Latin Geist fonts. No host font discovery.
const fontFiles = ['Geist-Light.ttf', 'Geist-Regular.ttf', 'GeistMono-Medium.ttf']
  .map(file => fileURLToPath(new URL(`./_lib/fonts/${file}`, import.meta.url)));
const options = { font: { fontFiles, loadSystemFonts: false } };
const logo = 'M 82 10 L 64 10 C 47 10, 38 15, 36 24 C 34 29, 28 31, 19 31 Q 16 31 16 34 L 16 42.5 Q 16 45.5 19 45.5 L 36 45.5 L 36 74 L 19 74 Q 16 74 16 77 L 16 87 Q 16 90 19 90 L 82 90 Q 85 90 85 87 L 85 77 Q 85 74 82 74 L 65 74 C 57 74, 53 69, 53 60 L 53 40 C 53 31, 57 26, 65 26 L 82 26 Q 85 26 85 23 L 85 13 Q 85 10 82 10 Z';
const themes = {
  dark: { bg: '#0a0a0b', ink: '#ececef', secondary: '#b9bbc2', ash: '#9a9da6', sage: '#7ea895', line: '#ffffff', opacity: .1 },
  light: { bg: '#f6f6f4', ink: '#111113', secondary: '#2e3036', ash: '#61646d', sage: '#2f634f', line: '#111113', opacity: .13 },
};
const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675">${body}</svg>`;
const mark = (x, y, scale, color) => `<path transform="translate(${x} ${y}) scale(${scale})" fill="${color}" d="${logo}"/>`;
const mono = (x, y, size, spacing, color, value, anchor = 'start') =>
  `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Geist Mono" font-weight="500" font-size="${size}" letter-spacing="${spacing}" fill="${color}">${escapeXml(value)}</text>`;
const sans = (x, y, size, color, value, weight = 400, spacing = -.2) =>
  `<text x="${x}" y="${y}" font-family="Geist" font-weight="${weight}" font-size="${size}" letter-spacing="${spacing}" fill="${color}">${escapeXml(value)}</text>`;

// Measure the actual outlines so the longest allowed counters still fit beside the aperture.
function width(value, weight = 400, tracking = 0) {
  const text = sans(0, 100, 100, '#000', value, weight, tracking);
  return new Resvg(svg(text), options).getBBox().width / 100;
}

function firewall(c) {
  // shScene's PRNG state after the animated log streaks. Only the settled dots remain.
  let seed = 999450698;
  function random() {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const dots = [];
  for (let r = 34, ring = 0; r <= 178; r += 18, ring++) {
    const count = Math.round(2 * Math.PI * r / (11 + ring * .6)), offset = random() * Math.PI * 2;
    for (let j = 0; j < count; j++) {
      const angle = offset + j / count * Math.PI * 2 + (random() - .5) * .05;
      const radius = r + (random() - .5) * 2.4;
      dots.push({
        x: 948 + Math.cos(angle) * radius, y: 310 + Math.sin(angle) * radius,
        r: .7 + random() * .7, opacity: (Math.sin(angle * 3 + ring) > .55 ? .2 : .09) + random() * .08,
      });
    }
  }
  for (let i = 0; i < 44; i++) {
    let dot;
    do { dot = dots[Math.floor(random() * dots.length)]; } while (dot.sage);
    // Skip the six animation-only samples for emission, trajectory and duration.
    for (let j = 0; j < 6; j++) random();
    Object.assign(dot, { sage: true, r: 1.1 + random() * .9, opacity: .55 + random() * .4 });
  }
  let art = '';
  for (let x = 668; x <= 1136; x += 28) {
    const alpha = (c.opacity === .1 ? .06 : .08) * Math.min(1, (x - 640) / 360);
    for (let y = 136; y <= 528; y += 28) art += `<rect x="${x}" y="${y}" width="1" height="1" fill="${c.ink}" opacity="${alpha}"/>`;
  }
  for (const d of dots) {
    art += `<circle cx="${d.x}" cy="${d.y}" r="${d.r}" opacity="${d.opacity}" fill="${d.sage ? c.sage : c.ink}"/>`;
  }
  let ticks = '';
  for (let y = 150; y <= 500; y += 25) ticks += `M730 ${y + .5}h4m5 0h4`;
  return `${art}
    <circle cx="948" cy="310" r="188" fill="none" stroke="${c.line}" opacity="${c.opacity * .6}"/>
    <path d="M944 122.5h9M944 498.5h9M760.5 306v9M1136.5 306v9" stroke="#6e717b"/>
    <path d="M736.5 150v350" stroke="${c.sage}" opacity=".5"/>
    <path d="${ticks}" stroke="#6e717b" opacity=".7"/>
    ${mark(727, 118, .18, c.sage)}
    ${mono(754, 131, 10, 2, '#6e717b', 'TOKEN FIREWALL')}`;
}

const artwork = { dark: firewall(themes.dark), light: firewall(themes.light) };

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

function cardSvg(card) {
  const c = themes[card.theme], tag = `TOKEN METER · ${card.range}`;
  const hero = card.starter ? 'Armed' : card.t, label = card.starter ? 'and watching' : 'tokens saved';
  const em = width(hero, 300, -3.5), size = Math.min(168, Math.floor(395 / em));
  const messageSize = Math.min(28, Math.floor(630 / Math.max(...card.lines.map(line => width(line)))));
  return svg(`
    <rect width="1200" height="675" fill="${c.bg}"/>
    ${artwork[card.theme]}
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
