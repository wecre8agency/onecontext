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
  const starter = t === '0';
  const title = starter ? 'OneContext Token Firewall is armed' : `Saved ${t} tokens using OneContext`;
  // Keep the line breaks editorial and the joined copy identical to ShareCard.msgs.
  let lines = [`${title}.`, 'Less log noise, more shipping. Keep saving.'];
  if (starter) lines = ['OneContext Token Firewall is armed and watching.', 'Ready to keep saving.'];
  else if (m === 1) lines = [`${t} tokens kept out of my AI context window.`, 'Taught once, remembered locally.'];
  else if (m === 2 && p !== undefined) lines = [`${Math.round(p)}% less context clutter with OneContext.`, 'My agents actually remember now. Keep saving.'];

  const params = { t, p, n, b, a, r, m, theme };
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) qs.set(key, value);
  }
  const range = ranges[r];
  const alt = [title, range.toLowerCase(), !starter && p !== undefined && `${p}% less noise`,
    !starter && `${n} log${n === 1 ? '' : 's'} trimmed`, '100% local'].filter(Boolean).join(', ');
  return { ...params, range, starter, title, lines, message: lines.join(' '), alt, canonicalQs: qs.toString() };
}

export function tokenCount(value) {
  if (!value) return 0;
  const suffix = value.at(-1).toLowerCase();
  const scale = { k: 1e3, m: 1e6, b: 1e9 }[suffix] ?? 1;
  return (Number(value.replaceAll(',', '').replace(/[kmb+]$/i, '')) || 0) * scale;
}
