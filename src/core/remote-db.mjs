// Optional remote store: mirror every vault (wiki pages + raw evidence) into any PostgreSQL database
// (Neon, Supabase, RDS, self-hosted...). Markdown on disk stays the source of truth; Postgres is a
// two-way mirror so the same memory follows you across machines and can be queried directly with SQL.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { connect, parseDatabaseUrl, redactDatabaseUrl } from './pg.mjs';
import { atomicWrite, getOneContextHome, getPersonalVaultDir, getProjectVaultDir, listProjects, withLock } from './paths.mjs';
import { isConflictCopy, ensureVault, readPageByPath, rebuildCatalog, vaultPath } from './wiki.mjs';
import { isPrivateMarkdown } from './note-quality.mjs';

export const SCHEMA_VERSION = 1;
const MAX_FILE_BYTES = 2 * 1024 * 1024; // raw evidence larger than this stays local-only
const configFile = () => path.join(getOneContextHome(), 'database.json');
const stateFile = () => path.join(getOneContextHome(), 'database-sync.json');

/* ------------------------------------------------------------ config */
export function getDatabaseConfig() {
  const env = process.env.ONECONTEXT_DATABASE_URL;
  if (env) return { url: env.trim(), source: 'env' };
  try {
    const c = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    return c && c.url ? { ...c, source: 'file' } : null;
  } catch { return null; }
}
export function saveDatabaseConfig(url) {
  parseDatabaseUrl(url); // validate before writing
  fs.mkdirSync(getOneContextHome(), { recursive: true, mode: 0o700 });
  atomicWrite(configFile(), JSON.stringify({ url: url.trim(), setAt: new Date().toISOString() }, null, 2) + '\n'); // 0600
  return { url: redactDatabaseUrl(url) };
}
export function clearDatabaseConfig() {
  const had = fs.existsSync(configFile());
  fs.rmSync(configFile(), { force: true });
  fs.rmSync(stateFile(), { force: true });
  return { removed: had };
}
function readState() { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return { vaults: {} }; } }
function writeState(s) { atomicWrite(stateFile(), JSON.stringify(s, null, 2) + '\n'); }
/** One missed sync is a blip; an error with no good sync for this long means the copy is out of date. */
const SYNC_STALE_MS = 6 * 3600e3;
export function getSyncState() { const s = readState(); return { lastSyncAt: s.lastSyncAt || null, lastError: s.lastError || null, lastResult: s.lastResult || null, failing: !!s.lastError && !(Date.now() - Date.parse(s.lastSyncAt || 0) < SYNC_STALE_MS),
  skipped: (s.lastResult || []).reduce((n, r) => n + (r.skipped || 0), 0) }; }

/* ------------------------------------------------------------ schema */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS onecontext_vaults (
  vault_key    text PRIMARY KEY,
  scope        text NOT NULL,
  project_name text,
  remote_url   text,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text
);
CREATE TABLE IF NOT EXISTS onecontext_pages (
  vault_key    text NOT NULL REFERENCES onecontext_vaults(vault_key) ON DELETE CASCADE,
  rel_path     text NOT NULL,
  page_id      text,
  type         text NOT NULL,
  slug         text,
  title        text,
  status       text,
  triggers     jsonb NOT NULL DEFAULT '[]',
  domains      jsonb NOT NULL DEFAULT '[]',
  tags         jsonb NOT NULL DEFAULT '[]',
  tools        jsonb NOT NULL DEFAULT '[]',
  frontmatter  jsonb NOT NULL DEFAULT '{}',
  body         text,
  content      text NOT NULL,
  content_hash text NOT NULL,
  deleted      boolean NOT NULL DEFAULT false,
  updated_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by   text,
  PRIMARY KEY (vault_key, rel_path)
);
CREATE INDEX IF NOT EXISTS onecontext_pages_changes ON onecontext_pages (vault_key, updated_at);
CREATE INDEX IF NOT EXISTS onecontext_pages_type ON onecontext_pages (type) WHERE NOT deleted;
CREATE TABLE IF NOT EXISTS onecontext_meta (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);
INSERT INTO onecontext_meta (key, value) VALUES ('schema_version', '${SCHEMA_VERSION}') ON CONFLICT (key) DO NOTHING;
`;

export async function openRemote(url) {
  const cfg = url ? { url } : getDatabaseConfig();
  if (!cfg) throw new Error('No database configured. Run: onecontext db set <postgres-url>');
  const client = await connect(cfg.url);
  try { await client.exec(SCHEMA_SQL); } catch (e) { await client.close(); throw e; }
  return client;
}

/* ------------------------------------------------------------ vault identity */
const machine = () => os.hostname();
/** Stable key for a vault on every machine: personal, the git remote of a project, or its local id. */
export function vaultKeyFor(vault) {
  if (vault.scope === 'personal') return 'personal';
  try {
    const remote = execFileSync('git', ['-C', vault.rootPath, 'config', '--get', 'remote.origin.url'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    if (remote) {
      const norm = remote.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '').replace(/:(?!\d)/, '/').replace(/\.git$/, '').replace(/\/+$/, '').toLowerCase();
      return 'repo:' + norm;
    }
  } catch { /* not a git repo */ }
  return 'project:' + vault.projectId;
}
export function listVaults() {
  const out = [{ scope: 'personal', projectId: null, name: 'Personal Vault', vaultDir: getPersonalVaultDir(), rootPath: null }];
  const seen = new Set();
  for (const p of listProjects()) {
    const vaultDir = getProjectVaultDir(p.rootPath);
    if (seen.has(vaultDir) || !fs.existsSync(vaultDir)) continue;
    seen.add(vaultDir);
    out.push({ scope: 'project', projectId: p.id, name: p.name, vaultDir, rootPath: p.rootPath });
  }
  return out.map((v) => ({ ...v, key: vaultKeyFor(v) }));
}

/* ------------------------------------------------------------ local files */
const hashOf = (text) => createHash('sha256').update(text).digest('hex');
function walk(dir, base, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walk(abs, base, out);
    else if (e.isFile() && !e.name.endsWith('.tmp')) out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
}
/**
 * Files mirrored to Postgres: wiki pages (index/log are regenerated locally) and raw evidence. raw/read-snaps is
 * left out: it is a 3-day cache of files the agent read, kept only to show diffs on a re-read.
 */
const CACHE_DIR = 'raw/read-snaps/';
function localFiles(vaultDir, privateRels = null) {
  const rels = [...walk(path.join(vaultDir, 'wiki/knowledge'), vaultDir), ...walk(path.join(vaultDir, 'wiki/playbooks'), vaultDir), ...walk(path.join(vaultDir, 'raw'), vaultDir)];
  const files = new Map();
  for (const rel of rels) {
    if (rel.startsWith(CACHE_DIR) || (rel.startsWith('wiki/') && (!rel.endsWith('.md') || isConflictCopy(rel)))) continue;
    const abs = vaultPath(vaultDir, rel);
    const st = fs.statSync(abs);
    if (st.size > MAX_FILE_BYTES) continue;
    const content = fs.readFileSync(abs, 'utf8');
    if (rel.startsWith('wiki/') && isPrivateMarkdown(content)) { privateRels?.add(rel); continue; } // private: local never leaves the machine
    files.set(rel, { rel, abs, content, hash: hashOf(content) });
  }
  return files;
}
function isStarter(abs, vault) {
  try { return (readPageByPath(abs, { vaultDir: vault.vaultDir }).frontmatter?.tags || []).includes('starter'); } catch { return false; }
}
const validRel =(rel) => /^(wiki\/(knowledge|playbooks)\/[^/]+\.md|raw\/(traces|corrections|runs)\/.+)$/.test(rel) && !rel.split('/').includes('..');
function rowFor(vault, file) {
  const base = { type: 'raw', page_id: null, slug: file.rel, title: path.basename(file.rel), status: null, triggers: [], domains: [], tags: [], tools: [], frontmatter: {}, body: null };
  if (!file.rel.startsWith('wiki/')) return base;
  try {
    const p = readPageByPath(file.abs, { vaultDir: vault.vaultDir, scope: vault.scope, projectId: vault.projectId });
    return { type: p.type, page_id: p.id, slug: p.slug, title: p.title, status: p.status, triggers: p.triggers || [], domains: p.domains || [], tags: p.tags || [], tools: p.tools || [], frontmatter: p.frontmatter || {}, body: p.body ?? null };
  } catch { return { ...base, type: file.rel.startsWith('wiki/playbooks/') ? 'playbook' : 'knowledge' }; }
}

/* ------------------------------------------------------------ sync */
/** Postgres text and jsonb cannot hold a NUL character: drop it, everywhere in the value. */
export function withoutNul(v) {
  if (typeof v === 'string') return v.includes('\0') ? v.replaceAll('\0', '') : v;
  if (Array.isArray(v)) return v.map(withoutNul);
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [withoutNul(k), withoutNul(x)]));
  return v;
}
/** The server refused this one row (bad data, a limit, a constraint), as opposed to a lost connection. */
const isRowError = (e) => /^(?:22|23|54)/.test(String(e?.code || ''));
async function ensureVaultRow(client, vault) {
  await client.query(
    `INSERT INTO onecontext_vaults (vault_key, scope, project_name, remote_url, updated_at, updated_by) VALUES ($1,$2,$3,$4,now(),$5)
     ON CONFLICT (vault_key) DO UPDATE SET project_name = COALESCE(EXCLUDED.project_name, onecontext_vaults.project_name), updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [vault.key, vault.scope, vault.scope === 'personal' ? 'Personal Vault' : vault.name, vault.key.startsWith('repo:') ? vault.key.slice(5) : null, machine()]);
}

/**
 * Two-way sync of one vault. Pull first (remote changes newer than our last pull, never overwriting a
 * file edited locally since the last sync), then push every local add / edit / delete.
 */
export async function syncVault(client, vault, state, { push = true, pull = true } = {}) {
  const vs = (state.vaults[vault.key] ||= { files: {}, cursor: null });
  const result = { vault: vault.key, pushed: 0, pulled: 0, deletedRemote: 0, deletedLocal: 0, conflicts: 0, skipped: 0 };
  ensureVault(vault.vaultDir, vault);
  await ensureVaultRow(client, vault);
  const privateRels = new Set();
  let local = localFiles(vault.vaultDir, privateRels);
  let touchedLocal = false;

  if (pull) {
    const { rows } = await client.query(
      `SELECT rel_path, content, content_hash, deleted, updated_at::text AS updated_at FROM onecontext_pages
       WHERE vault_key = $1 AND ($2::timestamptz IS NULL OR updated_at >= $2::timestamptz) ORDER BY updated_at`,
      [vault.key, vs.cursor]);
    withLock(vaultPath(vault.vaultDir, '.onecontext-lock'), () => {
      for (const r of rows) {
        vs.cursor = r.updated_at;
        if (!validRel(r.rel_path) || privateRels.has(r.rel_path)) continue; // a local-only page is never touched by the mirror
        const known = vs.files[r.rel_path], cur = local.get(r.rel_path);
        const editedLocally = cur && (!known || known.hash !== cur.hash);
        if (r.deleted) {
          if (cur && !editedLocally) { fs.rmSync(cur.abs, { force: true }); local.delete(r.rel_path); result.deletedLocal++; touchedLocal = true; }
          delete vs.files[r.rel_path];
          continue;
        }
        if (cur && cur.hash === r.content_hash) { vs.files[r.rel_path] = { hash: r.content_hash }; continue; }
        if (!cur && known && known.hash === r.content_hash) continue; // deleted locally; the push marks it deleted remotely
        // First contact with a file both sides have: a freshly seeded starter page never overwrites real remote memory.
        if (editedLocally && !(!known && isStarter(cur.abs, vault))) { result.conflicts++; continue; } // local edit wins; pushed below
        const abs = vaultPath(vault.vaultDir, r.rel_path);
        fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o700 });
        atomicWrite(abs, r.content);
        local.set(r.rel_path, { rel: r.rel_path, abs, content: r.content, hash: r.content_hash });
        vs.files[r.rel_path] = { hash: r.content_hash };
        result.pulled++; touchedLocal = true;
      }
      if (touchedLocal) rebuildCatalog(vault.vaultDir, vault);
    });
  }

  if (push) {
    for (const file of local.values()) {
      if (vs.files[file.rel]?.hash === file.hash) continue;
      const row = rowFor(vault, file);
      try { await client.query(
        `INSERT INTO onecontext_pages (vault_key, rel_path, page_id, type, slug, title, status, triggers, domains, tags, tools, frontmatter, body, content, content_hash, deleted, updated_at, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13,$14,$15,false,clock_timestamp(),$16)
         ON CONFLICT (vault_key, rel_path) DO UPDATE SET page_id=EXCLUDED.page_id, type=EXCLUDED.type, slug=EXCLUDED.slug, title=EXCLUDED.title, status=EXCLUDED.status,
           triggers=EXCLUDED.triggers, domains=EXCLUDED.domains, tags=EXCLUDED.tags, tools=EXCLUDED.tools, frontmatter=EXCLUDED.frontmatter, body=EXCLUDED.body,
           content=EXCLUDED.content, content_hash=EXCLUDED.content_hash, deleted=false, updated_at=clock_timestamp(), updated_by=EXCLUDED.updated_by
         WHERE onecontext_pages.content_hash IS DISTINCT FROM EXCLUDED.content_hash OR onecontext_pages.deleted`,
        [vault.key, file.rel, row.page_id, row.type, row.slug, row.title, row.status, row.triggers, row.domains, row.tags, row.tools, row.frontmatter, row.body, file.content, file.hash, machine()].map(withoutNul));
      } catch (e) {
        // One file the server will not take must not hold back every other note: skip it, say so, try again next time.
        if (!isRowError(e)) throw e;
        result.skipped++; result.skippedFile ||= file.rel; result.skippedReason ||= String(e.message || e).slice(0, 200);
        continue;
      }
      vs.files[file.rel] = { hash: file.hash };
      result.pushed++;
    }
    // A page marked private after it was mirrored: wipe its remote content, not just flag it deleted.
    for (const rel of privateRels) {
      await client.query(`UPDATE onecontext_pages SET deleted = true, content = '', body = NULL, frontmatter = '{}'::jsonb, triggers = '[]'::jsonb, domains = '[]'::jsonb, tags = '[]'::jsonb, tools = '[]'::jsonb, updated_at = clock_timestamp(), updated_by = $3 WHERE vault_key = $1 AND rel_path = $2 AND (NOT deleted OR content <> '')`, [vault.key, rel, machine()]);
      if (vs.files[rel]) { delete vs.files[rel]; result.deletedRemote++; }
    }
    // Older versions uploaded the read cache too. No machine ever pulls it, so those copies are removed in one go.
    const cached = Object.keys(vs.files).filter((rel) => rel.startsWith(CACHE_DIR));
    if (cached.length) {
      await client.query(`DELETE FROM onecontext_pages WHERE vault_key = $1 AND starts_with(rel_path, $2)`, [vault.key, CACHE_DIR]);
      for (const rel of cached) delete vs.files[rel];
    }
    for (const rel of Object.keys(vs.files)) {
      if (local.has(rel) || privateRels.has(rel)) continue;
      await client.query(`UPDATE onecontext_pages SET deleted = true, updated_at = clock_timestamp(), updated_by = $3 WHERE vault_key = $1 AND rel_path = $2 AND NOT deleted`, [vault.key, rel, machine()]);
      delete vs.files[rel];
      result.deletedRemote++;
    }
  }
  return { ...result, touchedLocal };
}

let running = null;
/** Sync every vault (or one, by key). Serialized per process; state persisted in ~/.onecontext/database-sync.json. */
export function syncAll(opts = {}) {
  if (running) return running;
  running = (async () => {
    const state = readState();
    let client;
    try {
      client = await openRemote(opts.url);
      const results = [];
      for (const vault of listVaults()) {
        if (opts.vaultKey && vault.key !== opts.vaultKey) continue;
        results.push(await syncVault(client, vault, state, opts));
        writeState(state); // checkpoint after each vault
      }
      state.lastSyncAt = new Date().toISOString();
      state.lastError = null;
      state.lastResult = results.map(({ touchedLocal, ...r }) => r);
      writeState(state);
      return { ok: true, results };
    } catch (e) {
      state.lastError = String(e.message || e).replace(/postgres(?:ql)?:\/\/[^\s]+/gi, (u) => redactDatabaseUrl(u));
      state.lastErrorAt = new Date().toISOString();
      writeState(state);
      throw e;
    } finally {
      if (client) await client.close().catch(() => {});
      running = null;
    }
  })();
  return running;
}

/** Remote row counts per vault, for `onecontext db status`. */
export async function remoteSummary(url) {
  const client = await openRemote(url);
  try {
    const { rows } = await client.query(
      `SELECT v.vault_key, v.project_name, count(p.*) FILTER (WHERE NOT p.deleted AND p.type <> 'raw') AS pages,
              count(p.*) FILTER (WHERE NOT p.deleted AND p.type = 'raw') AS raw, max(p.updated_at)::text AS last_change
       FROM onecontext_vaults v LEFT JOIN onecontext_pages p ON p.vault_key = v.vault_key GROUP BY v.vault_key, v.project_name ORDER BY v.vault_key`);
    const version = await client.query(`SELECT current_setting('server_version') AS v`);
    return { serverVersion: version.rows[0]?.v, vaults: rows };
  } finally { await client.close(); }
}
