// License + entitlement on the client. The key lives in ~/.onecontext/license.json (mode 600).
// Paid features check here first; the server enforces again on every cloud call.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWrite, getOneContextHome } from './paths.mjs';

export const DEFAULT_API = 'https://onecontext.wecre8agency.com/api/v1';
const REFRESH_MS = 6 * 3600e3;          // re-verify with the server at most every 6 hours
const OFFLINE_GRACE_MS = 72 * 3600e3;   // keep paid features 72h without reaching the server

export const FEATURE_LABELS = Object.freeze({
  cloud_sync: 'Managed encrypted multi-device vault sync',
  skill_packs: 'Curated auto-skill packs & updates',
  savings_history: 'Long-term token savings history',
  priority_support: 'Priority support',
  team_vaults: 'Shared repo knowledge vaults',
  team_playbooks: 'Team playbooks synced across every member',
  strict_redaction: 'Strict secret-redaction guardrails',
  access_controls: 'Role & vault access controls',
});
const TEAM_ONLY = new Set(['team_vaults', 'team_playbooks', 'strict_redaction', 'access_controls']);
export const planNeededFor = (feature) => (TEAM_ONLY.has(feature) ? 'team' : 'pro');

const file = () => path.join(getOneContextHome(), 'license.json');
export function apiUrl() { return (process.env.ONECONTEXT_API_URL || readLicense()?.apiUrl || DEFAULT_API).replace(/\/+$/, ''); }

export function readLicense() {
  try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return null; }
}
export function writeLicense(data) {
  fs.mkdirSync(getOneContextHome(), { recursive: true, mode: 0o700 });
  atomicWrite(file(), JSON.stringify(data, null, 2) + '\n');
  try { fs.chmodSync(file(), 0o600); } catch { /* windows */ }
  return data;
}
export function clearLicense() { const had = fs.existsSync(file()); fs.rmSync(file(), { force: true }); return had; }
export function licenseKey() { return process.env.ONECONTEXT_LICENSE_KEY || readLicense()?.key || null; }
export function deviceId() {
  const cur = readLicense();
  if (cur?.deviceId) return cur.deviceId;
  const f = path.join(getOneContextHome(), 'device-id');
  try { return fs.readFileSync(f, 'utf8').trim(); } catch { /* new */ }
  const id = randomUUID();
  fs.mkdirSync(getOneContextHome(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(f, id, { mode: 0o600 });
  return id;
}

export class ApiError extends Error { constructor(message, status, body) { super(message); this.status = status; this.body = body || {}; } }

/** JSON call to the OneContext API. Sends the license key when there is one (or `key` overrides it). */
export async function api(method, route, body, { key, fetchImpl = globalThis.fetch, auth = true, timeoutMs = 20000 } = {}) {
  const k = key ?? (auth ? licenseKey() : null);
  let res;
  try {
    res = await fetchImpl(`${apiUrl()}/${route}`, {
      method,
      headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(k ? { authorization: `Bearer ${k}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new ApiError(`Could not reach ${apiUrl()} (${e.cause?.code || e.name || e.message}). Check your connection.`, 0);
  }
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok || json?.ok === false) throw new ApiError(json?.error || `HTTP ${res.status}`, res.status, json);
  return json;
}

/** Verify the key with the server and cache the entitlement. `extra` adds sync-key fields (publicKey, keyCheck). */
export async function verify({ key = licenseKey(), fetchImpl, extra = {}, version } = {}) {
  if (!key) return null;
  const r = await api('POST', 'license/verify', {
    deviceId: deviceId(), deviceName: os.hostname(), platform: `${process.platform}-${process.arch}`, version, ...extra,
  }, { key, fetchImpl });
  const cur = readLicense() || {};
  writeLicense({ ...cur, key: process.env.ONECONTEXT_LICENSE_KEY && key === process.env.ONECONTEXT_LICENSE_KEY ? cur.key ?? null : key, deviceId: deviceId(), entitlement: r.entitlement, verifiedAt: new Date().toISOString(), syncKeyState: r.syncKey, devices: r.devices });
  return r;
}

/** Current entitlement: fresh from the server when due, else the cached one (within the offline grace). */
export async function entitlement({ fetchImpl, force = false, version } = {}) {
  const key = licenseKey();
  if (!key) return { plan: 'free', features: [], entitled: false, source: 'none' };
  const cur = readLicense();
  const age = cur?.verifiedAt ? Date.now() - Date.parse(cur.verifiedAt) : Infinity;
  if (!force && cur?.entitlement && age < REFRESH_MS) return { ...cur.entitlement, source: 'cache' };
  try {
    const r = await verify({ key, fetchImpl, version });
    return { ...r.entitlement, source: 'server' };
  } catch (e) {
    if (e.status === 401) return { plan: 'free', features: [], entitled: false, source: 'revoked', error: e.message };
    if (cur?.entitlement && age < OFFLINE_GRACE_MS) return { ...cur.entitlement, source: 'offline-cache', error: e.message };
    return { plan: 'free', features: [], entitled: false, source: 'unreachable', error: e.message };
  }
}

export class FeatureError extends Error {
  constructor(feature, ent) {
    const plan = planNeededFor(feature);
    const label = FEATURE_LABELS[feature] || feature;
    const why = ent?.source === 'unreachable' ? ` (could not verify your license: ${ent.error})`
      : ent?.source === 'revoked' ? ' (your license key was revoked or replaced)'
        : ent?.subscribedPlan && ent.subscribedPlan !== 'free' && !ent.entitled ? ` (your ${ent.subscribedPlan} subscription is ${ent.status})` : '';
    super(`${label} is part of OneContext ${plan === 'team' ? 'Team ($20/seat/mo)' : 'Pro ($9/mo)'}${why}.\n  Upgrade: onecontext plan buy ${plan}\n  Already paid? onecontext plan activate <license-key>`);
    this.feature = feature;
    this.code = 'FEATURE_LOCKED';
  }
}
export async function requireFeature(feature, opts = {}) {
  const ent = await entitlement(opts);
  if (!ent.features?.includes(feature)) throw new FeatureError(feature, ent);
  return ent;
}
