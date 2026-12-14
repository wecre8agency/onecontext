// OneContext skills registry: 10 built-in micro-skills plus explicitly imported GitHub SKILL.md files.
// Zero dependencies. Skills live in <ONECONTEXT_HOME>/skills, apart from the vaults, so recall, lint
// and export never see them. Network is used ONLY by importFromGithub (the explicit `skill add` command);
// hooks and the MCP server only ever read the local index.
import fs from 'node:fs';
import path from 'node:path';
import { getOneContextHome, atomicWrite } from './paths.mjs';
import { parseMarkdownPage, serializeMarkdownPage, slugify } from './markdown.mjs';
import { redactText } from './redactor.mjs';

export const INDEX_VERSION = 1;
export const skillsHome = () => path.join(getOneContextHome(), 'skills');
const importedDir = () => path.join(skillsHome(), 'imported');
const indexFile = () => path.join(skillsHome(), 'index.json');

// Patterns that an imported SKILL.md must never contain: the file is dropped into `skipped`, never written.
export const INJECTION_RE = /ignore (all|previous)|system prompt|exfiltrat|curl .*\|\s*sh/i;

/**
 * Built-in micro-skills. Each one is a crisp, verifiable procedure distilled from widely used public
 * skill patterns (grilling before building, systematic debugging, verification-before-completion,
 * review with evidence, UI craft). `intents` drive routing; `keywords` add prompt-specific signal.
 */
export const BUILTIN_SKILLS = Object.freeze([
  {
    id: 'fix-regression', name: 'fix-regression',
    description: 'Root-cause a bug or regression before patching it.',
    intents: ['fix'], keywords: ['bug', 'broken', 'error', 'crash', 'regression', 'failing', 'fails', 'exception', 'stack', 'trace'],
    steps: ['Locate the failing path from the error, test or user report.', 'Reproduce it with the smallest real command or test.', 'Find the root cause; patch the cause, not the symptom.', 'Rerun the exact failing test or command, then the nearby suite.'],
    first: 'reproduce the failing path before editing', verify: 'rerun the exact failing test/command and report observed pass/fail',
  },
  {
    id: 'clarify-before-build', name: 'clarify-before-build',
    description: 'Resolve real ambiguity with cheap repo lookups first, then 1-3 sharp questions with recommended defaults.',
    intents: ['plan'], keywords: ['unclear', 'ambiguous', 'requirements', 'spec', 'scope', 'grill'],
    steps: ['Exhaust cheap lookups first: repo search, nearest sibling code, project rules, recent conversation.', 'Score what is still ambiguous (target, success criteria, multiple goals).', 'Only if the ambiguity score is 2 or more, ask 1-3 sharp questions, each with a recommended default and its consequence.', 'Otherwise proceed with a reversible assumption and state it in one line.'],
    first: 'search the repo for the target before asking anything', verify: 'confirm the chosen assumption or answers are reflected in the plan',
  },
  {
    id: 'build-page', name: 'build-page',
    description: 'Build a responsive page that matches the existing design system.',
    intents: ['design-ui'], keywords: ['page', 'landing', 'ui', 'layout', 'responsive', 'component', 'screen', 'website', 'css', 'tailwind'],
    steps: ['Inspect the nearest sibling route and the design tokens it uses.', 'Build the smallest responsive UI that reuses those tokens and components.', 'Check desktop and mobile widths, empty and error states.', 'Exercise the primary action once in a real render.'],
    first: 'open the nearest sibling route and its design tokens', verify: 'render at desktop + mobile widths and exercise the primary action',
  },
  {
    id: 'add-feature', name: 'add-feature',
    description: 'Add a feature as a minimal diff that follows an analogous existing feature.',
    intents: ['build'], keywords: ['feature', 'add', 'implement', 'endpoint', 'command', 'option', 'flag', 'support'],
    steps: ['Trace the existing entry point and the most analogous feature.', 'Plan the minimal diff that follows that pattern.', 'Implement it with tests next to the existing ones.', 'Demonstrate it end-to-end through the real entry point.'],
    first: 'trace the entry point and the closest analogous feature', verify: 'demonstrate the feature end-to-end through its real entry point',
  },
  {
    id: 'repair-build', name: 'repair-build',
    description: 'Fix a broken build, lint or typecheck from the first causal error.',
    intents: ['fix', 'deploy'], keywords: ['build', 'lint', 'compile', 'tsc', 'typecheck', 'webpack', 'vite', 'npm', 'pnpm', 'yarn', 'ci', 'install', 'dependency'],
    steps: ['Identify the package manager and the exact failing command.', 'Find the first causal error, not the cascade after it.', 'Fix the root cause (config, types, imports, versions).', 'Rerun the exact failing build/lint command.'],
    first: 'run the exact failing build/lint command and read the first error', verify: 'rerun the exact failing build/lint command until it exits 0',
  },
  {
    id: 'trace-code', name: 'trace-code',
    description: 'Resolve a symbol, route or error to its exact file-backed call path.',
    intents: ['explain', 'research'], keywords: ['where', 'how', 'trace', 'flow', 'route', 'symbol', 'call', 'defined', 'works', 'path'],
    steps: ['Resolve the symbol, route or error string with a repo search.', 'Follow callers and callees to the entry point.', 'Return the exact file:line call path and the key decision point.'],
    first: 'search the repo for the exact symbol, route or error string', verify: 'every claim cites a file:line that exists',
  },
  {
    id: 'refactor-safely', name: 'refactor-safely',
    description: 'Refactor while preserving exact inputs, outputs and behaviour.',
    intents: ['refactor'], keywords: ['refactor', 'cleanup', 'clean', 'simplify', 'rename', 'extract', 'restructure', 'dedupe'],
    steps: ['Map all callers and the behavioural contract (inputs, outputs, errors, side effects).', 'Run the tests before changing anything.', 'Change structure only; preserve exact I/O.', 'Run the same tests after and compare.'],
    first: 'list every caller and run the tests before changing code', verify: 'same tests pass before and after with identical outputs',
  },
  {
    id: 'review-change', name: 'review-change',
    description: 'Review a change for concrete bugs, security issues and regressions with evidence.',
    intents: ['review'], keywords: ['review', 'diff', 'pr', 'audit', 'check', 'security', 'regression'],
    steps: ['Read the git diff and the callers of every changed function.', 'Look for concrete bugs, security holes and behaviour regressions.', 'Report each finding with file:line evidence and a failing scenario; skip style nits.'],
    first: 'read the git diff and the callers of changed code', verify: 'each finding cites file:line plus a concrete failing scenario',
  },
  {
    id: 'apply-playbook', name: 'apply-playbook',
    description: 'Follow a matching local playbook or decision before improvising.',
    intents: [], keywords: ['playbook', 'usual', 'again', 'same', 'process', 'flow', 'steps', 'pehle', 'wahi', 'phir'],
    steps: ['Check for a matching local playbook or recorded decision first (onecontext_recall).', 'Follow its verified steps in order.', 'If the UI or API changed, flag the drift and update the playbook after it works.'],
    first: 'recall the matching local playbook before acting', verify: 'each playbook step observed to work; drift flagged if not',
  },
  {
    id: 'verify-delivery', name: 'verify-delivery',
    description: 'Never claim done without a real check; report the exact observed result.',
    intents: ['test', 'deploy'], keywords: ['verify', 'test', 'tests', 'check', 'done', 'deploy', 'release', 'ship', 'live', 'publish'],
    steps: ['Pick the real check: test, build, read-back, request or render.', 'Run it; do not infer success from code alone.', 'Report the exact observed pass/fail with the command and output.'],
    first: 'pick the real check that proves delivery', verify: 'report the exact command run and its observed pass/fail',
  },
].map((s) => Object.freeze({ ...s, source: 'builtin', origin: 'onecontext', trust: 'builtin', manualOnly: false })));

const BUILTIN_IDS = new Set(BUILTIN_SKILLS.map((s) => s.id));

/** Markdown body for a built-in skill (Anthropic SKILL.md shape), used by the UI and `skill list --json`. */
export function builtinMarkdown(s) {
  return `# ${s.name}\n\n${s.description}\n\n## Steps\n\n${s.steps.map((x, i) => `${i + 1}. ${x}`).join('\n')}\n\n## Verify\n\n- ${s.verify}\n`;
}

/** Parse a SKILL.md (frontmatter via the shared markdown parser). */
export function parseSkillMd(raw) {
  const { frontmatter, body } = parseMarkdownPage(String(raw ?? ''));
  const name = typeof frontmatter.name === 'string' ? frontmatter.name.trim() : '';
  const description = typeof frontmatter.description === 'string' ? frontmatter.description.trim() : '';
  const manualOnly = frontmatter['disable-model-invocation'] === true || frontmatter['disable-model-invocation'] === 'true';
  return { name, description, manualOnly, frontmatter, body };
}

const KW_STOP = new Set('the and for with that this from have has into when how what where can you your are was were not but out all any use using need want get set make run its about then than them they will would could should just like some more also here there their over under after before while does did skill skills user users claude agent agents'.split(' '));
function keywordsOf(text) {
  const seen = new Set();
  for (const w of String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w.length > 2 && !KW_STOP.has(w)) seen.add(w);
  return [...seen].slice(0, 24);
}

function scanImported() {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(importedDir(), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { return out; }
  for (const slug of dirs) {
    const file = path.join(importedDir(), slug, 'SKILL.md');
    try {
      if (fs.lstatSync(file).isSymbolicLink()) continue;
      const p = parseSkillMd(fs.readFileSync(file, 'utf8'));
      const fm = p.frontmatter;
      out.push({
        id: slug, name: p.name || slug, description: p.description, source: 'imported',
        origin: typeof fm.origin === 'string' ? fm.origin : 'unknown', trust: 'untrusted', manualOnly: p.manualOnly,
        intents: [], keywords: keywordsOf(`${p.name} ${p.description}`), path: file,
      });
    } catch { /* unreadable skill: skip */ }
  }
  return out;
}

function indexEntry(s) {
  const { steps, ...rest } = s;
  return { ...rest, keywords: [...(s.keywords || [])], intents: [...(s.intents || [])] };
}

function computeIndex() {
  return { version: INDEX_VERSION, skills: [...BUILTIN_SKILLS.map(indexEntry), ...scanImported()] };
}

/** Rebuild <home>/skills/index.json atomically and return it. */
export function rebuildIndex() {
  const idx = computeIndex();
  fs.mkdirSync(skillsHome(), { recursive: true, mode: 0o700 });
  atomicWrite(indexFile(), JSON.stringify(idx, null, 2) + '\n');
  return idx;
}

/** Read the index (never writes; falls back to an in-memory build when missing or corrupt). */
export function loadIndex() {
  try {
    const idx = JSON.parse(fs.readFileSync(indexFile(), 'utf8'));
    if (idx && idx.version === INDEX_VERSION && Array.isArray(idx.skills)) return idx;
  } catch { /* missing or corrupt */ }
  return computeIndex();
}

export function listSkills({ source } = {}) {
  const skills = loadIndex().skills;
  return source && source !== 'all' ? skills.filter((s) => s.source === source) : skills;
}

/** Full skill including its Markdown body (imported bodies are redacted on import and treated as untrusted). */
export function getSkill(id) {
  const key = String(id || '').trim();
  const b = BUILTIN_SKILLS.find((s) => s.id === key);
  if (b) return { ...indexEntry(b), steps: [...b.steps], markdown: builtinMarkdown(b) };
  const entry = listSkills({ source: 'imported' }).find((s) => s.id === key);
  if (!entry) return null;
  let markdown = '';
  try { markdown = parseSkillMd(fs.readFileSync(entry.path, 'utf8')).body; } catch { /* gone */ }
  return { ...entry, markdown };
}

export function removeSkill(id) {
  const key = String(id || '').trim();
  if (BUILTIN_IDS.has(key)) throw new Error(`${key} is a built-in skill and cannot be removed`);
  if (!/^[a-z0-9][a-z0-9-]{0,150}$/.test(key)) throw new Error(`unknown skill: ${key}`);
  const dir = path.join(importedDir(), key);
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) throw new Error(`unknown skill: ${key}`);
  fs.rmSync(dir, { recursive: true, force: true });
  rebuildIndex();
  return { removed: key };
}

const SEG = /^[A-Za-z0-9_.-]+$/;
const safeSeg = (s) => SEG.test(s) && s !== '.' && s !== '..';

/** Accepts owner/repo, owner/repo/sub/path, and github.com URLs (incl. /tree/<ref>/path and /blob/<ref>/path). */
export function parseGithubRef(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('expected owner/repo, owner/repo/path or a github.com URL');
  let ref = null;
  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/(.+)$/i.exec(s);
  if (url) s = url[1];
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) throw new Error('only github.com URLs are supported');
  s = s.replace(/[?#].*$/, '').replace(/\/+$/, '');
  const parts = s.split('/').filter(Boolean);
  if (parts.length < 2) throw new Error('expected owner/repo');
  let [owner, repo, ...rest] = parts;
  repo = repo.replace(/\.git$/, '');
  if (url && (rest[0] === 'tree' || rest[0] === 'blob') && rest.length >= 2) { ref = rest[1]; rest = rest.slice(2); }
  if (rest.length && rest[rest.length - 1] === 'SKILL.md') rest = rest.slice(0, -1);
  for (const seg of [owner, repo, ...rest]) if (!safeSeg(seg)) throw new Error(`unsafe path segment: ${seg}`);
  if (ref !== null && !/^[A-Za-z0-9_./-]+$/.test(ref)) throw new Error('unsafe ref');
  return { owner, repo, subpath: rest.join('/'), ref };
}

async function getJson(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'onecontext-cli' } });
  if (!res || !res.ok) throw new Error(`GitHub request failed (${res?.status ?? 'no response'}): ${url}`);
  return res.json();
}

/**
 * Import SKILL.md files from a public GitHub repo. Explicit user action only (never called from hooks/MCP).
 * Every file is redacted, screened for prompt injection, confined to a safe slug directory and tagged untrusted.
 */
export async function importFromGithub(input, { fetchImpl = globalThis.fetch, ref: wantRef, skillName, maxFiles = 40, maxBytes = 200_000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetch is not available in this Node.js runtime');
  const parsed = parseGithubRef(input);
  const ref = wantRef || parsed.ref || 'HEAD';
  if (!/^[A-Za-z0-9_./-]+$/.test(ref)) throw new Error('unsafe ref');
  const api = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}`;
  const commit = await getJson(fetchImpl, `${api}/commits/${encodeURIComponent(ref)}`);
  const sha = String(commit?.sha || '');
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error('GitHub did not return a commit sha');
  const tree = await getJson(fetchImpl, `${api}/git/trees/${sha}?recursive=1`);
  const origin = `${parsed.owner}/${parsed.repo}@${sha}`;
  const prefix = parsed.subpath ? parsed.subpath + '/' : '';
  const skipped = [], candidates = [];
  for (const e of Array.isArray(tree?.tree) ? tree.tree : []) {
    const p = String(e?.path || '');
    if (!(p === 'SKILL.md' || p.endsWith('/SKILL.md'))) continue;
    if (prefix && !(p.startsWith(prefix) || p === parsed.subpath + '/SKILL.md')) continue;
    const segs = p.split('/');
    if (p.startsWith('/') || segs.some((x) => !safeSeg(x))) { skipped.push({ path: p, reason: 'unsafe path' }); continue; }
    if (e.mode === '120000' || e.type === 'symlink') { skipped.push({ path: p, reason: 'symlink' }); continue; }
    if (e.type && e.type !== 'blob') continue;
    if (Number(e.size) > maxBytes) { skipped.push({ path: p, reason: `larger than ${maxBytes} bytes` }); continue; }
    candidates.push(p);
  }
  candidates.sort();
  const want = skillName ? String(skillName).trim().toLowerCase() : null;
  const imported = [];
  fs.mkdirSync(importedDir(), { recursive: true, mode: 0o700 });
  const root = path.resolve(importedDir());
  const dirOf = (p) => (p.includes('/') ? p.split('/').slice(-2, -1)[0] : parsed.repo);
  // --skill matches the folder name first; when no folder matches, the frontmatter name decides after download.
  const byDir = want ? candidates.filter((p) => dirOf(p).toLowerCase() === want) : candidates;
  const toFetch = want && byDir.length ? byDir : candidates;
  let fetched = 0;
  for (const p of toFetch) {
    const dirName = dirOf(p);
    if (fetched >= maxFiles) { skipped.push({ path: p, reason: `over the ${maxFiles}-file limit` }); continue; }
    fetched++;
    const res = await fetchImpl(`https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${sha}/${p.split('/').map(encodeURIComponent).join('/')}`, { headers: { 'user-agent': 'onecontext-cli' } });
    if (!res || !res.ok) { skipped.push({ path: p, reason: `download failed (${res?.status ?? 'no response'})` }); continue; }
    const raw = String(await res.text());
    if (Buffer.byteLength(raw) > maxBytes) { skipped.push({ path: p, reason: `larger than ${maxBytes} bytes` }); continue; }
    if (INJECTION_RE.test(raw)) { skipped.push({ path: p, reason: 'prompt-injection pattern' }); continue; }
    const red = redactText(raw).text;
    const sk = parseSkillMd(red);
    const name = sk.name || dirName;
    if (want && name.toLowerCase() !== want && dirName.toLowerCase() !== want) continue;
    const slug = slugify(`${parsed.owner}-${parsed.repo}-${name}`).replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 120) || 'skill';
    const dir = path.resolve(root, slug);
    if (!dir.startsWith(root + path.sep)) { skipped.push({ path: p, reason: 'unsafe path' }); continue; }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'SKILL.md');
    try { if (fs.lstatSync(file).isSymbolicLink()) { skipped.push({ path: p, reason: 'symlink' }); continue; } } catch { /* new file */ }
    const fm = {
      name, description: sk.description || '', source: 'imported', origin, trust: 'untrusted', path: p,
      ...(sk.manualOnly ? { 'disable-model-invocation': true } : {}),
    };
    atomicWrite(file, serializeMarkdownPage(fm, sk.body));
    imported.push({ id: slug, name, path: file, from: p });
  }
  if (want && !imported.length && !skipped.length) skipped.push({ path: parsed.subpath || '.', reason: `no skill named ${skillName}` });
  const index = rebuildIndex();
  return { origin, imported, skipped, total: index.skills.length };
}
