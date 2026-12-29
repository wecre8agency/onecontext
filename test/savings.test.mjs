import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openIndexDb, getSavings, rangeSince, formatSavings } from '../src/core/index-db.mjs';
import { registerProject } from '../src/core/paths.mjs';
import { invalidateUsageCache } from '../src/core/usage.mjs';
import { readDays, sumDays, withUse } from '../src/core/savings-totals.mjs';
import { processEvent } from '../src/core/compiler.mjs';
import { handleMessage } from '../src/mcp/stdio.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEYS = ['ONECONTEXT_HOME', 'ONECONTEXT_PROJECT_DIR', 'ONECONTEXT_USAGE_HOME'];
let temp, old;
beforeEach(() => {
  old = KEYS.map((k) => process.env[k]);
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-meter-'));
  process.env.ONECONTEXT_HOME = path.join(temp, 'home');
  process.env.ONECONTEXT_PROJECT_DIR = path.join(temp, 'repo');
  process.env.ONECONTEXT_USAGE_HOME = temp; // never the real session logs
  fs.mkdirSync(process.env.ONECONTEXT_PROJECT_DIR, { recursive: true });
});
afterEach(() => {
  KEYS.forEach((k, i) => (old[i] === undefined ? delete process.env[k] : (process.env[k] = old[i])));
  fs.rmSync(temp, { recursive: true, force: true });
});

test('token meter: saved by the firewall, added as context, net and with/without totals', () => {
  const db = openIndexDb();
  processEvent(db, { type: 'firewall', scope: 'personal', tool: 'Bash', bytesIn: 40000, bytesOut: 2000, estTokensSaved: 9500, detail: { tool: 'Bash' } });
  processEvent(db, { type: 'firewall', scope: 'personal', tool: 'WebFetch', bytesIn: 20000, bytesOut: 1000, estTokensSaved: 4750, detail: { tool: 'WebFetch' } });
  processEvent(db, { type: 'context_injected', scope: 'personal', bytesIn: 0, bytesOut: 4000, estTokensSaved: 0, detail: { hook: 'user-prompt-submit' } });
  processEvent(db, { type: 'trace_step', scope: 'personal', tool: 'Bash', input: 'ls', ok: true }); // not counted
  const s = getSavings(db);
  assert.equal(s.saved.tokens, 14250);
  assert.equal(s.saved.calls, 2);
  assert.equal(s.saved.tokensBefore, 15000);
  assert.equal(s.saved.tokensAfter, 750);
  assert.equal(s.added.tokens, 1000);
  assert.equal(s.added.injections, 1);
  assert.equal(s.net, 13250);
  assert.equal(s.withoutOneContext, 15000);
  assert.equal(s.withOneContext, 1750);
  assert.equal(s.percentSaved, 88.3);
  assert.equal(s.top[0].tool, 'Bash');
  assert.equal(s.daily.length, 14);
  assert.equal(s.daily.at(-1).saved, 14250);
  // a future window sees nothing
  assert.equal(getSavings(db, { since: new Date(Date.now() + 864e5).toISOString() }).saved.calls, 0);
  assert.ok(rangeSince('today') && rangeSince('7d') && rangeSince('all') === null);
  const text = formatSavings(s, 'all time');
  assert.match(text, /Saved: 14k tokens trimmed from 2 large tool outputs/);
  assert.match(text, /Net saved: 13k tokens/);
  db.close?.();
});

test('MCP onecontext_savings answers with the meter', async () => {
  const db = openIndexDb();
  processEvent(db, { type: 'firewall', scope: 'personal', bytesIn: 8000, bytesOut: 400, estTokensSaved: 1900 });
  db.close?.();
  const list = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.ok(list.result.tools.some((t) => t.name === 'onecontext_savings'));
  const r = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'onecontext_savings', arguments: { range: 'all' } } });
  assert.match(r.result.content[0].text, /OneContext token meter \(all time\)/);
  assert.match(r.result.content[0].text, /Saved: 1\.9k tokens/);
});

test('hooks meter the context they inject (queued when the daemon is down)', () => {
  const home = process.env.ONECONTEXT_HOME, project = process.env.ONECONTEXT_PROJECT_DIR;
  const env = { ...process.env, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1' };
  assert.equal(spawnSync(process.execPath, [path.join(ROOT, 'bin', 'onecontext.mjs'), 'init', project], { env, cwd: project, encoding: 'utf8' }).status, 0);
  const res = spawnSync(process.execPath, [path.join(ROOT, 'src', 'hooks', 'session-start.mjs')], {
    env, cwd: project, encoding: 'utf8', timeout: 8000,
    input: JSON.stringify({ session_id: 'meter-1', cwd: project, source: 'startup', prompt_cache_likely_expired: true }),
  });
  assert.equal(res.status, 0, res.stderr);
  const injected = JSON.parse(res.stdout).hookSpecificOutput.additionalContext;
  const queued = fs.readFileSync(path.join(home, 'queue.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const ev = queued.find((e) => e.type === 'context_injected');
  assert.ok(ev, 'a context_injected event is queued');
  assert.equal(ev.bytesOut, Buffer.byteLength(injected));
  assert.equal(ev.detail.hook, 'session-start');
});

/** A Claude Code session log with one 1,000-token call per minute, the last one now. */
function session(id, calls, now = Date.now()) {
  const file = path.join(temp, '.claude', 'projects', '-repo', id + '.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Array.from({ length: calls }, (_, i) => JSON.stringify({ type: 'assistant', timestamp: new Date(now - (calls - 1 - i) * 60e3).toISOString(),
    message: { model: 'claude-opus-5-6', id: `${id}-${i}`, role: 'assistant', usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 0, output_tokens: 90 } } })).join('\n') + '\n');
}

test('daemon: the percentage is a share of the same tokens /api/usage shows, for all vaults and for one', async () => {
  const saved = Object.fromEntries(['ONECONTEXT_DB_SYNC', 'ONECONTEXT_CLOUD_SYNC', 'ONECONTEXT_KEEP_WIRED', 'ONECONTEXT_AUTO_LEARN_INTERVAL_MS'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, { ONECONTEXT_DB_SYNC: '0', ONECONTEXT_CLOUD_SYNC: '0', ONECONTEXT_KEEP_WIRED: '0', ONECONTEXT_AUTO_LEARN_INTERVAL_MS: '0' });
  invalidateUsageCache();
  const now = Date.now(), project = registerProject(process.env.ONECONTEXT_PROJECT_DIR);
  session('in-project', 20, now); session('elsewhere', 80, now);
  const db = openIndexDb(), ts = new Date(now - 10.5 * 60e3).toISOString(); // 11 calls later than this
  processEvent(db, { type: 'context_injected', scope: 'personal', bytesOut: 4, ts: new Date(now - 864e5).toISOString(), detail: { sessionId: 'older' } });
  processEvent(db, { type: 'firewall', scope: 'project', projectDir: project.rootPath, ts, bytesIn: 8000, bytesOut: 4000, estTokensSaved: 1000, detail: { sessionId: 'in-project', agentId: null } });
  db.close?.();
  const { startDaemonServer } = await import('../src/daemon/server.mjs');
  const daemon = await startDaemonServer({ port: 0, projectDir: process.env.ONECONTEXT_PROJECT_DIR });
  const get = async (route) => (await fetch(daemon.url + route)).json();
  try {
    const quick = await get('/api/savings?range=7d&wait=0');
    assert.deepEqual([quick.use, quick.withoutOneContext], [undefined, 2000], 'the status line never waits for the logs');
    const s = await get('/api/savings?range=7d'), u = await get('/api/usage?range=7d');
    assert.equal(s.net, 11000 - 1);
    assert.equal(s.withOneContext, u.totals.totalTokens);
    assert.equal(s.withOneContext, 100 * 1000);
    assert.equal(s.withoutOneContext, 111000 - 1);
    assert.equal(s.percentSaved, 9.9);
    assert.equal(s.daily.reduce((n, d) => n + d.saved - d.added, 0), s.net, 'the chart adds up to the same total');
    const q = '&projectId=' + encodeURIComponent(project.id), ps = await get('/api/savings?range=7d' + q), pu = await get('/api/usage?range=7d' + q);
    assert.deepEqual([ps.withOneContext, pu.totals.totalTokens, ps.net], [20000, 20000, 11000], 'one project: its own sessions only');
    assert.equal((await get('/api/savings?range=all&wait=0')).withOneContext, 100 * 1000, 'after that the last numbers are there at once');
    // An agent keeps working while the meter is open: the total next to its use must move with it, not half a minute later.
    session('elsewhere', 90, now + 60e3); invalidateUsageCache();
    const [s2, u2] = await Promise.all([get('/api/savings?range=7d'), get('/api/usage?range=7d')]);
    assert.deepEqual([u2.totals.totalTokens, s2.withOneContext, s2.withoutOneContext], [110 * 1000, 110 * 1000, 110 * 1000 + s2.net]);
  } finally {
    await daemon.close();
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  const line = () => spawnSync(process.execPath, [path.join(ROOT, 'src', 'hooks', 'statusline.mjs')], { input: '{}', encoding: 'utf8', env: { ...process.env, ONECONTEXT_PORT: '1' } }).stdout;
  assert.match(line(), /11k saved \(9%\)/, 'the status line says the same with the daemon off');
});

test('hooks record whose context an output or note went into: a subagent has its own', () => {
  const home = process.env.ONECONTEXT_HOME, project = process.env.ONECONTEXT_PROJECT_DIR;
  const env = { ...process.env, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1' };
  assert.equal(spawnSync(process.execPath, [path.join(ROOT, 'bin', 'onecontext.mjs'), 'init', project], { env, cwd: project, encoding: 'utf8' }).status, 0);
  const post = (extra) => spawnSync(process.execPath, [path.join(ROOT, 'src', 'hooks', 'post-tool-use.mjs')], { env, cwd: project, encoding: 'utf8', timeout: 8000,
    input: JSON.stringify({ session_id: 's1', cwd: project, tool_name: 'Bash', tool_input: { command: 'make' }, tool_response: { stdout: Array.from({ length: 900 }, (_, i) => `step ${i} compiling module number ${i}`).join('\n'), stderr: '' }, ...extra }) });
  assert.equal(post({}).status, 0);
  assert.equal(post({ agent_id: 'a1b2c3' }).status, 0);
  const events = fs.readFileSync(path.join(home, 'queue.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'firewall');
  assert.deepEqual(events.map((e) => [e.detail.sessionId, e.detail.agentId]), [['s1', null], ['s1', 'a1b2c3']]);
});

test('big totals read as billions, and a share that rounds to 0% is left out of the status line', () => {
  const db = openIndexDb();
  processEvent(db, { type: 'firewall', scope: 'personal', bytesIn: 8000, bytesOut: 4000, estTokensSaved: 1000 });
  fs.writeFileSync(path.join(process.env.ONECONTEXT_HOME, 'savings-days.json'), JSON.stringify({ version: 1, days: { '2026-12-27': [2e9, 1000, 0], '2026-12-28': [1.5e9, 0, 0] } }));
  const s = withUse(getSavings(db), sumDays(readDays(process.env.ONECONTEXT_HOME)));
  db.close?.();
  assert.deepEqual([s.withOneContext, s.net, s.percentSaved], [3.5e9, 1000, 0]);
  assert.match(formatSavings(s), /Net saved: 1\.0k tokens, 0% of the 3\.50B your agents would have used without OneContext\. They used 3\.50B\./);
  const line = spawnSync(process.execPath, [path.join(ROOT, 'src', 'hooks', 'statusline.mjs')], { input: '{}', encoding: 'utf8', env: { ...process.env, ONECONTEXT_PORT: '1' } }).stdout;
  assert.match(line, /^1C ON · 1(\.0)?k saved\n$/);
});
