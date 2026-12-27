// Rename, move (in the project tree) and delete project vaults. Used by the picker in the UI.
import fs from 'node:fs';
import path from 'node:path';
import { getOneContextHome, getProjectVaultDir, listProjects, unregisterProject, updateProject } from './paths.mjs';
import { clearParent, rewriteMaps, setParent, structureEnabled } from './structure.mjs';
import { redactText } from './redactor.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const find = (id) => {
  const rec = listProjects().find((p) => p.id === id);
  if (!rec) throw fail(404, 'Unknown vault');
  return rec;
};
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
/** The vault of the home folder is ~/.onecontext itself: every other vault's data lives in there. */
export function holdsOneContextHome(rootPath) {
  const rel = path.relative(real(getProjectVaultDir(rootPath)), real(getOneContextHome()));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

/** Display names end up in headings and [[id|title]] links, so markup characters are refused. */
export function cleanVaultName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/ {2,}/g, ' ') : '';
  if (!name) throw fail(400, 'Enter a name');
  if (name.length > 60) throw fail(400, 'Use 60 characters or fewer');
  if (/[\u0000-\u001f\u007f[\]|<>`]/.test(name)) throw fail(400, 'A name cannot contain [ ] | < > or `');
  if (redactText(name).text !== name) throw fail(400, 'That name looks like a secret');
  return name;
}

/** Change a vault's display name and/or parent (parentId null = top level). The folder on disk is not renamed. */
export function editVault(id, { name, parentId } = {}) {
  let rec = find(id);
  const changed = new Map(), note = (rows) => { for (const c of rows || []) changed.set(c.projectId, c); };
  const label = name === undefined ? rec.name : cleanVaultName(name);
  // Parent first: it is the part that can be refused, and then nothing has been changed yet.
  if (parentId !== undefined && (parentId || null) !== (rec.parentId || null)) {
    const res = parentId ? setParent(rec.rootPath, find(parentId).rootPath) : clearParent(rec.rootPath);
    if (res.error) throw fail(400, res.error[0].toUpperCase() + res.error.slice(1));
    note(res.changed);
  }
  if (label !== rec.name) {
    updateProject(rec.rootPath, { name: label });
    const rows = listProjects(), me = rows.find((p) => p.id === id);
    if (structureEnabled()) note(rewriteMaps(rows.filter((p) => p.id === id || p.id === me.parentId || p.parentId === id || (me.parentId && p.parentId === me.parentId)).map((p) => p.id)));
  }
  rec = find(id);
  return { project: rec, changed: [...changed.values()] };
}

function moveDir(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
  try { fs.renameSync(from, to); } catch (err) {
    if (err.code !== 'EXDEV') throw err; // another disk: copy completely, then remove
    fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
    fs.rmSync(from, { recursive: true, force: true });
  }
}
/**
 * Delete a project vault: its notes move to <home>/trash (nothing is erased) and the project leaves the
 * registry. Code in the project folder is never touched. It stays deleted: only `onecontext init` there starts a new one.
 */
export function deleteVault(id, { activeId = null } = {}) {
  const rec = find(id);
  if (rec.id === activeId || holdsOneContextHome(rec.rootPath)) throw fail(409, 'OneContext is running from this vault, so it cannot be deleted');
  const vaultDir = getProjectVaultDir(rec.rootPath);
  let trashDir = null;
  if (fs.lstatSync(vaultDir, { throwIfNoEntry: false })) {
    trashDir = path.join(getOneContextHome(), 'trash', `${rec.id}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    moveDir(vaultDir, trashDir);
  }
  const children = listProjects().filter((p) => p.parentId === rec.id);
  unregisterProject(rec.rootPath);
  for (const c of children) updateProject(c.rootPath, { parentId: null, parentManual: false });
  const changed = structureEnabled() ? rewriteMaps([rec.parentId, ...children.map((c) => c.id)]) : [];
  return { deleted: true, id: rec.id, name: rec.name, vaultDir, trashDir, changed };
}
