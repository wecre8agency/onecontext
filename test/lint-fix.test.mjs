import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-lintfix-'));
const env = { ...process.env, ONECONTEXT_HOME: home, HOME: home, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1', NO_COLOR: '1' };
const cli = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'onecontext.mjs'), ...args], { env, cwd: home, encoding: 'utf8', input: '' });
const pb = (slug) => path.join(home, 'personal', 'wiki', 'playbooks', slug + '.md');

test('lint --fix cleans a messy title, keeps slug and the original words', () => {
  assert.equal(cli('teach', '--title', 'scrren should always be Away', '--keep-title', '--steps', 'keep the screen away').status, 0);
  const r = cli('lint', '--fix');
  assert.match(r.stdout, /fixed title: "scrren should always be Away" -> "Screen should always be Away"/);
  const md = fs.readFileSync(pb('scrren-should-always-be-away'), 'utf8');
  assert.match(md, /title: "Screen should always be Away"/);
  assert.match(md, /# Screen should always be Away/);
  assert.match(md, /scrren should always be Away/, 'original words kept');
  assert.doesNotMatch(cli('lint', '--fix').stdout, /fixed title/, 'second run has nothing to fix');
});

test('merge folds one note into another, updates links, removes the old one', () => {
  cli('teach', '--title', 'Deploy web app', '--steps', 'run build; push to main');
  cli('teach', '--title', 'Ship the site', '--steps', 'run build; check preview URL', '--links', 'deploy-web-app');
  cli('teach', '--title', 'Release notes', '--steps', 'see [[ship-the-site]]');
  const dry = cli('merge', 'Ship the site', 'Deploy web app', '--dry-run');
  assert.match(dry.stdout, /would merge "Ship the site" into "Deploy web app"/);
  assert.ok(fs.existsSync(pb('ship-the-site')), 'dry run changes nothing');
  const r = cli('merge', 'Ship the site', 'Deploy web app');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(pb('ship-the-site')));
  const kept = fs.readFileSync(pb('deploy-web-app'), 'utf8');
  assert.match(kept, /check preview URL/);
  assert.equal((kept.match(/run build/g) || []).length, 1, 'no repeated lines');
  assert.match(fs.readFileSync(pb('release-notes'), 'utf8'), /\[\[deploy-web-app\]\]/);
  assert.match(cli('merge', 'nope', 'Deploy web app').stderr, /no note matches/);
});
