// Per-command deterministic filters for shell output: git status / diff / log, ls / find / tree, test
// runners (node --test, npm / pnpm / yarn test, jest, vitest, pytest, mocha), tsc / eslint, and gh tables.
// Each filter is pure: (lines, ctx) -> string | null. null means "not my shape" and the caller falls back to
// the generic compact(). A filter result is used only when it cuts at least MIN_CUT of the bytes AND every
// failure line of the input is still visible in it, so a filter can make output smaller but never hide a failure.
// Zero dependencies; Node built-ins only.

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const cleanLine = line => (line.replace(ANSI, '').split('\r').filter(Boolean).pop() ?? '').replace(CONTROL, '');
const clip = (line, n = 240) => (line.length > n ? line.slice(0, n - 95) + ' … ' + line.slice(-80) : line);
const isPlain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const base = w => String(w || '').split('/').pop();

export const RAW_MARKER = '# onecontext:raw';
/** A filter must cut at least this share of the bytes, or the output goes to the generic compactor instead. */
export const MIN_CUT = 0.2;
const CHECKED_FAILURES = 40;

/** True when the user / agent asked for the raw output: ONECONTEXT_RAW=1 in the hook env or the command, or the marker. */
export function rawBypass(command, env = process.env) {
  if (env && env.ONECONTEXT_RAW === '1') return true;
  const c = String(command ?? '');
  return c.includes(RAW_MARKER) || /(?:^|[\s;&|(])ONECONTEXT_RAW=1(?:\s|$)/.test(c);
}

/** The command string of a shell tool input: Claude `command`, Codex `cmd`, Antigravity `CommandLine`, or an argv array (`bash -lc "..."`). */
export function commandOf(toolInput) {
  const input = isPlain(toolInput) ? toolInput : {};
  const c = input.command ?? input.cmd ?? input.CommandLine;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    const at = c.findIndex(x => x === '-c' || x === '-lc');
    return (at >= 0 && typeof c[at + 1] === 'string' ? c[at + 1] : c.join(' '));
  }
  return '';
}

// ------------------------------------------------------------------ command parsing
/** Pipelines of a command line (`a | b && c` -> [[a, b], [c]]), quotes respected, comments and heredoc bodies dropped. */
function pipelines(command) {
  let c = String(command || '');
  const hd = /<<-?\s*['"]?[A-Za-z_]\w*['"]?/.exec(c);
  if (hd) { const nl = c.indexOf('\n', hd.index); if (nl >= 0) c = c.slice(0, nl); }
  const all = [];
  let stages = [], cur = '', q = null;
  const endStage = () => { stages.push(cur); cur = ''; };
  const endPipe = () => { endStage(); all.push(stages); stages = []; };
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (q) {
      cur += ch;
      if (ch === '\\' && q === '"' && i + 1 < c.length) cur += c[++i];
      else if (ch === q) q = null;
      continue;
    }
    if (ch === '\\' && i + 1 < c.length) { cur += ch + c[++i]; continue; }
    if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(c[i - 1]))) { const nl = c.indexOf('\n', i); i = nl < 0 ? c.length : nl - 1; continue; }
    const two = c.slice(i, i + 2);
    if (two === '&&' || two === '||') { endPipe(); i++; continue; }
    if (ch === ';' || ch === '\n' || (ch === '&' && c[i + 1] !== '>' && c[i - 1] !== '>')) { endPipe(); continue; }
    if (ch === '|') { if (c[i + 1] === '&') i++; endStage(); continue; }
    cur += ch;
  }
  endPipe();
  return all.map(s => s.map(x => x.trim()).filter(Boolean)).filter(s => s.length);
}
const WRAPPERS = new Set(['sudo', 'time', 'nice', 'nohup', 'command', 'exec', 'env', 'noglob', 'npx', 'bunx', 'pnpx', 'dotenv']);
const unquote = w => (/^(['"]).*\1$/.test(w) ? w.slice(1, -1) : w);
/** argv of one pipeline stage with env assignments, wrappers (sudo, npx, env...) and redirections removed. */
function argv(stage) {
  const w = (stage.replace(/^[({\s]+/, '').match(/'[^']*'|"(?:\\.|[^"\\])*"|\S+/g) || []).filter(x => !/^\d*[<>]/.test(x));
  let i = 0;
  while (i < w.length) {
    if (/^[A-Za-z_]\w*=/.test(w[i])) { i++; continue; }
    const b = base(w[i]);
    if (WRAPPERS.has(b)) { i++; while (i < w.length && w[i].startsWith('-')) i++; continue; }
    if (['pnpm', 'yarn', 'npm'].includes(b) && w[i + 1] === 'exec') { i += 2; continue; }
    break;
  }
  return w.slice(i).map(unquote);
}
/** Commands that print nothing (or a line) and may precede the real one: `cd x && npm test`. */
const QUIET = new Set(['cd', 'pushd', 'popd', 'export', 'set', 'unset', 'source', '.', 'true', 'mkdir', 'touch', 'sleep', 'wait', 'umask', 'ulimit', 'alias', 'echo', 'printf', 'clear']);
const PASSTHRU = new Set(['head', 'tail', 'cat', 'tee', 'less', 'more']);

function detect(w) {
  const p = base(w[0]).toLowerCase();
  if (p === 'git') {
    let i = 1;
    while (i < w.length && w[i].startsWith('-')) { if (w[i] === '-C' || w[i] === '-c') i++; i++; }
    const sub = w[i], rest = w.slice(i + 1);
    if (sub === 'status') return 'git-status';
    const summary = rest.some(a => /^--(?:stat|numstat|shortstat|name-only|name-status|summary|dirstat|raw|check)(?:=|$)/.test(a));
    if (sub === 'diff' || sub === 'show') return summary ? null : 'git-diff';
    if (sub === 'log') {
      if (rest.some(a => /^(?:-p|-u|--patch|-U\d*)$/.test(a))) return summary ? null : 'git-diff';
      return summary || rest.some(a => /^--(?:graph|format|pretty)/.test(a)) ? null : 'git-log';
    }
    return null;
  }
  if (['ls', 'exa', 'eza'].includes(p)) return 'ls';
  if (['find', 'fd', 'fdfind'].includes(p)) return 'find';
  if (p === 'tree') return 'tree';
  if (['jest', 'vitest', 'pytest', 'py.test', 'mocha', 'ava'].includes(p)) return 'test';
  if (['node', 'deno'].includes(p) && w.includes('--test') || p === 'deno' && w[1] === 'test') return 'test';
  if (/^python3?(?:\.\d+)?$/.test(p) && w[1] === '-m' && /^(?:pytest|unittest)$/.test(w[2] || '')) return 'test';
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(p)) {
    const s = ['run', 'run-script'].includes(w[1]) ? w[2] : w[1];
    if (/^(?:t|test|tests|test:[\w:.-]+|unit|e2e|coverage)$/.test(s || '')) return 'test';
    if (/^(?:lint|lint:[\w:.-]+|typecheck|type-check|check-types|tsc|types)$/.test(s || '')) return 'diagnostics';
    return null;
  }
  if (['tsc', 'vue-tsc', 'eslint'].includes(p)) return 'diagnostics';
  if (p === 'gh' && (w[1] === 'search' || w[2] === 'list' || (w[1] === 'api' && w.includes('--paginate')))) return 'gh-table';
  return null;
}

/** The one filter that fits a command line, or null (unknown output mixed in, two filters, or a reshaping pipe). */
export function commandFilterFor(command) {
  if (!command || rawBypass(command, {})) return null;
  const ids = new Set();
  for (const stages of pipelines(command)) {
    const w = argv(stages[0]);
    if (!w.length) continue;
    if (QUIET.has(base(w[0]))) continue;
    const id = detect(w);
    if (!id) return null;
    if (stages.slice(1).some(s => !PASSTHRU.has(base(argv(s)[0] || '')))) return null;
    ids.add(id);
  }
  return ids.size === 1 ? FILTERS[[...ids][0]] : null;
}

// ------------------------------------------------------------------ safety: failures stay visible
const FAILURE_KEY = /\b(?:AssertionError|TypeError|ReferenceError|SyntaxError|RangeError|Error:|ERR_[A-Z_]{3,}|FAILED\b|FAIL\b|not ok\b|Traceback\b|panic:|fatal:|[Ee]rror(?:\[E\d+\]|\s+TS\d+:|:))|✖|npm (?:ERR!|error)/;
const isFailureLine = line => FAILURE_KEY.test(line);
function failureCore(line, re = FAILURE_KEY) {
  const m = re.exec(line);
  return m ? line.slice(m.index).trim().slice(0, 100) : null;
}
/** Every failure line (first 40 distinct) of the input must appear, from its failure keyword on, in the output. */
function keepsFailures(lines, out, filter) {
  const seen = new Set();
  for (const l of lines) {
    if (seen.size >= CHECKED_FAILURES) break;
    if (!(filter.isFailure || isFailureLine)(l)) continue;
    const core = failureCore(l, filter.failureKey || FAILURE_KEY);
    if (!core || seen.has(core)) continue;
    seen.add(core);
    if (!out.includes(core)) return false;
  }
  return true;
}

/** Lines seen 3+ times (with real content) collapse to their first occurrence plus " (×N)". */
export function foldRepeats(lines, { min = 3 } = {}) {
  const key = l => l.trim();
  const foldable = l => key(l).length >= 6 && /[A-Za-z0-9]/.test(l);
  const counts = new Map();
  for (const l of lines) if (foldable(l)) counts.set(key(l), (counts.get(key(l)) || 0) + 1);
  const done = new Set(), out = [];
  for (const l of lines) {
    const n = foldable(l) ? counts.get(key(l)) : 1;
    if (n < min) { out.push(l); continue; }
    if (done.has(key(l))) continue;
    done.add(key(l));
    out.push(l + ' (×' + n + ')');
  }
  return out;
}

// ------------------------------------------------------------------ query terms (for query-aware keep)
const STOP = new Set(('a an and are as at be but by for from has have in into is it its of on or that the this to was were will with '
  + 'show list find check run get see print display where what which when why how does did use used using look locate search make '
  + 'file files dir dirs folder output command current status all any each every some more most only just also then than not '
  + 'git npm npx pnpm yarn bun node deno python python3 pip cargo go make cmake bash zsh sh env sudo time cd ls cat head tail '
  + 'grep rg egrep fgrep sed awk sort uniq wc xargs find fd tree echo printf tee less more jq curl wget gh test tests run '
  + 'src lib dist build tmp var usr bin etc dev null true false repos repo search api issue issues pr prs view diff log '
  + 'status show limit json yes no help version verbose quiet recursive').split(/\s+/));
/** Up to 12 distinctive lowercase words from a tool input (command args, grep pattern, query, Bash description, prompt). */
export function queryTerms(toolInput, { max = 12 } = {}) {
  const input = isPlain(toolInput) ? toolInput : {};
  const terms = [];
  const add = word => {
    const w = word.toLowerCase();
    if (w.length < 3 || w.length > 40 || /^\d+$/.test(w) || STOP.has(w) || terms.includes(w) || terms.length >= max) return;
    terms.push(w);
  };
  const words = s => String(s).split(/[^A-Za-z0-9_]+/).filter(Boolean);
  const cmd = commandOf(input).replace(/<<-?\s*['"]?\w+['"]?[\s\S]*$/, '');
  for (const tok of cmd.match(/'[^']*'|"(?:\\.|[^"\\])*"|\S+/g) || []) {
    const t = unquote(tok);
    if (/^-/.test(t) || /^[|&;<>]+$/.test(t) || /^\d*[<>]/.test(t)) continue;
    words(t.includes('=') && !/\s/.test(t) ? t.split('=').slice(1).join('=') : t).forEach(add);
  }
  for (const k of ['pattern', 'query', 'description', 'prompt']) if (typeof input[k] === 'string') words(input[k]).forEach(add);
  return terms;
}

// ------------------------------------------------------------------ git
function gitStatus(lines) {
  const out = [];
  const short = /^([ MADRCUT?!]{2}) (.+)$/;
  const body = lines.filter(l => l.trim());
  const capList = (entries, cap, keepAll) => {
    if (keepAll || entries.length <= cap + 3) return entries.map(e => '  ' + e);
    const shown = entries.slice(0, cap).map(e => '  ' + e);
    const by = new Map();
    for (const e of entries.slice(cap)) { const p = e.replace(/^[a-z ]+:\s+/, ''); const d = p.includes('/') ? p.split('/')[0] + '/' : './'; by.set(d, (by.get(d) || 0) + 1); }
    const top = [...by].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 5).map(([d, n]) => d + ' ' + n).join(', ');
    return [...shown, '  ... and ' + (entries.length - cap) + ' more (' + top + ')'];
  };
  if (body.length && body.every(l => short.test(l) || l.startsWith('## '))) {
    const by = new Map();
    for (const l of body) {
      if (l.startsWith('## ')) { out.push(l); continue; }
      const [, code, file] = short.exec(l);
      if (!by.has(code)) by.set(code, []);
      by.get(code).push(file);
    }
    for (const [code, files] of by) out.push(code.replace(/ /g, '.') + ' (' + files.length + '):', ...capList(files, 25, /U|AA|DD/.test(code)));
    return out.join('\n');
  }
  let section = null;
  const blocks = [];
  for (const l of lines) {
    if (!l.trim() || /^\s*\(use "git /.test(l) || /^\s*\(commit or discard /.test(l)) continue;
    if (/^\S.*:$/.test(l)) { section = { title: l, entries: [] }; blocks.push(section); continue; }
    if (section && /^\s/.test(l)) { section.entries.push(l.trim().replace(/:\s+/, ': ')); continue; }
    section = null;
    blocks.push(l.replace(/\s*\(use "git [^)]*\)\s*$/, ''));
  }
  if (!blocks.some(b => typeof b === 'object')) return null;
  for (const b of blocks) {
    if (typeof b === 'string') out.push(b);
    else out.push(b.title.replace(/:$/, '') + ': (' + b.entries.length + ')', ...capList(b.entries, 25, /unmerged|conflict/i.test(b.title)));
  }
  return out.join('\n');
}

function gitDiff(lines) {
  const fileCount = lines.filter(l => l.startsWith('diff --git ')).length;
  if (!fileCount) return null;
  // 60 changed lines per file, fewer on wide diffs; then fewer again until the summary fits DIFF_MAX bytes.
  // File headers always stay; hunks past a file's line limit are counted, so the agent knows what else to open.
  let out = '';
  for (const perFile of [Math.max(15, Math.min(60, Math.floor(600 / fileCount))), 24, 12, 6, 3]) {
    out = renderDiff(lines, perFile);
    if (Buffer.byteLength(out) <= DIFF_MAX) break;
  }
  return out;
}
export const DIFF_MAX = 8 * 1024;
function renderDiff(lines, PER_FILE) {
  const out = [];
  let inFile = false, inHeader = false, changed = 0, omitted = 0, hunks = 0, files = 0, add = 0, del = 0;
  const flush = () => { if (omitted) out.push('... [' + omitted + ' more changed lines in this file' + (hunks ? ', ' + hunks + ' more hunks' : '') + ']'); changed = 0; omitted = 0; hunks = 0; };
  for (const l of lines) {
    if (l.startsWith('diff --git ')) { flush(); inFile = true; inHeader = true; files++; out.push(l); continue; }
    if (!inFile) { if (l.trim() || (out.length && out[out.length - 1].trim())) out.push(clip(l)); continue; }
    if (inHeader && /^(?:index |--- |\+\+\+ )/.test(l)) continue;
    if (inHeader && /^(?:new file|deleted file|similarity|dissimilarity|rename |copy |old mode|new mode|Binary files)/.test(l)) { out.push(l); continue; }
    if (l.startsWith('@@')) { inHeader = false; if (changed < PER_FILE) out.push(clip(l)); else hunks++; continue; }
    if (/^[+-]/.test(l)) {
      if (l[0] === '+') add++; else del++;
      if (changed < PER_FILE) { out.push(clip(l)); changed++; } else omitted++;
      continue;
    }
    if (l.startsWith('\\') || l.startsWith(' ') || l === '') continue;
    // Anything else ends the file block (the next commit header in `git log -p` / `git show`).
    flush(); inFile = false;
    out.push(clip(l));
  }
  flush();
  return '[OneContext git diff: ' + files + ' files, +' + add + ' -' + del + ' changed lines; unchanged context lines dropped]\n' + out.join('\n');
}
const DIFF_CONTENT = /^(?:[+\- @\\]|diff --git |index |new file|deleted file|similarity|rename |old mode|new mode|Binary files)/;

const MONTHS = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
function shortDate(s) {
  const m = /\b([A-Z][a-z]{2}) (\d{1,2}) [\d:]+ (\d{4})\b/.exec(s);
  if (m && MONTHS[m[1]]) return m[3] + '-' + MONTHS[m[1]] + '-' + m[2].padStart(2, '0');
  const iso = /\b(\d{4}-\d\d-\d\d)\b/.exec(s);
  return iso ? iso[1] : s.trim();
}
function gitLog(lines) {
  if (lines.some(l => l.startsWith('diff --git '))) return null;
  const commits = [], pre = [];
  let cur = null;
  for (const l of lines) {
    const m = /^commit ([0-9a-f]{7,40})(.*)$/.exec(l);
    if (m) { cur = { sha: m[1].slice(0, 10), deco: m[2].trim(), author: '', date: '', subject: null, stat: '' }; commits.push(cur); continue; }
    if (!cur) { if (l.trim()) pre.push(l); continue; }
    if (/^Author:\s/.test(l)) cur.author = l.replace(/^Author:\s*/, '').replace(/\s*<[^>]*>\s*$/, '');
    else if (/^(?:Date|AuthorDate):\s/.test(l)) cur.date = shortDate(l.replace(/^\w+:\s*/, ''));
    else if (/^ {4}\S/.test(l) && cur.subject === null) cur.subject = l.trim();
    else if (/^ \d+ files? changed/.test(l)) cur.stat = '(' + l.trim() + ')';
  }
  if (commits.length < 2) return null;
  const CAP = 100;
  const out = ['[OneContext git log: ' + commits.length + ' commits, one line each; message bodies dropped]', ...pre];
  for (const c of commits.slice(0, CAP)) out.push(clip([c.sha, c.date, c.author ? c.author + ':' : '', c.subject ?? '', c.deco, c.stat].filter(Boolean).join(' ')));
  if (commits.length > CAP) out.push('... [' + (commits.length - CAP) + ' more commits]');
  return out.join('\n');
}

// ------------------------------------------------------------------ ls / find / tree
const LS_LONG = /^([bcdlps-])[rwxsStT-]{9}[@+.]?\s+\d+\s+\S+\s+\S+\s+(\d+(?:,\s*\d+)?|[\d.]+[KMGTPB]?)\s+(?:[A-Z][a-z]{2}\s+\d{1,2}|\d{1,2}\s+[A-Z][a-z]{2})\s+(?:\d{1,2}:\d{2}|\d{4})\s+(.+)$|^([bcdlps-])[rwxsStT-]{9}[@+.]?\s+\d+\s+\S+\s+\S+\s+(\d+|[\d.]+[KMGTPB]?)\s+\d{4}-\d\d-\d\d(?: [\d:.]+(?: [+-]\d{4})?)?\s+(.+)$/;
const human = n => (/^\d+$/.test(n) ? (Number(n) < 1024 ? n + 'B' : Number(n) < 1048576 ? Math.round(Number(n) / 1024) + 'K' : (Number(n) / 1048576).toFixed(1) + 'M') : n.replace(/,\s*/, ','));
const PATH_ERROR = /^(?:ls|find|fd|tree): |Permission denied|No such file or directory|Operation not permitted|Not a directory/;
function ls(lines) {
  const PER_DIR = 60;
  const errors = [], dirs = [];
  let cur = { name: null, entries: [], d: 0, f: 0, l: 0 };
  dirs.push(cur);
  let long = 0;
  for (const l of lines) {
    if (!l.trim()) continue;
    if (PATH_ERROR.test(l)) { errors.push(l); continue; }
    if (/^total \d+/.test(l)) continue;
    if (/^\S.*:$/.test(l) && !LS_LONG.test(l)) { cur = { name: l, entries: [], d: 0, f: 0, l: 0 }; dirs.push(cur); continue; }
    const m = LS_LONG.exec(l);
    if (m) {
      long++;
      const type = m[1] || m[4], sz = m[2] || m[5], name = m[3] || m[6];
      if (name === '.' || name === '..') continue;
      if (type === 'd') { cur.d++; cur.entries.push(name + '/'); }
      else if (type === 'l') { cur.l++; cur.entries.push(name.replace(' -> ', '@ -> ')); }
      else { cur.f++; cur.entries.push(name + (/x/.test(l.slice(1, 10)) && type === '-' ? '*' : '') + ' ' + human(sz)); }
    } else { cur.f++; cur.entries.push(l.trim()); }
  }
  const total = dirs.reduce((n, d) => n + d.entries.length, 0);
  if (total < 20) return null;
  const sum = d => d.entries.length + ' entries (' + d.d + ' dirs, ' + d.f + ' files' + (d.l ? ', ' + d.l + ' links' : '') + ')';
  const out = [...errors];
  for (const d of dirs) {
    if (!d.entries.length && !d.name) continue;
    out.push((d.name ? d.name + ' ' : '') + sum(d) + (long ? '; mode/owner/date columns dropped (add ' + RAW_MARKER + ' to the command for them)' : ''));
    out.push(...d.entries.slice(0, PER_DIR));
    if (d.entries.length > PER_DIR) out.push('... and ' + (d.entries.length - PER_DIR) + ' more');
  }
  return out.join('\n');
}
function find(lines) {
  const PER_DIR = 10, MAX_DIRS = 200;
  const errors = [], groups = new Map();
  let paths = 0;
  for (const l of lines) {
    if (!l.trim()) continue;
    if (PATH_ERROR.test(l)) { errors.push(l); continue; }
    const p = l.trim(), cut = p.lastIndexOf('/');
    const dir = cut >= 0 ? p.slice(0, cut + 1) : '';
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push(cut >= 0 ? p.slice(cut + 1) : p);
    paths++;
  }
  if (paths < 30) return null;
  const out = ['[OneContext find: ' + paths + ' paths in ' + groups.size + ' dirs; first ' + PER_DIR + ' per dir shown]', ...errors];
  let n = 0;
  for (const [dir, names] of groups) {
    if (n++ >= MAX_DIRS) { const rest = [...groups.values()].slice(MAX_DIRS).reduce((a, g) => a + g.length, 0); out.push('... ' + (groups.size - MAX_DIRS) + ' more dirs (' + rest + ' paths)'); break; }
    if (names.length === 1) { out.push(dir + names[0]); continue; }
    out.push((dir || './') + ' (' + names.length + ')', ...names.slice(0, PER_DIR).map(x => '  ' + x));
    if (names.length > PER_DIR) out.push('  ... +' + (names.length - PER_DIR) + ' more in ' + (dir || './'));
  }
  return out.join('\n');
}
function tree(lines) {
  const CAP = 20;
  const ENTRY = /^((?:(?:│|\|)\s{2,3}|\s{4})*)(?:├── |└── |\|-- |`-- )/;
  if (lines.filter(l => ENTRY.test(l)).length < 30) return null;
  const out = [], count = [], skipped = [];
  let skipBelow = Infinity;
  const close = depth => { // emit "... N more" markers for parents at depth >= `depth` that dropped children
    for (let d = count.length - 1; d >= depth; d--) {
      if (skipped[d]) out.push(' '.repeat(4 * d) + '└── ... ' + skipped[d] + ' more entries');
      skipped[d] = 0; count[d] = 0;
    }
    count.length = Math.max(depth, 0);
  };
  for (const l of lines) {
    const m = ENTRY.exec(l);
    if (!m) { close(0); skipBelow = Infinity; out.push(l); continue; }
    const depth = Math.round(m[1].replace(/│/g, '|').length / 4);
    if (depth > skipBelow) { skipped[skipBelow] = (skipped[skipBelow] || 0) + 1; continue; }
    if (count.length > depth + 1) close(depth + 1);
    skipBelow = Infinity;
    count[depth] = (count[depth] || 0) + 1;
    if (count[depth] > CAP) { skipped[depth] = (skipped[depth] || 0) + 1; skipBelow = depth; continue; }
    out.push(l);
  }
  close(0);
  return out.join('\n');
}

// ------------------------------------------------------------------ test runners
const PASS_LINE = /^\s*(?:✔|✓|√|ok \d+\b|PASS\b|PASSED\b|\[PASS\]|# Subtest:|▶ |\S+\.py\s+[.sxX]+\s*(?:\[\s*\d+%\])?$|\S+\.py\s+[.FEsxX]+\s*\[\s*\d+%\]$)/;
const SUMMARY = /^\s*(?:#\s*(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b|ℹ\s*(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b|Tests?:\s|Test Suites:|Test Files\s|Snapshots:|Time:\s|Duration\s|Ran \d+ tests?|=+ .*\b(?:passed|failed|errors?|skipped|deselected|no tests ran)\b.*=+$|OK(?: \(.*\))?$|FAILED \((?:failures|errors)=|\d+ (?:passing|failing|pending)\b)/;
const FAIL_START = /^\s*(?:not ok \d+|✖|×|✗|FAIL\b|●\s|_{3,} .* _{3,}$|={3,} (?:FAILURES|ERRORS) ={3,}$|FAILED\s|ERROR\s|\d+\) \S)/;
const SKIPPED = /^\s*(?:﹣|○\s)|#\s*(?:SKIP|TODO)\b/;
/** A passing test called "throws TypeError" is not a failure. */
const isTestFailure = l => !PASS_LINE.test(l) && isFailureLine(l);
const TAP_PLAN = /^\s*(?:\d+\.\.\d+|TAP version \d+)\s*$/;
const indentOf = l => l.length - l.trimStart().length;
function testRun(lines, ctx) {
  const REGION_MAX = 50, STRAY_MAX = 40;
  const regions = [], seenRegion = new Set(), summary = [], stray = [];
  let recognized = 0, hidden = 0;
  const inRegion = new Set();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (SUMMARY.test(l)) { summary.push(l.trim() ? l : ''); recognized++; inRegion.add(i); continue; }
    if (FAIL_START.test(l)) {
      recognized++;
      const ind = indentOf(l);
      const body = [l];
      let j = i + 1;
      for (; j < lines.length; j++) {
        const m = lines[j];
        if (m.trim() && (SUMMARY.test(m) || TAP_PLAN.test(m) || ((PASS_LINE.test(m) || FAIL_START.test(m)) && indentOf(m) <= ind))) break;
        body.push(m);
      }
      while (body.length > 1 && !body[body.length - 1].trim()) body.pop();
      for (let k = i; k < i + body.length; k++) inRegion.add(k);
      const shown = body.length > REGION_MAX ? [...body.slice(0, REGION_MAX), '  ... [' + (body.length - REGION_MAX) + ' more lines of this failure]'] : body;
      const key = shown.join('\n');
      if (!seenRegion.has(key)) { seenRegion.add(key); regions.push(key); }
      i += body.length - 1;
      continue;
    }
    if (PASS_LINE.test(l)) { recognized++; hidden++; }
  }
  if (!recognized || (!summary.length && !regions.length)) return null;
  for (let i = 0; i < lines.length && stray.length < STRAY_MAX; i++) if (!inRegion.has(i) && isTestFailure(lines[i])) stray.push(clip(lines[i], 400));
  const skipped = lines.filter((l, i) => !inRegion.has(i) && SKIPPED.test(l)).slice(0, 10);
  const exit = Number.isInteger(ctx?.exitCode) && ctx.exitCode !== 0 ? '; exit code ' + ctx.exitCode : '';
  const out = ['[OneContext test output: ' + regions.length + ' failure block' + (regions.length === 1 ? '' : 's') + ' and the summary kept; ' + hidden + ' passing lines hidden' + exit + ']'];
  if (stray.length) out.push(...foldRepeats(stray));
  for (const r of regions) out.push(r.split('\n').map(x => clip(x, 400)).join('\n'));
  out.push(...skipped);
  out.push(...summary.filter((s, i) => s || (i && summary[i - 1])));
  return out.join('\n');
}

// ------------------------------------------------------------------ tsc / eslint
const TSC = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/;
const TSC_PRETTY = /^(.+?):(\d+):(\d+) - (error|warning) (TS\d+): (.*)$/;
const ESLINT_MSG = /^\s+(\d+):(\d+)\s+(error|warning)\s+\S/;
function diagnostics(lines) {
  const files = new Map(), other = [];
  let curFile = null, found = 0, inFrame = false;
  const add = (file, loc, sev, text) => {
    if (!files.has(file)) files.set(file, new Map());
    const g = files.get(file), k = sev + '\u0000' + text;
    if (!g.has(k)) g.set(k, { sev, text, locs: [] });
    g.get(k).locs.push(loc);
    found++;
  };
  for (const raw of lines) {
    const l = raw.replace(/\s+$/, '');
    let m;
    if ((m = TSC.exec(l) || TSC_PRETTY.exec(l))) { add(m[1], m[2] + ':' + m[3], m[4], m[4] + ' ' + m[5] + ': ' + m[6]); curFile = null; inFrame = !!TSC_PRETTY.exec(l); continue; }
    if (curFile && ESLINT_MSG.test(l)) { const t = l.trim(); const loc = /^\d+:\d+/.exec(t)[0]; add(curFile, loc, ESLINT_MSG.exec(l)[3], t.slice(loc.length).trimStart()); continue; }
    if (/^(?:\/|[A-Za-z]:\\|\.{0,2}\/|[\w@.-]+\/)\S*\.\w+$/.test(l.trim()) && !/\s/.test(l.trim())) { curFile = l.trim(); inFrame = false; continue; }
    if (inFrame && (/^\s*\d+\s/.test(l) || /^\s*~+\s*$/.test(l) || !l.trim())) continue;
    inFrame = false;
    if (l.trim()) other.push(l);
  }
  if (found < 3) return null;
  const out = [];
  for (const [file, groups] of files) {
    const all = [...groups.values()];
    const e = all.filter(g => g.sev === 'error'), w = all.filter(g => g.sev === 'warning');
    const ne = e.reduce((n, g) => n + g.locs.length, 0), nw = w.reduce((n, g) => n + g.locs.length, 0);
    out.push(file + ' (' + [ne ? ne + ' error' + (ne === 1 ? '' : 's') : '', nw ? nw + ' warning' + (nw === 1 ? '' : 's') : ''].filter(Boolean).join(', ') + ')');
    const line = g => '  ' + g.locs[0] + '  ' + g.text + (g.locs.length > 1 ? ' (×' + g.locs.length + ', also at ' + g.locs.slice(1, 6).join(', ') + (g.locs.length > 6 ? ', ...' : '') + ')' : '');
    out.push(...e.map(line), ...w.slice(0, 10).map(line));
    if (w.length > 10) out.push('  ... ' + (w.length - 10) + ' more kinds of warning');
  }
  out.push(...foldRepeats(other).slice(0, 40));
  return out.join('\n');
}
const DIAG_FAILURE = /\berror\b/;

// ------------------------------------------------------------------ gh tables
function ghCell(v) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(ghCell).filter(Boolean).join(',');
  if (isPlain(v)) { for (const k of ['login', 'name', 'title', 'nameWithOwner', 'slug', 'id']) if (typeof v[k] === 'string' || typeof v[k] === 'number') return String(v[k]); return JSON.stringify(v); }
  return String(v);
}
const cellClip = s => { const t = s.replace(/\t/g, ' ').replace(/\r?\n/g, ' ').replace(/^(\d{4}-\d\d-\d\d)T[\d:.]+Z$/, '$1'); return t.length > 80 ? t.slice(0, 77) + '...' : t; };
function renderTable(header, rows) {
  const MAX_ROWS = 500;
  const n = Math.max(header.length, ...rows.map(r => r.length));
  const cols = [], constant = [];
  for (let c = 0; c < n; c++) {
    const vals = rows.map(r => cellClip(r[c] ?? ''));
    if (vals.every(v => !v)) continue;
    if (rows.length >= 3 && vals.every(v => v === vals[0])) { constant.push((header[c] || 'col' + (c + 1)) + '=' + vals[0]); continue; }
    cols.push(c);
  }
  const out = [];
  if (constant.length) out.push('same for all rows: ' + constant.join(', '));
  if (header.length) out.push(cols.map(c => header[c]).join('\t'));
  for (const r of rows.slice(0, MAX_ROWS)) out.push(cols.map(c => cellClip(r[c] ?? '')).join('\t'));
  if (rows.length > MAX_ROWS) out.push('... [' + (rows.length - MAX_ROWS) + ' more rows]');
  return out.join('\n');
}
function ghTable(lines) {
  const text = lines.join('\n').trim();
  if (/^\[/.test(text)) {
    let rows;
    try { rows = JSON.parse(text); } catch { return null; }
    if (!Array.isArray(rows) || rows.length < 2 || !rows.every(isPlain)) return null;
    const header = [];
    for (const r of rows) for (const k of Object.keys(r)) if (!header.includes(k)) header.push(k);
    return '[OneContext gh: ' + rows.length + ' rows, all kept; long cells clipped]\n' + renderTable(header, rows.map(r => header.map(k => ghCell(r[k]))));
  }
  const body = lines.filter(l => l.trim());
  const keep = body.filter(l => /^(?:error|gh: |HTTP [45]\d\d|GraphQL: )/i.test(l));
  const rows = body.filter(l => l.includes('\t')).map(l => l.split('\t'));
  if (rows.length < 3 || rows.length < (body.length - keep.length) * 0.8) return null;
  return [...keep, '[OneContext gh: ' + rows.length + ' rows, all kept; long cells clipped]', renderTable([], rows)].join('\n');
}

// ------------------------------------------------------------------ registry + entry points
export const FILTERS = {
  'git-status': { name: 'git-status', run: gitStatus },
  'git-diff': { name: 'git-diff', run: gitDiff, isFailure: l => !DIFF_CONTENT.test(l) && isFailureLine(l) },
  'git-log': { name: 'git-log', run: gitLog, isFailure: l => !/^ {4}/.test(l) && isFailureLine(l) },
  ls: { name: 'ls', run: ls, isFailure: l => PATH_ERROR.test(l) },
  find: { name: 'find', run: find, isFailure: l => PATH_ERROR.test(l) },
  tree: { name: 'tree', run: tree, isFailure: l => PATH_ERROR.test(l) },
  test: { name: 'test', run: testRun, isFailure: isTestFailure },
  diagnostics: { name: 'diagnostics', run: diagnostics, isFailure: l => DIAG_FAILURE.test(l) || isFailureLine(l), failureKey: new RegExp(FAILURE_KEY.source + '|' + DIAG_FAILURE.source) },
  'gh-table': { name: 'gh-table', run: ghTable, isFailure: l => /^(?:error|gh: |HTTP [45]\d\d|GraphQL: )/i.test(l) },
};

/** Apply one filter with the safety rules: >= MIN_CUT smaller, failures kept, any throw -> null. */
export function applyFilter(filter, output, ctx = {}) {
  try {
    const text = String(output ?? '');
    if (!filter || !text.trim()) return null;
    const lines = text.split(/\r?\n/).map(cleanLine);
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    const out = filter.run(lines, ctx);
    if (typeof out !== 'string' || !out.trim()) return null;
    if (Buffer.byteLength(out) > Buffer.byteLength(text) * (1 - MIN_CUT)) return null;
    if (!keepsFailures(lines, out, filter)) return null;
    return out;
  } catch { return null; }
}
/** { text, name } for the command's filter, or null (no filter, bypass, not its shape, or not worth it). */
export function runCommandFilter(command, output, exitCode = null) {
  if (rawBypass(command)) return null;
  const filter = commandFilterFor(command);
  const text = filter ? applyFilter(filter, output, { command, exitCode }) : null;
  return text ? { text, name: filter.name } : null;
}
/** Filtered output (string) or null: the pure (command, output, exitCode?) entry point. */
export function filterCommandOutput(command, output, exitCode = null) {
  return runCommandFilter(command, output, exitCode)?.text ?? null;
}
