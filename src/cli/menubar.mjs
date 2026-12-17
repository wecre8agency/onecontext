import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { atomicWrite } from '../core/paths.mjs';

export const BAR_LABEL = 'com.wecre8agency.onecontext.bar';
const xml = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const realHome = () => path.resolve(os.homedir(), '.onecontext');
const realAgents = () => path.resolve(os.homedir(), 'Library', 'LaunchAgents');

export function menuBarPaths(home) {
  const app = path.join(home, 'OneContextBar.app');
  return { app, binary: path.join(app, 'Contents', 'MacOS', 'OneContextBar') };
}

/** True only for the real ~/.onecontext (no custom ONECONTEXT_HOME), so isolated test homes never touch login items. */
export function isDefaultHome(home, env = process.env) {
  if (env.ONECONTEXT_HOME && path.resolve(env.ONECONTEXT_HOME) !== realHome()) return false;
  return path.resolve(home || realHome()) === realHome();
}

/** Compile (only when the Swift source is newer) and write the bundle. Reports whether the binary changed. */
export function compileMenuBar(root, home, projectDir, version) {
  const source = path.join(root, 'macos', 'OneContextBar.swift');
  const { app, binary } = menuBarPaths(home);
  const contents = path.join(app, 'Contents');
  fs.mkdirSync(path.dirname(binary), { recursive: true, mode: 0o700 });
  let rebuilt = false;
  if (!fs.existsSync(binary) || fs.statSync(source).mtimeMs > fs.statSync(binary).mtimeMs) {
    const tmp = binary + '.' + randomUUID();
    try {
      const result = spawnSync('swiftc', ['-O', '-framework', 'Cocoa', '-framework', 'WebKit', '-framework', 'Carbon', source, '-o', tmp], { encoding: 'utf8', timeout: 300000 });
      if (result.error?.code === 'ENOENT') throw new Error('swiftc not found. Install the Xcode Command Line Tools with xcode-select --install');
      if (result.status !== 0) throw new Error(result.stderr?.trim() || result.error?.message || 'Install the Xcode Command Line Tools with xcode-select --install');
      fs.renameSync(tmp, binary);
      rebuilt = true;
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  // Launch Services does not inherit the invoking shell's PATH or environment.
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>OneContextBar</string>
  <key>CFBundleIdentifier</key><string>${BAR_LABEL}</string>
  <key>CFBundleName</key><string>OneContext Bar</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>${xml(version)}</string>
  <key>LSUIElement</key><true/>
  <key>OneContextHome</key><string>${xml(home)}</string>
  <key>OneContextNode</key><string>${xml(process.execPath)}</string>
  <key>OneContextCLI</key><string>${xml(path.join(root, 'bin', 'onecontext.mjs'))}</string>
  <key>OneContextProject</key><string>${xml(projectDir)}</string>
</dict></plist>
`;
  atomicWrite(path.join(contents, 'Info.plist'), plist);
  return { app, binary, rebuilt };
}

export function buildMenuBar(root, home, projectDir, version) {
  return compileMenuBar(root, home, projectDir, version).app;
}

/** PIDs of OneContextBar processes started from exactly this binary (other homes are never matched). */
export function menuBarPids(binary) {
  if (process.platform !== 'darwin') return [];
  const pattern = '^' + binary.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&') + '( |$)';
  const r = spawnSync('pgrep', ['-f', '--', pattern], { encoding: 'utf8' });
  if (r.status !== 0) return [];
  return r.stdout.split(/\s+/).map(Number).filter((pid) => pid > 0 && pid !== process.pid);
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Quit running copies of this binary (SIGTERM, then wait up to 3s). Returns how many were running. */
export function stopMenuBar(binary, { timeout = 3000 } = {}) {
  const pids = menuBarPids(binary);
  for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
  for (let waited = 0; pids.length && waited < timeout && menuBarPids(binary).length; waited += 100) pause(100);
  return pids.length;
}

export function launchAgentPlist(appExec, label = BAR_LABEL) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key><array><string>${xml(appExec)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Interactive</string>
</dict></plist>
`;
}

/**
 * Login item for the bar: ~/Library/LaunchAgents/com.wecre8agency.onecontext.bar.plist.
 * homeDir is the OneContext home holding OneContextBar.app; launchAgentsDir defaults to the user's LaunchAgents.
 * It is only written here; launchd loads it at the next login (the bar is launched now by the caller).
 */
export function installMenuBarLaunchAgent({ homeDir = realHome(), launchAgentsDir = realAgents(), appExec } = {}) {
  const exec = appExec || menuBarPaths(homeDir).binary;
  fs.mkdirSync(launchAgentsDir, { recursive: true });
  const file = path.join(launchAgentsDir, BAR_LABEL + '.plist');
  atomicWrite(file, launchAgentPlist(exec));
  return file;
}

/**
 * Remove the login item. launchctl bootout and quitting the running bar happen only against the real
 * ~/Library/LaunchAgents and the default OneContext home, never for an isolated (test) directory.
 */
export function uninstallMenuBarLaunchAgent({ launchAgentsDir = realAgents(), homeDir = realHome() } = {}) {
  const file = path.join(launchAgentsDir, BAR_LABEL + '.plist');
  const live = process.platform === 'darwin' && path.resolve(launchAgentsDir) === realAgents() && isDefaultHome(homeDir);
  const removed = fs.existsSync(file);
  if (live && typeof process.getuid === 'function') {
    spawnSync('launchctl', ['bootout', `gui/${process.getuid()}/${BAR_LABEL}`], { stdio: 'ignore', timeout: 5000 });
  }
  fs.rmSync(file, { force: true });
  const stopped = live ? stopMenuBar(menuBarPaths(homeDir).binary) : 0;
  return { file, removed, stopped };
}
