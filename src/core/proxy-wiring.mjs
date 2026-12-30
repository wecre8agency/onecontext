// Keeps Claude Code connected to the local proxy. The connection is one line in Claude's settings.json
// (env.ANTHROPIC_BASE_URL), a file other tools rewrite too: a token switcher or a settings sync that drops the line
// used to end the savings with nobody noticing. The daemon looks when the file changes, and once a minute, and puts back
// a line it had seen.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getOneContextHome } from './toggle.mjs';

export const PROXY_URL_RE = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}\/proxy\/anthropic\/?$/;
const markerFile = (home) => path.join(home, 'proxy-wired.json');
// `onecontext proxy disable` is a choice: remember it so an install, an update or the daemon never undoes it.
export const optOutFile = (home) => path.join(home, 'proxy-optout');
// Dropped again this soon after it was put back: someone means it, so leave it alone. Unless the login changed with it:
// that is a token switcher at work, however often it is used, and says nothing about the proxy.
const INSISTS_MS = 10 * 60e3;
// Claude Code does not call the Anthropic API with these, or a gateway owns its login.
const OTHER_PROVIDER = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];

/**
 * Claude Code's settings file. A custom (test) ONECONTEXT_HOME only ever means an explicitly given Claude folder,
 * never the real ~/.claude. Null when there is none.
 */
export function wiredSettingsFile(home = getOneContextHome()) {
  const dir = process.env.ONECONTEXT_CLAUDE_DIR || process.env.CLAUDE_CONFIG_DIR;
  if (dir) return path.join(path.resolve(dir), 'settings.json');
  return path.resolve(home) === path.resolve(os.homedir(), '.onecontext') ? path.join(os.homedir(), '.claude', 'settings.json') : null;
}

/** Replace settings.json in one step. It can hold a login token, so its permissions are kept and the backup is private. */
export function writeSettings(file, settings) {
  let target = file, mode = 0o600;
  try { target = fs.realpathSync(file); mode = fs.statSync(target).mode & 0o777; } catch { fs.mkdirSync(path.dirname(file), { recursive: true }); }
  if (fs.existsSync(target)) { fs.copyFileSync(target, file + '.onecontext.bak'); fs.chmodSync(file + '.onecontext.bak', 0o600); }
  const tmp = target + '.onecontext.tmp';
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode });
  fs.chmodSync(tmp, mode); // the umask may have taken bits away
  fs.renameSync(tmp, target);
}

export function readMarker(home = getOneContextHome()) {
  try { const m = JSON.parse(fs.readFileSync(markerFile(home), 'utf8')); return m && typeof m === 'object' ? m : null; } catch { return null; }
}
const writeMarker = (home, m) => fs.writeFileSync(markerFile(home), JSON.stringify(m) + '\n', { mode: 0o600 });
export const forgetWiring = (home = getOneContextHome()) => { for (const f of [markerFile(home), path.join(home, 'proxy-used')]) fs.rmSync(f, { force: true }); };

// Some AI tool (Claude Code, Codex, OpenCode, Cursor...) sent an API call through the proxy lately. Its API is out of
// reach while the daemon is gone, so hooks and MCP servers, one of which every tool runs, start it again.
const usedFile = (home) => path.join(home, 'proxy-used');
let markedAt = 0;
export function markProxyUsed(home = getOneContextHome(), now = Date.now()) {
  if (now - markedAt < 60e3) return;
  markedAt = now;
  try { fs.writeFileSync(usedFile(home), new Date(now).toISOString() + '\n', { mode: 0o600 }); } catch { /* best effort */ }
}
export function proxyInUse(home = getOneContextHome(), now = Date.now()) {
  try { return now - fs.statSync(usedFile(home)).mtimeMs < 24 * 3600e3; } catch { return false; }
}

/** true: Claude Code goes through the proxy. false: it does not. null: no Claude Code settings to look at. */
export function claudeUsesProxy(file = wiredSettingsFile()) {
  try { return PROXY_URL_RE.test(JSON.parse(fs.readFileSync(file, 'utf8'))?.env?.ANTHROPIC_BASE_URL || ''); } catch { return null; }
}

/** Tells one login in settings.json from another. Only this short hash is kept, never the token. */
const loginOf = (env) => crypto.createHash('sha256').update(JSON.stringify(['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'].map((k) => env[k] || ''))).digest('hex').slice(0, 12);

/**
 * One look, by a running daemon (so the proxy is there to answer). Returns what it did: 'on', 'restored', or why not.
 * Only a line that was there before is put back; an opt-out and a second removal are respected. Another gateway is left
 * alone while it is set. When it goes (a trial of another provider is over), the proxy comes back.
 */
export function keepWired({ home = getOneContextHome(), file = readMarker(home)?.file || wiredSettingsFile(home), port, now = Date.now() } = {}) {
  if (!file) return 'no-claude';
  if (fs.existsSync(optOutFile(home))) { forgetWiring(home); return 'opted-out'; }
  let settings;
  try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return 'unreadable'; }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return 'unreadable';
  const env = settings.env && typeof settings.env === 'object' ? settings.env : {}, url = env.ANTHROPIC_BASE_URL, marker = readMarker(home), login = loginOf(env);
  if (url && PROXY_URL_RE.test(url)) {
    if (!marker || marker.stopped || marker.file !== file || marker.login !== login) writeMarker(home, { file, login, seenAt: now, restoredAt: marker?.stopped ? null : marker?.restoredAt ?? null });
    return 'on';
  }
  if (!marker || marker.file !== file) return 'never-on';
  if (url) { if (marker.restoredAt) writeMarker(home, { ...marker, restoredAt: null }); return 'other-gateway'; }
  const newLogin = !!marker.login && marker.login !== login;
  if (marker.stopped && !newLogin) return 'left-off';
  if (OTHER_PROVIDER.some((k) => env[k] && env[k] !== '0')) return 'other-provider';
  if (!newLogin && marker.restoredAt && now - marker.restoredAt < INSISTS_MS) { writeMarker(home, { ...marker, stopped: true }); return 'left-off'; }
  writeSettings(file, { ...settings, env: { ...env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}/proxy/anthropic` } });
  writeMarker(home, { ...marker, login, stopped: undefined, restoredAt: now });
  return 'restored';
}
