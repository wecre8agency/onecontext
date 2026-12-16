import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { slugify } from './markdown.mjs';
import { redactText } from './redactor.mjs';

export const getOneContextHome = () => path.resolve(process.env.ONECONTEXT_HOME || path.join(os.homedir(), '.onecontext'));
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
  // SQLite releases its OS lock when a process dies, including after SIGKILL.
  const lock = new DatabaseSync(file);
  try {
    lock.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    return work();
  } finally {
    lock.close();
  }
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
    }
    record.lastOpenedAt = now;
    atomicWrite(path.join(home, 'projects.json'), JSON.stringify(rows, null, 2) + '\n');
    return record;
  });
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
