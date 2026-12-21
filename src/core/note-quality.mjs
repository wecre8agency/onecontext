// Note quality: clean titles, near-duplicate detection, review dates and the local-only flag.
// Pure functions, zero dependencies, deterministic (no model calls), so they can run in hooks.
import { topicTerms } from './terms.mjs';

// Spoken openers that say nothing about the note ("Hello hello. So the thing is ...").
const FILLER = /^(?:(?:hello|hi|hey|ok(?:ay)?|so|well|um+|uh+|yeah|yes|right|listen|look|basically|actually|please|alright|and|also|now)\b[\s,.!-]*)+/i;
const LEADS = [
  /^(?:so\s+)?the\s+thing\s+is[\s,:]*/i, /^what\s+i\s+(?:want|mean|need)\s+is[\s,:]*/i, /^i\s+(?:want|need)\s+(?:you\s+)?to\s+/i,
  /^(?:can|could|would)\s+you\s+(?:please\s+)?/i, /^make\s+sure\s+(?:that\s+)?/i, /^remember\s+(?:that\s+)?/i, /^note\s+that\s+/i,
  /^from\s+now\s+on[\s,]*/i, /^going\s+forward[\s,]*/i, /^(?:we|i)\s+(?:have|have got|'ve got|got)\s+/i, /^there\s+(?:is|are)\s+/i,
];
// Common voice/typing slips seen in taught notes. Small on purpose: a spellchecker would guess wrong.
const TYPOS = { scrren: 'screen', sreen: 'screen', teh: 'the', recieve: 'receive', seperate: 'separate', alwyas: 'always', shoud: 'should', woudl: 'would' };
const TAIL_STOP = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'like', 'under', 'which',
  'that', 'this', 'is', 'are', 'was', 'be', 'so', 'as', 'if', 'then', 'than', 'we', 'i', 'it', 'its', 'our', 'your', 'my', 'their', 'can', 'will']);
const MAX_WORDS = 6;
const CLAUSE = /\s+(?:so that|because|in order to|under which|which|since|whenever)\s+/i;

/** True when a title reads like raw speech or a pasted sentence rather than a note name. */
export function isMessyTitle(raw) {
  const t = String(raw || '').trim();
  if (!t) return false;
  const words = t.split(/\s+/);
  return FILLER.test(t) || LEADS.some((r) => r.test(t)) || t.length > 80 || words.length > 12
    || /(?:\.\.\.|…)$/.test(t) || /[.!?]\s+\S/.test(t) || words.some((w) => TYPOS[w.toLowerCase().replace(/[^a-z]/g, '')]);
}

/**
 * Short, clean note title from a raw one. Titles that already read well are returned as they are.
 * @returns {{title: string, changed: boolean}}
 */
export function cleanTitle(raw) {
  const original = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!isMessyTitle(original)) return { title: original, changed: false };
  let t = original;
  for (let i = 0; i < 4; i++) {
    const before = t;
    t = t.replace(FILLER, '');
    for (const r of LEADS) t = t.replace(r, '');
    if (t === before) break;
  }
  // First sentence or clause only; a truncated last word ("ev…") is dropped.
  t = t.split(/(?<=[.!?;])\s+|\s+[-–—]\s+/)[0].replace(/(?:\.\.\.|…)$/, '');
  if (/(?:\.\.\.|…)$/.test(original) || original.length >= 88) t = t.replace(/\s+\S{1,3}$/, '');
  t = t.split(CLAUSE)[0];
  let words = t.replace(/[.!?;:,]+$/, '').split(/\s+/).filter(Boolean)
    .map((w) => { const k = w.toLowerCase().replace(/[^a-z]/g, ''); return TYPOS[k] ? w.replace(new RegExp(k, 'i'), TYPOS[k]) : w; });
  if (words.length > MAX_WORDS) {
    const comma = words.slice(0, MAX_WORDS).findIndex((w, i) => i >= 3 && /,$/.test(w));
    words = words.slice(0, comma >= 0 ? comma + 1 : MAX_WORDS);
  }
  while (words.length > 2 && TAIL_STOP.has(words[words.length - 1].toLowerCase().replace(/[^a-z']/g, ''))) words.pop();
  t = words.join(' ').replace(/[,;:]+$/, '').trim();
  if (t.split(/\s+/).length < 2) return { title: original.slice(0, 90), changed: false };
  t = t[0].toUpperCase() + t.slice(1);
  return { title: t, changed: t !== original };
}

const termSet = (s) => new Set(topicTerms(s));
const strip = (body) => String(body || '').replace(/^---[\s\S]*?---/, '').replace(/^#{2,6}\s+(?:Related|Subtopics)\s*\n[\s\S]*?(?=^#{1,2}\s|(?![\s\S]))/gm, '');
// "Decisions: X" and "Workflow: X" are siblings captured from one session, not repeats.
const kindPrefix = (t) => (/^([A-Za-z ]{3,20}):\s+(.+)$/.exec(String(t)) || []).slice(1).map((x) => x.toLowerCase().trim());

/**
 * The existing page a new note most likely repeats (same fact under another title), or null.
 * Rare shared terms (names, products) weigh most: IDF-weighted cosine over what both notes say,
 * and the two must share at least one title term.
 * @param {Array<{slug,title,body}>} pages
 * @param {{title: string, text?: string, slug?: string}} note
 */
export function findNearDuplicate(pages, { title, text = '', slug = '' } = {}, { threshold = 0.35 } = {}) {
  const list = (pages || []).filter((p) => p && p.slug !== slug);
  if (!list.length) return null;
  const docs = list.map((p) => ({ p, title: termSet(p.title), all: termSet(p.title + ' ' + strip(p.body)) }));
  const df = new Map();
  for (const d of docs) for (const x of d.all) df.set(x, (df.get(x) || 0) + 1);
  const N = docs.length + 1, idf = (x) => Math.log((N + 1) / ((df.get(x) || 0) + 1)) + 0.1;
  const T = termSet(title), All = termSet(title + ' ' + strip(text));
  const norm = (S) => Math.sqrt([...S].reduce((a, x) => a + idf(x) ** 2, 0)) || 1;
  const nAll = norm(All), [kind, rest] = kindPrefix(title);
  let best = null;
  for (const d of docs) {
    const [k2, r2] = kindPrefix(d.p.title);
    if (kind && k2 && kind !== k2 && rest === r2) continue;
    if (![...T].some((x) => d.title.has(x))) continue;
    let dot = 0; for (const x of All) if (d.all.has(x)) dot += idf(x) ** 2;
    // Same subject: both titles open with the same rare name ("GetAFixMD: ...", "GetAFixMD prospect ...").
    const lead = topicTerms(title)[0], lead2 = topicTerms(d.p.title)[0];
    const sameSubject = lead && lead === lead2 && docs.filter((x) => x.title.has(lead)).length <= 2 ? 0.15 : 0;
    const score = dot / (nAll * norm(d.all)) + sameSubject;
    if (score >= threshold && (!best || score > best.score)) best = { page: d.p, score: Math.round(score * 100) / 100 };
  }
  return best;
}

/** Normalised review date (YYYY-MM-DD) or '' when missing/invalid. */
export function reviewDate(value) {
  const s = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) ? s : '';
}
/** True when a page's review date has passed (its facts may no longer be true). */
export function reviewOverdue(page, now = new Date()) {
  const d = reviewDate(page?.frontmatter?.review_by ?? page?.review_by);
  return !!d && d < now.toISOString().slice(0, 10);
}
/** Pages marked `private: local` never leave this machine (no cloud, team vault or remote mirror). */
export function isPrivate(page) {
  const v = page?.frontmatter?.private ?? page?.private;
  return v === 'local' || v === true || v === 'true';
}
/** Same check on raw markdown, for sync code that only has file contents. */
export function isPrivateMarkdown(md) {
  const fm = /^---\n([\s\S]*?)\n---/.exec(String(md || ''));
  return !!fm && /^private:\s*["']?(?:local|true)["']?\s*$/m.test(fm[1]);
}

/** "No, not like that", "that's wrong", "actually, use X", "I said Y": the user is correcting what was done. */
export const CORRECTION_RE = /^\s*(?:no+\b|nope\b|wrong\b|not like that|not that\b|that['’]?s (?:wrong|not (?:right|it|what i)|incorrect)|actually[,\s]|i (?:said|told you|meant)\b|you (?:got|have) (?:it|that|this) wrong|undo that|stop (?:doing|using) that)/i;
export function looksLikeCorrection(text) {
  const t = String(text || '').trim();
  return t.length > 0 && t.length < 1500 && CORRECTION_RE.test(t);
}
/** The note a correction most likely targets: this prompt's best recall hit, else the last note recalled in the session. */
export function correctionTarget({ hits = [], active = {}, injectedAt = {}, promptTurns = 0, maxAgeTurns = 4 } = {}) {
  const top = hits[0];
  if (top && (top.score ?? 0) >= 8) return { id: top.id, title: top.title, slug: top.slug || String(top.id).split(':').pop(), filePath: top.filePath || '' };
  const recent = Object.entries(injectedAt).filter(([id]) => active[id]).sort((a, b) => Number(b[1]) - Number(a[1]))[0];
  if (recent && promptTurns - Number(recent[1]) <= maxAgeTurns) return { id: recent[0], title: active[recent[0]], slug: String(recent[0]).split(':').pop(), filePath: '' };
  return null;
}
