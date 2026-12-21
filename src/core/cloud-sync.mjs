// OneContext Cloud: managed, end-to-end encrypted sync of wiki pages across your devices (Pro) and
// shared team vaults with role-based access (Team). Markdown on disk stays the source of truth.
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, getOneContextHome, withLock } from './paths.mjs';
import { isConflictCopy, ensureVault, rebuildCatalog, readPageByPath, vaultPath } from './wiki.mjs';
import { listVaults as listLocalVaults } from './remote-db.mjs';
import { api, requireFeature, verify } from './license.mjs';
import { identityFrom, keyCheck, newSyncKey, parseRecoveryCode, personalVaultKey, personalVaultName, recoveryCode, unwrapKey, vaultCipher, wrapKey } from './cloud-crypto.mjs';
import { describeFindings, strictScan } from './guardrails.mjs';
import { isPrivateMarkdown } from './note-quality.mjs';

const configFile = () => path.join(getOneContextHome(), 'cloud.json');
const stateFile = () => path.join(getOneContextHome(), 'cloud-sync-state.json');
export const teamsDir = () => path.join(getOneContextHome(), 'teams');
const BATCH_BYTES = 3 * 1024 * 1024;
const MAX_PAGE_BYTES = 1024 * 1024;

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writePrivate(f, data) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  atomicWrite(f, JSON.stringify(data, null, 2) + '\n');
  try { fs.chmodSync(f, 0o600); } catch { /* windows */ }
}

export function getCloudConfig() { return readJson(configFile(), null); }
function saveCloudConfig(c) { writePrivate(configFile(), c); return c; }
export function cloudEnabled() { return !!getCloudConfig()?.syncKey; }
function syncKeyBuf() { const c = getCloudConfig(); return c?.syncKey ? Buffer.from(c.syncKey, 'base64url') : null; }
export function getRecoveryCode() { const k = syncKeyBuf(); return k ? recoveryCode(k) : null; }

/** Team vault directories known on this machine (no network): used by the indexer, hooks and teach --scope team. */
export function listTeamVaults() {
  const c = getCloudConfig();
  return (c?.teamVaults || []).map((v) => ({ ...v, dir: path.join(teamsDir(), v.dirName) })).filter((v) => fs.existsSync(v.dir));
}
export function findTeamVault(ref) {
  const all = listTeamVaults();
  if (!ref) return all.length === 1 ? all[0] : null;
  const r = String(ref).toLowerCase();
  return all.find((v) => v.name.toLowerCase() === r || v.id === ref) || null;
}

/**
 * Turn on cloud sync on this device. The first device creates the member's sync key; every other device
 * must import it (recovery code), which the server checks against its verifier before anything is written.
 */
export async function enableCloud({ recovery, fetchImpl, version } = {}) {
  await requireFeature('cloud_sync', { fetchImpl, force: true, version });
  const cur = getCloudConfig() || {};
  let key = recovery ? parseRecoveryCode(recovery) : cur.syncKey ? Buffer.from(cur.syncKey, 'base64url') : null;
  let created = false;
  if (!key) {
    const probe = await verify({ fetchImpl, version });
    if (probe.syncKey === 'set') {
      const e = new Error('This account already has a sync key from another device. Import it here:\n  onecontext cloud enable --key ocsk_...   (run `onecontext cloud key` on your other device to see it)');
      e.code = 'NEED_RECOVERY';
      throw e;
    }
    key = newSyncKey();
    created = true;
  }
  const id = identityFrom(key);
  const r = await verify({ fetchImpl, version, extra: { publicKey: id.publicKey, keyCheck: keyCheck(key) } });
  if (r.syncKey === 'mismatch') {
    const e = new Error('That sync key does not match the one this account already uses. Use the recovery code from your first device (onecontext cloud key).');
    e.code = 'KEY_MISMATCH';
    throw e;
  }
  saveCloudConfig({ ...cur, syncKey: key.toString('base64url'), enabledAt: cur.enabledAt || new Date().toISOString(), paused: false });
  return { created, recoveryCode: recoveryCode(key), entitlement: r.entitlement };
}
export function disableCloud() {
  const c = getCloudConfig();
  if (!c) return { disabled: false };
  saveCloudConfig({ ...c, paused: true });
  return { disabled: true };
}

/* ------------------------------------------------------------ local files */
const validRel = (rel) => !isConflictCopy(rel) && /^wiki\/(knowledge|playbooks)\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.md$/.test(rel) && !rel.split('/').includes('..');
function walk(dir, base, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walk(abs, base, out);
    else if (e.isFile() && e.name.endsWith('.md')) out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
}
function localFiles(vaultDir, cipher, pending) {
  const files = new Map();
  for (const rel of [...walk(path.join(vaultDir, 'wiki/knowledge'), vaultDir), ...walk(path.join(vaultDir, 'wiki/playbooks'), vaultDir)]) {
    if (isConflictCopy(rel)) {
      pending.set(rel, rel.replace(/\.conflict-[^/]+\.md$/i, '.md'));
      continue;
    }
    if (!validRel(rel)) continue;
    const abs = vaultPath(vaultDir, rel);
    if (fs.statSync(abs).size > MAX_PAGE_BYTES) continue;
    const content = fs.readFileSync(abs, 'utf8');
    // private: local pages never leave this machine. Leaving them out of the local set also
    // sends a delete for a page that was synced before it was marked private.
    if (isPrivateMarkdown(content)) continue;
    files.set(rel, { rel, abs, content, hash: cipher.hash(content) });
  }
  return files;
}
// Keep every remote revision until the user merges it and removes the sidecar.
// Exclusive creation also handles two revisions arriving in the same second.
function saveConflict(vaultDir, rel, content, pending) {
  for (const [copy, original] of pending) {
    if (original === rel && fs.readFileSync(vaultPath(vaultDir,copy),'utf8') === content) return;
  }
  for (let time = Date.now(); ; time += 1000) {
    const stamp = new Date(time).toISOString().slice(0,19).replace(/[-:]/g,'').replace('T','-');
    const copy = rel.slice(0,-3) + '.conflict-' + stamp + '.md';
    try {
      fs.writeFileSync(vaultPath(vaultDir,copy), content, {flag:'wx',mode:0o600});
      pending.set(copy,rel);
      return;
    } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}
function isStarter(abs, vaultDir) {
  try { return (readPageByPath(abs, { vaultDir }).frontmatter?.tags || []).includes('starter'); } catch { return false; }
}

/* ------------------------------------------------------------ one vault */
async function syncOne({ vaultId, vaultDir, meta, cipher, canWrite, strict, state, push = true, pull = true, fetchImpl }) {
  const vs = (state.vaults[vaultId] ||= { cursor: 0, files: {}, ids: {} });
  vs.ids ||= {};
  const result = { pushed: 0, pulled: 0, deletedRemote: 0, deletedLocal: 0, conflicts: 0, conflictFiles: [], blocked: [], readOnly: !canWrite, touchedLocal: false };
  ensureVault(vaultDir, meta);
  const pending = new Map(), blocked = new Set();
  const local = localFiles(vaultDir, cipher, pending);

  // Push-only also checks for divergent edits, without consuming the pull cursor.
  if (pull || (push && canWrite)) {
    let more = true, cursor = vs.cursor;
    while (more) {
      const r = await api('POST', 'sync/pull', { vaultId, cursor, limit: 500 }, { fetchImpl });
      withLock(vaultPath(vaultDir, '.onecontext-lock'), () => {
        for (const it of r.items) {
          let rel = vs.ids[it.objectId], content = null;
          if (!it.deleted) {
            try { ({ rel, content } = cipher.decrypt(it.blob, it.objectId)); } catch { blocked.add(it.objectId); result.conflicts++; continue; }
          }
          if (!rel || !validRel(rel)) continue;
          vs.ids[it.objectId] = rel;
          const known = vs.files[rel];
          const abs = vaultPath(vaultDir,rel);
          // The user may have edited the page while the request was in flight.
          let cur = local.get(rel);
          if (fs.existsSync(abs)) {
            const current = fs.readFileSync(abs,'utf8');
            // A local-only page is never overwritten or deleted by a remote copy.
            if (isPrivateMarkdown(current)) continue;
            cur = {rel,abs,content:current,hash:cipher.hash(current)};
            local.set(rel,cur);
          } else { local.delete(rel); cur = null; }
          const editedLocally = cur && (!known || known !== cur.hash);
          if (it.deleted) {
            if (!pull || [...pending.values()].includes(rel)) continue;
            if (cur && !editedLocally) { fs.rmSync(cur.abs, { force: true }); local.delete(rel); result.deletedLocal++; result.touchedLocal = true; }
            delete vs.files[rel];
            continue;
          }
          if (cur && cur.hash === it.hash) { vs.files[rel] = it.hash; continue; }
          if (known === it.hash) continue; // our own previous upload, possibly edited again locally
          if ((editedLocally && !(!known && isStarter(cur.abs,vaultDir))) || [...pending.values()].includes(rel)) {
            saveConflict(vaultDir,rel,content,pending);
            vs.files[rel] = it.hash;
            continue;
          }
          if (!pull) { blocked.add(it.objectId); continue; }
          fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o700 });
          atomicWrite(abs, content);
          local.set(rel, { rel, abs, content, hash: it.hash });
          vs.files[rel] = it.hash;
          result.pulled++; result.touchedLocal = true;
        }
        if (result.touchedLocal) rebuildCatalog(vaultDir, meta);
      });
      cursor = r.cursor;
      if (pull) vs.cursor = cursor;
      more = r.more;
    }
  }

  result.conflictFiles = [...pending.keys()].sort();
  result.conflicts += pending.size;
  for (const rel of pending.values()) blocked.add(cipher.objectId(rel));
  if (push && canWrite) {
    let batch = [], bytes = 0;
    const done = [];
    const flush = async () => {
      if (!batch.length) return;
      await api('POST', 'sync/push', { vaultId, items: batch }, { fetchImpl, timeoutMs: 60000 });
      for (const d of done) d();
      batch = []; bytes = 0; done.length = 0;
    };
    for (const f of local.values()) {
      if (blocked.has(cipher.objectId(f.rel)) || vs.files[f.rel] === f.hash) continue;
      if (strict) {
        const scan = strictScan(f.content);
        if (!scan.ok) { result.blocked.push({ rel: f.rel, reason: describeFindings(scan.findings) }); continue; }
      }
      const objectId = cipher.objectId(f.rel);
      const blob = cipher.encrypt(f.rel, f.content, objectId);
      if (bytes + blob.length > BATCH_BYTES) await flush();
      batch.push({ objectId, blob, hash: f.hash });
      bytes += blob.length;
      vs.ids[objectId] = f.rel;
      done.push(() => { vs.files[f.rel] = f.hash; result.pushed++; });
    }
    for (const rel of Object.keys(vs.files)) {
      if (!validRel(rel) || blocked.has(cipher.objectId(rel)) || local.has(rel)) continue;
      batch.push({ objectId: cipher.objectId(rel), hash: cipher.hash('\u0000deleted\u0000' + rel), deleted: true });
      done.push(() => { delete vs.files[rel]; result.deletedRemote++; });
      if (batch.length >= 400) await flush();
    }
    await flush();
  }
  return result;
}

/* ------------------------------------------------------------ everything */
let running = null;
/**
 * Sync personal + project vaults (Pro) and every team vault this member can read (Team).
 * opts: { push, pull, only: 'personal'|'team', fetchImpl, version }
 */
export function syncCloud(opts = {}) {
  if (running) return running;
  running = (async () => {
    const cfg = getCloudConfig();
    if (!cfg?.syncKey) throw Object.assign(new Error('Cloud sync is off on this device. Run: onecontext cloud enable'), { code: 'CLOUD_OFF' });
    const key = Buffer.from(cfg.syncKey, 'base64url');
    const identity = identityFrom(key);
    const state = readJson(stateFile(), { vaults: {} });
    state.vaults ||= {};
    const results = [];
    try {
      const locals = listLocalVaults();
      const personal = locals.map((v) => {
        const name = personalVaultName(key, v.key);
        return { ...v, cloudName: name, cipher: vaultCipher(personalVaultKey(key, v.key)) };
      });
      const listing = await api('POST', 'sync/vaults', {
        personal: personal.map((v) => ({ name: v.cloudName, label: v.cipher.sealLabel(v.scope === 'personal' ? 'Personal vault' : v.name || v.key) })),
      }, { fetchImpl: opts.fetchImpl });
      const policy = listing.policy || {};
      const byName = new Map(listing.vaults.filter((v) => v.kind === 'personal').map((v) => [v.name, v]));

      if (opts.only !== 'team') {
        for (const v of personal) {
          const remote = byName.get(v.cloudName);
          if (!remote) continue;
          const r = await syncOne({ vaultId: remote.id, vaultDir: v.vaultDir, meta: { scope: v.scope, projectId: v.projectId }, cipher: v.cipher, canWrite: true, strict: false, state, ...opts });
          results.push({ vault: v.scope === 'personal' ? 'personal' : v.key, kind: 'personal', dir: v.vaultDir, ...r });
          writePrivate(stateFile(), state);
        }
      }

      const teamVaults = [];
      if (opts.only !== 'personal') {
        for (const tv of listing.vaults.filter((v) => v.kind === 'team')) {
          const dirName = tv.name.replace(/[^A-Za-z0-9._-]/g, '-');
          teamVaults.push({ id: tv.id, name: tv.name, dirName, canWrite: !!tv.canWrite });
          if (!tv.wrappedKey) { results.push({ vault: `team:${tv.name}`, kind: 'team', waitingForKey: true }); continue; }
          let vaultKey;
          try { vaultKey = unwrapKey(tv.wrappedKey, identity); } catch { results.push({ vault: `team:${tv.name}`, kind: 'team', error: 'cannot open the vault key with this sync key' }); continue; }
          if (tv.needsKeys?.length) {
            // Share the vault key with teammates who were granted access since: wrapped to their public key only.
            const keys = tv.needsKeys.map((m) => { try { return { memberId: m.memberId, wrapped: wrapKey(vaultKey, m.publicKey) }; } catch { return null; } }).filter(Boolean);
            if (keys.length) await api('POST', 'sync/keys', { vaultId: tv.id, keys }, { fetchImpl: opts.fetchImpl });
          }
          const dir = path.join(teamsDir(), dirName);
          const r = await syncOne({ vaultId: tv.id, vaultDir: dir, meta: { scope: 'team', projectId: tv.id }, cipher: vaultCipher(vaultKey), canWrite: !!tv.canWrite, strict: policy.strictRedaction !== false, state, ...opts });
          results.push({ vault: `team:${tv.name}`, kind: 'team', dir, sharedKeys: tv.needsKeys?.length || 0, ...r });
          writePrivate(stateFile(), state);
        }
      }
      const latest = getCloudConfig() || cfg;
      saveCloudConfig({ ...latest, ...(opts.only === 'personal' ? {} : { teamVaults }), role: listing.role, policy, lastSyncAt: new Date().toISOString(), lastError: null });
      return { ok: true, results, policy, role: listing.role };
    } catch (e) {
      const latest = getCloudConfig() || cfg;
      saveCloudConfig({ ...latest, lastError: String(e.message || e), lastErrorAt: new Date().toISOString() });
      throw e;
    } finally { running = null; }
  })();
  return running;
}

/** Create a team vault: a fresh random key, wrapped for yourself; teammates get it on their next sync. */
export async function createTeamVault(name, { fetchImpl } = {}) {
  const key = syncKeyBuf();
  if (!key) throw new Error('Turn on cloud sync first: onecontext cloud enable');
  const { randomBytes } = await import('node:crypto');
  const vaultKey = randomBytes(32);
  const r = await api('POST', 'team/vaults', { name, wrappedKey: wrapKey(vaultKey, identityFrom(key).publicKey) }, { fetchImpl });
  return r.vault;
}
