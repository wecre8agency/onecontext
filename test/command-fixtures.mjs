// Deterministic, realistic shell outputs for the command-filter and firewall tests (not a test file itself).

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** `git diff` across `files` modified files (4 hunks each, 3 context lines) plus one new 150-line file. */
export function gitDiff({ files = 6, hunks = 4, newFileLines = 150 } = {}) {
  const out = [];
  for (let f = 0; f < files; f++) {
    out.push(`diff --git a/src/mod${f}.js b/src/mod${f}.js`, `index 1a2b3c${f}..5d6e7f${f} 100644`, `--- a/src/mod${f}.js`, `+++ b/src/mod${f}.js`);
    for (let h = 0; h < hunks; h++) {
      const at = 10 + h * 40;
      out.push(`@@ -${at},7 +${at},8 @@ function handler${f}_${h}() {`,
        `   const input = load(${f}, ${h});`, '   const parsed = parse(input);', '   if (!parsed) return null;',
        `-  return transform(parsed, ${h});`, `+  const result = transform(parsed, ${h});`, '+  return validate(result);',
        `   // keep the cache warm for handler ${h}`, '   cleanup();', '   done();');
    }
  }
  out.push('diff --git a/src/generated.js b/src/generated.js', 'new file mode 100644', 'index 0000000..abcdef1', '--- /dev/null', '+++ b/src/generated.js', `@@ -0,0 +1,${newFileLines} @@`);
  for (let i = 0; i < newFileLines; i++) out.push(`+export const value${i} = compute(${i}, 'generated constant number ${i}');`);
  return out.join('\n') + '\n';
}

/** Node `--test` TAP output (non-TTY): `pass` passing tests, then failing ones with YAML diagnostics. */
export function nodeTap({ pass = 120, fail = 2 } = {}) {
  const out = ['TAP version 13'];
  let n = 0;
  for (let i = 0; i < pass; i++) {
    n++;
    out.push(`# Subtest: handles case ${i}`, `ok ${n} - handles case ${i}`, '  ---', `  duration_ms: ${(i % 7) + 0.25}`, "  type: 'test'", '  ...');
  }
  for (let i = 0; i < fail; i++) {
    n++;
    out.push(`# Subtest: parses config ${i}`, `not ok ${n} - parses config ${i}`, '  ---', '  duration_ms: 3.1',
      `  location: '/repo/test/config.test.mjs:${12 + i}:1'`, "  failureType: 'testCodeFailure'", '  error: |-',
      '    Expected values to be strictly equal:', '    ', `    'alpha${i}' !== 'beta${i}'`, '    ',
      "  code: 'ERR_ASSERTION'", "  name: 'AssertionError'", `  expected: 'beta${i}'`, `  actual: 'alpha${i}'`, "  operator: 'strictEqual'",
      '  stack: |-', `    TestContext.<anonymous> (file:///repo/test/config.test.mjs:${14 + i}:10)`, '    Test.runInAsyncScope (node:async_hooks:211:14)',
      '    Test.run (node:internal/test_runner/test:979:25)', '  ...');
  }
  out.push(`1..${n}`, `# tests ${n}`, '# suites 0', `# pass ${pass}`, `# fail ${fail}`, '# cancelled 0', '# skipped 0', '# todo 0', '# duration_ms 912.31');
  return out.join('\n') + '\n';
}

/** Node `--test` spec reporter: inline failures plus the "failing tests" recap Node prints at the end. */
export function nodeSpec({ pass = 120, fail = 1 } = {}) {
  const out = [];
  const detail = (i) => [`✖ parses config ${i} (3.1ms)`, "  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:", '  ',
    `  'alpha${i}' !== 'beta${i}'`, '  ', `      at TestContext.<anonymous> (file:///repo/test/config.test.mjs:${14 + i}:10)`,
    '      at Test.runInAsyncScope (node:async_hooks:211:14) {', '    generatedMessage: true,', "    code: 'ERR_ASSERTION',",
    `    actual: 'alpha${i}',`, `    expected: 'beta${i}',`, "    operator: 'strictEqual'", '  }', '  '];
  for (let i = 0; i < pass; i++) out.push(`✔ handles case ${i} (${(i % 7) + 0.25}ms)`);
  for (let i = 0; i < fail; i++) out.push(...detail(i));
  out.push(`ℹ tests ${pass + fail}`, 'ℹ suites 0', `ℹ pass ${pass}`, `ℹ fail ${fail}`, 'ℹ cancelled 0', 'ℹ skipped 0', 'ℹ todo 0', 'ℹ duration_ms 912.31', '', '✖ failing tests:', '');
  for (let i = 0; i < fail; i++) out.push(`test at test/config.test.mjs:${12 + i}:1`, ...detail(i));
  return out.join('\n') + '\n';
}

/** Jest (writes to stderr): PASS lines, one FAIL suite with a ● block, summary. */
export function jest({ suites = 40 } = {}) {
  const out = [];
  for (let i = 0; i < suites; i++) out.push(`PASS src/components/widget${i}.test.js`, `  ✓ renders widget ${i} (12 ms)`, `  ✓ updates widget ${i} on click (4 ms)`);
  out.push('FAIL src/cart/total.test.js', '  ● cart › computes the total', '',
    '    expect(received).toBe(expected) // Object.is equality', '', '    Expected: 4200', '    Received: 4199', '',
    '      12 |   const total = sum(items);', '    > 13 |   expect(total).toBe(4200);', '         |                 ^', '',
    '      at Object.<anonymous> (src/cart/total.test.js:13:17)', '');
  out.push(`Test Suites: 1 failed, ${suites} passed, ${suites + 1} total`, `Tests:       1 failed, ${suites * 2} passed, ${suites * 2 + 1} total`, 'Snapshots:   0 total', 'Time:        4.212 s', 'Ran all test suites.');
  return out.join('\n') + '\n';
}

/** pytest: progress dots, a FAILURES section, the short summary and the final count line. */
export function pytest({ files = 60 } = {}) {
  const out = ['============================= test session starts ==============================', 'platform darwin -- Python 3.12.1, pytest-8.0.0, pluggy-1.4.0', 'rootdir: /repo', `collected ${files * 8} items`, ''];
  for (let i = 0; i < files; i++) out.push(`tests/test_module_${pad(i)}.py ${i === 7 ? '...F....' : '........'}                                    [${pad(Math.round(((i + 1) / files) * 100), 3)}%]`);
  out.push('', '=================================== FAILURES ===================================', '_______________________________ test_rounding ________________________________', '',
    '    def test_rounding():', '>       assert round_cents(41.995) == 4200', 'E       assert 4199 == 4200', 'E        +  where 4199 = round_cents(41.995)', '',
    'tests/test_module_07.py:14: AssertionError', '=========================== short test summary info ============================',
    'FAILED tests/test_module_07.py::test_rounding - assert 4199 == 4200', `========================= 1 failed, ${files * 8 - 1} passed in 2.31s =========================`);
  return out.join('\n') + '\n';
}

/** `ls -la` of a directory with `n` entries (every 10th a directory, every 25th a symlink). */
export function lsLa({ n = 300 } = {}) {
  const out = [`total ${n * 8}`, 'drwxr-xr-x  302 dev  staff   9664 Dec 18 10:00 .', 'drwxr-xr-x   12 dev  staff    384 Dec 17 09:12 ..'];
  for (let i = 0; i < n; i++) {
    if (i % 10 === 0) out.push(`drwxr-xr-x    ${(i % 9) + 2} dev  staff    ${64 * ((i % 5) + 1)} Dec ${pad((i % 28) + 1)} 1${i % 10}:0${i % 6} dir_${pad(i, 3)}`);
    else if (i % 25 === 0) out.push(`lrwxr-xr-x    1 dev  staff     22 Dec ${pad((i % 28) + 1)} 11:15 link_${pad(i, 3)} -> ../shared/file_${pad(i, 3)}.txt`);
    else out.push(`-rw-r--r--    1 dev  staff  ${String(1000 + i * 137).padStart(6)} Dec ${pad((i % 28) + 1)} 1${i % 10}:${pad(i % 60)} report_${pad(i, 3)}.csv`);
  }
  return out.join('\n') + '\n';
}

/** `find .` over 12 directories with 50 files each. */
export function findOutput({ dirs = 12, perDir = 50 } = {}) {
  const out = ['.'];
  for (let d = 0; d < dirs; d++) {
    out.push(`./packages/pkg${d}`);
    for (let f = 0; f < perDir; f++) out.push(`./packages/pkg${d}/src/component_${pad(f)}.tsx`);
  }
  out.push("find: './private': Permission denied");
  return out.join('\n') + '\n';
}

/** `tree` with 3 top-level dirs of 40 files each. */
export function treeOutput({ dirs = 3, perDir = 40 } = {}) {
  const out = ['.'];
  for (let d = 0; d < dirs; d++) {
    const lastDir = d === dirs - 1;
    out.push(`${lastDir ? '└── ' : '├── '}dir${d}`);
    for (let f = 0; f < perDir; f++) out.push(`${lastDir ? '    ' : '│   '}${f === perDir - 1 ? '└── ' : '├── '}file_${pad(f)}.md`);
  }
  out.push('', `${dirs} directories, ${dirs * perDir} files`);
  return out.join('\n') + '\n';
}

/** Long-format `git status` with modified files and many untracked ones. */
export function gitStatus({ modified = 12, untracked = 200 } = {}) {
  const out = ['On branch main', "Your branch is ahead of 'origin/main' by 2 commits.", '  (use "git push" to publish your local commits)', '',
    'Changes not staged for commit:', '  (use "git add <file>..." to update what will be committed)', '  (use "git restore <file>..." to discard changes in working directory)'];
  for (let i = 0; i < modified; i++) out.push(`\tmodified:   src/feature${i}/index.mjs`);
  out.push('', 'Untracked files:', '  (use "git add <file>..." to include in what will be committed)');
  for (let i = 0; i < untracked; i++) out.push(`\t${i % 2 ? 'assets' : 'notes'}/draft-${pad(i, 3)}.md`);
  out.push('', 'no changes added to commit (use "git add" and/or "git commit -a")');
  return out.join('\n') + '\n';
}

/** Default `git log` with `n` commits (multi-line bodies). */
export function gitLog({ n = 60 } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const sha = (i.toString(16).padStart(4, '0') + 'abcdef0123456789abcdef0123456789abcdef').slice(0, 40);
    out.push(`commit ${sha}${i === 0 ? ' (HEAD -> main, origin/main)' : ''}`, `Author: Dev Person${i % 3} <dev${i % 3}@example.com>`,
      `Date:   Thu Dec ${pad((i % 28) + 1)} 1${i % 10}:00:00 2026 +0530`, '', `    feat: improve module ${i} handling`, '',
      `    Longer explanation of change ${i} that spans a couple of lines and`, '    explains the motivation in detail for reviewers.', '');
  }
  return out.join('\n') + '\n';
}

/** `tsc --noEmit` with repeated errors across 6 files. */
export function tsc({ files = 6, perFile = 20 } = {}) {
  const out = [];
  for (let f = 0; f < files; f++) for (let i = 0; i < perFile; i++) {
    out.push(i % 4 === 0
      ? `src/feature${f}/view.ts(${10 + i},${5 + (i % 3)}): error TS2322: Type 'string' is not assignable to type 'number'.`
      : `src/feature${f}/view.ts(${10 + i},${3}): error TS7006: Parameter 'event' implicitly has an 'any' type.`);
  }
  out.push('', `Found ${files * perFile} errors in ${files} files.`, '');
  return out.join('\n') + '\n';
}

/** ESLint stylish output with repeated warnings and a few errors. */
export function eslint({ files = 8, warnings = 15 } = {}) {
  const out = [];
  for (let f = 0; f < files; f++) {
    out.push(`/repo/src/pages/page${f}.jsx`);
    out.push(`  ${3 + f}:10  error    'fetchData' is not defined                      no-undef`);
    for (let w = 0; w < warnings; w++) out.push(`  ${20 + w}:5   warning  Unexpected console statement                    no-console`);
    out.push(`  ${60 + f}:1   warning  'unused${f}' is assigned a value but never used  no-unused-vars`, '');
  }
  out.push(`✖ ${files * (warnings + 2)} problems (${files} errors, ${files * (warnings + 1)} warnings)`, '');
  return out.join('\n') + '\n';
}

/** `gh search repos foo` non-TTY TSV: name, long description, visibility, updated. */
export function ghSearchTsv({ n = 30 } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) out.push([`owner${i}/foo-tool-${i}`, `A foo utility number ${i} that does many things for many people, including parsing, formatting, linting, bundling and publishing packages to registries worldwide`, 'public', `2026-12-${pad((i % 28) + 1)}T10:00:00Z`].join('\t'));
  return out.join('\n') + '\n';
}

/** `gh pr list --json ...` output. */
export function ghPrJson({ n = 30 } = {}) {
  return JSON.stringify(Array.from({ length: n }, (_, i) => ({
    number: 100 + i, title: `Improve the foo pipeline step ${i} with better caching and retries for flaky network calls`,
    author: { login: `dev${i % 4}`, id: `MDQ6VXNlcj${i}`, is_bot: false, name: `Developer ${i % 4}` },
    state: 'OPEN', isDraft: false, headRefName: `feature/foo-${i}`, url: `https://github.com/acme/app/pull/${100 + i}`,
    labels: [{ id: `LA_${i}`, name: 'enhancement', description: 'New feature or request', color: 'a2eeef' }],
    createdAt: `2026-12-${pad((i % 28) + 1)}T10:00:00Z`, body: '',
  })));
}
