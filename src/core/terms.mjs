// Query/topic terms: lowercased, stopwords removed, lightly stemmed. Shared by search and
// topic routing so "tests" finds "test" and "deployment" finds "deploy".
const STOP = new Set(('a an and are as at be been but by can could did do does doing done for from get got had has have how i if in into is it its '
  + 'just let like make me more most my no not now of on or our out over please same should so some such than that the their them then there these '
  + 'they this those to too up us use used using via was we were what when where which while who why will with would you your yes also all any '
  + 'about after again before both each few here only own very new one two').split(' '));
const SUFFIXES = ['ations', 'ation', 'ments', 'ment', 'ings', 'ing', 'ies', 'ied', 'ers', 'er', 'ed', 'es', 's'];

/** Light stemmer: enough for "tests"~"test", "deploying"~"deploy", "deployment"~"deploy". */
export function stem(word) {
  let w = String(word).toLowerCase();
  for (const s of SUFFIXES) {
    if (w.length - s.length >= 3 && w.endsWith(s)) {
      if (s === 'es' && !/(ss|x|z|ch|sh)es$/.test(w)) continue;   // "databases" -> "database" via "s"
      if (s === 's' && /(ss|us|is)$/.test(w)) break;              // "class", "status", "analysis"
      w = w.slice(0, -s.length);
      if (s === 'ies' || s === 'ied') w += 'y';
      break;
    }
  }
  return w.length > 4 ? w.replace(/e$/, '') : w; // cache/caching, configure/configured
}
/** Meaningful terms of a text: lowercased, stemmed, no stopwords, no 1-2 letter tokens. */
export function terms(text) {
  return (String(text || '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*[\p{L}\p{N}+#]|[\p{L}\p{N}]{3,}/gu) || [])
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)).map(stem);
}
// How people phrase a rule ("always", "never", "keep in mind", "rules"), not what it is about.
// Topic routing ignores them, so "always run tests" never lands on "screen should always be away".
const INSTRUCTION = new Set(['always', 'never', 'ever', 'next', 'remember', 'forget', 'keep', 'mind', 'note', 'rule', 'guideline',
  'instruction', 'follow', 'learn', 'save', 'sure', 'must', 'going', 'forward', 'onward', 'future', 'instead', 'don', 'dont']
  .map(stem));
/** Terms that say what a note is about: `terms` minus rule phrasing. */
export function topicTerms(text) {
  return terms(text).filter((t) => !INSTRUCTION.has(t));
}

// Search only: avoid routing a teaching to a different topic based on a synonym.
const aliases = new Map();
for (const group of [
  'deploy release vercel publish ship', 'auth login signin oauth jwt session',
  'db database postgres sqlite sql neon', 'billing payment checkout stripe dodo pricing',
  'test tests spec assert vitest jest', 'secret token apikey credential env',
  'bug error crash fix debug', 'ui style css theme layout',
]) {
  const stems = [...new Set(group.split(' ').map(stem))];
  for (const key of stems) aliases.set(key, stems);
}
export function searchTerms(text) {
  const words = String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const meaningful = words.filter(w => (w.length > 2 || aliases.has(w)) && !STOP.has(w) && !/^\d+$/.test(w));
  const exact = new Set(meaningful.slice(0, 24).map(stem));
  const related = new Set([...exact].flatMap(t => aliases.get(t) || []).filter(t => !exact.has(t)));
  return { exact: [...exact], related: [...related], words: [...new Set(meaningful)].slice(0, 24) };
}
