import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterCommandOutput, runCommandFilter, commandFilterFor, rawBypass, foldRepeats, queryTerms, commandOf, MIN_CUT, DIFF_MAX } from '../src/core/command-filters.mjs';
import * as fx from './command-fixtures.mjs';

const bytes = (s) => Buffer.byteLength(s);
const cut = (before, after) => 1 - bytes(after) / bytes(before);
const ratio = (before, after) => `${bytes(before)} -> ${bytes(after)} B (${(100 * cut(before, after)).toFixed(1)}% saved)`;

test('command filters: command detection handles env prefixes, cd chains, wrappers and pass-through pipes', () => {
  assert.equal(commandFilterFor('git status')?.name, 'git-status');
  assert.equal(commandFilterFor('cd /repo && git -C sub --no-pager diff HEAD~1')?.name, 'git-diff');
  assert.equal(commandFilterFor('git show abc123')?.name, 'git-diff');
  assert.equal(commandFilterFor('git log --since=1.week')?.name, 'git-log');
  assert.equal(commandFilterFor('git log -p -3')?.name, 'git-diff');
  assert.equal(commandFilterFor('git diff --stat'), null, '--stat output is already a summary');
  assert.equal(commandFilterFor('TMPDIR=/tmp npm test 2>&1 | tail -80')?.name, 'test');
  assert.equal(commandFilterFor('npx vitest run')?.name, 'test');
  assert.equal(commandFilterFor('node --test test/*.test.mjs')?.name, 'test');
  assert.equal(commandFilterFor('python -m pytest -q')?.name, 'test');
  assert.equal(commandFilterFor('pnpm run test:unit')?.name, 'test');
  assert.equal(commandFilterFor('npx tsc --noEmit')?.name, 'diagnostics');
  assert.equal(commandFilterFor('npm run lint')?.name, 'diagnostics');
  assert.equal(commandFilterFor('ls -la /big/dir')?.name, 'ls');
  assert.equal(commandFilterFor('find . -type f')?.name, 'find');
  assert.equal(commandFilterFor('tree -L 2')?.name, 'tree');
  assert.equal(commandFilterFor('gh search repos foo --limit 30')?.name, 'gh-table');
  assert.equal(commandFilterFor('gh pr list --json number,title')?.name, 'gh-table');
  assert.equal(commandFilterFor('git status | grep modified'), null, 'a transforming pipe changes the shape');
  assert.equal(commandFilterFor('git status && git diff'), null, 'two different filters: fall back');
  assert.equal(commandFilterFor('npm run build && npm test'), null, 'unknown output mixed in: fall back');
  assert.equal(commandFilterFor('git commit -F - <<\'EOF\'\nfix git log parsing\nEOF'), null, 'heredoc bodies are not commands');
  assert.equal(commandFilterFor('make all'), null);
  assert.equal(commandOf({ command: ['bash', '-lc', 'git status'] }), 'git status');
  assert.equal(commandOf({ cmd: 'ls -la' }), 'ls -la');
  assert.equal(commandOf({ CommandLine: 'npm test', Cwd: '/repo' }), 'npm test');
});

test('command filters: bypass via ONECONTEXT_RAW=1 env or the # onecontext:raw marker', () => {
  assert.equal(rawBypass('git diff', {}), false);
  assert.equal(rawBypass('git diff', { ONECONTEXT_RAW: '1' }), true);
  assert.equal(rawBypass('git diff # onecontext:raw', {}), true);
  assert.equal(rawBypass('ONECONTEXT_RAW=1 npm test', {}), true);
  assert.equal(filterCommandOutput('git diff # onecontext:raw', fx.gitDiff()), null);
});

test('command filters: git diff keeps file + hunk headers and changed lines, drops context, caps per file', () => {
  const diff = fx.gitDiff();
  assert.ok(diff.split('\n').length >= 200);
  const out = filterCommandOutput('git diff', diff);
  assert.ok(out, 'filtered');
  for (let f = 0; f < 6; f++) assert.ok(out.includes(`diff --git a/src/mod${f}.js b/src/mod${f}.js`));
  assert.ok(out.includes('@@ -10,7 +10,8 @@ function handler0_0() {'));
  assert.ok(out.includes('-  return transform(parsed, 0);') && out.includes('+  return validate(result);'));
  assert.ok(!out.includes('   const parsed = parse(input);'), 'context lines dropped');
  assert.ok(!/^index [0-9a-f]/m.test(out) && !/^\+\+\+ b\//m.test(out), 'index/---/+++ lines dropped');
  assert.ok(out.includes('new file mode 100644'));
  assert.match(out, /\.\.\. \[\d+ more changed lines in this file\]/);
  assert.ok(cut(diff, out) >= 0.5, ratio(diff, out));
  console.log('git diff:', ratio(diff, out));
});

test('command filters: failing node --test (TAP and spec) keeps failures, assertion diffs and summary only', () => {
  const tap = fx.nodeTap();
  const out = filterCommandOutput('node --test', tap, 1);
  assert.ok(out);
  assert.match(out, /^not ok 121 - parses config 0$/m);
  assert.match(out, /^not ok 122 - parses config 1$/m);
  assert.ok(out.includes("'alpha0' !== 'beta0'") && out.includes("expected: 'beta1'") && out.includes('config.test.mjs:14:10'));
  assert.match(out, /^# tests 122$/m);
  assert.match(out, /^# fail 2$/m);
  assert.ok(!/^ok \d+ - handles case/m.test(out), 'passing tests hidden');
  assert.ok(cut(tap, out) >= 0.8, ratio(tap, out));
  console.log('node --test TAP failing:', ratio(tap, out));

  const spec = fx.nodeSpec();
  const s = filterCommandOutput('TMPDIR=/tmp npm test', spec, 1);
  assert.ok(s);
  assert.ok(s.includes('✖ parses config 0 (3.1ms)') && s.includes("'alpha0' !== 'beta0'"));
  assert.match(s, /^ℹ fail 1$/m);
  assert.ok(!s.includes('✔ handles case'), 'passing tests hidden');
  assert.equal(s.split("'alpha0' !== 'beta0'").length - 1, 1, 'the identical failure recap is not repeated');
  console.log('node --test spec failing:', ratio(spec, s));

  // Passing tests named after errors are not failures: 60 of them must not disable the filter or leak through.
  const errorNamed = Array.from({ length: 60 }, (_, i) => `✔ rejects input ${i} with TypeError: bad value (0.4ms)`).join('\n') + '\n' + fx.nodeSpec();
  const n = filterCommandOutput('node --test', errorNamed, 1);
  assert.ok(n && !n.includes('rejects input') && n.includes("'alpha0' !== 'beta0'"));

  const allPass = fx.nodeTap({ fail: 0 });
  const p = filterCommandOutput('node --test', allPass, 0);
  assert.match(p, /# pass 120/);
  assert.ok(bytes(p) < 600, p);
});

test('command filters: jest, vitest-style and pytest keep failure blocks and counts', () => {
  const j = fx.jest();
  const out = filterCommandOutput('npx jest', j, 1);
  assert.ok(out);
  assert.ok(out.includes('FAIL src/cart/total.test.js') && out.includes('● cart › computes the total'));
  assert.ok(out.includes('Expected: 4200') && out.includes('Received: 4199'));
  assert.match(out, /Tests:\s+1 failed/);
  assert.ok(!out.includes('PASS src/components/widget3.test.js'));
  assert.ok(cut(j, out) >= 0.6, ratio(j, out));

  const py = fx.pytest();
  const p = filterCommandOutput('pytest', py, 1);
  assert.ok(p);
  assert.ok(p.includes('E       assert 4199 == 4200') && p.includes('FAILED tests/test_module_07.py::test_rounding'));
  assert.match(p, /1 failed, 479 passed/);
  assert.ok(!p.includes('tests/test_module_03.py ........'));
  assert.ok(cut(py, p) >= 0.5, ratio(py, p));
});

test('command filters: ls -la / find / tree group and count with N entries per dir', () => {
  const ls = fx.lsLa();
  const l = filterCommandOutput('ls -la', ls);
  assert.ok(l);
  assert.ok(l.includes('dir_000/') && l.includes('report_001.csv'));
  assert.match(l, /300 entries \(30 dirs, 264 files, 6 links\)/);
  assert.match(l, /\.\.\. and \d+ more/);
  assert.ok(!l.includes('drwxr-xr-x'), 'mode/owner/date columns dropped');
  assert.ok(cut(ls, l) >= 0.6, ratio(ls, l));
  console.log('ls -la 300 entries:', ratio(ls, l));

  const f = fx.findOutput();
  const fo = filterCommandOutput('find . -type f', f);
  assert.ok(fo);
  assert.ok(fo.includes("find: './private': Permission denied"), 'errors kept');
  assert.match(fo, /packages\/pkg0\/src\/ \(50\)/);
  assert.match(fo, /\+40 more in \.\/packages\/pkg0\/src\//);
  assert.ok(cut(f, fo) >= 0.5, ratio(f, fo));

  const t = fx.treeOutput();
  const to = filterCommandOutput('tree', t);
  assert.ok(to);
  assert.ok(to.includes('dir2') && to.includes('3 directories, 120 files'));
  assert.match(to, /\.\.\. 20 more entries/);
  assert.ok(cut(t, to) >= 0.3, ratio(t, to));
});

test('command filters: git status and git log', () => {
  const st = fx.gitStatus();
  const s = filterCommandOutput('git status', st);
  assert.ok(s);
  assert.ok(s.includes('On branch main') && s.includes("ahead of 'origin/main' by 2 commits"));
  assert.match(s, /Changes not staged for commit: \(12\)/);
  assert.ok(s.includes('modified: src/feature11/index.mjs'), 'all modified files listed when under the cap');
  assert.match(s, /Untracked files: \(200\)/);
  assert.match(s, /\.\.\. and 175 more \(assets\/ 88, notes\/ 87\)/);
  assert.ok(!s.includes('(use "git'), 'hint lines dropped');
  assert.ok(cut(st, s) >= 0.5, ratio(st, s));

  const lg = fx.gitLog();
  const g = filterCommandOutput('git log', lg);
  assert.ok(g);
  const lines = g.split('\n').filter((x) => /^[0-9a-f]{10} /.test(x));
  assert.equal(lines.length, 60, 'one line per commit');
  assert.match(lines[0], /^0000abcdef 2026-12-01 Dev Person0: feat: improve module 0 handling \(HEAD -> main, origin\/main\)$/);
  assert.ok(cut(lg, g) >= 0.6, ratio(lg, g));
});

test('command filters: tsc and eslint group by file, dedupe repeats, never drop errors', () => {
  const t = fx.tsc();
  const o = filterCommandOutput('npx tsc --noEmit', t, 2);
  assert.ok(o);
  for (let f = 0; f < 6; f++) assert.ok(o.includes(`src/feature${f}/view.ts (20 errors)`));
  assert.match(o, /error TS2322: Type 'string' is not assignable to type 'number'\. \(×5, also at /);
  assert.match(o, /error TS7006: Parameter 'event' implicitly has an 'any' type\. \(×15, also at /);
  assert.ok(o.includes('Found 120 errors in 6 files.'));
  assert.ok(cut(t, o) >= 0.5, ratio(t, o));

  const e = fx.eslint();
  const eo = filterCommandOutput('npx eslint src', e, 1);
  assert.ok(eo);
  for (let f = 0; f < 8; f++) assert.ok(eo.includes(`  ${3 + f}:10  error    'fetchData' is not defined`), 'every error kept');
  assert.match(eo, /warning  Unexpected console statement\s+no-console \(×15, also at /);
  assert.ok(eo.includes('✖ 136 problems (8 errors, 128 warnings)'));
  assert.ok(cut(e, eo) >= 0.5, ratio(e, eo));
});

test('command filters: gh search TSV and gh --json keep every row but trim columns', () => {
  const tsv = fx.ghSearchTsv();
  const o = filterCommandOutput('gh search repos foo', tsv);
  assert.ok(o);
  for (let i = 0; i < 30; i++) assert.ok(o.includes(`owner${i}/foo-tool-${i}`), 'all rows kept');
  assert.ok(!o.includes('publishing packages to registries worldwide'), 'long cells clipped');
  assert.ok(o.includes('2026-12-01') && !o.includes('T10:00:00Z'));
  assert.match(o, /same for all rows: col3=public/);

  const js = fx.ghPrJson();
  const j = filterCommandOutput('gh pr list --json number,title,author,labels', js);
  assert.ok(j);
  for (let i = 0; i < 30; i++) assert.ok(j.includes(String(100 + i)));
  assert.match(j, /same for all rows: .*state=OPEN/);
  assert.ok(j.includes('dev1') && !j.includes('MDQ6VXNlcj'), 'nested objects flattened to their name/login');
  assert.ok(cut(js, j) >= 0.4, ratio(js, j));
});

test('command filters: return null when the cut is under 20%, the shape is wrong, or a failure would be lost', () => {
  assert.equal(MIN_CUT, 0.2);
  const tiny = 'diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b\n';
  assert.equal(filterCommandOutput('git diff', tiny), null, 'nothing to cut');
  assert.equal(filterCommandOutput('git log', 'fatal: your current branch has no commits yet\n'.repeat(3)), null);
  assert.equal(filterCommandOutput('npm test', 'random words\n'.repeat(200)), null, 'not test output');
  // A failure outside the shapes a filter understands must survive, or the filter is skipped.
  const st = fx.gitStatus() + 'fatal: unable to read index file\n';
  const s = filterCommandOutput('git status', st);
  assert.ok(s === null || s.includes('fatal: unable to read index file'));
  const r = runCommandFilter('ls -la', fx.lsLa());
  assert.equal(r.name, 'ls');
});

test('foldRepeats collapses lines seen 3+ times into one line with (×N); queryTerms picks distinctive words', () => {
  const lines = ['start', 'warning: deprecated api', 'x', 'warning: deprecated api', 'y', 'warning: deprecated api', 'end', 'end', '}', '}', '}'];
  assert.deepEqual(foldRepeats(lines), ['start', 'warning: deprecated api (×3)', 'x', 'y', 'end', 'end', '}', '}', '}']);
  assert.deepEqual(queryTerms({ command: 'grep -rn "parseConfig" src/core | head -20', description: 'Find where parseConfig is used' }), ['parseconfig', 'core']);
  assert.deepEqual(queryTerms({ command: 'gh search repos onecontext --limit 30' }), ['onecontext']);
  assert.deepEqual(queryTerms({ pattern: 'TODO\\(owner\\)', query: 'token budgets' }), ['todo', 'owner', 'token', 'budgets']);
});

test('git diff: a wide diff stays near DIFF_MAX, with every file header still listed', () => {
  const files = 40;
  const diff = Array.from({ length: files }, (_, f) => [`diff --git a/src/m${f}.js b/src/m${f}.js`, 'index 1..2 100644', `--- a/src/m${f}.js`, `+++ b/src/m${f}.js`, '@@ -1,40 +1,40 @@',
    ...Array.from({ length: 40 }, (_, i) => `+const value_${f}_${i} = computeSomethingFairlyLong(${f}, ${i}, 'padding text here');`)].join('\n')).join('\n');
  const out = filterCommandOutput('git diff', diff);
  assert.ok(out, 'filtered');
  assert.ok(Buffer.byteLength(out) <= 16 * 1024, `got ${Buffer.byteLength(out)} of ${Buffer.byteLength(diff)}`);
  for (let f = 0; f < files; f++) assert.ok(out.includes(`diff --git a/src/m${f}.js`));
  assert.match(out, /more changed lines in this file/);
});

test('git diff: one file with very many hunks is capped too, and the hidden hunks are counted', () => {
  const hunks = Array.from({ length: 400 }, (_, i) => `@@ -${i * 10},3 +${i * 10},3 @@ function someFunctionName${i}() {\n-  old value number ${i}\n+  new value number ${i}`);
  const out = filterCommandOutput('git diff', ['diff --git a/a.js b/a.js', '--- a/a.js', '+++ b/a.js', ...hunks].join('\n'));
  assert.ok(Buffer.byteLength(out) <= DIFF_MAX, `got ${Buffer.byteLength(out)}`);
  assert.match(out, /more changed lines in this file, \d+ more hunks/);
});
