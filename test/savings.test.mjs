import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openIndexDb, getSavings, rangeSince, formatSavings } from '../src/core/index-db.mjs';
import { processEvent } from '../src/core/compiler.mjs';
import { handleMessage } from '../src/mcp/stdio.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let temp, old;
beforeEach(() => {
  old = [process.env.ONECONTEXT_HOME, process.env.ONECONTEXT_PROJECT_DIR];
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-meter-'));
  process.env.ONECONTEXT_HOME = path.join(temp, 'home');
  process.env.ONECONTEXT_PROJECT_DIR = path.join(temp, 'repo');
  fs.mkdirSync(process.env.ONECONTEXT_PROJECT_DIR, { recursive: true });
});
afterEach(() => {
  ['ONECONTEXT_HOME', 'ONECONTEXT_PROJECT_DIR'].forEach((k, i) => (old[i] === undefined ? delete process.env[k] : (process.env[k] = old[i])));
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
