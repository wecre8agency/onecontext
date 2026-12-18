import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildBanner, tallyNotes, memoryGraph, linkTargets, meter, compactNumber, bannerEnabled, bannerColor, bannerStyle, GRAPH_COLS, GRAPH_ROWS } from '../src/hooks/banner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ESC = /\u001b\[/;
const strip = (s) => s.replace(/\u001b\[[0-9;]*m/g, '');
const plainK = new Proxy({}, { get: () => (x) => String(x) });
const NOW = Date.parse('2026-12-18T12:00:00Z');

const pages = [
  { slug: 'cold-email', title: 'Cold email rules', scope: 'personal', type: 'knowledge', verifiedAt: '2026-12-10T00:00:00Z', body: 'See [[personal:playbook:browser|Browser navigation rules]].' },
  { slug: 'browser', title: 'Browser navigation rules', scope: 'personal', type: 'playbook', verifiedAt: '2026-12-17T00:00:00Z', body: 'Back to [[cold-email]] and [[missing-page]].' },
  { slug: 'runbook', title: 'Dev runbook', scope: 'project', type: 'playbook', verifiedAt: '2026-12-01T00:00:00Z', body: '', parent: 'cold-email' },
  { slug: 'deploy', title: 'Shared deploy steps', scope: 'team', type: 'knowledge', verifiedAt: '2026-12-18T00:00:00Z', body: '' },
];

test('tallyNotes: counts per vault, learned this week, links between existing notes (each pair once), latest titles', () => {
  const t = tallyNotes(pages, NOW);
  assert.deepEqual([t.personal, t.project, t.team, t.playbooks, t.total], [2, 1, 1, 2, 4]);
  assert.equal(t.learnedThisWeek, 2, 'verified within 7 days');
  assert.equal(t.links, 2, 'cold-email↔browser counted once, runbook→cold-email via parent, missing page ignored');
  assert.deepEqual(t.latest, ['Shared deploy steps', 'Browser navigation rules']);
  assert.deepEqual(t.nodes.filter((n) => n.latest).map((n) => n.slug).sort(), ['browser', 'deploy']);
  assert.equal(t.nodes.find((n) => n.slug === 'deploy').side, 'project', 'team notes sit on the shared side');
  assert.deepEqual(linkTargets('[[a:b:c|C]] [[d]] [[c]]'), ['c', 'd']);
});

test('memory graph: braille canvas with the core, one marker per note, real links drawn', () => {
  const rows = memoryGraph(tallyNotes(pages, NOW), plainK);
  assert.equal(rows.length, GRAPH_ROWS);
  assert.ok(rows.every((r) => [...r].length === GRAPH_COLS), 'every row is the graph width');
  const sky = rows.join('\n');
  assert.equal((sky.match(/●/g) || []).length, 5, 'one circle per note plus the core');
  assert.doesNotMatch(sky, /[◉◆✦]/, 'circles only: no diamonds, stars or ringed core');
  assert.match(sky, /[\u2801-\u28ff]/, 'edges are braille dots');
  const big = { nodes: Array.from({ length: 30 }, (_, i) => ({ slug: `n${i}`, title: `Note ${i}`, side: i % 2 ? 'project' : 'personal', type: 'knowledge' })), edges: [] };
  assert.equal((memoryGraph(big, plainK).join('').match(/●/g) || []).length, 19, 'at most 9 a side, plus the core');
  const empty = memoryGraph({ nodes: [], edges: [] }, plainK).join('');
  assert.equal((empty.match(/●/g) || []).length, 1, 'only the core');
});

test('memory graph: the core sits on the exact centre cell and the two sides mirror each other', () => {
  const nodes = Array.from({ length: 18 }, (_, i) => ({ slug: `n${i}`, title: `N${String(i).padStart(2, '0')}`, side: i < 9 ? 'personal' : 'project', type: 'knowledge' }));
  const cells = memoryGraph({ nodes, edges: [] }, plainK).map((r) => [...r]);
  const mid = [(GRAPH_COLS - 1) / 2, (GRAPH_ROWS - 1) / 2];
  assert.equal(cells[mid[1]][mid[0]], '●', 'core at the centre column and row');
  const marks = cells.flatMap((r, y) => r.map((c, x) => (c === '●' ? [x, y] : null)).filter(Boolean));
  assert.equal(marks.length, 19);
  for (const [x, y] of marks) assert.equal(cells[y][GRAPH_COLS - 1 - x], '●', `marker at ${x},${y} has a mirror`);
});

test('memory graph: a faint dot grid fills the empty canvas, every other column on every row, symmetric', () => {
  const cells = memoryGraph({ nodes: [], edges: [] }, plainK).map((r) => [...r]);
  for (const row of cells) {
    assert.ok(row.every((c, x) => c !== '·' || x % 2 === 1), 'dots sit on the odd columns, in step with the centre column');
    assert.ok(row.every((c, x) => c !== '·' || row[GRAPH_COLS - 1 - x] === '·'), 'mirrored');
  }
  assert.equal(cells[4][13], '●');
  assert.ok(cells.every((r) => r.filter((c) => c === '·').length >= 12), 'grid on every row');
  assert.doesNotMatch(cells.flat().join(''), /[\u2801-\u28ff✧]/, 'no orbit and no scattered stars');
});

test('the OneContext title is one solid colour', () => {
  const head = buildBanner({ notes: tallyNotes([], NOW) }).split('\n')[0];
  const title = head.slice(0, head.indexOf('OneContext') + 'OneContext'.length);
  assert.equal((title.match(/\u001b\[[0-9;]*38;2;/g) || []).length, 1);
});

test('meter', () => {
  assert.equal(meter(68, plainK), '▰▰▰▰▰▰▰▱▱▱');
  assert.equal(meter(0, plainK), '▱▱▱▱▱▱▱▱▱▱');
});

test('startup banner: centred graph beside memory, latest notes, savings and engine', () => {
  const text = buildBanner({ source: 'startup', version: '1.2.3', notes: tallyNotes(pages, NOW), project: 'wecre8', daemon: 'running', port: 41973, savings: { net: 249000, percentSaved: 71.6 } });
  assert.match(text, ESC, 'coloured by default');
  const plain = strip(text).split('\n');
  assert.equal(plain.length, 1 + GRAPH_ROWS);
  assert.equal(plain[0], '◆ OneContext v1.2.3 · active in this session');
  const right = plain.slice(1).map((l) => [...l].slice(GRAPH_COLS + 3).join(''));
  assert.equal(right[0], '');
  assert.match(right[1], /^Memory\s+● 2 personal   ● 1 project \(wecre8\)   ● 1 team$/);
  assert.match(right[2], /^\s+2 notes · 2 playbooks · teach once, recalled everywhere$/);
  assert.equal(right[3], '');
  assert.match(right[4], /^Latest\s+✦ Shared deploy steps$/);
  assert.match(right[5], /^\s+✦ Browser navigation rules$/);
  assert.match(right[6], /^Saved\s+▰▰▰▰▰▰▰▱▱▱ 72%\s+249k tokens$/);
  assert.match(right[7], /^Engine\s+● running\s+·\s+graph http:\/\/127\.0\.0\.1:41973$/);
});

test('widths: fits 100 columns; narrower terminals and ONECONTEXT_BANNER=compact get text rows', () => {
  const args = { source: 'startup', notes: tallyNotes(pages, NOW), project: 'wecre8', daemon: 'running', savings: { net: 9000, percentSaved: 40 } };
  const at100 = strip(buildBanner({ ...args, columns: 100 }));
  assert.match(at100, /⠀|[\u2801-\u28ff]/, 'graph drawn');
  assert.ok(at100.split('\n').every((l, i) => [...l].length + (i ? 5 : 32) <= 100));
  const narrow = strip(buildBanner({ ...args, columns: 80 }));
  assert.doesNotMatch(narrow, /[\u2801-\u28ff]/, 'no graph');
  assert.match(narrow, /^  Memory\s+● 2 personal/m);
  assert.equal(strip(buildBanner({ ...args, style: 'compact' })), narrow);
});

test('resume and compact get one line; an empty memory invites teaching', () => {
  const notes = tallyNotes(pages, NOW);
  assert.equal(strip(buildBanner({ source: 'resume', notes, savings: { net: 1500 } })), '◆ OneContext · memory still on · 4 notes · 1.5k tokens saved');
  assert.match(strip(buildBanner({ source: 'compact', notes })), /memory reloaded after compaction · 4 notes$/);
  const empty = strip(buildBanner({ source: 'startup', notes: tallyNotes([], NOW), daemon: 'starting', savings: { net: 0 } }));
  assert.match(empty, /nothing yet: tell Claude a rule to keep/);
  assert.match(empty, /Engine\s+● starting/);
  assert.doesNotMatch(empty, /▰/);
  assert.doesNotMatch(buildBanner({ notes, color: false }), ESC);
});

test('onecontext banner prints the same banner in any terminal (plain when piped, compact on request)', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-banner-cli-'));
  try {
    const home = path.join(temp, 'home'), project = path.join(temp, 'repo');
    fs.mkdirSync(project, { recursive: true });
    const env = { ...process.env, ONECONTEXT_HOME: home, ONECONTEXT_PROJECT_DIR: project, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1' };
    const cli = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'onecontext.mjs'), ...a], { env, cwd: project, encoding: 'utf8', timeout: 8000 });
    assert.equal(cli('init', project).status, 0);
    const full = cli('banner');
    assert.equal(full.status, 0, full.stderr);
    assert.match(full.stdout, /^◆ OneContext v[\d.]+ · memory on\n/);
    assert.match(full.stdout, /·/, 'graph canvas drawn');
    assert.doesNotMatch(full.stdout, /\u001b\[/, 'no colour codes when piped');
    const compact = cli('banner', '--compact');
    assert.equal(compact.status, 0);
    assert.match(compact.stdout, /^  Memory\s+● \d+ personal/m);
    assert.doesNotMatch(compact.stdout, /[\u2801-\u28ff]/);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('banner switches and number formatting', () => {
  assert.equal(bannerEnabled({}), true);
  assert.equal(bannerEnabled({ ONECONTEXT_BANNER: '0' }), false);
  assert.equal(bannerStyle({}), 'sky');
  assert.equal(bannerStyle({ ONECONTEXT_BANNER: 'compact' }), 'compact');
  assert.equal(bannerColor({}), true);
  assert.equal(bannerColor({ NO_COLOR: '' }), false);
  assert.equal(bannerColor({ ONECONTEXT_BANNER_COLOR: '0' }), false);
  assert.deepEqual([compactNumber(999), compactNumber(1234), compactNumber(45678), compactNumber(2_500_000)], ['999', '1.2k', '46k', '2.5M']);
});

test('session-start hook returns the banner as systemMessage, kept out of the model context and the meter', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-banner-'));
  try {
    const home = path.join(temp, 'home'), project = path.join(temp, 'repo');
    fs.mkdirSync(project, { recursive: true });
    const env = { ...process.env, ONECONTEXT_HOME: home, ONECONTEXT_PROJECT_DIR: project, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1', NO_COLOR: '1' };
    delete env.ONECONTEXT_BANNER;
    delete env.COLUMNS;
    assert.equal(spawnSync(process.execPath, [path.join(ROOT, 'bin', 'onecontext.mjs'), 'init', project], { env, cwd: project, encoding: 'utf8' }).status, 0);
    const run = (payload, extra = {}) => {
      const merged = { ...env, ...extra };
      for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
      const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'hooks', 'session-start.mjs')], {
        env: merged, cwd: project, encoding: 'utf8', timeout: 8000, input: JSON.stringify({ cwd: project, ...payload }),
      });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };

    const cold = run({ session_id: 'banner-1', source: 'startup', prompt_cache_likely_expired: true });
    assert.match(cold.systemMessage, /^◆ OneContext v\d+\.\d+\.\d+ · active in this session\n/);
    assert.match(cold.systemMessage, new RegExp(`project \\(${path.basename(project)}\\)`));
    assert.match(cold.systemMessage, /Engine\s+○ off/);
    assert.match(cold.systemMessage, /·/, 'the graph canvas is drawn');
    assert.doesNotMatch(cold.systemMessage, /\u001b\[/, 'NO_COLOR is honoured');
    assert.ok(cold.hookSpecificOutput.additionalContext, 'context is still injected');
    assert.ok(!cold.hookSpecificOutput.additionalContext.includes('◆ OneContext'), 'the banner is not model context');
    const queued = fs.readFileSync(path.join(home, 'queue.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(queued.find((e) => e.type === 'context_injected').bytesOut, Buffer.byteLength(cold.hookSpecificOutput.additionalContext));

    // A warm resume re-injects nothing, but the person still sees OneContext is on.
    const warm = run({ session_id: 'banner-1', source: 'resume', prompt_cache_likely_expired: false });
    assert.equal(warm.hookSpecificOutput.additionalContext, undefined);
    assert.match(warm.systemMessage, /^◆ OneContext v[\d.]+ · memory still on · \d+ notes?$/);

    // Codex runs the same hook and validates output against its schema (additionalProperties: false):
    // top level continue/stopReason/suppressOutput/systemMessage/hookSpecificOutput, and only
    // hookEventName/additionalContext inside. Its banner is plain text.
    const codex = run({ session_id: 'banner-codex', source: 'startup', model: 'gpt-5', permission_mode: 'default', hook_event_name: 'SessionStart',
      transcript_path: path.join(temp, '.codex', 'sessions', '2026', '12', '18', 'rollout-2026-12-18T10-00-00-abc.jsonl') }, { NO_COLOR: undefined });
    const allowedTop = ['continue', 'stopReason', 'suppressOutput', 'systemMessage', 'hookSpecificOutput'];
    assert.deepEqual(Object.keys(codex).filter((key) => !allowedTop.includes(key)), []);
    assert.deepEqual(Object.keys(codex.hookSpecificOutput).sort(), ['additionalContext', 'hookEventName']);
    assert.match(codex.systemMessage, /^◆ OneContext v[\d.]+ · active in this session\n/);
    assert.doesNotMatch(codex.systemMessage, /\u001b\[/, 'plain banner for Codex');
    const claude = run({ session_id: 'banner-claude', source: 'startup', prompt_cache_likely_expired: true }, { NO_COLOR: undefined });
    assert.ok(Array.isArray(claude.hookSpecificOutput.watchPaths), 'Claude Code keeps watchPaths');
    assert.match(claude.systemMessage, /\u001b\[/, 'Claude Code keeps colour');

    const off = run({ session_id: 'banner-2', source: 'startup', prompt_cache_likely_expired: true }, { ONECONTEXT_BANNER: '0' });
    assert.equal(off.systemMessage, undefined);
    assert.ok(off.hookSpecificOutput.additionalContext);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
