// The proxy sits between an AI tool and its API, so a restart, a crash or an upgrade of the daemon must never
// surface in the chat. Before 0.4.59 a restart answered open connections with a fatal
// 400 {"error":"Cannot read properties of null (reading 'port')"}.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), BIN = path.join(ROOT, 'bin', 'onecontext.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-restart-')), port = 46000 + (process.pid % 900);
const env = { ...process.env, HOME: path.join(base, 'user'), ONECONTEXT_HOME: path.join(base, 'home'), ONECONTEXT_PROJECT_DIR: path.join(base, 'proj'), ONECONTEXT_CLAUDE_DIR: path.join(base, 'claude'),
  ONECONTEXT_PORT: String(port), ONECONTEXT_DB_SYNC: '0', ONECONTEXT_NO_EXTERNAL: '1' };
for (const k of ['ONECONTEXT_NO_AUTOSTART', 'ONECONTEXT_AUTOSTART', 'CLAUDE_CONFIG_DIR', 'ONECONTEXT_DATABASE_URL']) delete env[k];
for (const d of ['user', 'home', 'proj', 'claude']) fs.mkdirSync(path.join(base, d), { recursive: true });
let release = () => {};
const upstream = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (body.includes('slow')) { res.write('{"ok":'); release = () => res.end('true}'); } else res.end('{"ok":true}');
  });
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
env.ONECONTEXT_PROXY_ANTHROPIC_UPSTREAM = env.ONECONTEXT_PROXY_OPENAI_UPSTREAM = `http://127.0.0.1:${upstream.address().port}`;
const call = (agent, text, route = '/proxy/anthropic/v1/messages') => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', agent, headers: { 'content-type': 'application/json' } }, (res) => {
    let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b, connection: res.headers.connection }));
  });
  req.on('error', reject); req.end(JSON.stringify({ model: 'm', messages: [{ role: 'user', content: text }] }));
});
const health = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/api/health`)).json(); } catch { return null; } };
const until = async (ok, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await ok(); if (v) return v; } return null; };
const start = async () => { const c = spawn(process.execPath, [BIN, 'daemon', 'run', '--quiet'], { env, cwd: env.ONECONTEXT_PROJECT_DIR, stdio: 'ignore' }); assert.ok(await until(health)); return c; };
const hook = (name) => spawnSync(process.execPath, [path.join(ROOT, 'src', 'hooks', name + '.mjs')], { env: { ...env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}/proxy/anthropic` }, cwd: env.ONECONTEXT_PROJECT_DIR,
  input: JSON.stringify({ session_id: 's', cwd: env.ONECONTEXT_PROJECT_DIR, prompt: 'fix the header', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: { stdout: 'x' } }), encoding: 'utf8', timeout: 15000 });
test.after(async () => { const h = await health(); if (h) try { process.kill(h.pid, 'SIGKILL'); } catch { /* gone */ } upstream.closeAllConnections(); upstream.close(); fs.rmSync(base, { recursive: true, force: true }); });

test('restart: a chat with an open connection keeps working, and moves to the new daemon', async () => {
  const old = await start(), agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const streaming = call(agent, 'slow'); await sleep(400); // an answer is streaming while the daemon is told to stop
  old.kill('SIGTERM'); await sleep(300);
  const next = await start(); // the port is free at once
  release(); assert.equal((await streaming).body, '{"ok":true}', 'the running answer is finished');
  for (let i = 0; i < 4; i++) { const r = await call(agent, 'hello ' + i); assert.equal(r.status, 200, r.body); }
  assert.ok(await until(() => old.exitCode !== null), 'the old daemon leaves');
  assert.equal((await health()).pid, next.pid);
  assert.equal(Number(fs.readFileSync(path.join(env.ONECONTEXT_HOME, 'daemon.pid'), 'utf8')), next.pid, 'and does not delete the pid file of the new one');
  const codex = await call(agent, 'hi', '/proxy/openai/v1/responses'); assert.equal(codex.status, 200, 'Codex, OpenCode and Cursor use the same way');
  agent.destroy();
});

test('a daemon that is gone is started again before the next API call, also while OneContext is paused', async () => {
  for (const [name, enabled] of [['user-prompt-submit', true], ['post-tool-use', true], ['user-prompt-submit', false]]) {
    fs.writeFileSync(path.join(env.ONECONTEXT_HOME, 'toggle.json'), JSON.stringify({ enabled, paused: !enabled }));
    process.kill((await health()).pid, 'SIGKILL'); await until(async () => !(await health()));
    assert.equal(hook(name).status, 0);
    assert.equal((await call(undefined, 'after a crash')).status, 200, name + (enabled ? '' : ' (paused)'));
  }
});

test('a tool without hooks: its MCP server starts the daemon again, but only when some tool uses the proxy', async () => {
  fs.writeFileSync(path.join(env.ONECONTEXT_HOME, 'toggle.json'), JSON.stringify({ enabled: true }));
  const used = path.join(env.ONECONTEXT_HOME, 'proxy-used'); assert.ok(fs.existsSync(used), 'noted by the calls above');
  const mcp = spawn(process.execPath, [BIN, 'mcp'], { env: { ...env, ONECONTEXT_REVIVE_MS: '300' }, cwd: env.ONECONTEXT_PROJECT_DIR, stdio: ['pipe', 'ignore', 'ignore'] });
  try {
    await sleep(800); process.kill((await health()).pid, 'SIGKILL'); await until(async () => !(await health()));
    assert.ok(await until(health), 'back without any hook');
    assert.equal((await call(undefined, 'opencode', '/proxy/openai/v1/chat/completions')).status, 200);
    fs.rmSync(used); process.kill((await health()).pid, 'SIGKILL'); await sleep(2000);
    assert.equal(await health(), null, 'nobody needs it: a stopped daemon stays stopped');
  } finally { mcp.kill('SIGKILL'); }
});
