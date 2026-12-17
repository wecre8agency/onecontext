// Keep the read path free of SQLite, crypto and vault dependencies for the status line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const getOneContextHome = () => path.resolve(process.env.ONECONTEXT_HOME || path.join(os.homedir(), '.onecontext'));

// Re-read on every invocation so a running daemon and new hooks agree without a restart.
export function getToggleState() {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(getOneContextHome(), 'toggle.json'), 'utf8'));
    const enabled = state?.enabled === true;
    return { enabled, paused: !enabled, updatedAt: typeof state?.updatedAt === 'string' ? state.updatedAt : null };
  } catch (err) {
    // If a saved preference is unreadable, avoid collecting traces until explicitly resumed.
    const enabled = err.code === 'ENOENT';
    return { enabled, paused: !enabled, updatedAt: null };
  }
}
