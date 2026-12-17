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
function mockUpstream(provider) {
  return http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      seen.push({ provider, method: req.method, url: req.url, headers: req.headers, raw });
      let body = null; try { body = JSON.parse(raw.toString('utf8')); } catch { /* malformed on purpose */ }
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

  // Turn B: 12 messages, 3 images outside the last 8 (indices 0, 2) plus one more image at 2: epoch advances.
  const b = conversation(12, { images: [0, 2] });
  b[2].content.push(structuredClone(IMG));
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
  c[2].content.push(structuredClone(IMG));
  const upC = await send(c);
  assert.equal((await statusOf()).epochsAdvanced, epochs0 + 1);
  assert.equal(JSON.stringify(upC.slice(0, 12)), JSON.stringify(upB.slice(0, 12)));

  // Turn D: big tool outputs drift out of the window (>= 12k tokens): the epoch advances once more.
  const d = conversation(22, { images: [0, 2], toolResults: [6, 8, 10, 12] });
  d[2].content.push(structuredClone(IMG));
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
  e[2].content.push(structuredClone(IMG));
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
  assert.deepEqual(await (await fetch(url + '/api/health')).json(), { ok: true, localOnly: true, host: '127.0.0.1', port: daemon.port, pid: process.pid, version: '0.4.21' });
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
