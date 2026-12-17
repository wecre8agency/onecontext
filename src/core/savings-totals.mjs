/** Bytes → tokens, the same ratio the firewall uses (≈4 bytes per token for English text and code). */
export const BYTES_PER_TOKEN = 4;
export const toTokens = (bytes) => Math.round((Number(bytes) || 0) / BYTES_PER_TOKEN);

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
