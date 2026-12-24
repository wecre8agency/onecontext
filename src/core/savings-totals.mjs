/** Bytes → tokens, the same ratio the firewall uses (≈4 bytes per token for English text and code). */
export const BYTES_PER_TOKEN = 4;
export const toTokens = (bytes) => Math.round((Number(bytes) || 0) / BYTES_PER_TOKEN);

/** Tokens one proxied call really sent. Older events only have bytes, where a base64 image counts as text. */
export const proxySentTokens = (bytesOut, detail) => (Number.isFinite(detail?.sentTokens) ? detail.sentTokens : (Number(bytesOut) || 0) / BYTES_PER_TOKEN);

/** The one place firewall and proxy savings are combined, so every screen shows the same number. */
export function addProxy(base, p) {
  const savedByProxy = Number(p?.saved) || 0;
  if (!savedByProxy) return base;
  const sent = Math.round(Number(p.sent) || 0);
  const without = base.withoutOneContext + sent + savedByProxy, withOc = base.withOneContext + sent;
  return { ...base, net: base.net + savedByProxy, withoutOneContext: without, withOneContext: withOc,
    percentSaved: without ? Math.round(((without - withOc) / without) * 1000) / 10 : 0 };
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
    percentSaved: without ? Math.round(((without - withOc) / without) * 1000) / 10 : 0,
  };
}
