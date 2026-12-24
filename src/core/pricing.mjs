// What proxy savings are worth at Anthropic list prices (USD per million tokens, checked 2026-12-24).
// Compacted text sits in the prompt cache, so leaving it out saves a cache READ on each call, not full input price.
// A mid-burst compaction also makes the rest of the conversation be written to the cache again: that cost is taken off.
const PRICES = {
  'claude-fable-5-2': [8, 0.2], 'claude-mythos-5-2': [8, 0.2],
  'claude-fable-5-1': [10, 0.25], 'claude-mythos-5-1': [10, 0.25],
  'claude-fable-5': [10, 1], 'claude-mythos-5': [10, 1],
  'claude-opus-5-6': [4, 0.2], 'claude-opus-5-5': [4, 0.2],
  'claude-opus-5': [5, 0.5], 'claude-opus-4-8': [5, 0.5], 'claude-opus-4-7': [5, 0.5], 'claude-opus-4-6': [5, 0.5],
  'claude-sonnet-5-6': [2, 0.1], 'claude-sonnet-5-5': [2, 0.1], 'claude-sonnet-5': [2, 0.2], 'claude-sonnet-4-6': [3, 0.3],
  'claude-haiku-4-5': [1, 0.1],
};
const HAIKU_55 = { short: [0.1, 0.01], long: [0.5, 0.05], longFrom: 100000 };

/** [input, cache read] per million tokens, or null for a model with no known price. */
export function priceOf(model, promptTokens = 0) {
  const id = String(model || '').replace(/\[.*\]$/, '').replace(/-\d{8}$/, '');
  if (id === 'claude-haiku-5-5') return promptTokens > HAIKU_55.longFrom ? HAIKU_55.long : HAIKU_55.short;
  return Object.hasOwn(PRICES, id) ? PRICES[id] : null;
}

/** Net USD one compressed call saved (negative when the cache re-write cost more), or null when it cannot be priced. */
export function usdSaved({ model, savedTokens = 0, sentTokens = 0, rewriteTokens = 0, longCache = false, cacheExpired = false }) {
  const p = priceOf(model, sentTokens);
  if (!p) return null;
  const [input, read] = p, write = input * (longCache ? 2 : 1.25);
  const usd = (savedTokens * (cacheExpired ? write : read) - rewriteTokens * (write - read)) / 1e6;
  return Math.round(usd * 1e6) / 1e6;
}
