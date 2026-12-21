export const ORIGIN = 'https://onecontext.wecre8agency.com';
const ranges = { today: 'TODAY', '7d': '7 DAYS', '30d': '30 DAYS', all: 'ALL TIME' };
const compact = /^[0-9][0-9.,]{0,8}[kKmMbB+]?$/;
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, ch => entities[ch]);
}

// Only aggregate counters and preset choices cross the boundary from the local app.
export function parseCardParams(query = {}) {
  const scalar = key => {
    const v = query[key];
    return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  };
  const count = key => compact.test(scalar(key)) ? scalar(key) : undefined;
  const t = count('t') ?? '0', b = count('b'), a = count('a');
  const percent = scalar('p');
  const p = /^\d{1,3}(?:\.\d+)?$/.test(percent) && Number(percent) <= 100
    ? Math.round(Number(percent) * 10) / 10 : undefined;
  const n = /^\d{1,6}$/.test(scalar('n')) ? Number(query.n) : 0;
  const r = Object.hasOwn(ranges, scalar('r')) ? scalar('r') : 'all';
  const m = /^[012]$/.test(scalar('m')) ? Number(query.m) : 0;
  const theme = query.theme === 'light' ? 'light' : 'dark';
  // Real memory counts from the local daemon: integers only, never text.
  const whole = key => /^\d{1,6}$/.test(scalar(key)) ? Number(scalar(key)) : 0;
  const notes = whole('notes'), links = notes ? whole('links') : 0, recalls = notes ? whole('recalls') : 0;
  // Real consumption: a compact total and at most 4 Label:tokens entries from a strict allowlist (no paths, no text).
  const used = count('used');
  const agents = parseAgents(query.ag);
  const nAg = agents ? agents.filter(e => e.kind !== 'c').length : 0;
  const naRaw = /^\d{1,2}$/.test(scalar('na')) ? Number(scalar('na')) : 0;
  const na = agents && naRaw > nAg ? naRaw : 0;
  const starter = t === '0';
  const things = plural(notes, 'thing');
  const title = notes > 0
    ? (starter ? `OneContext remembered ${things} for me` : `OneContext remembered ${things} and saved ${t} tokens`)
    : (starter ? 'OneContext is armed and learning' : `Saved ${t} tokens using OneContext`);
  // Keep the line breaks editorial and the joined copy identical to ShareCard.msgs.
  let lines = [`Saved ${t} tokens using OneContext.`, 'Less log noise, more shipping. Keep saving.'];
  if (notes > 0 && (starter || m === 0)) {
    lines = [`OneContext remembered ${things} for me`, starter ? 'across my AI tools.' : `and saved ${t} tokens.`];
  } else if (starter) lines = ['Armed and learning with OneContext.'];
  else if (m === 1) lines = [`${t} tokens kept out of my AI context window.`, 'Taught once, remembered locally.'];
  else if (m === 2 && p !== undefined) lines = [`${Math.round(p)}% less context clutter with OneContext.`, 'My agents actually remember now. Keep saving.'];

  const params = { t, p, n, b, a, r, m, theme,
    notes: notes || undefined, links: notes ? links : undefined, recalls: recalls || undefined,
    used, ag: agents ? agents.map(e => `${e.label}:${e.v}${e.kind ? ':' + e.kind : ''}`).join(',') : undefined, na: na || undefined };
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) qs.set(key, value);
  }
  const range = ranges[r];
  const counts = memoryCounts(notes, links, recalls);
  const alt = [title, range.toLowerCase(), used && `${used} tokens used`, counts && `memory vault of ${counts}`, !starter && p !== undefined && `${p}% less noise`,
    !starter && `${n} log${n === 1 ? '' : 's'} trimmed`, '100% local'].filter(Boolean).join(', ');
  return { ...params, notes, links, recalls, agents: agents || [], na, counts, range, starter, title, lines, message: lines.join(' '), alt, canonicalQs: qs.toString() };
}

export function tokenCount(value) {
  if (!value) return 0;
  const suffix = value.at(-1).toLowerCase();
  const scale = { k: 1e3, m: 1e6, b: 1e9 }[suffix] ?? 1;
  return (Number(value.replaceAll(',', '').replace(/[kmb+]$/i, '')) || 0) * scale;
}

const plural = (count, word) => `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;

/** "142 notes · 31 links · 63 recalls": real counts only, recalls drop out at zero. */
export function memoryCounts(notes, links, recalls) {
  if (!(notes > 0)) return '';
  return [plural(notes, 'note'), plural(links, 'link'), recalls > 0 && plural(recalls, 'recall')].filter(Boolean).join(' · ');
}

/*
  ag = "Antigravity:450500000:f,Claude Code:107500000:f,Codex:25900000"
  Each entry is Label:non-negative integer[:f|:c] (f = Token Firewall active, c = web platform credits left).
  Labels are short public names ([A-Za-z0-9 .+-], 1-20 chars, single spaces). One bad entry drops the whole field.
*/
const agentEntry = /^([A-Za-z0-9][A-Za-z0-9 .+-]{0,19}):(\d{1,15})(?::([fc]))?$/;
export function parseAgents(ag) {
  if (typeof ag !== 'string' || !ag || ag.length > 160) return null;
  const parts = ag.split(','), seen = new Set(), out = [];
  if (parts.length > 4) return null;
  for (const part of parts) {
    const hit = agentEntry.exec(part);
    if (!hit) return null;
    const label = hit[1], key = label.toLowerCase(), v = Number(hit[2]);
    if (label !== label.trim() || label.includes('  ') || seen.has(key) || !Number.isSafeInteger(v)) return null;
    seen.add(key);
    out.push({ label, v, kind: hit[3] || '' });
  }
  return out;
}

/** Compact token figure, identical to the app's shTk (17.51B, 450M, 25.9M, 108k). */
export function compactTokens(n) {
  n = Math.max(0, Number(n) || 0);
  const f = (v, d) => String(+v.toFixed(d));
  return n >= 1e9 ? f(n / 1e9, 2) + 'B' : n >= 1e8 ? f(n / 1e6, 0) + 'M' : n >= 1e6 ? f(n / 1e6, 1) + 'M'
    : n >= 1e4 ? f(n / 1e3, 0) + 'k' : n >= 1e3 ? f(n / 1e3, 1) + 'k' : String(Math.round(n));
}

/** The USAGE & SAVINGS panel's strings and rows, the same rules as the app's shLedger. */
export function ledger(card) {
  const nAg = card.agents.filter(a => a.kind !== 'c').length, na = Math.max(nAg, card.na || 0);
  const without = card.b && tokenCount(card.b) > 0 ? card.b : '';
  const out = {
    saved: card.starter ? '0' : (Number(card.p) > 0 ? card.p + '%' : card.t), savedLabel: !card.starter && Number(card.p) > 0 ? 'CUT' : 'SAVED',
    savedSub: card.starter ? 'armed and watching' : (Number(card.p) > 0 ? 'fewer tokens sent' : 'kept out of context'),
    used: card.used || without || '0', usedLabel: card.used || !without ? 'USED' : 'WOULD USE',
    usedSub: card.used ? (na > 0 ? `across ${plural(na, 'agent')}` : 'consumed in range') : without ? 'without OneContext' : 'no usage logged yet',
    title: card.agents.some(a => a.kind === 'c') ? 'BY AGENT · CREDITS' : 'BY AGENT', counts: card.counts,
    rows: card.agents.map(a => ({ label: a.label, val: a.kind === 'c' ? `${compactTokens(a.v)} credits` : compactTokens(a.v), v: a.v, sage: a.kind === 'f', bar: a.kind !== 'c' })),
  };
  if (!out.rows.length && without) {
    out.title = 'CONTEXT TOKENS';
    out.rows = [{ label: 'Without OneContext', val: card.b, v: tokenCount(card.b), sage: false, bar: true },
      { label: 'With OneContext', val: card.a || '0', v: tokenCount(card.a), sage: true, bar: true }];
  }
  const bars = out.rows.filter(r => r.bar), total = bars.reduce((a, r) => a + (Number(r.v) || 0), 0) || 1;
  out.rows.sort((x, y) => (y.v || 0) - (x.v || 0));
  if (out.rows.length > 4) { const rest = out.rows.splice(3); out.more = rest.length; }
  const max = Math.max(1, ...out.rows.filter(r => r.bar).map(r => r.v));
  for (const r of out.rows) { r.f = r.bar ? Math.min(1, r.v / max) : 0; r.share = r.bar && out.title !== 'CONTEXT TOKENS' ? Math.round((r.v / total) * 100) : null; }
  return out;
}
