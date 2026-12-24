// Originals of whatever the proxy compacts, so every text stub has a way back: <home>/proxy-outputs/<hash>.txt.
// Redacted before they touch the disk, private to the user (0600), pruned by age and count, never uploaded.
// The name is a hash of the original text, so the same text always gives the same stub and the prompt cache holds.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactText } from './redactor.mjs';

export const ORIGINALS_DIR = 'proxy-outputs';
/** Matches a reference to a saved original inside any tool input. */
export const ORIGINAL_REF = /proxy-outputs[\\/]+[0-9a-f]{20}\.txt/;
const MAX_REMEMBERED = 20000;

/**
 * save(text) returns the absolute path of the redacted original, or null when it could not be written (the caller
 * then keeps the text whole). The answer for one text is remembered, so a stub never changes between two turns.
 */
export function createOriginalStore({ home }) {
  const dir = path.join(home, ORIGINALS_DIR);
  const known = new Map();
  return {
    dir,
    save(text) {
      const id = crypto.createHash('sha256').update(text).digest('hex').slice(0, 20);
      if (known.has(id)) return known.get(id);
      const file = path.join(dir, id + '.txt');
      let ref = file;
      try {
        if (fs.existsSync(file)) { const t = new Date(); fs.utimesSync(file, t, t); } // still in use: restart its retention
        else {
          fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
          const tmp = `${file}.${process.pid}.tmp`;
          fs.writeFileSync(tmp, redactText(text).text, { mode: 0o600 });
          fs.renameSync(tmp, file);
        }
      } catch { ref = null; }
      if (known.size >= MAX_REMEMBERED) known.delete(known.keys().next().value);
      known.set(id, ref);
      return ref;
    },
  };
}

/** Delete originals older than maxAgeDays, then the oldest beyond maxFiles. */
export function pruneOriginals(home, { maxAgeDays = 14, maxFiles = 4000, now = Date.now() } = {}) {
  const dir = path.join(home, ORIGINALS_DIR);
  let files;
  try { files = fs.readdirSync(dir).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })); } catch { return { removed: 0 }; }
  files.sort((a, b) => b.t - a.t);
  let removed = 0;
  files.forEach(({ f, t }, i) => {
    if (i < maxFiles && now - t <= maxAgeDays * 864e5) return;
    try { fs.rmSync(path.join(dir, f)); removed++; } catch { /* already gone */ }
  });
  return { removed };
}
