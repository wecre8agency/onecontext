import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { filterToolOutput, unifiedLineDiff, structuredSummary, readKindOf } from '../src/core/firewall.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOKS = path.join(ROOT, 'src', 'hooks');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'core', 'firewall.mjs'), 'utf8');
const noDashes = (s) => assert.ok(!/[–—]/.test(String(s)), 'no en or em dashes in output');
const pct = (r) => (100 * (1 - r.bytesAfter / r.bytesBefore)).toFixed(1) + '%';

function tmp(t, name = 'oc-readfw-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function mkEnv(t) {
  const base = tmp(t, 'oc-readfw-e2e-');
  const home = path.join(base, 'home'), project = path.join(base, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  return { base, home, project, env: { ...process.env, ONECONTEXT_HOME: home, ONECONTEXT_PROJECT_DIR: project, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1', ONECONTEXT_BRAIN: '0' } };
}
function hook(name, payload, env) {
  const r = spawnSync(process.execPath, [path.join(HOOKS, name + '.mjs')], { env, cwd: env.ONECONTEXT_PROJECT_DIR, input: JSON.stringify(payload), encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}
/** Claude Code's real Read tool_response shape (from session transcripts). */
const readResp = (filePath, content, startLine = 1) => {
  const n = content.split('\n').length;
  return { type: 'text', file: { filePath, content, numLines: n, startLine, totalLines: n } };
};
const readPayload = (sid, filePath, content, extra = {}) => ({
  session_id: sid, hook_event_name: 'PostToolUse', tool_name: 'Read', cwd: path.dirname(filePath),
  tool_input: { file_path: filePath, ...extra }, tool_response: readResp(filePath, content),
});
/** Apply a unified diff produced by unifiedLineDiff to the old text (proves the diff is exact). */
function applyDiff(oldText, diffText) {
  const a = oldText.split('\n'), out = [];
  let i = 0;
  const lines = diffText.split('\n');
  for (let k = 0; k < lines.length; k++) {
    const h = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(lines[k]);
    if (!h) continue;
    const start = Number(h[1]) - 1;
    while (i < start) out.push(a[i++]);
    for (k++; k < lines.length && !lines[k].startsWith('@@ '); k++) {
      const t = lines[k][0], body = lines[k].slice(1);
      if (t === ' ') { assert.equal(a[i], body); out.push(a[i++]); } else if (t === '-') { assert.equal(a[i], body); i++; } else if (t === '+') out.push(body);
    }
    k--;
  }
  while (i < a.length) out.push(a[i++]);
  return out.join('\n');
}

// ------------------------------------------------------------------ 1. Read dedupe (E2E through the hook)
test('Read: first read lossless, identical re-read stubbed, immediate retry lossless again', (t) => {
  const { env, project } = mkEnv(t);
  const file = path.join(project, 'firewall.mjs');
  const sid = 'sess-read-dedupe';
  assert.equal(hook('post-tool-use', readPayload(sid, file, SOURCE), env), null, 'first read untouched');
  const second = hook('post-tool-use', readPayload(sid, file, SOURCE), env);
  const out = second.hookSpecificOutput.updatedToolOutput;
  assert.equal(second.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.deepEqual(Object.keys(out), ['type', 'file']);
  assert.deepEqual(Object.keys(out.file), ['filePath', 'content', 'numLines', 'startLine', 'totalLines']);
  assert.equal(out.type, 'text');
  assert.equal(out.file.filePath, file);
  assert.equal(out.file.numLines, SOURCE.split('\n').length);
  assert.match(out.file.content, /^\[OneContext Read dedupe: firewall\.mjs is unchanged since turn 0 \(\d+ lines, sha [0-9a-f]{8}\) and is already in your context above\. Call Read once more on this file if you need the full text repeated\.\]$/);
  noDashes(out.file.content);
  const saved = 1 - JSON.stringify(out).length / JSON.stringify(readResp(file, SOURCE)).length;
  assert.ok(saved > 0.97, 'stub saves > 97%: ' + saved);
  t.diagnostic(`read_dedupe on ${SOURCE.length} B source: ${(saved * 100).toFixed(1)}% saved`);
  assert.equal(hook('post-tool-use', readPayload(sid, file, SOURCE), env), null, 'escape hatch: full text on immediate retry');
  assert.ok(hook('post-tool-use', readPayload(sid, file, SOURCE), env), 'later re-read dedupes again');
  // Other sessions, other offsets/limits and subagents never see this session's fingerprints.
  assert.equal(hook('post-tool-use', readPayload('sess-other', file, SOURCE), env), null);
  assert.equal(hook('post-tool-use', readPayload(sid, file, SOURCE, { offset: 10, limit: 2000 }), env), null);
  assert.equal(hook('post-tool-use', { ...readPayload(sid, file, SOURCE), agent_id: 'sub-1' }, env), null);
  // Telemetry: firewall events carry the read mode.
  const queue = fs.readFileSync(path.join(env.ONECONTEXT_HOME, 'queue.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'firewall');
  assert.ok(queue.length >= 2);
  assert.deepEqual(queue[0].detail, { tool: 'Read', mode: 'read_dedupe', sessionId: sid, agentId: null });
  assert.ok(queue[0].bytesIn > queue[0].bytesOut && queue[0].estTokensSaved > 1000);
});

test('Read: small files, images, notebooks and lossless tools are never touched', (t) => {
  const vaultDir = tmp(t);
  const reads = {};
  const small = 'export const a = 1;\n'.repeat(50);
  const args = (toolResponse, toolName = 'Read') => ({ toolName, toolInput: { file_path: '/repo/a.mjs' }, toolResponse, vaultDir, sessionId: 's', reads });
  for (let i = 0; i < 3; i++) assert.equal(filterToolOutput(args(readResp('/repo/a.mjs', small))).modified, false);
  const image = { type: 'image', file: { base64: 'iVBOR'.repeat(5000), type: 'image/png', originalSize: 25000 } };
  for (let i = 0; i < 3; i++) assert.equal(filterToolOutput(args(image)).modified, false);
  assert.equal(filterToolOutput(args({ type: 'notebook', file: { filePath: '/repo/n.ipynb', cells: [{ source: 'x'.repeat(9000) }] } })).modified, false);
  assert.equal(filterToolOutput(args([{ type: 'image', source: { data: 'x'.repeat(9000) } }])).modified, false);
  const big = readResp('/repo/a.mjs', SOURCE);
  for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'read_file']) {
    for (let i = 0; i < 3; i++) assert.equal(filterToolOutput(args(big, tool)).modified, false, tool);
  }
  // Without a session, Read never dedupes.
  for (let i = 0; i < 3; i++) assert.equal(filterToolOutput({ toolName: 'Read', toolInput: { file_path: '/repo/a.mjs' }, toolResponse: big, vaultDir }).modified, false);
});

// ------------------------------------------------------------------ 2. Modified re-read = unified diff
test('Read: small edit becomes an exact unified diff; a large rewrite stays lossless', (t) => {
  const { env, project } = mkEnv(t);
  const file = path.join(project, 'firewall.mjs');
  const sid = 'sess-read-diff';
  assert.equal(hook('post-tool-use', readPayload(sid, file, SOURCE), env), null);
  const lines = SOURCE.split('\n');
  const v2lines = [...lines];
  v2lines[40] = '  // a changed comment line';
  v2lines.splice(200, 0, 'const added = true;', 'const alsoAdded = 2;');
  v2lines.splice(400, 1);
  const v2 = v2lines.join('\n');
  const r = hook('post-tool-use', readPayload(sid, file, v2), env);
  const content = r.hookSpecificOutput.updatedToolOutput.file.content;
  assert.match(content, /^\[OneContext Read diff: firewall\.mjs changed since turn 0 \(\+3\/-2 lines; unchanged lines are in your earlier Read above\)\]\n@@ -/);
  assert.equal(applyDiff(SOURCE, content.split('\n').slice(1).join('\n')), v2, 'diff reproduces the new file exactly');
  const saved = 1 - content.length / v2.length;
  t.diagnostic(`read_diff (3 small edits in ${v2.length} B): ${(saved * 100).toFixed(1)}% saved`);
  assert.ok(saved > 0.9);
  noDashes(content);
  // Unchanged re-read of v2 now dedupes against the diffed version.
  assert.match(hook('post-tool-use', readPayload(sid, file, v2), env).hookSpecificOutput.updatedToolOutput.file.content, /^\[OneContext Read dedupe:/);
  // A rewrite of more than 45% passes through untouched (after the stub, the retry is lossless anyway, so re-arm first).
  hook('post-tool-use', readPayload(sid, file, v2), env);
  const rewritten = v2lines.map((l, i) => (i % 2 ? l + ' // rewritten ' + i : l)).join('\n');
  assert.equal(hook('post-tool-use', readPayload(sid, file, rewritten), env), null);
});

test('unifiedLineDiff is exact on random edits and fast on a 4000-line file', () => {
  const base = Array.from({ length: 4000 }, (_, i) => `line ${i} ${'x'.repeat(i % 37)}`);
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let round = 0; round < 20; round++) {
    const next = [...base];
    for (let e = 0; e < 30; e++) {
      const at = rnd(next.length), op = rnd(3);
      if (op === 0) next.splice(at, 1); else if (op === 1) next.splice(at, 0, 'inserted ' + e); else next[at] = 'changed ' + e;
    }
    const started = process.hrtime.bigint();
    const d = unifiedLineDiff(base.join('\n'), next.join('\n'), { context: 2 });
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 400, 'diff took ' + ms + ' ms');
    assert.equal(applyDiff(base.join('\n'), d.text), next.join('\n'));
  }
  assert.equal(unifiedLineDiff('a\nb', 'c\nd', { maxEdits: 1 }), null, 'bounded: too many edits gives up');
});

// ------------------------------------------------------------------ 3. Compaction resets the read cache
test('PostCompact and SessionStart(compact) reset Read dedupe so the next Read is lossless', (t) => {
  const { env, project } = mkEnv(t);
  const file = path.join(project, 'firewall.mjs');
  for (const [sid, reset] of [['sess-postcompact', () => hook('post-compact', { session_id: 'sess-postcompact', trigger: 'auto', compact_summary: 'summary' }, env)],
    ['sess-startcompact', () => hook('session-start', { session_id: 'sess-startcompact', source: 'compact', cwd: project }, env)],
    ['sess-clear', () => hook('session-start', { session_id: 'sess-clear', source: 'clear', cwd: project }, env)]]) {
    hook('post-tool-use', readPayload(sid, file, SOURCE), env);
    reset();
    const state = JSON.parse(fs.readFileSync(path.join(env.ONECONTEXT_HOME, 'sessions', sid + '.json'), 'utf8'));
    assert.deepEqual(state.reads, {}, sid);
    assert.equal(hook('post-tool-use', readPayload(sid, file, SOURCE), env), null, sid + ': lossless after reset');
    assert.ok(hook('post-tool-use', readPayload(sid, file, SOURCE), env), sid + ': dedupe resumes afterwards');
  }
});

test('Read dedupe expires after 15 prompt turns (old tool results may have been cleared)', (t) => {
  const vaultDir = tmp(t);
  const reads = {};
  const args = (turn) => ({ toolName: 'Read', toolInput: { file_path: '/repo/x.mjs' }, toolResponse: readResp('/repo/x.mjs', SOURCE), vaultDir, sessionId: 's', reads, turn });
  assert.equal(filterToolOutput(args(1)).modified, false);
  assert.equal(filterToolOutput(args(16)).modified, true);
  filterToolOutput(args(16));
  assert.equal(filterToolOutput(args(40)).modified, false, 'stale: full text');
});

// ------------------------------------------------------------------ 4. Giant data files
test('Read: giant .log / package-lock.json / .csv compact on first read, unless limit <= 200', (t) => {
  const vaultDir = tmp(t);
  const reads = {};
  const log = Array.from({ length: 2000 }, (_, i) => (i === 1234 ? '2026-12-17T10:00:00Z ERROR db: connection refused (pool exhausted)' : `2026-12-17T10:00:${String(i % 60).padStart(2, '0')}Z INFO request ${i} served in ${i % 90} ms`)).join('\n');
  const lock = JSON.stringify({ name: 'app', version: '1.0.0', lockfileVersion: 3, requires: true, packages: Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`node_modules/pkg-${i}`, { version: `1.${i}.0`, resolved: `https://registry.npmjs.org/pkg-${i}/-/pkg-${i}-1.${i}.0.tgz`, integrity: 'sha512-' + 'A'.repeat(86), license: 'MIT' }])) }, null, 2);
  const csv = ['id,email,plan,mrr,created_at', ...Array.from({ length: 900 }, (_, i) => `${i},user${i}@example.com,${i % 3 ? 'pro' : 'team'},${i * 3},2026-11-${String(1 + (i % 28)).padStart(2, '0')}`)].join('\n');
  const cases = [['/data/app.log', log, /ERROR db: connection refused/], ['/repo/package-lock.json', lock, /lockfileVersion/], ['/data/users.csv', csv, /^headers: id,email,plan,mrr,created_at$/m]];
  for (const [fp, text, keep] of cases) {
    const r = filterToolOutput({ toolName: 'Read', toolInput: { file_path: fp }, toolResponse: readResp(fp, text), vaultDir, sessionId: 's', reads });
    assert.equal(r.modified, true, fp);
    assert.equal(r.mode, 'data_compact');
    const c = r.updatedToolOutput.file.content;
    assert.match(c, keep, fp);
    assert.ok(c.includes('[OneContext data summary: ') && c.includes('-> full file: ' + fp), fp);
    assert.ok(r.bytesAfter < r.bytesBefore * 0.2, fp + ' ' + pct(r));
    t.diagnostic(`data_compact ${path.basename(fp)} (${text.length} B): ${pct(r)} saved`);
    noDashes(c);
    // Immediate re-read after a summary: full text (escape hatch).
    assert.equal(filterToolOutput({ toolName: 'Read', toolInput: { file_path: fp }, toolResponse: readResp(fp, text), vaultDir, sessionId: 's', reads }).modified, false, fp);
    // An explicit small window is always lossless, even on first read.
    assert.equal(filterToolOutput({ toolName: 'Read', toolInput: { file_path: fp, offset: 1, limit: 150 }, toolResponse: readResp(fp, text), vaultDir, sessionId: 's2', reads: {} }).modified, false, fp);
  }
  assert.equal(readKindOf('/repo/package.json', 50000), 'source');
  assert.equal(readKindOf('/repo/tsconfig.json', 50000), 'source');
  assert.equal(readKindOf('/repo/data.json', 50000), 'data');
  assert.equal(readKindOf('/repo/data.json', 5000), 'source');
  assert.equal(readKindOf('/repo/app.min.js', 9000), 'data');
  assert.equal(readKindOf('/repo/app.js', 900000), 'source');
});

// ------------------------------------------------------------------ 5. MCP SQL rows
const ROWS = Array.from({ length: 200 }, (_, i) => ({ id: `01a2${String(i).padStart(4, '0')}-aaaa-bbbb-cccc-${String(i).padStart(12, '0')}`, org_id: '0197452d-bb80-773a-bb76-de67fa90573f', status: i % 7 ? 'completed' : 'failed', credits: i * 13, model: 'seedance-2.5', prompt: `Shot ${i}: a slow dolly in on the heroine at dusk, rain on glass, ${'cinematic detail '.repeat(4)}`, created_at: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00Z`, meta: { w: 720, h: 1280 } }));

test('mcp__dbhub__execute_sql: 200 rows become a compact TSV table (> 85% saved), meta and raw path kept', (t) => {
  const vaultDir = tmp(t);
  const text = JSON.stringify({ success: true, data: { rows: ROWS, count: 200 }, warning: 'statement used a sequential scan' }, null, 2);
  for (const resp of [[{ type: 'text', text }], { content: [{ type: 'text', text }] }, text]) {
    const r = filterToolOutput({ toolName: 'mcp__dbhub__execute_sql', toolInput: { sql: 'select * from generations limit 200' }, toolResponse: resp, vaultDir });
    assert.equal(r.modified, true);
    assert.equal(r.mode, 'json_table');
    const out = typeof r.updatedToolOutput === 'string' ? r.updatedToolOutput : (Array.isArray(r.updatedToolOutput) ? r.updatedToolOutput : r.updatedToolOutput.content)[0].text;
    if (!Array.isArray(resp) && typeof resp === 'object') assert.deepEqual(Object.keys(r.updatedToolOutput), ['content']);
    assert.match(out, /^success: true$/m);
    assert.match(out, /^warning: statement used a sequential scan$/m);
    assert.match(out, /^count: 200$/m);
    assert.match(out, /^id\torg_id\tstatus\tcredits\tmodel\tprompt\tcreated_at\tmeta$/m);
    assert.match(out, /^\.\.\. \[185 rows omitted\]$/m);
    assert.ok(out.includes(ROWS[0].id) && out.includes(ROWS[199].id) && !out.includes(ROWS[100].id));
    assert.match(out, /\{"w":720,"h":1280\}/);
    assert.match(out, /\[OneContext JSON\/SQL summary: 200 rows x 8 cols -> full output: .+\]$/);
    assert.ok(out.includes(r.rawPath));
    assert.ok(fs.readFileSync(r.rawPath, 'utf8').includes(ROWS[100].id), 'raw artifact keeps every row');
    assert.ok(r.bytesAfter < r.bytesBefore * 0.15, pct(r));
    noDashes(out);
  }
  const r = filterToolOutput({ toolName: 'mcp__dbhub__execute_sql', toolInput: {}, toolResponse: [{ type: 'text', text }], vaultDir });
  t.diagnostic(`mcp__dbhub__execute_sql 200 rows (${text.length} B): ${pct(r)} saved`);
});

test('mcp: SQL errors stay verbatim; small or prose outputs keep the 4 KB rule; 2 KB row arrays compact', (t) => {
  const vaultDir = tmp(t);
  const err = 'Error: ' + JSON.stringify({ success: false, error: 'column c.file_id does not exist', code: 'EXECUTION_ERROR' }, null, 2);
  assert.equal(filterToolOutput({ toolName: 'mcp__dbhub__execute_sql', toolInput: {}, toolResponse: [{ type: 'text', text: err }], vaultDir }).modified, false);
  const prose = 'The quick brown fox explains a long result in plain words. '.repeat(55);
  assert.ok(prose.length > 2048 && prose.length < 4096);
  assert.equal(filterToolOutput({ toolName: 'mcp__slack__search', toolInput: {}, toolResponse: [{ type: 'text', text: prose }], vaultDir }).modified, false);
  const rows = JSON.stringify({ success: true, data: { rows: ROWS.slice(0, 20).map(({ prompt, ...r }) => r), count: 20 } }, null, 2);
  assert.ok(rows.length > 2048 && rows.length < 9000);
  const small = filterToolOutput({ toolName: 'mcp__dbhub__execute_sql', toolInput: {}, toolResponse: [{ type: 'text', text: rows }], vaultDir });
  assert.equal(small.modified, true);
  assert.ok(small.bytesAfter <= small.bytesBefore * 0.65);
  // Error keys in a failing batch payload survive the table verbatim.
  const failing = JSON.stringify({ ok: false, errors: [{ message: 'rate limited', code: 429 }], results: ROWS.slice(0, 40) });
  const f = filterToolOutput({ toolName: 'mcp__github__search', toolInput: {}, toolResponse: failing, vaultDir });
  assert.match(f.updatedToolOutput, /^ok: false$/m);
  assert.match(f.updatedToolOutput, /^errors: \[\{"message":"rate limited","code":429\}\]$/m);
  // curl JSON in Bash stdout uses the same compactor and keeps the Bash shape.
  const b = filterToolOutput({ toolName: 'Bash', toolInput: { command: 'curl -s api/rows' }, toolResponse: { stdout: JSON.stringify(ROWS), stderr: '', interrupted: false, isImage: false }, vaultDir });
  assert.deepEqual(Object.keys(b.updatedToolOutput), ['stdout', 'stderr', 'interrupted', 'isImage']);
  assert.match(b.updatedToolOutput.stdout, /200 rows x 8 cols/);
  // Grep / Glob / WebFetch keep their own compactors.
  const g = filterToolOutput({ toolName: 'Grep', toolInput: {}, toolResponse: Array.from({ length: 300 }, (_, i) => `src/f${i}.js:1: x`).join('\n'), vaultDir });
  assert.match(g.updatedToolOutput, /Grep\/Glob summary/);
});

// ------------------------------------------------------------------ 6. Nested JSON, tables, redaction
test('nested JSON shrinks with error/status kept verbatim; markdown tables keep header and edges; secrets redacted', (t) => {
  const vaultDir = tmp(t);
  const secret = 'sk-ant-api03-' + 'Q1w2E3r4T5y6U7i8O9p0'.repeat(4);
  const nested = { status: 'degraded', error: { message: 'upstream timeout after 30000 ms', stack: 'Error: upstream timeout\n    at fetch (/srv/a.js:10:5)' }, repo: { name: 'memwiki', description: 'd'.repeat(900), owner: { login: 'someone', id: 1, settings: { deep: { deeper: { deepest: 1 } } } }, topics: Array.from({ length: 40 }, (_, i) => 'topic-' + i) }, ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['field_' + i, 'value '.repeat(30) + i])), token: secret };
  const r = filterToolOutput({ toolName: 'mcp__github__get_repo', toolInput: {}, toolResponse: [{ type: 'text', text: JSON.stringify(nested, null, 2) }], vaultDir });
  assert.equal(r.modified, true);
  assert.equal(r.mode, 'json_nested');
  const out = r.updatedToolOutput[0].text;
  const parsed = JSON.parse(out.split('\n[OneContext JSON summary')[0]);
  assert.equal(parsed.status, 'degraded');
  assert.deepEqual(parsed.error, nested.error);
  assert.equal(parsed.repo.topics.length, 6);
  assert.match(parsed.repo.topics[5], /35 more items/);
  assert.equal(parsed.repo.owner.settings, '{object with 1 keys}');
  assert.match(parsed['...'], /more keys/);
  assert.match(out, /\[OneContext JSON summary: 34 top-level keys, \d+ bytes -> full output: .+\]$/);
  assert.ok(!out.includes(secret) && !fs.readFileSync(r.rawPath, 'utf8').includes(secret));
  t.diagnostic(`json_nested (${r.bytesBefore} B): ${pct(r)} saved`);

  const md = ['Query results:', '', '| id | name | email | plan |', '|----|------|-------|------|', ...Array.from({ length: 60 }, (_, i) => `| ${i} | User ${i} | user${i}@example.com | ${i === 30 ? secret : 'pro'} |`), '', '60 rows in set (0.02 sec)'].join('\n');
  const m = filterToolOutput({ toolName: 'mcp__db__query', toolInput: {}, toolResponse: md, vaultDir });
  assert.equal(m.modified, true);
  assert.equal(m.mode, 'md_table');
  assert.match(m.updatedToolOutput, /^Query results:\n\| id \| name \| email \| plan \|\n\|----\|/);
  assert.match(m.updatedToolOutput, /\| 11 \| User 11 /);
  assert.ok(!m.updatedToolOutput.includes('| 12 | User 12 '));
  assert.match(m.updatedToolOutput, /^\.\.\. \[45 rows omitted\]$/m);
  assert.match(m.updatedToolOutput, /\| 59 \| User 59 /);
  assert.match(m.updatedToolOutput, /60 rows in set/);
  assert.match(m.updatedToolOutput, /\[OneContext table summary: 60 rows -> full output: .+\]$/);
  assert.ok(!fs.readFileSync(m.rawPath, 'utf8').includes(secret));
  t.diagnostic(`md_table 60 rows (${m.bytesBefore} B): ${pct(m)} saved`);
  noDashes(out + m.updatedToolOutput);

  const s = structuredSummary(JSON.stringify(ROWS.slice(0, 3)), '/raw');
  assert.equal(s, null, 'under 4 rows and under 4 KB is left alone');
  // Secrets in row cells are redacted before the table is built.
  const leaky = JSON.stringify({ rows: ROWS.map((r, i) => (i === 1 ? { ...r, prompt: 'key=' + secret } : r)) });
  const l = filterToolOutput({ toolName: 'mcp__dbhub__execute_sql', toolInput: {}, toolResponse: leaky, vaultDir });
  assert.ok(!l.updatedToolOutput.includes(secret) && l.redactedCount > 0);
});

// ------------------------------------------------------------------ 7. Session bloat watchdog
test('budget watchdog: silent below 100k, one line above 100k, throttled for 12 turns', (t) => {
  const { env, home, project } = mkEnv(t);
  const transcript = path.join(project, 'session.jsonl');
  const usage = (tokens) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', usage: { input_tokens: 12, cache_creation_input_tokens: 3000, cache_read_input_tokens: tokens - 3012, output_tokens: 400, cache_creation: { ephemeral_5m_input_tokens: 3000 } }, content: [{ type: 'text', text: 'x'.repeat(30000) }] } });
  const writeT = (tokens) => fs.writeFileSync(transcript, [usage(5000), usage(tokens), JSON.stringify({ type: 'user', message: { role: 'user', content: 'y'.repeat(20000) } })].join('\n') + '\n');
  const seed = (sid, promptTurns, extra = {}) => { fs.mkdirSync(path.join(home, 'sessions'), { recursive: true }); fs.writeFileSync(path.join(home, 'sessions', sid + '.json'), JSON.stringify({ injected: [], failures: [], active: {}, promptTurns, ...extra })); };
  const ask = (sid) => hook('user-prompt-submit', { session_id: sid, prompt: 'refactor the parser module please', cwd: project, transcript_path: transcript }, env);
  const alertOf = (r) => (r?.hookSpecificOutput?.additionalContext || '').split('\n').find((l) => l.startsWith('[OneContext budget alert')) || null;

  writeT(99000);
  seed('low', 4);
  assert.equal(alertOf(ask('low')), null, 'below 100k: silent');

  writeT(152340);
  seed('high', 3);
  assert.equal(alertOf(ask('high')), null, 'turn 4: not a check turn');
  const line = alertOf(ask('high'));
  assert.equal(line, '[OneContext budget alert: this session is ~152k tokens/turn. Suggest /compact or a fresh session handoff after this step to cut per-turn cost ~60-80%.]');
  assert.ok(line.length <= 180);
  noDashes(line);
  const state = JSON.parse(fs.readFileSync(path.join(home, 'sessions', 'high.json'), 'utf8'));
  assert.equal(state.promptTurns, 5);
  assert.equal(state.budgetWarnTurn, 5);
  seed('high', 9, { budgetWarnTurn: 5 });
  assert.equal(alertOf(ask('high')), null, 'turn 10: throttled');
  seed('high', 16, { budgetWarnTurn: 5 });
  assert.equal(alertOf(ask('high')), null, 'turn 17: not a check turn');
  seed('high', 19, { budgetWarnTurn: 5 });
  assert.ok(alertOf(ask('high')), 'turn 20: 15 turns later, warns again');
  seed('long', 30, { budgetWarnTurn: 20 });
  assert.equal(alertOf(ask('long')), null, 'turn 31: 11 turns after the last warning');
  seed('long', 31, { budgetWarnTurn: 20 });
  assert.ok(alertOf(ask('long')), 'turn 32 (>= 25 checks every turn): warns again');
  // Missing / unreadable transcript: silent.
  seed('none', 4);
  assert.equal(alertOf(hook('user-prompt-submit', { session_id: 'none', prompt: 'refactor the parser module please', cwd: project, transcript_path: '/nope/x.jsonl' }, env)), null);
});
