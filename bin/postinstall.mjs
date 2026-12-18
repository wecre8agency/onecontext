#!/usr/bin/env node
// Runs after `npm i -g @wecre8agency/onecontext`: wires every AI tool found on this machine
// (same as `onecontext install`), so a global install alone is enough.
// It never fails the npm install, and it does nothing for local/dependency installs, npx,
// CI, root/sudo installs, or when ONECONTEXT_SKIP_POSTINSTALL=1 is set.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const say = (s) => process.stdout.write(s + '\n');

export function isolatedHome(e = env) {
  return e.ONECONTEXT_NO_EXTERNAL === '1' || Boolean(e.ONECONTEXT_HOME && path.resolve(e.ONECONTEXT_HOME) !== path.resolve(os.homedir(), '.onecontext'));
}

export function skipReason(e = env) {
  if (e.ONECONTEXT_SKIP_POSTINSTALL === '1') return 'ONECONTEXT_SKIP_POSTINSTALL=1';
  if (!(e.npm_config_global === 'true' || e.npm_config_location === 'global')) return 'not a global install';
  if (e.CI && e.CI !== 'false' && e.CI !== '0') return 'CI';
  if (typeof process.getuid === 'function' && process.getuid() === 0) return 'running as root (sudo)';
  return null;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const why = skipReason();
    if (why) {
      if (why !== 'not a global install') say(`onecontext: skipped auto-setup (${why}). Run \`onecontext install\` to connect your AI tools.`);
    } else {
      // A real global install is the whole setup: daemon (+ macOS login item), proxy and every tool.
      // A custom ONECONTEXT_HOME (tests, profiles) never starts a daemon on the shared port.
      const args = [path.join(ROOT, 'bin', 'onecontext.mjs'), 'install', '--project', os.homedir()];
      if (isolatedHome()) args.push('--no-daemon');
      const r = spawnSync(process.execPath, args, {
        env: { ...env, ONECONTEXT_NO_GLOBAL_INSTALL: '1' }, encoding: 'utf8', timeout: 120000,
      });
      const log = `${r.stdout || ''}${r.stderr || ''}`;
      try {
        const home = path.resolve(env.ONECONTEXT_HOME || path.join(os.homedir(), '.onecontext'));
        fs.mkdirSync(home, { recursive: true });
        fs.writeFileSync(path.join(home, 'postinstall.log'), `${new Date().toISOString()}\n${log}`);
      } catch { /* log is best effort */ }
      say(log.trim());
      if (r.status !== 0) say('onecontext: some tools were not connected (see above). Re-run `onecontext install` any time.');
    }
  } catch (e) {
    say(`onecontext: auto-setup skipped (${e.message}). Run \`onecontext install\` to connect your AI tools.`);
  }
  process.exit(0);
}
