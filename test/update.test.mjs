import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli/commands.mjs';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version;
function fakeNpm(latest) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-npm-'));
  const f = path.join(dir, 'npm');
  fs.writeFileSync(f, `#!/bin/sh\nif [ "$1" = view ]; then echo ${latest}; exit 0; fi\necho "$@" >> ${dir}/calls; exit 0\n`, { mode: 0o755 });
  return { f, dir };
}
async function run(argv, npm) {
  const lines = [], old = process.env.ONECONTEXT_NPM;
  process.env.ONECONTEXT_NPM = npm;
  try {
    const rc = await main(argv, { out: (s) => lines.push(s), err: (s) => lines.push('ERR ' + s) });
    return { rc, text: lines.join('\n') };
  } finally { old === undefined ? delete process.env.ONECONTEXT_NPM : (process.env.ONECONTEXT_NPM = old); }
}

test('update: --update / -update / upgrade aliases, up-to-date check, dry run, version flag', { skip: process.platform === 'win32' }, async () => {
  const same = fakeNpm(VERSION);
  for (const argv of [['update'], ['--update'], ['-update'], ['upgrade'], ['--upgrade']]) {
    const r = await run(argv, same.f);
    assert.equal(r.rc, 0, argv.join(' '));
    assert.match(r.text, /already up to date/);
  }
  const newer = fakeNpm('99.0.0');
  const r = await run(['update', '--dry-run'], newer.f);
  assert.match(r.text, new RegExp(`would update ${VERSION.replace(/\./g, '\\.')} -> 99\\.0\\.0`));
  assert.ok(!fs.existsSync(path.join(newer.dir, 'calls')), 'dry run installs nothing');
  const older = fakeNpm('0.0.1');
  const o = await run(['update', '--force'], older.f);
  assert.match(o.text, /newer than npm's latest \(0\.0\.1\)/);
  assert.ok(!fs.existsSync(path.join(older.dir, 'calls')), 'never downgrades, even with --force');
  const v = await run(['-v'], same.f);
  assert.equal(v.text, VERSION);
  const bad = await run(['update'], path.join(os.tmpdir(), 'no-such-npm-binary'));
  assert.equal(bad.rc, 1);
  assert.match(bad.text, /could not reach npm/);
});
