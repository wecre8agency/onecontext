// Compare individual words, not whole pages: a typo should still work in a long mixed-language query.
const words = s => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
function trigrams(word) {
  const padded = ' ' + word + ' ', grams = new Set();
  for (let i=0; i+2<padded.length; i++) grams.add(padded.slice(i,i+3));
  return grams;
}
export function fuzzyMatcher(query) {
  const needles = query.filter(w => w.length >= 3 && w.length <= 80).map(w => [w,trigrams(w)]);
  return text => {
    let best = 0;
    for (const w of new Set(words(text))) {
      if (w.length < 3 || w.length > 80) continue;
      let grams;
      for (const [q, target] of needles) {
        if (Math.abs(q.length-w.length) > Math.max(2,q.length/4)) continue;
        grams ||= trigrams(w);
        let common = 0;
        for (const gram of target) if (grams.has(gram)) common++;
        const similarity = 2*common / (target.size + grams.size);
        if (similarity >= 0.6 && common >= 3) best = Math.max(best, similarity);
      }
    }
    return best;
  };
}
export function searchableText(r) {
  return [r.title,r.triggers_json,r.domains_json,r.tags_json,r.body].join(' ');
}
export function prefixMatch(text, stems) {
  return stems.length && words(text).some(w => stems.some(t => t.length < 3 ? w === t : w.startsWith(t)));
}
export function draftPenalty(page, now) {
  if (page.status === 'verified') return 8;
  if (page.type !== 'playbook' || (page.status !== 'draft' && page.status !== 'auto-captured')) return 0;
  return Date.parse(page.updated_at) < now - 14*864e5 ? -12 : -6;
}
