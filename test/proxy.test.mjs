import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-proxy-'));
const SECRET_KEY = 'sk-ant-api03-PROXYSECRETKEY-0123456789';
const SECRET_BEARER = 'Bearer oauth-PROXYSECRETTOKEN-abcdef';
const SECRET_COOKIE = 'session=PROXYSECRETCOOKIE';
Object.assign(process.env, {
  ONECONTEXT_HOME: path.join(base, 'home'), ONECONTEXT_PROJECT_DIR: path.join(base, 'repo'),
  ONECONTEXT_DB_SYNC: '0', ONECONTEXT_CLOUD_SYNC: '0', ONECONTEXT_REPO_SWEEP_MS: '3600000', ONECONTEXT_NO_BROWSER: '1',
  HOME: path.join(base, 'user'), CLAUDE_CONFIG_DIR: path.join(base, 'user', '.claude'),
});
delete process.env.ONECONTEXT_PROXY_SCHEMA_SCOPE;
fs.mkdirSync(process.env.ONECONTEXT_PROJECT_DIR, { recursive: true });
fs.mkdirSync(process.env.HOME, { recursive: true });

const { startDaemonServer } = await import('../src/daemon/server.mjs');
const P = await import('../src/core/proxy.mjs');
const { main } = await import('../src/cli/commands.mjs');

// ------------------------------------------------------------------ mock upstreams
const seen = []; // every request an upstream received: {provider, method, url, headers, raw}
let gate = null; // when set, streaming responses wait for it between the first and second event
let lastUpstreamClosed = null;
let refuse = 0; // when set, the next answer is this error status
function mockUpstream(provider) {
  return http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      seen.push({ provider, method: req.method, url: req.url, headers: req.headers, raw });
      let body = null; try { body = JSON.parse(raw.toString('utf8')); } catch { /* malformed on purpose */ }
      if (refuse) { res.writeHead(refuse, { 'content-type': 'application/json' }); res.end('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'); refuse = 0; return; }
      if (req.url.includes('hang')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('event: ping\ndata: {}\n\n');
        lastUpstreamClosed = new Promise((r) => res.on('close', r));
        return;
      }
      if (body?.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-upstream': provider });
        res.write('event: message_start\ndata: {"type":"message_start"}\n\n');
        Promise.resolve(gate).then(() => { res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n'); res.end(); });
        return;
      }
      res.writeHead(body ? 200 : 400, { 'content-type': 'application/json', 'x-upstream': provider });
      res.end(JSON.stringify({ ok: !!body, bytes: raw.length }));
    });
  });
}
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const anthropicUp = mockUpstream('anthropic'), openaiUp = mockUpstream('openai');
let daemon, url;

before(async () => {
  process.env.ONECONTEXT_PROXY_ANTHROPIC_UPSTREAM = 'http://127.0.0.1:' + await listen(anthropicUp);
  process.env.ONECONTEXT_PROXY_OPENAI_UPSTREAM = 'http://127.0.0.1:' + await listen(openaiUp);
  daemon = await startDaemonServer({ port: 0, projectDir: process.env.ONECONTEXT_PROJECT_DIR });
  url = daemon.url;
  process.env.ONECONTEXT_PORT = String(daemon.port);
});
after(async () => {
  await daemon?.close();
  anthropicUp.close(); openaiUp.close();
  fs.rmSync(base, { recursive: true, force: true });
});

const post = (p, body, headers = {}) => fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const lastSeen = () => seen.at(-1);
const lastBody = () => JSON.parse(lastSeen().raw.toString('utf8'));

// ------------------------------------------------------------------ realistic payload pieces
const ESSAY = 'Search the internal documentation index and return the most relevant pages for a natural language query. '
  + 'This tool is backed by a hybrid BM25 plus embedding index that is refreshed every few minutes.\n\n'
  + 'When to use: whenever the user asks about internal systems, runbooks, architecture decisions, or anything that might be written down. '
  + 'Prefer this over guessing. The tool supports filters for team, freshness and document type, and returns snippets with anchors.\n\n'
  + '## Examples:\n```json\n{"query":"how do we rotate the signing keys","team":"platform","limit":5}\n```\n'
  + 'Another example: search for on-call escalation policies.\n\n'.repeat(6)
  + 'Notes: results are cached for 60 seconds; repeated identical queries are cheap. Never pass secrets in the query.';
const PROP_ESSAY = 'The natural language query to search for. Write it as a full question when possible because the ranker '
  + 'uses semantic similarity. Avoid boolean operators.\n\nExample: "where is the billing retry policy defined?"';
const mcpTool = () => ({
  name: 'mcp__docs__search', description: ESSAY,
  input_schema: { type: 'object', properties: {
    query: { type: 'string', description: PROP_ESSAY },
    team: { type: 'string', enum: ['platform', 'billing', 'growth'], description: 'Restrict results to one team. ' + 'Teams map to the org chart in the HR system and change quarterly. '.repeat(3) },
    limit: { type: 'integer', default: 5, description: 'Short.' },
    description: { type: 'string', description: 'A property literally named description, whose own text is long enough to be compressed by the proxy here.' },
  }, required: ['query'] },
});
const bashTool = () => ({ name: 'Bash', description: 'Executes a bash command. ' + 'Git safety protocol: never force push, never skip hooks. '.repeat(20), input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } });
const IMG = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo' + 'A'.repeat(4000) } };
const bigOutput = (n) => Array.from({ length: n }, (_, i) => i === 7 ? 'Error: ENOENT /Users/dev/app/src/index.ts:42 not found' : `line ${i} ` + 'x'.repeat(60)).join('\n');
function conversation(len, { images = [], toolResults = [] } = {}) {
  const msgs = [];
  for (let i = 0; i < len; i++) {
    if (i % 2 === 0) {
      const content = [{ type: 'text', text: `user prompt ${i}: ` + 'please look at this. '.repeat(3) }];
      if (images.includes(i)) content.push(structuredClone(IMG));
      if (toolResults.includes(i)) content.unshift({ type: 'tool_result', tool_use_id: 'toolu_' + i, content: bigOutput(300) });
      msgs.push({ role: 'user', content });
    } else {
      const content = [{ type: 'thinking', thinking: 'private reasoning ' + i, signature: 'sig-' + i }, { type: 'text', text: 'assistant reply ' + i }];
      if (toolResults.includes(i + 1)) content.push({ type: 'tool_use', id: 'toolu_' + (i + 1), name: 'Bash', input: { command: 'cat big.log' } });
      msgs.push({ role: 'assistant', content });
    }
  }
  return msgs;
}

// ------------------------------------------------------------------ pure functions
test('schema compression is deterministic and never touches names, types, required, enum or defaults', () => {
  const a = { tools: [mcpTool(), bashTool()] }, b = { tools: [mcpTool(), bashTool()] };
  const sa = P.compressTools(a, 'anthropic'), sb = P.compressTools(b, 'anthropic');
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(sa.schemaBytes, sb.schemaBytes);
  const t = a.tools[0];
  assert.ok(t.description.length <= P.TOOL_DESC_MAX, t.description);
  assert.ok(!t.description.includes('```') && !/Examples/.test(t.description));
  assert.match(t.description, /^Search the internal documentation index/);
  assert.equal(t.name, 'mcp__docs__search');
  assert.deepEqual(t.input_schema.required, ['query']);
  assert.deepEqual(t.input_schema.properties.team.enum, ['platform', 'billing', 'growth']);
  assert.equal(t.input_schema.properties.limit.default, 5);
  assert.equal(t.input_schema.properties.limit.description, 'Short.');
  assert.deepEqual(Object.keys(t.input_schema.properties), ['query', 'team', 'limit', 'description']);
  for (const p of Object.values(t.input_schema.properties)) assert.ok(p.description.length <= P.PROP_DESC_MAX, p.description);
  assert.equal(a.tools[1].description, bashTool().description, 'built-in harness tools keep their rules');
  assert.equal(P.compressDescription('short and plain', 180), 'short and plain');
  const all = { tools: [bashTool()] };
  P.compressTools(all, 'anthropic', { ONECONTEXT_PROXY_SCHEMA_SCOPE: 'all' });
  assert.ok(all.tools[0].description.length <= P.TOOL_DESC_MAX);
});

test('tool output compaction keeps head, error/path lines and tail', () => {
  const out = P.compactToolText(bigOutput(300));
  const lines = out.split('\n');
  assert.ok(lines.length <= 7);
  assert.match(lines[0], /^line 0/);
  assert.ok(lines.some((l) => l.includes('/Users/dev/app/src/index.ts:42')));
  assert.match(lines.at(-1), /^\[OneContext proxy: earlier tool output compacted from [\d.]+k to [\d.]+k chars\]$/);
});

// ------------------------------------------------------------------ live proxy
test('anthropic /v1/messages: SSE streams unbuffered, tools compressed byte-stably, thinking + cache_control + auth intact', async () => {
  let release; gate = new Promise((r) => { release = r; });
  const msgs = conversation(4);
  msgs[2].content[0].cache_control = { type: 'ephemeral' };
  const body = { model: 'claude-opus-5-5', max_tokens: 1024, stream: true, system: [{ type: 'text', text: 'You are a coding agent.', cache_control: { type: 'ephemeral' } }], tools: [bashTool(), mcpTool()], messages: msgs };
  const headers = { 'x-api-key': SECRET_KEY, authorization: SECRET_BEARER, cookie: SECRET_COOKIE, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'prompt-caching-2024-07-31' };
  const res = await post('/proxy/anthropic/v1/messages', body, headers);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  assert.equal(res.headers.get('x-upstream'), 'anthropic');
  const reader = res.body.getReader(), dec = new TextDecoder();
  const first = dec.decode((await reader.read()).value);
  assert.match(first, /message_start/, 'first event arrives while upstream is still open');
  release();
  let rest = ''; for (;;) { const { value, done } = await reader.read(); if (done) break; rest += dec.decode(value); }
  assert.match(rest, /message_stop/);
  gate = null;

  const up = lastSeen();
  assert.equal(up.url, '/v1/messages');
  assert.equal(up.headers['x-api-key'], SECRET_KEY);
  assert.equal(up.headers.authorization, SECRET_BEARER);
  assert.equal(up.headers.cookie, SECRET_COOKIE);
  assert.equal(up.headers['anthropic-beta'], 'prompt-caching-2024-07-31');
  assert.equal(up.headers.host, new URL(process.env.ONECONTEXT_PROXY_ANTHROPIC_UPSTREAM).host);
  assert.equal(Number(up.headers['content-length']), up.raw.length);
  const sent = lastBody();
  assert.ok(sent.tools[1].description.length < ESSAY.length / 3);
  assert.equal(sent.tools[0].description, bashTool().description);
  assert.deepEqual(sent.messages, msgs, 'short conversation: messages untouched (thinking, signatures, cache_control)');
  assert.deepEqual(sent.system, body.system);

  // Same request again: the tools prefix is byte-identical (prompt cache hit).
  await (await post('/proxy/anthropic/v1/messages', { ...body, stream: false }, headers)).json();
  assert.equal(JSON.stringify(lastBody().tools), JSON.stringify(sent.tools));

  // Secrets are never persisted or echoed.
  const status = await (await fetch(url + '/api/proxy/status')).text();
  const savings = await (await fetch(url + '/api/savings')).text();
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else files.push(f); } };
  walk(process.env.ONECONTEXT_HOME);
  await new Promise((r) => setTimeout(r, 50));
  for (const blob of [status, savings, ...files.map((f) => fs.readFileSync(f, 'latin1'))]) {
    for (const s of ['PROXYSECRETKEY', 'PROXYSECRETTOKEN', 'PROXYSECRETCOOKIE']) assert.ok(!blob.includes(s), 'secret leaked: ' + s);
  }
});

test('epoch-locked eviction: below threshold untouched, advances once, then stays byte-identical', async () => {
  const system = 'epoch test system ' + Date.now();
  const send = async (messages) => { await (await post('/proxy/anthropic/v1/messages', { model: 'm', max_tokens: 10, system, messages }, { 'x-api-key': 'k' })).json(); return lastBody().messages; };
  const statusOf = async () => (await fetch(url + '/api/proxy/status')).json();
  const epochs0 = (await statusOf()).epochsAdvanced;

  // Turn A: 10 messages, two old images (indices 0 and... only 0-1 are outside the last 8): below threshold.
  const a = conversation(10, { images: [0] });
  assert.deepEqual(await send(a), a);

  // Turn B: 12 messages, 10 images outside the last 8 (16k tokens, more than what must be re-cached): epoch advances.
  const manyImages = () => Array.from({ length: 8 }, () => structuredClone(IMG));
  const b = conversation(12, { images: [0, 2] });
  b[2].content.push(...manyImages());
  const upB = await send(b);
  assert.equal((await statusOf()).epochsAdvanced, epochs0 + 1);
  for (const i of [0, 2]) {
    assert.ok(upB[i].content.every((c) => c.type !== 'image'));
    assert.ok(upB[i].content.some((c) => c.text === P.IMAGE_PLACEHOLDER));
    assert.equal(upB[i].content[0].text, b[i].content[0].text, 'user text prompt untouched');
  }
  assert.deepEqual(upB.slice(4), b.slice(4), 'messages after the epoch are untouched');
  assert.deepEqual(upB[1], b[1], 'thinking blocks are untouched');

  // Turn C: two more turns, nothing new to evict: the epoch holds, the prefix is byte-identical.
  const c = conversation(14, { images: [0, 2] });
  c[2].content.push(...manyImages());
  const upC = await send(c);
  assert.equal((await statusOf()).epochsAdvanced, epochs0 + 1);
  assert.equal(JSON.stringify(upC.slice(0, 12)), JSON.stringify(upB.slice(0, 12)));

  // Turn D: big tool outputs drift out of the window (>= 12k tokens): the epoch advances once more.
  const d = conversation(22, { images: [0, 2], toolResults: [6, 8, 10, 12] });
  d[2].content.push(...manyImages());
  const upD = await send(d);
  assert.equal((await statusOf()).epochsAdvanced, epochs0 + 2);
  for (const i of [6, 8, 10, 12]) {
    const tr = upD[i].content[0];
    assert.equal(tr.type, 'tool_result');
    assert.equal(tr.tool_use_id, 'toolu_' + i, 'tool_use_id pairing kept');
    assert.match(tr.content, /\[OneContext proxy: earlier tool output compacted/);
    assert.deepEqual(upD[i - 1], d[i - 1], 'assistant tool_use + thinking untouched');
  }
  // Turn E: the same conversation one turn later keeps the identical compacted prefix.
  const e = conversation(24, { images: [0, 2], toolResults: [6, 8, 10, 12] });
  e[2].content.push(...manyImages());
  const upE = await send(e);
  assert.equal((await statusOf()).epochsAdvanced, epochs0 + 2);
  assert.equal(JSON.stringify(upE.slice(0, 22)), JSON.stringify(upD.slice(0, 22)));
});

test('openai chat/completions + responses: schemas compressed, streams passed through', async () => {
  const fn = { name: 'mcp__docs__search', description: ESSAY, parameters: { type: 'object', properties: { q: { type: 'string', description: PROP_ESSAY } }, required: ['q'] } };
  const chat = { model: 'gpt-6.2-astra', stream: true, tools: [{ type: 'function', function: structuredClone(fn) }], messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }] };
  const r1 = await post('/proxy/openai/v1/chat/completions', chat, { authorization: 'Bearer sk-openai-test' });
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('content-type'), 'text/event-stream');
  assert.match(await r1.text(), /message_start[\s\S]*message_stop/);
  assert.equal(lastSeen().url, '/v1/chat/completions');
  assert.equal(lastSeen().headers.authorization, 'Bearer sk-openai-test');
  const sc = lastBody();
  assert.ok(sc.tools[0].function.description.length <= P.TOOL_DESC_MAX);
  assert.ok(sc.tools[0].function.parameters.properties.q.description.length <= P.PROP_DESC_MAX);
  assert.deepEqual(sc.tools[0].function.parameters.required, ['q']);
  assert.deepEqual(sc.messages, chat.messages);

  const big = 'lines\n'.repeat(4000);
  const input = [{ role: 'user', content: [{ type: 'input_text', text: 'start' }] }];
  for (let i = 0; i < 12; i++) input.push({ type: 'function_call', call_id: 'call_' + i, name: 'shell', arguments: '{}' }, { type: 'function_call_output', call_id: 'call_' + i, output: big });
  const responses = { model: 'gpt-6.2-astra', stream: true, instructions: 'be brief', tools: [{ type: 'function', ...structuredClone(fn) }], input };
  const r2 = await post('/proxy/openai/v1/responses?x=1', responses, { authorization: 'Bearer sk-openai-test' });
  assert.equal(r2.status, 200);
  assert.match(await r2.text(), /message_stop/);
  assert.equal(lastSeen().url, '/v1/responses?x=1');
  const sr = lastBody();
  assert.ok(sr.tools[0].description.length <= P.TOOL_DESC_MAX);
  assert.ok(sr.tools[0].parameters.properties.q.description.length <= P.PROP_DESC_MAX);
  const outs = sr.input.filter((x) => x.type === 'function_call_output');
  assert.ok(outs.slice(0, 8).every((x) => /compacted from/.test(x.output)), 'old outputs compacted');
  assert.ok(outs.slice(-4).every((x) => x.output === big), 'recent window untouched');
  assert.deepEqual(sr.input.filter((x) => x.type === 'function_call'), input.filter((x) => x.type === 'function_call'), 'call_id pairing kept');

  // Non-inspected routes and GETs pass straight through.
  const models = await fetch(url + '/proxy/openai/v1/models', { headers: { authorization: 'Bearer sk-openai-test' } });
  assert.equal(models.status, 400); // mock answers 400 to an empty, non-JSON body
  assert.equal(lastSeen().method, 'GET');
  assert.equal(lastSeen().url, '/v1/models');
});

test('paused OneContext and malformed JSON forward the original bytes untouched', async () => {
  const raw = '{ "model":"m",  "tools":[{"name":"mcp__x__y","description":' + JSON.stringify(ESSAY) + ',"input_schema":{"type":"object"}}],\n "messages":[] }';
  assert.equal((await post('/api/toggle', { enabled: false })).status, 200);
  try {
    const res = await post('/proxy/anthropic/v1/messages', raw, { 'x-api-key': 'k' });
    assert.equal(res.status, 200);
    assert.equal(lastSeen().raw.toString('utf8'), raw, 'paused: byte-for-byte passthrough');
    const st = await (await fetch(url + '/api/proxy/status')).json();
    assert.equal(st.enabled, false);
  } finally { await post('/api/toggle', { enabled: true }); }
  const bad = '{"model":"m","tools":[{"name":"x","description":"' + 'y'.repeat(500);
  const res = await post('/proxy/anthropic/v1/messages', bad, { 'x-api-key': 'k' });
  assert.equal(res.status, 400, 'upstream status is passed through, never a proxy 500');
  assert.equal(lastSeen().raw.toString('utf8'), bad);
  const enc = await post('/proxy/openai/v1/chat/completions', raw, { 'content-encoding': 'br' });
  assert.equal(enc.status, 200);
  assert.equal(lastSeen().raw.toString('utf8'), raw, 'encoded bodies are never inspected');
});

test('client abort cancels the upstream stream', async () => {
  const ac = new AbortController();
  const res = await fetch(url + '/proxy/anthropic/v1/messages/hang', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' }, signal: ac.signal });
  const reader = res.body.getReader();
  await reader.read();
  ac.abort();
  await Promise.race([lastUpstreamClosed, new Promise((_, rej) => setTimeout(() => rej(new Error('upstream not closed')), 3000))]);
});

test('a call the API refuses saves nothing: only the answered retry is counted', async () => {
  const status = async () => (await fetch(url + '/api/proxy/status')).json(), events = async () => (await (await fetch(url + '/api/savings?range=all&wait=0')).json()).proxyEvents;
  const body = { model: 'claude-opus-5-5', max_tokens: 10, system: 'refused once', tools: [bashTool(), mcpTool()], messages: conversation(4) };
  const before = await status(), n = await events();
  refuse = 529;
  const r = await post('/proxy/anthropic/v1/messages', body);
  assert.equal(r.status, 529);
  assert.match(await r.text(), /overloaded_error/, 'the agent sees the real answer');
  const refused = await status();
  assert.deepEqual([refused.requestsTotal, refused.requestsCompressed, refused.tokensSavedSession, await events()], [before.requestsTotal + 1, before.requestsCompressed, before.tokensSavedSession, n]);
  assert.equal((await post('/proxy/anthropic/v1/messages', body)).status, 200);
  const answered = await status();
  assert.equal(answered.requestsCompressed, before.requestsCompressed + 1);
  assert.ok(answered.tokensSavedSession > before.tokensSavedSession);
  assert.equal(await events(), n + 1);
});

test('proxy_compress telemetry reaches /api/savings and the CLI text; /api/health is unchanged', async () => {
  await new Promise((r) => setTimeout(r, 50));
  const s = await (await fetch(url + '/api/savings?range=all')).json();
  assert.ok(s.savedByProxy > 0, 'proxy savings recorded');
  assert.ok(s.proxyEvents >= 3);
  assert.equal(s.savedByFirewall, s.saved.tokens);
  assert.equal(s.net, s.savedByFirewall + s.savedByProxy - s.added.tokens);
  assert.ok(s.daily.at(-1).saved >= s.savedByProxy);
  assert.match(s.text, /Proxy compressed: [\d.]+k? tokens across \d+ API calls/);
  assert.ok(typeof s.activeSince === 'string');
  const st = await (await fetch(url + '/api/proxy/status')).json();
  assert.ok(st.requestsCompressed >= 3 && st.tokensSavedSession > 0);
  assert.deepEqual(st.providersSeen.sort(), ['anthropic', 'openai']);
  assert.equal(st.anthropicUrl, url + '/proxy/anthropic');
  assert.deepEqual(await (await fetch(url + '/api/health')).json(), { ok: true, localOnly: true, host: '127.0.0.1', port: daemon.port, pid: process.pid, version: '0.4.60' });
});

test('onecontext proxy enable/disable touches only ANTHROPIC_BASE_URL and restores the previous value', async () => {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const original = { model: 'opus', env: { ANTHROPIC_API_KEY: 'sk-keep-me', ANTHROPIC_BASE_URL: 'https://gateway.example', OTHER: '1' }, hooks: { Stop: [] } };
  fs.writeFileSync(file, JSON.stringify(original));
  const lines = []; const io = { out: (s) => lines.push(s), err: (s) => lines.push('ERR ' + s) };
  assert.equal(await main(['proxy', 'enable', '--claude'], io), 0, lines.join('\n'));
  let s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${daemon.port}/proxy/anthropic`);
  assert.equal(s.env.ONECONTEXT_PREV_ANTHROPIC_BASE_URL, 'https://gateway.example');
  assert.equal(s.env.ANTHROPIC_API_KEY, 'sk-keep-me');
  assert.equal(s.env.OTHER, '1');
  assert.equal(s.model, 'opus');
  assert.deepEqual(s.hooks, { Stop: [] });
  assert.ok(lines.some((l) => /Remote Control/.test(l)));
  // Enabling twice never overwrites the saved previous URL with our own.
  assert.equal(await main(['proxy', 'enable'], io), 0);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).env.ONECONTEXT_PREV_ANTHROPIC_BASE_URL, 'https://gateway.example');
  lines.length = 0;
  assert.equal(await main(['proxy'], io), 0);
  const text = lines.join('\n');
  assert.match(text, new RegExp(`http://127.0.0.1:${daemon.port}/proxy/anthropic`));
  assert.match(text, new RegExp(`http://127.0.0.1:${daemon.port}/proxy/openai/v1`));
  assert.match(text, /routed through OneContext/);
  assert.match(text, /Codex/); assert.match(text, /OpenCode/); assert.match(text, /Cursor/);
  assert.match(text, /Live: \d+ requests/);
  assert.equal(await main(['proxy', 'disable'], io), 0);
  s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(s, original, 'disable restores the exact previous settings');

  fs.writeFileSync(file, JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-keep-me' } }));
  assert.equal(await main(['proxy', 'enable'], io), 0);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).env.ONECONTEXT_PREV_ANTHROPIC_BASE_URL, undefined);
  assert.equal(await main(['proxy', 'disable'], io), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { env: { ANTHROPIC_API_KEY: 'sk-keep-me' } });
  // A custom gateway that is not ours is left alone by disable.
  fs.writeFileSync(file, JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://gateway.example' } }));
  assert.equal(await main(['proxy', 'disable'], io), 0);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).env.ANTHROPIC_BASE_URL, 'https://gateway.example');
});

// ------------------------------------------------------------------ v2: tool-input folding, assistant folding, TTL sweep, modes
const FILE_15K = Array.from({ length: 300 }, (_, i) => `export const value${i} = ${i}; // generated line padding padding`).join('\n');
const STUB_RE = /^\[OneContext proxy: folded \d+B [\w.[\]]+ for [\w.-]+ \(saved ~[\d,]+ tok; file is on disk if needed\)\]$/;
function codingConversation(turns, { tailWrite = true } = {}) {
  const msgs = [{ role: 'user', content: [{ type: 'text', text: 'build the app please' }] }];
  for (let i = 0; i < turns; i++) {
    const id = 'toolu_w' + i;
    const use = i % 3 === 0 ? { type: 'tool_use', id, name: 'Write', input: { file_path: `/repo/src/file${i}.ts`, content: FILE_15K + i } }
      : i % 3 === 1 ? { type: 'tool_use', id, name: 'Edit', input: { file_path: `/repo/src/file${i}.ts`, old_string: FILE_15K.slice(0, 3000), new_string: FILE_15K.slice(0, 3000) + i, replace_all: false } }
        : { type: 'tool_use', id, name: 'MultiEdit', input: { file_path: `/repo/src/file${i}.ts`, edits: [{ old_string: 'a'.repeat(2500), new_string: 'b'.repeat(2500) }, { old_string: 'x', new_string: 'y' }] } };
    msgs.push({ role: 'assistant', content: [{ type: 'thinking', thinking: 'plan ' + i, signature: 'sig-w' + i }, { type: 'text', text: 'Writing file ' + i }, use] });
    msgs.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'OK' }] });
  }
  if (!tailWrite) msgs.push({ role: 'assistant', content: [{ type: 'text', text: 'done' }] }, { role: 'user', content: [{ type: 'text', text: 'next' }] });
  return msgs;
}

test('old Write/Edit/MultiEdit tool_use inputs fold inside the epoch only; ids, names, paths, thinking, tail untouched', () => {
  const msgs = codingConversation(14);
  const body = { system: 'fold test anthropic', messages: structuredClone(msgs) };
  const st = P.evictStale(body, 'anthropic', P.createEpochStore(), { profile: P.PROFILES.balanced, now: () => 1000 });
  assert.equal(st.epochAdvanced, true);
  assert.ok(st.toolInputs >= 10, 'many tool inputs folded: ' + st.toolInputs);
  const lastOld = msgs.length - 8 - 1;
  assert.equal(st.evictedUpToIndex, lastOld);
  for (let i = 0; i < msgs.length; i++) {
    const a = msgs[i], b = body.messages[i];
    if (a.role === 'user') { assert.deepEqual(b, a, 'user items (tool_result pairing, text) untouched'); continue; }
    assert.deepEqual(b.content[0], a.content[0], 'thinking + signature untouched');
    const ua = a.content[2], ub = b.content[2];
    assert.equal(ub.id, ua.id); assert.equal(ub.name, ua.name); assert.equal(ub.input.file_path, ua.input.file_path);
    assert.deepEqual(Object.keys(ub.input), Object.keys(ua.input), 'field order kept');
    if (i > lastOld) { assert.deepEqual(b, a, 'active tail window untouched'); continue; }
    if (ua.name === 'Write') assert.match(ub.input.content, STUB_RE);
    if (ua.name === 'Edit') { assert.match(ub.input.old_string, STUB_RE); assert.match(ub.input.new_string, STUB_RE); assert.equal(ub.input.replace_all, false); }
    if (ua.name === 'MultiEdit') {
      assert.match(ub.input.edits[0].old_string, STUB_RE); assert.match(ub.input.edits[0].new_string, STUB_RE);
      assert.deepEqual(ub.input.edits[1], { old_string: 'x', new_string: 'y' }, 'short edits stay');
    }
  }
  assert.match(body.messages[1].content[2].input.content, /for file0\.ts \(saved ~[\d,]+ tok/);
  // Deterministic: a fresh store on the same input gives byte-identical output.
  const again = { system: 'fold test anthropic', messages: structuredClone(msgs) };
  P.evictStale(again, 'anthropic', P.createEpochStore(), { profile: P.PROFILES.balanced, now: () => 1000 });
  assert.equal(JSON.stringify(again), JSON.stringify(body));
  // Bash heredocs fold; short or non-heredoc commands do not.
  const heredoc = 'cat > /repo/notes.md <<EOF\n' + 'note line\n'.repeat(1000) + 'EOF';
  const sh = [{ role: 'user', content: 'go' }];
  for (let i = 0; i < 12; i++) sh.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'b' + i, name: 'Bash', input: { command: i % 2 ? heredoc : 'ls -la', description: 'run' } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b' + i, content: 'ok' }] });
  const shBody = { system: 'bash fold', messages: structuredClone(sh) };
  P.evictStale(shBody, 'anthropic', P.createEpochStore(), { profile: P.PROFILES.max, now: () => 0 });
  assert.match(shBody.messages[3].content[0].input.command, /^\[OneContext proxy: folded \d+B command for notes\.md /);
  assert.equal(shBody.messages[1].content[0].input.command, 'ls -la');
  assert.equal(shBody.messages[3].content[0].input.description, 'run');
});

test('OpenAI chat tool_calls and Responses function_call/custom_tool_call arguments fold; unparsable arguments stay', () => {
  const chat = [{ role: 'system', content: 'chat fold' }, { role: 'user', content: 'write files' }];
  for (let i = 0; i < 12; i++) {
    const args = i === 0 ? '{"file_path": "/repo/broken.ts", "content": "' + 'z'.repeat(5000) : JSON.stringify({ path: `/repo/out${i}.py`, content: FILE_15K, line: 3 });
    chat.push({ role: 'assistant', content: null, tool_calls: [{ id: 'call_' + i, type: 'function', function: { name: 'write_file', arguments: args } }] }, { role: 'tool', tool_call_id: 'call_' + i, content: 'ok' });
  }
  const cb = { messages: structuredClone(chat) };
  const st = P.evictStale(cb, 'chat', P.createEpochStore(), { profile: P.PROFILES.balanced, now: () => 0 });
  assert.equal(st.epochAdvanced, true);
  const lastOld = chat.length - 9;
  assert.equal(cb.messages[2].tool_calls[0].function.arguments, chat[2].tool_calls[0].function.arguments, 'unparsable JSON left untouched');
  for (let i = 4; i <= lastOld; i += 2) {
    const tc = cb.messages[i].tool_calls[0];
    assert.equal(tc.id, chat[i].tool_calls[0].id);
    const a = JSON.parse(tc.function.arguments);
    assert.equal(a.path, JSON.parse(chat[i].tool_calls[0].function.arguments).path);
    assert.equal(a.line, 3);
    assert.match(a.content, STUB_RE);
  }
  assert.deepEqual(cb.messages.slice(lastOld + 1), chat.slice(lastOld + 1), 'tail untouched');
  assert.deepEqual(cb.messages.filter((m) => m.role === 'tool'), chat.filter((m) => m.role === 'tool'), 'tool_call_id pairing kept');

  const patch = '*** Begin Patch\n*** Update File: src/app.rs\n' + '+ let x = 1;\n'.repeat(400) + '*** End Patch';
  const input = [{ role: 'user', content: [{ type: 'input_text', text: 'patch it' }] }];
  for (let i = 0; i < 10; i++) {
    input.push({ type: 'function_call', call_id: 'f' + i, name: 'apply_patch', arguments: JSON.stringify({ input: patch }) }, { type: 'function_call_output', call_id: 'f' + i, output: 'Done' });
    input.push({ type: 'custom_tool_call', call_id: 'c' + i, name: 'apply_patch', input: patch }, { type: 'custom_tool_call_output', call_id: 'c' + i, output: 'Done' });
  }
  const rb = { instructions: 'responses fold', input: structuredClone(input) };
  P.evictStale(rb, 'responses', P.createEpochStore(), { profile: P.PROFILES.balanced, now: () => 0 });
  assert.match(JSON.parse(rb.input[1].arguments).input, /^\[OneContext proxy: folded \d+B input for app\.rs /);
  assert.equal(rb.input[1].call_id, 'f0'); assert.equal(rb.input[1].name, 'apply_patch');
  assert.match(rb.input[3].input, /^\[OneContext proxy: folded \d+B input for app\.rs /);
  assert.equal(rb.input[3].call_id, 'c0');
  assert.deepEqual(rb.input.slice(-8), input.slice(-8), 'tail untouched');
  assert.deepEqual(rb.input.filter((x) => /output$/.test(x.type)), input.filter((x) => /output$/.test(x.type)), 'outputs and call_id pairing kept');
});

test('verbose old assistant text compacts deterministically; user prompts and thinking signatures untouched', () => {
  const essay = '# Plan\n' + Array.from({ length: 120 }, (_, i) => i === 50 ? '## Step two: fix /Users/dev/app/src/server.ts:88' : i === 70 ? 'Error: build failed in module x' : `Paragraph ${i}: ` + 'we reason about the design at length. '.repeat(3)).join('\n');
  const userLong = 'please read all of this carefully. '.repeat(400);
  const msgs = [];
  for (let i = 0; i < 16; i++) {
    msgs.push({ role: 'user', content: [{ type: 'text', text: i === 0 ? userLong : 'continue ' + i }] });
    msgs.push({ role: 'assistant', content: [{ type: 'thinking', thinking: 'deep thought ' + i, signature: 'sig-a' + i }, { type: 'redacted_thinking', data: 'enc' + i }, { type: 'text', text: essay }] });
  }
  const body = { system: 'assistant fold', messages: structuredClone(msgs) };
  const st = P.evictStale(body, 'anthropic', P.createEpochStore(), { profile: P.PROFILES.balanced, now: () => 0 });
  assert.equal(st.epochAdvanced, true);
  assert.ok(st.assistantBlocks > 0);
  const lastOld = msgs.length - 9;
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i].role === 'user') { assert.deepEqual(body.messages[i], msgs[i], 'user prompt untouched'); continue; }
    assert.deepEqual(body.messages[i].content.slice(0, 2), msgs[i].content.slice(0, 2), 'thinking + redacted_thinking untouched');
    const t = body.messages[i].content[2].text;
    if (i > lastOld) { assert.equal(t, essay); continue; }
    assert.ok(t.length < essay.length * 0.6);
    assert.ok(t.startsWith(essay.slice(0, 360)) && t.includes(essay.slice(-240)));
    assert.match(t, /## Step two: fix \/Users\/dev\/app\/src\/server\.ts:88/);
    assert.match(t, /Error: build failed/);
    assert.match(t, /\n\[OneContext proxy: earlier assistant reply compacted from \d+ to \d+ chars\]$/);
  }
  assert.equal(P.compactAssistantText(essay), P.compactAssistantText(essay));
  // OpenAI chat string content and Responses output_text fold the same way.
  const chat = [{ role: 'system', content: 'cf' }];
  for (let i = 0; i < 14; i++) chat.push({ role: 'user', content: 'q' + i }, { role: 'assistant', content: essay });
  const cb = { messages: chat };
  P.evictStale(cb, 'chat', P.createEpochStore(), { profile: P.PROFILES.balanced, now: () => 0 });
  assert.match(cb.messages[2].content, /compacted from/);
  assert.equal(cb.messages[1].content, 'q0');
  const resp = [];
  for (let i = 0; i < 14; i++) resp.push({ role: 'user', content: [{ type: 'input_text', text: 'q' + i }] }, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: essay, annotations: [] }] }, { type: 'reasoning', encrypted_content: 'enc' + i, summary: [] });
  const rb = { instructions: 'rf', input: structuredClone(resp) };
  P.evictStale(rb, 'responses', P.createEpochStore(), { profile: P.PROFILES.balanced, now: () => 0 });
  assert.match(rb.input[1].content[0].text, /compacted from/);
  assert.deepEqual(rb.input[2], resp[2], 'reasoning items untouched');
});

test('free TTL sweep: advances on a 4.5+ min gap with 2k+ bloat; stays locked and byte-identical during rapid turns', () => {
  let clock = 1_000_000;
  const now = () => clock;
  const store = P.createEpochStore();
  const opts = { profile: P.PROFILES.balanced, now };
  // ~3.4k tokens of old tool output: far below the 12k mid-burst threshold, above the 2k sweep floor.
  const convo = (len) => conversation(len, { toolResults: [2] });
  const send = (len) => { const body = { system: 'ttl sweep', messages: convo(len) }; const st = P.evictStale(body, 'anthropic', store, opts); return { st, msgs: body.messages }; };
  const r1 = send(12);
  assert.equal(r1.st.epochAdvanced, false);
  clock += 60_000; // rapid follow-up: cache is warm, never bust it for 3k tokens
  const r2 = send(14);
  assert.equal(r2.st.epochAdvanced, false);
  assert.deepEqual(r2.msgs, convo(14), 'locked: nothing changed mid-burst');
  clock += 269_000; // just under 4.5 min: still locked
  assert.equal(send(16).st.epochAdvanced, false);
  clock += 270_000; // cache expired: the next turn pays a full write anyway, so the sweep is free
  const r4 = send(18);
  assert.equal(r4.st.epochAdvanced, true);
  assert.equal(r4.st.ttlSweep, true);
  assert.match(r4.msgs[2].content[0].content, /earlier tool output compacted/);
  clock += 30_000;
  const r5 = send(20);
  assert.equal(r5.st.epochAdvanced, false);
  assert.equal(JSON.stringify(r5.msgs.slice(0, 18)), JSON.stringify(r4.msgs.slice(0, 18)), 'post-sweep prefix byte-identical');
  // Below the 2k floor a long gap changes nothing.
  const tiny = P.createEpochStore(); let t2 = 0;
  const small = (len) => ({ system: 'ttl tiny', messages: conversation(len) });
  P.evictStale(small(12), 'anthropic', tiny, { profile: P.PROFILES.balanced, now: () => t2 });
  t2 += 600_000;
  assert.equal(P.evictStale(small(14), 'anthropic', tiny, { profile: P.PROFILES.balanced, now: () => t2 }).epochAdvanced, false);
  // A request that asks for the 1-hour cache is not swept after 5 minutes.
  const hour = P.createEpochStore(); let t3 = 0;
  const longTtl = (len) => { const m = convo(len); m.at(-1).content.at(-1).cache_control = { type: 'ephemeral', ttl: '1h' }; return { system: 'ttl 1h', messages: m }; };
  P.evictStale(longTtl(12), 'anthropic', hour, { profile: P.PROFILES.balanced, now: () => t3 });
  t3 += 300_000;
  assert.equal(P.evictStale(longTtl(14), 'anthropic', hour, { profile: P.PROFILES.balanced, now: () => t3 }).epochAdvanced, false);
  t3 += 3_600_000;
  assert.equal(P.evictStale(longTtl(16), 'anthropic', hour, { profile: P.PROFILES.balanced, now: () => t3 }).ttlSweep, true);
});

test('max vs balanced: proxy.json + onecontext proxy mode / enable --mode switch the live daemon; /api/health unchanged', async () => {
  const lines = []; const io = { out: (s) => lines.push(s), err: (s) => lines.push('ERR ' + s) };
  const cfg = path.join(process.env.ONECONTEXT_HOME, 'proxy.json');
  const statusOf = async () => (await fetch(url + '/api/proxy/status')).json();
  fs.rmSync(cfg, { force: true });
  assert.equal((await statusOf()).mode, 'balanced', 'no proxy.json: balanced');
  assert.equal(await main(['proxy', 'mode', 'max'], io), 0, lines.join('\n'));
  assert.deepEqual(JSON.parse(fs.readFileSync(cfg, 'utf8')), { mode: 'max' });
  let st = await statusOf();
  assert.equal(st.mode, 'max');
  assert.equal(st.profile.keepTail, 6);
  for (const k of ['toolInputsFolded', 'assistantBlocksFolded', 'ttlSweeps', 'imagesEvicted']) assert.equal(typeof st[k], 'number', k);

  // In max mode a 3.5 KB tool output older than the last 6 messages is compacted; balanced leaves it.
  const out2k = Array.from({ length: 50 }, (_, i) => `row ${i} ` + 'v'.repeat(64)).join('\n'); // ~3.5 KB: above max's 1.5 KB floor, below balanced's 4 KB
  const msgs = (sys) => { const m = []; for (let i = 0; i < 14; i++) { m.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't' + i, content: out2k }] }); m.push({ role: 'assistant', content: [{ type: 'tool_use', id: 't' + (i + 1), name: 'Read', input: { file_path: '/a' } }] }); } m.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't14', content: 'ok' }] }); return { model: 'm', max_tokens: 5, system: sys, messages: m }; };
  await (await post('/proxy/anthropic/v1/messages', msgs('mode max ' + Date.now()), { 'x-api-key': 'k' })).json();
  assert.match(lastBody().messages[22].content[0].content, /compacted/, 'max: old 3.5 KB output compacted');
  assert.equal(lastBody().messages[24].content[0].content, out2k, 'max: last 6 messages untouched');

  lines.length = 0;
  assert.equal(await main(['proxy', 'enable', '--mode', 'balanced'], io), 0, lines.join('\n'));
  assert.equal(JSON.parse(fs.readFileSync(cfg, 'utf8')).mode, 'balanced');
  assert.ok(lines.some((l) => /Mode: balanced/.test(l)));
  assert.equal((await statusOf()).mode, 'balanced', 'live switch without a restart');
  await (await post('/proxy/anthropic/v1/messages', msgs('mode balanced ' + Date.now()), { 'x-api-key': 'k' })).json();
  assert.equal(lastBody().messages[0].content[0].content, out2k, 'balanced: 3.5 KB outputs are below the 4 KB floor');
  // Re-enabling without --mode keeps the chosen mode; a bad mode is refused.
  assert.equal(await main(['proxy', 'enable'], io), 0);
  assert.equal(JSON.parse(fs.readFileSync(cfg, 'utf8')).mode, 'balanced');
  assert.equal(await main(['proxy', 'mode', 'turbo'], io), 2);
  assert.equal(await main(['proxy', 'enable', '--mode', 'turbo'], io), 2);
  assert.equal(await main(['proxy', 'enable', '--mode', 'max'], io), 0);
  assert.equal((await statusOf()).mode, 'max');
  lines.length = 0;
  assert.equal(await main(['proxy', 'status'], io), 0);
  const text = lines.join('\n');
  assert.match(text, /Mode: max/);
  assert.match(text, /Folded: \d+ old tool inputs .* \d+ free TTL sweeps/);
  assert.match(text, new RegExp(`http://127.0.0.1:${daemon.port}/proxy/anthropic`));
  assert.ok(!/[\u2013\u2014]/.test(text), 'no em or en dashes in CLI output');
  assert.equal(await main(['proxy', 'disable'], io), 0);
  await main(['proxy', 'mode', 'balanced'], io);
  assert.deepEqual(await (await fetch(url + '/api/health')).json(), { ok: true, localOnly: true, host: '127.0.0.1', port: daemon.port, pid: process.pid, version: '0.4.60' });
});

test('stub and marker strings carry no em or en dashes', () => {
  const s = [P.foldStub(4096, 'content', 'a.ts', false), P.foldStub(4096, 'command', null, true), P.IMAGE_PLACEHOLDER, P.compactAssistantText('x\n'.repeat(2000))].join('\n');
  assert.ok(!/[\u2013\u2014]/.test(s));
});

test('Claude Code harness tools (PascalCase) keep their rules; mcp__ tools are compressed', () => {
  const long = 'Rule: never publish a page that impersonates a real person or organization. '.repeat(30);
  const body = { tools: ['Artifact', 'Workflow', 'AskUserQuestion', 'ScheduleWakeup'].map((name) => ({ name, description: long, input_schema: { type: 'object' } })).concat([{ name: 'mcp__srv__tool', description: long, input_schema: { type: 'object' } }]) };
  P.compressTools(body, 'anthropic');
  for (const t of body.tools.slice(0, 4)) assert.equal(t.description, long, t.name);
  assert.ok(body.tools[4].description.length <= P.TOOL_DESC_MAX);
});

// ------------------------------------------------------------------ request body compression + passthrough diagnostics
const zlibMod = await import('node:zlib');
const encodedPost = (p, buf, encoding, extra = {}) => fetch(url + p, { method: 'POST', body: buf,
  headers: { 'content-type': 'application/json', 'content-encoding': encoding, 'x-api-key': SECRET_KEY, authorization: SECRET_BEARER, cookie: SECRET_COOKIE, ...extra } });
const proxyStatus = async () => (await fetch(url + '/api/proxy/status')).json();
const verbosePayload = () => JSON.stringify({ model: 'claude-test', max_tokens: 64, tools: [mcpTool(), bashTool()], messages: conversation(2) });

for (const [enc, encode] of [['gzip', zlibMod.gzipSync], ['br', zlibMod.brotliCompressSync]]) {
  test(`content-encoding ${enc}: decompressed, schemas compressed, encoding header stripped upstream`, async () => {
    const plain = Buffer.from(verbosePayload(), 'utf8');
    const before = await proxyStatus();
    const res = await encodedPost('/proxy/anthropic/v1/messages', encode(plain), enc);
    assert.equal(res.status, 200);
    const up = lastSeen();
    assert.equal(up.headers['content-encoding'], undefined, 'upstream gets clean JSON, no content-encoding');
    assert.equal(up.headers['content-length'], String(up.raw.length), 'content-length matches the rewritten body');
    assert.equal(up.headers['x-api-key'], SECRET_KEY, 'auth still forwarded');
    const sent = JSON.parse(up.raw.toString('utf8'));
    const mcp = sent.tools.find((t) => t.name === 'mcp__docs__search');
    assert.ok(mcp.description.length < ESSAY.length, 'mcp tool description compressed');
    assert.equal(sent.tools.find((t) => t.name === 'Bash').name, 'Bash');
    assert.ok(up.raw.length < plain.length, 'smaller than the decompressed original');
    const st = await proxyStatus();
    assert.equal(st.requestsCompressed, before.requestsCompressed + 1);
    const entry = st.recentRequests.at(-1);
    assert.equal(entry.status, 'compressed');
    assert.equal(entry.encoding, enc);
    assert.equal(entry.bytesIn, plain.length, 'bytesIn is the decompressed JSON size, not the gzip size');
    assert.equal(entry.bytesOut, up.raw.length);
    assert.ok(entry.saved > 0 && entry.saved <= plain.length - up.raw.length, 'saved is an honest token estimate from decompressed bytes');
  });
}

test('corrupt gzip body fails open: raw bytes and content-encoding forwarded untouched, never a 500', async () => {
  const before = await proxyStatus();
  const bad = Buffer.from('this is definitely not a gzip stream, just padding bytes ' + 'z'.repeat(200));
  const res = await encodedPost('/proxy/anthropic/v1/messages', bad, 'gzip');
  assert.notEqual(res.status, 500);
  assert.equal(res.status, 400, 'upstream status passed through');
  const up = lastSeen();
  assert.equal(up.headers['content-encoding'], 'gzip');
  assert.ok(up.raw.equals(bad), 'original bytes forwarded');
  const st = await proxyStatus();
  assert.equal(st.passthroughReasons.failOpen, before.passthroughReasons.failOpen + 1);
  assert.equal(st.failOpen, before.failOpen + 1);
  assert.equal(st.requestsCompressed, before.requestsCompressed);
});

test('already-small gzip body with nothing to compress is forwarded byte-for-byte with its encoding', async () => {
  const gz = zlibMod.gzipSync(Buffer.from('{"model":"claude-test","messages":[{"role":"user","content":"hi"}]}'));
  const before = await proxyStatus();
  const res = await encodedPost('/proxy/anthropic/v1/messages', gz, 'gzip');
  assert.notEqual(res.status, 500); // the mock upstream cannot parse gzip, so its own status is not asserted
  assert.equal(lastSeen().headers['content-encoding'], 'gzip');
  assert.ok(lastSeen().raw.equals(gz));
  assert.equal((await proxyStatus()).passthroughReasons.noSavings, before.passthroughReasons.noSavings + 1);
});

test('status exposes passthroughReasons and a bounded recentRequests ring with no credentials or prompt text', async () => {
  for (let i = 0; i < 10; i++) await encodedPost('/proxy/anthropic/v1/messages', zlibMod.gzipSync(Buffer.from('{"model":"m","messages":[]}')), 'gzip');
  const st = await proxyStatus();
  assert.deepEqual(Object.keys(st.passthroughReasons).sort(), ['disabled', 'failOpen', 'nonInspectRoute', 'noSavings', 'nonJson', 'overflow', 'unsupportedEncoding'].sort());
  assert.ok(st.recentRequests.length <= 8 && st.recentRequests.length > 0);
  for (const r of st.recentRequests) assert.deepEqual(Object.keys(r).sort(), ['bytesIn', 'bytesOut', 'encoding', 'path', 'provider', 'reason', 'saved', 'status', 'ts']);
  const dump = JSON.stringify(st);
  for (const s of [SECRET_KEY, SECRET_BEARER, SECRET_COOKIE, 'PROXYSECRET', 'search the internal documentation'.toLowerCase()]) assert.ok(!dump.toLowerCase().includes(s.toLowerCase()), 'no leak of ' + s.slice(0, 12));
  assert.ok(typeof st.requestsTotal === 'number' && st.mode, 'existing status fields intact');
  assert.ok(!/[\u2013\u2014]/.test(dump), 'no em or en dashes in status');
});

test('payback: a mid-burst compaction waits until it outweighs the cache re-write, a cold cache does not wait', () => {
  const big = (n, c) => Array.from({ length: n }, (_, i) => `row ${i} ` + c.repeat(70)).join('\n');
  // 10k tokens of old tool output, then a user paste of `paste` rows that would have to be written to the cache again.
  const convo = (paste) => {
    const m = [{ role: 'user', content: 'payback test' }];
    for (let i = 0; i < 4; i++) m.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'p' + i, name: 'Bash', input: { command: 'cat ' + i } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'p' + i, content: big(130, 'x') }] });
    m.push({ role: 'assistant', content: 'ok' }, { role: 'user', content: big(paste, 'y') });
    for (let i = 0; i < 3; i++) m.push({ role: 'assistant', content: 'ok' }, { role: 'user', content: 'next ' + i });
    return { model: 'm', system: 's', messages: m };
  };
  const run = (paste, store = P.createEpochStore(), t = 1000) => P.evictStale(convo(paste), 'anthropic', store, { profile: P.PROFILES.max, now: () => t });
  assert.equal(run(20).epochAdvanced, true, 'little to re-write: compact now');
  const store = P.createEpochStore();
  assert.equal(run(2000, store).epochAdvanced, false, 'a large re-write: wait');
  const later = run(2000, store, 1000 + 6 * 60000);
  assert.ok(later.epochAdvanced && later.ttlSweep, 'cache expired: compact for free');
  assert.equal(later.rewriteTokens, 0);
});

test('payback follows prices and chat length: a short chat waits, a long one trims sooner, the 1-hour cache asks for more', () => {
  const max = P.PROFILES.max, model = 'claude-opus-5-6';
  const at = (calls, extra = {}) => P.paybackFor(max, { model, calls, ...extra });
  assert.equal(Math.round(at(1)), 24, '(5 - 0.2) / 0.2');
  assert.ok(at(20) > at(60));
  assert.equal(at(60), at(500), 'the horizon is capped');
  assert.ok(at(60, { longCache: true }) > at(60));
  assert.equal(P.paybackFor(max, { model: 'unknown', calls: 60 }), max.payback);
  assert.ok(P.paybackFor(P.PROFILES.balanced, { model, calls: 500 }) >= 1, 'balanced never trims for less than it re-writes');
});

test('forks of one chat keep their own trim: parallel branches do not undo each other, and other tools do not reset the main chat', () => {
  const store = P.createEpochStore(), out = (n) => Array.from({ length: 120 }, (_, i) => `result ${n} line ${i} ${'x'.repeat(40)}`).join('\n');
  const chat = (turns, branch, from = 40) => {
    const messages = [{ role: 'user', content: 'fork test' }];
    for (let i = 0; i < turns; i++) {
      const who = i >= from ? branch : 'main';
      messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: `${who}${i}`, name: 'Bash', input: { command: `${who} ${i}` } }] });
      messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `${who}${i}`, content: out(who + i) }] });
    }
    return messages;
  };
  const send = (branch, turns, tools) => {
    const body = { model: 'claude-opus-5-6', system: 's', messages: chat(turns, branch), ...(tools ? { tools } : {}) };
    return { ...P.evictStale(body, 'anthropic', store, { profile: P.PROFILES.max, now: () => 1000 }), sent: JSON.stringify(body.messages) };
  };
  for (let t = 1; t <= 40; t++) send('main', t);
  let trims = 0; const last = {}, moved = { main: 0, forkA: 0, forkB: 0 };
  for (let t = 41; t <= 60; t++) for (const b of ['main', 'forkA', 'forkB']) {
    const r = send(b, t);
    if (r.epochAdvanced) trims++;
    else if (last[b] && !r.sent.startsWith(last[b].slice(0, -1))) moved[b]++;
    last[b] = r.sent;
  }
  assert.ok(trims <= 15, `a trim now and then, not on every turn (${trims} in 60)`);
  // A fork may move once to a trim the main chat made in their shared history (already cached), then stays put.
  assert.ok(Object.values(moved).every((n) => n <= 1), JSON.stringify(moved));
  // A side question with other tools has a cold cache of its own; the main chat after it is still warm.
  assert.equal(send('main', 61, [{ name: 'X', input_schema: {} }]).prefixSweep, true);
  const back = send('main', 61);
  assert.equal(back.prefixSweep, false);
  assert.ok(back.sent.startsWith(last.main.slice(0, -1)));
});
