import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as fx from './command-fixtures.mjs';

// One isolated OneContext home + project for this file (set before any OneContext module reads them).
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-fwv2-'));
const HOME = path.join(BASE, 'home'), PROJECT = path.join(BASE, 'project');
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(PROJECT, { recursive: true });
Object.assign(process.env, { ONECONTEXT_HOME: HOME, ONECONTEXT_PROJECT_DIR: PROJECT, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1', ONECONTEXT_BRAIN: '0' });
delete process.env.ONECONTEXT_RAW;
process.on('exit', () => fs.rmSync(BASE, { recursive: true, force: true }));

const { filterToolOutput } = await import('../src/core/firewall.mjs');
const { pruneRaw, savePage } = await import('../src/core/wiki.mjs');
const { handleMessage } = await import('../src/mcp/stdio.mjs');

const FOOTER_RE = /\[OneContext full redacted output: ([^\]]+)\]/; // the exact parser qa-hardening uses
function tmp(t, name = 'oc-fwv2-t-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const readResp = (filePath, content, startLine = 1) => {
  const n = content.split('\n').length;
  return { type: 'text', file: { filePath, content, numLines: n, startLine, totalLines: n } };
};
const bash = (command, stdout, extra = {}) => ({ toolName: 'Bash', toolInput: { command, ...extra }, toolResponse: { stdout, stderr: '', interrupted: false, isImage: false } });
const logText = (n, mark = -1) => Array.from({ length: n }, (_, i) => (i === mark ? `${i} ERROR needle found here` : `${i} info: request served in ${i % 97}ms by worker ${i % 13}`)).join('\n');

// ------------------------------------------------------------------ 1. raw-log Read exemption
test('Read of a OneContext raw/runs log is never compacted, with or without offset/limit', (t) => {
  const vaultDir = tmp(t);
  const projectRuns = path.join(tmp(t), 'repo', '.onecontext', 'raw', 'runs');
  const personalRuns = path.join(HOME, 'personal', 'raw', 'runs');
  const text = logText(900, 450);
  assert.ok(Buffer.byteLength(text) > 6144 * 4);
  for (const dir of [path.join(vaultDir, 'raw', 'runs'), projectRuns, personalRuns]) {
    fs.mkdirSync(dir, { recursive: true });
    const fp = path.join(dir, '1797574592263-70c6576a-bash.log');
    fs.writeFileSync(fp, text);
    for (const extra of [{}, { offset: 200 }, { offset: 1, limit: 400 }, { limit: 2000 }]) {
      const reads = {};
      for (let turn = 1; turn <= 2; turn++) { // a re-read is not deduped to a stub either
        const r = filterToolOutput({ toolName: 'Read', toolInput: { file_path: fp, ...extra }, toolResponse: readResp(fp, text), vaultDir, sessionId: 's1', reads, turn });
        assert.equal(r.modified, false, fp + ' ' + JSON.stringify(extra) + ' turn ' + turn);
      }
    }
  }
  // The same file outside raw/runs is still a data file and still summarized.
  const elsewhere = path.join(vaultDir, 'server.log');
  fs.writeFileSync(elsewhere, text);
  assert.equal(filterToolOutput({ toolName: 'Read', toolInput: { file_path: elsewhere }, toolResponse: readResp(elsewhere, text), vaultDir }).modified, true);
});

test('Read of a huge raw/runs log is paged with an offset hint instead of omitting middle lines', (t) => {
  const vaultDir = tmp(t);
  const dir = path.join(vaultDir, 'raw', 'runs');
  fs.mkdirSync(dir, { recursive: true });
  const fp = path.join(dir, 'huge-bash.log');
  const text = Array.from({ length: 6000 }, (_, i) => `line ${i} ` + 'x'.repeat(60)).join('\n');
  const r = filterToolOutput({ toolName: 'Read', toolInput: { file_path: fp }, toolResponse: readResp(fp, text), vaultDir });
  assert.equal(r.modified, true);
  const out = r.updatedToolOutput.file.content;
  const kept = out.split('\n').filter((l) => l.startsWith('line '));
  assert.equal(kept[0], 'line 0 ' + 'x'.repeat(60));
  kept.forEach((l, i) => assert.ok(l.startsWith(`line ${i} `), 'contiguous: no middle lines omitted'));
  assert.match(out, new RegExp(`Read with offset=${kept.length + 1}`));
  assert.ok(!/lines omitted/.test(out));
});

// ------------------------------------------------------------------ 2. pretty-printed raw for MCP / JSON
test('MCP / JSON raw output is stored pretty-printed so offset/limit paging works', (t) => {
  const vaultDir = tmp(t);
  const rows = Array.from({ length: 300 }, (_, i) => ({ id: 'row-' + i, name: 'Customer ' + i, plan: i % 2 ? 'pro' : 'free', notes: 'n'.repeat(40) }));
  const r = filterToolOutput({ toolName: 'mcp__dbhub__execute_sql', toolInput: { sql: 'select * from customers' }, vaultDir, toolResponse: { content: [{ type: 'text', text: JSON.stringify({ rows }) }] } });
  assert.equal(r.modified, true);
  const raw = fs.readFileSync(r.rawPath, 'utf8');
  assert.ok(raw.split('\n').length > 1000, 'one value per line');
  assert.deepEqual(JSON.parse(raw), { rows });
  const obj = { result: { items: Array.from({ length: 200 }, (_, i) => ({ key: 'k' + i, payload: { deep: { value: 'v'.repeat(30) + i } } })) } };
  const o = filterToolOutput({ toolName: 'mcp__some__tool', toolInput: {}, vaultDir, toolResponse: obj });
  assert.equal(o.modified, true);
  const raw2 = fs.readFileSync(o.rawPath, 'utf8');
  assert.ok(raw2.split('\n').length > 200);
  assert.deepEqual(JSON.parse(raw2), obj);
});

// ------------------------------------------------------------------ 3. per-command filters inside the firewall
test('Bash git diff goes through the command filter first; footer names the raw log and the search tool', (t) => {
  const vaultDir = tmp(t);
  const diff = fx.gitDiff();
  const r = filterToolOutput({ ...bash('git diff', diff), vaultDir });
  assert.equal(r.modified, true);
  assert.equal(r.mode, 'cmd_git-diff');
  const out = r.updatedToolOutput.stdout;
  assert.ok(out.includes('+  return validate(result);') && !out.includes('   const parsed = parse(input);'));
  assert.equal(FOOTER_RE.exec(out)[1], r.rawPath, 'the existing footer parser still gets the exact path');
  assert.match(out, /onecontext_search_output/);
  assert.equal(fs.readFileSync(r.rawPath, 'utf8'), diff);
  assert.deepEqual(Object.keys(r.updatedToolOutput), ['stdout', 'stderr', 'interrupted', 'isImage']);
  console.log('firewall git diff:', r.bytesBefore, '->', r.bytesAfter);
});

test('failing node --test through Bash keeps failures + summary; Codex shapes work too', (t) => {
  const vaultDir = tmp(t);
  const tap = fx.nodeTap();
  const r = filterToolOutput({ ...bash('TMPDIR=/tmp npm test', tap, { description: 'Run the test suite' }), vaultDir });
  assert.equal(r.mode, 'cmd_test');
  assert.match(r.updatedToolOutput.stdout, /not ok 121 - parses config 0/);
  assert.match(r.updatedToolOutput.stdout, /# fail 2/);
  assert.ok(r.bytesAfter < r.bytesBefore * 0.2);
  const c = filterToolOutput({ toolName: 'exec_command', toolInput: { cmd: 'ls -la' }, vaultDir, toolResponse: { output: fx.lsLa(), exit_code: 0 } });
  assert.equal(c.mode, 'cmd_ls');
  assert.equal(c.updatedToolOutput.exit_code, 0);
  assert.match(c.updatedToolOutput.output, /300 entries/);
  // jest writes to stderr: the filter runs on the larger stream.
  const j = filterToolOutput({ toolName: 'Bash', toolInput: { command: 'npx jest' }, vaultDir, toolResponse: { stdout: '', stderr: fx.jest(), interrupted: false, isImage: false } });
  assert.equal(j.mode, 'cmd_test');
  assert.match(j.updatedToolOutput.stderr, /Received: 4199/);
});

test('bypass: # onecontext:raw marker or ONECONTEXT_RAW=1 returns the output untouched', (t) => {
  const vaultDir = tmp(t);
  const diff = fx.gitDiff();
  assert.equal(filterToolOutput({ ...bash('git diff # onecontext:raw', diff), vaultDir }).modified, false);
  assert.equal(filterToolOutput({ ...bash('ONECONTEXT_RAW=1 git diff', diff), vaultDir }).modified, false);
  process.env.ONECONTEXT_RAW = '1';
  try { assert.equal(filterToolOutput({ ...bash('git diff', diff), vaultDir }).modified, false); } finally { delete process.env.ONECONTEXT_RAW; }
  assert.equal(filterToolOutput({ ...bash('git diff', diff), vaultDir }).modified, true);
});

// ------------------------------------------------------------------ 4. query-aware keep
test('query-aware keep: lines with distinctive terms from the command / description survive compaction (max 25)', (t) => {
  const vaultDir = tmp(t);
  const lines = Array.from({ length: 700 }, (_, i) => `${i} info: request served in ${i % 97}ms by worker ${i % 13}`);
  for (const i of [150, 222, 300, 345, 401, 480, 512, 610]) lines[i] = `${i} warn: checkout_service restarted after health probe`;
  const r = filterToolOutput({ ...bash('cat /var/log/app/server.log', lines.join('\n'), { description: 'Check whether checkout_service restarted' }), vaultDir });
  assert.equal(r.modified, true);
  for (const i of [150, 222, 300, 345, 401, 480, 512, 610]) assert.ok(r.updatedToolOutput.stdout.includes(`${i} warn: checkout_service restarted`), String(i));

  const many = Array.from({ length: 900 }, (_, i) => (i % 5 === 0 ? `${i}: const needleValue = ${i};` : `${i}: const other = ${i};`));
  const g = filterToolOutput({ ...bash('grep -rn needleValue src', many.join('\n')), vaultDir });
  const hits = g.updatedToolOutput.stdout.split('\n').filter((l) => l.includes('needleValue'));
  assert.ok(hits.length >= 25 && hits.length <= 36, String(hits.length)); // 25 asked lines plus those on the first and last page

  const html = '<html><head><title>Help center</title></head><body>' + Array.from({ length: 200 }, (_, i) => (i === 140
    ? '<p>Our refund window is 30 days from delivery for all unopened items.</p>'
    : `<p>Paragraph ${i} describes shipping options and carrier tracking details at length.</p>`)).join('') + '</body></html>';
  const w = filterToolOutput({ toolName: 'WebFetch', toolInput: { url: 'https://example.com/help', prompt: 'What is the refund window?' }, vaultDir, toolResponse: { bytes: html.length, code: 200, codeText: 'OK', result: html, durationMs: 5, url: 'https://example.com/help' } });
  assert.equal(w.modified, true);
  assert.match(w.updatedToolOutput.result, /refund window is 30 days/);
});

// ------------------------------------------------------------------ 5. repeats fold
test('repeats fold: a line seen 3+ times collapses to one line with (×N)', (t) => {
  const vaultDir = tmp(t);
  const lines = [];
  for (let i = 0; i < 400; i++) lines.push(`step ${i} compiled module_${i}`, 'warning: deprecated api used in build');
  const r = filterToolOutput({ ...bash('make all', lines.join('\n')), vaultDir });
  assert.equal(r.modified, true);
  const out = r.updatedToolOutput.stdout;
  assert.equal(out.split('warning: deprecated api used in build').length - 1, 1);
  assert.ok(out.includes('warning: deprecated api used in build (×400)'));
});

// ------------------------------------------------------------------ 6. pruneRaw keeps raw/runs logs bounded
test('pruneRaw also prunes old .log files in raw/runs (14 days, newest 500), cited logs exempt', (t) => {
  const vault = path.join(tmp(t), '.onecontext');
  const runs = path.join(vault, 'raw', 'runs');
  fs.mkdirSync(runs, { recursive: true });
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(runs, `old-${i}-bash.log`), 'x');
  const old = Date.now() / 1000 - 30 * 86400;
  for (let i = 0; i < 5; i++) fs.utimesSync(path.join(runs, `old-${i}-bash.log`), old, old);
  for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(runs, `new-${i}-bash.log`), 'x');
  savePage(vault, { scope: 'project', projectId: 'demo', type: 'knowledge', slug: 'cites-log', title: 'Cites a log', status: 'verified', body: '# c', evidence: [path.join('raw', 'runs', 'old-0-bash.log')] });
  assert.equal(pruneRaw(vault).removed, 4, 'four uncited logs older than 14 days');
  assert.ok(fs.existsSync(path.join(runs, 'old-0-bash.log')));
  assert.equal(pruneRaw(vault, { maxLogs: 4 }).removed, 6, 'newest-N cap on logs');
  assert.equal(fs.readdirSync(runs).filter((f) => f.endsWith('.log')).length, 5);
});

// ------------------------------------------------------------------ 7. onecontext_search_output MCP tool
async function callTool(name, args) {
  return (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;
}
test('onecontext_search_output finds lines with ±context in a raw log by path or basename; rejects anything outside raw/runs', async (t) => {
  const tools = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools;
  const tool = tools.find((x) => x.name === 'onecontext_search_output');
  assert.ok(tool, 'listed');
  assert.ok(tool.description.length < 300, String(tool.description.length));
  assert.deepEqual(tool.inputSchema.required, ['id_or_path', 'query']);

  const runs = path.join(PROJECT, '.onecontext', 'raw', 'runs');
  fs.mkdirSync(runs, { recursive: true });
  const name = '1797574592263-aaaa-bash.log';
  const fp = path.join(runs, name);
  fs.writeFileSync(fp, logText(300, 150));
  const r = await callTool('onecontext_search_output', { id_or_path: name, query: 'needle', context: 1 });
  assert.ok(!r.isError, r.content[0].text);
  const text = r.content[0].text;
  assert.match(text, /^151: 150 ERROR needle found here$/m);
  assert.match(text, /^150- 149 info:/m);
  assert.match(text, /^152- 151 info:/m);
  assert.match(text, /1 matching line/);

  const abs = await callTool('onecontext_search_output', { id_or_path: fp, query: 'NEEDLE' });
  assert.ok(!abs.isError && /151: 150 ERROR needle/.test(abs.content[0].text), 'absolute path + case-insensitive');

  const capped = await callTool('onecontext_search_output', { id_or_path: name, query: 'info', context: 0, max_lines: 10 });
  assert.equal(capped.content[0].text.split('\n').filter((l) => /^\d+: /.test(l)).length, 10);
  assert.match(capped.content[0].text, /299 matching lines/);

  const personalRuns = path.join(HOME, 'personal', 'raw', 'runs');
  fs.mkdirSync(personalRuns, { recursive: true });
  fs.writeFileSync(path.join(personalRuns, 'p-1-bash.log'), 'alpha\nbeta needle\ngamma\n');
  assert.match((await callTool('onecontext_search_output', { id_or_path: 'p-1-bash.log', query: 'needle' })).content[0].text, /2: beta needle/);

  const outside = path.join(BASE, 'secret.txt');
  fs.writeFileSync(outside, 'needle\n');
  fs.symlinkSync(outside, path.join(runs, 'link-bash.log'));
  for (const bad of ['../../secret.txt', outside, '/etc/hosts', path.join(runs, '..', '..', 'wiki', 'index.md'), 'link-bash.log', path.join(runs, 'link-bash.log'), 'missing.log']) {
    const res = await callTool('onecontext_search_output', { id_or_path: bad, query: 'needle' });
    assert.equal(res.isError, true, bad);
  }
  assert.equal((await callTool('onecontext_search_output', { id_or_path: name, query: '' })).isError, true);
});
