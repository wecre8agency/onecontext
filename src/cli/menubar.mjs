import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { atomicWrite } from '../core/paths.mjs';

export function buildMenuBar(root, home, projectDir, version) {
  const source = path.join(root, 'macos', 'OneContextBar.swift');
  const app = path.join(home, 'OneContextBar.app');
  const contents = path.join(app, 'Contents');
  const binary = path.join(contents, 'MacOS', 'OneContextBar');
  fs.mkdirSync(path.dirname(binary), { recursive: true, mode: 0o700 });
  if (!fs.existsSync(binary) || fs.statSync(source).mtimeMs > fs.statSync(binary).mtimeMs) {
    const tmp = binary + '.' + randomUUID();
    try {
      const result = spawnSync('swiftc', ['-O', '-framework', 'Cocoa', source, '-o', tmp], { encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr?.trim() || 'Install the Xcode Command Line Tools with xcode-select --install');
      fs.renameSync(tmp, binary);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  // Launch Services does not inherit the invoking shell's PATH or environment.
  const xml = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>OneContextBar</string>
  <key>CFBundleIdentifier</key><string>com.wecre8agency.onecontext.bar</string>
  <key>CFBundleName</key><string>OneContext Bar</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSUIElement</key><true/>
  <key>OneContextHome</key><string>${xml(home)}</string>
  <key>OneContextNode</key><string>${xml(process.execPath)}</string>
  <key>OneContextCLI</key><string>${xml(path.join(root, 'bin', 'onecontext.mjs'))}</string>
  <key>OneContextProject</key><string>${xml(projectDir)}</string>
</dict></plist>
`;
  atomicWrite(path.join(contents, 'Info.plist'), plist);
  return app;
}
