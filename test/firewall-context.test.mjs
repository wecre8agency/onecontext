import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { filterToolOutput } from '../src/core/firewall.mjs';
import { getSessionCallTimestamps, getSessionCompactions, getUsage, invalidateUsageCache, measureSavings, tokensPerCall } from '../src/core/usage.mjs';
import { openIndexDb, recordTelemetry, getContextEvents, getSavings, formatSavings } from '../src/core/index-db.mjs';
import { savingsFor } from '../src/core/savings.mjs';
import { dayKey, readDays } from '../src/core/savings-totals.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'onecontext.mjs');
const iso = (t) => new Date(t).toISOString();
function tmp(t, name = 'oc-fwctx-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(file, lines) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
}
const noDashes = (s) => assert.ok(!/[–—]/.test(s), 'no en or em dashes in output');

// ------------------------------------------------------------------ Grep / Glob
test('firewall: Grep text output keeps errors first, 25 distinct files and a crisp summary', (t) => {
  const vaultDir = tmp(t);
  const lines = ['rg: ./locked: Permission denied (os error 13)'];
  for (let f = 0; f < 60; f++) for (let l = 1; l <= 6; l++) lines.push(`src/mod${f}/file${f}.mjs:${l * 10}: const token${l} = computeValue(${f}, ${l}); // match`);
  const text = lines.join('\n');
  const r = filterToolOutput({ toolName: 'Grep', toolInput: { pattern: 'token' }, vaultDir, toolResponse: text });
  assert.equal(r.modified, true);
  assert.equal(typeof r.updatedToolOutput, 'string');
  const out = r.updatedToolOutput.split('\n');
  assert.match(out[0], /Permission denied/);
  const files = new Set(out.filter((l) => /^src\//.test(l)).map((l) => l.split(':')[0]));
  assert.equal(files.size, 25);
  assert.match(r.updatedToolOutput, /\[OneContext Grep\/Glob summary: 361 lines across 60 files -> full output: .+\]$/);
  assert.ok(r.updatedToolOutput.includes(r.rawPath));
  assert.equal(fs.readFileSync(r.rawPath, 'utf8'), text);
  assert.ok(r.bytesAfter < r.bytesBefore * 0.2 && r.estTokensSaved > 0);
  noDashes(r.updatedToolOutput);
});

test('firewall: Claude Grep / Glob objects keep their exact keys; filenames trimmed to 25 plus a summary line', (t) => {
  const vaultDir = tmp(t);
  const filenames = Array.from({ length: 300 }, (_, i) => `/repo/packages/pkg-${i}/src/components/Widget${i}.tsx`);
  const glob = { filenames, durationMs: 12, numFiles: 300, truncated: false };
  const g = filterToolOutput({ toolName: 'Glob', toolInput: {}, vaultDir, toolResponse: glob });
  assert.equal(g.modified, true);
  assert.deepEqual(Object.keys(g.updatedToolOutput), Object.keys(glob));
  assert.equal(g.updatedToolOutput.numFiles, 300);
  assert.equal(g.updatedToolOutput.filenames.length, 27);
  assert.deepEqual(g.updatedToolOutput.filenames.slice(0, 25), filenames.slice(0, 25));
  assert.match(g.updatedToolOutput.filenames.at(-1), /^\[OneContext Grep\/Glob summary: 300 lines across 300 files -> full output: /);
  assert.deepEqual(JSON.parse(fs.readFileSync(g.rawPath, 'utf8')), glob);

  const content = Array.from({ length: 400 }, (_, i) => `lib/f${i % 40}.py:${i}:    raise ValueError("bad input ${i}")`).join('\n');
  const grep = { mode: 'content', numFiles: 40, filenames: [], content, numLines: 400 };
  const c = filterToolOutput({ toolName: 'Grep', toolInput: {}, vaultDir, toolResponse: grep });
  assert.equal(c.modified, true);
  assert.deepEqual(Object.keys(c.updatedToolOutput), Object.keys(grep));
  assert.deepEqual(c.updatedToolOutput.filenames, []);
  assert.match(c.updatedToolOutput.content, /400 lines across 40 files/);
  assert.equal(c.updatedToolOutput.content.split('\n').filter((l) => l.startsWith('lib/')).length, 25);
});

// ------------------------------------------------------------------ WebFetch / WebSearch
test('firewall: WebFetch strips HTML boilerplate, keeps title, headings, informative lines and key URLs', (t) => {
  const vaultDir = tmp(t);
  const html = '<!doctype html><html><head><title>Release notes 4.2</title><script>var tracking = "' + 'x'.repeat(3000) + '";</script><style>body{color:red}</style></head><body>'
    + '<nav>Home Docs Pricing Sign in</nav><h1>Release notes 4.2</h1><p>Skip to content</p>'
    + Array.from({ length: 80 }, (_, i) => `<h2>Section ${i}</h2><p>This paragraph number ${i} explains a real change to the product in plenty of words.</p><p>Read more at <a href="https://example.com/notes/${i}">https://example.com/notes/${i}</a></p><img src="https://cdn.example.com/i${i}.png">`).join('')
    + '<footer>Copyright 2026 Example</footer></body></html>';
  const resp = { bytes: html.length, code: 200, codeText: 'OK', result: html, durationMs: 40, url: 'https://example.com/notes' };
  const r = filterToolOutput({ toolName: 'WebFetch', toolInput: { url: resp.url }, vaultDir, toolResponse: resp });
  assert.equal(r.modified, true);
  assert.deepEqual(Object.keys(r.updatedToolOutput), Object.keys(resp));
  assert.equal(r.updatedToolOutput.code, 200);
  const out = r.updatedToolOutput.result;
  assert.match(out, /^# Release notes 4\.2/m);
  assert.match(out, /^## Section 0$/m);
  assert.match(out, /paragraph number 0 explains/);
  assert.ok(!out.includes('tracking') && !out.includes('color:red') && !out.includes('<p>'));
  assert.match(out, /Key URLs:\n- https:\/\/example\.com\/notes\n/);
  assert.ok(!/\.png/.test(out), 'asset URLs are not key URLs');
  assert.match(out, /\[OneContext WebFetch\/WebSearch summary: \d+ lines, 10 URLs -> full output: .+\]$/);
  assert.ok(fs.readFileSync(r.rawPath, 'utf8').includes('paragraph number 79'));
  assert.ok(r.bytesAfter < r.bytesBefore * 0.25);
  noDashes(out);
});

test('firewall: WebSearch keeps its result schema, caps links and appends a footer entry', (t) => {
  const vaultDir = tmp(t);
  const links = Array.from({ length: 40 }, (_, i) => ({ title: `Result ${i} about token budgets`, url: `https://site${i}.example.org/article/${i}` }));
  const answer = (bytes) => ({ query: 'token budgets', results: [{ tool_use_id: 'srvtoolu_1', content: links }, 'Summary: '.padEnd(bytes, 'detail sentence about budgets. ')], durationSeconds: 1.2 });
  assert.equal(filterToolOutput({ toolName: 'WebSearch', toolInput: {}, vaultDir, toolResponse: answer(6000) }).modified, false, 'an ordinary answer stays whole');
  const resp = answer(30000);
  const r = filterToolOutput({ toolName: 'WebSearch', toolInput: {}, vaultDir, toolResponse: resp });
  assert.equal(r.modified, true);
  assert.deepEqual(Object.keys(r.updatedToolOutput), Object.keys(resp));
  const [block, text, footer] = r.updatedToolOutput.results;
  assert.equal(block.tool_use_id, 'srvtoolu_1');
  assert.equal(block.content.length, 12);
  assert.deepEqual(block.content[0], links[0]);
  assert.equal(typeof text, 'string');
  assert.ok(text.length < 2000);
  assert.match(footer, /^\[OneContext WebFetch\/WebSearch summary: 2 result entries -> full output: /);
});

test('firewall: a fetched page in Markdown stays whole up to 24 KB; a longer one keeps its first page in one piece, headings and asked lines', (t) => {
  const vaultDir = tmp(t);
  const page = (n) => Array.from({ length: n }, (_, i) => `## Part ${i}\n\nParagraph ${i} explains one thing in a full sentence that must not lose its middle, whatever its length is. ${i === n - 2 ? 'The refund window is 30 days.' : ''}`).join('\n\n');
  const fetch = (result) => filterToolOutput({ toolName: 'WebFetch', toolInput: { url: 'https://example.com', prompt: 'What is the refund window?' }, vaultDir, toolResponse: { bytes: 1, code: 200, codeText: 'OK', result, durationMs: 4, url: 'https://example.com' } });
  assert.equal(fetch(page(100)).modified, false);
  const long = page(400), r = fetch(long), out = r.updatedToolOutput.result;
  assert.ok(long.startsWith(out.slice(0, 11000)), 'the first page is one unbroken piece');
  assert.match(out, /refund window is 30 days/);
  assert.match(out, /first \d+ of \d+ lines, then headings and matching lines -> full output: /);
  assert.ok(r.bytesAfter < r.bytesBefore * 0.45);
});

test('firewall: one or two missing lines are shown, not replaced by a marker; output with no failure keeps a page from each end', (t) => {
  const vaultDir = tmp(t);
  const plain = Array.from({ length: 300 }, (_, i) => `row ${i} of the listing`);
  const out = filterToolOutput({ toolName: 'Bash', toolInput: { command: './report' }, vaultDir, toolResponse: { stdout: plain.join('\n'), stderr: '', interrupted: false, isImage: false } }).updatedToolOutput.stdout;
  assert.ok(out.startsWith(plain.slice(0, 20).join('\n')) && out.includes(plain.slice(-10).join('\n')));
  const log = plain.map((l, i) => ([100, 103].includes(i) ? 'Error: broke at ' + i : l));
  const failed = filterToolOutput({ toolName: 'Bash', toolInput: { command: './report' }, vaultDir, toolResponse: { stdout: log.join('\n'), stderr: '', interrupted: false, isImage: false } }).updatedToolOutput.stdout;
  assert.match(failed, /Error: broke at 100\nrow 101 of the listing\nrow 102 of the listing\nError: broke at 103/);
  assert.doesNotMatch(out + failed, /\[[12] lines omitted\]/);
});

// ------------------------------------------------------------------ Codex shells
test('firewall: Codex shell / exec_command outputs are trimmed in their own shapes', (t) => {
  const vaultDir = tmp(t);
  const noisy = Array.from({ length: 600 }, (_, i) => `compiling crate_${i} v0.1.${i}`).join('\n') + '\nerror[E0308]: mismatched types\n  --> src/main.rs:4:9\nProcess exited with code 101';
  const cases = [
    ['shell', noisy, (o) => o],
    ['exec_command', { output: noisy, exit_code: 101, metadata: { duration_seconds: 3 } }, (o) => o.output],
    ['shell_command', { stdout: noisy, stderr: 'warning: unused variable', exit_code: 101 }, (o) => o.stdout],
    ['run_command', { content: [{ type: 'text', text: noisy }], isError: true }, (o) => o.content[0].text],
    ['EXEC_COMMAND', noisy, (o) => o],
  ];
  for (const [toolName, resp, textOf] of cases) {
    const r = filterToolOutput({ toolName, toolInput: {}, vaultDir, toolResponse: resp });
    assert.equal(r.modified, true, toolName);
    const out = r.updatedToolOutput;
    if (typeof resp === 'string') assert.equal(typeof out, 'string', toolName);
    else assert.deepEqual(Object.keys(out), Object.keys(resp), toolName);
    const text = textOf(out);
    assert.match(text, /error\[E0308\]: mismatched types/, toolName);
    assert.match(text, /Process exited with code 101/, toolName);
    assert.match(text, /\.\.\. \[\d+ lines omitted\]/, toolName);
    assert.ok(text.includes(r.rawPath), toolName);
    assert.ok(r.bytesAfter < r.bytesBefore * 0.2, toolName);
  }
  const exec = filterToolOutput({ toolName: 'exec_command', toolInput: {}, vaultDir, toolResponse: { output: noisy, exit_code: 101, metadata: { duration_seconds: 3 } } });
  assert.equal(exec.updatedToolOutput.exit_code, 101);
  assert.deepEqual(exec.updatedToolOutput.metadata, { duration_seconds: 3 });
  const stdio = filterToolOutput({ toolName: 'shell_command', toolInput: {}, vaultDir, toolResponse: { stdout: noisy, stderr: 'warning: unused variable', exit_code: 101 } });
  assert.equal(stdio.updatedToolOutput.stderr, 'warning: unused variable');
  assert.equal(stdio.updatedToolOutput.exit_code, 101);
});

test('firewall: secrets are redacted in Codex and web summaries and their raw artifacts', (t) => {
  const vaultDir = tmp(t);
  const secret = 'sk-ant-api03-' + 'A1b2C3d4E5f6G7h8I9j0'.repeat(4);
  const body = Array.from({ length: 300 }, (_, i) => `line ${i} ANTHROPIC_API_KEY=${secret}`).join('\n');
  for (const [toolName, resp] of [['exec_command', { output: body }], ['web_fetch', body]]) {
    const r = filterToolOutput({ toolName, toolInput: {}, vaultDir, toolResponse: resp });
    assert.equal(r.modified, true);
    assert.ok(!JSON.stringify(r.updatedToolOutput).includes(secret), toolName);
    assert.ok(!fs.readFileSync(r.rawPath, 'utf8').includes(secret), toolName);
    assert.ok(r.redactedCount > 0, toolName);
  }
});

test('firewall: default threshold is 4 KB (4096 bytes skip, 4097 bytes trim); Read/Edit stay lossless', (t) => {
  const vaultDir = tmp(t);
  const exact = (n) => { const unit = 'plain build output line\n'; return unit.repeat(Math.ceil(n / unit.length)).slice(0, n); };
  const at = filterToolOutput({ toolName: 'Bash', toolInput: {}, vaultDir, toolResponse: { stdout: exact(4096), stderr: '', interrupted: false, isImage: false } });
  assert.deepEqual(at, { modified: false, bytesBefore: 4096, bytesAfter: 4096, estTokensSaved: 0, redactedCount: 0 });
  const over = filterToolOutput({ toolName: 'Bash', toolInput: {}, vaultDir, toolResponse: { stdout: exact(4097), stderr: '', interrupted: false, isImage: false } });
  assert.equal(over.modified, true);
  assert.equal(over.bytesBefore, 4097);
  assert.deepEqual(Object.keys(over.updatedToolOutput), ['stdout', 'stderr', 'interrupted', 'isImage']);
  assert.equal(filterToolOutput({ toolName: 'shell', toolInput: {}, vaultDir, toolResponse: exact(4096) }).modified, false);
  assert.equal(filterToolOutput({ toolName: 'shell', toolInput: {}, vaultDir, toolResponse: exact(4097) }).modified, true);
  for (const toolName of ['Read', 'Edit', 'Write', 'apply_patch', 'read_file']) {
    const big = { content: [{ type: 'text', text: exact(50000) }] };
    assert.equal(filterToolOutput({ toolName, toolInput: {}, vaultDir, toolResponse: big }).modified, false, toolName);
  }
});

test('installClaude writes the expanded PostToolUse matcher (Read for dedupe; never Edit/Write)', (t) => {
  const base = tmp(t, 'oc-install-');
  const d = (n) => { const p = path.join(base, n); fs.mkdirSync(p, { recursive: true }); return p; };
  const env = { ...process.env, ONECONTEXT_HOME: d('home'), ONECONTEXT_PROJECT_DIR: d('project'), ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1',
    ONECONTEXT_CLAUDE_DIR: d('claude'), ONECONTEXT_CODEX_DIR: d('codex'), ONECONTEXT_NO_EXTERNAL: '1' };
  delete env.CLAUDE_CONFIG_DIR;
  const r = spawnSync(process.execPath, [BIN, 'install', '--no-daemon', '--only', 'claude'], { env, cwd: env.ONECONTEXT_PROJECT_DIR, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  const settings = JSON.parse(fs.readFileSync(path.join(env.ONECONTEXT_CLAUDE_DIR, 'settings.json'), 'utf8'));
  const post = settings.hooks.PostToolUse.find((g) => g.hooks.some((h) => h.command.includes('post-tool-use.mjs')));
  assert.equal(post.matcher, 'Bash|Read|Grep|Glob|WebFetch|WebSearch|mcp__.*');
  const re = new RegExp('^(?:' + post.matcher + ')$');
  for (const tool of ['Bash', 'Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'mcp__x__y']) assert.ok(re.test(tool), tool);
  for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch']) assert.ok(!re.test(tool), tool);
  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin', 'hooks', 'hooks.json'), 'utf8'));
  assert.equal(plugin.hooks.PostToolUse[0].matcher, post.matcher);
});

// ------------------------------------------------------------------ savings against what the agents used
const SESSION_C = '11111111-2222-4333-8444-555555555555';
const SESSION_X = '01a26b02-92a5-73c2-a22c-a60948b0ed11';
const T0 = Date.parse('2026-12-10T10:00:00.000Z');
const M = 60e3;
const assistant = (id, ts) => ({ type: 'assistant', timestamp: iso(ts), requestId: 'req_' + id, message: { model: 'claude-opus-5-5', id, type: 'message', role: 'assistant', usage: { input_tokens: 5, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, output_tokens: 20 } } });
const tok = (input, output) => ({ input_tokens: input, cached_input_tokens: 0, output_tokens: output, total_tokens: input + output });
const tc = (ts, total) => ({ timestamp: iso(ts), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total } } });
function logs(base) {
  const proj = path.join(base, '.claude', 'projects', '-Users-me-repo');
  // Claude session: calls at +1..+8 min; msg_3 streamed twice (one call); context compacted at +6.5 min.
  write(path.join(proj, SESSION_C + '.jsonl'), [
    ...[1, 2, 3, 4, 5, 6].map((n) => assistant('msg_' + n, T0 + n * M)),
    assistant('msg_3', T0 + 3 * M),
    { type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', timestamp: iso(T0 + 6.5 * M) },
    { type: 'user', message: { role: 'user', content: 'mentions "compact_boundary" in text only' }, timestamp: iso(T0 + 6.6 * M) },
    assistant('msg_7', T0 + 7 * M), assistant('msg_8', T0 + 8 * M),
  ]);
  // A subagent has a context of its own: its calls never re-read the parent's, nor the other way round.
  write(path.join(proj, SESSION_C, 'subagents', 'agent-a.jsonl'), [assistant('msg_sub', T0 + 5.5 * M)]);
  write(path.join(proj, SESSION_C, 'subagents', 'workflows', 'wf_1', 'agent-b.jsonl'), [20, 21, 22].map((n) => assistant('msg_wf' + n, T0 + n * M)));
  // Codex rollout: 4 real calls at +10..+13 min plus one duplicate snapshot.
  write(path.join(base, '.codex', 'sessions', '2026', '12', '10', `rollout-2026-12-10T10-00-00-${SESSION_X}.jsonl`), [
    { timestamp: iso(T0), type: 'session_meta', payload: { session_id: SESSION_X, id: SESSION_X } },
    { timestamp: iso(T0), type: 'turn_context', payload: { model: 'gpt-6.2-astra' } },
    tc(T0 + 10 * M, tok(100, 10)), tc(T0 + 10 * M, tok(100, 10)), tc(T0 + 11 * M, tok(250, 20)), tc(T0 + 12 * M, tok(400, 30)), tc(T0 + 13 * M, tok(600, 40)),
  ]);
  return { claude: [path.join(base, '.claude', 'projects')], codex: [path.join(base, '.codex', 'sessions')] };
}

test('getSessionCallTimestamps reads real call times per Claude / Codex session id from the usage cache', async (t) => {
  const base = tmp(t), homeDir = path.join(base, 'oc');
  const sources = logs(base);
  invalidateUsageCache();
  const map = await getSessionCallTimestamps({ homeDir, sources });
  assert.deepEqual(map.get(SESSION_C), [1, 2, 3, 4, 5, 6, 7, 8].map((n) => T0 + n * M));
  assert.deepEqual(map.get(SESSION_X), [10, 11, 12, 13].map((n) => T0 + n * M));
  assert.deepEqual(map.get(SESSION_C + '/a'), [T0 + 5.5 * M]);
  assert.deepEqual(map.get(SESSION_C + '/b'), [20, 21, 22].map((n) => T0 + n * M), 'a workflow subagent, one folder deeper');
  assert.equal(map.size, 4);
  const cuts = await getSessionCompactions({ homeDir, sources, sessionIds: [SESSION_C, SESSION_X] });
  assert.deepEqual(cuts.get(SESSION_C), [T0 + 6.5 * M]);
  assert.equal(cuts.has(SESSION_X), false);
});

test('a trimmed output counts once for every later call of its own conversation, up to the compaction', async (t) => {
  const base = tmp(t), homeDir = path.join(base, 'oc'), sources = logs(base);
  invalidateUsageCache();
  const calls = await getSessionCallTimestamps({ homeDir, sources }), cuts = await getSessionCompactions({ homeDir, sources });
  const all = [T0, T0 + 60 * M], at = (min, tokens, sessionId, agentId = null) => ({ ts: iso(T0 + min * M), tokens, sessionId, agentId });
  const one = (e, edges = all) => tokensPerCall([e], edges, calls, cuts);
  assert.deepEqual(one(at(2.5, 1000, SESSION_C)), [4000], 'calls 3..6, then the context was compacted');
  assert.deepEqual(tokensPerCall([at(2.5, 1000, SESSION_C)], all, calls), [6000], 'without a compaction: 3..8');
  assert.deepEqual(one(at(6.5, 1000, SESSION_C)), [2000], 'after it: 7 and 8');
  assert.deepEqual(one(at(10.5, 50, SESSION_X)), [150], 'Codex: 11, 12, 13');
  assert.deepEqual(one(at(30, 1000, SESSION_C)), [0], 'no later call read it');
  assert.deepEqual(one(at(2, 777, 'not-a-logged-session')), [777], 'no log: read at least once');
  assert.deepEqual(one(at(2, 23, null)), [23]);
  // Only the calls inside each window, also for an output from before it: that is what the use in the window covers too.
  assert.deepEqual(one(at(2.5, 1000, SESSION_C), [T0, T0 + 4 * M, T0 + 5 * M, T0 + 60 * M]), [1000, 1000, 2000]);
  assert.deepEqual(one(at(2.5, 1000, SESSION_C), [T0 + 5 * M, T0 + 60 * M]), [2000]);
  // A subagent's output is in the subagent's calls, not in its parent's.
  assert.deepEqual(one(at(20.5, 10, SESSION_C, 'b')), [20]);
  assert.deepEqual(one(at(1.5, 10, SESSION_C, null)), [50], 'the main chat: 2..6');
  // Events from before 0.4.60 do not name the agent: the conversation with calls right around it made it.
  const old = (min) => ({ ts: iso(T0 + min * M), tokens: 10, sessionId: SESSION_C });
  assert.deepEqual(one(old(20.5)), [20], 'calls at 20 and 21 are the subagent\'s');
  assert.deepEqual(one(old(1.5)), [50], 'calls at 1 and 2 are the main chat\'s');
});

test('measureSavings: use and savings of the same calls, per range, per day and per project', async (t) => {
  const base = tmp(t), homeDir = path.join(base, 'oc'), sources = logs(base), now = T0 + 60 * M;
  invalidateUsageCache();
  const trimmed = [{ ts: iso(T0 + 2.5 * M), tokens: 1000, sessionId: SESSION_C, agentId: null }], recalled = [{ ts: iso(T0 + 0.5 * M), tokens: 100, sessionId: SESSION_C, agentId: null }];
  const claude = 12 * 1025, codex = 640; // 12 calls of 5 + 1000 + 20 tokens; Codex counts up to 640
  const s = await measureSavings({ trimmed, recalled, first: T0, homeDir, sources, now });
  assert.deepEqual({ ...s, days: undefined }, { used: claude + codex, trimmed: 4000, recalled: 600, days: undefined });
  assert.deepEqual(s.days, { [dayKey(T0)]: [claude + codex, 4000, 600] });
  const late = await measureSavings({ trimmed, recalled, first: T0, since: T0 + 4.5 * M, homeDir, sources, now });
  assert.deepEqual([late.used, late.trimmed, late.recalled], [claude - 4 * 1025 + codex, 2000, 200], 'calls 5 and 6');
  assert.equal((await measureSavings({ first: T0 + 9 * M, homeDir, sources, now })).used, 3 * 1025 + codex, 'use from before OneContext is not its base');
  const project = new Set([SESSION_C]);
  assert.equal((await measureSavings({ trimmed, recalled, first: T0, sessionIds: project, homeDir, sources, now })).used, claude, 'its subagents included');
  const u = await getUsage({ homeDir, sources, sessionIds: project });
  assert.deepEqual([u.byAgent.map((a) => a.agent), u.totals.totalTokens], [['claude'], claude]);
  assert.ok(JSON.parse(fs.readFileSync(path.join(homeDir, 'usage-cache.json'), 'utf8')).files, 'the log cache is written');
});

for (const forceFallback of [false, true]) test('savings are a share of everything the agents used, not of the trimmed output, fallback=' + forceFallback, async (t) => {
  const base = tmp(t), homeDir = path.join(base, 'oc'), sources = logs(base), now = T0 + 60 * M;
  invalidateUsageCache();
  const db = openIndexDb(':memory:', { forceFallback });
  t.after(() => db.close());
  assert.equal((await savingsFor(db, { homeDir, sources, now })).use, undefined, 'nothing recorded yet');
  recordTelemetry(db, { type: 'context_injected', ts: iso(T0), bytesOut: 400, detail: { sessionId: SESSION_C, agentId: null } });
  recordTelemetry(db, { type: 'firewall', ts: iso(T0 + 2.5 * M), bytesIn: 5000, bytesOut: 1000, estTokensSaved: 1000, detail: { tool: 'Bash', sessionId: SESSION_C } });
  recordTelemetry(db, { type: 'firewall', ts: iso(T0 + 4 * M), bytesIn: 9000, bytesOut: 1000, estTokensSaved: 2000, detail: { tool: 'Grep', sessionId: SESSION_C, agentId: null } });
  assert.deepEqual(getContextEvents(db), {
    recalled: [{ ts: iso(T0), tokens: 100, sessionId: SESSION_C, agentId: null }],
    trimmed: [{ ts: iso(T0 + 2.5 * M), tokens: 1000, sessionId: SESSION_C, agentId: undefined }, { ts: iso(T0 + 4 * M), tokens: 2000, sessionId: SESSION_C, agentId: null }],
  });
  const once = getSavings(db);
  assert.deepEqual([once.net, once.withoutOneContext, once.percentSaved], [2900, 3500, 82.9], 'recorded alone: a share of the trimmed output');
  const s = await savingsFor(db, { homeDir, sources, now }), used = 12 * 1025 + 640;
  assert.equal(s.saved.tokens, 3000, 'what was cut, once');
  assert.deepEqual([s.savedByFirewall, s.use.recalled, s.net], [1000 * 4 + 2000 * 2, 600, 7400]);
  assert.deepEqual([s.withOneContext, s.withoutOneContext], [used, used + 7400], 'used + saved = without OneContext');
  assert.equal(s.percentSaved, Math.round((7400 / (used + 7400)) * 1000) / 10);
  assert.equal(s.use.since, iso(T0), 'all time starts with OneContext');
  const text = formatSavings(s);
  assert.match(text, /Saved: 3\.0k tokens trimmed from 2 large tool outputs \(3\.5k → 500; full output kept locally\)\. Left out of every later call: 8\.0k\./);
  assert.match(text, /Net saved: 7\.4k tokens, 36\.4% of the 20k your agents would have used without OneContext\. They used 13k since 2026-12-10, when OneContext started\./);
  noDashes(text);
  // Claude Code deletes chats after 30 days. The all-time total must not shrink with them.
  assert.deepEqual(readDays(homeDir), { [dayKey(T0)]: [used, 8000, 600] });
  fs.rmSync(sources.claude[0], { recursive: true });
  invalidateUsageCache();
  const later = await savingsFor(db, { homeDir, sources, now });
  assert.deepEqual([later.net, later.withOneContext, later.percentSaved], [s.net, s.withOneContext, s.percentSaved]);
});

test('getUsage byAgent carries firewallSupported / firewallNote per host', async (t) => {
  const base = tmp(t), homeDir = path.join(base, 'oc');
  const sources = logs(base);
  const logsDir = path.join(base, '.t3', 'userdata', 'providers', 'antigravity', 'abc', 'antigravity-acp', 'brain', 'conv-1', '.system_generated', 'logs');
  write(path.join(logsDir, 'transcript.jsonl'), [{ step_index: 2, created_at: iso(T0), model: 'gemini-4-neon-xhigh', input_tokens: 100, cache_read_tokens: 0, output_tokens: 10 }]);
  invalidateUsageCache();
  const u = await getUsage({ homeDir, sources: { ...sources, antigravity: [path.join(base, '.t3', 'userdata', 'providers', 'antigravity')] } });
  const by = Object.fromEntries(u.byAgent.map((a) => [a.agent, [a.firewallSupported, a.firewallNote]]));
  assert.deepEqual(by.claude, [true, 'Hooks + Token Firewall active']);
  assert.deepEqual(by.codex, [true, 'Hooks + Token Firewall (trust once in /hooks)']);
  assert.deepEqual(by.antigravity, [false, 'No host PostToolUse hooks (MCP recall only)']);
  for (const a of u.byAgent) noDashes(a.firewallNote);
});
