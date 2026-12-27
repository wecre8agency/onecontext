// Keeps every connected AI tool connected. A tool is connected by entries in its own config files (MCP server, hooks),
// and those files are rewritten by the tool itself, by its settings sync or by another installer. When that drops
// OneContext's entry, memory and savings stop in that tool with no error. The daemon looks once a minute and connects
// the tool again. The same rules for all of them: only what was there before, never against the user.
import fs from 'node:fs';
import path from 'node:path';
import { getOneContextHome } from './toggle.mjs';

const INSISTS_MS = 10 * 60e3; // removed again this soon after it was put back: someone means it
const MAX_TRIES = 3;
const stateFile = (home) => path.join(home, 'tools-wired.json');
export function readTools(home = getOneContextHome()) {
  try { const s = JSON.parse(fs.readFileSync(stateFile(home), 'utf8')); return s?.tools && typeof s.tools === 'object' ? s.tools : {}; } catch { return {}; }
}
function writeTools(home, tools) {
  const file = stateFile(home), tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ tools }) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}
/** `onecontext uninstall [--only cursor]` is a choice: the tool is not watched any more. */
export function forgetTools(ids, home = getOneContextHome()) {
  const tools = readTools(home);
  if (!ids.some((id) => tools[id])) return;
  for (const id of ids) delete tools[id];
  writeTools(home, tools);
}

/**
 * One look at every tool.
 *  inspect(): [{ id, detected }]   pieces(id): the entries OneContext has in that tool now   rewire(id): connect it again
 * An entry must be missing in two looks in a row (a tool may be in the middle of writing its file).
 * @returns {Promise<string[]>} the tools that were connected again
 */
export async function keepToolsWired({ home = getOneContextHome(), now = Date.now(), inspect, pieces, rewire }) {
  const before = JSON.stringify(readTools(home)), tools = JSON.parse(before), restored = [];
  for (const { id, detected } of inspect()) {
    const known = tools[id];
    if (!detected) { delete tools[id]; continue; } // the tool itself is gone
    const have = pieces(id), lost = known ? known.pieces.filter((p) => !have.includes(p)) : [];
    if (!lost.length) {
      if (have.length && (!known || have.length > known.pieces.length)) tools[id] = { pieces: have, restoredAt: known?.stopped ? null : known?.restoredAt ?? null };
      else if (known?.missing) delete known.missing;
      continue;
    }
    if (!known.missing) { known.missing = now; continue; }
    if (known.restoredAt && now - known.restoredAt < INSISTS_MS) { tools[id] = { pieces: have, stopped: true }; continue; }
    try { await rewire(id); } catch { /* counted below */ }
    const after = pieces(id);
    if (lost.every((p) => after.includes(p))) { tools[id] = { pieces: after, restoredAt: now }; restored.push(id); continue; }
    known.tries = (known.tries || 0) + 1; // its config is broken or read-only: a few tries, then leave it alone
    if (known.tries >= MAX_TRIES) tools[id] = { pieces: after, stopped: true };
  }
  if (JSON.stringify(tools) !== before) {
    // Something was uninstalled while this look ran: that wins.
    const current = readTools(home);
    for (const id of Object.keys(tools)) if (JSON.parse(before)[id] && !current[id]) delete tools[id];
    writeTools(home, tools);
  }
  return restored;
}
