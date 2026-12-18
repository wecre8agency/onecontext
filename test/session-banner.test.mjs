import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildBanner, tallyNotes, compactNumber, bannerEnabled, bannerColor } from '../src/hooks/banner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ESC = /\u001b\[/;
const strip = (s) => s.replace(/\u001b\[[0-9;]*m/g, '');

const pages = [
  { title: 'Cold email rules', scope: 'personal', type: 'knowledge', verifiedAt: '2026-12-10' },
  { title: 'Browser navigation rules', scope: 'personal', type: 'playbook', verifiedAt: '2026-12-17' },
  { title: 'Dev runbook', scope: 'project', type: 'playbook', verifiedAt: '2026-12-01' },
  { title: 'Shared deploy steps', scope: 'team', type: 'knowledge', verifiedAt: '2026-12-18' },
];

test('tallyNotes counts notes per vault and keeps the two most recently verified titles', () => {
  const t = tallyNotes(pages);
  assert.deepEqual([t.personal, t.project, t.team, t.playbooks, t.total], [2, 1, 1, 2, 4]);
  assert.deepEqual(t.latest, ['Shared deploy steps', 'Browser navigation rules']);
});

test('startup banner: memory counts, latest notes, engine state, savings and the graph link', () => {
  const text = buildBanner({ source: 'startup', version: '1.2.3', notes: tallyNotes(pages), project: 'wecre8', daemon: 'running', savings: { net: 249000, percentSaved: 71.6 }, port: 41973 });
  assert.match(text, ESC, 'coloured by default');
  const plain = strip(text).split('\n');
  assert.equal(plain.length, 5);
  assert.match(plain[0], /^◆ OneContext v1\.2\.3 · active in this session$/);
  assert.match(plain[1], /Memory\s+2 personal · 1 project \(wecre8\) · 1 team\s+\(2 playbooks\)/);
  assert.match(plain[2], /Latest\s+Shared deploy steps · Browser navigation rules/);
  assert.match(plain[3], /Engine\s+● local engine running · 249k tokens saved \(72%\)/);
  assert.match(plain[4], /Graph\s+http:\/\/127\.0\.0\.1:41973/);
});

test('resume and compact get one line; an empty vault invites teaching; no savings line when nothing is saved', () => {
  const notes = tallyNotes(pages);
  assert.equal(strip(buildBanner({ source: 'resume', notes, savings: { net: 1500 } })), '◆ OneContext · memory still on · 4 notes · 1.5k tokens saved');
  assert.match(strip(buildBanner({ source: 'compact', notes })), /memory reloaded after compaction · 4 notes$/);
  const empty = strip(buildBanner({ source: 'startup', notes: tallyNotes([]), daemon: 'starting', savings: { net: 0 } }));
  assert.match(empty, /nothing taught yet/);
  assert.match(empty, /local engine starting$/m);
  assert.doesNotMatch(empty, /tokens saved/);
  assert.doesNotMatch(buildBanner({ notes, color: false }), ESC);
});

test('banner switches and number formatting', () => {
  assert.equal(bannerEnabled({}), true);
  assert.equal(bannerEnabled({ ONECONTEXT_BANNER: '0' }), false);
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
    assert.equal(spawnSync(process.execPath, [path.join(ROOT, 'bin', 'onecontext.mjs'), 'init', project], { env, cwd: project, encoding: 'utf8' }).status, 0);
    const run = (payload, extra = {}) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'hooks', 'session-start.mjs')], {
        env: { ...env, ...extra }, cwd: project, encoding: 'utf8', timeout: 8000, input: JSON.stringify({ cwd: project, ...payload }),
      });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };

    const cold = run({ session_id: 'banner-1', source: 'startup', prompt_cache_likely_expired: true });
    assert.match(cold.systemMessage, /^◆ OneContext v\d+\.\d+\.\d+ · active in this session\n/);
    assert.match(cold.systemMessage, new RegExp(`project \\(${path.basename(project)}\\)`));
    assert.match(cold.systemMessage, /local engine off/);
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
