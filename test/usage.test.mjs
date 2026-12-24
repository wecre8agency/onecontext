import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getUsage, invalidateUsageCache, recordPlatformUsage, deletePlatformUsage, listPlatformUsage, usageRangeSince, formatUsage } from '../src/core/usage.mjs';
import { startDaemonServer } from '../src/daemon/server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = (() => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime(); })(); // local noon today: "today" is unambiguous
const H = 3600e3, D = 864e5;
const iso = (t) => new Date(t).toISOString();

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(file, lines) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
}
const claudeLine = (id, model, usage, ts, extra = {}) => ({ parentUuid: 'p', isSidechain: false, message: { model, id, type: 'message', role: 'assistant', content: [{ type: 'text', text: 'hi "usage":{ not real' }], stop_reason: null, usage }, requestId: 'req_' + id, type: 'assistant', uuid: 'u-' + Math.random(), timestamp: iso(ts), ...extra });
const u = (input, cacheRead, cacheWrite, output) => ({ input_tokens: input, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead, output_tokens: output, service_tier: 'standard' });
const agent = (res, id) => res.byAgent.find((a) => a.agent === id);
const sum = (a) => a.uncachedInput + a.cacheRead + a.cacheWrite + a.output;

function claudeFixture(base) {
  const proj = path.join(base, '.claude', 'projects', '-Users-me-repo');
  write(path.join(proj, 'sessA.jsonl'), [
    { type: 'user', message: { role: 'user', content: 'go' }, timestamp: iso(NOW - H) },
    // One assistant turn streamed as three lines with the same message.id: counted once, final output kept.
    claudeLine('msg_1', 'claude-opus-5-5', u(10, 1000, 200, 5), NOW - H),
    claudeLine('msg_1', 'claude-opus-5-5', u(10, 1000, 200, 40), NOW - H),
    claudeLine('msg_1', 'claude-opus-5-5', u(10, 1000, 200, 120), NOW - H),
    claudeLine('msg_2', 'claude-fable-5-2', u(3, 500, 0, 30), NOW - 2 * H),
    // Tool results can carry a subagent's own usage: never an assistant call of this session.
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] }, toolUseResult: { totalTokens: 999, usage: u(1, 1, 1, 1) }, timestamp: iso(NOW - H) },
    claudeLine('msg_syn', '<synthetic>', u(0, 0, 0, 0), NOW - H),
    // Different key order goes through the full-JSON fallback.
    JSON.stringify({ type: 'assistant', timestamp: iso(NOW - H), message: { role: 'assistant', usage: u(7, 0, 0, 3), model: 'claude-sonnet-5-5', id: 'msg_5' } }),
    'not json {"usage":{',
  ]);
  // A fork/resume copies msg_1 into a new session file: still one call.
  write(path.join(proj, 'sessB.jsonl'), [claudeLine('msg_1', 'claude-opus-5-5', u(10, 1000, 200, 120), NOW - H), claudeLine('msg_3', 'claude-opus-5-5', u(1, 100, 0, 9), NOW - 3 * D)]);
  // Subagents (even nested under workflows/) belong to their parent session.
  write(path.join(proj, 'sessA', 'subagents', 'workflows', 'wf_1', 'agent-x.jsonl'), [claudeLine('msg_4', 'claude-sonnet-5-5', u(2, 50, 10, 8), NOW - 20 * D)]);
  write(path.join(proj, 'sessA', 'tool-results', 'big.jsonl'), [claudeLine('msg_tr', 'claude-opus-5-5', u(1e6, 0, 0, 1), NOW)]);
  return path.join(base, '.claude', 'projects');
}

const tok = (input, cached, write, output) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: write, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output });
const tc = (ts, total, last) => ({ timestamp: iso(ts), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last, model_context_window: 258400 }, rate_limits: {} } });
function codexFixture(base) {
  const dir = path.join(base, '.codex', 'sessions', '2026', '12', '17');
  write(path.join(dir, 'rollout-a.jsonl'), [
    { timestamp: iso(NOW - 2 * H), type: 'session_meta', payload: { id: 's1', cwd: '/x' } },
    { timestamp: iso(NOW - 2 * H), type: 'turn_context', payload: { cwd: '/x', model: 'gpt-6.2-astra', effort: 'high' } },
    tc(NOW - 2 * H, tok(1000, 800, 0, 50), tok(1000, 800, 0, 50)),
    tc(NOW - 2 * H, tok(1000, 800, 0, 50), tok(1000, 800, 0, 50)), // duplicate snapshot
    tc(NOW - 2 * H, tok(2500, 2000, 0, 120), tok(1500, 1200, 0, 70)),
    { timestamp: iso(NOW - H), type: 'turn_context', payload: { turn_context: { model: 'gpt-5.6-luna' } } },
    tc(NOW - H, tok(4000, 3000, 100, 200), tok(1500, 1000, 100, 80)),
    { timestamp: iso(NOW - H), type: 'event_msg', payload: { type: 'token_count', info: null } },
  ]);
  // No total_token_usage at all: last_token_usage is the per-turn amount.
  write(path.join(dir, 'rollout-b.jsonl'), [tc(NOW - 10 * D, undefined, tok(300, 100, 0, 20))]);
  return path.join(base, '.codex', 'sessions');
}

function antigravityFixture(base) {
  const root = path.join(base, '.t3', 'userdata', 'providers', 'antigravity');
  const logs = path.join(root, 'abc123', 'antigravity-acp', 'brain', 'conv-1', '.system_generated', 'logs');
  const steps = [
    { step_index: 1, source: 'USER', type: 'USER_INPUT', created_at: iso(NOW - H), content: 'hi' },
    { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: iso(NOW - H), model: 'gemini-4-neon-xhigh', input_tokens: 37891, cache_read_tokens: 0, output_tokens: 1633 },
    { step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: iso(NOW - H), model: 'gemini-4-neon-xhigh', input_tokens: 4000, cache_read_tokens: 37000, output_tokens: 100 },
    { step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: iso(NOW - H), model: 'gemini-4-neon-xhigh', input_tokens: 4364, cache_read_tokens: 39351, output_tokens: 4715 },
    { step_index: 7, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: iso(NOW - 40 * D), input_tokens: 10, output_tokens: 1 },
  ];
  write(path.join(logs, 'transcript.jsonl'), steps);
  write(path.join(logs, 'transcript_full.jsonl'), steps); // same steps again: must be ignored
  return root;
}

function bestEffortFixture(base) {
  write(path.join(base, '.local', 'share', 'opencode', 'storage', 'message', 'ses_1', 'msg_1.json'), [{ id: 'msg_1', role: 'assistant', modelID: 'kimi-k3', time: { created: NOW - H }, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 300, write: 0 } } }]);
  write(path.join(base, '.local', 'share', 'opencode', 'storage', 'part', 'msg_1', 'p.json'), [{ type: 'step-finish', tokens: { input: 100, output: 20 } }]); // parts repeat the message
  write(path.join(base, '.local', 'share', 'opencode', 'storage', 'session', 'x.json'), [{ id: 'ses_1', title: 'no tokens here' }]);
  write(path.join(base, '.gemini', 'tmp', 'h1', 'chats', 'session-1.json'), [{ sessionId: 's', messages: [{ id: 'g1', type: 'user', content: 'q' }, { id: 'g2', type: 'gemini', model: 'gemini-3-pro', timestamp: iso(NOW - H), tokens: { input: 500, output: 30, cached: 400, thoughts: 10, tool: 0, total: 940 } }] }]);
  write(path.join(base, '.gemini', 'tmp', 'h1', 'broken.json'), ['{not json']);
}

function fullFixture(base) {
  claudeFixture(base); codexFixture(base); antigravityFixture(base); bestEffortFixture(base);
  return base;
}
const sourcesFor = (base) => ({
  claude: [path.join(base, '.claude', 'projects')], codex: [path.join(base, '.codex', 'sessions')],
  antigravity: [path.join(base, '.t3', 'userdata', 'providers', 'antigravity'), path.join(base, '.gemini', 'antigravity')],
  opencode: [path.join(base, '.local', 'share', 'opencode')], gemini: [path.join(base, '.gemini', 'tmp')],
});

test('Claude Code: streamed chunks and forked sessions count each message.id exactly once', async (t) => {
  const base = tmp(t);
  const projects = claudeFixture(base);
  const res = await getUsage({ homeDir: path.join(base, 'home'), sources: { claude: [projects] }, now: NOW });
  const c = agent(res, 'claude');
  assert.equal(c.label, 'Claude Code');
  assert.equal(c.calls, 5, 'msg_1, msg_2, msg_3, msg_4, msg_5');
  assert.equal(c.sessions, 2, 'subagents roll up into their parent session');
  const opus = c.models.find((m) => m.model === 'claude-opus-5-5');
  assert.deepEqual({ ...opus }, { model: 'claude-opus-5-5', totalTokens: 1330 + 110, uncachedInput: 11, cacheRead: 1100, cacheWrite: 200, output: 129, calls: 2 });
  assert.equal(c.totalTokens, 1330 + 110 + 533 + 70 + 10);
  assert.equal(c.totalTokens, sum(c));
  assert.ok(!c.models.some((m) => m.model === '<synthetic>'));
  assert.deepEqual(res.totals, { totalTokens: c.totalTokens, uncachedInput: c.uncachedInput, cacheRead: c.cacheRead, cacheWrite: c.cacheWrite, output: c.output, calls: 5, sessions: 2 });
});

test('Codex: per-call deltas from cumulative totals, cached input split out, duplicates skipped', async (t) => {
  const base = tmp(t);
  const res = await getUsage({ homeDir: path.join(base, 'home'), sources: { codex: [codexFixture(base)] }, now: NOW });
  const c = agent(res, 'codex');
  assert.equal(c.calls, 4);
  const astra = c.models.find((m) => m.model === 'gpt-6.2-astra');
  // 1050 + 1570: equals the session's cumulative total_tokens at that point (2620), never 1050+1050+2620.
  assert.deepEqual({ ...astra }, { model: 'gpt-6.2-astra', totalTokens: 2620, uncachedInput: 500, cacheRead: 2000, cacheWrite: 0, output: 120, calls: 2 });
  const luna = c.models.find((m) => m.model === 'gpt-5.6-luna');
  assert.deepEqual({ ...luna }, { model: 'gpt-5.6-luna', totalTokens: 1680, uncachedInput: 500, cacheRead: 1000, cacheWrite: 100, output: 80, calls: 1 });
  assert.equal(astra.totalTokens + luna.totalTokens - luna.cacheWrite, 4200, 'matches the final cumulative total_tokens');
  const fallback = c.models.find((m) => m.model === 'codex');
  assert.deepEqual({ ...fallback }, { model: 'codex', totalTokens: 320, uncachedInput: 200, cacheRead: 100, cacheWrite: 0, output: 20, calls: 1 });
  assert.equal(c.sessions, 2);
});

test('Antigravity: transcript.jsonl steps (gemini-4-neon-xhigh), last line per step_index, transcript_full.jsonl ignored', async (t) => {
  const base = tmp(t);
  const res = await getUsage({ homeDir: path.join(base, 'home'), sources: { antigravity: [antigravityFixture(base), path.join(base, 'missing')] }, now: NOW });
  const a = agent(res, 'antigravity');
  assert.equal(a.label, 'Antigravity');
  assert.equal(a.calls, 3);
  assert.equal(a.sessions, 1);
  const neon = a.models.find((m) => m.model === 'gemini-4-neon-xhigh');
  assert.deepEqual({ ...neon }, { model: 'gemini-4-neon-xhigh', totalTokens: 37891 + 1633 + 4364 + 39351 + 4715, uncachedInput: 37891 + 4364, cacheRead: 39351, cacheWrite: 0, output: 1633 + 4715, calls: 2 });
  assert.equal(a.models.find((m) => m.model === 'antigravity').totalTokens, 11);
});

test('OpenCode and Gemini CLI are best effort: explicit token fields only, broken files ignored', async (t) => {
  const base = tmp(t);
  bestEffortFixture(base);
  const res = await getUsage({ homeDir: path.join(base, 'home'), sources: sourcesFor(base), now: NOW });
  assert.deepEqual(res.byAgent.map((a) => [a.agent, a.totalTokens, a.calls]).sort(), [['gemini', 540, 1], ['opencode', 425, 1]]);
  assert.equal(agent(res, 'gemini').cacheRead, 400);
  assert.equal(agent(res, 'opencode').label, 'OpenCode');
});

test('range filter: today, 7d, 30d and all', async (t) => {
  const base = tmp(t);
  fullFixture(base);
  const home = path.join(base, 'home');
  const calls = {};
  for (const range of ['today', '7d', '30d', 'all', 'bogus']) {
    const r = await getUsage({ range, homeDir: home, sources: sourcesFor(base), now: NOW });
    calls[range] = r.totals.calls;
    assert.equal(r.since, range === 'all' || range === 'bogus' ? null : iso(usageRangeSince(range, NOW)));
    assert.equal(r.range, range === 'bogus' ? 'all' : range);
  }
  // today: claude 3 (msg_1, msg_2, msg_5) + codex 3 + antigravity 2 + opencode 1 + gemini 1
  assert.deepEqual(calls, { today: 10, '7d': 11, '30d': 13, all: 14, bogus: 14 });
  assert.equal(new Date(usageRangeSince('today', NOW)).getHours(), 0);
});

test('incremental cache: unchanged files are not re-read, appends are parsed, deletes dropped, force rescans', async (t) => {
  const base = tmp(t);
  const home = path.join(base, 'home');
  const sources = { claude: [claudeFixture(base)] };
  const file = path.join(sources.claude[0], '-Users-me-repo', 'sessB.jsonl');
  const run = (opts = {}) => getUsage({ homeDir: home, sources, now: NOW, ...opts });
  fs.utimesSync(file, NOW / 1000, NOW / 1000); // whole-second mtime, so it can be restored exactly
  const first = await run();
  assert.ok(fs.existsSync(path.join(home, 'usage-cache.json')));
  const cache = JSON.parse(fs.readFileSync(path.join(home, 'usage-cache.json'), 'utf8'));
  assert.equal(cache.files[file].size, fs.statSync(file).size);
  assert.ok(Array.isArray(cache.files[file].records));
  // Same size and mtime: a cache hit, even from the disk cache in a fresh process.
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"output_tokens":9', '"output_tokens":8'));
  fs.utimesSync(file, NOW / 1000, NOW / 1000);
  invalidateUsageCache(home);
  assert.equal((await run()).totals.totalTokens, first.totals.totalTokens, 'served from cache');
  assert.equal((await run({ force: true })).totals.totalTokens, first.totals.totalTokens - 1, 'force rescans');
  // Append: only the new bytes are read, carried dedupe state still applies.
  fs.appendFileSync(file, JSON.stringify(claudeLine('msg_1', 'claude-opus-5-5', u(10, 1000, 200, 120), NOW - H)) + '\n' + JSON.stringify(claudeLine('msg_9', 'claude-opus-5-5', u(1, 0, 0, 1), NOW)) + '\n');
  const appended = await run();
  assert.equal(appended.totals.calls, first.totals.calls + 1);
  assert.equal(appended.totals.totalTokens, first.totals.totalTokens - 1 + 2);
  // A rewritten (shorter) file is parsed from scratch; a deleted file disappears.
  write(file, [claudeLine('msg_3', 'claude-opus-5-5', u(1, 100, 0, 9), NOW - 3 * D)]);
  assert.equal((await run()).totals.calls, first.totals.calls);
  fs.rmSync(file);
  const gone = await run();
  assert.equal(gone.totals.calls, first.totals.calls - 1);
  invalidateUsageCache(home);
  assert.equal((await run()).totals.calls, gone.totals.calls);
  const warm = performance.now();
  await run();
  assert.ok(performance.now() - warm < 200, 'warm read is fast');
});

test('web platform credits: drops become usage, reported counters are not double counted, input is sanitised', (t) => {
  const home = path.join(tmp(t), 'home');
  const rec = (p, at) => recordPlatformUsage(p, { homeDir: home, now: at });
  const first = rec({ platform: 'Higgsfield', domain: 'https://www.higgsfield.ai/pricing?x=1', creditsRemaining: '1,000', creditsTotal: 3000, plan: 'Creator plan with a very long name that keeps going on', note: 'key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123 seen' }, NOW - 40 * D);
  assert.equal(first.id, 'higgsfield');
  assert.equal(first.domain, 'higgsfield.ai');
  assert.equal(first.creditsRemaining, 1000);
  assert.equal(first.creditsUsedInRange, 0);
  assert.ok(first.plan.length <= 40 && first.plan.startsWith('Creator plan'));
  assert.ok(!first.note.includes('sk-ant-api03'), 'note is redacted');
  rec({ platform: 'Higgsfield', domain: 'higgsfield.ai', creditsRemaining: 900, creditsTotal: 3000 }, NOW - 10 * D); // used 100
  rec({ platform: 'Higgsfield', domain: 'higgsfield.ai', creditsRemaining: 900, creditsTotal: 3000 }, NOW - 9 * D); // unchanged
  rec({ platform: 'Higgsfield', domain: 'higgsfield.ai', creditsRemaining: 2900, creditsTotal: 3000 }, NOW - 5 * D); // top-up: not usage
  rec({ platform: 'Higgsfield', domain: 'higgsfield.ai', creditsRemaining: 2650, creditsTotal: 3000 }, NOW - 2 * H); // used 250
  rec({ platform: 'Higgsfield', domain: 'higgsfield.ai', creditsRemaining: 500, creditsTotal: 500 }, NOW - H); // plan change: not usage
  const used = (range) => listPlatformUsage({ range, homeDir: home, now: NOW }).find((p) => p.id === 'higgsfield').creditsUsedInRange;
  assert.deepEqual(['today', '7d', '30d', 'all'].map(used), [250, 250, 350, 350]);

  rec({ platform: 'Morphic', domain: 'studio.morphic.com', creditsUsed: 420, creditsRemaining: 580, creditsUnit: 'credits' }, NOW - 3 * H); // baseline
  rec({ platform: 'Morphic', domain: 'studio.morphic.com', creditsRemaining: 530 }, NOW - 2 * H); // drop 50
  const m = rec({ platform: 'Morphic', domain: 'studio.morphic.com', creditsUsed: 480, creditsRemaining: 520 }, NOW - H); // counter +60, 50 already seen
  assert.equal(m.creditsUsedInRange, 60);
  assert.equal(m.creditsUsedReported, 480);
  rec({ platform: 'Morphic', domain: 'studio.morphic.com', creditsUsed: 15 }, NOW); // new billing period
  assert.equal(listPlatformUsage({ homeDir: home, now: NOW }).find((p) => p.id === 'morphic').creditsUsedInRange, 75);

  for (const bad of [{}, { platform: '' }, { platform: 'x'.repeat(61) }, { platform: 'A', creditsRemaining: -1 }, { platform: 'A', creditsTotal: 'lots' }, { platform: 'A', creditsRemaining: Infinity }, { platform: 'A', domain: 'evil<script>.com' }, []]) {
    assert.throws(() => recordPlatformUsage(bad, { homeDir: home }), (e) => e.status === 400, JSON.stringify(bad));
  }
  // Bounded history keeps the all-time total exact.
  for (let i = 0; i < 260; i++) rec({ platform: 'Bounded', creditsRemaining: i % 2 ? 90 : 100 }, NOW - (300 - i) * 60e3);
  const store = JSON.parse(fs.readFileSync(path.join(home, 'platform-usage.json'), 'utf8'));
  assert.equal(store.platforms.bounded.snapshots.length, 200);
  assert.equal(listPlatformUsage({ homeDir: home, now: NOW }).find((p) => p.id === 'bounded').creditsUsedInRange, 1300);
  assert.equal(deletePlatformUsage('bounded', { homeDir: home }), true);
  assert.equal(deletePlatformUsage('bounded', { homeDir: home }), false);
  assert.throws(() => deletePlatformUsage('../x', { homeDir: home }), (e) => e.status === 400);
  const text = formatUsage({ range: 'all', totals: { totalTokens: 0, uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0, sessions: 0 }, byAgent: [], byModel: [], platforms: listPlatformUsage({ homeDir: home }) });
  assert.match(text, /Higgsfield \(higgsfield\.ai\)/);
  assert.doesNotMatch(text, /[–—]/);
});

function usageEnv(base) {
  const env = { ...process.env, ONECONTEXT_HOME: path.join(base, 'home'), ONECONTEXT_USAGE_HOME: base, ONECONTEXT_DB_SYNC: '0', ONECONTEXT_CLOUD_SYNC: '0', ONECONTEXT_PROJECT_DIR: path.join(base, 'repo') };
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'ONECONTEXT_CLAUDE_DIR', 'ONECONTEXT_CODEX_DIR', 'ONECONTEXT_GEMINI_DIR']) delete env[k];
  fs.mkdirSync(env.ONECONTEXT_PROJECT_DIR, { recursive: true });
  return env;
}

test('daemon: /api/usage, chrome-extension CORS allowed, web origins refused, health unchanged', async (t) => {
  const base = fullFixture(tmp(t));
  const old = process.env;
  process.env = usageEnv(base);
  let daemon;
  try {
    daemon = await startDaemonServer({ port: 0, projectDir: process.env.ONECONTEXT_PROJECT_DIR });
    const ext = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
    const call = (method, route, { origin, body } = {}) => fetch(daemon.url + route, { method, headers: { ...(origin ? { origin } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const pre = await call('OPTIONS', '/api/usage/platform', { origin: ext });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), ext);
    assert.equal(pre.headers.get('access-control-allow-methods'), 'POST, DELETE, OPTIONS');
    assert.equal(pre.headers.get('access-control-allow-headers'), 'Content-Type');
    assert.equal((await call('OPTIONS', '/api/usage/platform', { origin: 'http://localhost:5173' })).status, 204);
    for (const origin of ['https://evil.example', 'http://127.0.0.1.evil.example', 'chrome-extension://bad/../x', 'null']) {
      assert.equal((await call('OPTIONS', '/api/usage/platform', { origin })).status, 403, origin);
      const r = await call('POST', '/api/usage/platform', { origin, body: { platform: 'Evil', creditsRemaining: 1 } });
      assert.equal(r.status, 403, origin);
      assert.equal(r.headers.get('access-control-allow-origin'), null);
    }
    assert.equal((await call('DELETE', '/api/usage/platform?id=higgsfield', { origin: 'https://evil.example' })).status, 403);
    const saved = await call('POST', '/api/usage/platform', { origin: ext, body: { platform: 'Higgsfield', domain: 'higgsfield.ai', creditsRemaining: 1200, creditsTotal: 3000, plan: 'Pro' } });
    assert.equal(saved.status, 200);
    assert.equal(saved.headers.get('access-control-allow-origin'), ext);
    const body = await saved.json();
    assert.equal(body.ok, true);
    assert.equal(body.platform.id, 'higgsfield');
    assert.equal((await call('POST', '/api/usage/platform', { body: { platform: 'Morphic', creditsRemaining: 10 } })).status, 200, 'no Origin: CLI or curl');
    assert.equal((await call('POST', '/api/usage/platform', { origin: ext, body: { platform: '' } })).status, 400);
    const usage = await (await call('GET', '/api/usage?range=30d')).json();
    assert.equal(usage.ok, true);
    assert.equal(usage.range, '30d');
    assert.ok(usage.byAgent.some((a) => a.agent === 'claude') && usage.byAgent.some((a) => a.agent === 'codex') && usage.byAgent.some((a) => a.agent === 'antigravity'));
    assert.deepEqual(usage.platforms.map((p) => p.id).sort(), ['higgsfield', 'morphic']);
    for (const k of ['since', 'updatedAt', 'totals', 'byModel']) assert.ok(k in usage, k);
    assert.equal((await call('GET', '/api/usage', { origin: 'https://evil.example' })).status, 403);
    const removed = await call('DELETE', '/api/usage/platform?id=morphic', { origin: ext });
    assert.deepEqual(await removed.json(), { ok: true, removed: true });
    const refresh = await (await call('POST', '/api/refresh', { body: {} })).json();
    assert.equal(refresh.ok, true);
    assert.deepEqual(await (await call('GET', '/api/health')).json(), { ok: true, localOnly: true, host: '127.0.0.1', port: daemon.port, pid: process.pid, version: '0.4.54' });
  } finally {
    await daemon?.close();
    process.env = old;
  }
});

test('CLI: onecontext usage --json and the text summary', (t) => {
  const base = fullFixture(tmp(t));
  const env = usageEnv(base);
  const cli = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'onecontext.mjs'), ...args], { env, cwd: base, encoding: 'utf8' });
  const j = cli('usage', '--json', '--range', 'all');
  assert.equal(j.status, 0, j.stderr);
  const res = JSON.parse(j.stdout);
  assert.equal(res.ok, true);
  assert.equal(res.range, 'all');
  assert.equal(res.totals.calls, 14);
  assert.deepEqual(res.byAgent.map((a) => a.agent).sort(), ['antigravity', 'claude', 'codex', 'gemini', 'opencode']);
  assert.ok(fs.existsSync(path.join(env.ONECONTEXT_HOME, 'usage-cache.json')));
  const txt = cli('usage', '--range', '7d');
  assert.equal(txt.status, 0, txt.stderr);
  assert.match(txt.stdout, /OneContext usage, last 7 days/);
  assert.match(txt.stdout, /Claude Code/);
  assert.match(txt.stdout, /gemini-4-neon-xhigh/);
  assert.doesNotMatch(txt.stdout, /[–—]/);
  assert.match(cli('help', '--all').stdout, /usage \[--range today\|7d\|30d\|all\]/);
});
