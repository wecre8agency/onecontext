import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  getSessionCallTimestamps, getSessionCompactions, computeContextImpact, measureContextImpact, getUsage, invalidateUsageCache, firewallSupport,
} from '../src/core/usage.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'onecontext.mjs');
const HOOK = path.join(ROOT, 'src', 'hooks', 'antigravity-hook.mjs');
const CONV = '2b92489b-5b8c-4f39-aa44-5fbadab4bb40';
const iso = (t) => new Date(t).toISOString();
const noDashes = (s) => assert.ok(!/[–—]/.test(s), 'no en or em dashes: ' + s.slice(0, 120));

function tmp(t, name = 'oc-ag-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(file, lines) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
}
function envFor(base) {
  const d = (n) => { const p = path.join(base, n); fs.mkdirSync(p, { recursive: true }); return p; };
  return {
    ...process.env, ONECONTEXT_HOME: d('home'), ONECONTEXT_PROJECT_DIR: d('project'), ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1',
    ONECONTEXT_ANTIGRAVITY_DIR: path.join(base, 'gemini-config'), ONECONTEXT_CLAUDE_DIR: d('claude'), ONECONTEXT_CODEX_DIR: d('codex'),
    ONECONTEXT_NO_EXTERNAL: '1', ONECONTEXT_NO_GLOBAL_INSTALL: '1',
  };
}
function hook(env, payload) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const r = spawnSync(process.execPath, [HOOK], { env, input: raw, encoding: 'utf8', timeout: 15000, cwd: env.ONECONTEXT_PROJECT_DIR });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const queued = (env) => {
  try { return fs.readFileSync(path.join(env.ONECONTEXT_HOME, 'queue.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
};
const post = (env, name, args, result, extra = {}) => hook(env, {
  hookEventName: 'PostToolUse', conversationId: CONV, cwd: env.ONECONTEXT_PROJECT_DIR, toolCall: { id: 'call-' + Math.random(), name, args }, result, ...extra,
});

// ------------------------------------------------------------------ installer
test('install --only antigravity merges hooks.json + 0-byte mcp_config.json; uninstall removes only ours', (t) => {
  const base = tmp(t), env = envFor(base), dir = env.ONECONTEXT_ANTIGRAVITY_DIR;
  fs.mkdirSync(dir, { recursive: true });
  const other = { PostToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: 'echo other', timeout: 1 }] }] };
  fs.writeFileSync(path.join(dir, 'hooks.json'), JSON.stringify({ 'my-linter': other }));
  fs.writeFileSync(path.join(dir, 'mcp_config.json'), ''); // the real file on a fresh Mac is 0 bytes

  const run = (...a) => spawnSync(process.execPath, [BIN, ...a], { env, cwd: env.ONECONTEXT_PROJECT_DIR, encoding: 'utf8', timeout: 30000 });
  let r = run('install', '--no-daemon', '--no-menubar', '--only', 'antigravity');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  noDashes(r.stdout);
  const hooks = JSON.parse(fs.readFileSync(path.join(dir, 'hooks.json'), 'utf8'));
  assert.deepEqual(hooks['my-linter'], other, 'other hook sets untouched');
  const ours = hooks.onecontext;
  assert.deepEqual(Object.keys(ours).sort(), ['PostToolUse', 'PreInvocation', 'SessionStart', 'Stop']);
  for (const h of [ours.SessionStart[0], ours.PreInvocation[0], ours.Stop[0], ours.PostToolUse[0].hooks[0]]) {
    assert.equal(h.type, 'command');
    assert.ok(h.command.startsWith('ONECONTEXT_MANAGED=1 node "') && h.command.includes(path.join('src', 'hooks', 'antigravity-hook.mjs')), h.command);
    assert.ok(h.timeout >= 2 && h.timeout <= 5);
  }
  const re = new RegExp('^(?:' + ours.PostToolUse[0].matcher + ')$');
  for (const n of ['run_command', 'read_file', 'search_web', 'call_mcp_tool', 'mcp_dbhub_execute_sql', 'read_resource']) assert.ok(re.test(n), n);
  for (const n of ['write_file', 'edit_file', 'manage_task', 'ask_question', 'update_steps']) assert.ok(!re.test(n), n);
  const mcp = JSON.parse(fs.readFileSync(path.join(dir, 'mcp_config.json'), 'utf8'));
  assert.equal(mcp.mcpServers.onecontext.command, 'node');
  assert.equal(mcp.mcpServers.onecontext.env.ONECONTEXT_ROOT, ROOT);
  assert.ok(mcp.mcpServers.onecontext.args.some((a) => a.endsWith('onecontext.mjs')));

  // Re-install is idempotent; another MCP server added meanwhile survives uninstall.
  assert.equal(run('install', '--no-daemon', '--no-menubar', '--only', 'antigravity').status, 0);
  mcp.mcpServers.other = { command: 'x' };
  fs.writeFileSync(path.join(dir, 'mcp_config.json'), JSON.stringify(mcp));
  assert.equal(firewallSupport('antigravity', { homeDir: env.ONECONTEXT_HOME }).firewallSupported, true, 'manifest points at the installed dir');

  r = run('uninstall', '--only', 'antigravity');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const after = JSON.parse(fs.readFileSync(path.join(dir, 'hooks.json'), 'utf8'));
  assert.deepEqual(after, { 'my-linter': other });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'mcp_config.json'), 'utf8')).mcpServers, { other: { command: 'x' } });
});

test('usage reports antigravity firewallSupported only while its hooks are installed', (t) => {
  const base = tmp(t), env = envFor(base), dir = env.ONECONTEXT_ANTIGRAVITY_DIR;
  const prev = process.env.ONECONTEXT_ANTIGRAVITY_DIR;
  process.env.ONECONTEXT_ANTIGRAVITY_DIR = dir;
  t.after(() => { if (prev === undefined) delete process.env.ONECONTEXT_ANTIGRAVITY_DIR; else process.env.ONECONTEXT_ANTIGRAVITY_DIR = prev; });
  const off = firewallSupport('antigravity', { homeDir: env.ONECONTEXT_HOME });
  assert.equal(off.firewallSupported, false);
  const run = (...a) => spawnSync(process.execPath, [BIN, ...a], { env, cwd: env.ONECONTEXT_PROJECT_DIR, encoding: 'utf8', timeout: 30000 });
  assert.equal(run('install', '--no-daemon', '--no-menubar', '--only', 'antigravity').status, 0);
  const on = firewallSupport('antigravity', { homeDir: env.ONECONTEXT_HOME });
  assert.deepEqual(on, { firewallSupported: true, firewallNote: 'Hooks + Token Firewall active (PostToolUse overwriteResult)' });
  noDashes(on.firewallNote);
  assert.equal(run('uninstall', '--only', 'antigravity').status, 0);
  assert.equal(firewallSupport('antigravity', { homeDir: env.ONECONTEXT_HOME }).firewallSupported, false);
});

// ------------------------------------------------------------------ hook adapter
test('SessionStart injects the vault index as nested systemMessage; bad stdin fails open', (t) => {
  const env = envFor(tmp(t));
  const out = hook(env, { hookEventName: 'SessionStart', conversationId: CONV, cwd: env.ONECONTEXT_PROJECT_DIR });
  assert.ok(Array.isArray(out.injectSteps) && out.injectSteps.length === 1, JSON.stringify(out));
  const text = out.injectSteps[0].systemMessage.systemMessage;
  assert.equal(typeof text, 'string');
  assert.ok(text.length > 50);
  const meter = queued(env).filter((e) => e.type === 'context_injected');
  assert.equal(meter.length, 1, 'metered once (child meter disabled)');
  assert.equal(meter[0].bytesOut, Buffer.byteLength(text));
  assert.deepEqual(hook(env, ''), {});
  assert.deepEqual(hook(env, 'not json'), {});
  assert.deepEqual(hook(env, { hookEventName: 'Stop', conversationId: CONV }), {});
});

test('PreInvocation recalls once per new user input and raises the bloat alert above 100k tokens', (t) => {
  const base = tmp(t), env = envFor(base);
  const transcript = path.join(base, 'brain', CONV, '.system_generated', 'logs', 'transcript.jsonl');
  write(transcript, [{ step_index: 1, type: 'PLANNER_RESPONSE', created_at: iso(Date.now()), input_tokens: 4000, cache_read_tokens: 2000, output_tokens: 10 }]);
  const pre = (n, prompt) => hook(env, { hookEventName: 'PreInvocation', conversationId: CONV, cwd: env.ONECONTEXT_PROJECT_DIR, lastUserInput: prompt, invocationNum: n, transcriptPath: transcript });
  const first = pre(1, 'fix the failing build in this repo');
  assert.ok(first.injectSteps?.[0]?.systemMessage?.systemMessage, JSON.stringify(first));
  assert.deepEqual(pre(2, 'fix the failing build in this repo'), {}, 'sub-step of the same turn: no duplicate recall');
  assert.deepEqual(pre(5, 'fix the failing build in this repo'), {}, 'small session: no alert');
  // Session grows past 100k tokens per call.
  fs.appendFileSync(transcript, JSON.stringify({ step_index: 40, type: 'PLANNER_RESPONSE', created_at: iso(Date.now()), input_tokens: 9000, cache_read_tokens: 121000, output_tokens: 5 }) + '\n');
  const alert = pre(25, 'fix the failing build in this repo');
  const msg = alert.injectSteps?.[0]?.systemMessage?.systemMessage || '';
  assert.match(msg, /OneContext budget alert: .*130k tokens/);
  assert.ok(msg.length <= 180);
  noDashes(msg);
  assert.deepEqual(pre(30, 'fix the failing build in this repo'), {}, 'no repeat within 12 invocations');
  assert.ok(pre(37, 'fix the failing build in this repo').injectSteps, 'alerts again after 12 invocations');
  const next = pre(38, 'now add a test for it');
  assert.ok(next.injectSteps?.length >= 1, 'a new user input recalls again');
});

test('PostToolUse run_command: >80% saved, exit code + errors kept, secrets redacted, firewall event keyed by conversationId', (t) => {
  const env = envFor(tmp(t));
  const lines = ['Created At: 2026-12-17T10:00:00Z', 'Completed At: 2026-12-17T10:00:05Z', 'Command exited with code 2.', '', 'Command output:'];
  for (let i = 0; i < 500; i++) lines.push(`  [${i}/500] compiling src/module_${i}.ts ... ok`);
  lines.push('Error: TS2345 Argument of type string is not assignable at src/x.ts:12:4');
  lines.push('OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ');
  const raw = lines.join('\n');
  const out = post(env, 'run_command', { CommandLine: 'npm run build', Cwd: env.ONECONTEXT_PROJECT_DIR }, raw);
  assert.equal(typeof out.overwriteResult, 'string');
  const o = out.overwriteResult;
  assert.ok(o.length < raw.length * 0.2, `saved ${(1 - o.length / raw.length) * 100}%`);
  assert.ok(o.includes('Command exited with code 2.'));
  assert.ok(o.includes('Error: TS2345'));
  assert.ok(!o.includes('sk-proj-abcdefghijklmnopqrstuvwxyz'));
  const ev = queued(env);
  const fw = ev.find((e) => e.type === 'firewall');
  assert.ok(fw, 'firewall event queued');
  assert.equal(fw.sessionId, CONV);
  assert.equal(fw.tool, 'run_command');
  assert.ok(fw.estTokensSaved > 0 && fw.bytesIn > fw.bytesOut);
  assert.equal(fw.detail.sessionId, CONV);
  const trace = ev.find((e) => e.type === 'trace_step' && e.tool === 'run_command');
  assert.equal(trace.ok, false, 'non-zero exit traced as not ok');
  // Short output is left alone.
  assert.deepEqual(post(env, 'run_command', { CommandLine: 'ls' }, 'Command exited with code 0.\n\nCommand output:\na\nb'), {});
});

test('PostToolUse MCP: 200-row JSON from call_mcp_tool and mcp_* becomes compact rows, >85% saved', (t) => {
  const env = envFor(tmp(t));
  const rows = Array.from({ length: 200 }, (_, i) => ({ id: `01a2${String(i).padStart(4, '0')}-aaaa-bbbb-cccc-${String(i).padStart(12, '0')}`, name: `workflow_${i}`, status: i % 3 ? 'done' : 'failed', credits: i * 7, created_at: '2026-12-17T10:00:00Z' }));
  const raw = JSON.stringify({ success: true, data: { rows, count: 200 } }, null, 2);
  for (const [name, args] of [['call_mcp_tool', { ServerName: 'dbhub', ToolName: 'execute_sql', Arguments: { sql: 'select 1' } }], ['mcp_dbhub_execute_sql', { sql: 'select 1' }]]) {
    const out = post(env, name, args, raw);
    assert.equal(typeof out.overwriteResult, 'string', name);
    assert.ok(out.overwriteResult.length < raw.length * 0.15, `${name} saved ${(1 - out.overwriteResult.length / raw.length) * 100}%`);
    assert.ok(out.overwriteResult.includes('workflow_0'));
  }
  const tools = queued(env).filter((e) => e.type === 'firewall').map((e) => e.tool);
  assert.deepEqual(tools, ['call_mcp_tool', 'mcp_dbhub_execute_sql']);
});

test('PostToolUse read_file: lossless first read, dedupe, retry escape hatch, diff, giant log; writes never touched', (t) => {
  const base = tmp(t), env = envFor(base);
  const file = path.join(env.ONECONTEXT_PROJECT_DIR, 'src', 'app.js');
  const body = Array.from({ length: 160 }, (_, i) => `export function handler${i}(req, res) { return res.json({ ok: true, id: ${i}, name: 'handler${i}' }); }`).join('\n');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  const read = (text, step, args = { Path: file }) => post(env, 'read_file', args, text, { stepIdx: step });
  assert.deepEqual(read(body, 1), {}, 'first read is lossless');
  const dup = read(body, 3);
  assert.match(dup.overwriteResult || '', /^\[OneContext Read dedupe/);
  assert.ok(dup.overwriteResult.length < body.length * 0.05);
  assert.deepEqual(read(body, 5), {}, 'an immediate re-read after a stub gets the full text');
  const edited = body.replace("name: 'handler7'", "name: 'handler7-renamed'");
  fs.writeFileSync(file, edited);
  const diff = read(edited, 7);
  assert.match(diff.overwriteResult || '', /^\[OneContext Read diff/);
  assert.ok(diff.overwriteResult.includes('handler7-renamed'));
  // JSON-encoded argument values (how Antigravity logs them) resolve the same path.
  assert.match(read(edited, 9, { Path: JSON.stringify(file) }).overwriteResult || '', /^\[OneContext Read dedupe/);

  // Giant non-code data file compacts on the first read.
  const log = path.join(env.ONECONTEXT_PROJECT_DIR, 'server.log');
  const logText = Array.from({ length: 400 }, (_, i) => `2026-12-17T10:00:${String(i % 60).padStart(2, '0')}Z INFO request ${i} served in ${i % 17}ms`).join('\n') + '\n2026-12-17T10:07:00Z ERROR database connection refused';
  fs.writeFileSync(log, logText);
  const big = read(logText, 11, { Path: log });
  assert.equal(typeof big.overwriteResult, 'string');
  assert.ok(big.overwriteResult.length < logText.length / 2);

  // Edits, writes and planning tools are never modified.
  const huge = 'x'.repeat(20000);
  for (const name of ['write_file', 'edit_file', 'manage_task', 'ask_question', 'update_steps']) assert.deepEqual(post(env, name, { Path: file }, huge), {}, name);
  // Images are skipped.
  assert.deepEqual(read('binary'.repeat(500), 13, { Path: path.join(base, 'a.png') }), {});
});

test('read_file dedupe resets after an Antigravity CHECKPOINT (compaction), so post-compaction reads are lossless', (t) => {
  const base = tmp(t), env = envFor(base);
  const transcript = path.join(base, 'brain', CONV, '.system_generated', 'logs', 'transcript.jsonl');
  write(transcript, [{ step_index: 1, type: 'USER_INPUT', created_at: iso(Date.now()) }]);
  const file = path.join(env.ONECONTEXT_PROJECT_DIR, 'lib.js');
  const body = Array.from({ length: 120 }, (_, i) => `const value${i} = compute(${i}, 'some descriptive text for line ${i}');`).join('\n');
  fs.writeFileSync(file, body);
  const read = (step) => post(env, 'read_file', { Path: file }, body, { stepIdx: step, transcriptPath: transcript });
  assert.deepEqual(read(2), {});
  assert.match(read(4).overwriteResult || '', /Read dedupe/);
  fs.appendFileSync(transcript, JSON.stringify({ step_index: 5, type: 'CHECKPOINT', created_at: iso(Date.now()), content: '# Resuming...' }) + '\n');
  assert.deepEqual(read(6), {}, 'after compaction the content is no longer in context');
  assert.match(read(8).overwriteResult || '', /Read dedupe/);
});

test('PostToolUse error then success records tool_failure and tool_recovery', (t) => {
  const env = envFor(tmp(t));
  assert.deepEqual(post(env, 'search_web', { query: 'x' }, '', { error: 'network unreachable' }), {});
  post(env, 'search_web', { query: 'x' }, 'ok result');
  const types = queued(env).map((e) => e.type);
  assert.ok(types.includes('tool_failure'));
  assert.ok(types.includes('tool_recovery'));
});

test('onecontext off: every Antigravity hook returns {} immediately', (t) => {
  const env = envFor(tmp(t));
  fs.writeFileSync(path.join(env.ONECONTEXT_HOME, 'toggle.json'), JSON.stringify({ enabled: false, updatedAt: iso(Date.now()) }));
  const big = 'Command exited with code 0.\n\nCommand output:\n' + 'noise line here\n'.repeat(2000);
  for (const p of [
    { hookEventName: 'SessionStart', conversationId: CONV },
    { hookEventName: 'PreInvocation', conversationId: CONV, lastUserInput: 'hello there', invocationNum: 25 },
    { hookEventName: 'PostToolUse', conversationId: CONV, toolCall: { name: 'run_command', args: {} }, result: big },
    { hookEventName: 'Stop', conversationId: CONV },
  ]) assert.deepEqual(hook(env, p), {}, p.hookEventName);
  assert.equal(queued(env).length, 0);
});

// ------------------------------------------------------------------ measured context impact
test('Antigravity transcripts feed getSessionCallTimestamps + computeContextImpact by conversationId, bounded by CHECKPOINT', async (t) => {
  const base = tmp(t), homeDir = path.join(base, 'oc');
  const T0 = Date.parse('2026-12-10T10:00:00.000Z'), M = 60e3;
  const agRoot = path.join(base, '.t3', 'userdata', 'providers', 'antigravity');
  const step = (i, min, type = 'PLANNER_RESPONSE') => ({ step_index: i, source: 'MODEL', type, created_at: iso(T0 + min * M), model: 'gemini-4-neon-xhigh', input_tokens: 1000, cache_read_tokens: 20000, output_tokens: 50 });
  write(path.join(agRoot, 'abc', 'antigravity-acp', 'brain', CONV, '.system_generated', 'logs', 'transcript.jsonl'), [
    { step_index: 0, source: 'USER', type: 'USER_INPUT', created_at: iso(T0) },
    step(1, 1), step(3, 2), step(5, 3), step(7, 4),
    { step_index: 8, source: 'SYSTEM', type: 'CHECKPOINT', status: 'DONE', created_at: iso(T0 + 4.5 * M), content: '# Resuming...' },
    step(9, 5), step(11, 6),
  ]);
  const sources = { antigravity: [agRoot] };
  invalidateUsageCache();
  const map = await getSessionCallTimestamps({ homeDir, sources });
  assert.deepEqual(map.get(CONV), [1, 2, 3, 4, 5, 6].map((n) => T0 + n * M));
  const cuts = await getSessionCompactions({ homeDir, sources, sessionIds: [CONV] });
  assert.deepEqual(cuts.get(CONV), [T0 + 4.5 * M]);
  const events = [{ ts: iso(T0 + 1.5 * M), estTokensSaved: 1000, sessionId: CONV }];
  assert.equal(computeContextImpact(events, map).contextReadsAvoided, 1000 * 5);
  const measured = await measureContextImpact(events, { homeDir, sources });
  assert.equal(measured.contextReadsAvoided, 1000 * 3, 'calls at +2, +3, +4 before the CHECKPOINT');
  assert.equal(measured.matchedEvents, 1);
  const u = await getUsage({ homeDir, sources });
  const ag = u.byAgent.find((a) => a.agent === 'antigravity');
  assert.equal(ag.firewallSupported, false, 'not installed in this isolated home');
});

test('an ONECONTEXT_GEMINI_DIR override relocates Antigravity config, so plain installs never touch the real ~/.gemini', (t) => {
  const base = tmp(t), env = envFor(base);
  delete env.ONECONTEXT_ANTIGRAVITY_DIR;
  env.ONECONTEXT_GEMINI_DIR = path.join(base, 'gem');
  fs.mkdirSync(path.join(env.ONECONTEXT_GEMINI_DIR, 'config'), { recursive: true });
  const r = spawnSync(process.execPath, [BIN, 'install', '--no-daemon', '--only', 'antigravity'], { env, cwd: env.ONECONTEXT_PROJECT_DIR, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  const hooks = JSON.parse(fs.readFileSync(path.join(env.ONECONTEXT_GEMINI_DIR, 'config', 'hooks.json'), 'utf8'));
  assert.ok(hooks.onecontext.PostToolUse);
});
