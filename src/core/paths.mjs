import fs from 'node:fs';
import path from 'node:path';
import { getOneContextHome, getToggleState } from './toggle.mjs';
import { sqliteDriver } from './sqlite.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { slugify } from './markdown.mjs';
import { redactText } from './redactor.mjs';

export { getOneContextHome, getToggleState };
export const projectRoot = dir => path.resolve(dir || process.env.ONECONTEXT_PROJECT_DIR || process.cwd());
export const getPersonalVaultDir = () => path.join(getOneContextHome(), 'personal');
export const getProjectVaultDir = dir => path.join(projectRoot(dir), '.onecontext');
export function getProjectId(dir) {
  const root = projectRoot(dir);
  return slugify(redactText(path.basename(root)).text) + '-' + createHash('sha256').update(root).digest('hex').slice(0, 6);
}
export function atomicWrite(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, data, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

// Keep synchronous read/modify/write operations consistent across hook and daemon processes.
export function withLock(file, work) {
  const DatabaseSync = sqliteDriver();
  if (!DatabaseSync) return withFileLock(file + '.pid', work);
  // SQLite releases its OS lock when a process dies, including after SIGKILL.
  const lock = new DatabaseSync(file);
  try {
    lock.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    return work();
  } finally {
    lock.close();
  }
}

function updateToggle(value) {
  const home = getOneContextHome();
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  // Use one lock across Node versions, including installations without node:sqlite.
  return withFileLock(path.join(home, '.toggle-lock.pid'), () => {
    const enabled = value ?? !getToggleState().enabled;
    const state = { enabled, paused: !enabled, updatedAt: new Date().toISOString() };
    atomicWrite(path.join(home, 'toggle.json'), JSON.stringify(state) + '\n');
    return state;
  });
}
export function setEnabled(enabled) {
  if (typeof enabled !== 'boolean') throw new TypeError('enabled must be a boolean');
  return updateToggle(enabled);
}
export function toggleEnabled() {
  return updateToggle();
}

export function listProjects() {
  try { return JSON.parse(fs.readFileSync(path.join(getOneContextHome(), 'projects.json'), 'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return []; throw err; }
}
export function registerProject(dir) {
  const home = getOneContextHome(), rootPath = projectRoot(dir);
  if (redactText(rootPath).text !== rootPath) throw new Error('Project path contains sensitive data');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  return withLock(path.join(home, '.registry-lock'), () => {
    const rows = listProjects();
    const now = new Date().toISOString();
    let record = rows.find(row => row.rootPath === rootPath);
    if (!record) {
      record = { id: getProjectId(rootPath), name: path.basename(rootPath), rootPath, addedAt: now };
      rows.push(record);
      forgetRemoved(rootPath);
    }
    record.lastOpenedAt = now;
    atomicWrite(path.join(home, 'projects.json'), JSON.stringify(rows, null, 2) + '\n');
    return record;
  });
}
// Folders whose vault the user deleted. Nothing automatic makes a vault there again (see deletedVault); only an
// explicit registerProject (`onecontext init`) clears the entry.
const removedFile = () => path.join(getOneContextHome(), 'removed-projects.json');
export function listRemovedProjects() {
  try { const rows = JSON.parse(fs.readFileSync(removedFile(), 'utf8')); return Array.isArray(rows) ? rows : []; } catch { return []; }
}
export const isRemovedProject = dir => listRemovedProjects().includes(projectRoot(dir));
/** The user deleted this folder's vault and it is still gone: AI sessions, tool calls and events must not bring it back. */
export const deletedVault = dir => !fs.existsSync(path.join(getProjectVaultDir(dir), 'wiki')) && isRemovedProject(dir);
export const DELETED_VAULT_NOTE = "The user deleted this project's vault. Save it as personal instead, or run `onecontext init` in the folder if they want the vault back.";
function forgetRemoved(rootPath) {
  const rows = listRemovedProjects();
  if (rows.includes(rootPath)) atomicWrite(removedFile(), JSON.stringify(rows.filter(r => r !== rootPath), null, 2) + '\n');
}
/** Take a project out of the registry and remember that the user removed it. */
export function unregisterProject(dir) {
  const home = getOneContextHome(), rootPath = projectRoot(dir);
  return withLock(path.join(home, '.registry-lock'), () => {
    const rows = listProjects(), record = rows.find(row => row.rootPath === rootPath);
    if (!record) return null;
    atomicWrite(removedFile(), JSON.stringify([...new Set([...listRemovedProjects(), rootPath])], null, 2) + '\n');
    atomicWrite(path.join(home, 'projects.json'), JSON.stringify(rows.filter(row => row !== record), null, 2) + '\n');
    return record;
  });
}
/** Change fields of a registered project (its parent, for example). Returns the updated record, or null. */
export function updateProject(dir, patch) {
  const home = getOneContextHome(), rootPath = projectRoot(dir);
  return withLock(path.join(home, '.registry-lock'), () => {
    const rows = listProjects(), record = rows.find(row => row.rootPath === rootPath);
    if (!record) return null;
    Object.assign(record, patch);
    atomicWrite(path.join(home, 'projects.json'), JSON.stringify(rows, null, 2) + '\n');
    return record;
  });
}
/** Project ids above a project (nearest first) and below it, from the registry's `parentId` links. */
export function projectFamily(projectId, rows) {
  if (!rows) { try { rows = listProjects(); } catch { rows = []; } }
  const byId = new Map(rows.map(p => [p.id, p])), ancestors = [], descendants = [];
  for (let p = byId.get(byId.get(projectId)?.parentId); p && p.id !== projectId && !ancestors.includes(p.id); p = byId.get(p.parentId)) ancestors.push(p.id);
  const walk = id => { for (const p of rows) if (p.parentId === id && p.id !== projectId && !descendants.includes(p.id)) { descendants.push(p.id); walk(p.id); } };
  walk(projectId);
  return { ancestors, descendants };
}
/** Team vaults synced to this machine by OneContext Cloud (read from cloud.json; no network). */
export function listTeamVaultDirs() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(getOneContextHome(), 'cloud.json'), 'utf8'));
    return (c.teamVaults || [])
      .filter((v) => v && typeof v.id === 'string' && /^[A-Za-z0-9._-]+$/.test(v.dirName || ''))
      .map((v) => ({ id: v.id, name: v.name, dir: path.join(getOneContextHome(), 'teams', v.dirName), canWrite: !!v.canWrite }))
      .filter((v) => fs.existsSync(path.join(v.dir, 'wiki')));
  } catch { return []; }
}

// Publish the PID atomically. A leftover lock is reclaimable only after its owner dies.
export function withFileLock(file, work) {
  const tmp = file + '.' + randomUUID();
  const until = Date.now() + 5000;
  fs.writeFileSync(tmp, String(process.pid), {flag:'wx', mode:0o600});
  try {
    for (;;) {
      try { fs.linkSync(tmp, file); break; }
      catch (err) { if (err.code !== 'EEXIST') throw err; }
      try {
        const pid = Number(fs.readFileSync(file, 'utf8'));
        if (Number.isSafeInteger(pid) && pid > 0) process.kill(pid, 0);
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        if (err.code === 'ESRCH') { fs.rmSync(file, {force:true}); continue; }
        if (err.code !== 'EPERM') throw err;
      }
      if (Date.now() >= until) throw new Error('Timed out acquiring vault lock');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
    try { return work(); } finally { fs.unlinkSync(file); }
  } finally { fs.rmSync(tmp, {force:true}); }
}
