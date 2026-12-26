// The proxy may only drop text it can give back, must keep outputs still in use, and must count re-fetches and money honestly.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as P from '../src/core/proxy.mjs';
import { createOriginalStore, pruneOriginals, ORIGINAL_REF, ORIGINALS_DIR } from '../src/core/proxy-originals.mjs';
import { priceOf, usdSaved } from '../src/core/pricing.mjs';
import { openIndexDb, getSavings, formatSavings } from '../src/core/index-db.mjs';
import { processEvent } from '../src/core/compiler.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let home, oldHome;
beforeEach(() => {
  oldHome = process.env.ONECONTEXT_HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-recovery-'));
  process.env.ONECONTEXT_HOME = home;
});
afterEach(() => {
  if (oldHome === undefined) delete process.env.ONECONTEXT_HOME; else process.env.ONECONTEXT_HOME = oldHome;
  fs.rmSync(home, { recursive: true, force: true });
});

const big = (tag, n = 120) => Array.from({ length: n }, (_, i) => `${tag} line ${i} ` + 'x'.repeat(60)).join('\n');
/** An Anthropic conversation from [name, input, output] steps. */
function convo(steps) {
  const messages = [{ role: 'user', content: 'start' }];
  steps.forEach(([name, input, output], i) => {
    messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: 't' + i, name, input }] });
    messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't' + i, content: output }] });
  });
  return { model: 'model-without-a-price', system: 's', messages }; // fixed payback: these chats are only a few calls long
}
const filler = (n, from = 0) => Array.from({ length: n }, (_, i) => ['Bash', { command: 'echo ' + (i + from) }, big('filler' + (i + from))]);
const resultOf = (body, id) => body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.tool_use_id === id).content;
const evict = (body, store, save) => P.evictStale(body, 'anthropic', store, { profile: P.PROFILES.max, save });

test('every compacted output links to its full original, and the stub is identical on the next turn', () => {
  const originals = createOriginalStore({ home });
  const store = P.createEpochStore();
  const steps = filler(12);
  const first = convo(steps);
  const st = evict(first, store, originals.save);
  assert.ok(st.epochAdvanced && st.newTexts > 0);
  const stub = resultOf(first, 't0');
  const file = stub.match(/(\/\S+proxy-outputs\/[0-9a-f]{20}\.txt)/)[1];
  assert.equal(fs.readFileSync(file, 'utf8'), steps[0][2], 'the original is complete');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // A restarted daemon has no memory, but the same text must give the same stub or the cache breaks.
  const next = convo([...steps, ['Bash', { command: 'pwd' }, '/repo']]);
  evict(next, store, createOriginalStore({ home }).save);
  assert.equal(resultOf(next, 't0'), stub);
});

test('secrets are redacted before an original reaches the disk', () => {
  const secret = 'ghp_' + 'a1B2c3D4e5'.repeat(4).slice(0, 36);
  const file = createOriginalStore({ home }).save(`token=${secret}\n` + big('log'));
  assert.ok(!fs.readFileSync(file, 'utf8').includes(secret));
});

test('text that cannot be saved is never cut', () => {
  const body = convo(filler(12));
  const st = evict(body, P.createEpochStore(), () => null);
  assert.equal(st.textBytes, 0);
  assert.equal(resultOf(body, 't0'), big('filler0'));
});

test('the file being edited and an unfixed failure stay whole; a fixed failure does not', () => {
  const originals = createOriginalStore({ home });
  const source = big('source'), failure = 'Exit code 1\n' + big('assert');
  const steps = [
    ['Read', { file_path: '/repo/src/app.mjs' }, source],
    ['Bash', { command: 'npm test' }, failure],
    ...filler(8),
    ['Edit', { file_path: '/repo/src/app.mjs', old_string: 'a', new_string: 'b' }, 'ok'],
    ...filler(3, 50),
  ];
  const open = convo(steps);
  evict(open, P.createEpochStore(), originals.save);
  assert.equal(resultOf(open, 't0'), source, 'the file under edit');
  assert.equal(resultOf(open, 't1'), failure, 'the failure still open');
  assert.match(resultOf(open, 't2'), ORIGINAL_REF, 'unrelated output is compacted');

  const fixed = convo([...steps, ['Bash', { command: 'npm test' }, 'all passed']]);
  evict(fixed, P.createEpochStore(), originals.save);
  assert.match(resultOf(fixed, 't1'), ORIGINAL_REF, 'the same command passed later');
});

test('re-fetches are counted once each: a saved original opened, and the same call made again', () => {
  const originals = createOriginalStore({ home });
  const store = P.createEpochStore();
  const steps = filler(12);
  const first = convo(steps);
  evict(first, store, originals.save);
  const file = resultOf(first, 't0').match(/(\/\S+proxy-outputs\/[0-9a-f]{20}\.txt)/)[1];
  steps.push(['Read', { file_path: file }, 'x'], ['Bash', { command: 'echo 1' }, 'x'], ['Bash', { command: 'new' }, 'x']);
  const second = evict(convo(steps), store, originals.save);
  assert.deepEqual([second.links, second.repeats], [1, 1]);
  steps.push(['Bash', { command: 'other' }, 'x']);
  const third = evict(convo(steps), store, originals.save);
  assert.deepEqual([third.links, third.repeats], [0, 0], 'not counted again on later turns');
});

test('a re-fetch with a different command is counted by its content; new or still visible text is not', () => {
  const originals = createOriginalStore({ home });
  const store = P.createEpochStore();
  const steps = filler(12);
  evict(convo(steps), store, originals.save);
  const numbered = big('filler0').split('\n').slice(20, 60).map((l, i) => `${i + 21}\t${l}`).join('\n');
  steps.push(['Bash', { command: 'sed -n 21,60p a.txt' }, numbered], ['Bash', { command: 'cat new.txt' }, big('new')],
    ['Bash', { command: 'tail b.txt' }, big('filler11').split('\n').slice(-30).join('\n')]);
  const st = evict(convo(steps), store, originals.save);
  assert.deepEqual([st.links, st.repeats], [0, 1]);
});

test('a restart keeps every trim: same bytes, no second cache re-write, and no chat text in the state file', () => {
  const originals = createOriginalStore({ home });
  const file = path.join(home, 'proxy-state.json');
  const steps = filler(12);
  assert.ok(evict(convo(steps), P.createEpochStore(256, { file }), originals.save).epochAdvanced);
  steps.push(['Bash', { command: 'pwd' }, '/repo']);
  const restarted = convo(steps), forgot = convo(steps);
  const kept = evict(restarted, P.createEpochStore(256, { file }), createOriginalStore({ home }).save);
  assert.equal(kept.epochAdvanced, false);
  assert.equal(kept.rewriteTokens, 0);
  assert.match(resultOf(restarted, 't0'), ORIGINAL_REF, 'still compacted');
  assert.ok(evict(forgot, P.createEpochStore(), originals.save).rewriteTokens > 0, 'without the file the cache is written again');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /filler|echo|start/);
  fs.writeFileSync(file, '{broken');
  assert.equal(P.createEpochStore(256, { file }).size, 0, 'a damaged file starts empty');
});

test('trim state older than a day is dropped', () => {
  const file = path.join(home, 'proxy-state.json');
  const a = P.createEpochStore(256, { file });
  a.set('old', { evictedUpToIndex: 3, lastSeenAt: Date.now() - 25 * 3600e3 });
  a.set('new', { evictedUpToIndex: 3, lastSeenAt: Date.now() });
  const b = P.createEpochStore(256, { file });
  assert.ok(b.get('new') && !b.get('old'));
});

test('old originals are pruned by age and count', () => {
  const { save, dir } = createOriginalStore({ home });
  const files = ['a', 'b', 'c'].map((t) => save(big(t)));
  const old = new Date(Date.now() - 20 * 864e5);
  fs.utimesSync(files[0], old, old);
  assert.equal(pruneOriginals(home).removed, 1);
  assert.equal(pruneOriginals(home, { maxFiles: 1 }).removed, 1);
  assert.equal(fs.readdirSync(dir).length, 1);
  assert.equal(path.basename(dir), ORIGINALS_DIR);
});

test('money: cached text is worth a cache read, and a re-write can cost more than it saves', () => {
  assert.equal(usdSaved({ model: 'claude-opus-5-6', savedTokens: 1e6 }), 0.2);
  assert.equal(usdSaved({ model: 'claude-opus-5-6', savedTokens: 1e6, cacheExpired: true }), 5);
  assert.ok(usdSaved({ model: 'claude-opus-5-6', savedTokens: 10000, rewriteTokens: 50000 }) < 0);
  assert.equal(usdSaved({ model: 'some-other-model', savedTokens: 1e6 }), null, 'never guess a price');
  assert.deepEqual(priceOf('claude-opus-5-6[1m]'), [4, 0.2]);
});

test('totals: images by real tokens, money and re-fetches; the status line shows the same net', () => {
  const db = openIndexDb();
  processEvent(db, { type: 'firewall', scope: 'personal', bytesIn: 40000, bytesOut: 4000, estTokensSaved: 9000 });
  // 4 MB of base64 that the model really reads as 20k tokens.
  processEvent(db, { type: 'proxy_compress', scope: 'personal', bytesIn: 5e6, bytesOut: 4e6, estTokensSaved: 60000,
    detail: { sentTokens: 20000, usdSaved: 0.5, outputsCompacted: 20, linkOpens: 1, repeatFetches: 1 } });
  processEvent(db, { type: 'proxy_compress', scope: 'personal', bytesIn: 80000, bytesOut: 40000, estTokensSaved: 10000, detail: {} });
  const s = getSavings(db);
  db.close?.();
  assert.equal(s.net, 79000);
  assert.equal(s.withOneContext, 1000 + 20000 + 10000);
  assert.equal(s.withoutOneContext - s.withOneContext, s.net);
  assert.deepEqual(s.money, { usd: 0.5, pricedCalls: 1, calls: 2 });
  assert.deepEqual(s.refetches, { count: 2, links: 1, repeats: 1, compacted: 20, rate: 10 });
  assert.match(formatSavings(s), /\$0\.50 at API list prices.*1 of 2/);
  const line = spawnSync(process.execPath, [path.join(ROOT, 'src/hooks/statusline.mjs')], { input: '{}', encoding: 'utf8', env: { ...process.env, ONECONTEXT_PORT: '1' } }).stdout;
  assert.match(line, /79k saved/);
  assert.ok(line.includes(`(${Math.round(s.percentSaved)}%)`), line);
});
