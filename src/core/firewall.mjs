import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactObject, redactText } from './redactor.mjs';
import { getPersonalVaultDir } from './paths.mjs';
import { writeRawArtifact } from './wiki.mjs';
import { slugify } from './markdown.mjs';
import { runCommandFilter, rawBypass, queryTerms, foldRepeats, commandOf, commandFilterFor } from './command-filters.mjs';

// Tool families the firewall knows by name (case-insensitive). Claude Code calls its shell "Bash";
// Codex hosts use shell / exec_command / shell_command; some MCP-style hosts use run_command.
// Read / Edit / Write are deliberately absent: source files must reach the model losslessly.
export const SHELL_TOOLS = new Set(['bash', 'shell', 'exec_command', 'shell_command', 'run_command']);
export const SEARCH_TOOLS = new Set(['grep', 'glob', 'ripgrep', 'find_files', 'list_files']);
export const WEB_TOOLS = new Set(['webfetch', 'websearch', 'web_fetch', 'web_search']);
// Never trimmed, even when a host (Codex) runs PostToolUse for every tool without a matcher.
export const LOSSLESS_TOOLS = new Set(['read', 'edit', 'write', 'multiedit', 'notebookedit', 'notebookread', 'apply_patch', 'read_file', 'write_file', 'edit_file', 'view_image']);
export function toolFamily(toolName) {
  const n = String(toolName ?? '').toLowerCase();
  return LOSSLESS_TOOLS.has(n) ? 'lossless' : SHELL_TOOLS.has(n) ? 'shell' : SEARCH_TOOLS.has(n) ? 'search' : WEB_TOOLS.has(n) ? 'web' : 'other';
}

const size = value => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value ?? ''));
// Terminal noise that only costs tokens: ANSI colour/cursor codes, progress-bar carriage returns, control bytes.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const cleanLine = line => (line.replace(ANSI, '').split('\r').filter(Boolean).pop() ?? '').replace(CONTROL, '');
const clipLine = line => (line.length > 240 ? line.slice(0, 145) + ' … ' + line.slice(-80) : line);
/** Picked lines in order, with a marker where lines are left out. A gap of one or two short lines is shown instead: the marker costs as much. */
function renderPicks(lines, picks, clip = clipLine) {
  const out = [];
  let last = -1;
  for (const i of [...picks].sort((a, b) => a - b)) {
    const gap = lines.slice(last + 1, i);
    if (gap.length > 2 || gap.join('').length > 160) out.push('... [' + gap.length + ' lines omitted]');
    else out.push(...gap);
    out.push(clip(lines[i]));
    last = i;
  }
  return out;
}
/** Indices of whole lines from one end that fit in maxLines and maxBytes. */
function pageOf(lines, maxLines, maxBytes, fromEnd = false) {
  const out = [];
  for (let n = 0, used = 0; n < Math.min(maxLines, lines.length); n++) {
    const i = fromEnd ? lines.length - 1 - n : n;
    used += Math.min(size(lines[i]), 240) + 1;
    if (used > maxBytes) break;
    out.push(i);
  }
  return out;
}
/** Lines that mention a distinctive term of the tool input (command args, pattern, description) kept per output. */
const QUERY_KEEP = 25;
function compact(text, terms = []) {
  if (!text) return '';
  // Repeats fold first: a line seen 3+ times becomes one line + " (×N)", so noise cannot crowd out signal.
  const lines = foldRepeats(text.split(/\r?\n/).map(cleanLine));
  const failure = /\b(?:AssertionError|TypeError|ReferenceError|SyntaxError|RangeError|Error:|ERR_|FAIL\b|not ok\s|Expected\b|Actual\b|Received\b|Assertion\b|Traceback\b|panic:|fatal:|exit code [1-9]|exited with (?:code )?[1-9]|TS\d{4}:|error\[E\d+\])|✖/i;
  const hunk = /^(?:diff --git |\+\+\+ |--- |@@ )/;
  const frame = /^\s+(?:at\s+|File\s+")/;
  const primary = [], frames = [], headers = [], secondary = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:PASS\b|ok\s+\d+\b|✓|✔|(?:#\s*)?fail\s+0\b|warnings?\b)/i.test(line)) secondary.push(i);
    else if (failure.test(line)) primary.push(i);
    else if (frame.test(line)) frames.push(i);
    else if (hunk.test(line)) headers.push(i);
    else if (/\b(?:warnings?|tests?|pass(?:ed)?|fail(?:ed|ure)?|duration|summary)\b/i.test(line)) secondary.push(i);
  }
  // Select before rendering. Repeated diff headers and passing tests cannot hide an exception.
  const positions = new Set();
  function take(indices, limit) {
    for (const i of indices) {
      if (positions.size >= limit) break;
      if (i >= 0 && i < lines.length) positions.add(i);
    }
  }
  take(primary, 20);
  take(frames, 20);
  take(primary.slice(0, 20).flatMap(i => [i - 1, i + 1]), 20);
  take(headers, 20);
  take(headers.slice(0, 20).flatMap(i => [i - 1, i + 1]), 20);
  take(secondary.slice(0, 6), 20);
  take([0, 1, lines.length - 2, lines.length - 1], 24);
  // Nothing failed and it is no diff: there is no signal to pick out, so show a readable page from each end.
  if (!primary.length && !frames.length && !headers.length) for (const i of [...pageOf(lines, 20, 1500), ...pageOf(lines, 10, 800, true)]) positions.add(i);
  // Query-aware keep: the lines the agent asked for (grep pattern, gh search term...) survive, deterministically.
  if (terms.length) {
    let kept = 0;
    for (let i = 0; i < lines.length && kept < QUERY_KEEP; i++) {
      if (positions.has(i)) continue;
      const low = lines[i].toLowerCase();
      if (terms.some(t => low.includes(t))) { positions.add(i); kept++; }
    }
  }
  return renderPicks(lines, positions).join('\n');
}

// ------------------------------------------------------------------ Grep / Glob
const MAX_FILES = 25;
const MATCH = /^(.+?):(\d+)[:-]/;
const SEARCH_ERROR = /(?:\berror\b|permission denied|no such file|not found|invalid|regex parse|unrecognized|failed|cannot|unable to)/i;
function searchSummary(lines, files, footerPath) {
  return '[OneContext Grep/Glob summary: ' + lines + ' lines across ' + files + ' files -> full output: ' + footerPath + ']';
}
/** Errors first, then the first informative line of up to 25 distinct files, then a one-line summary. */
function compactSearch(text, footerPath) {
  const lines = String(text || '').split(/\r?\n/).map(cleanLine).filter(l => l.trim());
  const errors = [], files = new Map();
  let heading = null;
  for (const line of lines) {
    const m = MATCH.exec(line);
    if (m && !/^\d+$/.test(m[1])) { if (!files.has(m[1])) files.set(m[1], [line]); continue; }
    if (/^\d+[:-]/.test(line) && heading) { // ripgrep --heading: "12:text" under a bare path line
      const kept = files.get(heading);
      if (kept.length < 2) kept.push(line);
      continue;
    }
    if (SEARCH_ERROR.test(line) && !/^[./~\w-][^\s]*$/.test(line)) { if (errors.length < 10) errors.push(line); continue; }
    heading = line.trim();
    if (!files.has(heading)) files.set(heading, [heading]);
  }
  const out = [...errors];
  let n = 0;
  for (const kept of files.values()) { if (n++ >= MAX_FILES) break; out.push(...kept); }
  if (files.size > MAX_FILES) out.push('... [' + (files.size - MAX_FILES) + ' more files omitted]');
  out.push(searchSummary(lines.length, files.size, footerPath));
  return out.map(clipLine).join('\n');
}

// ------------------------------------------------------------------ WebFetch / WebSearch
const URL_RE = /https?:\/\/[^\s"'<>)\]}]+/g;
const ASSET = /\.(?:css|js|mjs|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|map)(?:[?#].*)?$/i;
const BOILER = /^(?:skip to (?:main )?content|menu|home|search|sign (?:in|up|out)|log ?(?:in|out)|subscribe|share|cookies?|accept(?: all)?(?: cookies)?|privacy(?: policy)?|terms(?: of (?:use|service))?|all rights reserved|copyright|©|back to top|toggle navigation|loading\.*|advertisement)\b/i;
const WEB_ERROR = /^(?:error\b|.*\b(?:HTTP|status)(?: code)?:?\s*[45]\d\d\b|request failed|failed to fetch|access denied|forbidden|not found\b)/i;
function stripHtml(text) {
  if (!/<(?:!doctype|html|head|body|div|p|span|a|meta|script|section|article|li)\b/i.test(text)) return text;
  return text
    .replace(/<(script|style|noscript|svg|nav|footer|iframe|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<title[^>]*>/gi, '\n# ')
    .replace(/<h([1-6])[^>]*>/gi, (_, n) => '\n' + '#'.repeat(Number(n)) + ' ')
    .replace(/<(?:br|hr)\s*\/?>|<\/(?:p|div|li|h[1-6]|tr|section|article|title|header|blockquote|pre|ul|ol|table)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
}
function keyUrls(text, limit = 10) {
  const seen = new Set();
  for (const u of String(text || '').match(URL_RE) || []) {
    const url = u.replace(/[.,;:!?]+$/, '');
    if (!ASSET.test(url)) seen.add(url);
    if (seen.size >= limit) break;
  }
  return [...seen];
}
// Hosts already turn a page into an answer or Markdown before it gets here, so it is the text the agent asked for.
// Cutting paragraphs out of it made agents fetch the same page again. It stays whole up to WEB_WHOLE; a longer one
// keeps its first WEB_PAGE bytes in one piece, plus later headings and the lines that match the request.
export const WEB_WHOLE = 24 * 1024, WEB_PAGE = 12 * 1024;
const isHtml = text => stripHtml(text) !== text;
const clipProse = line => (line.length > 1500 ? line.slice(0, 1200) + ' … ' + line.slice(-200) : line);
/** Title and headings, the first ~12 informative lines, key URLs, then a footer to the raw artifact. */
function compactWeb(text, footerPath, { footer = true, urls: extraUrls = [], terms = [] } = {}) {
  const raw = String(text || '');
  if (!isHtml(raw)) {
    if (size(raw) <= WEB_WHOLE) return raw;
    const all = raw.split(/\r?\n/).map(cleanLine), keep = new Set();
    for (let i = 0, used = 0; i < all.length && (used += size(clipProse(all[i])) + 1) <= WEB_PAGE; i++) keep.add(i);
    const from = keep.size;
    let heads = 0, asked = 0;
    for (let i = from; i < all.length; i++) {
      if (/^#{1,6}\s+\S/.test(all[i]) && heads < 40) { keep.add(i); heads++; }
      else if (asked < QUERY_KEEP && terms.some(t => all[i].toLowerCase().includes(t))) { keep.add(i); asked++; }
    }
    const out = renderPicks(all, keep, clipProse), end = Math.max(-1, ...keep);
    if (end < all.length - 1) out.push('... [' + (all.length - 1 - end) + ' lines omitted]');
    if (footer) out.push('[OneContext WebFetch/WebSearch summary: first ' + from + ' of ' + all.length + ' lines, then headings and matching lines -> full output: ' + footerPath + ']');
    return out.join('\n');
  }
  const lines = stripHtml(raw).split(/\r?\n/).map(l => cleanLine(l).replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  const errors = [], picks = new Set();
  let headings = 0, info = 0;
  lines.forEach((line, i) => {
    if (WEB_ERROR.test(line) && errors.length < 5) { errors.push(i); return; }
    if (/^(?:#{1,6}\s+\S|Title:\s*\S)/.test(line)) { if (headings < 8) { picks.add(i); headings++; } return; }
    if (line.length >= 25 && !BOILER.test(line) && info < 12) { picks.add(i); info++; }
  });
  if (terms.length) {
    let kept = 0;
    lines.forEach((line, i) => {
      if (kept >= QUERY_KEEP || picks.has(i) || errors.includes(i)) return;
      const low = line.toLowerCase();
      if (terms.some(t => low.includes(t))) { picks.add(i); kept++; }
    });
  }
  const last = Math.max(-1, ...picks), first = Math.min(...picks);
  const out = [...errors.map(i => lines[i]), ...renderPicks(picks.size ? lines.slice(first) : [], [...picks].map(i => i - first))];
  if (last >= 0 && last < lines.length - 1) out.push('... [' + (lines.length - 1 - last) + ' lines omitted]');
  const urls = [...new Set([...extraUrls, ...keyUrls(raw)])].slice(0, 10);
  if (urls.length) out.push('Key URLs:', ...urls.map(u => '- ' + clipLine(u)));
  if (footer) out.push('[OneContext WebFetch/WebSearch summary: ' + lines.length + ' lines, ' + urls.length + ' URLs -> full output: ' + footerPath + ']');
  return out.join('\n');
}
/** Claude's WebSearch result: [commentary strings | {tool_use_id, content:[{title,url}]}]. */
function compactSearchResults(results, footerPath) {
  let links = 0;
  const out = results.map((entry) => {
    if (typeof entry === 'string') return size(entry) > 600 ? compactWeb(entry, footerPath, { footer: false }) : entry;
    if (entry && typeof entry === 'object' && Array.isArray(entry.content)) {
      const content = entry.content.filter(() => links++ < 12).map(c => (c && typeof c === 'object' ? { ...c, ...(typeof c.title === 'string' ? { title: clipLine(c.title) } : {}) } : c));
      return { ...entry, content };
    }
    return entry;
  });
  out.push('[OneContext WebFetch/WebSearch summary: ' + results.length + ' result entries -> full output: ' + footerPath + ']');
  return out;
}

// ------------------------------------------------------------------ structured JSON / SQL / tables
// MCP tools (dbhub SQL, Slack, GitHub) and curl return row arrays or big nested JSON. A schema plus a
// few rows answers most questions; the full redacted output stays on disk behind the footer path.
const RAW_SLOT = '\u0000ONECONTEXT_RAW\u0000';
const ROW_KEYS = ['rows', 'results', 'data', 'items', 'messages', 'records', 'entries', 'matches', 'hits', 'values', 'nodes', 'edges', 'list', 'issues', 'files'];
const META_KEYS = new Set(['error', 'errors', 'warning', 'warnings', 'status', 'count', 'message', 'code', 'ok', 'success', 'total', 'total_count', 'rowCount', 'row_count']);
const KEEP_KEYS = new Set(['error', 'errors', 'message', 'stack', 'status', 'code', 'ok']);
const isPlain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isRowArray = a => Array.isArray(a) && a.length >= 2 && a.filter(isPlain).length >= a.length * 0.8;
const clipCell = (s, n) => (s.length > n ? s.slice(0, n - 3) + '...' : s);
function cellText(v) {
  const s = v === null ? 'null' : v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return clipCell(s.replace(/\t/g, '\\t').replace(/\r?\n/g, '\\n'), 120);
}
/** JSON in free text: a bare document, or one after a short prefix ("Error: {...}") with optional trailing text. */
function parseJsonLoose(text) {
  const t = String(text || '').trim();
  const m = /[[{]/.exec(t.slice(0, 200));
  if (!m) return null;
  const open = t[m.index], close = open === '{' ? '}' : ']';
  const end = t.lastIndexOf(close);
  if (end <= m.index) return null;
  try {
    return { value: JSON.parse(t.slice(m.index, end + 1)), prefix: t.slice(0, m.index).trim(), suffix: t.slice(end + 1).trim() };
  } catch { return null; }
}
function findRows(v, depth = 0, trail = []) {
  if (isRowArray(v)) return { rows: v, trail };
  if (!isPlain(v) || depth >= 3) return null;
  for (const key of ROW_KEYS) if (key in v) { const r = findRows(v[key], depth + 1, [...trail, v]); if (r) return r; }
  return null;
}
/** Scalars and status/error keys of every object on the way to the rows, verbatim (errors are never clipped). */
function metaLines(trail) {
  const out = [];
  for (const obj of trail) for (const [k, x] of Object.entries(obj)) {
    if (KEEP_KEYS.has(k)) out.push(k + ': ' + (typeof x === 'string' ? x : JSON.stringify(x)));
    else if (META_KEYS.has(k) || x === null || typeof x !== 'object') out.push(k + ': ' + clipCell(typeof x === 'string' ? x : JSON.stringify(x), 200));
  }
  return out;
}
function tableOf(rows) {
  const cols = [];
  const seen = new Set();
  for (const r of rows) if (isPlain(r)) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); cols.push(k); }
  const shown = cols.slice(0, 40);
  const line = r => (isPlain(r) ? shown.map(c => cellText(r[c])).join('\t') : cellText(r));
  const head = rows.length > 15 ? rows.slice(0, 12) : rows;
  const out = [shown.join('\t') + (cols.length > shown.length ? '\t... [' + (cols.length - shown.length) + ' more cols]' : ''), ...head.map(line)];
  if (rows.length > 15) out.push('... [' + (rows.length - 15) + ' rows omitted]', ...rows.slice(-3).map(line));
  return { text: out.join('\n'), cols: cols.length };
}
/** Depth 3, 12 keys per level, 5 items per array, long strings clipped; error/status keys kept verbatim. */
function shrinkJson(v, depth = 0) {
  if (typeof v === 'string') return v.length > 160 ? v.slice(0, 110) + ' ... [' + (v.length - 150) + ' chars] ... ' + v.slice(-40) : v;
  if (Array.isArray(v)) {
    if (depth >= 3) return '[array of ' + v.length + ']';
    const items = v.slice(0, 5).map(x => shrinkJson(x, depth + 1));
    if (v.length > 5) items.push('... [' + (v.length - 5) + ' more items]');
    return items;
  }
  if (isPlain(v)) {
    const keys = Object.keys(v);
    if (depth >= 3) return '{object with ' + keys.length + ' keys}';
    const out = {};
    let n = 0, omitted = 0;
    for (const k of keys) {
      if (KEEP_KEYS.has(k)) out[k] = v[k];
      else if (n < 12) { out[k] = shrinkJson(v[k], depth + 1); n++; } else omitted++;
    }
    if (omitted) out['...'] = '[' + omitted + ' more keys]';
    return out;
  }
  return v;
}
function mdTable(text, footerPath) {
  const lines = String(text || '').split(/\r?\n/);
  const tableish = l => (l.match(/\|/g) || []).length >= 2 || /^\s*[|+]?[\s:=-]*-{3,}[\s|+:=-]*$/.test(l);
  let best = null;
  for (let i = 0; i < lines.length;) {
    if (!tableish(lines[i])) { i++; continue; }
    let j = i;
    while (j < lines.length && tableish(lines[j])) j++;
    if (!best || j - i > best[1] - best[0]) best = [i, j];
    i = j;
  }
  if (!best) return null;
  const run = lines.slice(best[0], best[1]);
  const div = run.slice(0, 4).findIndex(l => /^\s*[|+]?[\s:=-]*-{3,}[\s|+:=-]*$/.test(l));
  const headerEnd = div >= 0 ? div + 1 : 1;
  const body = run.slice(headerEnd).filter(l => !/^\s*[|+]?[\s:=-]*-{3,}[\s|+:=-]*$/.test(l));
  if (body.length < 25) return null;
  const around = part => (Buffer.byteLength(part) > 1500 ? compact(part) : part);
  const pre = lines.slice(0, best[0]).join('\n').trim(), post = lines.slice(best[1]).join('\n').trim();
  const out = [];
  if (pre) out.push(around(pre));
  out.push(...run.slice(0, headerEnd).map(clipLine), ...body.slice(0, 12).map(clipLine), '... [' + (body.length - 15) + ' rows omitted]', ...body.slice(-3).map(clipLine));
  if (post) out.push(around(post));
  out.push('[OneContext table summary: ' + body.length + ' rows -> full output: ' + footerPath + ']');
  return { text: out.join('\n'), mode: 'md_table' };
}
/**
 * Structured summary of a JSON value or text (row arrays become a TSV table, nested objects are shrunk,
 * markdown / ASCII tables keep header + 12 + 3 rows). Returns null when the input is not structured.
 */
export function structuredSummary(input, footerPath, { minNestedBytes = 4096 } = {}) {
  const parsed = typeof input === 'string' ? parseJsonLoose(input) : { value: input, prefix: '', suffix: '' };
  if (parsed && (isPlain(parsed.value) || Array.isArray(parsed.value))) {
    const extra = s => (s ? [s.length > 600 ? clipLine(s.slice(0, 600)) : s] : []);
    const found = findRows(parsed.value);
    if (found && found.rows.length >= 4) {
      const t = tableOf(found.rows);
      const out = [...extra(parsed.prefix), ...metaLines(found.trail), t.text, ...extra(parsed.suffix),
        '[OneContext JSON/SQL summary: ' + found.rows.length + ' rows x ' + t.cols + ' cols -> full output: ' + footerPath + ']'];
      return { text: out.join('\n'), mode: 'json_table' };
    }
    const bytes = typeof input === 'string' ? Buffer.byteLength(input) : size(input);
    if (bytes >= minNestedBytes) {
      const keys = isPlain(parsed.value) ? Object.keys(parsed.value).length + ' top-level keys' : parsed.value.length + ' items';
      const out = [...extra(parsed.prefix), JSON.stringify(shrinkJson(parsed.value), null, 1), ...extra(parsed.suffix),
        '[OneContext JSON summary: ' + keys + ', ' + bytes + ' bytes -> full output: ' + footerPath + ']'];
      return { text: out.join('\n'), mode: 'json_nested' };
    }
    return null;
  }
  return typeof input === 'string' ? mdTable(input, footerPath) : null;
}

// ------------------------------------------------------------------ Read: dedupe, diff, data files
// First reads of source files are lossless. Re-reads of unchanged files become a one-line pointer to
// the copy already in context (an immediate retry always gets the full text back); modified files
// become a unified diff; giant data files (logs, lockfiles, CSV) become a schema + head/tail summary.
export const READ_LIMITS = { snapMin: 2048, snapMax: 512 * 1024, snapsPerSession: 40, diffMin: 4096, diffMaxLines: 4000, dataMin: 6144, dataJsonMin: 12288, staleTurns: 15, rawPageMax: 200 * 1024 };
const CONFIG_JSON = new Set(['package.json', 'tsconfig.json', 'jsconfig.json', 'manifest.json', 'settings.json', 'hooks.json', 'composer.json', 'vercel.json']);
const LOCK_NAMES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'composer.lock', 'cargo.lock', 'poetry.lock']);
const DATA_EXT = /(?:\.(?:log|jsonl|ndjson|csv|tsv|lock|map|svg)|\.min\.(?:js|css))$/i;
const DATA_ERROR = /\b(?:error|exception|fatal|fail(?:ed|ure)?|traceback|panic|critical|denied|refused|timed? ?out)\b/i;
const sha256 = s => createHash('sha256').update(s).digest('hex');
/** 'data' for logs / lockfiles / tabular / minified / big data JSON (when large enough), else 'source' (always lossless first). */
export function readKindOf(filePath, bytes) {
  const base = path.basename(String(filePath || '')).toLowerCase();
  if (LOCK_NAMES.has(base) || DATA_EXT.test(base)) return bytes >= READ_LIMITS.dataMin ? 'data' : 'source';
  if (base.endsWith('.json') && !CONFIG_JSON.has(base) && bytes >= READ_LIMITS.dataJsonMin) return 'data';
  return 'source';
}
/**
 * A full output the firewall saved earlier (<vault>/raw/runs/*). The agent opened it to see what a summary left
 * out, so it is never summarized, deduped or diffed again: personal vault, the hook's vault, any project's .onecontext.
 */
export function isRawRunLog(absPath, vaultDir = null) {
  const p = path.resolve(String(absPath || ''));
  const under = dir => { const rel = path.relative(dir, p); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };
  if (under(path.join(getPersonalVaultDir(), 'raw', 'runs'))) return true;
  if (vaultDir && under(path.join(path.resolve(vaultDir), 'raw', 'runs'))) return true;
  return p.includes(path.sep + path.join('.onecontext', 'raw', 'runs') + path.sep);
}
/** Where the file text lives in a Read response, and how to put new text back in the same shape. */
function readSlot(resp) {
  if (typeof resp === 'string') return { text: resp, put: s => s };
  if (!resp || typeof resp !== 'object') return null;
  if (resp.isImage || resp.type === 'image' || resp.file?.base64 !== undefined) return null;
  if (resp.file && typeof resp.file === 'object') {
    if (resp.type !== 'text' || typeof resp.file.content !== 'string') return null;
    return { text: resp.file.content, put: s => ({ ...resp, file: { ...resp.file, content: s } }) };
  }
  const blocks = Array.isArray(resp) ? resp : Array.isArray(resp.content) ? resp.content : null;
  if (blocks) {
    if (!blocks.length || blocks.some(b => b?.type !== 'text')) return null;
    const put = s => (Array.isArray(resp) ? [{ type: 'text', text: s }] : { ...resp, content: [{ type: 'text', text: s }] });
    return { text: textBlocksOf(blocks), put };
  }
  if (typeof resp.content === 'string') return { text: resp.content, put: s => ({ ...resp, content: s }) };
  return null;
}
const looksBinary = t => /\u0000/.test(t.slice(0, 4096)) || /^[A-Za-z0-9+/=\r\n]{4096,}$/.test(t.slice(0, 8192));

/** Myers O(ND) line diff, bounded to maxD edits (null when the files differ more than that). */
function myers(a, b, maxD) {
  const n = a.length, m = b.length, off = maxD + 1;
  const v = new Int32Array(2 * maxD + 3);
  const trace = [];
  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) {
        const ops = [];
        let cx = n, cy = m;
        for (let e = d; e >= 0; e--) {
          const pv = trace[e], kk = cx - cy;
          const pk = (kk === -e || (kk !== e && pv[off + kk - 1] < pv[off + kk + 1])) ? kk + 1 : kk - 1;
          const px = pv[off + pk], py = px - pk;
          while (cx > px && cy > py) { ops.push([' ', a[cx - 1]]); cx--; cy--; }
          if (e > 0) { if (cx === px) ops.push(['+', b[cy - 1]]); else ops.push(['-', a[cx - 1]]); }
          cx = px; cy = py;
        }
        return ops.reverse();
      }
    }
  }
  return null;
}
/** Unified diff (context lines) of two line arrays; null when too different to be worth it. */
export function unifiedLineDiff(oldText, newText, { context = 2, startLine = 1, maxEdits = 1200 } = {}) {
  const a = String(oldText).split('\n'), b = String(newText).split('\n');
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const mid = myers(a.slice(p, a.length - s), b.slice(p, b.length - s), maxEdits);
  if (!mid) return null;
  const ops = [...a.slice(0, p).map(l => [' ', l]), ...mid, ...a.slice(a.length - s).map(l => [' ', l])];
  const oAt = new Int32Array(ops.length + 1), nAt = new Int32Array(ops.length + 1);
  const changes = [];
  let add = 0, del = 0;
  ops.forEach(([t], i) => {
    oAt[i + 1] = oAt[i] + (t !== '+' ? 1 : 0);
    nAt[i + 1] = nAt[i] + (t !== '-' ? 1 : 0);
    if (t !== ' ') { changes.push(i); if (t === '+') add++; else del++; }
  });
  const out = [];
  for (let i = 0; i < changes.length; i++) {
    const from = Math.max(0, changes[i] - context);
    let last = changes[i];
    while (i + 1 < changes.length && changes[i + 1] - last <= 2 * context + 1) last = changes[++i];
    const to = Math.min(ops.length - 1, last + context);
    const oc = oAt[to + 1] - oAt[from], nc = nAt[to + 1] - nAt[from];
    out.push('@@ -' + (oAt[from] + startLine) + ',' + oc + ' +' + (nAt[from] + startLine) + ',' + nc + ' @@');
    for (let j = from; j <= to; j++) out.push(ops[j][0] + ops[j][1]);
  }
  return { text: out.join('\n'), add, del };
}
/** Schema / headers, first 15 lines, error lines, last 5 lines and a footer naming the file itself. */
export function compactDataFile(text, filePath) {
  const base = path.basename(String(filePath || '')).toLowerCase();
  const lines = String(text || '').split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const footer = '[OneContext data summary: ' + lines.length + ' lines -> full file: ' + filePath + '. Read it again (or with offset/limit) for the full text.]';
  if (/\.(?:json|map)$/.test(base)) {
    const s = structuredSummary(text, filePath, { minNestedBytes: 0 });
    if (s) return s.text.replace(/\[OneContext JSON(?:\/SQL)? summary: ([^\]]*?) -> full output: [^\]]*\]$/, (_, what) => '[OneContext data summary: ' + what + ', ' + lines.length + ' lines -> full file: ' + filePath + '. Read it again (or with offset/limit) for the full text.]');
  }
  const out = [];
  if (/\.(?:jsonl|ndjson)$/.test(base)) {
    const keys = new Set();
    for (const l of lines.slice(0, 50)) { try { const o = JSON.parse(l); if (isPlain(o)) for (const k of Object.keys(o)) keys.add(k); } catch { /* not a row */ } }
    if (keys.size) out.push('schema: ' + clipLine([...keys].join(', ')));
  } else if (/\.(?:csv|tsv)$/.test(base) && lines.length) out.push('headers: ' + clipLine(lines[0]));
  const picks = new Set();
  for (let i = 0; i < Math.min(15, lines.length); i++) picks.add(i);
  let errors = 0;
  for (let i = 15; i < lines.length - 5 && errors < 12; i++) if (DATA_ERROR.test(lines[i])) { picks.add(i); errors++; }
  for (let i = Math.max(0, lines.length - 5); i < lines.length; i++) picks.add(i);
  out.push(...renderPicks(lines, picks, l => clipLine(cleanLine(l))));
  out.push(footer);
  return out.join('\n');
}
function snapDirFor(vaultDir, sessionId) {
  const safe = String(sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return safe ? path.join(vaultDir, 'raw', 'read-snaps', safe) : null;
}
/** Redacted snapshot for later diffs; bounded per file and per session. Old session folders are pruned. */
function writeSnap(vaultDir, sessionId, key, text) {
  try {
    const dir = snapDirFor(vaultDir, sessionId);
    if (!dir) return null;
    if (!fs.existsSync(dir)) {
      const parent = path.dirname(dir);
      try { for (const d of fs.readdirSync(parent)) { const p = path.join(parent, d); if (Date.now() - fs.statSync(p).mtimeMs > 3 * 864e5) fs.rmSync(p, { recursive: true, force: true }); } } catch { /* first one */ }
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const file = path.join(dir, sha256(key).slice(0, 24) + '.txt');
    if (!fs.existsSync(file) && fs.readdirSync(dir).length >= READ_LIMITS.snapsPerSession) return null;
    const clean = redactText(text);
    fs.writeFileSync(file, clean.text, { mode: 0o600 });
    return { snapPath: file, redacted: clean.redactedCount > 0 };
  } catch { return null; }
}

/**
 * Read firewall. `reads` is the session's fingerprint map (mutated in place; `readsChanged` says when
 * to persist it). Without a session id, only first-read data-file compaction applies.
 */
export function filterReadOutput({ toolInput, toolResponse, vaultDir = getPersonalVaultDir(), sessionId = null, reads = null, turn = 0, agentId = null, cwd = process.cwd() }) {
  const before = size(toolResponse);
  const none = (extra = {}) => ({ modified: false, bytesBefore: before, bytesAfter: before, estTokensSaved: 0, redactedCount: 0, ...extra });
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const fp = input.file_path || input.path || toolResponse?.file?.filePath;
  if (!fp || typeof fp !== 'string') return none();
  const slot = readSlot(toolResponse);
  if (!slot || looksBinary(slot.text)) return none();
  const text = slot.text, bytes = Buffer.byteLength(text);
  const abs = path.resolve(cwd || process.cwd(), fp);
  const offset = Number(input.offset) || 0, limit = Number(input.limit) || 0;
  const key = (agentId ? 'agent:' + agentId + '|' : '') + abs + '|' + offset + '|' + limit;
  const lines = text ? text.split('\n').length : 0;
  const sha = sha256(text);
  const tracked = !!(reads && sessionId);
  const prev = tracked ? reads[key] : null;
  const kind = readKindOf(abs, bytes);
  const baseName = path.basename(abs);
  const entry = { sha256: sha, lines, bytes, turn, snapPath: prev?.snapPath || null, redacted: !!prev?.redacted, stubbedLast: false };
  const save = (e = entry) => { if (tracked) reads[key] = e; return tracked; };
  const done = (updated, mode, rawPath) => {
    const after = size(updated);
    if (after >= before) return null;
    return { modified: true, updatedToolOutput: updated, rawPath, bytesBefore: before, bytesAfter: after, estTokensSaved: Math.max(0, Math.floor((before - after) / 4)), redactedCount: 0, mode, readKey: key };
  };
  // Raw output logs pass through untouched, with or without offset/limit. Only a read over the hard cap is cut,
  // and then as a contiguous page with the offset to continue from (never by omitting middle lines).
  if (isRawRunLog(abs, vaultDir)) {
    if (bytes <= READ_LIMITS.rawPageMax) return none({ mode: 'raw_log_full' });
    const all = text.split('\n');
    let used = 0, n = 0;
    while (n < all.length && used + Buffer.byteLength(all[n]) + 1 <= READ_LIMITS.rawPageMax) used += Buffer.byteLength(all[n++]) + 1;
    n = Math.max(n, 1);
    const first = Number(toolResponse?.file?.startLine) || offset || 1;
    const page = all.slice(0, n).join('\n') + '\n[OneContext raw log page: lines ' + first + '-' + (first + n - 1) + ' shown, ' + (all.length - n) + ' more in this read. Read with offset=' + (first + n) + ' (and a limit) for the next page, or find lines with onecontext_search_output.]';
    return done(slot.put(page), 'raw_log_page', abs) || none();
  }
  // Escape hatch: the last answer for this exact read was a stub or a summary, so the agent wants the text.
  // The pass-through below refreshes the fingerprint and snapshot, so later diffs start from this copy.
  const retry = !!prev?.stubbedLast;
  const fresh = !retry && prev && turn - (prev.turn || 0) <= READ_LIMITS.staleTurns && !prev.compacted;
  if (fresh && prev.sha256 === sha && bytes >= READ_LIMITS.snapMin) {
    const stub = '[OneContext Read dedupe: ' + baseName + ' is unchanged since turn ' + (prev.turn || 0) + ' (' + lines + ' lines, sha ' + sha.slice(0, 8) + ') and is already in your context above. Call Read once more on this file if you need the full text repeated.]';
    const r = done(slot.put(stub), 'read_dedupe', abs);
    if (r) { save({ ...prev, stubbedLast: true }); return { ...r, readsChanged: tracked }; }
  }
  if (fresh && prev.sha256 !== sha && bytes >= READ_LIMITS.diffMin && prev.snapPath && !prev.redacted && lines <= READ_LIMITS.diffMaxLines && kind === 'source') {
    try {
      const old = fs.readFileSync(prev.snapPath, 'utf8');
      if (redactText(text).redactedCount === 0 && old.split('\n').length <= READ_LIMITS.diffMaxLines) {
        const startLine = Number(toolResponse?.file?.startLine) || offset || 1;
        const diff = unifiedLineDiff(old, text, { context: 2, startLine });
        if (diff && Buffer.byteLength(diff.text) <= bytes * 0.45) {
          const body = '[OneContext Read diff: ' + baseName + ' changed since turn ' + (prev.turn || 0) + ' (+' + diff.add + '/-' + diff.del + ' lines; unchanged lines are in your earlier Read above)]\n' + diff.text;
          const r = done(slot.put(body), 'read_diff', abs);
          if (r && r.bytesAfter < before - 512) {
            const snap = writeSnap(vaultDir, sessionId, key, text);
            save({ ...entry, snapPath: snap?.snapPath || null, redacted: !!snap?.redacted });
            return { ...r, readsChanged: tracked };
          }
        }
      }
    } catch { /* snapshot gone: full read below */ }
  }
  if (!retry && kind === 'data' && !(limit && limit <= 200) && bytes >= READ_LIMITS.dataMin) {
    const r = done(slot.put(compactDataFile(text, abs)), 'data_compact', abs);
    if (r) { save({ ...entry, snapPath: null, compacted: true, stubbedLast: true }); return { ...r, readsChanged: tracked }; }
  }
  // Lossless pass-through; remember the fingerprint (and a snapshot for diffs) for next time.
  if (!tracked || (bytes < READ_LIMITS.snapMin && !prev)) return none();
  if (kind === 'source' && bytes >= READ_LIMITS.snapMin && bytes <= READ_LIMITS.snapMax) {
    const snap = writeSnap(vaultDir, sessionId, key, text);
    entry.snapPath = snap?.snapPath || null;
    entry.redacted = !!snap?.redacted;
  } else entry.snapPath = null;
  return none({ readsChanged: save(), readKey: key, mode: retry ? 'read_full_retry' : 'read_full' });
}

// ------------------------------------------------------------------ shapes
const textBlocksOf = blocks => blocks.filter(b => b?.type === 'text').map(b => String(b.text ?? '')).join('\n');
/** Where the text lives in a host response: stdio (stdout/stderr), output, string, MCP-style blocks, or other. */
function shapeOf(resp) {
  if (typeof resp === 'string') return 'string';
  if (Array.isArray(resp)) return 'blocks';
  if (resp && typeof resp === 'object') {
    if (Array.isArray(resp.content)) return 'content';
    if (typeof resp.stdout === 'string' || typeof resp.stderr === 'string') return 'stdio';
    if (typeof resp.output === 'string') return 'output';
  }
  return 'other';
}
/** The largest top-level string field of an object (for unknown structured shapes). */
function largestStringKey(obj) {
  let best = null, n = 0;
  for (const [k, v] of Object.entries(obj)) if (typeof v === 'string' && v.length > n) { best = k; n = v.length; }
  return best;
}

/** Cheap pre-check before redaction: a JSON document (maybe after a short prefix) or a pipe table. */
function looksStructured(text) {
  if (typeof text !== 'string') return false;
  const t = text.trimStart();
  if (/^[[{]/.test(t) || /^[^\n]{0,200}?[:\s][[{]\s*["\[{\n]/.test(t.slice(0, 260))) return true;
  return (t.match(/^[^\n]*\|[^\n]*\|[^\n]*$/gm) || []).length >= 25;
}
/** The structured summary placed in the host's exact response shape (stdout, output, blocks, or text). */
function structuredOutput({safe,stdio,shellOutput,blocks,keep,name,toolResponse}) {
  const src = stdio ? String(safe.stdout || '') : shellOutput ? String(safe.output)
    : blocks ? textBlocksOf(Array.isArray(safe) ? safe : safe.content) : safe;
  const s = structuredSummary(src, RAW_SLOT);
  if (!s) return null;
  let updated;
  if (stdio) {
    updated = {...safe, stdout: s.text};
    if (name === 'bash') { updated.interrupted = Boolean(toolResponse.interrupted); updated.isImage = Boolean(toolResponse.isImage); }
  } else if (shellOutput) updated = {...safe, output: s.text};
  else if (blocks) {
    const content = [{type:'text', text:s.text}, ...keep];
    updated = Array.isArray(safe) ? content : {...safe, content};
  } else updated = s.text;
  const after = stdio ? size(updated.stdout || '') + size(updated.stderr || '') : shellOutput ? size(updated.output) : size(updated);
  return {updated, after, mode:s.mode};
}

/** Footer of a trimmed output. The bracketed part is parsed elsewhere (path up to "]"), so the hint stays outside it. */
export const rawFooter = rawPath => '[OneContext full redacted output: ' + rawPath + '] (find lines with onecontext_search_output, or Read it with offset/limit)';
/** Put the saved artifact's path where RAW_SLOT stands in an already-shaped tool output. */
const fillSlot = (updated, absPath) => JSON.parse(JSON.stringify(updated).split(JSON.stringify(RAW_SLOT).slice(1, -1)).join(JSON.stringify(absPath).slice(1, -1)));
/** A one-line JSON document stored as indented JSON, so the raw log can be paged with offset/limit and searched by line. */
function prettyRaw(text) {
  if (typeof text !== 'string' || text.length < 2 || !/^\s*[[{]/.test(text) || text.split('\n').length > text.length / 200) return text;
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}
/** Shell outputs that read an earlier raw log back (cat / sed -n on raw/runs/*) pass through up to this size. */
const RAW_SHELL_MAX = 32 * 1024;
export const SHORT_MAX_LINES = 60, SHORT_MAX_BYTES = 8 * 1024, LISTING_MAX_LINES = 150;
const LISTINGS = new Set(['git-log', 'ls', 'find', 'tree', 'gh-table']);
/** Listing-shaped commands: their output is the answer itself, so folding it just forces a re-read. */
export function isListing(command) {
  const c = String(command || '');
  if (!c) return false;
  if (/(?:^|\s)(?:--help|-h|help)(?:\s|$)/.test(c)) return true;
  try { return LISTINGS.has(commandFilterFor(c)?.name); } catch { return false; }
}
/**
 * Per-command filter (git, ls/find/tree, test runners, tsc/eslint, gh) in the host's exact shape, footer as RAW_SLOT.
 * Runs before the generic compactor; null when no filter fits or it would not cut at least 20%.
 */
function commandOutput({safe,stdio,shellOutput,blocks,keep,name,toolResponse,command,terms}) {
  const exitCode = [toolResponse?.exit_code, toolResponse?.exitCode, toolResponse?.returncode].find(Number.isInteger) ?? null;
  const footer = rawFooter(RAW_SLOT);
  if (stdio) {
    const out = String(safe.stdout || ''), err = String(safe.stderr || '');
    const stream = size(err) > size(out) ? 'stderr' : 'stdout', other = stream === 'stdout' ? 'stderr' : 'stdout';
    const f = runCommandFilter(command, stream === 'stdout' ? out : err, exitCode);
    if (!f) return null;
    const updated = {...safe, [stream]: f.text + '\n' + footer};
    if (other in safe || name === 'bash') { const t = String(safe[other] || ''); updated[other] = size(t) <= STRUCTURED_THRESHOLD ? t : compact(t, terms); }
    if (name === 'bash') { updated.interrupted = Boolean(toolResponse.interrupted); updated.isImage = Boolean(toolResponse.isImage); }
    return {updated, mode:'cmd_' + f.name};
  }
  const src = shellOutput ? String(safe.output) : typeof safe === 'string' ? safe : blocks ? textBlocksOf(Array.isArray(safe) ? safe : safe.content) : null;
  if (src === null) return null;
  const f = runCommandFilter(command, src, exitCode);
  if (!f) return null;
  const text = f.text + '\n' + footer;
  let updated;
  if (shellOutput) updated = {...safe, output: text};
  else if (typeof safe === 'string') updated = text;
  else { const content = [{type:'text', text}, ...keep]; updated = Array.isArray(safe) ? content : {...safe, content}; }
  return {updated, mode:'cmd_' + f.name};
}

/** Structured outputs (JSON rows, nested JSON, tables) are trimmed from 2 KB when that saves at least 35%. */
export const STRUCTURED_THRESHOLD = 2048;
export function filterToolOutput({toolName,toolInput,toolResponse,vaultDir=getPersonalVaultDir(),thresholdBytes=4096,sessionId=null,reads=null,turn=0,agentId=null,cwd}) {
  const name = String(toolName ?? '').toLowerCase();
  const family = toolFamily(name);
  const none = (b = 0) => ({modified:false,bytesBefore:b,bytesAfter:b,estTokensSaved:0,redactedCount:0});
  // Binary payloads (screenshots) must reach the model byte-for-byte.
  if (toolResponse && typeof toolResponse === 'object' && (toolResponse.isImage || toolResponse.type === 'image')) return none();
  if (toolResponse === undefined || toolResponse === null) return none();
  // Bypass: ONECONTEXT_RAW=1 in the hook env, or the command carries `# onecontext:raw` / ONECONTEXT_RAW=1.
  if (process.env.ONECONTEXT_RAW === '1') return none();
  // Claude's Read: lossless first read of source, dedupe / diff on re-reads, summaries for giant data files.
  // Edit / Write / MultiEdit / NotebookEdit / apply_patch and other hosts' read tools stay lossless.
  if (name === 'read') return filterReadOutput({toolInput,toolResponse,vaultDir,sessionId,reads,turn,agentId,cwd});
  if (family === 'lossless') return none();
  const command = commandOf(toolInput);
  if (command && rawBypass(command)) return none();
  const shape = shapeOf(toolResponse);
  const stdio = shape === 'stdio' && (family === 'shell' || name === 'bash');
  const blocks = (shape === 'blocks' || shape === 'content') ? (shape === 'blocks' ? toolResponse : toolResponse.content) : null;
  // Non-text blocks (images, audio, resources) are preserved untouched; only text is firewalled.
  const keep = blocks ? blocks.filter(b => b?.type !== 'text') : [];
  const textBlocks = blocks ? blocks.filter(b => b?.type === 'text') : null;
  const target = blocks ? (shape === 'blocks' ? textBlocks : {...toolResponse, content: textBlocks}) : toolResponse;
  const shellOutput = family === 'shell' && shape === 'output';
  const before = stdio ? size(toolResponse.stdout || '') + size(toolResponse.stderr || '')
    : shellOutput ? size(toolResponse.output) : size(target);
  const text = stdio ? String(toolResponse.stdout || '') + '\n' + String(toolResponse.stderr || '')
    : shellOutput ? toolResponse.output : blocks ? textBlocksOf(textBlocks) : typeof target === 'string' ? target : JSON.stringify(target ?? '');
  if (family === 'shell' && /[\\/]raw[\\/]runs[\\/]/.test(command) && before <= RAW_SHELL_MAX) return none(before);
  const noisy = family === 'shell' && before > 1024 && (text.match(/^(?:\[[^\]\n]+\]|\s*(?:DEBUG|TRACE|INFO|npm (?:http|verbose)))\s/gim) || []).length >= 16;
  // Short output the agent asked for is left whole: folding it costs a raw-log re-read, which is more than the
  // fold saves. Listing commands (git log, ls, find, tree, gh list) and --help stay whole up to LISTING_MAX_LINES.
  if (family === 'shell' && !noisy && before <= SHORT_MAX_BYTES * 2) {
    const lines = text.split('\n').length;
    if (lines <= SHORT_MAX_LINES && before <= SHORT_MAX_BYTES) return none(before);
    if (lines <= LISTING_MAX_LINES && isListing(command)) return none(before);
  }
  if (family === 'web' && before <= WEB_WHOLE && !isHtml(text)) return none(before);
  const structuredOk = family !== 'search' && family !== 'web';
  if (before <= Math.min(thresholdBytes, STRUCTURED_THRESHOLD) && !noisy) return none(before);
  const quick = structuredOk && looksStructured(stdio ? toolResponse.stdout : text);
  if (before <= thresholdBytes && !noisy && !quick) return none(before);
  const clean = redactObject(target);
  const safe = clean.value;
  // Distinctive words of the request (command args, grep pattern, Bash description, web prompt) for query-aware keep.
  const terms = family === 'shell' || family === 'web' ? queryTerms(toolInput) : [];
  // The raw log is plain text, one JSON value per line when the output was a JSON document (MCP blocks included).
  const raw = prettyRaw(stdio ? String(safe.stdout || '') + (safe.stdout && safe.stderr ? '\n' : '') + String(safe.stderr || '')
    : shellOutput ? String(safe.output)
    : typeof safe === 'string' ? safe
    : blocks ? textBlocksOf(Array.isArray(safe) ? safe : safe.content)
    : JSON.stringify(safe, null, 2));
  let saved = null;
  const saveRaw = () => (saved ??= writeRawArtifact(vaultDir,'runs',Date.now() + '-' + randomUUID() + '-' + slugify(redactText(toolName).text).slice(0,48) + '.log',raw));
  const sizeOut = u => (stdio ? size(u.stdout || '') + size(u.stderr || '') : shellOutput ? size(u.output) : size(u));
  const shaped = (s) => {
    const artifact = saveRaw();
    const updatedToolOutput = fillSlot(s.updated, artifact.absPath);
    const after = sizeOut(updatedToolOutput);
    return after < before ? {modified:true,updatedToolOutput,rawPath:artifact.absPath,bytesBefore:before,bytesAfter:after,estTokensSaved:Math.max(0,Math.floor((before-after)/4)),redactedCount:clean.redactedCount+artifact.redactedCount,mode:s.mode} : null;
  };
  // Known commands first (git, ls/find/tree, test runners, tsc/eslint, gh): deterministic, failure-preserving filters.
  if (family === 'shell' && command) {
    const c = commandOutput({safe,stdio,shellOutput,blocks,keep,name,toolResponse,command,terms});
    const r = c && shaped(c);
    if (r) return r;
  }
  if (quick) {
    const s = structuredOutput({safe,stdio,shellOutput,blocks,keep,name,toolResponse});
    const r = s && s.after <= before * 0.65 ? shaped(s) : null;
    if (r) return r;
    if (before <= thresholdBytes && !noisy) return none(before);
  }
  const artifact = saveRaw();
  const rawPath = artifact.absPath;
  const footer = rawFooter(rawPath);
  const compactText = family === 'search' ? t => compactSearch(t, rawPath)
    : family === 'web' ? t => compactWeb(t, rawPath, { terms })
    : t => compact(t, terms) + '\n' + footer;
  let updatedToolOutput;
  if (stdio) {
    const hasStdout = 'stdout' in safe || !('stderr' in safe);
    updatedToolOutput = {...safe};
    if (hasStdout) updatedToolOutput.stdout = [compact(String(safe.stdout || ''), terms),footer].filter(Boolean).join('\n');
    if ('stderr' in safe || name === 'bash') updatedToolOutput.stderr = [compact(String(safe.stderr || ''), terms), hasStdout ? '' : footer].filter(Boolean).join('\n');
    if (name === 'bash') { updatedToolOutput.interrupted = Boolean(toolResponse.interrupted); updatedToolOutput.isImage = Boolean(toolResponse.isImage); }
  } else if (shellOutput) {
    updatedToolOutput = {...safe, output: compactText(String(safe.output))};
  } else if (blocks) {
    const list = Array.isArray(safe) ? safe : safe.content;
    const content = [{type:'text', text:compactText(textBlocksOf(list))}, ...keep];
    updatedToolOutput = Array.isArray(safe) ? content : {...safe, content};
  } else if (typeof safe === 'string' || family === 'other' || !safe || typeof safe !== 'object') {
    updatedToolOutput = compactText(typeof safe === 'string' ? safe : raw);
  } else if (family === 'search') {
    updatedToolOutput = {...safe};
    const names = Array.isArray(safe.filenames) ? safe.filenames : null;
    if (typeof safe.content === 'string' && safe.content) {
      updatedToolOutput.content = compactSearch(safe.content, rawPath);
      if (names && names.length > MAX_FILES) updatedToolOutput.filenames = names.slice(0, MAX_FILES);
    } else if (names) {
      const kept = names.slice(0, MAX_FILES).map(n => (typeof n === 'string' ? clipLine(n) : n));
      if (names.length > MAX_FILES) kept.push('... [' + (names.length - MAX_FILES) + ' more files omitted]');
      kept.push(searchSummary(names.length, new Set(names).size, rawPath));
      updatedToolOutput.filenames = kept;
    } else {
      const key = largestStringKey(safe);
      if (!key) return none(before);
      updatedToolOutput[key] = compactSearch(safe[key], rawPath);
    }
  } else {
    updatedToolOutput = {...safe};
    if (typeof safe.result === 'string') {
      updatedToolOutput.result = compactWeb(safe.result, rawPath, { urls: typeof safe.url === 'string' ? [safe.url] : [], terms });
    } else if (Array.isArray(safe.results)) {
      updatedToolOutput.results = compactSearchResults(safe.results, rawPath);
    } else {
      const key = largestStringKey(safe);
      if (!key) return none(before);
      updatedToolOutput[key] = compactWeb(safe[key], rawPath, { terms });
    }
  }
  const after = stdio ? size(updatedToolOutput.stdout || '') + size(updatedToolOutput.stderr || '')
    : shellOutput ? size(updatedToolOutput.output) : size(updatedToolOutput);
  // A summary that is not smaller than the original is worse than the original.
  if (after >= before) return none(before);
  return {modified:true,updatedToolOutput,rawPath,bytesBefore:before,bytesAfter:after,estTokensSaved:Math.max(0,Math.floor((before-after)/4)),redactedCount:clean.redactedCount+artifact.redactedCount};
}
