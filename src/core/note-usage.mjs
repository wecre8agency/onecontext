// Note usage: did the agent actually follow the notes recall gave it?
//
// A recall counts as "recalled". A note counts as "used" when, after it was recalled, the agent opened it
// (onecontext_read or a Read of its file) or acted in the way it describes: a tool call that touches one
// of its domains, tools or anchors. Counts live in ONE local JSON file (never in a vault, never synced),
// and feed two things: a small ranking nudge (often recalled, never used => ranks lower) and the
// "used N times" hint on a recalled note.
import fs from 'node:fs';
import path from 'node:path';
import { getOneContextHome } from './paths.mjs';

const MAX_NOTES = 2000;
const file = (home) => path.join(home || getOneContextHome(), 'note-usage.json');

export function loadUsage(home) {
  try { const j = JSON.parse(fs.readFileSync(file(home), 'utf8')); return j && typeof j.notes === 'object' ? j : { notes: {} }; }
  catch { return { notes: {} }; }
}
function saveUsage(data, home) {
  const ids = Object.keys(data.notes);
  if (ids.length > MAX_NOTES) {
    ids.sort((a, b) => String(data.notes[a].last || '').localeCompare(String(data.notes[b].last || '')));
    for (const id of ids.slice(0, ids.length - MAX_NOTES)) delete data.notes[id];
  }
  const f = file(home), tmp = f + '.' + process.pid + '.tmp';
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 }); fs.renameSync(tmp, f); }
  catch { try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ } }
}
function bump(ids, key, home) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!list.length) return;
  const data = loadUsage(home), now = new Date().toISOString();
  for (const id of list) {
    const n = (data.notes[id] ||= { recalled: 0, used: 0 });
    n[key] = (n[key] || 0) + 1;
    n.last = now;
    if (key === 'used') n.lastUsed = now;
  }
  saveUsage(data, home);
}
export const markRecalled = (ids, home) => bump(ids, 'recalled', home);
export const markUsed = (ids, home) => bump(ids, 'used', home);

/** Ranking multiplier: notes recalled 6+ times and used under 1 in 6 drift down, never below 0.6. */
export function usageFactor(stats) {
  const r = Number(stats?.recalled) || 0, u = Number(stats?.used) || 0;
  if (r < 6) return 1;
  const rate = u / r;
  if (rate >= 1 / 6) return Math.min(1.15, 1 + rate * 0.15);
  return Math.max(0.6, 1 - (1 / 6 - rate) * 2.4);
}

/**
 * Which pending (recalled, not yet credited) notes a tool call used. `call` is { tool, input };
 * `pending` is [{ id, filePath, slug, domains, tools, anchors }].
 */
export function notesUsedBy(call, pending) {
  const ti = call?.input || {};
  const text = [ti.file_path, ti.path, ti.command, ti.url, ti.pattern, ti.id, ti.ref, ti.query].filter(Boolean).join(' ').toLowerCase();
  const tool = String(call?.tool || '').toLowerCase();
  if (!text && !tool) return [];
  const out = [];
  for (const p of pending || []) {
    const hit =
      (p.filePath && text.includes(String(p.filePath).toLowerCase())) ||
      (p.id && text.includes(String(p.id).toLowerCase())) ||
      (p.slug && /onecontext_read/.test(tool) && text.includes(String(p.slug).toLowerCase())) ||
      (p.domains || []).some((d) => d && d.length > 3 && text.includes(String(d).toLowerCase())) ||
      (p.anchors || []).some((a) => a && a.length > 3 && text.includes(String(a).toLowerCase())) ||
      (p.tools || []).some((t) => t && t.length > 2 && (tool === String(t).toLowerCase() || new RegExp('(?:^|[\\s;&|])' + String(t).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:\\s|$)').test(text)));
    if (hit) out.push(p.id);
  }
  return out;
}
