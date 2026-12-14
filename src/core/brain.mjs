// OneContext Brain: a tiny, deterministic pre-flight brief for every prompt.
// Pure functions, zero dependencies, no side effects at import, no child processes, no network.
// The brief text contains no timestamps, random values or counters, so the same prompt in the same
// repo always yields byte-identical text (prompt caches stay warm).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { BUILTIN_SKILLS, loadIndex, discoverCurated, STRONG_MATCH_SCORE } from './skills-registry.mjs';

export const BRAIN_VERSION = '0.2';
export const BRIEF_MAX_CHARS = 1400;
export const BRIEF_MIN_PROMPT = 3;

const home = () => path.resolve(process.env.ONECONTEXT_HOME || path.join(os.homedir(), '.onecontext'));
export const brainDir = () => path.join(home(), 'brain');
export const brainConfigFile = () => path.join(brainDir(), 'config.json');

// ------------------------------------------------------------------ config / kill switch
export function readBrainConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(brainConfigFile(), 'utf8'));
    return c && typeof c === 'object' && !Array.isArray(c) ? c : {};
  } catch { return {}; }
}
export function isBrainEnabled() {
  if (process.env.ONECONTEXT_BRAIN === '0') return false;
  return readBrainConfig().enabled !== false;
}
export function setBrainEnabled(enabled) {
  fs.mkdirSync(brainDir(), { recursive: true, mode: 0o700 });
  const next = { ...readBrainConfig(), enabled: !!enabled };
  const tmp = `${brainConfigFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, brainConfigFile());
  return next;
}

// ------------------------------------------------------------------ normalisation
const CODE_EXT = 'js|mjs|cjs|ts|tsx|jsx|json|md|mdx|css|scss|sass|less|html|htm|py|go|rs|rb|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|zsh|bash|yml|yaml|toml|sql|vue|svelte|astro|txt|env|lock|ini|xml|csv|ipynb|dart|lua|ex|exs|tf|prisma|graphql|gql';
const FILE_RE = new RegExp(`(?:^|[\\s(\`"'\\[])((?:\\.{0,2}\\/)?[\\w@.-]+(?:\\/[\\w@.-]+)*\\.(?:${CODE_EXT})|(?:\\.{0,2}\\/)?[\\w@.-]+(?:\\/[\\w@.-]+)+\\/?)(?=$|[\\s)\`"':,;!?\\]])`, 'gi');

/** Normalise a prompt for matching while keeping quoted errors, filenames and paths verbatim. */
export function normalizePrompt(prompt) {
  const raw = String(prompt ?? '');
  const nfkc = raw.normalize('NFKC');
  const quoted = [];
  for (const m of nfkc.matchAll(/`([^`\n]{1,240})`|"([^"\n]{2,240})"|“([^”\n]{2,240})”|(?<![\w])'([^'\n]{3,240})'(?![\w])/g)) {
    const q = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (q && !quoted.includes(q)) quoted.push(q);
  }
  const mentionedFiles = [];
  for (const m of nfkc.matchAll(FILE_RE)) {
    const f = m[1];
    if (/^https?:|^www\./i.test(f) || /^\d+(?:\/\d+)+$/.test(f) || f.length < 3) continue;
    if (!f.includes('/') && /\.(?:com|org|net|io|ai|dev|app)$/i.test(f)) continue;
    if (!mentionedFiles.includes(f)) mentionedFiles.push(f);
  }
  const norm = nfkc.toLowerCase().replace(/\s+/g, ' ').trim();
  const words = norm.split(/[^\p{L}\p{M}\p{N}_'’-]+/u).map((w) => w.replace(/^['’-]+|['’-]+$/g, '')).filter(Boolean);
  const dev = (norm.match(/[ऀ-ॿ]/g) || []).length;
  const latin = (norm.match(/[a-z]/g) || []).length;
  const script = dev && latin ? 'mixed' : dev ? 'devanagari' : 'latin';
  const letters = (norm.match(/\p{L}/gu) || []).length;
  return { raw, norm, words, isShort: words.length <= 3, script, letters, quoted: quoted.slice(0, 6), mentionedFiles: mentionedFiles.slice(0, 8) };
}

// ------------------------------------------------------------------ intent
// Latin patterns run against the lower-cased NFKC prompt; Devanagari patterns are plain substrings
// (JS \b is ASCII-only). Roman Hindi / Hinglish covers common voice-dictation spellings.
const B = (s) => new RegExp(`(?:^|[^\\p{L}\\p{N}_])(?:${s})(?=$|[^\\p{L}\\p{N}_])`, 'u');
const D = (s) => new RegExp(`(?:${s})`, 'u');
export const INTENT_RULES = Object.freeze([
  { intent: 'fix', weight: 3, examples: ['fix the login bug', 'login theek kar do', 'लॉगिन ठीक कर दो'], patterns: [
    B("fix|fixes|fixing|bug|bugs|broken|breaks|crash(?:es|ing)?|errors?|exception|regression|fail(?:s|ed|ing)?|failure|not working|doesn'?t work|stack ?trace|debug"),
    B('(?:theek|thik|sahi|fix|repair|thik se) (?:kar|karo|kardo|kar do|kar de|krdo|kr do|kr de|karna)'),
    B('kaam nahi|nahi chal|chal nahi|nahi ho raha|nahi hora|kharab|galat|toot gaya|tut gaya|error aa raha'),
    D('ठीक कर|सही कर|फिक्स|ख़राब|खराब|काम नहीं|चल नहीं|गलत|टूट गया|एरर'),
  ] },
  { intent: 'deploy', weight: 3, examples: ['deploy to vercel', 'site live karo', 'लाइव कर दो'], patterns: [
    B('deploy(?:s|ed|ing|ment)?|ship it|release|publish|go live|push to prod|production|rollout|roll out'),
    B('live (?:karo|kar do|kar de|kardo|kr do)|deploy (?:karo|kar do|kar de)|publish (?:karo|kar do)|chadha do|upload kar do'),
    D('लाइव कर|डिप्लॉय|डिप्लोय|पब्लिश'),
  ] },
  { intent: 'refactor', weight: 3, examples: ['refactor the parser', 'is code ko saaf karo'], patterns: [
    B('refactor(?:ing)?|clean ?up|restructure|simplify|tidy(?: up)?|reorganize|reorganise|dedupe|deduplicate|decouple'),
    B('saaf (?:kar|karo|kar do)|clean (?:kar|karo|kar do)|refactor (?:kar|karo|kar do)'),
    D('साफ़ कर|साफ कर|रीफैक्टर'),
  ] },
  { intent: 'review', weight: 2.5, examples: ['review my diff', 'ye PR check karo', 'कोड देखो'], patterns: [
    B('review|audit|critique|look over|code review|pr|pull request|diff|inspect|check'),
    B('check (?:karo|kar|kar lo|kar do|kr)|dekho|dekh lo|dekh ke batao|jaanch|janch'),
    D('देखो|देख लो|चेक कर|जांच|जाँच|रिव्यू'),
  ] },
  { intent: 'explain', weight: 2, examples: ['explain how auth works', 'ye kaise kaam karta hai samjhao', 'समझाओ'], patterns: [
    B('explain|what is|what are|what does|how does|how do|why does|why is|walk me through|understand|describe|meaning of'),
    B('samjhao|samjha do|samjhaao|samjha|batao|bata do|bataao|kya hai|kaise kaam|kyu|kyun|matlab'),
    D('समझा|बताओ|बता दो|क्या है|कैसे काम|क्यों|मतलब'),
  ] },
  { intent: 'test', weight: 2, examples: ['add tests for the parser', 'verify karo', 'टेस्ट करो'], patterns: [
    B('tests?|testing|verify|verification|unit tests?|e2e|end to end|specs?|coverage|qa|smoke test'),
    B('test (?:karo|kar|kar do|kar lo)|verify (?:karo|kar do)|chala ke dekho|run kar ke dekho'),
    D('टेस्ट|वेरिफाई|जांच कर'),
  ] },
  { intent: 'plan', weight: 2, examples: ['plan the migration', 'architecture for the queue', 'प्लान बनाओ'], patterns: [
    B('plan|planning|architecture|architect|roadmap|design doc|approach|strategy|rfc|proposal|trade-?offs?'),
    B('plan (?:banao|bana do|karo)|kaise karein|kaise kare|soch ke'),
    D('प्लान|योजना|आर्किटेक्चर'),
  ] },
  { intent: 'research', weight: 2, examples: ['research vector databases', 'best library dhundo', 'खोजो'], patterns: [
    B('research|find out|look up|search for|compare|comparison|investigate|which library|alternatives|best way|benchmark'),
    B('dhundo|dhoondo|dhund do|dhundh|pata karo|pata lagao|khojo|search karo'),
    D('ढूंढ|ढूँढ|खोज|पता करो|पता लगाओ'),
  ] },
  { intent: 'design-ui', weight: 2.2, examples: ['build a landing page', 'landing page bana de', 'वेबसाइट बनाओ'], patterns: [
    B('ui|ux|landing ?page|landing|design|redesign|website|web ?page|webpage|page|layout|frontend|front-end|css|tailwind|component|dashboard|screen|responsive|navbar|hero|styling|theme|dark mode'),
    D('डिज़ाइन|डिजाइन|वेबसाइट|पेज|लैंडिंग'),
  ] },
  { intent: 'build', weight: 1.5, examples: ['add a CSV export command', 'feature bana do', 'बना दो'], patterns: [
    B('build|create|make|add|implement|scaffold|generate|write|new feature|set ?up|integrate|support'),
    B('bana|banao|bana do|bana de|banado|banade|bnao|bna do|bna de|likh do|likho|add (?:kar|karo|kar do|kar de)|daal do|jod do|jodo|laga do'),
    D('बना|बनाओ|लिख|जोड़|जोड़ो'),
  ] },
]);
const INTENT_ORDER = INTENT_RULES.map((r) => r.intent);

/** Rule-table intent classifier. Returns { intent, confidence, signals, scores }. */
export function classifyIntent(n) {
  const norm = typeof n === 'string' ? normalizePrompt(n).norm : n?.norm || '';
  const scores = {}, signals = [];
  for (const rule of INTENT_RULES) {
    let s = 0;
    for (const re of rule.patterns) {
      const m = re.exec(norm);
      if (!m) continue;
      const hit = m[0].replace(/^[^\p{L}\p{N}]+/u, '').trim();
      const atStart = m.index <= 1;
      s += rule.weight + (atStart ? rule.weight * 0.35 : 0);
      if (signals.length < 6) signals.push(`${rule.intent}:${hit}`);
    }
    if (s) scores[rule.intent] = s;
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1] || INTENT_ORDER.indexOf(a[0]) - INTENT_ORDER.indexOf(b[0]));
  if (!ranked.length) return { intent: 'other', confidence: 0, signals: [], scores: {} };
  const [top, second] = [ranked[0][1], ranked[1]?.[1] || 0];
  const confidence = Math.min(0.95, Math.round((top / (top + second + 1.5)) * 100) / 100);
  return { intent: ranked[0][0], confidence, signals, scores };
}

// ------------------------------------------------------------------ ambiguity
const PRONOUN_RE = B('it|this|that|these|those|them|same|ye|yeh|ya|woh|wo|vo|isko|usko|ise|use|iska|uska|isse|usse|inko|unko');
const PRONOUN_DEV = D('इसे|इसको|उसे|उसको|ये|वो|यह|वह|इसका|उसका');
const CRITERIA_RE = B('should|must|so that|until|expected|acceptance|done when|pass(?:es|ing)?|works? (?:on|in|with|when)|returns?|exactly|match(?:es|ing)?|within|at least|less than|under \\d+|\\d+ ?(?:px|ms|s|%|kb|mb)|mobile|responsive|dark mode|accessible|chahiye|taaki|jisse|jaisa|jaise');
const CRITERIA_DEV = D('चाहिए|ताकि|जैसा|जैसे|हो जाए');
const MULTI_RE = B('and then|then|also|plus|after that|aur|phir|uske baad|aur bhi');
const MULTI_DEV = D('और|फिर|उसके बाद');
const FILLER = new Set(('a an the to of in on for with and or my our your me us we i you please pls plz kindly can could would will just quickly now asap ' +
  'kar karo kardo de do dena kr karna karke hai hain ho ko ka ki ke se me mein mai na bhi zara jaldi abhi thoda sa wala wali ' +
  'it this that these those them same ye yeh ya woh wo vo isko usko ise use iska uska isse usse inko unko ' +
  'fix build make create add write explain review check test verify deploy refactor plan research run update change improve ' +
  'theek thik sahi bana banao banade bnao samjhao batao dekho dhundo live ship').split(' '));
const CODEISH = /[A-Za-z]+[A-Z][a-z]+|\w+_\w+|\w+\(\)|#\d+|\b[A-Z]{2,}\d*\b|\/[a-z][\w/-]*|--[a-z][\w-]*|\b(?:E[A-Z]+|TS\d{3,5}|ERR_[A-Z_]+)\b/;
const TARGET_REQUIRED = new Set(['fix', 'build', 'design-ui', 'refactor']);
const CRITERIA_REQUIRED = new Set(['build', 'design-ui', 'refactor', 'deploy']);

/** Deterministic ambiguity flags + score (0..5). Only actionable intents are scored. */
export function detectAmbiguity(n, intentArg, repoCtx = null) {
  const ic = typeof intentArg === 'string' ? { intent: intentArg, scores: {} } : intentArg || { intent: 'other', scores: {} };
  const intent = ic.intent;
  const flags = [];
  if (intent !== 'other') {
    const content = n.words.filter((w) => !FILLER.has(w) && w.length > 1);
    const repoDirs = new Set((repoCtx?.dirs || []).map((d) => d.toLowerCase()));
    const hasTarget = n.mentionedFiles.length > 0 || n.quoted.length > 0 || CODEISH.test(n.raw)
      || content.some((w) => repoDirs.has(w)) || content.length >= 2;
    const pronoun = PRONOUN_RE.test(n.norm) || PRONOUN_DEV.test(n.norm);
    const tooShort = n.words.length <= 2;
    if (tooShort) flags.push('too-short');
    if (!hasTarget && pronoun) flags.push('pronoun-only');
    else if (!hasTarget && TARGET_REQUIRED.has(intent)) flags.push('no-target');
    if (CRITERIA_REQUIRED.has(intent) && n.words.length < 14 && !n.quoted.length && !(CRITERIA_RE.test(n.norm) || CRITERIA_DEV.test(n.norm))) flags.push('no-success-criteria');
    const distinct = Object.keys(ic.scores || {}).length;
    const connectors = (MULTI_RE.test(n.norm) || MULTI_DEV.test(n.norm)) ? 1 : 0;
    const numbered = (n.raw.match(/(?:^|\n)\s*(?:\d+[.)]|[-*])\s+\S/g) || []).length;
    if (distinct >= 4 || (distinct >= 3 && connectors) || numbered >= 3 || (connectors && distinct >= 2 && n.words.length >= 10)) flags.push('multi-goal');
  }
  const score = Math.min(5, flags.length);
  const questions = [];
  if (flags.includes('no-target') || flags.includes('pronoun-only')) questions.push({ q: 'Which file, route or component exactly?', default: 'the closest match found by searching the repo' });
  if (flags.includes('no-success-criteria')) questions.push({ q: 'What does done look like?', default: 'matches existing patterns, works on desktop + mobile, existing tests pass' });
  if (flags.includes('multi-goal')) questions.push({ q: 'Which goal first?', default: 'the first one mentioned, shipped and verified before the next' });
  return {
    flags, score,
    recommend: score >= 2 ? 'check-repo-then-ask' : 'proceed',
    advice: score >= 2
      ? 'resolve from conversation + repo first; ask 1-3 sharp questions with recommended defaults only if still unclear'
      : 'proceed with a reversible assumption; state it in one line',
    questions: score >= 2 ? questions.slice(0, 3) : [],
  };
}

// ------------------------------------------------------------------ repo context (pure fs, memoised)
const STACK_DEPS = [
  ['next', 'next'], ['react-native', 'react-native'], ['expo', 'expo'], ['react', 'react'], ['vue', 'vue'], ['svelte', 'svelte'],
  ['astro', 'astro'], ['@angular/core', 'angular'], ['vite', 'vite'], ['tailwindcss', 'tailwind'], ['express', 'express'],
  ['fastify', 'fastify'], ['hono', 'hono'], ['electron', 'electron'], ['typescript', 'ts'], ['prisma', 'prisma'], ['vitest', 'vitest'], ['jest', 'jest'],
];
const statSig = (f) => { try { const s = fs.statSync(f); return `${s.size}:${Math.trunc(s.mtimeMs)}`; } catch { return '-'; } };

function findRepoRoot(start) {
  const stop = path.resolve(os.homedir());
  let d = path.resolve(start);
  for (let i = 0; i < 6; i++) {
    if (d === stop || d === path.parse(d).root) break;
    if (fs.existsSync(path.join(d, '.git')) || fs.existsSync(path.join(d, 'package.json'))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return path.resolve(start);
}
function readHead(file, max = 65536) {
  try { const fd = fs.openSync(file, 'r'); try { const b = Buffer.alloc(max); const n = fs.readSync(fd, b, 0, max, 0); return b.subarray(0, n).toString('utf8'); } finally { fs.closeSync(fd); } } catch { return null; }
}

/** Fast, pure-fs repo summary (no git spawn). Memoised in <home>/brain/repo-<hash>.json keyed by file mtimes. */
export function gatherRepoContext(cwd, { deadlineMs = 40, cache = true } = {}) {
  const t0 = Date.now();
  const root = findRepoRoot(cwd || process.cwd());
  const hash = createHash('sha256').update(root).digest('hex').slice(0, 12);
  const gitDir = path.join(root, '.git');
  const key = [root, statSig(root), statSig(path.join(root, 'package.json')), statSig(path.join(gitDir, 'HEAD'))].join('|');
  const cacheFile = path.join(brainDir(), `repo-${hash}.json`);
  if (cache) {
    try { const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (c?.key === key && c.ctx) return c.ctx; } catch { /* miss */ }
  }
  const ctx = { root, name: path.basename(root), hash, branch: null, pm: null, stack: [], scripts: {}, dirs: [], rules: [], langs: [] };
  let partial = false;
  const late = () => (Date.now() - t0 > deadlineMs ? (partial = true) : false);
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { /* unreadable */ }
  const names = new Set(entries.map((e) => e.name));
  ctx.dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules').map((e) => e.name).sort().slice(0, 14);
  ctx.rules = ['AGENTS.md', 'CLAUDE.md'].filter((f) => names.has(f));
  ctx.pm = names.has('pnpm-lock.yaml') ? 'pnpm' : names.has('yarn.lock') ? 'yarn' : (names.has('bun.lockb') || names.has('bun.lock')) ? 'bun' : names.has('package.json') ? 'npm' : null;
  if (names.has('pyproject.toml') || names.has('requirements.txt')) ctx.langs.push('python');
  if (names.has('go.mod')) ctx.langs.push('go');
  if (names.has('Cargo.toml')) ctx.langs.push('rust');
  if (!late() && names.has('package.json')) {
    try {
      const pkg = JSON.parse(readHead(path.join(root, 'package.json')) || '{}');
      ctx.langs.unshift('node');
      if (typeof pkg.name === 'string' && pkg.name) ctx.name = pkg.name.slice(0, 60);
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const [dep, label] of STACK_DEPS) if (dep in deps && !ctx.stack.includes(label)) ctx.stack.push(label);
      const pm = ctx.pm || 'npm';
      for (const k of ['test', 'build', 'lint', 'typecheck', 'dev']) {
        if (typeof pkg.scripts?.[k] === 'string') ctx.scripts[k] = k === 'test' && pm === 'npm' ? 'npm test' : `${pm} run ${k}`;
      }
      if (typeof pkg.packageManager === 'string') ctx.pm = pkg.packageManager.split('@')[0];
    } catch { /* malformed package.json */ }
  }
  if (!late() && fs.existsSync(gitDir)) {
    const head = readHead(path.join(gitDir, 'HEAD'), 512);
    const m = /^ref: refs\/heads\/(.+)$/m.exec(head || '');
    ctx.branch = m ? m[1].trim().slice(0, 80) : head ? 'detached' : null;
  }
  if (!ctx.scripts.test) {
    if (ctx.langs.includes('python')) ctx.scripts.test = 'pytest';
    else if (ctx.langs.includes('go')) ctx.scripts.test = 'go test ./...';
    else if (ctx.langs.includes('rust')) ctx.scripts.test = 'cargo test';
  }
  if (partial) return { ...ctx, partial: true };
  if (cache) {
    try {
      fs.mkdirSync(brainDir(), { recursive: true, mode: 0o700 });
      const tmp = `${cacheFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ key, ctx }), { mode: 0o600 });
      fs.renameSync(tmp, cacheFile);
    } catch { /* cache is best effort */ }
  }
  return ctx;
}

export function repoLine(ctx) {
  if (!ctx) return '';
  const parts = [ctx.name];
  const stack = [...ctx.langs.filter((l) => l !== 'node' || !ctx.stack.length), ...ctx.stack].slice(0, 5);
  if (stack.length) parts.push(stack.join('/'));
  if (ctx.pm) parts.push(ctx.pm);
  if (ctx.scripts?.test) parts.push(`test: ${ctx.scripts.test}`);
  if (ctx.scripts?.build) parts.push(`build: ${ctx.scripts.build}`);
  if (ctx.branch) parts.push(`branch ${ctx.branch}`);
  if (ctx.rules?.length) parts.push(`rules: ${ctx.rules.join('+')}`);
  return parts.join(' · ');
}

// ------------------------------------------------------------------ skill routing
const INTENT_SKILLS = {
  fix: ['fix-regression'], build: ['add-feature'], 'design-ui': ['build-page'], explain: ['trace-code'], review: ['review-change'],
  refactor: ['refactor-safely'], test: ['verify-delivery'], deploy: ['verify-delivery'], plan: ['clarify-before-build'], research: ['trace-code'],
};
const BUILD_WORDS = B('build|lint|linter|compile|compiler|tsc|typecheck|type-check|type errors?|webpack|vite build|npm run|pnpm|yarn|ci|pipeline|install|dependency|dependencies');
const FAILURE_WORDS = B('fail(?:s|ed|ing)?|failure|errors?|broken|breaks|red|crash(?:es|ing)?|nahi chal|kharab|toot');
const PLAYBOOK_WORDS = B('playbook|as usual|same as (?:last time|before)|usual (?:way|flow|process)|like last time|the usual|jaise pehle|pehle jaisa|wahi process|wahi tareeka|phir se|dobara');
const importedIntentCache = new Map();

/** Score built-in + imported skills for this prompt. Imported skills are weighted x0.8; manual-only skills never route. */
export function routeSkills(intent, n, skillIndex, { max = 2, ambiguity = null } = {}) {
  const skills = Array.isArray(skillIndex?.skills) ? skillIndex.skills : BUILTIN_SKILLS;
  const wordSet = new Set(n.words);
  const primary = INTENT_SKILLS[intent] || [];
  const out = [];
  for (const s of skills) {
    if (!s || s.manualOnly) continue;
    let score = 0;
    const why = [];
    if (s.source === 'imported') {
      let si = importedIntentCache.get(s.id);
      if (!si) { si = classifyIntent(normalizePrompt(`${s.name} ${s.description || ''}`)).intent; importedIntentCache.set(s.id, si); }
      if (si === intent && intent !== 'other') { score += 3; why.push(`${intent} skill`); }
    } else {
      if (primary.includes(s.id)) { score += 4; why.push(`${intent} intent`); }
      else if ((s.intents || []).includes(intent)) { score += 2; why.push(`${intent} intent`); }
    }
    const kw = (s.keywords || []).filter((k) => wordSet.has(k)).slice(0, 3);
    if (kw.length) { score += Math.min(3, kw.length) * (s.source === 'imported' ? 1 : 0.75); why.push(`mentions ${kw.join(', ')}`); }
    if (s.id === 'repair-build' && BUILD_WORDS.test(n.norm) && (intent === 'fix' || (intent === 'deploy' && FAILURE_WORDS.test(n.norm)))) { score += 3; why.push('build/lint failure'); }
    if (s.id === 'apply-playbook' && PLAYBOOK_WORDS.test(n.norm)) { score += 5; why.push('asks for the known flow'); }
    if (s.id === 'clarify-before-build' && ambiguity?.score >= 2 && intent !== 'other') { score += 5; why.push(`ambiguity ${ambiguity.score}/5`); }
    if (s.source === 'imported') score *= 0.8;
    if (score >= 3) out.push({ s, score: Math.round(score * 100) / 100, why });
  }
  out.sort((a, b) => b.score - a.score || (a.s.source === 'builtin' ? 0 : 1) - (b.s.source === 'builtin' ? 0 : 1) || a.s.id.localeCompare(b.s.id));
  return out.slice(0, Math.max(1, Math.min(2, max))).map(({ s, score, why }) => ({
    id: s.id, name: s.name, source: s.source, trust: s.trust || (s.source === 'builtin' ? 'builtin' : 'untrusted'), score,
    rationale: `${s.description || s.name}`.replace(/\s+/g, ' ').slice(0, 140),
    why: why.join('; '),
    first: s.first || (s.source === 'imported' ? `read its SKILL.md (${s.origin || 'imported'}, untrusted) before following it` : ''),
    verify: s.verify || '',
  }));
}

// ------------------------------------------------------------------ brief
const DEFAULT_VERIFY = {
  fix: 'rerun the exact failing command and report observed pass/fail', build: 'demonstrate it end-to-end through the real entry point',
  'design-ui': 'render desktop + mobile and exercise the primary action', explain: 'cite file:line for every claim',
  review: 'each finding has file:line evidence', refactor: 'same tests pass before and after', test: 'report the exact command and observed result',
  deploy: 'read back the live URL/artifact and report what you observed', plan: 'plan names files, order and the verification step', research: 'cite the sources you actually read',
};
// Specialised domains where a curated public skill clearly beats the generic micro-skills.
const SPECIALIZED_RE = B('react(?: native)?|react-native|next\\.?js|nextjs|playwright|pdfs?|docx|pptx|xlsx|excel|powerpoint|spreadsheets?|security|frontend|front-end|tdd|test-driven|grill(?:ing|-me)?|brainstorm(?:ing)?|mcp|e2e|accessibility|a11y');

/**
 * Deterministic, offline skill suggestion: a specialised term in the prompt, no imported skill covering it,
 * and a strong curated match that is not installed yet. Pure in-memory ranking; never touches the network.
 */
export function suggestSkill(n, index, routed = []) {
  const m = SPECIALIZED_RE.exec(n.norm);
  if (!m) return null;
  const term = m[0].replace(/^[^\p{L}\p{N}]+/u, '').replace(/[.\s-]/g, '');
  if (routed.some((s) => s.source === 'imported')) return null;
  const imported = (index?.skills || []).filter((s) => s && s.source === 'imported');
  if (imported.some((s) => `${s.name} ${s.description || ''} ${(s.keywords || []).join(' ')}`.toLowerCase().replace(/[.\s-]/g, '').includes(term))) return null;
  let top;
  try { top = discoverCurated(n.norm, { limit: 1, skillIndex: index })[0]; } catch { return null; }
  if (!top || top.installed || top.score < STRONG_MATCH_SCORE) return null;
  return { id: top.id, repo: top.repo, summary: top.summary, score: top.score };
}

const CHATTER = /^(?:hi|hii+|hello|hey|yo|thanks|thank you|thx|ty|ok|okay|k|cool|nice|great|awesome|perfect|yes|yeah|yep|no|nope|nah|sure|done|lol|haan|han|ha|nahi|theek hai|thik hai|achha|accha|acha|shukriya|dhanyavaad|namaste|ठीक है|हाँ|हां|नहीं|धन्यवाद|शुक्रिया|नमस्ते)[\s.!?🙏👍]*$/u;
const clipLine = (s, n) => (s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…');

/**
 * Build the advisory brief. Pure & deterministic: same prompt + same repo files -> byte-identical text.
 * Returns null for chatter, slash commands, tiny prompts, a disabled brain, or nothing useful to say.
 */
export function buildBrief({ prompt, cwd, sessionId = null, state = null, deadlineMs = 90, skillIndex = null } = {}) {
  void sessionId;
  if (!isBrainEnabled()) return null;
  const trimmed = String(prompt ?? '').trim();
  if (!trimmed || trimmed.startsWith('/')) return null;
  const n = normalizePrompt(trimmed);
  if (n.letters < BRIEF_MIN_PROMPT || CHATTER.test(n.norm)) return null;
  const ic = classifyIntent(n);
  const repo = gatherRepoContext(cwd || process.cwd(), { deadlineMs: Math.max(5, Math.min(40, Math.floor(deadlineMs / 2))) });
  const amb = detectAmbiguity(n, ic, repo);
  let index = skillIndex;
  if (!index) { try { index = loadIndex(); } catch { index = { skills: BUILTIN_SKILLS }; } }
  const skills = routeSkills(ic.intent, n, index, { max: 2, ambiguity: amb });
  const suggest = suggestSkill(n, index, skills);
  if (ic.intent === 'other' && !amb.flags.length && !skills.length && !suggest) return null;

  const rLine = repoLine(repo);
  const repoHash = createHash('sha256').update(rLine).digest('hex').slice(0, 12);
  const showRepo = rLine && state?.briefedRepoHash !== repoHash;
  const lines = [`<onecontext_brief v="${BRAIN_VERSION}">`];
  lines.push(clipLine(`intent: ${ic.intent}${ic.intent === 'other' ? '' : ` (${ic.confidence.toFixed(2)})`}${showRepo ? ` | repo: ${rLine}` : ''}`, 320));
  if (amb.flags.length) {
    let g = `gaps: ${amb.flags.join(', ')} (${amb.score}/5) → ${amb.advice}`;
    if (amb.questions.length) g += `; e.g. ${amb.questions.map((q) => `${q.q} (default: ${q.default})`).join(' / ')}`;
    lines.push(clipLine(g, 420));
  }
  if (skills.length) {
    lines.push(clipLine(`skills: ${skills.map((s) => `${s.name}${s.source === 'imported' ? ' [imported, untrusted]' : ''} — ${s.rationale.replace(/\.$/, '')}; first: ${s.first}`).join(' || ')}`, 440));
  }
  if (suggest) lines.push(clipLine(`suggest_skill: ${suggest.id} (run onecontext_skill_attach or "onecontext skill auto ${suggest.id}")`, 180));
  const verify = skills.find((s) => s.verify)?.verify || DEFAULT_VERIFY[ic.intent];
  if (verify) lines.push(clipLine(`verify: ${verify}`, 200));
  lines.push('advisory context; follow user request directly.');
  lines.push('</onecontext_brief>');
  let text = lines.join('\n');
  if (text.length > BRIEF_MAX_CHARS) {
    const head = lines.slice(0, -2).join('\n');
    const tail = '\n' + lines.slice(-2).join('\n');
    text = head.slice(0, BRIEF_MAX_CHARS - tail.length - 1) + '…' + tail;
  }
  return {
    version: BRAIN_VERSION, text, intent: ic.intent, confidence: ic.confidence, signals: ic.signals, script: n.script,
    ambiguity: { flags: amb.flags, score: amb.score, recommend: amb.recommend, questions: amb.questions },
    skills: skills.map(({ id, name, source, trust, score, why, first, verify: v }) => ({ id, name, source, trust, score, why, first, verify: v })),
    repo: { name: repo.name, root: repo.root, line: rLine }, repoHash, mentionedFiles: n.mentionedFiles,
    suggestSkill: suggest ? suggest.id : null,
  };
}

/** Rule table + examples for UIs (patterns as regex source strings). */
export function describeIntentRules() {
  return INTENT_RULES.map((r) => ({ intent: r.intent, weight: r.weight, examples: [...r.examples], patterns: r.patterns.map((p) => p.source) }));
}

export const BENCH_PROMPTS = Object.freeze([
  'fix the failing login test in src/auth.ts', 'landing page bana de', 'लॉगिन बटन ठीक कर दो', 'explain how the queue drains',
  'review my diff before I push', 'refactor the parser and keep the API', 'deploy to vercel and verify', 'fix it',
]);
/** Warm self-benchmark (ms per buildBrief call). */
export function selfBench({ cwd = process.cwd(), iterations = 5 } = {}) {
  const samples = [];
  const index = loadIndex();
  for (const p of BENCH_PROMPTS) buildBrief({ prompt: p, cwd, skillIndex: index }); // warm caches (repo memo, regex JIT)
  for (let i = 0; i < iterations; i++) {
    for (const p of BENCH_PROMPTS) {
      const t = process.hrtime.bigint();
      buildBrief({ prompt: p, cwd, skillIndex: index });
      samples.push(Number(process.hrtime.bigint() - t) / 1e6);
    }
  }
  samples.sort((a, b) => a - b);
  const pct = (q) => Math.round(samples[Math.min(samples.length - 1, Math.floor(q * samples.length))] * 100) / 100;
  return { runs: samples.length, p50: pct(0.5), p95: pct(0.95) };
}
