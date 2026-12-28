import fs from 'node:fs';
import path from 'node:path';

/** Bytes → tokens, the same ratio the firewall uses (≈4 bytes per token for English text and code). */
export const BYTES_PER_TOKEN = 4;
export const toTokens = (bytes) => Math.round((Number(bytes) || 0) / BYTES_PER_TOKEN);
const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

/** Tokens one proxied call really sent. Older events only have bytes, where a base64 image counts as text. */
export const proxySentTokens = (bytesOut, detail) => (Number.isFinite(detail?.sentTokens) ? detail.sentTokens : (Number(bytesOut) || 0) / BYTES_PER_TOKEN);

/** The one place firewall and proxy savings are combined, so every screen shows the same number. */
export function addProxy(base, p) {
  const savedByProxy = Number(p?.saved) || 0;
  if (!savedByProxy) return base;
  const sent = Math.round(Number(p.sent) || 0);
  const without = base.withoutOneContext + sent + savedByProxy, withOc = base.withOneContext + sent;
  return { ...base, savedByProxy, net: base.net + savedByProxy, withoutOneContext: without, withOneContext: withOc,
    percentSaved: percent(without - withOc, without) };
}

// Same rounding for the full dashboard and the small offline status line.
export function savingsTotals(f, i, firstInjected) {
  const saved = Number(f.saved) || 0, added = toTokens(i.bytes);
  const without = toTokens(f.bin), withOc = toTokens(f.bout) + added;
  return {
    saved: { tokens: saved, calls: f.n, tokensBefore: without, tokensAfter: toTokens(f.bout) },
    added: { tokens: added, injections: i.n, trackedSince: firstInjected },
    net: saved - added,
    withoutOneContext: without, withOneContext: withOc,
    percentSaved: percent(without - withOc, without),
  };
}

/**
 * The recorded savings set against every token the agents used (`use`, measured from their own logs by measureSavings).
 * Those logs count the whole conversation again on every call, so a trimmed output and a recalled note count once per
 * call that carried them, the way the proxy's savings always did. Then it adds up: used + net = without OneContext.
 * Without logs the totals stay on what OneContext handled itself.
 */
export function withUse(base, use) {
  if (!(use?.used > 0)) return base;
  const proxy = Number(base.savedByProxy) || 0, trimmed = Math.round(use.trimmed), recalled = Math.round(use.recalled);
  // A tool that writes no log still shows in what the proxy sent.
  const used = Math.max(Math.round(use.used), Number(base.proxy?.tokensAfter) || 0), net = trimmed + proxy - recalled;
  const days = use.days || {};
  return { ...base, net, savedByFirewall: trimmed, withOneContext: used, withoutOneContext: used + net, percentSaved: percent(net, used + net),
    ...(base.daily ? { daily: base.daily.map((d) => (days[d.day] ? { ...d, saved: Math.round(days[d.day][1]) + d.byProxy, added: Math.round(days[d.day][2]) } : d)) } : {}),
    use: { used, trimmed, recalled, since: use.since || null } };
}

// ------------------------------------------------------------------ finished days
// Agents delete their old logs (Claude Code after 30 days). What was measured per day is kept, so the all-time total
// does not shrink with them: { "2026-12-28": [used, trimmed, recalled] }, in this machine's own days.
export const daysFile = (home) => path.join(home, 'savings-days.json');
export const daysJson = (days) => JSON.stringify({ version: 1, days }) + '\n';
export const dayKey = (t) => { const d = new Date(t), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
export function readDays(home) {
  try { const f = JSON.parse(fs.readFileSync(daysFile(home), 'utf8')); return f?.version === 1 && f.days && typeof f.days === 'object' ? f.days : {}; } catch { return {}; }
}
/** Kept days plus new measurements, from `first` on. A day whose logs are gone keeps its last full measurement. */
export function mergeDays(kept, measured, first = '') {
  const out = {};
  for (const day of [...new Set([...Object.keys(kept), ...Object.keys(measured)])].sort()) {
    if (day >= first) out[day] = [0, 1, 2].map((i) => Math.max(Math.round(Number(measured[day]?.[i]) || 0), Number(kept[day]?.[i]) || 0));
  }
  return out;
}
export function sumDays(days) {
  const [used, trimmed, recalled] = Object.values(days).reduce((t, d) => t.map((n, i) => n + (Number(d[i]) || 0)), [0, 0, 0]);
  return { used, trimmed, recalled };
}
