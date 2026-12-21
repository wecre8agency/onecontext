import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-proxy-res-'));
Object.assign(process.env, {
  ONECONTEXT_HOME: path.join(base, 'home'), ONECONTEXT_DB_SYNC: '0', ONECONTEXT_CLOUD_SYNC: '0', ONECONTEXT_NO_BROWSER: '1',
  HOME: path.join(base, 'user'),
});
fs.mkdirSync(process.env.HOME, { recursive: true });
const P = await import('../src/core/proxy.mjs');

const big = (tag) => (tag + ' line of tool output that is long enough to count\n').repeat(400);

function readConversation() {
  // Turn 1 reads notes.md in full; many tool rounds later the firewall answers a re-read with a dedupe stub.
  const msgs = [{ role: 'user', content: [{ type: 'text', text: 'start the task' }] }];
  msgs.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: '/repo/docs/notes.md' } }] });
  msgs.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-1', content: big('NOTES') }] });
  for (let i = 0; i < 12; i++) {
    msgs.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'sh-' + i, name: 'Bash', input: { command: 'run ' + i } }] });
    msgs.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'sh-' + i, content: big('SHELL' + i) }] });
  }
  msgs.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'read-2', name: 'Read', input: { file_path: '/repo/docs/notes.md' } }] });
  msgs.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-2',
    content: '[OneContext Read dedupe: notes.md is unchanged since turn 1 (400 lines, sha abcd1234) and is already in your context above. Call Read once more on this file if you need the full text repeated.]' }] });
  return msgs;
}

test('a Read that a later dedupe stub points back to is never evicted; other old outputs are', () => {
  const store = P.createEpochStore();
  const body = { system: 'resilience test', messages: readConversation() };
  const st = P.evictStale(body, 'anthropic', store, { profile: P.PROFILES.balanced, now: () => 1000 });
  assert.equal(st.epochAdvanced, true);
  const notes = body.messages[2].content[0].content;
  assert.match(notes, /^NOTES line/, 'the read the stub refers to stays whole');
  assert.doesNotMatch(notes, /compacted from/);
  const shell0 = body.messages[4].content[0].content;
  assert.match(shell0, /compacted from/, 'an ordinary old shell output is still compacted');

  // Replay on the next turn keeps the same decision, so the cached prefix is byte-identical.
  const next = { system: 'resilience test', messages: [...readConversation(), { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, { role: 'user', content: [{ type: 'text', text: 'go on' }] }] };
  P.evictStale(next, 'anthropic', store, { profile: P.PROFILES.balanced, now: () => 2000 });
  assert.equal(JSON.stringify(next.messages.slice(0, 5)), JSON.stringify(body.messages.slice(0, 5)));
});

test('stubTargets maps stub file names to the latest full Read call', () => {
  const msgs = readConversation();
  const ids = P.stubTargets(msgs, 'anthropic', 20, msgs.length - 3);
  assert.deepEqual([...ids], ['read-1']);
});

test('proxy retries a network failure before any response instead of returning 502', async () => {
  // First connection is reset without a response; the second one answers.
  let hits = 0;
  const up = net.createServer((sock) => {
    hits++;
    if (hits === 1) { sock.destroy(); return; }
    sock.once('data', () => {
      const body = JSON.stringify({ ok: true, hits });
      sock.end('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ' + Buffer.byteLength(body) + '\r\nconnection: close\r\n\r\n' + body);
    });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  process.env.ONECONTEXT_PROXY_ANTHROPIC_UPSTREAM = 'http://127.0.0.1:' + up.address().port;
  const proxy = P.createProxy({ getMode: () => 'balanced' });
  const srv = http.createServer((req, res) => { if (!proxy.handle(req, res, new URL(req.url, 'http://x'))) { res.writeHead(404); res.end(); } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch('http://127.0.0.1:' + srv.address().port + '/proxy/anthropic/v1/messages', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'test' },
      body: JSON.stringify({ model: 'm', max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, hits: 2 });
    assert.equal(proxy.status().stats?.upstreamRetries ?? hits - 1, 1);
  } finally { srv.close(); up.close(); }
});

test('retry delays back off and stay bounded', () => {
  const d = [0, 1, 2, 3, 4].map((n) => P.retryDelayMs(n));
  for (let i = 1; i < d.length; i++) assert.ok(d[i] > d[i - 1] * 1.4, 'grows: ' + d);
  assert.ok(d.reduce((a, b) => a + b, 0) < 20000, 'whole retry window under 20s');
});
