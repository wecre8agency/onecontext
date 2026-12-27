// What is inside a folder: child repositories (products of a company, submodules) and components
// (packages of a monorepo, services, crates). Read-only, bounded, no git process, no vault access:
// shared by the repo snapshot, `learn` and the project structure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NEVER = new Set(['node_modules', 'vendor', '__pycache__', 'venv', 'Pods', 'DerivedData']);
const BUILD_OUTPUT = new Set(['dist', 'build', 'out', 'coverage', 'target', 'tmp', 'temp']);
const CONTAINERS = new Set(['packages', 'apps', 'services', 'libs', 'lib', 'modules', 'crates', 'plugins', 'extensions', 'projects', 'components', 'cmd']);
const MANIFESTS = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'composer.json', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'Gemfile', 'pubspec.yaml', 'mix.exs', 'Package.swift'];
export const MAX_CHILDREN = 40;
export const MAX_COMPONENTS = 24;
const MAX_VISITED = 600;

const readText = (file, max = 64000) => {
  try {
    const st = fs.lstatSync(file);
    return st.isFile() ? fs.readFileSync(file, 'utf8').slice(0, max) : '';
  } catch { return ''; }
};
const readJson = (file) => { try { return JSON.parse(readText(file, 1e6)); } catch { return null; } };
// macOS asks the user before a background process may look into these, and the read hangs until they answer.
const PERSONAL = new Set(['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures', 'Public']);
/** A personal folder of the user's home: a scan that starts at home does not look into it. */
export const isPersonalFolder = (dir, name) => PERSONAL.has(name) && path.resolve(dir) === path.resolve(os.homedir());
const subdirs = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && !NEVER.has(e.name) && !isPersonalFolder(dir, e.name)).map((e) => e.name).sort(); }
  catch { return []; }
};

// ------------------------------------------------------------------ git, without running git
/** The real git directory of a checkout, or null. */
function gitDirOf(dir) {
  const dot = path.join(dir, '.git');
  try {
    if (fs.statSync(dot).isDirectory()) return dot;
    const to = /^gitdir:\s*(.+)$/m.exec(readText(dot, 4000))?.[1]?.trim();
    return to ? path.resolve(dir, to) : null;
  } catch { return null; }
}
/** A linked worktree is another checkout of a repo we already know, never a project of its own. */
export function isWorktree(dir) {
  return /[\\/]worktrees[\\/][^\\/]+[\\/]?$/.test(gitDirOf(dir) || '');
}
export const isRepo = (dir) => !!gitDirOf(dir) && !isWorktree(dir);

/** "acme" for git@github.com:acme/web.git or https://github.com/acme/web; '' when there is no remote. */
export function remoteOwner(dir) {
  const config = readText(path.join(gitDirOf(dir) || dir, 'config'));
  const origin = /\[remote "origin"\]([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(config)?.[1] || '';
  const url = /^\s*url\s*=\s*(\S+)/m.exec(origin)?.[1] || '';
  return (/[/:]([^/:]+)\/[^/]+?(?:\.git)?\/?$/.exec(url)?.[1] || '').toLowerCase();
}

/**
 * Repositories inside a folder, up to two levels down ("acme/web", "acme/services/api").
 * The `.git` check comes before the build-output check, so a product called "build" is still found.
 * A folder with its own OneContext vault counts as one project and is not looked into: what is inside
 * belongs to it, not to the folder above. Someone else's repo cloned inside a subfolder is left out.
 * @returns {{dir: string, rel: string, name: string}[]}
 */
export function discoverChildRepos(root, { maxDepth = 2, max = MAX_CHILDREN } = {}) {
  const out = [];
  let visited = 0;
  const walk = (dir, rel, depth) => {
    for (const name of subdirs(dir)) {
      if (out.length >= max || visited++ > MAX_VISITED) return;
      const abs = path.join(dir, name), r = rel ? rel + '/' + name : name;
      const known = fs.existsSync(path.join(abs, '.onecontext', 'wiki'));
      if (known || fs.existsSync(path.join(abs, '.git'))) { if (known || isRepo(abs)) out.push({ dir: abs, rel: r, name }); continue; }
      if (depth < maxDepth && !BUILD_OUTPUT.has(name)) walk(abs, r, depth + 1);
    }
  };
  walk(path.resolve(root), '', 1);
  const owner = sharedOwner(out);
  return owner ? out.filter((r) => !r.rel.includes('/') || [owner, ''].includes(remoteOwner(r.dir))) : out;
}
/**
 * Repos named after another one next to them are parts of that product: "shop-admin" and "shop-ios"
 * belong to "shop" when all have the same remote owner. Returns that repo (longest name wins), or null.
 */
export function productOf(repo, repos) {
  const name = repo.name.toLowerCase(), owner = remoteOwner(repo.dir);
  return repos.filter((r) => r.dir !== repo.dir && /^[-_.]/.test(name.slice(r.name.length)) && name.startsWith(r.name.toLowerCase()) && remoteOwner(r.dir) === owner)
    .sort((a, b) => b.name.length - a.name.length)[0] || null;
}

// ------------------------------------------------------------------ which folders may be a parent
const GENERIC = new Set(['code', 'coding', 'project', 'projects', 'dev', 'develop', 'development', 'developer', 'src', 'source', 'sources', 'repo', 'repos', 'repositories', 'git', 'github', 'gitlab', 'bitbucket', 'work', 'workspace', 'workspaces', 'documents', 'desktop', 'downloads', 'home', 'sites', 'www', 'htdocs', 'tmp', 'temp', 'misc', 'sandbox', 'playground', 'personal', 'stuff', 'apps', 'tools', 'test', 'tests', 'go', 'programming', 'experiments', 'clones', 'oss', 'forks', 'learning']);
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/** Home, temp and system folders hold unrelated things: they are never anyone's parent project. */
export function isUnsafeParent(dir) {
  const abs = real(dir), home = real(os.homedir());
  if (abs === path.parse(abs).root || abs === home || home.startsWith(abs + path.sep)) return true;
  if ([os.tmpdir(), '/tmp', '/var/tmp'].some((t) => real(t) === abs)) return true;
  return process.platform !== 'win32' && /^\/(?:usr|opt|etc|bin|sbin|System|Library|Applications)(?:\/|$)/.test(abs);
}
/** The one remote owner most of these repos share (at least two, and more than half), or ''. */
export function sharedOwner(repos) {
  const n = new Map();
  for (const r of repos) { const o = remoteOwner(r.dir); if (o) n.set(o, (n.get(o) || 0) + 1); }
  const [owner, count] = [...n].sort((a, b) => b[1] - a[1])[0] || ['', 0];
  return count >= 2 && count > repos.length / 2 ? owner : '';
}
/**
 * Does this folder group its repos on purpose?
 *  - a git repo with repos inside it (submodules, nested checkouts): yes
 *  - a plain folder: it needs two or more repos, and a generic name ("code", "projects") also needs
 *    them to share a remote owner, so a folder of unrelated clones is never turned into a company
 *  - `create`: no vault there yet, so ask for the strongest signal: a specific name AND a shared owner
 */
export function groupsRepos(dir, repos, { create = false } = {}) {
  if (isUnsafeParent(dir) || !repos.length) return false;
  if (isRepo(dir)) return true;
  if (repos.length < 2) return false;
  const specific = !GENERIC.has(path.basename(dir).toLowerCase());
  if (create) return specific && !!sharedOwner(repos);
  return specific || !!sharedOwner(repos);
}

// ------------------------------------------------------------------ manifests and components
const tomlTable = (text, name) => new RegExp('^\\[' + name.replace(/\./g, '\\.') + '\\][ \\t]*$([\\s\\S]*?)(?=^\\[|$(?![\\s\\S]))', 'm').exec(text)?.[1] || '';
const tomlString = (table, key) => new RegExp('^\\s*' + key + '\\s*=\\s*["\']([^"\']+)["\']', 'm').exec(table)?.[1] || '';
const tomlArray = (table, key) => [...(new RegExp('^\\s*' + key + '\\s*=\\s*\\[([\\s\\S]*?)\\]', 'm').exec(table)?.[1] || '').matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);

/** Name, description and dependency names from whichever manifests a folder has; null when it has none. */
export function readManifest(dir) {
  if (!MANIFESTS.some((f) => fs.existsSync(path.join(dir, f)))) return null;
  const out = { names: [], description: '', deps: [] };
  const pkg = readJson(path.join(dir, 'package.json'));
  if (pkg && typeof pkg === 'object') {
    if (typeof pkg.name === 'string') out.names.push(pkg.name);
    if (typeof pkg.description === 'string') out.description = pkg.description;
    for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) out.deps.push(...Object.keys(pkg[k] || {}));
  }
  const py = readText(path.join(dir, 'pyproject.toml'));
  if (py) {
    const project = tomlTable(py, 'project'), poetry = tomlTable(py, 'tool.poetry');
    out.names.push(tomlString(project, 'name') || tomlString(poetry, 'name'));
    out.description ||= tomlString(project, 'description') || tomlString(poetry, 'description');
    out.deps.push(...tomlArray(project, 'dependencies').map((d) => /^[\w.-]+/.exec(d)?.[0] || ''));
    out.deps.push(...[...tomlTable(py, 'tool.poetry.dependencies').matchAll(/^\s*([\w.-]+)\s*=/gm)].map((m) => m[1]));
  }
  const cargo = readText(path.join(dir, 'Cargo.toml'));
  if (cargo) {
    out.names.push(tomlString(tomlTable(cargo, 'package'), 'name'));
    out.description ||= tomlString(tomlTable(cargo, 'package'), 'description');
    out.deps.push(...[...tomlTable(cargo, 'dependencies').matchAll(/^\s*([\w-]+)(?:\.workspace)?\s*=/gm)].map((m) => m[1]));
  }
  const gomod = readText(path.join(dir, 'go.mod'));
  if (gomod) {
    out.names.push(/^module\s+(\S+)/m.exec(gomod)?.[1] || '');
    out.deps.push(...[...gomod.matchAll(/^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/\S+)\s+v\S+/gm)].map((m) => m[1]));
  }
  out.names = [...new Set(out.names.filter(Boolean))];
  out.deps = [...new Set(out.deps.filter(Boolean))];
  return out;
}

/** Workspace member patterns a project declares itself (npm/yarn/bun, pnpm, lerna, Cargo, Go, uv). */
function declaredPatterns(root) {
  const pkg = readJson(path.join(root, 'package.json')), lerna = readJson(path.join(root, 'lerna.json'));
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  const pnpm = /^packages:\s*$([\s\S]*?)(?=^\S|$(?![\s\S]))/m.exec(readText(path.join(root, 'pnpm-workspace.yaml')))?.[1] || '';
  const gowork = readText(path.join(root, 'go.work'));
  return [
    ...list(pkg?.workspaces), ...list(pkg?.workspaces?.packages), ...list(lerna?.packages),
    ...[...pnpm.matchAll(/^\s*-\s*["']?([^"'\s#]+)/gm)].map((m) => m[1]),
    ...tomlArray(tomlTable(readText(path.join(root, 'Cargo.toml')), 'workspace'), 'members'),
    ...tomlArray(tomlTable(readText(path.join(root, 'pyproject.toml')), 'tool.uv.workspace'), 'members'),
    ...[...gowork.matchAll(/^\s*(?:use\s+)?(\.{1,2}\/[^\s)]+)/gm)].map((m) => m[1]),
  ].map((p) => p.replace(/^\.\//, '').replace(/\/+$/, '')).filter(Boolean);
}
/** Expand "packages/*" style patterns to real folders. `*` matches one level, `**` up to three. */
function expand(root, pattern) {
  let found = [''];
  for (const part of pattern.split('/')) {
    if (part === '..' || part === '.') return [];
    const next = [];
    for (const base of found) {
      const kids = part.includes('*') ? subdirs(path.join(root, base)) : [];
      if (part === '**') {
        next.push(base);
        let level = [base];
        for (let i = 0; i < 3; i++) { level = level.flatMap((b) => subdirs(path.join(root, b)).map((k) => (b ? b + '/' : '') + k)).slice(0, 200); next.push(...level); }
      } else if (part.includes('*')) {
        const re = new RegExp('^' + part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
        next.push(...kids.filter((k) => re.test(k)).map((k) => (base ? base + '/' : '') + k));
      } else next.push((base ? base + '/' : '') + part);
    }
    found = next.slice(0, 400);
  }
  return found.filter(Boolean);
}
/**
 * The components of one project: declared workspace members, plus folders with their own manifest at
 * the top level or inside a container folder (apps/, packages/, services/...). Child repositories are
 * projects of their own and are left out.
 * @returns {{dir: string, name: string, names: string[], description: string, deps: string[]}[]}
 */
export function detectComponents(root, { children = discoverChildRepos(root), max = MAX_COMPONENTS } = {}) {
  const base = path.resolve(root), taken = children.map((c) => c.rel);
  const inChild = (rel) => taken.some((t) => rel === t || rel.startsWith(t + '/'));
  const patterns = declaredPatterns(base);
  const dropped = new Set(patterns.filter((p) => p.startsWith('!')).flatMap((p) => expand(base, p.slice(1))));
  const rels = patterns.filter((p) => !p.startsWith('!')).flatMap((p) => expand(base, p));
  for (const d of subdirs(base)) {
    if (!BUILD_OUTPUT.has(d)) rels.push(d);
    if (CONTAINERS.has(d)) rels.push(...subdirs(path.join(base, d)).map((s) => d + '/' + s));
  }
  const out = [], seen = new Set();
  for (const rel of rels) {
    if (out.length >= max) break;
    if (seen.has(rel) || dropped.has(rel) || inChild(rel) || fs.existsSync(path.join(base, rel, '.git'))) continue;
    seen.add(rel);
    let st; try { st = fs.lstatSync(path.join(base, rel)); } catch { continue; }
    const m = st.isDirectory() ? readManifest(path.join(base, rel)) : null;
    if (m) out.push({ dir: rel, name: path.basename(rel), names: m.names, description: m.description, deps: m.deps });
  }
  return out.sort((a, b) => (a.dir < b.dir ? -1 : 1));
}
