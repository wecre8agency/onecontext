// Project structure: parent (a company or workspace folder) › child (a product or repository) › component
// (a package, service or module), linked automatically so the graph and recall know what belongs to what.
//
// Every project has one page, "Project map: <name>", rebuilt by OneContext from the folders on disk and
// the project registry. It carries real relations in "## Related":
//     child of / parent of   another project's map (other vault, linked by page id)
//     has component          a module note `learn` wrote in the same vault
//     depends on             a sibling project this one declares as a dependency
// Relations a person or agent adds to the page are kept. Deterministic, local, no model calls.
// Off switch: ONECONTEXT_STRUCTURE=0.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { discoverChildRepos, detectComponents, groupsRepos, isRepo, isUnsafeParent, productOf, readManifest } from './discover.mjs';
import { getProjectVaultDir, projectRoot, registerProject, updateProject, listProjects, projectFamily, isRemovedProject } from './paths.mjs';
import { ensureVault, listVaultPages, readPageByPath, savePage } from './wiki.mjs';
import { parseRelations, withRelation } from './relations.mjs';
import { redactText } from './redactor.mjs';
import { excludeFromGit, refreshRepoSnapshot } from './repo-snapshot.mjs';

export const MAP_SLUG = 'project-map';
export const structureEnabled = (env = process.env) => env.ONECONTEXT_STRUCTURE !== '0';
const AUTO_MARK = /<!-- onecontext:structure ([^>]*)-->/;
const STRUCTURAL = new Set(['child of', 'parent of', 'has component', 'component of']);
const hasVault = (dir) => fs.existsSync(path.join(getProjectVaultDir(dir), 'wiki'));
const mapId = (projectId) => `project:${projectId}:knowledge:${MAP_SLUG}`;
const mapFile = (dir) => path.join(getProjectVaultDir(dir), 'wiki', 'knowledge', MAP_SLUG + '.md');
const recordAt = (dir) => listProjects().find((p) => p.rootPath === projectRoot(dir)) || registerProject(dir);
const oneLine = (s, max = 200) => { const t = String(s || '').replace(/[[\]|<>]/g, ' ').replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max - 1) + '…' : t; };

/** Repos below a folder, without the ones whose vault the user deleted. */
const keptRepos = (dir) => discoverChildRepos(dir).filter((r) => !isRemovedProject(r.dir));
/** The repos inside a project that are its children, or [] when the folder does not group them on purpose. */
function childRepos(dir) {
  const repos = keptRepos(dir);
  const flagged = listProjects().some((p) => p.rootPath === dir && p.workspace);
  return (flagged && !isUnsafeParent(dir)) || groupsRepos(dir, repos) ? repos : [];
}
/**
 * The folder above a project that owns it: the nearest one that has a vault (or was marked as a
 * workspace) and groups its repos. A folder without a vault is adopted only on a strong signal: a
 * specific name and repos that share one remote owner.
 */
export function findFolderParent(dir) {
  const root = projectRoot(dir);
  let up = path.dirname(root);
  for (let i = 0; i < 3 && !isUnsafeParent(up); i++, up = path.dirname(up)) {
    if (isRemovedProject(up)) continue;
    const repos = keptRepos(up);
    if (!repos.some((r) => r.dir === root)) continue;
    const flagged = listProjects().some((p) => p.rootPath === up && p.workspace);
    if (flagged || groupsRepos(up, repos, { create: !hasVault(up) })) return up;
  }
  return null;
}
/** The project directly above this one: the product it is named after ("shop" for "shop-admin"), else the folder's. */
export function findParent(dir) {
  const root = projectRoot(dir), up = findFolderParent(root);
  if (!up) return null;
  const repos = keptRepos(up);
  return productOf(repos.find((r) => r.dir === root), repos)?.dir || up;
}
function ensureProject(dir) {
  const rec = recordAt(dir);
  if (!hasVault(dir)) {
    ensureVault(getProjectVaultDir(dir), { scope: 'project', projectId: rec.id });
    if (isRepo(dir)) excludeFromGit(dir);
  }
  return rec;
}

// ------------------------------------------------------------------ the map page
function describe(dir) {
  const m = readManifest(dir);
  if (m?.description) return oneLine(m.description);
  let text = '';
  for (const f of ['README.md', 'readme.md', 'README']) { try { text = fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 8000); break; } catch { /* next */ } }
  const para = text.replace(/```[\s\S]*?```/g, '').split(/\n\s*\n/).map((p) => p.trim()).find((p) => p.length > 20 && !/^[#!<[>|`-]/.test(p));
  return oneLine(para);
}
/** Package names a project publishes and every name it depends on, its components included. */
function packages(dir) {
  const parts = [readManifest(dir), ...detectComponents(dir)].filter(Boolean);
  return { names: new Set(parts.flatMap((p) => p.names)), deps: new Set(parts.flatMap((p) => p.deps)) };
}
function writeMap(rec) {
  const dir = rec.rootPath, vaultDir = getProjectVaultDir(dir), rows = listProjects().filter((p) => fs.existsSync(p.rootPath));
  const parent = rows.find((p) => p.id === rec.parentId);
  const children = rows.filter((p) => p.parentId === rec.id).sort((a, b) => a.name.localeCompare(b.name));
  const siblings = parent ? rows.filter((p) => p.parentId === parent.id && p.id !== rec.id) : [];
  const components = detectComponents(dir);
  const modules = listVaultPages(vaultDir, { scope: 'project', projectId: rec.id }).filter((p) => p.slug.startsWith('module-') && p.origin === 'learned');
  const old = fs.existsSync(mapFile(dir)) ? readPageByPath(mapFile(dir), { vaultDir }) : null;
  // A lone project with nothing above, below or inside it needs no map (and keeps an existing one current).
  if (!old && !parent && !children.length && !components.length && !modules.length) return null;

  const role = parent ? `child project of ${parent.name}${children.length ? ', with child projects of its own' : ''}` : children.length ? 'parent workspace' : 'project';
  const about = describe(dir);
  const lines = [`# Project map: ${rec.name}`, '', 'What this project belongs to and what it is made of. Kept current by OneContext; relations you add below are kept.', '',
    `- **Role:** ${role}`, ...(about ? [`- **What it is:** ${about}`] : []), `- **Path:** \`${dir}\``, ''];
  if (children.length) lines.push('## Child projects', '', ...children.map((c) => { const d = describe(c.rootPath); return `- **${c.name}** (\`${path.relative(dir, c.rootPath) || c.rootPath}\`)${d ? ': ' + d : ''}`; }), '');
  if (components.length) lines.push('## Components', '', ...components.map((c) => `- \`${c.dir}/\`${c.names[0] && c.names[0] !== c.name ? ` (${oneLine(c.names[0], 80)})` : ''}${c.description ? ': ' + oneLine(c.description) : ''}`), '');

  const auto = [];
  if (parent) auto.push([mapId(parent.id), `Project map: ${parent.name}`, 'child of']);
  for (const c of children) auto.push([mapId(c.id), `Project map: ${c.name}`, 'parent of']);
  for (const m of modules) auto.push([m.slug, m.title, 'has component']);
  if (siblings.length) {
    const mine = packages(dir);
    for (const s of siblings) if ([...packages(s.rootPath).names].some((n) => mine.deps.has(n) && !mine.names.has(n))) auto.push([mapId(s.id), `Project map: ${s.name}`, 'depends on']);
  }
  let body = lines.join('\n').trimEnd();
  for (const [target, title, label] of auto) body = withRelation(body, target, title, label).body;
  // Keep what people and agents linked here; drop only what an earlier rebuild added and is no longer true.
  const now = new Set(auto.map(([t]) => t)), before = new Set((AUTO_MARK.exec(old?.body || '')?.[1] || '').split(/\s+/).filter(Boolean));
  const titles = new Map([...String(old?.body || '').matchAll(/\[\[([^\]|]+)\|([^\]]+)\]\]/g)].map((m) => [m[1].trim(), m[2]]));
  for (const r of parseRelations(old?.body)) if (!now.has(r.target) && !before.has(r.target) && !STRUCTURAL.has(r.label)) body = withRelation(body, r.target, titles.get(r.target), r.label).body;
  body = redactText(`${body.trimEnd()}\n\n<!-- onecontext:structure ${[...now].join(' ')} -->`).text;
  if (old && String(old.body).trim() === body.trim()) return null;
  return savePage(vaultDir, { scope: 'project', projectId: rec.id, type: 'knowledge', slug: MAP_SLUG, title: `Project map: ${rec.name}`, status: 'verified',
    triggers: ['project map', 'parent project', 'child projects', 'which projects', `${rec.name} components`, `part of ${rec.name}`],
    tags: ['project-map', 'repo-snapshot', 'auto'], body, logDetail: 'project structure' });
}

// ------------------------------------------------------------------ refresh
/**
 * Bring a project's structure up to date: its children get their own memory and a link back, its parent
 * is found (or adopted) and lists it, and the maps that changed are rewritten. Writes nothing when
 * nothing changed. Never throws for one bad folder.
 * @returns {{project, parent, children: object[], changed: {vaultDir, projectId}[]} | null}
 */
export function refreshStructure(projectDir) {
  const root = projectRoot(projectDir);
  if (!structureEnabled() || !hasVault(root) || isUnsafeParent(root)) return null;
  const changed = new Map();
  const note = (rec, page) => { if (page) changed.set(rec.id, { vaultDir: getProjectVaultDir(rec.rootPath), projectId: rec.id }); };
  const attach = (rec, parentId) => (rec.parentId === parentId || rec.detached || rec.parentManual || rec.id === parentId || projectFamily(rec.id).descendants.includes(parentId)
    ? rec : updateProject(rec.rootPath, { parentId }));
  let rec = recordAt(root);

  const repos = childRepos(root);
  for (const r of repos) {
    try {
      const isNew = !hasVault(r.dir);
      const child = attach(ensureProject(r.dir), ensureProject(productOf(r, repos)?.dir || root).id);
      if (isNew) note(child, refreshRepoSnapshot(r.dir).page);
    } catch { /* unreadable or sensitive path: leave this one out */ }
  }
  // A child that moved away or was deleted is no longer listed; links made by hand stay.
  for (const p of listProjects()) if (p.parentId === rec.id && !p.parentManual && (!fs.existsSync(p.rootPath) || findParent(p.rootPath) !== root)) updateProject(p.rootPath, { parentId: null });

  const up = rec.detached || rec.parentManual ? null : findParent(root);
  if (up) rec = attach(rec, ensureProject(up).id);

  const rows = listProjects(), family = projectFamily(rec.id, rows);
  const near = rows.filter((p) => p.id === rec.parentId || family.descendants.includes(p.id));
  for (const p of [rec, ...near]) { try { if (hasVault(p.rootPath)) note(p, writeMap(p)); } catch { /* keep the others */ } }
  return { project: rec, parent: rows.find((p) => p.id === rec.parentId) || null, children: rows.filter((p) => p.parentId === rec.id), family, changed: [...changed.values()] };
}
/** Cheap read-only signature of everything the map is built from; the daemon refreshes only when it moves. */
export function structureFingerprint(projectDir) {
  const root = projectRoot(projectDir), rows = listProjects(), me = rows.find((p) => p.rootPath === root);
  const stamp = (dir) => ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'README.md'].map((f) => { try { return Math.floor(fs.statSync(path.join(dir, f)).mtimeMs); } catch { return 0; } });
  let notes = [];
  try { notes = fs.readdirSync(path.join(getProjectVaultDir(root), 'wiki', 'knowledge')).filter((f) => f.startsWith('module-') || f === MAP_SLUG + '.md'); } catch { /* no vault */ }
  const repos = childRepos(root);
  return createHash('sha256').update(JSON.stringify([
    me?.parentId, me?.detached, rows.filter((p) => me && p.parentId === me.id).map((p) => p.id), findParent(root), stamp(root), notes,
    repos.map((r) => [r.rel, stamp(r.dir)]), detectComponents(root, { children: repos }).map((c) => [c.dir, c.names, c.description, c.deps]),
  ])).digest('hex').slice(0, 24);
}

// ------------------------------------------------------------------ by hand (CLI, onecontext_link)
/** Put one project under another, wherever the folders are. Detection never overrides it. */
export function setParent(childDir, parentDir) {
  if (isUnsafeParent(projectRoot(parentDir))) return { error: 'home, temp and system folders cannot be a parent project' };
  const child = ensureProject(projectRoot(childDir)), parent = ensureProject(projectRoot(parentDir));
  if (child.id === parent.id) return { error: 'a project cannot be its own parent' };
  if (projectFamily(child.id).descendants.includes(parent.id)) return { error: `${parent.name} is already inside ${child.name}` };
  const before = child.parentId;
  updateProject(child.rootPath, { parentId: parent.id, parentManual: true, detached: false });
  return { child, parent, changed: rewriteMaps([child.id, parent.id, before]) };
}
/** Take a project out of its parent and keep it out. */
export function clearParent(childDir) {
  const rec = recordAt(childDir), before = rec.parentId;
  updateProject(rec.rootPath, { parentId: null, parentManual: false, detached: true });
  return { child: rec, changed: rewriteMaps([rec.id, before]) };
}
/** Treat a folder as a parent workspace whatever it is called and whoever owns its repos. */
export function markWorkspace(dir) {
  const root = projectRoot(dir);
  if (isUnsafeParent(root)) return { error: 'home, temp and system folders cannot be a parent project' };
  ensureProject(root);
  updateProject(root, { workspace: true });
  return refreshStructure(root);
}
/** Rewrite the project maps of these ids; returns the vaults whose map changed. */
export function rewriteMaps(ids) {
  const out = [];
  for (const p of listProjects()) if (ids.includes(p.id) && hasVault(p.rootPath) && writeMap(p)) out.push({ vaultDir: getProjectVaultDir(p.rootPath), projectId: p.id });
  return out;
}

// ------------------------------------------------------------------ reading it back
/** The whole family as a tree, from the topmost parent of `projectDir`. */
export function structureTree(projectDir) {
  const rows = listProjects().filter((p) => fs.existsSync(p.rootPath)), me = rows.find((p) => p.rootPath === projectRoot(projectDir));
  if (!me) return null;
  const top = projectFamily(me.id, rows).ancestors.at(-1) || me.id;
  const build = (p, seen) => ({
    name: p.name, id: p.id, path: p.rootPath, ...(p.id === me.id ? { current: true } : {}),
    components: detectComponents(p.rootPath).map((c) => c.dir),
    children: rows.filter((c) => c.parentId === p.id && !seen.has(c.id)).sort((a, b) => a.name.localeCompare(b.name)).map((c) => build(c, new Set([...seen, c.id]))),
  });
  return build(rows.find((p) => p.id === top) || me, new Set([top]));
}
/** One or two lines for session start: where this project sits. '' when it stands alone. */
export function structureLine(projectDir, max = 600) {
  const rows = listProjects(), me = rows.find((p) => p.rootPath === projectRoot(projectDir));
  if (!me) return '';
  const name = (id) => rows.find((p) => p.id === id)?.name;
  const chain = [...projectFamily(me.id, rows).ancestors].reverse().map(name).filter(Boolean);
  const children = rows.filter((p) => p.parentId === me.id).map((p) => p.name), components = detectComponents(me.rootPath).map((c) => c.dir);
  if (!chain.length && !children.length && !components.length) return '';
  return oneLine([`Project structure: ${[...chain, me.name + ' (this project)'].join(' › ')}.`,
    children.length ? `Child projects: ${children.join(', ')}.` : '', components.length ? `Components: ${components.join(', ')}.` : ''].filter(Boolean).join(' '), max);
}
