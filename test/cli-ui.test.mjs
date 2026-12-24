import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderHelp, renderCommandHelp, suggestCommand, renderHome, nextStep, renderDoctor, useColor, commandSection } from '../src/cli/ui.mjs';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'onecontext.mjs');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-cli-ui-'));
const run = (args) => spawnSync(process.execPath, [bin, ...args], {
  encoding: 'utf8', cwd: home,
  env: { ...process.env, HOME: home, ONECONTEXT_HOME: path.join(home, '.onecontext'), ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1', CLAUDE_CONFIG_DIR: path.join(home, '.claude'), NO_COLOR: '1' },
});

test('help is grouped and short; help --all keeps the full reference', () => {
  const short = run(['help']).stdout, all = run(['help', '--all']).stdout;
  assert.match(short, /Get started[\s\S]*Memory[\s\S]*Token savings[\s\S]*Plans & account/);
  assert.ok(short.split('\n').length < 45, 'short help stays on one screen');
  assert.doesNotMatch(short, /ONECONTEXT_DATABASE_URL|\$9\/mo/);
  assert.match(all, /ONECONTEXT_DATABASE_URL/);
  assert.match(all, /--review-by/);
});

test('plain onecontext shows the home screen, not the manual', () => {
  const r = run([]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Daemon\s+stopped/);
  assert.match(r.stdout, /Memory\s+\d+ notes/);
  assert.match(r.stdout, /→ OneContext is stopped: run onecontext start\n/);
  assert.match(r.stdout, /All commands: onecontext help/);
  assert.doesNotMatch(r.stdout, /\x1b\[/, 'no colour codes for a non-terminal');
});

test('help <command>, <command> --help and aliases show that command with examples', () => {
  const t = run(['help', 'teach']).stdout;
  assert.match(t, /--into page/);
  assert.match(t, /Examples\n  onecontext teach/);
  assert.match(run(['savings', '--help']).stdout, /--range today/);
  assert.match(run(['help', 'tokens']).stdout, /onecontext savings/);
  assert.match(run(['help', 'connect']).stdout, /onecontext install/);
  const bad = run(['help', 'serch']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /did you mean search/);
});

test('start is a real command, listed on the home screen and in help', () => {
  assert.match(run([]).stdout, /onecontext start\s+start OneContext and show the bar/);
  assert.match(run(['help', 'start']).stdout, /show the Mac bar/);
  assert.match(run(['startv']).stderr, /did you mean:\s+onecontext start/);
});

test('unknown command suggests the closest one instead of dumping help', () => {
  const r = run(['tech']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /did you mean:\s+onecontext teach/);
  assert.equal(r.stdout, '');
  assert.equal(suggestCommand('sav', ['savings', 'search']), 'savings');
  assert.equal(suggestCommand('xyzzy', ['savings', 'search']), null);
});

test('doctor reports each check with its fix, and --json is machine readable', () => {
  const r = run(['doctor', '--json']);
  const j = JSON.parse(r.stdout);
  const names = j.checks.map((c) => c.name);
  assert.ok(names.includes('Node.js') && names.includes('Daemon'));
  assert.equal(j.checks.find((c) => c.name === 'Daemon').state, 'fail');
  assert.equal(j.checks.find((c) => c.name === 'Daemon').fix, 'onecontext daemon start');
  assert.equal(r.status, 1);
  const text = renderDoctor([{ name: 'Daemon', state: 'fail', detail: 'stopped', fix: 'onecontext daemon start' }, { name: 'Node.js', state: 'ok', detail: 'v22' }]);
  assert.match(text, /✗ Daemon\s+stopped\n    fix: onecontext daemon start/);
  assert.match(text, /1 problem/);
});

test('pure helpers: colour rules, next step priority, section parsing', () => {
  assert.equal(useColor({ isTTY: true }, {}), true);
  assert.equal(useColor({ isTTY: true }, { NO_COLOR: '' }), false);
  assert.equal(useColor({ isTTY: false }, {}), false);
  assert.match(nextStep({ daemon: true, notes: 0 }), /import/);
  assert.match(nextStep({ daemon: true, notes: 5, proxy: false, proxyPossible: true }), /proxy enable/);
  assert.equal(nextStep({ daemon: true, notes: 5, proxy: true }), null);
  assert.match(renderHome({ version: '1.0.0', daemon: true, proxy: true, notes: 3, savedToday: 1500, savedAll: 2e6 }), /1.5k|2k tokens today, 2.0M all time/);
  assert.deepEqual(commandSection('  lint [--json]   Find\n                   more\n  prune   x', 'lint'), ['  lint [--json]   Find', '                   more']);
  assert.match(renderHelp({ version: '1.0.0' }), /onecontext help <command>/);
  assert.equal(renderCommandHelp({ name: 'nope', fullHelp: '', version: '1' }), null);
});
