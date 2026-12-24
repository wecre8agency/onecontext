// Account login for the CLI (device flow, like `gh auth login`): `onecontext login` opens the website,
// the user signs in with Google, the CLI polls and stores a token in ~/.onecontext/account.json (mode 600).
// Also the anonymous daily usage ping: counts only (never notes, prompts, code, paths or file names),
// off with `onecontext telemetry off` or ONECONTEXT_TELEMETRY=0 / DO_NOT_TRACK=1.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { atomicWrite, getOneContextHome } from './paths.mjs';
import { apiUrl } from './license.mjs';

const accountFile = () => path.join(getOneContextHome(), 'account.json');
const telemetryFile = () => path.join(getOneContextHome(), 'telemetry.json');

function writePrivate(file, data) {
  fs.mkdirSync(getOneContextHome(), { recursive: true, mode: 0o700 });
  atomicWrite(file, JSON.stringify(data, null, 2) + '\n');
  try { fs.chmodSync(file, 0o600); } catch { /* windows */ }
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

export function readAccount() {
  const a = readJson(accountFile());
  return a && typeof a.token === 'string' && /^oc_user_[A-Za-z0-9]+$/.test(a.token) ? a : null;
}
export function saveAccount(a) { writePrivate(accountFile(), { token: a.token, email: a.email || null, name: a.name || null, loggedInAt: new Date().toISOString() }); }
export function clearAccount() { const had = fs.existsSync(accountFile()); fs.rmSync(accountFile(), { force: true }); return had; }

/** Login is asked for in the terminal only; agents, hooks, CI and scripts never wait on it. */
export function loginRequired(env = process.env, isTTY = !!process.stdout.isTTY && !!process.stdin.isTTY) {
  if (readAccount()) return false;
  if (env.CI || env.ONECONTEXT_NO_LOGIN === '1' || env.ONECONTEXT_MANAGED === '1') return false;
  return isTTY;
}

async function call(fetchImpl, method, route, { body, token, timeoutMs = 10000 } = {}) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(`${apiUrl()}/${route}`, {
      method, signal: ac.signal,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = {}; try { data = await r.json(); } catch { /* empty */ }
    return { status: r.status, data };
  } finally { clearTimeout(t); }
}

/**
 * Device login. onPrompt({ code, url }) shows the code and opens the browser; resolves with the account.
 * Throws with a plain message on timeout, cancel or network trouble.
 */
export async function deviceLogin({ fetchImpl = globalThis.fetch, onPrompt = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxWaitMs = 10 * 60e3 } = {}) {
  const start = await call(fetchImpl, 'POST', 'auth/device', { body: { client: 'cli', host: os.hostname().slice(0, 60), os: process.platform } });
  if (start.status !== 200 || !start.data.device_code) throw new Error(start.data.error || `Could not start login (HTTP ${start.status})`);
  const { device_code: device, user_code: code, verification_url: url } = start.data;
  let interval = Math.max(1, Number(start.data.interval) || 3) * 1000;
  await onPrompt({ code, url });
  const until = Date.now() + Math.min(maxWaitMs, (Number(start.data.expires_in) || 600) * 1000);
  while (Date.now() < until) {
    await sleep(interval);
    let r;
    try { r = await call(fetchImpl, 'POST', 'auth/token', { body: { device_code: device } }); } catch { continue; } // network blip: keep polling
    if (r.status === 200 && r.data.status === 'approved' && r.data.token) {
      const acct = { token: r.data.token, email: r.data.user?.email || null, name: r.data.user?.name || null };
      saveAccount(acct);
      return acct;
    }
    if (r.status === 200 && r.data.status === 'pending') { if (r.data.interval) interval = Math.max(1000, r.data.interval * 1000); continue; }
    if (r.status === 429) { interval = Math.min(interval * 2, 15000); continue; }
    throw new Error(r.data.error || `Login failed (HTTP ${r.status})`);
  }
  throw new Error('Login timed out. Run onecontext login again.');
}

export async function logout({ fetchImpl = globalThis.fetch } = {}) {
  const a = readAccount();
  if (!a) return { wasLoggedIn: false };
  let revoked = false;
  try { revoked = (await call(fetchImpl, 'POST', 'auth/logout', { token: a.token, timeoutMs: 5000 })).status === 200; } catch { /* offline: still log out locally */ }
  clearAccount();
  return { wasLoggedIn: true, email: a.email, revoked };
}

/** Server check of the saved token. { ok, user } | { ok:false, reason:'logged-out'|'expired'|'offline' } */
export async function whoami({ fetchImpl = globalThis.fetch } = {}) {
  const a = readAccount();
  if (!a) return { ok: false, reason: 'logged-out' };
  try {
    const r = await call(fetchImpl, 'GET', 'auth/me', { token: a.token, timeoutMs: 5000 });
    if (r.status === 200) return { ok: true, user: r.data.user, local: a };
    if (r.status === 401) return { ok: false, reason: 'expired', local: a };
    return { ok: false, reason: 'offline', local: a };
  } catch { return { ok: false, reason: 'offline', local: a }; }
}

// ---------------------------------------------------------------- telemetry
export function telemetryState(env = process.env) {
  const t = readJson(telemetryFile()) || {};
  const envOff = env.ONECONTEXT_TELEMETRY === '0' || env.DO_NOT_TRACK === '1';
  return { enabled: !envOff && t.enabled !== false, envOff, installId: t.installId || null, lastPingDay: t.lastPingDay || null, lastTryAt: Number(t.lastTryAt) || 0, commands: t.commands || {} };
}
function saveTelemetry(patch) {
  const cur = readJson(telemetryFile()) || {};
  writePrivate(telemetryFile(), { ...cur, ...patch });
}
export function setTelemetry(enabled) { saveTelemetry({ enabled: !!enabled, ...(enabled ? {} : { commands: {} }) }); return telemetryState(); }
function installId() {
  const t = readJson(telemetryFile()) || {};
  if (t.installId) return t.installId;
  const id = 'i_' + randomBytes(12).toString('hex');
  saveTelemetry({ installId: id });
  return id;
}
/** Count a CLI command by name (only the command word, e.g. "teach"). */
export function countCommand(name, env = process.env) {
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(String(name || ''))) return;
  const st = telemetryState(env);
  if (!st.enabled) return;
  try { const c = { ...st.commands }; c[name] = (c[name] || 0) + 1; saveTelemetry({ commands: c }); } catch { /* never matters */ }
}
/** What the daily ping sends. Shown in full by `onecontext telemetry`. */
export function pingPayload({ version, agents = [], savedTokens = 0, notes = 0 } = {}) {
  const st = telemetryState();
  return {
    installId: st.installId || installId(), version, os: process.platform, node: process.versions.node,
    agents: agents.filter((a) => /^[a-z0-9-]+$/.test(a)), savedTokens: Math.max(0, Math.round(savedTokens)), notes: Math.max(0, Math.round(notes)),
    commands: st.commands,
  };
}
/**
 * Once per day at most, never throws, never takes more than 2.5s. A failed try (offline) waits an hour before
 * the next one, so commands stay fast without a network. The login token
 * is deliberately not sent: the counts are anonymous.
 */
export async function maybePing(collect, { fetchImpl = globalThis.fetch, env = process.env, now = Date.now(), today = new Date(now).toISOString().slice(0, 10) } = {}) {
  try {
    const st = telemetryState(env);
    if (!st.enabled || env.CI) return false;
    if (st.lastPingDay === today || now - st.lastTryAt < 3600e3) return false;
    saveTelemetry({ lastTryAt: now });
    const payload = pingPayload(await collect());
    const r = await call(fetchImpl, 'POST', 'telemetry/ping', { body: payload, timeoutMs: 2500 });
    if (r.status === 200) { saveTelemetry({ lastPingDay: today, commands: {} }); return true; }
  } catch { /* offline: try again later */ }
  return false;
}
