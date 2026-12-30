import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The daemon itself, on throwaway folders: a token switcher that rewrites Claude's settings.json never turns OneContext off.
test('switching the Claude token again and again keeps the proxy on, within seconds', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-token-')));
  const set = { HOME: path.join(base, 'user'), USERPROFILE: path.join(base, 'user'), ONECONTEXT_HOME: path.join(base, 'home'), ONECONTEXT_PROJECT_DIR: path.join(base, 'proj'), ONECONTEXT_CLAUDE_DIR: path.join(base, 'claude'),
    ONECONTEXT_DB_SYNC: '0', ONECONTEXT_NO_EXTERNAL: '1', ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_REPO_SWEEP_MS: '600000' };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  Object.assign(process.env, set);
  for (const d of ['user', 'home', 'proj', 'claude']) fs.mkdirSync(path.join(base, d), { recursive: true });
  const file = path.join(base, 'claude', 'settings.json'), env = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).env; } catch { return {}; } };
  const until = async (ok) => { for (const end = Date.now() + 15000; Date.now() < end;) { if (ok()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
  let daemon;
  try {
    const { startDaemonServer } = await import('../src/daemon/server.mjs');
    const { readMarker } = await import('../src/core/proxy-wiring.mjs');
    fs.writeFileSync(file, JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok-0', ANTHROPIC_BASE_URL: 'http://127.0.0.1:41973/proxy/anthropic' } }));
    daemon = await startDaemonServer({ port: 0, projectDir: set.ONECONTEXT_PROJECT_DIR });
    assert.ok(await until(() => readMarker()?.login), 'the daemon saw the proxy line');
    for (const token of ['tok-1', 'tok-2', 'tok-3']) {
      fs.writeFileSync(file, JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token } }));
      assert.ok(await until(() => /\/proxy\/anthropic$/.test(env()?.ANTHROPIC_BASE_URL || '')), 'back after ' + token);
      assert.equal(env().CLAUDE_CODE_OAUTH_TOKEN, token, 'the new token is untouched');
    }
  } finally {
    await daemon?.close();
    for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(base, { recursive: true, force: true });
  }
});
