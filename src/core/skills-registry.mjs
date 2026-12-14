// OneContext skills registry: 10 built-in micro-skills, a curated catalog of trusted public skill repos,
// and explicitly imported GitHub SKILL.md files. Zero dependencies. Skills live in <ONECONTEXT_HOME>/skills,
// apart from the vaults, so recall, lint and export never see them. Network is used ONLY by
// importFromGithub / discoverSkills({ includeGithub }) / autoAttachSkill (explicit `skill add|find|auto`,
// the onecontext_skill_attach MCP tool and the UI attach button). Hooks never touch the network:
// the brief only ranks the in-memory CURATED_CATALOG via discoverCurated.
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
        ...(typeof fm.path === 'string' && fm.path ? { sourcePath: fm.path } : {}),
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

// ------------------------------------------------------------------ auto-discovery (curated + GitHub search)
/**
 * Curated, high-signal skill catalog: real public repos and the exact folder each SKILL.md lives in
 * (verified against the GitHub tree). `trusted` means "curated source", not "pre-approved content":
 * attached files still go through redaction, injection screening and path confinement, and are tagged untrusted.
 */
const C = (id, repo, dir, tags, summary) => Object.freeze({
  id, name: dir.split('/').pop(), repo, path: dir, skillName: dir.split('/').pop(), tags: Object.freeze(tags), summary, trusted: true,
});
export const CURATED_CATALOG = Object.freeze([
  C('superpowers-brainstorming', 'obra/superpowers', 'skills/brainstorming', ['brainstorming', 'brainstorm', 'ideation', 'ideas', 'idea', 'design-exploration'], 'Turn a rough idea into a validated design through structured questioning before any code.'),
  C('superpowers-systematic-debugging', 'obra/superpowers', 'skills/systematic-debugging', ['debugging', 'debug', 'bug', 'root-cause', 'troubleshooting', 'troubleshoot'], 'Four-phase root-cause debugging: investigate, analyse patterns, test a hypothesis, then fix.'),
  C('superpowers-test-driven-development', 'obra/superpowers', 'skills/test-driven-development', ['tdd', 'test-driven', 'red-green', 'unit-tests', 'test-first'], 'Red-green-refactor: write the failing test first, watch it fail, then make it pass.'),
  C('superpowers-verification-before-completion', 'obra/superpowers', 'skills/verification-before-completion', ['verification', 'verify', 'completion', 'evidence', 'done'], 'Never claim done without running the real check and reading its output.'),
  C('superpowers-writing-plans', 'obra/superpowers', 'skills/writing-plans', ['planning', 'plan', 'implementation-plan', 'roadmap', 'breakdown'], 'Write a bite-sized implementation plan with exact files, steps and verification.'),
  C('superpowers-requesting-code-review', 'obra/superpowers', 'skills/requesting-code-review', ['code-review', 'review-request', 'pull-request'], 'Request a focused code review against the plan before merging.'),
  C('mattpocock-grill-me', 'mattpocock/skills', 'skills/productivity/grill-me', ['grilling', 'grill', 'grill-me', 'interview', 'stress-test', 'clarification', 'clarify', 'questions'], 'Get relentlessly interviewed about a plan until every branch of the decision tree is resolved.'),
  C('mattpocock-to-spec', 'mattpocock/skills', 'skills/engineering/to-spec', ['requirements', 'spec', 'specification', 'prd', 'clarification', 'scope'], 'Turn a conversation or idea into a crisp, implementable spec.'),
  C('mattpocock-diagnosing-bugs', 'mattpocock/skills', 'skills/engineering/diagnosing-bugs', ['diagnosing', 'diagnose', 'bug', 'debugging', 'repro'], 'Diagnose a bug methodically from a minimal reproduction.'),
  C('vercel-react-best-practices', 'vercel-labs/agent-skills', 'skills/react-best-practices', ['react', 'nextjs', 'next', 'rsc', 'hooks', 'performance', 'bundle', 'jsx'], 'Vercel React and Next.js performance rules: data fetching, re-renders, bundle size.'),
  C('vercel-composition-patterns', 'vercel-labs/agent-skills', 'skills/composition-patterns', ['react', 'composition', 'components', 'compound-components', 'props', 'component-api'], 'React composition patterns that scale: compound components, context, no boolean-prop sprawl.'),
  C('vercel-web-design-guidelines', 'vercel-labs/agent-skills', 'skills/web-design-guidelines', ['web-design', 'accessibility', 'a11y', 'ux', 'ui-review', 'guidelines', 'audit'], 'Review UI code against the Web Interface Guidelines (accessibility, forms, motion, copy).'),
  C('vercel-react-native-skills', 'vercel-labs/agent-skills', 'skills/react-native-skills', ['react-native', 'expo', 'mobile', 'ios', 'android'], 'React Native and Expo performance and architecture rules.'),
  C('anthropic-frontend-design', 'anthropics/skills', 'skills/frontend-design', ['frontend', 'frontend-design', 'ui', 'landing', 'website', 'css', 'design', 'web-ui'], 'Distinctive, production-grade frontend design that avoids generic templated looks.'),
  C('anthropic-webapp-testing', 'anthropics/skills', 'skills/webapp-testing', ['playwright', 'e2e', 'browser-testing', 'webapp', 'screenshot', 'end-to-end'], 'Test local web apps with Playwright: drive the UI, capture screenshots and logs.'),
  C('anthropic-pdf', 'anthropics/skills', 'skills/pdf', ['pdf', 'pdfs', 'forms', 'extract-text', 'merge-pdf'], 'Read, extract, fill, merge, split and create PDF files.'),
  C('anthropic-docx', 'anthropics/skills', 'skills/docx', ['docx', 'word', 'word-document', 'tracked-changes'], 'Create and edit Word .docx documents, including tracked changes and comments.'),
  C('anthropic-pptx', 'anthropics/skills', 'skills/pptx', ['pptx', 'powerpoint', 'slides', 'deck', 'presentation'], 'Create and edit PowerPoint .pptx decks and layouts.'),
  C('anthropic-xlsx', 'anthropics/skills', 'skills/xlsx', ['xlsx', 'excel', 'spreadsheet', 'formulas', 'csv'], 'Create and edit Excel spreadsheets with formulas, formatting and charts.'),
  C('anthropic-mcp-builder', 'anthropics/skills', 'skills/mcp-builder', ['mcp', 'mcp-server', 'model-context-protocol', 'tool-server'], 'Build high-quality MCP servers that expose tools to LLM agents.'),
  C('anthropic-skill-creator', 'anthropics/skills', 'skills/skill-creator', ['skill-creator', 'authoring', 'create-skill', 'write-skill'], 'Create, test and improve agent skills (SKILL.md) with evals.'),
  C('ecc-security-review', 'affaan-m/ECC', 'skills/security-review', ['security', 'security-review', 'vulnerabilities', 'owasp', 'secrets', 'auth', 'appsec'], 'Security review checklist: auth, input validation, secrets, injection and dependencies.'),
  C('ecc-continuous-learning', 'affaan-m/ECC', 'skills/continuous-learning', ['continuous-learning', 'learning', 'instincts', 'patterns', 'self-improve'], 'Extract reusable patterns from sessions and turn them into learned skills.'),
  C('ecc-nextjs-turbopack', 'affaan-m/ECC', 'skills/nextjs-turbopack', ['nextjs', 'next', 'turbopack', 'app-router'], 'Next.js with Turbopack: app router, builds and dev-server patterns.'),
  C('ecc-api-design', 'affaan-m/ECC', 'skills/api-design', ['api', 'api-design', 'rest', 'endpoints', 'pagination'], 'REST API design: resources, status codes, pagination, errors and versioning.'),
  C('gstack-office-hours', 'garrytan/gstack', 'office-hours', ['office-hours', 'startup', 'product', 'founder', 'idea', 'yc'], 'YC-style office hours: pressure-test a product idea before building it.'),
  C('gstack-review', 'garrytan/gstack', 'review', ['code-review', 'review', 'pre-landing', 'diff', 'pr'], 'Pre-landing code review of the diff for bugs, safety and scope.'),
  C('gstack-qa', 'garrytan/gstack', 'qa', ['qa', 'browser-qa', 'test-site', 'dogfood', 'bugs'], 'QA a running site in a real browser, find bugs and fix them with evidence.'),
  C('bmad-agent-pm', 'bmad-code-org/BMAD-METHOD', 'skills/method/bmad-agent-pm', ['product-spec', 'prd', 'product', 'requirements', 'pm', 'product-manager'], 'BMAD product-manager agent: PRDs, epics and stories from a product brief.'),
  C('bmad-agent-architect', 'bmad-code-org/BMAD-METHOD', 'skills/method/bmad-agent-architect', ['architecture', 'architect', 'system-design', 'tech-stack', 'design-doc'], 'BMAD architect agent: system architecture and technical decisions from a PRD.'),
]);

const DISCOVER_STOP = new Set('a an the and or for with to of in on my our your me i we you it this that please pls skill skills claude agent agents md need want use using find attach add install get some any best good help how what which can do make'.split(' '));
const stem = (w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
/** Lower-case query tokens; "next.js" -> "nextjs", hyphenated words also contribute their parts. */
function discoverTokens(query) {
  const s = String(query ?? '').normalize('NFKC').toLowerCase().replace(/([a-z0-9])\.([a-z0-9])/g, '$1$2');
  const out = [];
  for (const w of s.split(/[^a-z0-9+#-]+/)) {
    const t = w.replace(/^-+|-+$/g, '');
    if (t.length < 2 || DISCOVER_STOP.has(t)) continue;
    if (!out.includes(t)) out.push(t);
    if (t.includes('-')) for (const p of t.split('-')) if (p.length > 1 && !DISCOVER_STOP.has(p) && !out.includes(p)) out.push(p);
  }
  return out.slice(0, 16);
}
const CURATED_INDEX = CURATED_CATALOG.map((e) => ({
  e,
  tags: new Set(e.tags.map(stem)),
  tagParts: new Set(e.tags.flatMap((t) => t.split('-')).filter((p) => p.length > 1).map(stem)),
  nameParts: new Set(e.skillName.split('-').map(stem)),
  summary: new Set(keywordsOf(e.summary).map(stem)),
}));

/** Which curated entries are already imported locally (origin repo + source folder or name). */
function installedIdFor(e, imported) {
  const [owner, repo] = e.repo.split('/');
  const want = e.skillName.toLowerCase();
  const slugGuess = slugify(`${owner}-${repo}-${e.skillName}`).replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  for (const s of imported) {
    const sameRepo = typeof s.origin === 'string' && s.origin.toLowerCase().startsWith(`${e.repo.toLowerCase()}@`);
    if (s.id === slugGuess && sameRepo) return s.id;
    if (!sameRepo) continue;
    const dir = typeof s.sourcePath === 'string' ? s.sourcePath.split('/').slice(-2, -1)[0] : null;
    if ((dir && dir.toLowerCase() === want) || String(s.name || '').toLowerCase() === want) return s.id;
  }
  return null;
}

const MIN_CURATED_SCORE = 2;
export const STRONG_MATCH_SCORE = 4;

/**
 * Pure, synchronous, in-memory ranking of CURATED_CATALOG (no network, no disk writes). Safe for hooks.
 * Returns [{ id, name, repo, path, skillName, tags, summary, trusted, source: 'curated', score, installed, installedId }].
 */
export function discoverCurated(query, { limit = 6, skillIndex = null } = {}) {
  const raw = String(query ?? '').trim().toLowerCase();
  const toks = discoverTokens(raw);
  if (!toks.length && !raw) return [];
  const imported = (Array.isArray(skillIndex?.skills) ? skillIndex.skills : listSkills()).filter((s) => s && s.source === 'imported');
  const stems = toks.map(stem);
  const scored = [];
  CURATED_INDEX.forEach(({ e, tags, tagParts, nameParts, summary }, order) => {
    let score = 0;
    if (raw === e.id || raw === e.skillName || raw === `${e.repo}/${e.path}`.toLowerCase()) score += 100;
    for (const t of stems) {
      if (tags.has(t)) score += 4;
      else if (nameParts.has(t)) score += 3;
      else if (tagParts.has(t)) score += 2;
      else if (t.length >= 4 && [...tags].some((g) => g.length >= 4 && (g.startsWith(t) || t.startsWith(g)))) score += 2;
      else if (summary.has(t)) score += 0.5;
    }
    for (let i = 0; i + 1 < stems.length; i++) if (tags.has(`${stems[i]}-${stems[i + 1]}`)) score += 3;
    if (score >= MIN_CURATED_SCORE) scored.push({ e, score, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, Math.max(1, Number(limit) || 6)).map(({ e, score }) => {
    const installedId = installedIdFor(e, imported);
    return { ...e, tags: [...e.tags], source: 'curated', score, installed: !!installedId, installedId };
  });
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CURATED_REPOS = new Set(CURATED_CATALOG.map((e) => e.repo.toLowerCase()));
const cleanText = (s, n) => {
  const t = redactText(String(s ?? '')).text.replace(/[\u0000-\u001f\u007f<>`]/g, ' ').replace(/\s+/g, ' ').trim();
  return INJECTION_RE.test(t) ? '' : t.slice(0, n);
};

/**
 * Discover skills for a topic. Curated catalog first (instant, offline). With includeGithub, and only when the
 * curated top score is weak or there are fewer than `limit` hits, GitHub repository search adds untrusted
 * `owner/repo` candidates. Network failures degrade to curated results (github.ok === false).
 */
export async function discoverSkills(query, { fetchImpl = globalThis.fetch, includeGithub = false, limit = 6, skillIndex = null } = {}) {
  const q = String(query ?? '').trim();
  if (!q) throw new Error('query is required');
  const max = Math.min(20, Math.max(1, Number(limit) || 6));
  const curated = discoverCurated(q, { limit: max, skillIndex });
  const skillsSh = { queried: false, ok: null };
  const github = { queried: false, ok: null };
  const out = [...curated];
  const weak = !curated.length || curated[0].score < STRONG_MATCH_SCORE;
  const knownKeys = new Set(out.map((c) => `${c.repo.toLowerCase()}::${(c.skillName || '').toLowerCase()}`));
  const knownRepos = new Set(out.map((c) => c.repo.toLowerCase()));
  const imported = (Array.isArray(skillIndex?.skills) ? skillIndex.skills : listSkills()).filter((s) => s.source === 'imported');

  // 1) Primary live discovery: skills.sh Algolia search (returns verified owner/repo + exact skillId + installs)
  if (includeGithub && (weak || out.length < max)) {
    skillsSh.queried = true;
    try {
      if (typeof fetchImpl !== 'function') throw new Error('fetch is not available');
      const sUrl = `https://skills.sh/api/search?q=${encodeURIComponent(q)}&limit=8`;
      const sData = await getJson(fetchImpl, sUrl);
      const list = Array.isArray(sData?.skills) ? sData.skills : [];
      for (const item of list) {
        const srcRepo = String(item?.source || '').trim();
        const skillId = String(item?.skillId || item?.name || '').trim();
        if (!REPO_RE.test(srcRepo) || srcRepo.split('/').some((x) => !safeSeg(x))) continue;
        if (skillId && !safeSeg(skillId)) continue;
        const key = `${srcRepo.toLowerCase()}::${skillId.toLowerCase()}`;
        if (knownKeys.has(key)) continue;
        knownKeys.add(key);
        knownRepos.add(srcRepo.toLowerCase());
        const want = skillId.toLowerCase();
        const installedId = imported.find((s) => typeof s.origin === 'string' && s.origin.toLowerCase().startsWith(`${srcRepo.toLowerCase()}@`)
          && (!want || String(s.name || '').toLowerCase() === want || String(s.sourcePath || '').toLowerCase().includes(`/${want}/`)))?.id || null;
        const installs = Number(item?.installs) || 0;
        const score = installs > 0 ? Math.min(3.5, Math.round(Math.log10(installs + 10) * 50) / 100) : 1;
        out.push({
          id: `sh-${slugify(`${srcRepo}-${skillId}`)}`.slice(0, 120),
          name: skillId || srcRepo.split('/')[1],
          repo: srcRepo,
          path: '',
          skillName: skillId || null,
          tags: discoverTokens(`${skillId} ${srcRepo}`),
          summary: cleanText(`${skillId || srcRepo} from ${srcRepo}${installs ? ` (${installs.toLocaleString()} installs on skills.sh)` : ' (skills.sh)'}`, 200),
          trusted: CURATED_REPOS.has(srcRepo.toLowerCase()),
          source: 'skills.sh',
          installs,
          score,
          installed: !!installedId,
          installedId,
        });
      }
      skillsSh.ok = true;
    } catch (e) {
      skillsSh.ok = false;
      skillsSh.error = cleanText(e?.message || e, 160) || 'skills.sh search failed';
    }
  }

  // 2) Fallback live discovery: GitHub repository search when curated + skills.sh still need more matches
  if (includeGithub && (weak || out.length < max)) {
    github.queried = true;
    try {
      if (typeof fetchImpl !== 'function') throw new Error('fetch is not available');
      const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q + ' claude skill SKILL.md')}&sort=stars&per_page=5`;
      const data = await getJson(fetchImpl, url);
      for (const item of Array.isArray(data?.items) ? data.items : []) {
        const full = String(item?.full_name || '');
        if (!REPO_RE.test(full) || full.split('/').some((x) => !safeSeg(x)) || knownRepos.has(full.toLowerCase()) || item?.archived || item?.disabled) continue;
        knownRepos.add(full.toLowerCase());
        const installedId = imported.find((s) => typeof s.origin === 'string' && s.origin.toLowerCase().startsWith(`${full.toLowerCase()}@`))?.id || null;
        const topics = (Array.isArray(item?.topics) ? item.topics : []).map((t) => String(t).toLowerCase()).filter((t) => /^[a-z0-9-]{1,40}$/.test(t)).slice(0, 8);
        out.push({
          id: `gh-${slugify(full)}`.slice(0, 120), name: full.split('/')[1], repo: full, path: '', skillName: null, tags: topics,
          summary: cleanText(item?.description, 200), trusted: CURATED_REPOS.has(full.toLowerCase()), source: 'github',
          stars: Number(item?.stargazers_count) || 0, score: 0, installed: !!installedId, installedId,
        });
      }
      github.ok = true;
    } catch (e) {
      github.ok = false;
      github.error = cleanText(e?.message || e, 160) || 'GitHub search failed';
    }
  }
  return { query: q, candidates: out.slice(0, max), skillsSh, github };
}

const isRefLike = (s) => /^(?:https?:\/\/)?(?:www\.)?github\.com\//i.test(s) || /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?$/.test(s);
const summarizeImport = (r) => ({ added: r.imported.map(({ id, name, from }) => ({ id, name, from })), skipped: r.skipped, origin: r.origin });

/**
 * Discover and attach the best matching skill. A GitHub ref (owner/repo[/path] or URL) imports directly;
 * a curated id attaches that entry; anything else ranks candidates and attaches the top one unless it is
 * already installed. Content always goes through importFromGithub (redaction, injection screen, confinement).
 */
export async function autoAttachSkill(queryOrRef, { fetchImpl = globalThis.fetch, includeGithub = true, maxFiles = 12 } = {}) {
  const q = String(queryOrRef ?? '').trim();
  if (!q) throw new Error('query is required');
  const exact = CURATED_CATALOG.find((e) => e.id === q.toLowerCase());
  if (!exact && isRefLike(q) && !/\s/.test(q)) {
    const isUrl = /^(?:https?:\/\/)?(?:www\.)?github\.com\//i.test(q);
    let parsed = null;
    if (isUrl) parsed = parseGithubRef(q); // an unsafe github.com URL is an error, never a topic
    else { try { parsed = parseGithubRef(q); } catch { /* not a ref: discover instead */ } }
    if (parsed) {
      try {
        const r = await importFromGithub(q, { fetchImpl, maxFiles });
        const candidate = { id: `gh-${slugify(`${parsed.owner}/${parsed.repo}`)}`, name: parsed.repo, repo: `${parsed.owner}/${parsed.repo}`, path: parsed.subpath, skillName: null, trusted: CURATED_REPOS.has(`${parsed.owner}/${parsed.repo}`.toLowerCase()), source: 'github-ref' };
        return { attached: r.imported.length > 0, candidate, ...summarizeImport(r), candidates: [candidate] };
      } catch (e) {
        // A slash-y topic such as "react/nextjs" is not a repo: fall back to discovery on a 404 only.
        if (isUrl || !/\(404\)/.test(String(e?.message))) throw e;
      }
    }
  }
  let candidates;
  if (exact) candidates = discoverCurated(exact.id, { limit: 1 });
  else candidates = (await discoverSkills(q, { fetchImpl, includeGithub, limit: 5 })).candidates;
  if (!candidates.length) return { attached: false, candidate: null, added: [], skipped: [], candidates: [], reason: 'no matching skill found' };
  const top = candidates[0];
  if (top.installed) {
    return { attached: false, alreadyInstalled: true, skill: getSkill(top.installedId), candidate: top, added: [], skipped: [], candidates };
  }
  const ref = top.path ? `${top.repo}/${top.path}` : top.repo;
  const r = await importFromGithub(ref, { fetchImpl, ...(top.skillName ? { skillName: top.skillName } : {}), maxFiles });
  rebuildIndex();
  const out = { attached: r.imported.length > 0, candidate: top, ...summarizeImport(r), candidates };
  if (r.imported[0]) out.skill = getSkill(r.imported[0].id);
  return out;
}
