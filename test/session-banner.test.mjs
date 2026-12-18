import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildBanner, tallyNotes, memoryActivity, memoryGraph, linkTargets, sparkline, meter, compactNumber, bannerEnabled, bannerColor, bannerStyle, GRAPH_COLS, GRAPH_ROWS } from '../src/hooks/banner.mjs';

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
  assert.equal((sky.match(/◉/g) || []).length, 1, 'one core');
  assert.equal((sky.match(/[●◆✦]/g) || []).length, 4, 'one marker per note');
  assert.equal((sky.match(/✦/g) || []).length, 2, 'the two newest notes shine');
  assert.match(sky, /[\u2801-\u28ff]/, 'edges are braille dots');
  const big = { nodes: Array.from({ length: 30 }, (_, i) => ({ slug: `n${i}`, title: `Note ${i}`, side: i % 2 ? 'project' : 'personal', type: 'knowledge' })), edges: [] };
  assert.equal((memoryGraph(big, plainK).join('').match(/●/g) || []).length, 18, 'at most 9 a side');
  const empty = memoryGraph({ nodes: [], edges: [] }, plainK).join('');
  assert.match(empty, /◉/);
  assert.doesNotMatch(empty, /[●◆✦]/);
});

test('sparkline and meter', () => {
  assert.equal(sparkline([0, 0, 2, 92, 61, 20, 0], plainK), '▁▁▂█▆▃▁', 'any recall day shows above the floor');
  assert.equal(sparkline([0, 0, 0], plainK), '▁▁▁');
  assert.equal(meter(68, plainK), '▰▰▰▰▰▰▰▱▱▱');
});

test('memoryActivity reads recalls per day, sessions and redactions from the local index', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-activity-'));
  try {
    let DatabaseSync;
    try { ({ DatabaseSync } = await import('node:sqlite')); } catch { return; }
    const db = new DatabaseSync(path.join(dir, 'index.sqlite'));
    db.exec(`CREATE TABLE telemetry_events (id INTEGER PRIMARY KEY, ts TEXT, event_type TEXT, project_id TEXT, bytes_in INTEGER, bytes_out INTEGER, est_tokens_saved INTEGER, redactions_count INTEGER, cache_safe INTEGER, detail_json TEXT)`);
    const add = db.prepare('INSERT INTO telemetry_events (ts, event_type, redactions_count, detail_json) VALUES (?, ?, ?, ?)');
    add.run('2026-12-18T09:00:00Z', 'context_injected', 0, '{"hook":"user-prompt-submit"}');
    add.run('2026-12-18T10:00:00Z', 'context_injected', 0, '{"hook":"pre-tool-use"}');
    add.run('2026-12-16T10:00:00Z', 'context_injected', 2, '{"hook":"user-prompt-submit"}');
    add.run('2026-12-18T10:00:00Z', 'context_injected', 0, '{"hook":"session-start"}');
    add.run('2026-12-01T10:00:00Z', 'context_injected', 0, '{"hook":"user-prompt-submit"}');
    add.run('2026-12-17T10:00:00Z', 'session_complete', 3, '{}');
    db.close();
    const a = await memoryActivity(dir, NOW);
    assert.deepEqual(a.recalls, [0, 0, 0, 0, 1, 0, 2], 'oldest day first; session-start and older events left out');
    assert.equal(a.sessions, 1);
    assert.equal(a.redactions, 5);
    assert.equal(await memoryActivity(path.join(dir, 'nope'), NOW), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('startup banner: graph beside memory, learning, recall, latest, savings and engine', () => {
  const text = buildBanner({
    source: 'startup', version: '1.2.3', notes: tallyNotes(pages, NOW), project: 'wecre8', daemon: 'running', port: 41973,
    savings: { net: 249000, percentSaved: 71.6 }, activity: { recalls: [0, 0, 0, 2, 92, 61, 20], sessions: 71, redactions: 43 },
  });
  assert.match(text, ESC, 'coloured by default');
  const plain = strip(text).split('\n');
  assert.equal(plain.length, 1 + GRAPH_ROWS);
  assert.equal(plain[0], '◆ OneContext v1.2.3 · ● memory on · teach once, recalled everywhere');
  const right = plain.slice(1).map((l) => [...l].slice(GRAPH_COLS + 3).join(''));
  assert.match(right[0], /^Memory\s+● 2 personal  ● 1 project \(wecre8\)  ● 1 team$/);
  assert.match(right[1], /^\s+● 2 notes · ◆ 2 playbooks · ⟡ 2 links$/);
  assert.match(right[2], /^Learned 2 learned this week · 71 sessions remembered$/);
  assert.match(right[3], /^Recall\s+[▁-█]{7} 175 recalls this week$/);
  assert.match(right[4], /^Latest\s+✦ Shared deploy steps$/);
  assert.match(right[5], /^\s+✦ Browser navigation rules$/);
  assert.match(right[6], /^Saved\s+▰▰▰▰▰▰▰▱▱▱ 72% · 249k tokens · 43 secrets redacted$/);
  assert.match(right[7], /^Engine\s+● running · graph http:\/\/127\.0\.0\.1:41973$/);
});

test('widths: fits 100 columns; narrower terminals and ONECONTEXT_BANNER=compact get text rows', () => {
  const args = { source: 'startup', notes: tallyNotes(pages, NOW), project: 'wecre8', daemon: 'running', savings: { net: 9000, percentSaved: 40 }, activity: { recalls: [1, 2, 3, 4, 5, 6, 7], sessions: 3, redactions: 1 } };
  const at100 = strip(buildBanner({ ...args, columns: 100 }));
  assert.match(at100, /◉/);
  assert.ok(at100.split('\n').every((l, i) => [...l].length + (i ? 5 : 32) <= 100));
  const narrow = strip(buildBanner({ ...args, columns: 80 }));
  assert.doesNotMatch(narrow, /◉/);
  assert.match(narrow, /^◆ OneContext · ● memory on\n/, 'the tagline goes when it does not fit');
  assert.match(narrow, /^  Recall\s+[▁-█]{7} 28 recalls this week$/m);
  assert.equal(strip(buildBanner({ ...args, style: 'compact' })).split('\n').slice(1).join('\n'), narrow.split('\n').slice(1).join('\n'));
});

test('resume and compact get one line; an empty memory invites teaching', () => {
  const notes = tallyNotes(pages, NOW);
  assert.equal(strip(buildBanner({ source: 'resume', notes, savings: { net: 1500 }, activity: { recalls: [0, 0, 0, 0, 0, 1, 2] } })), '◆ OneContext · memory still on · 4 notes · 3 recalls this week · 1.5k tokens saved');
  assert.match(strip(buildBanner({ source: 'compact', notes })), /memory reloaded after compaction · 4 notes$/);
  const empty = strip(buildBanner({ source: 'startup', notes: tallyNotes([], NOW), daemon: 'starting', savings: { net: 0 } }));
  assert.match(empty, /nothing yet: tell Claude a rule to keep/);
  assert.match(empty, /nothing new this week/);
  assert.match(empty, /notes are recalled when a prompt matches them/);
  assert.match(empty, /Engine\s+● starting/);
  assert.doesNotMatch(empty, /▰/);
  assert.doesNotMatch(buildBanner({ notes, color: false }), ESC);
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
      const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'hooks', 'session-start.mjs')], {
        env: { ...env, ...extra }, cwd: project, encoding: 'utf8', timeout: 8000, input: JSON.stringify({ cwd: project, ...payload }),
      });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };

    const cold = run({ session_id: 'banner-1', source: 'startup', prompt_cache_likely_expired: true });
    assert.match(cold.systemMessage, /^◆ OneContext v\d+\.\d+\.\d+ · ● memory on · teach once, recalled everywhere\n/);
    assert.match(cold.systemMessage, new RegExp(`project \\(${path.basename(project)}\\)`));
    assert.match(cold.systemMessage, /Engine\s+○ off/);
    assert.match(cold.systemMessage, /◉/, 'the graph is drawn');
    assert.doesNotMatch(cold.systemMessage, /\u001b\[/, 'NO_COLOR is honoured');
    assert.ok(cold.hookSpecificOutput.additionalContext, 'context is still injected');
    assert.ok(!cold.hookSpecificOutput.additionalContext.includes('◆ OneContext'), 'the banner is not model context');
    const queued = fs.readFileSync(path.join(home, 'queue.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(queued.find((e) => e.type === 'context_injected').bytesOut, Buffer.byteLength(cold.hookSpecificOutput.additionalContext));

    // A warm resume re-injects nothing, but the person still sees OneContext is on.
    const warm = run({ session_id: 'banner-1', source: 'resume', prompt_cache_likely_expired: false });
    assert.equal(warm.hookSpecificOutput.additionalContext, undefined);
    assert.match(warm.systemMessage, /^◆ OneContext v[\d.]+ · memory still on · \d+ notes?$/);

    const off = run({ session_id: 'banner-2', source: 'startup', prompt_cache_likely_expired: true }, { ONECONTEXT_BANNER: '0' });
    assert.equal(off.systemMessage, undefined);
    assert.ok(off.hookSpecificOutput.additionalContext);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
