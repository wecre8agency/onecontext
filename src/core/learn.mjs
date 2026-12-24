// Cold-start project learning: read the repository once (docs, manifests, CI/Docker config, env
// variable names, git history, agent rule files, Claude Code project memory) and write real
// project notes so recall is useful on day one. Offline, no API key, bounded reads.
//
// Safety: every line goes through the redactor and the strict secret guardrail before it can be
// written; .env example files contribute variable NAMES only (values are cut before anything else
// sees them). Re-runs are idempotent and never overwrite a note a person wrote or edited: learned
// pages carry `origin: learned` and the sha256 of the body that was written.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { redactText } from './redactor.mjs';
import { strictScan } from './guardrails.mjs';
import { getProjectVaultDir, projectRoot, registerProject, getProjectId, isRemovedProject } from './paths.mjs';
import { listVaultPages, readPageByPath, savePage, deletePage, isStarterPage } from './wiki.mjs';
import { slugify } from './markdown.mjs';
import { BYTES_PER_TOKEN } from './savings-totals.mjs';
import { discoverChildRepos, detectComponents, groupsRepos } from './discover.mjs';
import { refreshStructure, structureEnabled } from './structure.mjs';

export const MAX_MODULES = 6;
const LIMITS = { readme: 12000, doc: 6000, docs: 8, manifest: 16000, workflow: 6000, workflows: 6, config: 4000, rules: 8000, ruleFiles: 8, memory: 4000, memories: 12, moduleHead: 1500, walk: 4000 };
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', 'vendor', 'target', 'tmp', '.onecontext', '.next', '.nuxt', '.venv', 'venv', '__pycache__', '.cache', '.turbo', '.idea', '.vscode']);
const NON_MODULE_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'specs', 'docs', 'doc', 'examples', 'example', 'fixtures', 'public', 'assets', 'static', 'scripts', 'bin', 'e2e']);
const CONTAINERS = new Set(['src', 'packages', 'apps', 'lib', 'services', 'cmd', 'internal', 'crates', 'modules', 'libs']);
const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.go', '.rs', '.rb', '.php', '.java', '.kt', '.swift', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.scala', '.vue', '.svelte', '.ex', '.exs', '.dart', '.lua', '.sh']);
const LANG = { '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.jsx': 'JavaScript', '.ts': 'TypeScript', '.tsx': 'TypeScript', '.py': 'Python', '.go': 'Go', '.rs': 'Rust', '.rb': 'Ruby', '.php': 'PHP', '.java': 'Java', '.kt': 'Kotlin', '.swift': 'Swift', '.c': 'C', '.cc': 'C++', '.cpp': 'C++', '.h': 'C/C++', '.hpp': 'C++', '.cs': 'C#', '.scala': 'Scala', '.vue': 'Vue', '.svelte': 'Svelte', '.ex': 'Elixir', '.exs': 'Elixir', '.dart': 'Dart', '.lua': 'Lua', '.sh': 'Shell' };

export const bodyHash = (body) => createHash('sha256').update(String(body ?? '').trim()).digest('hex');
const fmt = (n) => Number(n).toLocaleString('en-US');
const code = (s) => '`' + String(s).replace(/`/g, "'") + '`';
// No em or en dashes in anything we write.
const plain = (s) => String(s ?? '').replace(/[—–]/g, '-');

// ------------------------------------------------------------------ safety
/** Redact, then run the strict guardrail; strip anything that still looks like a secret, or drop the line. */
function makeSanitizer() {
  const stats = { redacted: 0, dropped: 0 };
  const line = (input) => {
    let r = redactText(plain(input));
    stats.redacted += r.redactedCount;
    let text = r.text;
    if (!strictScan(text).ok) {
      text = text.replace(/[A-Za-z0-9+/_=.-]{20,}/g, (t) => { if (strictScan(t).ok) return t; stats.redacted++; return '[REDACTED]'; });
      if (!strictScan(text).ok) { stats.dropped++; return null; }
    }
    return text;
  };
  const block = (text) => String(text ?? '').split('\n').map(line).filter((l) => l !== null).join('\n');
  return { line, block, stats };
}

// ------------------------------------------------------------------ bounded reading
function makeReader(root) {
  const sources = [];
  let bytesRead = 0;
  const inside = (abs) => abs === root || abs.startsWith(root + path.sep);
  const read = (rel, max, kind, { absolute = false, label } = {}) => {
    const abs = absolute ? rel : path.join(root, rel);
    if (!absolute && !inside(path.resolve(abs))) return null;
    let st;
    try { st = fs.lstatSync(abs); } catch { return null; }
    if (!st.isFile() || st.isSymbolicLink()) return null;
    let fd;
    try {
      fd = fs.openSync(abs, 'r');
      const buf = Buffer.alloc(Math.min(st.size, max));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const text = buf.subarray(0, n).toString('utf8');
      if (text.includes('\0')) return null;
      bytesRead += n;
      sources.push({ kind, path: label || rel, bytes: n });
      return text;
    } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
  };
  const list = (rel) => { try { return fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return []; } };
  const exists = (rel) => { try { return fs.lstatSync(path.join(root, rel)).isFile(); } catch { return false; } };
  const git = (args, kind, label) => {
    const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 5000, maxBuffer: 2 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' } });
    if (r.status !== 0 || !r.stdout) return '';
    const out = r.stdout.slice(0, 64000);
    bytesRead += Buffer.byteLength(out);
    sources.push({ kind, path: label, bytes: Buffer.byteLength(out) });
    return out;
  };
  return { read, list, exists, git, sources, get bytesRead() { return bytesRead; } };
}

// ------------------------------------------------------------------ manifest parsing
function tomlSection(text, name) {
  const re = new RegExp('^\\[' + name.replace(/[.[\]]/g, (c) => '\\' + c) + '\\][ \\t]*$([\\s\\S]*?)(?=^\\[|$(?![\\s\\S]))', 'm');
  const m = re.exec(text);
  if (!m) return {};
  const out = {};
  for (const l of m[1].split('\n')) {
    const kv = /^\s*([A-Za-z0-9_."-]+)\s*=\s*(.+?)\s*$/.exec(l);
    if (kv) out[kv[1].replace(/"/g, '')] = kv[2].replace(/^["']|["']$/g, '');
  }
  return out;
}
const runner = (pm, script) => {
  if (pm === 'yarn') return 'yarn ' + script;
  if (pm === 'pnpm') return script === 'test' || script === 'start' ? 'pnpm ' + script : 'pnpm run ' + script;
  if (pm === 'bun') return 'bun run ' + script;
  return script === 'test' || script === 'start' ? 'npm ' + script : 'npm run ' + script;
};
function roleOf(name) {
  const n = name.toLowerCase();
  if (/^(pre|post)/.test(n) && !/^(preview|prepare)$/.test(n)) return null;
  if (/^test|^check$|:test|^e2e|^coverage|^spec/.test(n)) return 'test';
  if (/lint|format|fmt|typecheck|type-check|prettier|eslint|clippy|vet|ruff|rubocop/.test(n)) return 'lint';
  if (/^build|^compile|^bundle|^package|^dist/.test(n)) return 'build';
  if (/deploy|release|publish|ship/.test(n)) return 'deploy';
  if (/^(dev|start|serve|watch|run|preview)\b|^dev:|^start:/.test(n)) return 'dev';
  if (/^(install|setup|bootstrap|prepare)$/.test(n)) return 'install';
  return null;
}

// ------------------------------------------------------------------ the scan
function scanProject(root, { claudeDir } = {}) {
  const rd = makeReader(root);
  const facts = {
    name: path.basename(root), description: '', readme: [], docs: [], stack: [], deps: [], tooling: [], entries: [],
    commands: { install: [], dev: [], test: [], lint: [], build: [], deploy: [] }, scripts: [], makeTargets: [],
    ci: [], docker: [], envVars: [], rules: [], memory: [], commits: [], authors: [], ownership: [], layout: [], modules: [],
  };
  const addCmd = (role, cmd, from) => { if (role && cmd && !facts.commands[role].some((c) => c.cmd === cmd)) facts.commands[role].push({ cmd, from }); };

  // 1. README + docs (bounded excerpts)
  const readmeName = ['README.md', 'Readme.md', 'readme.md', 'README.rst', 'README.txt', 'README'].find((f) => rd.exists(f));
  const readme = readmeName ? rd.read(readmeName, LIMITS.readme, 'docs') : null;
  if (readme) {
    const lines = readme.split('\n');
    const title = lines.find((l) => /^#\s+\S/.test(l));
    if (title) facts.readmeTitle = title.replace(/^#\s+/, '').trim();
    facts.readme = excerpt(readme, 14);
    const para = readme.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !/^[#!<[>|`-]/.test(p) && p.length > 20);
    if (para) facts.readmeSummary = para.replace(/\s+/g, ' ').slice(0, 300);
  }
  for (const f of ['CONTRIBUTING.md', 'ARCHITECTURE.md']) {
    const t = rd.read(f, LIMITS.doc, 'docs');
    if (t) facts.docs.push({ path: f, lines: excerpt(t, 10) });
  }
  const docFiles = rd.list('docs').filter((e) => e.isFile() && /\.md$/i.test(e.name)).map((e) => e.name).sort().slice(0, LIMITS.docs);
  for (const f of docFiles) {
    const t = rd.read('docs/' + f, LIMITS.doc, 'docs');
    if (t) facts.docs.push({ path: 'docs/' + f, lines: excerpt(t, 6) });
  }

  // 2. Manifests and scripts
  const pm = rd.exists('pnpm-lock.yaml') ? 'pnpm' : rd.exists('yarn.lock') ? 'yarn' : (rd.exists('bun.lockb') || rd.exists('bun.lock')) ? 'bun' : 'npm';
  const pkgText = rd.read('package.json', LIMITS.manifest, 'manifest');
  if (pkgText) {
    let pkg = null;
    try { pkg = JSON.parse(pkgText); } catch { /* malformed */ }
    if (pkg && typeof pkg === 'object') {
      if (pkg.name) facts.name = String(pkg.name);
      if (pkg.description) facts.description = String(pkg.description);
      facts.stack.push(`Node.js${pkg.type === 'module' ? ' (ES modules)' : ''}${pkg.engines?.node ? ', engines node ' + pkg.engines.node : ''}`);
      facts.stack.push('Package manager: ' + pm);
      const deps = Object.keys(pkg.dependencies || {}), dev = Object.keys(pkg.devDependencies || {});
      facts.deps.push(...deps.slice(0, 12));
      if (dev.includes('typescript') || deps.includes('typescript')) facts.tooling.push('TypeScript');
      for (const t of ['eslint', 'prettier', 'jest', 'vitest', 'mocha', 'playwright', '@playwright/test', 'cypress', 'biome', '@biomejs/biome']) if (dev.includes(t) || deps.includes(t)) facts.tooling.push(t);
      if (pkg.main) facts.entries.push(`main: ${code(pkg.main)}`);
      if (pkg.bin) for (const [k, v] of Object.entries(typeof pkg.bin === 'string' ? { [facts.name]: pkg.bin } : pkg.bin)) facts.entries.push(`bin ${code(k)}: ${code(v)}`);
      if (Array.isArray(pkg.workspaces) || pkg.workspaces?.packages) facts.stack.push('Workspaces: ' + [].concat(pkg.workspaces.packages || pkg.workspaces).join(', '));
      addCmd('install', pm === 'npm' ? (rd.exists('package-lock.json') ? 'npm ci' : 'npm install') : pm + ' install', 'package.json');
      for (const [k, v] of Object.entries(pkg.scripts || {})) {
        if (typeof v !== 'string') continue;
        facts.scripts.push({ name: k, cmd: runner(pm, k), body: v });
        addCmd(roleOf(k), runner(pm, k), 'package.json');
      }
    }
  }
  const py = rd.read('pyproject.toml', LIMITS.manifest, 'manifest');
  if (py) {
    const proj = tomlSection(py, 'project'), poetry = tomlSection(py, 'tool.poetry');
    if (proj.name || poetry.name) facts.name = facts.name === path.basename(root) ? (proj.name || poetry.name) : facts.name;
    if (!facts.description && (proj.description || poetry.description)) facts.description = proj.description || poetry.description;
    facts.stack.push('Python' + (proj['requires-python'] ? ' ' + proj['requires-python'] : ''));
    const usesPoetry = /^\[tool\.poetry\]/m.test(py), usesUv = rd.exists('uv.lock');
    addCmd('install', usesPoetry ? 'poetry install' : usesUv ? 'uv sync' : 'pip install -e .', 'pyproject.toml');
    const pre = usesPoetry ? 'poetry run ' : usesUv ? 'uv run ' : '';
    if (/pytest/.test(py)) addCmd('test', pre + 'pytest', 'pyproject.toml');
    if (/\bruff\b/.test(py)) { addCmd('lint', pre + 'ruff check .', 'pyproject.toml'); facts.tooling.push('ruff'); }
    if (/\bmypy\b/.test(py)) { addCmd('lint', pre + 'mypy .', 'pyproject.toml'); facts.tooling.push('mypy'); }
    if (/\bblack\b/.test(py)) facts.tooling.push('black');
    for (const [k, v] of Object.entries({ ...tomlSection(py, 'project.scripts'), ...tomlSection(py, 'tool.poetry.scripts') })) facts.entries.push(`script ${code(k)}: ${code(v)}`);
  }
  const cargo = rd.read('Cargo.toml', LIMITS.manifest, 'manifest');
  if (cargo) {
    const p = tomlSection(cargo, 'package');
    if (p.name) facts.name = p.name;
    if (!facts.description && p.description) facts.description = p.description;
    facts.stack.push('Rust' + (p.edition ? ' (edition ' + p.edition + ')' : ''));
    addCmd('build', 'cargo build', 'Cargo.toml'); addCmd('test', 'cargo test', 'Cargo.toml'); addCmd('dev', 'cargo run', 'Cargo.toml'); addCmd('lint', 'cargo clippy', 'Cargo.toml');
  }
  const gomod = rd.read('go.mod', 4000, 'manifest');
  if (gomod) {
    const mod = /^module\s+(\S+)/m.exec(gomod)?.[1], ver = /^go\s+(\S+)/m.exec(gomod)?.[1];
    if (mod) facts.entries.push(`Go module ${code(mod)}`);
    facts.stack.push('Go' + (ver ? ' ' + ver : ''));
    addCmd('build', 'go build ./...', 'go.mod'); addCmd('test', 'go test ./...', 'go.mod'); addCmd('lint', 'go vet ./...', 'go.mod');
  }
  const make = rd.read('Makefile', LIMITS.manifest, 'manifest');
  if (make) {
    const targets = [...make.matchAll(/^([A-Za-z0-9][\w.-]*)\s*:(?!=)/gm)].map((m) => m[1]).filter((t, i, a) => a.indexOf(t) === i && !t.startsWith('.'));
    facts.makeTargets = targets.slice(0, 20);
    for (const t of targets) addCmd(roleOf(t), 'make ' + t, 'Makefile');
  }
  const composer = rd.read('composer.json', LIMITS.manifest, 'manifest');
  if (composer) {
    facts.stack.push('PHP (Composer)');
    addCmd('install', 'composer install', 'composer.json');
    try { for (const k of Object.keys(JSON.parse(composer).scripts || {})) addCmd(roleOf(k), 'composer run ' + k, 'composer.json'); } catch { /* malformed */ }
  }
  const gem = rd.read('Gemfile', LIMITS.manifest, 'manifest');
  if (gem) {
    facts.stack.push('Ruby (Bundler)' + (/gem ['"]rails['"]/.test(gem) ? ', Rails' : ''));
    addCmd('install', 'bundle install', 'Gemfile');
    if (/rspec/.test(gem)) addCmd('test', 'bundle exec rspec', 'Gemfile');
    if (/rubocop/.test(gem)) addCmd('lint', 'bundle exec rubocop', 'Gemfile');
    if (/gem ['"]rails['"]/.test(gem)) addCmd('dev', 'bin/rails server', 'Gemfile');
  }
  const pom = rd.read('pom.xml', LIMITS.manifest, 'manifest');
  if (pom) {
    facts.stack.push('Java (Maven)');
    addCmd('build', 'mvn package', 'pom.xml'); addCmd('test', 'mvn test', 'pom.xml');
  }

  // 3. Config: CI, Docker, env names, lint/format config
  const wf = rd.list('.github/workflows').filter((e) => e.isFile() && /\.ya?ml$/i.test(e.name)).map((e) => e.name).sort().slice(0, LIMITS.workflows);
  for (const f of wf) {
    const t = rd.read('.github/workflows/' + f, LIMITS.workflow, 'ci');
    if (!t) continue;
    const name = /^name:\s*(.+)$/m.exec(t)?.[1]?.trim().replace(/^["']|["']$/g, '') || f;
    const runs = [];
    for (const m of t.matchAll(/^\s*-?\s*run:\s*(.*)$/gm)) {
      const v = m[1].trim();
      if (v && v !== '|' && v !== '>') runs.push(v.replace(/^["']|["']$/g, ''));
    }
    const on = /^on:\s*(.+)$/m.exec(t)?.[1]?.trim();
    facts.ci.push({ file: '.github/workflows/' + f, name, on, runs: runs.slice(0, 8) });
    for (const r of runs) addCmd(/deploy|publish|release/i.test(r) ? 'deploy' : null, r, '.github/workflows/' + f);
  }
  const dockerfile = rd.read('Dockerfile', LIMITS.config, 'config');
  if (dockerfile) {
    const from = [...dockerfile.matchAll(/^FROM\s+(\S+)/gim)].map((m) => m[1]);
    const expose = [...dockerfile.matchAll(/^EXPOSE\s+(.+)$/gim)].map((m) => m[1].trim());
    const cmd = /^(?:CMD|ENTRYPOINT)\s+(.+)$/gim.exec(dockerfile)?.[1]?.trim();
    facts.docker.push(`Dockerfile: base ${from.map(code).join(', ') || 'unknown'}${expose.length ? ', exposes ' + expose.join(', ') : ''}${cmd ? ', runs ' + code(cmd) : ''}`);
    addCmd('build', 'docker build -t ' + slugify(facts.name || 'app') + ' .', 'Dockerfile');
  }
  for (const e of rd.list('.').filter((x) => x.isFile() && /^(docker-)?compose[\w.-]*\.ya?ml$/i.test(x.name)).slice(0, 3)) {
    const t = rd.read(e.name, LIMITS.config, 'config');
    if (!t) continue;
    const svc = /^services:\s*$([\s\S]*?)(?=^\S|$(?![\s\S]))/m.exec(t)?.[1] || '';
    const names = [...svc.matchAll(/^ {2}([A-Za-z0-9_.-]+):\s*$/gm)].map((m) => m[1]);
    facts.docker.push(`${e.name}: services ${names.map(code).join(', ') || '(none found)'}`);
    addCmd('dev', 'docker compose' + (/^(docker-)?compose\.ya?ml$/i.test(e.name) ? '' : ' -f ' + e.name) + ' up', e.name);
  }
  for (const f of ['.env.example', '.env.sample', '.env.template', '.env.dist', 'example.env']) {
    const t = rd.read(f, LIMITS.config, 'env');
    if (!t) continue;
    // Variable NAMES only: everything after '=' is discarded here, before any other code sees it.
    for (const l of t.split('\n')) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(l);
      if (m && !facts.envVars.includes(m[1])) facts.envVars.push(m[1]);
    }
  }
  const style = [];
  const tsconfig = rd.read('tsconfig.json', LIMITS.config, 'config');
  if (tsconfig) {
    if (!facts.tooling.includes('TypeScript')) facts.tooling.push('TypeScript');
    style.push('TypeScript config in `tsconfig.json`' + (/"strict"\s*:\s*true/.test(tsconfig) ? ' with strict mode on' : ''));
  }
  for (const f of rd.list('.').filter((e) => e.isFile()).map((e) => e.name).sort()) {
    if (/^\.eslintrc(\.\w+)?$|^eslint\.config\.\w+$/.test(f)) style.push('ESLint config: ' + code(f));
    else if (/^\.prettierrc(\.\w+)?$|^prettier\.config\.\w+$/.test(f)) {
      const t = rd.read(f, 2000, 'config') || '';
      const opts = [/"?semi"?\s*:\s*false/.test(t) && 'no semicolons', /"?singleQuote"?\s*:\s*true/.test(t) && 'single quotes', /"?tabWidth"?\s*:\s*(\d)/.exec(t) && 'tab width ' + /"?tabWidth"?\s*:\s*(\d)/.exec(t)[1]].filter(Boolean);
      style.push('Prettier config: ' + code(f) + (opts.length ? ' (' + opts.join(', ') + ')' : ''));
    } else if (f === '.editorconfig') {
      const t = rd.read(f, 2000, 'config') || '';
      const indent = /indent_style\s*=\s*(\w+)/.exec(t)?.[1], size = /indent_size\s*=\s*(\w+)/.exec(t)?.[1];
      style.push('EditorConfig' + (indent ? ': indent with ' + indent + (size ? ' (' + size + ')' : '') : ''));
    } else if (/^(ruff\.toml|\.rubocop\.yml|rustfmt\.toml|\.golangci\.ya?ml|biome\.json|\.stylelintrc(\.\w+)?)$/.test(f)) style.push('Lint/format config: ' + code(f));
  }
  facts.style = style;

  // 4. Git history
  if (rd.git(['rev-parse', '--is-inside-work-tree'], 'git', 'git rev-parse').trim() === 'true') {
    const log = rd.git(['log', '-n', '40', '--no-merges', '--format=%h%x09%an%x09%ad%x09%s', '--date=short'], 'git', 'git log -n 40');
    facts.commits = log.split('\n').filter(Boolean).map((l) => { const [hash, author, date, ...s] = l.split('\t'); return { hash, author, date, subject: s.join('\t') }; });
    const short = rd.git(['shortlog', '-sn', '--no-merges', 'HEAD'], 'git', 'git shortlog -sn');
    facts.authors = short.split('\n').map((l) => /^\s*(\d+)\s+(.+)$/.exec(l)).filter(Boolean).map((m) => ({ name: m[2].trim(), commits: Number(m[1]) })).slice(0, 8);
    const touched = rd.git(['log', '-n', '200', '--no-merges', '--format=@@%an', '--name-only'], 'git', 'git log --name-only -n 200');
    const per = new Map();
    let who = null;
    for (const l of touched.split('\n')) {
      if (l.startsWith('@@')) { who = l.slice(2); continue; }
      if (!l.trim() || !who) continue;
      const parts = l.split('/');
      const area = parts.length > 2 && CONTAINERS.has(parts[0]) ? parts[0] + '/' + parts[1] + '/' : parts.length > 1 ? parts[0] + '/' : '(root files)';
      if (!per.has(who)) per.set(who, new Map());
      per.get(who).set(area, (per.get(who).get(area) || 0) + 1);
    }
    facts.ownership = [...per].map(([name, m]) => ({ name, areas: [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([a]) => a) }))
      .sort((a, b) => (facts.authors.find((x) => x.name === b.name)?.commits || 0) - (facts.authors.find((x) => x.name === a.name)?.commits || 0)).slice(0, 8);
  }

  // 5. Agent rule files in the repo
  const ruleFiles = ['CLAUDE.md', 'AGENTS.md', '.cursorrules', '.github/copilot-instructions.md', 'GEMINI.md'];
  for (const e of rd.list('.cursor/rules').filter((x) => x.isFile()).map((x) => x.name).sort()) ruleFiles.push('.cursor/rules/' + e);
  for (const f of ruleFiles.slice(0, LIMITS.ruleFiles)) {
    const t = rd.read(f, LIMITS.rules, 'rules');
    if (t) facts.rules.push({ path: f, lines: ruleLines(t, 20) });
  }

  // 6. Claude Code project memory on this machine (skipped cleanly when absent)
  const cdir = claudeDir || process.env.ONECONTEXT_CLAUDE_DIR || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const memDir = path.join(cdir, 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
  let memFiles = [];
  try { memFiles = fs.readdirSync(memDir, { withFileTypes: true }).filter((e) => e.isFile() && /\.md$/i.test(e.name) && e.name !== 'MEMORY.md').map((e) => e.name).sort().slice(0, LIMITS.memories); } catch { /* none */ }
  for (const f of memFiles) {
    const t = rd.read(path.join(memDir, f), LIMITS.memory, 'memory', { absolute: true, label: '~claude/projects/<this project>/memory/' + f });
    if (!t) continue;
    const fmm = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(t);
    const meta = fmm ? fmm[1] : '', body = fmm ? fmm[2] : t;
    const title = /^name:\s*(.+)$/m.exec(meta)?.[1]?.trim() || f.replace(/\.md$/i, '');
    const desc = /^description:\s*(.+)$/m.exec(meta)?.[1]?.trim();
    facts.memory.push({ title, desc, lines: ruleLines(body, 6) });
  }

  // Code tree: layout + main modules (bounded walk)
  const top = rd.list('.').filter((e) => !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)).sort((a, b) => a.name.localeCompare(b.name));
  facts.layout = top.slice(0, 30).map((e) => e.isDirectory() ? e.name + '/' : e.name);
  // Child repositories are projects of their own (they get their own notes); components are the packages
  // and services this project declares or keeps in folders with a manifest. Each gets a fair share of the
  // walk, so one big folder first in the alphabet cannot hide the rest.
  const structured = structureEnabled();
  const children = structured ? discoverChildRepos(root) : [];
  const components = structured ? detectComponents(root, { children }) : [];
  const childDirs = new Set(children.map((c) => c.rel)), componentDirs = new Set(components.map((c) => c.dir));
  facts.children = groupsRepos(root, children) ? children.filter((c) => !isRemovedProject(c.dir)) : [];
  let budget = LIMITS.walk;
  const walk = (rel, depth = 0, acc = []) => {
    for (const e of rd.list(rel)) {
      if (budget-- <= 0) break;
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const r = rel + '/' + e.name;
      if (e.isDirectory() && (childDirs.has(r) || fs.existsSync(path.join(root, r, '.git')))) continue;
      if (e.isDirectory() && depth < 6) walk(r, depth + 1, acc);
      else if (e.isFile() && CODE_EXT.has(path.extname(e.name).toLowerCase())) acc.push(r);
    }
    return acc;
  };
  const candidates = [];
  const filesIn = (dir) => { budget = LIMITS.walk; return walk(dir); };
  for (const e of top.filter((x) => x.isDirectory())) {
    if (NON_MODULE_DIRS.has(e.name.toLowerCase()) || childDirs.has(e.name) || componentDirs.has(e.name)) continue;
    const subs = CONTAINERS.has(e.name) ? rd.list(e.name).filter((x) => x.isDirectory() && !x.name.startsWith('.') && !SKIP_DIRS.has(x.name) && !NON_MODULE_DIRS.has(x.name.toLowerCase()) && !childDirs.has(e.name + '/' + x.name)) : [];
    if (subs.length) {
      for (const s of subs) if (!componentDirs.has(e.name + '/' + s.name)) candidates.push({ dir: e.name + '/' + s.name, files: filesIn(e.name + '/' + s.name) });
      const loose = rd.list(e.name).filter((x) => x.isFile() && CODE_EXT.has(path.extname(x.name).toLowerCase())).map((x) => e.name + '/' + x.name);
      if (loose.length) facts.entries.push(...loose.filter((f) => /\/(index|main|app|server|cli|lib|mod)\.\w+$/.test(f)).map((f) => 'entry file ' + code(f)));
    } else candidates.push({ dir: e.name, files: filesIn(e.name) });
  }
  // Every component gets a note; plain folders fill what is left of MAX_MODULES, biggest first.
  const plainDirs = candidates.filter((c) => c.files.length).sort((a, b) => b.files.length - a.files.length || a.dir.localeCompare(b.dir)).slice(0, Math.max(0, MAX_MODULES - components.length));
  facts.modules = [...components.map((c) => ({ dir: c.dir, files: filesIn(c.dir), component: c })), ...plainDirs]
    .sort((a, b) => a.dir.localeCompare(b.dir)).map((c) => {
      const m = describeModule(rd, c, readme);
      if (!c.component) return m;
      const dependsOn = components.filter((o) => o !== c.component && o.names.some((n) => c.component.deps.includes(n))).map((o) => o.dir);
      return { ...m, purpose: c.component.description || m.purpose, dependsOn };
    });
  return { facts, sources: rd.sources, bytesRead: rd.bytesRead };
}

function excerpt(text, max) {
  const out = [];
  let fence = false;
  for (const raw of String(text).split('\n')) {
    if (/^\s*```/.test(raw)) { fence = !fence; continue; }
    const l = raw.trim();
    if (!l || /^<|^!\[|^\[!\[|^---+$|^=+$/.test(l)) continue;
    out.push(fence ? '    ' + l : l);
    if (out.length >= max) break;
  }
  return out;
}
function ruleLines(text, max) {
  const out = [];
  for (const raw of String(text).split('\n')) {
    const l = raw.trim();
    if (!l || /^```|^<|^---+$/.test(l)) continue;
    if (/^#{1,6}\s/.test(l)) continue;
    const item = l.replace(/^(?:[-*+]|\d+[.)])\s+/, '');
    if (item.length < 4) continue;
    out.push(item.length > 240 ? item.slice(0, 237) + '...' : item);
    if (out.length >= max) break;
  }
  return out;
}
function describeModule(rd, { dir, files }, readme) {
  const langs = new Map();
  for (const f of files) { const l = LANG[path.extname(f).toLowerCase()]; if (l) langs.set(l, (langs.get(l) || 0) + 1); }
  const rank = (f) => { const b = path.basename(f).replace(/\.\w+$/, '').toLowerCase(); return ['index', 'main', 'mod', 'lib', 'app', 'server', 'cli', '__init__'].includes(b) ? 0 : f.split('/').length; };
  const key = [...files].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, 8);
  let purpose = '';
  const modReadme = ['README.md', 'readme.md'].map((f) => dir + '/' + f).find((f) => rd.exists(f));
  if (modReadme) purpose = (excerpt(rd.read(modReadme, LIMITS.moduleHead, 'module') || '', 3).filter((l) => !/^#/.test(l)).join(' ')).slice(0, 300);
  if (!purpose) {
    for (const f of key.slice(0, 2)) {
      const head = rd.read(f, LIMITS.moduleHead, 'module') || '';
      const comment = head.split('\n').map((l) => l.trim()).filter((l) => /^(\/\/|#(?!!)|\*|\/\*\*?|""")/.test(l)).map((l) => l.replace(/^(\/\/+|#+|\/\*\*?|\*\/?|""")\s?/, '').trim()).filter((l) => l && !/^eslint|^@ts-|^-\*-|^!/.test(l)).slice(0, 3).join(' ');
      if (comment) { purpose = comment.slice(0, 300); break; }
    }
  }
  if (!purpose && readme) {
    const hit = readme.split('\n').find((l) => l.includes(dir + '/') || l.includes('`' + dir + '`'));
    if (hit) purpose = hit.replace(/^[-*\s]+/, '').trim().slice(0, 300);
  }
  return { dir, count: files.length, langs: [...langs].sort((a, b) => b[1] - a[1]).map(([l]) => l), key, purpose };
}

// ------------------------------------------------------------------ note synthesis
const ROLE_LABEL = { install: 'Install', dev: 'Run locally', test: 'Test', lint: 'Lint / format', build: 'Build', deploy: 'Deploy' };
export const CORE_NOTES = [
  { slug: 'architecture-overview', title: 'Architecture overview', type: 'knowledge' },
  { slug: 'dev-runbook', title: 'Dev runbook', type: 'playbook' },
  { slug: 'conventions', title: 'Conventions', type: 'knowledge' },
  { slug: 'decision-log', title: 'Decision log', type: 'knowledge' },
];
const moduleSlug = (dir) => 'module-' + slugify(dir.replace(/\//g, '-'));

function synthesize(facts) {
  const notes = [];
  const has = { conventions: !!(facts.rules.length || facts.style.length || facts.memory.length), decisions: !!facts.commits.length };
  const link = (slug, label) => `[[${slug}${label ? '|' + label : ''}]]`;
  const seeAlso = ['dev-runbook', has.conventions && 'conventions', has.decisions && 'decision-log'].filter(Boolean).map((s) => link(s)).join(', ');

  // Architecture overview
  const a = ['# Architecture overview', ''];
  a.push(`**${facts.readmeTitle || facts.name}**${facts.description || facts.readmeSummary ? ': ' + (facts.description || facts.readmeSummary) : ''}`, '');
  a.push('How this project is built: the stack, repo layout, entry points and runtime, learned from the repository itself.', '');
  const stackLines = [...facts.stack, ...(facts.tooling.length ? ['Tooling: ' + [...new Set(facts.tooling)].join(', ')] : []), ...(facts.deps.length ? ['Key dependencies: ' + facts.deps.join(', ')] : [])];
  if (stackLines.length) a.push('## Stack', '', ...stackLines.map((l) => '- ' + l), '');
  if (facts.layout.length) a.push('## Repo layout', '', ...facts.layout.map((l) => '- ' + code(l)), '');
  if (facts.modules.length) a.push('## Main modules', '', ...facts.modules.map((m) => `- ${link(moduleSlug(m.dir), m.dir)}: ${m.count} code file${m.count === 1 ? '' : 's'}${m.langs.length ? ' (' + m.langs.join(', ') + ')' : ''}${m.purpose ? '. ' + m.purpose : ''}`), '');
  if (facts.entries.length) a.push('## Entry points', '', ...[...new Set(facts.entries)].slice(0, 10).map((l) => '- ' + l), '');
  const runtime = [...facts.docker, ...facts.ci.map((c) => `CI ${code(c.file)} (${c.name})${c.on ? ' on ' + c.on : ''}${c.runs.length ? ' runs ' + c.runs.slice(0, 4).map(code).join(', ') : ''}`)];
  if (runtime.length) a.push('## Runtime, CI and deployment', '', ...runtime.map((l) => '- ' + l), '');
  if (facts.readme.length) a.push('## From the README', '', ...facts.readme.map((l) => '> ' + l), '');
  for (const d of facts.docs.slice(0, 4)) if (d.lines.length) a.push(`## From ${code(d.path)}`, '', ...d.lines.slice(0, 6).map((l) => '> ' + l), '');
  a.push(`See also ${seeAlso}.`);
  notes.push({ ...CORE_NOTES[0], body: a.join('\n'), triggers: ['architecture', 'how is this project built', 'how is it built', 'project structure', 'tech stack', 'repo layout', 'entry point'] });

  // Dev runbook
  const r = ['# Dev runbook', ''];
  // The test command leads, so even a short recall snippet answers "how do I run the tests here?".
  if (facts.commands.test.length) r.push(`To run the tests here: ${code(facts.commands.test[0].cmd)}.`, '');
  r.push('Exact commands for this repository, copied from its manifests and CI. Copy and paste them as written.', '', '## Verified Steps', '');
  let n = 1;
  for (const role of ['install', 'dev', 'test', 'lint', 'build', 'deploy']) {
    const cmds = facts.commands[role].slice(0, 4);
    if (cmds.length) r.push(`${n++}. ${ROLE_LABEL[role]}: ${cmds.map((c) => code(c.cmd)).join(' or ')}${cmds[0].from ? ' (from ' + code(cmds[0].from) + ')' : ''}`);
  }
  if (n === 1) r.push('1. No run, test or build commands were found in the manifests. Ask a teammate and teach them with `onecontext teach`.');
  r.push('');
  if (facts.scripts.length) r.push('## All package scripts', '', ...facts.scripts.slice(0, 30).map((s) => `- ${code(s.cmd)}: ${code(s.body.length > 160 ? s.body.slice(0, 157) + '...' : s.body)}`), '');
  if (facts.makeTargets.length) r.push('## Make targets', '', facts.makeTargets.map((t) => code('make ' + t)).join(', '), '');
  if (facts.ci.length) r.push('## What CI runs', '', ...facts.ci.map((c) => `- ${code(c.file)}: ${c.runs.length ? c.runs.map(code).join(', ') : 'no run steps found'}`), '');
  if (facts.envVars.length) r.push('## Required environment variables (names only, values are never stored)', '', ...facts.envVars.slice(0, 60).map((v) => '- ' + code(v)), '');
  r.push(`See ${link('architecture-overview')} for how the pieces fit together.`);
  notes.push({ ...CORE_NOTES[1], body: r.join('\n'), triggers: ['run tests', 'how do i run the tests', 'test command', 'run the app', 'dev server', 'install', 'build', 'lint', 'deploy', 'runbook', 'env vars'] });

  // Conventions
  if (has.conventions) {
    const c = ['# Conventions', '', 'House rules for working in this repository, distilled from its agent rule files, tooling config and existing agent memory.', ''];
    for (const f of facts.rules) if (f.lines.length) c.push(`## From ${code(f.path)}`, '', ...f.lines.map((l) => '- ' + l), '');
    if (facts.style.length) c.push('## Tooling and style', '', ...facts.style.map((l) => '- ' + l), '');
    if (facts.memory.length) c.push('## From Claude Code project memory', '', ...facts.memory.map((m) => `- **${m.title}**${m.desc ? ': ' + m.desc : ''}${m.lines.length ? ' ' + m.lines.slice(0, 2).join(' ') : ''}`), '');
    c.push(`Commands: ${link('dev-runbook')}. Layout: ${link('architecture-overview')}.`);
    notes.push({ ...CORE_NOTES[2], body: c.join('\n'), triggers: ['conventions', 'code style', 'house rules', 'coding standards', 'agent rules'] });
  }

  // Decision log
  if (has.decisions) {
    const d = ['# Decision log', '', 'Architectural decisions, milestones and who owns what, learned from git history.', ''];
    const decisive = facts.commits.filter((c) => /\b(switch|migrat|replac|adopt|introduc|refactor|deprecat|remov|move[ds]? to|drop|decid|architect|rewrit|split|extract|upgrad|v?\d+\.\d+\.\d+|release|initial)/i.test(c.subject));
    if (decisive.length) d.push('## Decisions and milestones', '', ...decisive.slice(0, 15).map((c) => `- ${c.date} ${code(c.hash)} ${c.subject} (${c.author})`), '');
    d.push('## Recent work', '', ...facts.commits.slice(0, 10).map((c) => `- ${c.date} ${code(c.hash)} ${c.subject} (${c.author})`), '');
    if (facts.ownership.length) d.push('## Who owns what', '', ...facts.ownership.map((o) => `- ${o.name}${facts.authors.find((x) => x.name === o.name) ? ' (' + facts.authors.find((x) => x.name === o.name).commits + ' commits)' : ''}: mostly ${o.areas.map(code).join(', ')}`), '');
    d.push(`See ${link('architecture-overview')}.`);
    notes.push({ ...CORE_NOTES[3], body: d.join('\n'), triggers: ['decisions', 'decision log', 'why', 'history', 'who owns', 'ownership', 'recent changes'] });
  }

  // One note per main module (capped)
  for (const m of facts.modules) {
    const related = (m.dependsOn || []).map((d) => `- depends on: ${link(moduleSlug(d), 'Module: ' + d)}`);
    const body = [`# Module: ${m.dir}`, '', m.purpose ? m.purpose : `Code under ${code(m.dir + '/')}.`, '',
      `- Path: ${code(m.dir + '/')}`, `- Size: ${m.count} code file${m.count === 1 ? '' : 's'}${m.langs.length ? ' (' + m.langs.join(', ') + ')' : ''}`, '',
      ...(m.key.length ? ['## Key files', '', ...m.key.map((f) => '- ' + code(f)), ''] : []),
      `Part of ${link('architecture-overview')}. Commands: ${link('dev-runbook')}.`,
      ...(related.length ? ['', '## Related', '', ...related] : [])].join('\n');
    const tail = m.dir.split('/').pop();
    notes.push({ slug: moduleSlug(m.dir), title: 'Module: ' + m.dir, type: 'knowledge', parent: 'architecture-overview', body, triggers: [...new Set([m.dir, tail + ' module', tail])] });
  }
  return notes;
}

// ------------------------------------------------------------------ plan / apply
function existingPage(vaultDir, slug) {
  for (const sub of ['knowledge', 'playbooks']) {
    const file = path.join(vaultDir, 'wiki', sub, slug + '.md');
    if (fs.existsSync(file)) { try { return readPageByPath(file, { vaultDir }); } catch { /* unreadable */ } }
  }
  return null;
}
function decide(vaultDir, note) {
  const old = existingPage(vaultDir, note.slug);
  if (!old) return { action: 'create' };
  if (isStarterPage(old)) return { action: 'replace', reason: 'starter', old };
  const fm = old.frontmatter || {};
  if (fm.origin === 'learned' && typeof fm.learned_hash === 'string' && bodyHash(old.body) === fm.learned_hash) {
    return fm.learned_hash === note.hash && old.type === note.type ? { action: 'unchanged', old } : { action: 'update', old };
  }
  return { action: 'preserve', reason: 'user-authored', old };
}
const ACTION_LABEL = { create: 'create', replace: 'replace (starter example)', update: 'update', unchanged: 'unchanged', preserve: 'preserved (user-edited)' };

function analyze(projectDir, opts = {}) {
  const root = projectRoot(projectDir);
  const vaultDir = getProjectVaultDir(root);
  const { facts, sources, bytesRead } = scanProject(root, opts);
  const clean = makeSanitizer();
  const notes = synthesize(facts).map((n) => {
    const body = clean.block(n.body).trim();
    return { ...n, title: plain(n.title), body, hash: bodyHash(body), triggers: n.triggers.map((t) => clean.line(t)).filter(Boolean) };
  });
  for (const n of notes) Object.assign(n, decide(vaultDir, n));
  const estimatedTokens = Math.round(bytesRead / BYTES_PER_TOKEN);
  const writes = notes.filter((n) => ['create', 'replace', 'update'].includes(n.action)).length;
  const summary = `About ${fmt(estimatedTokens)} tokens, once (${sources.length} source${sources.length === 1 ? '' : 's'} -> ${writes} note${writes === 1 ? '' : 's'} to write)`;
  return { root, vaultDir, facts, sources, bytesRead, estimatedTokens, notes, writes, summary, redactions: clean.stats };
}
const publicNote = (n) => ({ slug: n.slug, title: n.title, type: n.type, action: n.action, label: ACTION_LABEL[n.action] });

/** Read-only: what `learn` would read, what it would cost once, and what it would write. */
export function planLearn(projectDir, opts = {}) {
  const a = analyze(projectDir, opts);
  // Child projects are learned together with their parent, so the plan shows them too.
  const children = opts.children === false ? [] : a.facts.children.map((c) => { const p = analyze(c.dir, opts); return { name: c.name, projectDir: c.dir, estimatedTokens: p.estimatedTokens, writes: p.writes }; });
  const all = children.reduce((n, c) => n + c.estimatedTokens, a.estimatedTokens);
  return {
    projectDir: a.root, vaultDir: a.vaultDir, sources: a.sources, bytesRead: a.bytesRead, estimatedTokens: a.estimatedTokens,
    notes: a.notes.map(publicNote), redactions: a.redactions,
    summary: children.length ? `${a.summary}, plus ${children.length} child projects (${children.map((c) => c.name).join(', ')}): about ${fmt(all)} tokens in all, once` : a.summary,
    ...(children.length ? { children } : {}),
  };
}
/** Unedited module notes whose folder is gone, or is now a child project with its own notes. */
function dropStaleModules(a) {
  const current = new Set(a.notes.map((n) => n.slug)), childDirs = new Set(a.facts.children.map((c) => c.rel));
  for (const page of listVaultPages(a.vaultDir, {})) {
    const dir = /^- Path: `([^`]+?)\/`/m.exec(page.body)?.[1];
    if (!page.slug.startsWith('module-') || page.origin !== 'learned' || current.has(page.slug) || !dir || bodyHash(page.body) !== page.learned_hash) continue;
    if (childDirs.has(dir) || !fs.existsSync(path.join(a.root, dir))) deletePage(page.filePath, a.vaultDir);
  }
}

/** Scan once and write the learned notes. Never overwrites a page a person wrote or edited. */
export async function runLearn(projectDir, opts = {}) {
  const a = analyze(projectDir, opts);
  const rec = registerProject(a.root);
  const meta = { scope: 'project', projectId: rec.id || getProjectId(a.root), projectName: rec.name };
  const out = { created: [], updated: [], unchanged: [], preserved: [] };
  for (const n of a.notes) {
    if (n.action === 'unchanged') { out.unchanged.push(n.title); continue; }
    if (n.action === 'preserve') { out.preserved.push(n.old?.title || n.title); continue; }
    // A starter or learned page of the other type (e.g. a knowledge page where a playbook now goes) is moved, not duplicated.
    if (n.old && n.old.type !== n.type) deletePage(n.old.filePath, a.vaultDir);
    const input = {
      ...meta, type: n.type, slug: n.slug, title: n.title, body: n.body, status: 'verified', triggers: n.triggers,
      domains: [], tools: [], anchors: [], evidence: [], tags: ['learned'], origin: 'learned', learned_hash: n.hash,
      ...(n.parent ? { parent: n.parent } : {}), logDetail: 'onecontext learn',
    };
    let page = savePage(a.vaultDir, input);
    const stored = bodyHash(page.body);
    if (stored !== n.hash) page = savePage(a.vaultDir, { ...input, body: page.body, learned_hash: stored }); // keep the marker true to disk
    (n.action === 'create' ? out.created : out.updated).push(n.title);
  }
  const notesWritten = out.created.length + out.updated.length;
  // Link what was just learned: parent, child projects and components (see structure.mjs).
  let structure = null;
  try { dropStaleModules(a); structure = refreshStructure(a.root); } catch { /* the notes are saved either way */ }
  let recorded = null, indexed = null;
  const idx = await import('./index-db.mjs');
  const db = opts.db || (opts.reindex === false && opts.record === false ? null : idx.openIndexDb());
  try {
    if (db && opts.reindex !== false) indexed = idx.syncAllVaults(db, a.root);
    // One-time cost goes in the Token Meter so it shows next to what recall saves later. A no-op re-run costs nothing new.
    // Background refreshes (recordMeter: false) only count notes that are new; rewriting learned notes adds nothing.
    const meterNotes = opts.recordMeter === false ? out.created.length : notesWritten;
    if (db && opts.record !== false && meterNotes > 0) {
      recorded = { estimatedTokens: a.estimatedTokens, bytesOut: a.bytesRead };
      idx.recordTelemetry(db, { eventType: 'context_injected', projectId: meta.projectId, bytesIn: 0, bytesOut: a.bytesRead, detail: { kind: 'learn', projectDir: a.root, notesWritten, estimatedTokens: a.estimatedTokens } });
    }
  } finally { if (db && !opts.db) db.close?.(); }
  const children = [];
  if (opts.children !== false) for (const c of a.facts.children) {
    try { const r = await runLearn(c.dir, opts); markLearned(c.dir); children.push({ name: c.name, projectDir: c.dir, notesWritten: r.notesWritten }); } catch { /* learn the others */ }
  }
  return {
    projectDir: a.root, vaultDir: a.vaultDir, sources: a.sources, bytesRead: a.bytesRead, estimatedTokens: a.estimatedTokens,
    notes: a.notes.map(publicNote), summary: a.summary, redactions: a.redactions, ...out, notesWritten, recorded, indexed,
    ...(children.length ? { children } : {}), ...(structure?.parent ? { parent: structure.parent.name } : {}),
  };
}

/** One-line human summary of a learn result. */
export function describeLearnResult(r) {
  return `${r.created.length} created, ${r.updated.length} updated, ${r.unchanged.length} unchanged, ${r.preserved.length} preserved (user-edited)`;
}

// ------------------------------------------------------------------ auto-learn
// Event-driven refresh with zero LLM tokens: a cheap read-only fingerprint of the repo (git HEAD plus
// the top-level manifests and rule files) decides whether `learn` needs to run again. When nothing
// moved, nothing is read or written. Learned notes a person edited stay protected by learned_hash.
const FINGERPRINT_FILES = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'README.md', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'Dockerfile', '.env.example'];
const AUTO_LEARN_FILE = 'auto-learn.json';
const LEARN_STATE_FILE = 'learn-state.json';
const defaultHome = () => path.resolve(process.env.ONECONTEXT_HOME || path.join(os.homedir(), '.onecontext'));
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** The checked-out commit, read straight from .git (no git process), or '' outside a repo. */
export function gitHeadSha(projectDir) {
  try {
    let gitDir = path.join(projectDir, '.git');
    const st = fs.statSync(gitDir);
    if (st.isFile()) { // worktree or submodule: "gitdir: <path>"
      const m = fs.readFileSync(gitDir, 'utf8').match(/^gitdir:\s*(.+)$/m);
      if (!m) return '';
      gitDir = path.resolve(projectDir, m[1].trim());
    }
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = head.match(/^ref:\s*(.+)$/)?.[1];
    if (!ref) return /^[0-9a-f]{7,64}$/i.test(head) ? head : '';
    const dirs = [gitDir];
    const common = readText(path.join(gitDir, 'commondir'));
    if (common) dirs.push(path.resolve(gitDir, common.trim()));
    for (const d of dirs) {
      const sha = readText(path.join(d, ref)).trim();
      if (sha) return sha;
    }
    for (const d of dirs) {
      const packed = readText(path.join(d, 'packed-refs'));
      const line = packed.split('\n').find((l) => l.endsWith(' ' + ref));
      if (line) return line.split(' ')[0];
    }
    return 'unborn:' + ref;
  } catch { return ''; }
}
function readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } }

/** Fast, read-only fingerprint of what `learn` reads: git HEAD + size/mtime of key top-level files. */
export function computeRepoFingerprint(projectDir) {
  const root = path.resolve(projectDir || process.cwd());
  const head = gitHeadSha(root);
  const h = createHash('sha256').update('head:' + head + '\n');
  for (const name of FINGERPRINT_FILES) {
    try { const st = fs.statSync(path.join(root, name)); h.update(`${name}:${st.size}:${Math.floor(st.mtimeMs)}\n`); }
    catch { h.update(`${name}:-\n`); }
  }
  try {
    const wf = path.join(root, '.github', 'workflows');
    const entries = fs.readdirSync(wf).sort();
    for (const e of entries) {
      try { const st = fs.statSync(path.join(wf, e)); h.update(`wf/${e}:${st.size}:${Math.floor(st.mtimeMs)}\n`); } catch { h.update(`wf/${e}\n`); }
    }
  } catch { h.update('wf:-\n'); }
  return { fingerprint: h.digest('hex').slice(0, 32), head };
}

/** Auto-learn is on unless <home>/auto-learn.json says { "enabled": false }. */
export function readAutoLearn(homeDir = defaultHome()) {
  const cfg = readJson(path.join(homeDir, AUTO_LEARN_FILE));
  return !(cfg && cfg.enabled === false);
}

export function writeAutoLearn(homeDir = defaultHome(), enabled = true) {
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const file = path.join(homeDir, AUTO_LEARN_FILE);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ enabled: !!enabled, updatedAt: new Date().toISOString() }, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return !!enabled;
}

export const readLearnState = (projectDir) => readJson(path.join(getProjectVaultDir(projectDir), LEARN_STATE_FILE));

function writeLearnState(projectDir, state) {
  const file = path.join(getProjectVaultDir(projectDir), LEARN_STATE_FILE);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/** Record the current fingerprint after a manual `learn`, so the next auto check does not repeat it. */
export function markLearned(projectDir) {
  try {
    if (!fs.existsSync(getProjectVaultDir(projectDir))) return null;
    const fp = computeRepoFingerprint(projectRoot(projectDir));
    const state = { fingerprint: fp.fingerprint, head: fp.head, lastRunAt: new Date().toISOString() };
    writeLearnState(projectDir, state);
    return state;
  } catch { return null; }
}

/**
 * Re-run `learn` only when the repo fingerprint moved. Fail-open: never throws.
 * Returns { skipped: true, reason } or { skipped: false, result, state }.
 */
const AUTO_INFLIGHT = new Set();
export async function maybeAutoLearn({ projectDir, homeDir, env = process.env, ...opts } = {}) {
  try {
    if (!readAutoLearn(homeDir || defaultHome())) return { skipped: true, reason: 'disabled' };
    if (String(env.ONECONTEXT_AUTO_LEARN ?? '') === '0') return { skipped: true, reason: 'disabled-env' };
    if (!projectDir) return { skipped: true, reason: 'no-project' };
    const root = projectRoot(projectDir);
    if (root === path.resolve(os.homedir())) return { skipped: true, reason: 'home-dir' };
    if (!fs.existsSync(getProjectVaultDir(root))) return { skipped: true, reason: 'no-vault' };
    const fp = computeRepoFingerprint(root);
    const prev = readLearnState(root);
    if (prev && prev.fingerprint === fp.fingerprint) return { skipped: true, reason: 'unchanged' };
    if (AUTO_INFLIGHT.has(root)) return { skipped: true, reason: 'running' };
    AUTO_INFLIGHT.add(root);
    try {
      const result = await runLearn(root, { ...opts, recordMeter: false });
      const state = { fingerprint: fp.fingerprint, head: fp.head, lastRunAt: new Date().toISOString() };
      writeLearnState(root, state);
      return { skipped: false, result, state };
    } finally { AUTO_INFLIGHT.delete(root); }
  } catch (e) {
    return { skipped: true, reason: 'error', error: String(e?.message || e) };
  }
}
