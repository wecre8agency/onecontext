// Does a note really concern this prompt? Used before a note is put in front of the agent unasked.
// Matching any shared word is fine for a search the agent asked for; for automatic recall it buries the one useful
// note under others that share a common word. Here a word counts by how rare it is among the notes, everyday words
// hardly count, and the match has to cover a fair part of what the note is about. Only core/terms.mjs is imported.
import { topicTerms, stem } from './terms.mjs';
export { topicTerms };

// Everyday words in requests to an agent. They describe the asking, not the subject.
const EVERYDAY = new Set(('add able actually app application back bad base become best better big bit bring build call change check clean clear click close come '
  + 'complete computer connect continue copy correct create current daily data day delete desktop detail different directly document done easy edit empty end entire every '
  + 'everything exact example explain feature file fill final find fine first fix folder form free full give goes good great happen have help hello high home '
  + 'idea important improve include information inside install issue item keep kind know language laptop last later leave left less let level line link list little live '
  + 'load local look lot main manage many mean mention message method might mind minute mode month move name need never next nice nothing number open option '
  + 'order organize other part past people perfect person personal phone pick place plan play please point possible present press previous problem process '
  + 'project proper properly provide public pull push put quick quickly read ready real really reason related release remain remove replace reply request require '
  + 'rest result return right run same save say scratch screen search second secret section see select send session set setup shit short should show side '
  + 'simple simply single size small something sort space stand start state stay step stop store stuff style system take talk task tell test text thing think '
  + 'time today tomorrow tool top total true try turn type understand update upload user version view visible visit wait want watch way week well whole word workflow '
  + 'work world write wrong year yesterday').split(' ').map(stem));
const EVERYDAY_WEIGHT = 0.2;
export const MIN_RELEVANCE = 1.2, MIN_COVER = 0.18, KEEP_SHARE = 0.55;

const LONG_TRIGGER = 60; // a trigger this long is a sentence somebody typed, not a name for the note
/** What each note is about: title words, and the words of its triggers and tags; plus how rare every word is. */
export function relevanceIndex(pages) {
  const docs = pages.map((page) => {
    const title = new Set(topicTerms(page.title));
    const key = new Set([...title, ...(page.triggers || []).filter((t) => String(t).length < LONG_TRIGGER).flatMap(topicTerms), ...(page.tags || []).flatMap(topicTerms)]);
    return { page, title, key, all: new Set([...key, ...topicTerms(page.body)]) };
  });
  const df = new Map();
  for (const d of docs) for (const t of d.all) df.set(t, (df.get(t) || 0) + 1);
  // A tiny vault says little about rarity: count as if there were at least 20 notes.
  const n = Math.max(20, docs.length);
  const weight = (t) => Math.log(1 + n / (df.get(t) || 0.5)) * (EVERYDAY.has(t) ? EVERYDAY_WEIGHT : 1);
  return { docs, weight };
}
/** Notes that concern the text, best first: [{page, relevance, cover, terms}]. */
export function relevantNotes(text, index, { minRelevance = MIN_RELEVANCE, minCover = MIN_COVER } = {}) {
  const asked = new Set(topicTerms(text)), sum = (terms) => terms.reduce((s, t) => s + index.weight(t), 0);
  const out = [];
  for (const d of index.docs) {
    const terms = [...d.key].filter((t) => asked.has(t));
    if (!terms.length) continue;
    const relevance = sum(terms), cover = sum(terms.filter((t) => d.title.has(t))) / (sum([...d.title]) || 1);
    if (relevance >= minRelevance && cover >= minCover) out.push({ page: d.page, relevance, cover, terms, rank: relevance * (0.5 + cover) });
  }
  out.sort((a, b) => b.rank - a.rank || String(a.page.id).localeCompare(String(b.page.id)));
  return out.filter((r) => r.rank >= out[0].rank * KEEP_SHARE);
}
