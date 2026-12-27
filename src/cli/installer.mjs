// OneContext universal auto-installer. One command wires every installed LLM harness (Claude Code,
// Claude Desktop, Codex, Antigravity, Cursor, Windsurf, VS Code, Copilot CLI, Cline, Roo, Gemini CLI,
// OpenCode, Zed, Continue, Kiro, Factory, Goose, Amp, Hermes, plus 23 more MCP agents declared in
// NEWER_AGENTS: 42 targets in all) to the local vaults. Idempotent, reversible, never overwrites user
// config: only OneContext-tagged entries are ever added or removed.
import { forgetTools } from '../core/keep-wired.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export const TARGETS = ['claude', 'claude-desktop', 'codex', 'antigravity', 'cursor', 'windsurf', 'vscode', 'copilot', 'cline', 'roo',
  'gemini', 'opencode', 'zed', 'continue', 'kiro', 'factory', 'goose', 'amp', 'hermes'];
const TAG = 'ONECONTEXT_MANAGED=1';
const TOML_START = '# onecontext:start';
const TOML_END = '# onecontext:end';
const YAML_START = TOML_START;
const YAML_END = TOML_END;
const MD_START = '<!-- onecontext:start -->';
const MD_END = '<!-- onecontext:end -->';
const RULE_MARK = '<!-- onecontext:managed -->';

// Claude Code and Codex can each run from more than one config dir: the default one plus the dir
// in $CLAUDE_CONFIG_DIR / $CODEX_HOME (e.g. an Orca profile). Every dir in use gets wired.
const MULTI = {
  claude: { override: 'ONECONTEXT_CLAUDE_DIR', base: '.claude', env: 'CLAUDE_CONFIG_DIR' },
  codex: { override: 'ONECONTEXT_CODEX_DIR', base: '.codex', env: 'CODEX_HOME' },
};
function configDirs(t) {
  const m = MULTI[t];
  if (!m) return [dirFor[t]()];
  if (process.env[m.override]) return [path.resolve(process.env[m.override])];
  const dirs = [path.join(os.homedir(), m.base)];
  if (process.env[m.env]) dirs.push(process.env[m.env]);
  return [...new Set(dirs.map((d) => path.resolve(d)))];
}
/** Existing config dirs of `t` (the default one when none exists yet, for --only). */
function presentDirs(t) {
  const all = configDirs(t);
  const dirs = all.filter((d) => fs.existsSync(d));
  return dirs.length ? dirs : [all[0]];
}
const dirFor = {
  claude: () => configDirs('claude')[0],
  codex: () => configDirs('codex')[0],
  cursor: () => path.resolve(process.env.ONECONTEXT_CURSOR_DIR || path.join(os.homedir(), '.cursor')),
  opencode: () => path.resolve(process.env.ONECONTEXT_OPENCODE_DIR || path.join(os.homedir(), '.config', 'opencode')),
  gemini: () => path.resolve(process.env.ONECONTEXT_GEMINI_DIR || path.join(os.homedir(), '.gemini')),
  hermes: () => path.resolve(process.env.ONECONTEXT_HERMES_DIR || process.env.HERMES_HOME || path.join(os.homedir(), '.hermes')),
  // Antigravity App, CLI, IDE and ACP clients (T3 Code) all read <gemini home>/config, so an
  // ONECONTEXT_GEMINI_DIR override (tests, profiles) moves it too and never touches the real ~/.gemini.
  antigravity: () => path.resolve(process.env.ONECONTEXT_ANTIGRAVITY_DIR || path.join(dirFor.gemini(), 'config')),
};

/**
 * True for test / sandbox runs: a custom ONECONTEXT_HOME or ONECONTEXT_NO_EXTERNAL=1. Isolated runs never probe
 * /Applications, PATH binaries or ~/.t3, and newer targets count as detected only through their explicit
 * ONECONTEXT_<TOOL>_DIR override, so a test can never wire the real user's editors.
 */
export function isIsolated(env = process.env) {
  return env.ONECONTEXT_NO_EXTERNAL === '1'
    || Boolean(env.ONECONTEXT_HOME && path.resolve(env.ONECONTEXT_HOME) !== path.resolve(os.homedir(), '.onecontext'));
}
const isWin = () => process.platform === 'win32';
const isMac = () => process.platform === 'darwin';
const appData = () => process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
/** Per-OS app-support dir: macOS ~/Library/Application Support/<mac>, Windows %APPDATA%/<win>, Linux ~/.config/<linux>. */
function appSupport(mac, win = mac, linux = mac) {
  if (isMac()) return path.join(os.homedir(), 'Library', 'Application Support', mac);
  if (isWin()) return path.join(appData(), win);
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), linux);
}
const vscodeUserDir = () => path.resolve(process.env.ONECONTEXT_VSCODE_DIR || appSupport(path.join('Code', 'User')));
const envDir = (name) => (process.env[name] ? path.resolve(process.env[name]) : null);
Object.assign(dirFor, {
  'claude-desktop': () => envDir('ONECONTEXT_CLAUDE_DESKTOP_DIR') || path.resolve(appSupport('Claude')),
  windsurf: () => envDir('ONECONTEXT_WINDSURF_DIR') || path.join(os.homedir(), '.codeium', 'windsurf'),
  vscode: vscodeUserDir,
  copilot: () => envDir('ONECONTEXT_COPILOT_DIR') || path.resolve(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot')),
  cline: () => envDir('ONECONTEXT_CLINE_DIR') || path.join(vscodeUserDir(), 'globalStorage', 'saoudrizwan.claude-dev', 'settings'),
  roo: () => envDir('ONECONTEXT_ROO_DIR') || path.join(vscodeUserDir(), 'globalStorage', 'rooveterinaryinc.roo-cline', 'settings'),
  zed: () => envDir('ONECONTEXT_ZED_DIR') || (isWin() ? path.join(appData(), 'Zed') : path.join(os.homedir(), '.config', 'zed')),
  continue: () => envDir('ONECONTEXT_CONTINUE_DIR') || path.join(os.homedir(), '.continue'),
  kiro: () => envDir('ONECONTEXT_KIRO_DIR') || path.join(os.homedir(), '.kiro'),
  factory: () => envDir('ONECONTEXT_FACTORY_DIR') || path.join(os.homedir(), '.factory'),
  goose: () => envDir('ONECONTEXT_GOOSE_DIR') || (isWin() ? path.join(appData(), 'Block', 'goose', 'config') : path.join(os.homedir(), '.config', 'goose')),
  amp: () => envDir('ONECONTEXT_AMP_DIR') || (isWin() ? path.join(appData(), 'amp') : path.join(os.homedir(), '.config', 'amp')),
});
/** Antigravity's own app dir (<gemini home>/antigravity), next to the shared <gemini home>/config. */
function antigravityAppDir() {
  if (process.env.ONECONTEXT_ANTIGRAVITY_APP_DIR) return path.resolve(process.env.ONECONTEXT_ANTIGRAVITY_APP_DIR);
  if (process.env.ONECONTEXT_ANTIGRAVITY_DIR) return path.join(path.dirname(path.resolve(process.env.ONECONTEXT_ANTIGRAVITY_DIR)), 'antigravity');
  if (isIsolated() && !process.env.ONECONTEXT_GEMINI_DIR) return null; // never the real ~/.gemini from a test
  return path.join(dirFor.gemini(), 'antigravity');
}

// Env override per newer target: in an isolated run these targets are detected only when it is set.
const OVERRIDE = {
  'claude-desktop': 'ONECONTEXT_CLAUDE_DESKTOP_DIR', windsurf: 'ONECONTEXT_WINDSURF_DIR', vscode: 'ONECONTEXT_VSCODE_DIR',
  copilot: 'ONECONTEXT_COPILOT_DIR', cline: 'ONECONTEXT_CLINE_DIR', roo: 'ONECONTEXT_ROO_DIR', zed: 'ONECONTEXT_ZED_DIR',
  continue: 'ONECONTEXT_CONTINUE_DIR', kiro: 'ONECONTEXT_KIRO_DIR', factory: 'ONECONTEXT_FACTORY_DIR',
  goose: 'ONECONTEXT_GOOSE_DIR', amp: 'ONECONTEXT_AMP_DIR',
};
// Extra signals for real (non-isolated) installs: the app bundle on macOS or the CLI on PATH.
const PROBES = {
  claude: { bins: ['claude'] },
  'claude-desktop': { apps: ['Claude.app'] },
  codex: { apps: ['Codex.app'], bins: ['codex'] },
  antigravity: { apps: ['Antigravity.app'], bins: ['agy', 'antigravity'] },
  cursor: { apps: ['Cursor.app'], bins: ['cursor', 'cursor-agent'] },
  windsurf: { apps: ['Windsurf.app'], bins: ['windsurf'] },
  gemini: { bins: ['gemini'] },
  opencode: { bins: ['opencode'] },
  zed: { bins: ['zed'] },
  kiro: { bins: ['kiro'] },
  factory: { bins: ['droid'] },
  goose: { bins: ['goose'] },
  amp: { bins: ['amp'] },
};
function probed(t) {
  const p = PROBES[t];
  if (!p) return false;
  if (isMac() && (p.apps || []).some((a) => fs.existsSync(path.join('/Applications', a)))) return true;
  return (p.bins || []).some((b) => isCliOnPath(b));
}
export function detected(t) {
  if (OVERRIDE[t]) {
    if (isIsolated() && !process.env[OVERRIDE[t]]) return false;
    // Project-relative targets (fast-agent) never treat the home dir as a project.
    if (NEWER_AGENTS[t]?.project && !process.env[OVERRIDE[t]] && path.resolve(activeProjectDir) === path.resolve(os.homedir())) return false;
    const dir = dirFor[t]();
    if (fs.existsSync(dir)) return true;
    // Cline / Roo store settings under the VS Code extension's globalStorage dir; the extension dir is the signal.
    if ((t === 'cline' || t === 'roo') && !process.env[OVERRIDE[t]] && fs.existsSync(path.dirname(dir))) return true;
    return !isIsolated() && !process.env[OVERRIDE[t]] && probed(t);
  }
  if (configDirs(t).some((d) => fs.existsSync(d))) return true;
  if (t === 'antigravity') {
    const app = antigravityAppDir();
    if (app && fs.existsSync(app)) return true;
    if (!isIsolated() && !process.env.ONECONTEXT_ANTIGRAVITY_DIR && !process.env.ONECONTEXT_GEMINI_DIR
      && fs.existsSync(path.join(os.homedir(), '.t3', 'userdata', 'providers', 'antigravity'))) return true;
  }
  if (isIsolated()) return false;
  // A real install with a binary/app but no config dir yet: only for targets without a dir override in use.
  const overridden = { claude: 'ONECONTEXT_CLAUDE_DIR', codex: 'ONECONTEXT_CODEX_DIR', cursor: 'ONECONTEXT_CURSOR_DIR', opencode: 'ONECONTEXT_OPENCODE_DIR',
    gemini: 'ONECONTEXT_GEMINI_DIR', antigravity: 'ONECONTEXT_ANTIGRAVITY_DIR', hermes: 'ONECONTEXT_HERMES_DIR' }[t];
  if (overridden && process.env[overridden]) return false;
  if (t === 'antigravity' && process.env.ONECONTEXT_GEMINI_DIR) return false;
  return probed(t);
}

// ------------------------------------------------------------------ fs helpers
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  let mode = null;
  try { mode = fs.statSync(file).mode & 0o777; } catch { /* new file */ }
  try {
    fs.writeFileSync(tmp, data);
    // Keep the original permissions (e.g. a 0600 ~/.claude.json stays private).
    if (mode !== null && !isWin()) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}
function readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
function readJson(file) {
  const raw = readText(file);
  if (raw === null || !raw.trim()) return {};
  try { const v = JSON.parse(raw); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object'); return v; }
  catch (e) { throw new Error(`${file} is not valid JSON (${e.message}); left untouched`); }
}
function backupOnce(file) {
  if (fs.existsSync(file) && !fs.existsSync(file + '.onecontext.bak')) fs.copyFileSync(file, file + '.onecontext.bak');
}
function writeJson(file, obj) {
  backupOnce(file);
  writeAtomic(file, JSON.stringify(obj, null, 2) + '\n');
}
/** Replace (or append) a marker-delimited block. Returns new text. */
function upsertBlock(src, start, end, block) {
  const body = `${start}\n${block.trim()}\n${end}`;
  const re = new RegExp(`${esc(start)}[\\s\\S]*?${esc(end)}`);
  if (re.test(src)) return src.replace(re, () => body);
  const base = src.replace(/\s+$/, '');
  return (base ? base + '\n\n' : '') + body + '\n';
}
function stripBlock(src, start, end) {
  const re = new RegExp(`\\n*${esc(start)}[\\s\\S]*?${esc(end)}\\n*`);
  if (!re.test(src)) return null;
  const out = src.replace(re, '\n\n').replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
  return out ? out + '\n' : '';
}
/** Strip a Markdown block from `file`; deletes the file when nothing else is left. Returns a note or null. */
function stripMdFile(file, dry) {
  const src = readText(file);
  if (src === null) return null;
  const out = stripBlock(src, MD_START, MD_END);
  if (out === null) return null;
  if (!dry) { if (out.trim()) writeAtomic(file, out); else fs.rmSync(file, { force: true }); }
  return `removed OneContext block from ${file}`;
}
function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
const tomlStr = (s) => JSON.stringify(String(s));

// ------------------------------------------------------------------ JSONC: comment-preserving edits
// OpenCode (opencode.jsonc) and Gemini CLI (settings.json) accept comments and trailing commas,
// so their files are edited in place: only the OneContext member's text changes, nothing else.
function jsSkip(t, i) {
  for (;;) {
    while (i < t.length && /\s/.test(t[i])) i++;
    if (t.startsWith('//', i)) { const n = t.indexOf('\n', i); i = n < 0 ? t.length : n + 1; continue; }
    if (t.startsWith('/*', i)) { const n = t.indexOf('*/', i + 2); i = n < 0 ? t.length : n + 2; continue; }
    return i;
  }
}
function jsStringEnd(t, i) {
  for (i++; i < t.length; i++) { if (t[i] === '\\') i++; else if (t[i] === '"') return i + 1; }
  throw new Error('unterminated string');
}
function jsValueEnd(t, i) {
  if (t[i] === '"') return jsStringEnd(t, i);
  if (t[i] === '{' || t[i] === '[') {
    let depth = 0;
    while (i < t.length) {
      if (t[i] === '"') { i = jsStringEnd(t, i); continue; }
      if (t.startsWith('//', i) || t.startsWith('/*', i)) { i = jsSkip(t, i); continue; }
      if (t[i] === '{' || t[i] === '[') depth++;
      else if ((t[i] === '}' || t[i] === ']') && --depth === 0) return i + 1;
      i++;
    }
    throw new Error('unbalanced brackets');
  }
  while (i < t.length && !/[\s,}\]/]/.test(t[i])) i++;
  return i;
}
/** Members of the object whose `{` is at `open`: [{ key, keyStart, valueStart, valueEnd }]. */
function jsMembers(t, open) {
  const list = [];
  let i = open + 1;
  for (;;) {
    i = jsSkip(t, i);
    if (i >= t.length) throw new Error('unterminated object');
    if (t[i] === '}') return list;
    if (t[i] === ',') { i++; continue; }
    if (t[i] !== '"') throw new Error(`unexpected "${t[i]}"`);
    const keyStart = i, keyEnd = jsStringEnd(t, i);
    i = jsSkip(t, keyEnd);
    if (t[i] !== ':') throw new Error('expected ":"');
    const valueStart = jsSkip(t, i + 1);
    const valueEnd = jsValueEnd(t, valueStart);
    list.push({ key: JSON.parse(t.slice(keyStart, keyEnd)), keyStart, valueStart, valueEnd });
    i = valueEnd;
  }
}
/** JSONC text to plain JSON text (comments and trailing commas removed, strings untouched). */
export function stripJsonc(t) {
  let out = '';
  for (let i = 0; i < t.length;) {
    if (t[i] === '"') { const e = jsStringEnd(t, i); out += t.slice(i, e); i = e; continue; }
    if (t.startsWith('//', i) || t.startsWith('/*', i)) { const e = jsSkip(t, i); out += ' '; i = e; continue; }
    if (t[i] === ',') { const n = jsSkip(t, i + 1); if (t[n] === '}' || t[n] === ']') { i++; continue; } }
    out += t[i++];
  }
  return out;
}
function parseJsonc(t, file) {
  try { const v = JSON.parse(stripJsonc(t)); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object'); return v; }
  catch (e) { throw new Error(`${file} is not valid JSON/JSONC (${e.message}); left untouched`); }
}
function jsIndent(t) { return /\n([ \t]+)"/.exec(t)?.[1] || '  '; }
const reindent = (json, ind) => json.split('\n').map((l, i) => (i ? ind + l : l)).join('\n');
function insertFirstMember(t, open, hasMembers, body, ind) {
  return t.slice(0, open + 1) + `\n${ind}${body}${hasMembers ? ',' : ''}` + t.slice(open + 1);
}
/** Set t[outer][inner] = value, keeping every other byte of the file. Verified by re-parsing. */
export function jsoncSet(t, outer, inner, value, file = 'file') {
  if (!t.trim()) t = '{}\n';
  parseJsonc(t, file);
  const root = jsSkip(t, 0);
  if (t[root] !== '{') throw new Error(`${file}: top level is not an object; left untouched`);
  const ind = jsIndent(t);
  const rootMembers = jsMembers(t, root);
  const o = rootMembers.find((m) => m.key === outer);
  let out;
  if (!o) {
    const body = `${JSON.stringify(outer)}: ${reindent(JSON.stringify({ [inner]: value }, null, ind), ind)}`;
    out = insertFirstMember(t, root, rootMembers.length > 0, body, ind);
    if (!rootMembers.length && !/\n\s*}\s*$/.test(out)) out = out.replace(/}\s*$/, '\n}\n');
  } else {
    if (t[o.valueStart] !== '{') throw new Error(`${file}: "${outer}" is not an object; left untouched`);
    const innerMembers = jsMembers(t, o.valueStart);
    const m = innerMembers.find((x) => x.key === inner);
    const val = reindent(JSON.stringify(value, null, ind), ind + ind);
    out = m ? t.slice(0, m.valueStart) + val + t.slice(m.valueEnd)
      : insertFirstMember(t, o.valueStart, innerMembers.length > 0, `${JSON.stringify(inner)}: ${val}`, ind + ind);
  }
  const check = parseJsonc(out, file);
  if (JSON.stringify(check[outer]?.[inner]) !== JSON.stringify(value)) throw new Error(`${file}: edit could not be verified; left untouched`);
  return out;
}
function jsDeleteMember(t, open, key) {
  const list = jsMembers(t, open);
  const idx = list.findIndex((m) => m.key === key);
  if (idx < 0) return null;
  const m = list[idx];
  const lineStart = t.lastIndexOf('\n', m.keyStart - 1) + 1;
  const start = /^[ \t]*$/.test(t.slice(lineStart, m.keyStart)) ? lineStart : m.keyStart;
  const j = jsSkip(t, m.valueEnd);
  if (t[j] === ',') { // not the last member: drop "key: value," plus the rest of its line
    let end = j + 1;
    while (end < t.length && /[ \t]/.test(t[end])) end++;
    if (t[end] === '\n') end++;
    return t.slice(0, start) + t.slice(end);
  }
  if (idx > 0) { // last member: drop the comma that precedes it
    const comma = jsSkip(t, list[idx - 1].valueEnd);
    if (t[comma] !== ',') throw new Error('expected ","');
    return t.slice(0, comma) + t.slice(m.valueEnd);
  }
  const close = jsSkip(t, m.valueEnd); // only member
  return t.slice(0, open + 1) + (/^\s*$/.test(t.slice(m.valueEnd, close)) ? '' : t.slice(m.valueEnd, close)) + t.slice(close);
}
/**
 * Remove t[outer][inner] (and t[outer] when it is left empty, unless keepOuter). Returns new text, or
 * null when absent.
 */
export function jsoncDelete(t, outer, inner, file = 'file', { keepOuter = false } = {}) {
  const data = parseJsonc(t, file);
  if (!data[outer] || typeof data[outer] !== 'object' || !(inner in data[outer])) return null;
  const root = jsSkip(t, 0);
  const o = jsMembers(t, root).find((m) => m.key === outer);
  let out = jsDeleteMember(t, o.valueStart, inner);
  const after = parseJsonc(out, file);
  if (!keepOuter && after[outer] && !Object.keys(after[outer]).length) out = jsDeleteMember(out, jsSkip(out, 0), outer);
  const check = parseJsonc(out, file);
  if (check[outer] && inner in check[outer]) throw new Error(`${file}: removal could not be verified; left untouched`);
  return out;
}

// ------------------------------------------------------------------ shared pieces
/**
 * The Node binary written into configs. GUI apps on macOS/Linux (Claude Desktop, Cursor, VS Code, Zed,
 * Antigravity) start children with a minimal PATH (/usr/bin:/bin) that lacks Homebrew's node, so a real
 * install pins the absolute path of the node running the installer. Isolated runs keep a bare `node`.
 */
export function nodeBin(env = process.env) {
  const exe = process.execPath;
  if (!isIsolated(env) && exe && fs.existsSync(exe) && /^node(?:\.exe)?$/i.test(path.basename(exe))) return exe;
  return 'node';
}
/** Shell-safe form of nodeBin() for command strings; bare `node` stays unquoted so old entries still match. */
function nodeCmd() { const n = nodeBin(); return n === 'node' ? n : JSON.stringify(n); }
function mcpCommand(ctx) { return { command: nodeBin(), args: [path.join(ctx.ROOT, 'bin', 'onecontext.mjs'), 'mcp'] }; }
function mcpEnv() { return process.env.ONECONTEXT_HOME ? { ONECONTEXT_HOME: path.resolve(process.env.ONECONTEXT_HOME) } : null; }
function recallDirective() {
  return [
    '## OneContext (local context)',
    '- At task start, call MCP tool `onecontext_brief` with the user request: it returns intent, gaps, the matching micro-skill and a verify cue (advisory).',
    '- Before any non-trivial task, call MCP tool `onecontext_recall` with the task (and `domain` if a website is involved); follow returned verified playbooks. Its `related` list holds the linked topic pages (parent, subtopics, decisions): read the relevant ones with `onecontext_read`.',
    '- In any git repo, read `.onecontext/wiki/knowledge/project-snapshot.md` before exploring: OneContext creates it on first use and rebuilds it from the repo (layout, scripts, recent commits) whenever git HEAD moves.',
    '- When a task needs a specialized skill (the brief shows `suggest_skill`, or e.g. react, pdf, playwright), call `onecontext_skill_attach` with the topic.',
    '- When the user teaches a repeatable flow, fix, rule or preference (typed, or in a screenshot or file: transcribe it), or you learn a project fact worth keeping (how to run, deploy, a gotcha), call `onecontext_teach` once, short (title + a few steps/gotchas, no logs or transcripts). Facts go in as `type: knowledge`: they are filed into the topic they belong to (e.g. Architecture › Backend) instead of new pages. Never include secrets or OTPs.',
    '- When two things in memory are connected (a topic and the decision behind it, a flow and the API it depends on), relate them with `onecontext_link` (from, to, relation such as "decided by", "depends on", "uses") instead of copying content between pages; `onecontext_teach` also takes `links`.',
  ].join('\n');
}
function isCliOnPath(name = 'onecontext') {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const names = process.platform === 'win32' ? [name + '.cmd', name + '.exe', name] : [name];
  for (const dir of dirs) {
    for (const n of names) {
      const candidate = path.join(dir, n);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile() && (process.platform === 'win32' || (st.mode & 0o111) !== 0)) return candidate;
      } catch { /* missing */ }
    }
  }
  return null;
}

// ------------------------------------------------------------------ hooks (Claude Code + Codex share one format)
function claudeHooks(ctx) {
  const spec = JSON.parse(fs.readFileSync(path.join(ctx.ROOT, 'plugin', 'hooks', 'hooks.json'), 'utf8')).hooks;
  const out = {};
  for (const [event, groups] of Object.entries(spec)) {
    out[event] = groups.map((g) => ({
      ...(g.matcher ? { matcher: g.matcher } : {}),
      hooks: g.hooks.map((h) => ({
        ...h,
        command: `${TAG} ` + h.command.replace(/\$\{ONECONTEXT_ROOT:-\$\{CLAUDE_PLUGIN_ROOT\}\/\.\.\}/g, ctx.ROOT).replace(/^node /, nodeCmd() + ' '),
      })),
    }));
  }
  return out;
}
// Codex hook events that OneContext uses (Codex has no PostToolUseFailure). Codex names its tools
// differently from Claude Code (shell, apply_patch, mcp__…), so tool hooks match every tool and
// the hook scripts themselves decide whether a playbook is relevant.
const CODEX_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PreCompact', 'PostCompact', 'SessionEnd'];
function codexHooks(ctx) {
  const all = claudeHooks(ctx), out = {};
  for (const event of CODEX_EVENTS) {
    if (!all[event]) continue;
    out[event] = all[event].map(({ matcher, ...g }) => (event === 'PreToolUse' || event === 'PostToolUse' || !matcher ? g : { matcher, ...g }));
  }
  return out;
}
const isOurs = (h) => typeof h?.command === 'string' && h.command.startsWith(TAG + ' ');
function stripTaggedHooks(settings) {
  let removed = 0;
  for (const [event, groups] of Object.entries(settings.hooks || {})) {
    if (!Array.isArray(groups)) continue;
    const kept = [];
    for (const g of groups) {
      const inner = Array.isArray(g?.hooks) ? g.hooks.filter((h) => !isOurs(h)) : g?.hooks;
      if (Array.isArray(g?.hooks) && inner.length !== g.hooks.length) { removed += g.hooks.length - inner.length; if (inner.length) kept.push({ ...g, hooks: inner }); } else kept.push(g);
    }
    if (kept.length) settings.hooks[event] = kept; else delete settings.hooks[event];
  }
  if (settings.hooks && !Object.keys(settings.hooks).length) delete settings.hooks;
  return removed;
}
/** Append ours after existing groups, so other tools' hooks keep their positions (Codex keys trust by position). */
function mergeHooks(existing = {}, ours) {
  const out = { ...existing };
  for (const [event, groups] of Object.entries(ours)) out[event] = [...(Array.isArray(out[event]) ? out[event] : []), ...groups];
  return out;
}

// ------------------------------------------------------------------ Claude Code
export function statusCommand(root, node = nodeCmd()) {
  return node + ' ' + JSON.stringify(path.join(root, 'src', 'hooks', 'statusline.mjs'));
}
export function ownsStatusLine(settings, ctx) {
  const line = settings.statusLine;
  return line?.type === 'command' && [ctx.ROOT, settings.env?.ONECONTEXT_ROOT].some(
    root => typeof root === 'string' && root && [nodeCmd(), 'node', JSON.stringify(process.execPath)].some((n) => line.command === statusCommand(root, n))
  );
}
/** Claude Code keeps user MCP servers in ~/.claude.json (default dir) or <CLAUDE_CONFIG_DIR>/.claude.json. */
function claudeJsonFor(dir) {
  if (process.env.ONECONTEXT_CLAUDE_JSON) return path.resolve(process.env.ONECONTEXT_CLAUDE_JSON);
  if (process.env.ONECONTEXT_CLAUDE_DIR || isIsolated()) return path.join(dir, '.claude.json');
  return path.resolve(dir) === path.join(os.homedir(), '.claude') ? path.join(os.homedir(), '.claude.json') : path.join(dir, '.claude.json');
}
async function wireClaudeDir(ctx, dir) {
  const file = path.join(dir, 'settings.json');
  const settings = readJson(file);
  const pluginOn = Object.entries(settings.enabledPlugins || {}).some(([k, v]) => k.startsWith('onecontext@') && v);
  // Parse .claude.json before writing anything, so a malformed one leaves this dir untouched.
  const claudeJson = claudeJsonFor(dir);
  const cjSrc = readText(claudeJson);
  let cjOut = null;
  if (!pluginOn) {
    const entry = { ...mcpCommand(ctx), ...(mcpEnv() ? { env: mcpEnv() } : {}) };
    cjOut = jsoncSet(cjSrc ?? '', 'mcpServers', 'onecontext', entry, claudeJson);
  } else if (cjSrc !== null) parseJsonc(cjSrc, claudeJson);
  const notes = [];
  stripTaggedHooks(settings);
  if (pluginOn) notes.push(`plugin onecontext@* already provides hooks in ${dir}; skipped duplicate hook registration`);
  else settings.hooks = mergeHooks(settings.hooks, claudeHooks(ctx));
  if (settings.statusLine == null || ownsStatusLine(settings, ctx)) {
    settings.statusLine = { type: 'command', command: statusCommand(ctx.ROOT) };
    notes.push('OneContext status line in ' + file);
  }
  settings.env = { ...(settings.env || {}), ONECONTEXT_ROOT: ctx.ROOT };
  writeJson(file, settings);
  notes.push(`hooks + env.ONECONTEXT_ROOT in ${file}`);
  if (cjOut !== null) {
    if (cjOut !== cjSrc) { backupOnce(claudeJson); writeAtomic(claudeJson, cjOut); }
    notes.push(`mcpServers.onecontext in ${claudeJson}`);
  } else notes.push(`plugin onecontext@* already provides the MCP server; skipped mcpServers in ${claudeJson}`);
  const md = path.join(dir, 'CLAUDE.md');
  writeAtomic(md, upsertBlock(readText(md) ?? '', MD_START, MD_END, recallDirective()));
  notes.push(`auto-recall directive in ${md}`);
  // Export verified playbooks as Claude skills (tracked so uninstall removes only these).
  const wiki = await ctx.core('core/wiki.mjs');
  const skills = [];
  if (fs.existsSync(ctx.personalDir())) skills.push(...(wiki.exportPlaybooksToClaudeSkills(ctx.personalDir(), path.join(dir, 'skills')).exported || []));
  notes.push(`${skills.length} playbook skill(s) exported to ${path.join(dir, 'skills')}`);
  return { notes, skills };
}
async function installClaude(ctx, o) {
  const dirs = presentDirs('claude');
  if (o.dry) return { target: 'claude', notes: dirs.flatMap((d) => [`would register hooks + env.ONECONTEXT_ROOT in ${path.join(d, 'settings.json')}`, `would merge mcpServers.onecontext into ${claudeJsonFor(d)}`, `would add auto-recall directive to ${path.join(d, 'CLAUDE.md')}`, `would export verified playbooks to ${path.join(d, 'skills')}`]) };
  const notes = [], skills = [], wired = [], errors = [];
  for (const dir of dirs) {
    try { const r = await wireClaudeDir(ctx, dir); notes.push(...r.notes); skills.push(...r.skills); wired.push(dir); }
    catch (e) { errors.push(e); notes.push(`FAILED ${dir}: ${e.message}`); }
  }
  if (!wired.length) throw errors[0];
  return { target: 'claude', status: errors.length ? 'partial' : undefined, notes, manifest: { dirs: wired, skills } };
}
function uninstallClaude(ctx, o) {
  const dirs = [...new Set([...configDirs('claude'), ...(o.manifest?.claude?.dirs || [])])];
  const notes = [];
  for (const dir of dirs) {
    const cj = claudeJsonFor(dir);
    const cjNote = removeJsonMember(cj, 'mcpServers', 'onecontext', o, { keepFile: true });
    if (cjNote) notes.push(cjNote);
    const md = stripMdFile(path.join(dir, 'CLAUDE.md'), o.dry);
    if (md) notes.push(md);
    const file = path.join(dir, 'settings.json');
    if (!fs.existsSync(file)) continue;
    const settings = readJson(file);
    const n = stripTaggedHooks(settings);
    const hadStatus = ownsStatusLine(settings, ctx);
    if (hadStatus) delete settings.statusLine;
    const hadEnv = settings.env?.ONECONTEXT_ROOT !== undefined;
    if (hadEnv) { delete settings.env.ONECONTEXT_ROOT; if (!Object.keys(settings.env).length) delete settings.env; }
    if (n || hadEnv || hadStatus) {
      if (!o.dry) writeJson(file, settings);
      notes.push(`removed ${n} hook(s)${hadEnv ? ' + env.ONECONTEXT_ROOT' : ''}${hadStatus ? ' + status line' : ''} from ${file}`);
    }
  }
  const roots = dirs.map((d) => path.join(d, 'skills') + path.sep);
  for (const f of o.manifest?.claude?.skills || []) {
    if (!roots.some((r) => f.startsWith(r)) || !fs.existsSync(f)) continue;
    if (!o.dry) { fs.rmSync(f, { force: true }); try { fs.rmdirSync(path.dirname(f)); } catch { /* not empty */ } }
    notes.push(`removed skill ${path.basename(path.dirname(f))}`);
  }
  return { target: 'claude', notes };
}

// ------------------------------------------------------------------ Codex
function wireCodexDir(ctx, dir) {
  const cfg = path.join(dir, 'config.toml'), agents = path.join(dir, 'AGENTS.md'), hooksFile = path.join(dir, 'hooks.json');
  const notes = [];
  const { command, args } = mcpCommand(ctx), env = mcpEnv();
  const table = ['[mcp_servers.onecontext]', `command = ${tomlStr(command)}`, `args = [${args.map(tomlStr).join(', ')}]`];
  if (env) table.push(`env = { ${Object.entries(env).map(([k, v]) => `${k} = ${tomlStr(v)}`).join(', ')} }`);
  // Hooks: the same automatic recall Claude Code gets (Codex reads hooks.json; hooks are on by default).
  // Read first so an invalid hooks.json aborts before anything in this dir is written.
  const hooks = readJson(hooksFile);
  const src = readText(cfg) ?? '';
  const outside = stripBlock(src, TOML_START, TOML_END) ?? src;
  if (/^\s*\[mcp_servers\.onecontext\]/m.test(outside)) notes.push(`${cfg} already defines [mcp_servers.onecontext] by hand; left as is`);
  else { writeAtomic(cfg, upsertBlock(src, TOML_START, TOML_END, table.join('\n'))); notes.push(`[mcp_servers.onecontext] in ${cfg}`); }
  stripTaggedHooks(hooks);
  hooks.hooks = mergeHooks(hooks.hooks, codexHooks(ctx));
  writeJson(hooksFile, hooks);
  notes.push(`hooks in ${hooksFile}`);
  writeAtomic(agents, upsertBlock(readText(agents) ?? '', MD_START, MD_END, recallDirective()));
  notes.push(`auto-recall directive in ${agents}`);
  return notes;
}
function installCodex(ctx, o) {
  const dirs = presentDirs('codex');
  if (o.dry) return { target: 'codex', notes: dirs.flatMap((d) => [`would add [mcp_servers.onecontext] to ${path.join(d, 'config.toml')}`, `would add OneContext hooks to ${path.join(d, 'hooks.json')}`, `would add auto-recall directive to ${path.join(d, 'AGENTS.md')}`]) };
  const notes = [], wired = [], errors = [];
  for (const dir of dirs) {
    try { notes.push(...wireCodexDir(ctx, dir)); wired.push(dir); }
    catch (e) { errors.push(e); notes.push(`FAILED ${dir}: ${e.message}`); }
  }
  if (!wired.length) throw errors[0];
  return {
    target: 'codex', status: errors.length ? 'partial' : undefined, notes, manifest: { dirs: wired },
    next: 'Codex: open `/hooks` once and trust the OneContext hooks (Codex asks before running any new hook).',
  };
}
function uninstallCodex(ctx, o) {
  const notes = [];
  for (const dir of [...new Set([...configDirs('codex'), ...(o.manifest?.codex?.dirs || [])])]) {
    const cfg = path.join(dir, 'config.toml'), src = readText(cfg);
    const out = src === null ? null : stripBlock(src, TOML_START, TOML_END);
    if (out !== null) {
      if (!o.dry) { if (out.trim()) writeAtomic(cfg, out); else fs.rmSync(cfg, { force: true }); }
      notes.push(`removed OneContext block from ${cfg}`);
    }
    const hooksFile = path.join(dir, 'hooks.json');
    if (fs.existsSync(hooksFile)) {
      const hooks = readJson(hooksFile);
      const n = stripTaggedHooks(hooks);
      if (n) {
        if (!o.dry) { if (Object.keys(hooks).length) writeJson(hooksFile, hooks); else fs.rmSync(hooksFile, { force: true }); }
        notes.push(`removed ${n} hook(s) from ${hooksFile}`);
      }
    }
    const md = stripMdFile(path.join(dir, 'AGENTS.md'), o.dry);
    if (md) notes.push(md);
  }
  return { target: 'codex', notes };
}

// ------------------------------------------------------------------ Cursor
function cursorRule(ctx) {
  return `---\ndescription: OneContext local context and playbooks\nalwaysApply: true\n---\n${RULE_MARK}\n` +
    'At task start, call the `onecontext_brief` MCP tool with the user request for intent, gaps, the matching micro-skill and a verify cue (advisory).\n' +
    'Before any non-trivial task, call the `onecontext_recall` MCP tool with the task (and the website domain if relevant) and follow returned verified playbooks.\n' +
    'Before exploring a git repo, read `.onecontext/wiki/knowledge/project-snapshot.md` (rebuilt from the repo whenever git HEAD moves).\n' +
    'When a task needs a specialized skill (the brief shows `suggest_skill`), call the `onecontext_skill_attach` MCP tool with the topic.\n' +
    'When the user teaches a repeatable flow, fix, rule or preference (typed, or in a screenshot or file: transcribe it), or you learn a project fact worth keeping, call `onecontext_teach` once, short (title + a few steps/gotchas, no logs or transcripts); reuse the same title to update a page. Never include secrets or OTPs.\n';
}
/** The Cursor CLI loads a server only after it is approved for the folder it runs in. Approve ours for home + this project. */
function approveCursorCli(projectDir) {
  // Only for the real ~/.cursor that cursor-agent reads (never in isolated runs with redirected dirs).
  if (process.env.ONECONTEXT_CURSOR_DIR || process.env.ONECONTEXT_HOME || process.env.ONECONTEXT_NO_EXTERNAL === '1') return [];
  const bin = isCliOnPath('cursor-agent');
  if (!bin) return [];
  const notes = [];
  for (const cwd of [...new Set([os.homedir(), projectDir].map((p) => path.resolve(p)))].filter((p) => fs.existsSync(p))) {
    const r = spawnSync(bin, ['mcp', 'enable', 'onecontext'], { cwd, encoding: 'utf8', timeout: 20000 });
    notes.push(r.status === 0 ? `Cursor CLI approved onecontext in ${cwd}` : `Cursor CLI approval in ${cwd} failed (run: cursor-agent mcp enable onecontext)`);
  }
  return notes;
}
function cursorHooks(ctx, dir, remove = false, dry = false) {
  const file = path.join(dir,'hooks.json');
  if (remove && !fs.existsSync(file)) return [];
  const cfg = readJson(file);
  if ((cfg.version !== undefined && cfg.version !== 1) ||
      (cfg.hooks !== undefined && (!cfg.hooks || typeof cfg.hooks !== 'object' || Array.isArray(cfg.hooks)))) {
    throw new Error(`${file} has an unsupported hook configuration and was left untouched`);
  }
  const hooks = cfg.hooks ||= {};
  let changed = false;
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const home = mcpEnv()?.ONECONTEXT_HOME;
  const command = TAG + (home ? ' ONECONTEXT_HOME=' + quote(home) : '') + ' ' + (nodeBin() === 'node' ? 'node' : quote(nodeBin())) + ' ' + quote(path.join(ctx.ROOT,'src/hooks/cursor-hook.mjs'));
  for (const event of ['beforeSubmitPrompt','afterShellExecution']) {
    const existing = hooks[event] ?? [];
    if (!Array.isArray(existing)) throw new Error(`${file} has an invalid ${event} array and was left untouched`);
    const kept = existing.filter(h => !(isOurs(h) && h.command.includes('cursor-hook.mjs') && h.command.endsWith('--event ' + event)));
    if (remove && kept.length === existing.length) continue;
    if (!remove) kept.push({command:command + ' --event ' + event});
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
    changed = true;
  }
  if (!changed) return [];
  if (!dry) {
    if (remove && !Object.keys(hooks).length && Object.keys(cfg).every(k => ['version','hooks'].includes(k))) fs.rmSync(file,{force:true});
    else writeJson(file,{...cfg, version:1});
  }
  return [(remove ? 'removed OneContext lifecycle hooks from ' : 'lifecycle hooks in ') + file];
}
function installCursor(ctx, o) {
  const dir = dirFor.cursor(), file = path.join(dir, 'mcp.json');
  const rule = path.join(o.projectDir, '.cursor', 'rules', 'onecontext.mdc');
  const projectOk = fs.existsSync(o.projectDir) && path.resolve(o.projectDir) !== os.homedir();
  if (o.dry) return { target: 'cursor', notes: [`would merge mcpServers.onecontext into ${file}`, `would merge lifecycle hooks into ${path.join(dir,"hooks.json")}`, ...(projectOk ? [`would write ${rule}`] : [])] };
  const cfg = readJson(file);
  const entry = { ...mcpCommand(ctx), ...(mcpEnv() ? { env: mcpEnv() } : {}) };
  cfg.mcpServers = { ...(cfg.mcpServers || {}), onecontext: entry };
  const hookNotes = cursorHooks(ctx,dir);
  writeJson(file, cfg);
  const notes = [`mcpServers.onecontext in ${file}`, ...hookNotes];
  if (projectOk) {
    const existing = readText(rule);
    if (existing === null || existing.includes(RULE_MARK)) { writeAtomic(rule, cursorRule(ctx)); notes.push(`project rule ${rule}`); }
    else notes.push(`${rule} exists and is not OneContext's; left as is`);
  }
  notes.push(...approveCursorCli(o.projectDir));
  return { target: 'cursor', notes, next: 'Cursor CLI: in other folders, approve `onecontext` once when it asks (or run `cursor-agent mcp enable onecontext` there).' };
}
function uninstallCursor(ctx, o) {
  const dir = dirFor.cursor(), file = path.join(dir, 'mcp.json'), notes = cursorHooks(ctx,dir,true,o.dry);
  if (fs.existsSync(file)) {
    const cfg = readJson(file);
    if (cfg.mcpServers && 'onecontext' in cfg.mcpServers) {
      delete cfg.mcpServers.onecontext;
      if (!Object.keys(cfg.mcpServers).length) delete cfg.mcpServers;
      if (!o.dry) { if (Object.keys(cfg).length) writeJson(file, cfg); else fs.rmSync(file, { force: true }); }
      notes.push(`removed mcpServers.onecontext from ${file}`);
    }
  }
  const rule = path.join(o.projectDir, '.cursor', 'rules', 'onecontext.mdc');
  if (readText(rule)?.includes(RULE_MARK)) {
    if (!o.dry) { fs.rmSync(rule, { force: true }); for (const d of [path.dirname(rule), path.dirname(path.dirname(rule))]) { try { fs.rmdirSync(d); } catch { /* not empty */ } } }
    notes.push(`removed ${rule}`);
  }
  return { target: 'cursor', notes };
}

// ------------------------------------------------------------------ OpenCode
function opencodeFile() {
  const dir = dirFor.opencode(), json = path.join(dir, 'opencode.json'), jsonc = path.join(dir, 'opencode.jsonc');
  return !fs.existsSync(json) && fs.existsSync(jsonc) ? jsonc : json;
}
function installOpencode(ctx, o) {
  const file = opencodeFile(), agents = path.join(dirFor.opencode(), 'AGENTS.md');
  if (o.dry) return { target: 'opencode', notes: [`would merge mcp.onecontext into ${file}`, `would add auto-recall directive to ${agents}`] };
  const { command, args } = mcpCommand(ctx);
  const entry = { type: 'local', command: [command, ...args], enabled: true, ...(mcpEnv() ? { environment: mcpEnv() } : {}) };
  if (file.endsWith('.jsonc')) {
    const out = jsoncSet(readText(file), 'mcp', 'onecontext', entry, file);
    backupOnce(file);
    writeAtomic(file, out);
  } else {
    const cfg = readJson(file);
    if (!fs.existsSync(file)) cfg.$schema = 'https://opencode.ai/config.json';
    cfg.mcp = { ...(cfg.mcp || {}), onecontext: entry };
    writeJson(file, cfg);
  }
  writeAtomic(agents, upsertBlock(readText(agents) ?? '', MD_START, MD_END, recallDirective()));
  return { target: 'opencode', notes: [`mcp.onecontext in ${file}`, `auto-recall directive in ${agents}`] };
}
function uninstallOpencode(ctx, o) {
  const notes = [];
  const dir = dirFor.opencode();
  for (const file of [path.join(dir, 'opencode.json'), path.join(dir, 'opencode.jsonc')]) {
    const src = readText(file);
    if (src === null) continue;
    if (file.endsWith('.jsonc')) {
      const out = jsoncDelete(src, 'mcp', 'onecontext', file);
      if (out === null) continue;
      if (!o.dry) writeAtomic(file, out);
    } else {
      const cfg = readJson(file);
      if (!cfg.mcp || !('onecontext' in cfg.mcp)) continue;
      delete cfg.mcp.onecontext;
      if (!Object.keys(cfg.mcp).length) delete cfg.mcp;
      if (!o.dry) writeJson(file, cfg);
    }
    notes.push(`removed mcp.onecontext from ${file}`);
  }
  const md = stripMdFile(path.join(dir, 'AGENTS.md'), o.dry);
  if (md) notes.push(md);
  return { target: 'opencode', notes };
}

// ------------------------------------------------------------------ Gemini CLI
// Gemini CLI hooks: tagged SessionStart + BeforeAgent groups (never AfterTool), appended after the user's own.
const GEMINI_EVENTS = ['SessionStart', 'BeforeAgent'];
function geminiHookGroup(ctx) {
  return { hooks: [{ name: 'onecontext-recall', type: 'command', command: `${TAG} ${nodeCmd()} ${JSON.stringify(path.join(ctx.ROOT, 'src', 'hooks', 'gemini-hook.mjs'))}`, timeout: 5000 }] };
}
/** Re-tag Gemini hooks in JSONC text: strip ours from both events, then add ours back when ctx is given. */
function geminiHooksText(text, file, ctx) {
  let t = text;
  const cur = t.trim() ? parseJsonc(t, file) : {};
  const hooks = cur.hooks;
  if (hooks !== undefined && (!hooks || typeof hooks !== 'object' || Array.isArray(hooks))) throw new Error(`${file} has an invalid "hooks" value; left untouched`);
  let removed = 0;
  for (const ev of GEMINI_EVENTS) {
    const groups = hooks?.[ev];
    if (groups !== undefined && !Array.isArray(groups)) throw new Error(`${file} has an invalid hooks.${ev} value; left untouched`);
    const kept = [];
    for (const g of groups || []) {
      if (!Array.isArray(g?.hooks)) { kept.push(g); continue; }
      const inner = g.hooks.filter((h) => !isOurs(h));
      removed += g.hooks.length - inner.length;
      if (inner.length) kept.push(inner.length === g.hooks.length ? g : { ...g, hooks: inner });
    }
    const next = ctx ? [...kept, geminiHookGroup(ctx)] : kept;
    if (JSON.stringify(next) === JSON.stringify(groups || [])) continue;
    if (next.length) t = jsoncSet(t, 'hooks', ev, next, file);
    else { const d = jsoncDelete(t, 'hooks', ev, file); if (d !== null) t = d; }
  }
  return { text: t, removed };
}
function installGemini(ctx, o) {
  const dir = dirFor.gemini(), file = path.join(dir, 'settings.json'), md = path.join(dir, 'GEMINI.md');
  if (o.dry) return { target: 'gemini', notes: [`would merge mcpServers.onecontext + SessionStart/BeforeAgent hooks into ${file}`, `would add auto-recall directive to ${md}`] };
  const entry = { ...mcpCommand(ctx), ...(mcpEnv() ? { env: mcpEnv() } : {}) };
  const src = readText(file);
  // Compute every edit in memory first: a malformed settings.json throws here and stays untouched.
  const out = geminiHooksText(jsoncSet(src ?? '', 'mcpServers', 'onecontext', entry, file), file, ctx).text;
  if (out !== src) { backupOnce(file); writeAtomic(file, out); }
  writeAtomic(md, upsertBlock(readText(md) ?? '', MD_START, MD_END, recallDirective()));
  return { target: 'gemini', notes: [`mcpServers.onecontext + SessionStart/BeforeAgent hooks in ${file}`, `auto-recall directive in ${md}`] };
}
function uninstallGemini(ctx, o) {
  const dir = dirFor.gemini(), file = path.join(dir, 'settings.json'), notes = [];
  const src = readText(file);
  if (src !== null) {
    const noMcp = jsoncDelete(src, 'mcpServers', 'onecontext', file);
    const { text: out, removed } = geminiHooksText(noMcp ?? src, file, null);
    if (out !== src) {
      if (!o.dry) { if (Object.keys(out.trim() ? parseJsonc(out, file) : {}).length) writeAtomic(file, out); else fs.rmSync(file, { force: true }); }
      if (noMcp !== null) notes.push(`removed mcpServers.onecontext from ${file}`);
      if (removed) notes.push(`removed ${removed} OneContext hook(s) from ${file}`);
    }
  }
  const md = stripMdFile(path.join(dir, 'GEMINI.md'), o.dry);
  if (md) notes.push(md);
  return { target: 'gemini', notes };
}

// ------------------------------------------------------------------ Hermes (config.yaml, line-based edit between markers)
function stripYamlLines(lines) {
  const out = [...lines];
  for (;;) {
    const i = out.findIndex((l) => l.trim() === YAML_START);
    if (i < 0) return out;
    const j = out.findIndex((l, k) => k > i && l.trim() === YAML_END);
    out.splice(i, (j < 0 ? out.length : j + 1) - i);
  }
}
function hermesEntry(ctx, ind) {
  const { command, args } = mcpCommand(ctx), env = mcpEnv(), q = (s) => JSON.stringify(String(s));
  const lines = [`${ind}onecontext:`, `${ind}  command: ${q(command)}`, `${ind}  args:`, ...args.map((a) => `${ind}    - ${q(a)}`)];
  if (env) { lines.push(`${ind}  env:`); for (const [k, v] of Object.entries(env)) lines.push(`${ind}    ${k}: ${q(v)}`); }
  lines.push(`${ind}  enabled: true`);
  return lines;
}
function installHermes(ctx, o) {
  const file = path.join(dirFor.hermes(), 'config.yaml');
  if (o.dry) return { target: 'hermes', notes: [`would add mcp_servers.onecontext to ${file}`] };
  const src = readText(file) ?? '';
  const lines = stripYamlLines(src.split('\n'));
  const key = lines.findIndex((l) => /^mcp_servers:\s*(#.*)?$/.test(l));
  if (key < 0 && lines.some((l) => /^mcp_servers:/.test(l))) {
    return { target: 'hermes', status: 'manual', notes: [`${file} writes mcp_servers inline; left untouched. Add under it: onecontext: { command: ${nodeBin()}, args: [${mcpCommand(ctx).args.join(', ')}] }`] };
  }
  if (key >= 0) {
    const isContent = (l) => l.trim() && !l.trim().startsWith('#');
    const firstChild = lines.findIndex((l, k) => k > key && isContent(l));
    const ind = firstChild > 0 ? (/^([ \t]+)\S/.exec(lines[firstChild])?.[1] || '  ') : '  ';
    let end = lines.findIndex((l, k) => k > key && isContent(l) && /^\S/.test(l));
    if (end < 0) end = lines.length;
    if (lines.slice(key + 1, end).some((l) => l.startsWith(`${ind}onecontext:`))) {
      return { target: 'hermes', notes: [`${file} already defines mcp_servers.onecontext by hand; left as is`] };
    }
    lines.splice(key + 1, 0, `${ind}${YAML_START}`, ...hermesEntry(ctx, ind), `${ind}${YAML_END}`);
  } else {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (lines.length) lines.push('');
    lines.push(YAML_START, 'mcp_servers:', ...hermesEntry(ctx, '  '), YAML_END, '');
  }
  backupOnce(file);
  writeAtomic(file, lines.join('\n'));
  return { target: 'hermes', notes: [`mcp_servers.onecontext in ${file}`] };
}
function uninstallHermes(ctx, o) {
  const file = path.join(dirFor.hermes(), 'config.yaml');
  const src = readText(file);
  if (src === null) return { target: 'hermes', notes: [] };
  const lines = src.split('\n'), out = stripYamlLines(lines);
  if (out.length === lines.length) return { target: 'hermes', notes: [] };
  const text = out.join('\n');
  if (!o.dry) { if (text.trim()) writeAtomic(file, text); else fs.rmSync(file, { force: true }); }
  return { target: 'hermes', notes: [`removed mcp_servers.onecontext from ${file}`] };
}

// ------------------------------------------------------------------ Antigravity (~/.gemini/config/hooks.json + mcp_config.json)
// hooks.json maps a hook-set name to its events; OneContext owns only the "onecontext" key.
const ANTIGRAVITY_KEY = 'onecontext';
const ANTIGRAVITY_MATCHER = 'run_command|read_file|view_file|search_web|read_url_content|call_mcp_tool|mcp_.*|read_resource';
export function antigravityHooks(ctx) {
  const command = `${TAG} ${nodeCmd()} ${JSON.stringify(path.join(ctx.ROOT, 'src', 'hooks', 'antigravity-hook.mjs'))}`;
  const hook = (timeout) => ({ type: 'command', command, timeout });
  return {
    SessionStart: [hook(5)],
    PreInvocation: [hook(4)],
    PostToolUse: [{ matcher: ANTIGRAVITY_MATCHER, hooks: [hook(5)] }],
    Stop: [hook(2)],
  };
}
function installAntigravity(ctx, o) {
  const dir = dirFor.antigravity(), hooksFile = path.join(dir, 'hooks.json'), mcpFile = path.join(dir, 'mcp_config.json');
  if (o.dry) return { target: 'antigravity', notes: [`would set "${ANTIGRAVITY_KEY}" hooks (SessionStart, PreInvocation, PostToolUse, Stop) in ${hooksFile}`, `would merge mcpServers.onecontext into ${mcpFile}`] };
  // Parse both files before writing either, so a malformed file leaves everything untouched.
  const hooks = readJson(hooksFile), mcp = readJson(mcpFile);
  // The Antigravity app also reads <gemini home>/antigravity/mcp_config.json; wire it when that dir exists.
  const appDir = antigravityAppDir(), appFile = appDir && fs.existsSync(appDir) ? path.join(appDir, 'mcp_config.json') : null;
  const appSrc = appFile ? readText(appFile) : null;
  if (appSrc !== null) parseJsonc(appSrc, appFile);
  hooks[ANTIGRAVITY_KEY] = antigravityHooks(ctx);
  const servers = mcp.mcpServers && typeof mcp.mcpServers === 'object' && !Array.isArray(mcp.mcpServers) ? mcp.mcpServers : {};
  mcp.mcpServers = { ...servers, onecontext: { ...mcpCommand(ctx), env: { ONECONTEXT_ROOT: ctx.ROOT, ...(mcpEnv() || {}) } } };
  writeJson(hooksFile, hooks);
  writeJson(mcpFile, mcp);
  const notes = [`"${ANTIGRAVITY_KEY}" hooks in ${hooksFile} (Token Firewall via PostToolUse overwriteResult)`, `mcpServers.onecontext in ${mcpFile}`];
  if (appFile) { setJsonMember(appFile, 'mcpServers', 'onecontext', mcp.mcpServers.onecontext); notes.push(`mcpServers.onecontext in ${appFile}`); }
  return { target: 'antigravity', notes, manifest: { dir, ...(appFile ? { appDirs: [appDir] } : {}) } };
}
function uninstallAntigravity(ctx, o) {
  const dir = dirFor.antigravity(), hooksFile = path.join(dir, 'hooks.json'), mcpFile = path.join(dir, 'mcp_config.json'), notes = [];
  const hooks = readText(hooksFile) === null ? null : readJson(hooksFile);
  if (hooks && Object.hasOwn(hooks, ANTIGRAVITY_KEY)) {
    delete hooks[ANTIGRAVITY_KEY];
    if (!o.dry) writeAtomic(hooksFile, JSON.stringify(hooks, null, 2) + '\n');
    notes.push(`removed "${ANTIGRAVITY_KEY}" hooks from ${hooksFile}`);
  }
  const mcp = readText(mcpFile) === null ? null : readJson(mcpFile);
  if (mcp?.mcpServers && typeof mcp.mcpServers === 'object' && Object.hasOwn(mcp.mcpServers, 'onecontext')) {
    delete mcp.mcpServers.onecontext;
    if (!o.dry) writeAtomic(mcpFile, JSON.stringify(mcp, null, 2) + '\n');
    notes.push(`removed mcpServers.onecontext from ${mcpFile}`);
  }
  const appDirs = new Set((o.manifest?.antigravity?.appDirs || []).filter((d) => typeof d === 'string'));
  const live = antigravityAppDir();
  if (live) appDirs.add(live);
  for (const d of appDirs) { const n = removeJsonMember(path.join(d, 'mcp_config.json'), 'mcpServers', 'onecontext', o); if (n) notes.push(n); }
  return { target: 'antigravity', notes };
}

// ------------------------------------------------------------------ MCP-only JSON/JSONC targets
// Every edit goes through jsoncSet/jsoncDelete: comments, key order and formatting survive, and a
// malformed file throws before anything is written, so that one target fails and the rest go on.
const entryFor = (ctx, pre = {}, post = {}) => ({ ...pre, ...mcpCommand(ctx), ...(mcpEnv() ? { env: mcpEnv() } : {}), ...post });
const MCP_TARGETS = {
  'claude-desktop': { file: (d) => path.join(d, 'claude_desktop_config.json'), outer: 'mcpServers', entry: (ctx) => entryFor(ctx) },
  windsurf: { file: (d) => path.join(d, 'mcp_config.json'), outer: 'mcpServers', entry: (ctx) => entryFor(ctx), md: (d) => path.join(d, 'memories', 'global_rules.md') },
  vscode: { file: (d) => path.join(d, 'mcp.json'), outer: 'servers', entry: (ctx) => entryFor(ctx, { type: 'stdio' }) },
  // Copilot CLI requires a server type and a tool allow-list; '*' exposes every OneContext tool.
  copilot: { file: (d) => path.join(d, 'mcp-config.json'), outer: 'mcpServers', entry: (ctx) => entryFor(ctx, { type: 'local' }, { tools: ['*'] }) },
  cline: { file: (d) => path.join(d, 'cline_mcp_settings.json'), outer: 'mcpServers', entry: (ctx) => entryFor(ctx, {}, { disabled: false }) },
  roo: { file: (d) => path.join(d, 'mcp_settings.json'), outer: 'mcpServers', entry: (ctx) => entryFor(ctx, {}, { disabled: false }) },
  zed: { file: (d) => path.join(d, 'settings.json'), outer: 'context_servers', entry: (ctx) => entryFor(ctx, { source: 'custom' }, { enabled: true }) },
  kiro: { file: (d) => path.join(d, 'settings', 'mcp.json'), outer: 'mcpServers', entry: (ctx) => entryFor(ctx, {}, { disabled: false }) },
  factory: { file: (d) => path.join(d, 'mcp.json'), outer: 'mcpServers', entry: (ctx) => entryFor(ctx, { type: 'stdio' }, { disabled: false }) },
  amp: { file: (d) => path.join(d, 'settings.json'), outer: 'amp.mcpServers', entry: (ctx) => entryFor(ctx) },
};
/** Set file[outer][inner] = value (comment-preserving). Returns true when the file changed. */
function setJsonMember(file, outer, inner, value) {
  const src = readText(file);
  const out = jsoncSet(src ?? '', outer, inner, value, file);
  if (out === src) return false;
  backupOnce(file);
  writeAtomic(file, out);
  return true;
}
/**
 * Remove file[outer][inner]. A file left as {} is deleted only when OneContext created it (no
 * .onecontext.bak exists); a file the user already had is always kept. Returns a note or null.
 */
function removeJsonMember(file, outer, inner, o) {
  const src = readText(file);
  if (src === null) return null;
  // Keep an (empty) outer object the user already had before OneContext's first write.
  let keepOuter = false;
  try { const bak = readText(file + '.onecontext.bak'); keepOuter = bak !== null && Object.hasOwn(parseJsonc(bak, file), outer); } catch { /* unreadable backup: default pruning */ }
  const out = jsoncDelete(src, outer, inner, file, { keepOuter });
  if (out === null) return null;
  if (!o.dry) {
    const empty = !Object.keys(parseJsonc(out, file)).length;
    if (empty && !fs.existsSync(file + '.onecontext.bak')) fs.rmSync(file, { force: true });
    else writeAtomic(file, out);
  }
  return `removed ${outer}.${inner} from ${file}`;
}
/** Dirs a target was (or may have been) wired in. Isolated runs never fall back to the real default dir. */
function targetDirs(t, manifest) {
  const dirs = new Set((manifest?.[t]?.dirs || []).filter((d) => typeof d === 'string'));
  if (!(isIsolated() && OVERRIDE[t] && !process.env[OVERRIDE[t]])) dirs.add(dirFor[t]());
  return [...dirs];
}
/** The container key a spec writes under; `outer` may pick it from the file as it is now (CodeWhale). */
const outerOf = (spec, file) => (typeof spec.outer === 'function' ? spec.outer(file) : spec.outer);
function installMcpTarget(t) {
  return (ctx, o) => {
    const spec = MCP_TARGETS[t], dir = dirFor[t](), file = spec.file(dir), md = spec.md?.(dir);
    const outer = outerOf(spec, file), key = `${outer}.onecontext`;
    if (o.dry) return { target: t, notes: [`would merge ${key} into ${file}`, ...(md ? [`would add auto-recall directive to ${md}`] : [])] };
    if (spec.seed) {
      // Required top-level keys (Muse: schema_version) are added only when missing, in the same atomic write.
      const src = readText(file);
      const out = jsoncSet(jsoncEnsureTop(src ?? '', spec.seed, file), outer, 'onecontext', spec.entry(ctx), file);
      if (out !== src) { backupOnce(file); writeAtomic(file, out); }
    } else setJsonMember(file, outer, 'onecontext', spec.entry(ctx));
    const notes = [`${key} in ${file}`];
    if (md) { writeAtomic(md, upsertBlock(readText(md) ?? '', MD_START, MD_END, recallDirective())); notes.push(`auto-recall directive in ${md}`); }
    return { target: t, notes, manifest: { dirs: [dir] } };
  };
}
function uninstallMcpTarget(t) {
  return (ctx, o) => {
    const spec = MCP_TARGETS[t], notes = [];
    for (const dir of targetDirs(t, o.manifest)) {
      const file = spec.file(dir);
      let removed = false;
      for (const outer of spec.outers || [outerOf(spec, file)]) {
        const n = removeJsonMember(file, outer, 'onecontext', o);
        if (n) { notes.push(n); removed = true; }
      }
      if (spec.seed && removed && !o.dry) unseed(file, spec.seed);
      if (spec.md) { const m = stripMdFile(spec.md(dir), o.dry); if (m) notes.push(m); }
    }
    return { target: t, notes };
  };
}

// ------------------------------------------------------------------ 23 newer MCP agents (data-driven)
// Each agent is one row: env override, default dir, CLI names (real installs only), and its config
// writer. Writers are shared: JSON/JSONC (comment-preserving jsoncSet), TOML marker blocks, YAML
// marker blocks nested under a parent key, plus Autohand's array-backed JSON. In an isolated run an
// agent is detected only when its ONECONTEXT_<ID>_DIR is set; PATH and the real $HOME are never probed.
let activeProjectDir = (() => { try { return process.cwd(); } catch { return os.homedir(); } })();
/** The project an install/uninstall/inspect runs for (project-relative agents such as fast-agent). */
export function setProjectDir(dir) { if (dir) activeProjectDir = path.resolve(dir); }
const home = (...p) => path.join(os.homedir(), ...p);
const A = (name, env, dir, bins, extra = {}) => ({ name, env, dir, bins, ...extra });
const NEWER_AGENTS = {
  pi: A('Pi Agent', 'ONECONTEXT_PI_DIR', () => home('.pi', 'agent'), ['pi'], { rules: true }),
  omp: A('OMP (Oh My Pi)', 'ONECONTEXT_OMP_DIR', () => home('.omp', 'agent'), ['omp']),
  muse: A('Muse Code', 'ONECONTEXT_MUSE_DIR', () => home('.config', 'muse'), ['muse']),
  fx: A('fx', 'ONECONTEXT_FX_DIR', () => home('.fx'), ['fx'], { rules: true }),
  qwen: A('Qwen Code', 'ONECONTEXT_QWEN_DIR', () => home('.qwen'), ['qwen']),
  kimi: A('Kimi Code CLI', 'ONECONTEXT_KIMI_DIR', () => home('.kimi'), ['kimi']),
  auggie: A('Auggie CLI', 'ONECONTEXT_AUGGIE_DIR', () => home('.augment'), ['auggie']),
  cortex: A('Cortex Code', 'ONECONTEXT_CORTEX_DIR', () => home('.snowflake', 'cortex'), ['cortex']),
  crow: A('crow-cli', 'ONECONTEXT_CROW_DIR', () => home('.agents', 'crow'), ['crow-cli', 'crow-agent', 'crow']),
  deepagents: A('DeepAgents', 'ONECONTEXT_DEEPAGENTS_DIR', () => home('.deepagents'), ['deepagents']),
  codewhale: A('CodeWhale', 'ONECONTEXT_CODEWHALE_DIR', () => home('.codewhale'), ['codewhale']),
  'fast-agent': A('fast-agent', 'ONECONTEXT_FAST_AGENT_DIR', () => path.join(activeProjectDir, '.fast-agent'), ['fast-agent'], { project: true }),
  junie: A('JetBrains Junie', 'ONECONTEXT_JUNIE_DIR', () => home('.junie'), ['junie'], { rules: true }),
  kilo: A('Kilo Code', 'ONECONTEXT_KILO_DIR', () => home('.config', 'kilo'), ['kilo'], { rules: true }),
  minion: A('Minion Code', 'ONECONTEXT_MINION_DIR', () => home('.minion-code'), ['mcode', 'mcode-simple']),
  vibe: A('Mistral Vibe', 'ONECONTEXT_VIBE_DIR', () => home('.vibe'), ['vibe']),
  poolside: A('Poolside', 'ONECONTEXT_POOLSIDE_DIR', () => home('.config', 'poolside'), ['pool']),
  qoder: A('Qoder CLI', 'ONECONTEXT_QODER_DIR', () => home('.qoder'), ['qodercli'], { rules: true }),
  sigit: A('siGit Code', 'ONECONTEXT_SIGIT_DIR', () => home('.config', 'sigit'), ['sigit']),
  stakpak: A('Stakpak', 'ONECONTEXT_STAKPAK_DIR', () => home('.stakpak'), ['stakpak']),
  vtcode: A('VT Code', 'ONECONTEXT_VTCODE_DIR', () => home('.vtcode'), ['vtcode']),
  autohand: A('Autohand Code', 'ONECONTEXT_AUTOHAND_DIR', () => home('.autohand'), ['autohand']),
  grok: A('Grok Build', 'ONECONTEXT_GROK_DIR', () => path.resolve(process.env.GROK_HOME || home('.grok')), ['grok']),
};
for (const [id, a] of Object.entries(NEWER_AGENTS)) {
  TARGETS.push(id);
  OVERRIDE[id] = a.env;
  PROBES[id] = { bins: a.bins };
  dirFor[id] = () => envDir(a.env) || a.dir();
}

// JSON / JSONC agents: the shared installMcpTarget/uninstallMcpTarget do the work.
const agentsMd = (d) => path.join(d, 'AGENTS.md');
const jsonAgent = (file, outer, entry, extra = {}) => ({ file, outer, entry, ...extra });
const std = (ctx) => entryFor(ctx);
const stdio = (ctx) => entryFor(ctx, { type: 'stdio' });
/** Prefer `preferred`; use `alt` only when it already exists and `preferred` does not. */
const pickFile = (d, preferred, alt) => (!fs.existsSync(path.join(d, preferred)) && fs.existsSync(path.join(d, alt)) ? path.join(d, alt) : path.join(d, preferred));
Object.assign(MCP_TARGETS, {
  pi: jsonAgent((d) => path.join(d, 'mcp.json'), 'mcpServers', std, { md: agentsMd }),
  omp: jsonAgent((d) => path.join(d, 'mcp.json'), 'mcpServers', stdio),
  // Muse refuses a settings file without schema_version, so it is seeded when missing.
  muse: jsonAgent((d) => path.join(d, 'settings.json'), 'mcp_servers', (ctx) => entryFor(ctx, { transport: 'stdio' }), { seed: { schema_version: 1 } }),
  fx: jsonAgent((d) => path.join(d, 'mcp.json'), 'mcpServers', std, { md: agentsMd }),
  qwen: jsonAgent((d) => path.join(d, 'settings.json'), 'mcpServers', std),
  kimi: jsonAgent((d) => path.join(d, 'mcp.json'), 'mcpServers', std),
  auggie: jsonAgent((d) => path.join(d, 'settings.json'), 'mcpServers', std),
  cortex: jsonAgent((d) => path.join(d, 'mcp.json'), 'mcpServers', stdio),
  deepagents: jsonAgent((d) => path.join(d, '.mcp.json'), 'mcpServers', std),
  // CodeWhale reads `servers` or `mcpServers` but rejects a file holding both: follow the file.
  codewhale: jsonAgent((d) => path.join(d, 'mcp.json'), codewhaleOuter, (ctx) => entryFor(ctx, {}, { disabled: false }), { outers: ['servers', 'mcpServers'] }),
  junie: jsonAgent((d) => path.join(d, 'mcp', 'mcp.json'), 'mcpServers', std, { md: agentsMd }),
  kilo: jsonAgent((d) => pickFile(d, 'kilo.jsonc', 'kilo.json'), 'mcp', kiloEntry, { md: agentsMd }),
  minion: jsonAgent((d) => path.join(d, 'mcp.json'), 'mcpServers', (ctx) => entryFor(ctx, {}, { disabled: false })),
  qoder: jsonAgent((d) => path.join(d, 'settings.json'), 'mcpServers', std, { md: agentsMd }),
});
function codewhaleOuter(file) {
  const src = readText(file);
  if (src === null || !src.trim()) return 'servers';
  const obj = parseJsonc(src, file);
  return Object.hasOwn(obj, 'mcpServers') && !Object.hasOwn(obj, 'servers') ? 'mcpServers' : 'servers';
}
function kiloEntry(ctx) {
  const { command, args } = mcpCommand(ctx), env = mcpEnv();
  return { type: 'local', command: [command, ...args], enabled: true, ...(env ? { environment: env } : {}) };
}
/** Add top-level keys that are missing (values untouched when present). Comment-preserving. */
function jsoncEnsureTop(t, seed, file) {
  if (!t.trim()) t = '{}\n';
  const have = parseJsonc(t, file);
  for (const [k, v] of Object.entries(seed)) {
    if (Object.hasOwn(have, k)) continue;
    const root = jsSkip(t, 0), members = jsMembers(t, root);
    t = insertFirstMember(t, root, members.length > 0, `${JSON.stringify(k)}: ${JSON.stringify(v)}`, jsIndent(t));
    if (!members.length && !/\n\s*}\s*$/.test(t)) t = t.replace(/}\s*$/, '\n}\n');
  }
  return t;
}
/**
 * After uninstall, undo the seed keys install added: a file OneContext created that now holds only
 * its seed is removed; in a file the user had, seed keys absent from the .onecontext.bak are dropped.
 */
function unseed(file, seed) {
  const src = readText(file);
  if (src === null) return;
  const bak = file + '.onecontext.bak', isSeed = (obj, k) => Object.hasOwn(seed, k) && JSON.stringify(obj[k]) === JSON.stringify(seed[k]);
  if (!fs.existsSync(bak)) {
    const obj = parseJsonc(src, file);
    if (Object.keys(obj).every((k) => isSeed(obj, k))) fs.rmSync(file, { force: true });
    return;
  }
  let orig;
  try { orig = parseJsonc(readText(bak) ?? '', bak); } catch { return; }
  let out = src;
  for (const k of Object.keys(seed)) {
    if (Object.hasOwn(orig, k) || !isSeed(parseJsonc(out, file), k)) continue;
    out = jsDeleteMember(out, jsSkip(out, 0), k) ?? out;
  }
  if (out !== src) { parseJsonc(out, file); writeAtomic(file, out); }
}

// Marker-block writers (TOML and YAML). Only the lines between the markers are ever OneContext's.
const yq = (s) => JSON.stringify(String(s));
function tomlServerLines(ctx, header, { pre = [], post = [] } = {}) {
  const { command, args } = mcpCommand(ctx), env = mcpEnv();
  const lines = [header, ...pre, `command = ${tomlStr(command)}`, `args = [${args.map(tomlStr).join(', ')}]`, ...post];
  if (env) lines.push(`env = { ${Object.entries(env).map(([k, v]) => `${k} = ${tomlStr(v)}`).join(', ')} }`);
  return lines.join('\n');
}
function yamlServerLines(ctx, ind, { pre = [] } = {}) {
  const { command, args } = mcpCommand(ctx), env = mcpEnv();
  const lines = [`${ind}onecontext:`, ...pre.map((l) => `${ind}  ${l}`), `${ind}  command: ${yq(command)}`, `${ind}  args:`, ...args.map((a) => `${ind}    - ${yq(a)}`)];
  if (env) { lines.push(`${ind}  env:`); for (const [k, v] of Object.entries(env)) lines.push(`${ind}    ${k}: ${yq(v)}`); }
  return lines;
}
/** Drop a file that is empty after removal unless the user had it before (a .onecontext.bak exists). */
function writeOrDrop(file, text) {
  if (text.trim() || fs.existsSync(file + '.onecontext.bak')) writeAtomic(file, text);
  else fs.rmSync(file, { force: true });
}
/**
 * TOML agent. `block(ctx)` is the table text; `manual` spots a hand-written OneContext entry outside
 * the markers (left as is); `inline` spots an inline value that a new table would collide with.
 */
function tomlAgent(id, { file, block, manual, inline, label }) {
  return {
    file,
    wired: (src) => src.includes(TOML_START) || manual.test(src),
    install(ctx, o) {
      const dir = dirFor[id](), f = file(dir);
      if (o.dry) return { target: id, notes: [`would add ${label} to ${f}`] };
      const src = readText(f) ?? '';
      const outside = stripBlock(src, TOML_START, TOML_END) ?? src;
      if (manual.test(outside)) return { target: id, notes: [`${f} already defines ${label} by hand; left as is`], manifest: { dirs: [dir] } };
      if (inline && inline.test(outside)) return { target: id, status: 'manual', notes: [`${f} declares its server list inline; left untouched. Add ${label} by hand.`] };
      const out = upsertBlock(src, TOML_START, TOML_END, block(ctx));
      if (out !== src) { backupOnce(f); writeAtomic(f, out); }
      return { target: id, notes: [`${label} in ${f}`], manifest: { dirs: [dir] } };
    },
    uninstall(ctx, o) {
      const notes = [];
      for (const dir of targetDirs(id, o.manifest)) {
        const f = file(dir), src = readText(f);
        const out = src === null ? null : stripBlock(src, TOML_START, TOML_END);
        if (out === null) continue;
        if (!o.dry) writeOrDrop(f, out);
        notes.push(`removed OneContext block from ${f}`);
      }
      return { target: id, notes };
    },
  };
}
/**
 * Insert `entry(ind)` under the nested mapping `keys` (e.g. ['mcp', 'servers']) between markers.
 * Missing parents are created inside the markers, so removing the markers restores the file exactly.
 * Returns { text } or { manual: reason }.
 */
function yamlInsert(src, keys, entry) {
  const lines = stripYamlLines(src.split('\n'));
  const isContent = (l) => l.trim() && !l.trim().startsWith('#');
  const indentOf = (l) => /^[ \t]*/.exec(l)[0];
  let lo = 0, hi = lines.length, ind = '';
  for (let depth = 0; depth < keys.length; depth++) {
    const key = keys[depth];
    const k = lines.findIndex((l, i) => i >= lo && i < hi && l.startsWith(ind + key + ':') && indentOf(l) === ind);
    if (k >= 0 && !new RegExp(`^${esc(ind + key)}:\\s*(#.*)?$`).test(lines[k])) return { manual: `${keys.slice(0, depth + 1).join('.')} is written inline` };
    if (k < 0) {
      // Create the rest of the path inside the markers.
      const body = [], step = '  ';
      let cur = ind;
      for (const rest of keys.slice(depth)) { body.push(`${cur}${rest}:`); cur += step; }
      const block = [`${ind}${YAML_START}`, ...body, ...entry(cur), `${ind}${YAML_END}`];
      if (depth === 0) {
        const base = lines.join('\n').replace(/\s+$/, '');
        return { text: (base ? base + '\n' : '') + block.join('\n') + '\n' };
      }
      lines.splice(lo, 0, ...block);
      return { text: lines.join('\n') };
    }
    let end = lines.findIndex((l, i) => i > k && i < hi && isContent(l) && indentOf(l).length <= ind.length);
    if (end < 0) end = hi;
    const first = lines.findIndex((l, i) => i > k && i < end && isContent(l));
    const childInd = first > 0 && indentOf(lines[first]).length > ind.length ? indentOf(lines[first]) : ind + '  ';
    lo = k + 1; hi = end; ind = childInd;
  }
  if (lines.some((l, i) => i >= lo && i < hi && indentOf(l) === ind && /^onecontext:\s*(#.*)?$/.test(l.trim()))) return { manual: `${keys.join('.')}.onecontext is defined by hand` };
  lines.splice(lo, 0, `${ind}${YAML_START}`, ...entry(ind), `${ind}${YAML_END}`);
  return { text: lines.join('\n') };
}
function yamlAgent(id, { file, keys, pre }) {
  const label = `${keys.join('.')}.onecontext`;
  return {
    file,
    wired: (src) => src.includes(YAML_START) || /^\s+onecontext:\s*(#.*)?$/m.test(src),
    install(ctx, o) {
      const dir = dirFor[id](), f = file(dir);
      if (o.dry) return { target: id, notes: [`would add ${label} to ${f}`] };
      const src = readText(f) ?? '';
      const r = yamlInsert(src, keys, (ind) => yamlServerLines(ctx, ind, { pre }));
      if (r.manual) {
        const handWritten = /by hand/.test(r.manual);
        return { target: id, status: handWritten ? undefined : 'manual', notes: [handWritten ? `${f}: ${r.manual}; left as is` : `${f}: ${r.manual}; left untouched. Add ${label} by hand.`], ...(handWritten ? { manifest: { dirs: [dir] } } : {}) };
      }
      if (r.text !== src) { backupOnce(f); writeAtomic(f, r.text); }
      return { target: id, notes: [`${label} in ${f}`], manifest: { dirs: [dir] } };
    },
    uninstall(ctx, o) {
      const notes = [];
      for (const dir of targetDirs(id, o.manifest)) {
        const f = file(dir), src = readText(f);
        if (src === null) continue;
        const lines = src.split('\n'), out = stripYamlLines(lines);
        if (out.length === lines.length) continue;
        if (!o.dry) writeOrDrop(f, out.join('\n'));
        notes.push(`removed ${label} from ${f}`);
      }
      return { target: id, notes };
    },
  };
}

// Autohand keeps servers in an array: upsert/remove the item named "onecontext", nothing else.
function autohandAgent(id) {
  const file = (d) => path.join(d, 'config.json');
  const load = (f) => {
    const cfg = readJson(f);
    if (cfg.mcp !== undefined && (!cfg.mcp || typeof cfg.mcp !== 'object' || Array.isArray(cfg.mcp))) throw new Error(`${f} has an invalid "mcp" value; left untouched`);
    if (cfg.mcp?.servers !== undefined && !Array.isArray(cfg.mcp.servers)) throw new Error(`${f} has a non-array mcp.servers; left untouched`);
    return cfg;
  };
  const isOurs = (s) => s && typeof s === 'object' && s.name === 'onecontext';
  return {
    file,
    wired: (src) => { try { return (JSON.parse(src).mcp?.servers || []).some(isOurs); } catch { return false; } },
    install(ctx, o) {
      const dir = dirFor[id](), f = file(dir);
      if (o.dry) return { target: id, notes: [`would add mcp.servers[name=onecontext] to ${f}`] };
      const cfg = load(f), before = JSON.stringify(cfg);
      const { command, args } = mcpCommand(ctx), env = mcpEnv();
      const item = { name: 'onecontext', transport: 'stdio', command, args, ...(env ? { env } : {}) };
      const mcp = cfg.mcp ?? {};
      mcp.enabled = mcp.enabled ?? true;
      const servers = mcp.servers ?? [];
      const i = servers.findIndex(isOurs);
      if (i >= 0) servers[i] = item; else servers.push(item);
      mcp.servers = servers;
      cfg.mcp = mcp;
      if (JSON.stringify(cfg) !== before || readText(f) === null) writeJson(f, cfg);
      return { target: id, notes: [`mcp.servers[name=onecontext] in ${f}`], manifest: { dirs: [dir] } };
    },
    uninstall(ctx, o) {
      const notes = [];
      for (const dir of targetDirs(id, o.manifest)) {
        const f = file(dir);
        if (readText(f) === null) continue;
        const cfg = load(f);
        const servers = cfg.mcp?.servers;
        if (!servers?.some(isOurs)) continue;
        // The backup is the user's file as it was before OneContext: undo exactly what install added.
        let orig = {};
        try { orig = readJson(f + '.onecontext.bak'); } catch { orig = {}; }
        cfg.mcp.servers = servers.filter((s) => !isOurs(s));
        if (!cfg.mcp.servers.length && !Array.isArray(orig.mcp?.servers)) delete cfg.mcp.servers;
        if (orig.mcp?.enabled === undefined && cfg.mcp.enabled === true) delete cfg.mcp.enabled;
        if (!Object.keys(cfg.mcp).length && orig.mcp === undefined) delete cfg.mcp;
        if (!o.dry) {
          if (!Object.keys(cfg).length && !fs.existsSync(f + '.onecontext.bak')) fs.rmSync(f, { force: true });
          else writeAtomic(f, JSON.stringify(cfg, null, 2) + '\n');
        }
        notes.push(`removed mcp.servers[name=onecontext] from ${f}`);
      }
      return { target: id, notes };
    },
  };
}

// Stakpak reads mcp.toml or mcp.json: TOML by default, JSON when only mcp.json exists.
function stakpakAgent(id) {
  const toml = tomlAgent(id, {
    file: (d) => path.join(d, 'mcp.toml'), label: '[mcpServers.onecontext]',
    block: (ctx) => tomlServerLines(ctx, '[mcpServers.onecontext]'),
    manual: /^\s*\[mcpServers\.onecontext\]/m, inline: /^\s*mcpServers\s*=/m,
  });
  const json = { file: (d) => path.join(d, 'mcp.json'), outer: 'mcpServers', entry: std };
  const useJson = (d) => pickFile(d, 'mcp.toml', 'mcp.json').endsWith('.json');
  return {
    file: (d) => pickFile(d, 'mcp.toml', 'mcp.json'),
    wired: (src, f) => (f.endsWith('.json')
      ? (() => { try { return Object.hasOwn(parseJsonc(src, f).mcpServers || {}, 'onecontext'); } catch { return false; } })()
      : toml.wired(src)),
    install(ctx, o) {
      const dir = dirFor[id]();
      if (!useJson(dir)) return toml.install(ctx, o);
      const f = json.file(dir);
      if (o.dry) return { target: id, notes: [`would merge mcpServers.onecontext into ${f}`] };
      setJsonMember(f, 'mcpServers', 'onecontext', json.entry(ctx));
      return { target: id, notes: [`mcpServers.onecontext in ${f}`], manifest: { dirs: [dir] } };
    },
    uninstall(ctx, o) {
      const notes = [...toml.uninstall(ctx, o).notes];
      for (const dir of targetDirs(id, o.manifest)) { const n = removeJsonMember(json.file(dir), 'mcpServers', 'onecontext', o); if (n) notes.push(n); }
      return { target: id, notes };
    },
  };
}

const nameManual = /^\s*name\s*=\s*["']onecontext["']/m;
const BLOCK_TARGETS = {
  crow: yamlAgent('crow', { file: (d) => path.join(d, 'config.yaml'), keys: ['mcpServers'], pre: ['transport: "stdio"'] }),
  'fast-agent': yamlAgent('fast-agent', { file: (d) => path.join(d, 'fast-agent.yaml'), keys: ['mcp', 'servers'] }),
  poolside: yamlAgent('poolside', { file: (d) => path.join(d, 'settings.yaml'), keys: ['mcp_servers'] }),
  vibe: tomlAgent('vibe', {
    file: (d) => path.join(d, 'config.toml'), label: '[[mcp_servers]] name = "onecontext"',
    block: (ctx) => tomlServerLines(ctx, '[[mcp_servers]]', { pre: ['name = "onecontext"', 'transport = "stdio"'] }),
    manual: nameManual, inline: /^\s*mcp_servers\s*=/m,
  }),
  sigit: tomlAgent('sigit', {
    file: (d) => path.join(d, 'mcp.toml'), label: '[[server]] name = "onecontext"',
    block: (ctx) => tomlServerLines(ctx, '[[server]]', { pre: ['name = "onecontext"'], post: ['enabled = true'] }),
    manual: nameManual, inline: /^\s*server\s*=/m,
  }),
  stakpak: stakpakAgent('stakpak'),
  vtcode: tomlAgent('vtcode', {
    file: (d) => path.join(d, 'vtcode.toml'), label: '[[mcp.providers]] name = "onecontext"',
    block: (ctx) => tomlServerLines(ctx, '[[mcp.providers]]', { pre: ['name = "onecontext"', 'enabled = true'] }),
    manual: nameManual, inline: /^\s*(providers\s*=|mcp\s*=\s*\{)/m,
  }),
  autohand: autohandAgent('autohand'),
  grok: tomlAgent('grok', {
    file: (d) => path.join(d, 'config.toml'), label: '[mcp_servers.onecontext]',
    block: (ctx) => tomlServerLines(ctx, '[mcp_servers.onecontext]', { post: ['enabled = true'] }),
    manual: /^\s*\[mcp_servers\.onecontext\]/m, inline: /^\s*mcp_servers\s*=/m,
  }),
};
const NEWER_META = Object.fromEntries(Object.entries(NEWER_AGENTS).map(([id, a]) => [id, { name: a.name, tier: 'mcp', capabilities: a.rules ? ['mcp', 'AGENTS.md'] : ['mcp'] }]));
{
  const missing = Object.keys(NEWER_AGENTS).filter((id) => !MCP_TARGETS[id] && !BLOCK_TARGETS[id]);
  if (missing.length) throw new Error(`installer: no config writer for ${missing.join(', ')}`);
}

// ------------------------------------------------------------------ Continue.dev (standalone mcpServers/onecontext.yaml)
const MANAGED_YAML = '# onecontext:managed';
const continueFile = (dir) => path.join(dir, 'mcpServers', 'onecontext.yaml');
function continueYaml(ctx) {
  const { command, args } = mcpCommand(ctx), env = mcpEnv(), q = (s) => JSON.stringify(String(s));
  const lines = [MANAGED_YAML, 'name: OneContext', 'version: 0.0.1', 'schema: v1', 'mcpServers:', '  - name: onecontext', `    command: ${q(command)}`, '    args:', ...args.map((a) => `      - ${q(a)}`)];
  if (env) { lines.push('    env:'); for (const [k, v] of Object.entries(env)) lines.push(`      ${k}: ${q(v)}`); }
  return lines.join('\n') + '\n';
}
function installContinue(ctx, o) {
  const dir = dirFor.continue(), file = continueFile(dir);
  if (o.dry) return { target: 'continue', notes: [`would write ${file} (your config.yaml is left untouched)`] };
  const src = readText(file);
  if (src !== null && !src.includes(MANAGED_YAML)) throw new Error(`${file} exists and is not managed by OneContext; left untouched`);
  const createdDir = !fs.existsSync(path.dirname(file));
  if (src !== continueYaml(ctx)) writeAtomic(file, continueYaml(ctx));
  return { target: 'continue', notes: [`MCP block ${file} (config.yaml untouched)`], manifest: { dirs: [dir], ...(createdDir ? { createdDirs: [path.dirname(file)] } : {}) } };
}
function uninstallContinue(ctx, o) {
  const notes = [];
  for (const dir of targetDirs('continue', o.manifest)) {
    const file = continueFile(dir), src = readText(file);
    if (src === null || !src.includes(MANAGED_YAML)) continue;
    if (!o.dry) {
      fs.rmSync(file, { force: true });
      if ((o.manifest?.continue?.createdDirs || []).includes(path.dirname(file))) { try { fs.rmdirSync(path.dirname(file)); } catch { /* not empty */ } }
    }
    notes.push(`removed ${file}`);
  }
  return { target: 'continue', notes };
}

// ------------------------------------------------------------------ Goose (config.yaml extensions:, marker-delimited)
function gooseEntry(ctx, ind) {
  const { command, args } = mcpCommand(ctx), env = mcpEnv(), q = (s) => JSON.stringify(String(s));
  const lines = [`${ind}onecontext:`, `${ind}  name: OneContext`, `${ind}  description: ${q('OneContext local context, playbooks and recall')}`, `${ind}  type: stdio`,
    `${ind}  cmd: ${q(command)}`, `${ind}  args:`, ...args.map((a) => `${ind}    - ${q(a)}`), `${ind}  enabled: true`];
  if (env) { lines.push(`${ind}  envs:`); for (const [k, v] of Object.entries(env)) lines.push(`${ind}    ${k}: ${q(v)}`); }
  lines.push(`${ind}  timeout: 300`);
  return lines;
}
/** Goose rewrites config.yaml itself and drops comments, so also find an unmarked extensions.onecontext we wrote. */
function stripGooseUnmarked(lines) {
  const key = lines.findIndex((l) => /^extensions:\s*(#.*)?$/.test(l));
  if (key < 0) return lines;
  const isContent = (l) => l.trim() && !l.trim().startsWith('#');
  let end = lines.findIndex((l, k) => k > key && isContent(l) && /^\S/.test(l));
  if (end < 0) end = lines.length;
  const start = lines.findIndex((l, k) => k > key && k < end && /^[ \t]+onecontext:\s*$/.test(l));
  if (start < 0) return lines;
  const ind = /^([ \t]+)/.exec(lines[start])[1].length;
  let stop = lines.findIndex((l, k) => k > start && isContent(l) && (/^([ \t]*)/.exec(l)[1].length <= ind));
  if (stop < 0 || stop > end) stop = end;
  if (!lines.slice(start, stop).some((l) => l.includes('onecontext.mjs'))) return lines;
  const out = [...lines];
  out.splice(start, stop - start);
  return out;
}
function installGoose(ctx, o) {
  const dir = dirFor.goose(), file = path.join(dir, 'config.yaml');
  if (o.dry) return { target: 'goose', notes: [`would add extensions.onecontext to ${file}`] };
  const src = readText(file) ?? '';
  const lines = stripGooseUnmarked(stripYamlLines(src.split('\n')));
  const key = lines.findIndex((l) => /^extensions:\s*(#.*)?$/.test(l));
  if (key < 0 && lines.some((l) => /^extensions:/.test(l))) {
    return { target: 'goose', status: 'manual', notes: [`${file} writes extensions inline; left untouched. Add: goose configure, Add Extension, Command-line, "${nodeCmd()} ${mcpCommand(ctx).args.join(' ')}"`] };
  }
  if (key >= 0) {
    const isContent = (l) => l.trim() && !l.trim().startsWith('#');
    const firstChild = lines.findIndex((l, k) => k > key && isContent(l));
    const ind = firstChild > 0 ? (/^([ \t]+)\S/.exec(lines[firstChild])?.[1] || '  ') : '  ';
    lines.splice(key + 1, 0, `${ind}${YAML_START}`, ...gooseEntry(ctx, ind), `${ind}${YAML_END}`);
  } else {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (lines.length) lines.push('');
    lines.push(YAML_START, 'extensions:', ...gooseEntry(ctx, '  '), YAML_END, '');
  }
  const next = lines.join('\n');
  if (next !== src) { backupOnce(file); writeAtomic(file, next); }
  return { target: 'goose', notes: [`extensions.onecontext in ${file}`], manifest: { dirs: [dir] } };
}
function uninstallGoose(ctx, o) {
  const notes = [];
  for (const dir of targetDirs('goose', o.manifest)) {
    const file = path.join(dir, 'config.yaml'), src = readText(file);
    if (src === null) continue;
    const lines = src.split('\n'), out = stripGooseUnmarked(stripYamlLines(lines));
    if (out.length === lines.length) continue;
    const text = out.join('\n');
    if (!o.dry) { if (text.trim()) writeAtomic(file, text); else fs.rmSync(file, { force: true }); }
    notes.push(`removed extensions.onecontext from ${file}`);
  }
  return { target: 'goose', notes };
}

// ------------------------------------------------------------------ registry + inspection
const T = (name, tier, capabilities) => ({ name, tier, capabilities });
export const TARGET_META = {
  claude: T('Claude Code', 'firewall+proxy', ['hooks', 'mcp', 'firewall', 'proxy', 'status line', 'skills']),
  'claude-desktop': T('Claude Desktop', 'mcp', ['mcp']),
  codex: T('OpenAI Codex', 'firewall', ['hooks', 'mcp', 'firewall', 'AGENTS.md']),
  antigravity: T('Google Antigravity', 'firewall', ['hooks', 'mcp', 'firewall']),
  cursor: T('Cursor', 'hooks+mcp', ['hooks', 'mcp', 'rules']),
  windsurf: T('Windsurf', 'mcp', ['mcp', 'rules']),
  vscode: T('VS Code (Copilot Chat)', 'mcp', ['mcp']),
  copilot: T('GitHub Copilot CLI', 'mcp', ['mcp']),
  cline: T('Cline', 'mcp', ['mcp']),
  roo: T('Roo Code', 'mcp', ['mcp']),
  gemini: T('Gemini CLI', 'hooks+mcp', ['hooks', 'mcp', 'GEMINI.md']),
  opencode: T('OpenCode', 'mcp', ['mcp', 'AGENTS.md']),
  zed: T('Zed', 'mcp', ['mcp']),
  continue: T('Continue', 'mcp', ['mcp']),
  kiro: T('Kiro', 'mcp', ['mcp']),
  factory: T('Factory Droid', 'mcp', ['mcp']),
  goose: T('Goose', 'mcp', ['mcp']),
  amp: T('Amp', 'mcp', ['mcp']),
  hermes: T('Hermes Agent', 'mcp', ['mcp']),
  ...NEWER_META,
};
/** The main config file per target (what `inspectTools` checks for the onecontext entry). */
function configPathFor(t) {
  const d = dirFor[t]();
  switch (t) {
    case 'claude': return claudeJsonFor(configDirs('claude')[0]);
    case 'codex': return path.join(configDirs('codex')[0], 'config.toml');
    case 'antigravity': return path.join(d, 'mcp_config.json');
    case 'cursor': return path.join(d, 'mcp.json');
    case 'gemini': return path.join(d, 'settings.json');
    case 'opencode': { const c = path.join(d, 'opencode.jsonc'); return fs.existsSync(c) ? c : path.join(d, 'opencode.json'); }
    case 'continue': return continueFile(d);
    case 'goose': return path.join(d, 'config.yaml');
    case 'hermes': return path.join(d, 'config.yaml');
    default: return (MCP_TARGETS[t] || BLOCK_TARGETS[t])?.file(d) ?? d;
  }
}
function isWired(t, { mcpOnly = false } = {}) {
  try {
    if (isIsolated() && OVERRIDE[t] && !process.env[OVERRIDE[t]]) return false;
    const file = configPathFor(t), src = readText(file);
    if (src === null) {
      // Claude via the plugin or a settings-only hook install still counts as wired.
      if (t === 'claude' && !mcpOnly) return configDirs('claude').some((d) => (readText(path.join(d, 'settings.json')) || '').includes('ONECONTEXT_ROOT'));
      return false;
    }
    if (t === 'continue') return src.includes(MANAGED_YAML);
    if (BLOCK_TARGETS[t]) return BLOCK_TARGETS[t].wired(src, file);
    if (/\.(toml|ya?ml)$/.test(file)) return /(^|\s)onecontext:|mcp_servers\.onecontext|\[mcp_servers\.onecontext\]/m.test(src);
    const obj = parseJsonc(src, file);
    const spec = MCP_TARGETS[t];
    const outers = spec ? (spec.outers || [outerOf(spec, file)]) : [t === 'opencode' ? 'mcp' : 'mcpServers'];
    if (outers.some((outer) => obj?.[outer] && typeof obj[outer] === 'object' && Object.hasOwn(obj[outer], 'onecontext'))) return true;
    if (t === 'claude' && !mcpOnly) return configDirs('claude').some((d) => (readText(path.join(d, 'settings.json')) || '').includes('ONECONTEXT_ROOT'));
    return false;
  } catch { return false; }
}
// A hook command of ours in any tool's file; the status line lives in the same folder but is optional.
const HOOK_COMMAND = /src[\\/]+hooks[\\/]+(?!statusline)[\w-]+\.mjs/;
/** What OneContext has in a tool's config right now: 'mcp' and one 'hooks:<file>' per file with its hooks. */
export function wiredPieces(t) {
  const out = isWired(t, { mcpOnly: true }) ? ['mcp'] : [];
  if (isIsolated() && OVERRIDE[t] && !process.env[OVERRIDE[t]]) return out;
  for (const d of configDirs(t)) for (const name of ['settings.json', 'hooks.json']) {
    const file = path.join(d, name);
    try { if (HOOK_COMMAND.test(readText(file) || '')) out.push('hooks:' + file); } catch { /* unreadable now */ }
  }
  return out;
}
/** One row per target: what is installed, what OneContext has wired, and what it can do there. */
export function inspectTools(ctx = {}) {
  if (ctx?.projectDir) setProjectDir(ctx.projectDir);
  return TARGETS.map((id) => {
    const meta = TARGET_META[id];
    let configPath = null;
    try { configPath = configPathFor(id); } catch { /* unresolvable on this OS */ }
    return { id, name: meta.name, detected: detected(id), wired: isWired(id), capabilities: [...meta.capabilities], tier: meta.tier, configPath };
  });
}

const INSTALL = {
  claude: installClaude, codex: installCodex, cursor: installCursor, opencode: installOpencode, gemini: installGemini, antigravity: installAntigravity, hermes: installHermes,
  continue: installContinue, goose: installGoose,
  ...Object.fromEntries(Object.keys(MCP_TARGETS).map((t) => [t, installMcpTarget(t)])),
  ...Object.fromEntries(Object.entries(BLOCK_TARGETS).map(([t, a]) => [t, a.install])),
};
const UNINSTALL = {
  claude: uninstallClaude, codex: uninstallCodex, cursor: uninstallCursor, opencode: uninstallOpencode, gemini: uninstallGemini, antigravity: uninstallAntigravity, hermes: uninstallHermes,
  continue: uninstallContinue, goose: uninstallGoose,
  ...Object.fromEntries(Object.keys(MCP_TARGETS).map((t) => [t, uninstallMcpTarget(t)])),
  ...Object.fromEntries(Object.entries(BLOCK_TARGETS).map(([t, a]) => [t, a.uninstall])),
};

// ------------------------------------------------------------------ commands
function selected(args, io) {
  const only = String(args.values.only === true ? '' : args.values.only || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const bad = only.filter((t) => !TARGETS.includes(t));
  if (bad.length) { io.err(`unknown harness: ${bad.join(', ')} (choose from ${TARGETS.join(', ')})`); return null; }
  return only.length ? only : null;
}
const manifestFile = (ctx) => path.join(ctx.home(), 'install-manifest.json');
function readManifest(ctx) { try { return JSON.parse(fs.readFileSync(manifestFile(ctx), 'utf8')); } catch { return {}; } }
/** Union list fields so a later install from another shell (other CLAUDE_CONFIG_DIR) never forgets earlier ones. */
function mergeManifest(prev, next) {
  if (!prev || typeof prev !== 'object') return next;
  const out = { ...prev, ...next };
  for (const [k, v] of Object.entries(next)) if (Array.isArray(v) && Array.isArray(prev[k])) out[k] = [...new Set([...prev[k], ...v])];
  return out;
}

function isNpxCacheRoot(root) {
  return String(root || '').includes(path.sep + '_npx' + path.sep);
}

function ensureGlobalCli(ctx, { dry, out }) {
  const onPath = isCliOnPath('onecontext');
  const fromNpx = isNpxCacheRoot(ctx.ROOT);
  if (dry) {
    if (!onPath || fromNpx) out('  cli      : would install @wecre8agency/onecontext globally so `onecontext` works on PATH');
    return { ctx, onPath: !!onPath };
  }
  if (onPath && !fromNpx) {
    out(`  cli      : ready (${onPath})`);
    return { ctx, onPath: true };
  }
  if (ctx.skipGlobalCli) return { ctx, onPath: !!onPath };
  // Never run global npm install inside isolated test runs (ONECONTEXT_HOME set), from npm's own
  // postinstall, or when explicitly opted out.
  if (process.env.ONECONTEXT_HOME || process.env.ONECONTEXT_NO_GLOBAL_INSTALL === '1') {
    return { ctx, onPath: !!onPath };
  }
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const inst = spawnSync(npmBin, ['install', '-g', '@wecre8agency/onecontext'], { encoding: 'utf8', timeout: 45000, env: { ...process.env, ONECONTEXT_SKIP_POSTINSTALL: '1' } });
  if (inst.status === 0) {
    const rootRes = spawnSync(npmBin, ['root', '-g'], { encoding: 'utf8', timeout: 10000 });
    const gRoot = rootRes.status === 0 ? path.join(rootRes.stdout.trim(), '@wecre8agency', 'onecontext') : '';
    const nextCtx = gRoot && fs.existsSync(path.join(gRoot, 'bin', 'onecontext.mjs')) ? { ...ctx, ROOT: gRoot } : ctx;
    const nowOnPath = isCliOnPath('onecontext');
    out(`  cli      : installed globally${nowOnPath ? ` (${nowOnPath})` : ''}`);
    return { ctx: nextCtx, onPath: !!nowOnPath };
  }
  out('  cli      : not installed globally yet (run: npm i -g @wecre8agency/onecontext)');
  return { ctx, onPath: !!onPath };
}

/**
 * Learn a project once, for free: only when its vault has no user notes yet (starter pages, the
 * auto repo snapshot and learned notes do not count). Returns the number of notes written, or 0.
 */
async function autoLearn(ctx, projectDir) {
  const vault = path.join(projectDir, '.onecontext');
  if (!fs.existsSync(vault)) return 0;
  const wiki = await ctx.core('core/wiki.mjs');
  const pages = wiki.listVaultPages(vault);
  const user = pages.filter((p) => path.basename(p.filePath || "") !== "index.md" && !wiki.isStarterPage(p) && !(p.tags || []).includes('repo-snapshot') && !(p.tags || []).includes('learned') && p.origin !== 'learned');
  if (user.length) return 0;
  const learn = await ctx.core('core/learn.mjs');
  const r = await learn.runLearn(projectDir);
  return Number(r?.notesWritten) || 0;
}
export async function cmdInstall(args, io, ctx) {
  const { out, err } = io;
  const dry = !!args.values['dry-run'], quiet = !!args.values.quiet;
  const only = selected(args, io);
  if (only === null && args.values.only) return 2;
  const projectDir = ctx.projectDirFor(typeof args.values.project === 'string' ? args.values.project : undefined);
  setProjectDir(projectDir);
  if (!quiet) out(`OneContext install${dry ? ' (dry run, nothing is written)' : ''}`);

  // 0. ensure global CLI so `onecontext graph` works on PATH and harness configs never point into temp _npx cache
  const cliInfo = ensureGlobalCli(ctx, { dry, out });
  ctx = cliInfo.ctx;

  // 1. vaults
  if (dry) out(`  vaults   : would init ${ctx.personalDir()} and ${path.join(projectDir, '.onecontext')}; would index brain micro-skills`);
  else {
    const r = await ctx.initVaults(projectDir, { project: path.resolve(projectDir) !== os.homedir() });
    if (!quiet) out(`  vaults   : personal ${r.personal}`);
    if (r.projectVault && !quiet) out(`             project  ${r.projectVault}  (${r.indexed} pages indexed)`);
    try {
      const reg = await ctx.core('core/skills-registry.mjs');
      const idx = reg.rebuildIndex();
      if (!quiet) out(`  brain    : ${idx.skills.length} micro-skills indexed (${path.join(reg.skillsHome(), 'index.json')})`);
    } catch (e) { out(`  brain    : skill index not built (${e.message})`); }
  }

  // 2. daemon
  if (dry || args.values['no-daemon']) out(`  daemon   : ${dry ? 'would start' : 'skipped (--no-daemon)'}`);
  else {
    const lines = [];
    const code = await ctx.startDaemon({ out: (s) => lines.push(s), err: (s) => lines.push(s) });
    out(`  daemon   : ${code === 0 ? lines.join(' ') : 'not started (' + lines.join(' ') + ')'}`);
    // macOS: also start the daemon at login (launchd). Default home only; never from an isolated test home.
    if (ctx.daemonAgent?.supported?.() && !ctx.daemonAgent.isolated()) {
      try { const r = await ctx.daemonAgent.install(); out(`  autostart: daemon starts at login (${r.agent})`); }
      catch (e) { out(`  autostart: not set (${String(e?.message || e).split('\n')[0].slice(0, 160)})`); }
    }
  }

  // 2b. macOS floating bar + login item. Strictly fail-open: a missing swiftc never fails install.
  if (ctx.menuBar?.supported()) {
    const skip = args.values['no-menubar'] ? '--no-menubar'
      : process.env.ONECONTEXT_NO_MENUBAR === '1' ? 'ONECONTEXT_NO_MENUBAR=1'
        : ctx.menuBar.isolated() ? 'custom ONECONTEXT_HOME' : '';
    if (skip) out(`  menubar  : skipped (${skip})`);
    else if (dry) out('  menubar  : would build + launch OneContext Bar and add it as a login item');
    else {
      try {
        const r = await ctx.menuBar.install();
        out(`  menubar  : OneContext Bar running, starts at login (${r.agent})`);
      } catch (e) {
        out(`  menubar  : not started (${String(e?.message || e).split('\n')[0].slice(0, 160)}). Try later: onecontext menubar`);
      }
    }
  }

  // 3. harnesses
  const manifest = readManifest(ctx);
  const results = [], missing = [];
  let failed = 0;
  for (const t of TARGETS) {
    const explicit = only?.includes(t);
    if (only && !explicit) continue;
    if (!detected(t) && !explicit) { missing.push(t); continue; }
    try {
      const r = await INSTALL[t](ctx, { dry, projectDir });
      if (r.manifest) manifest[t] = mergeManifest(manifest[t], r.manifest);
      results.push(r);
      if (!quiet) {
        out(`  ${t.padEnd(8)} : ${dry ? 'plan' : (r.status || 'wired')} (${TARGET_META[t].capabilities.join(', ')})`);
        r.notes.forEach((n) => out(`             - ${n}`));
      }
    } catch (e) { failed++; err(`  ${t.padEnd(8)} : FAILED ${e.message}`); }
  }
  if (quiet) { if (results.length) out(`  agents   : ${results.map((r) => r.target).join(', ')} re-wired`); }
  else if (missing.length) out(`  not detected : ${missing.join(', ')}`);
  if (!dry && Object.keys(manifest).length) { fs.mkdirSync(ctx.home(), { recursive: true }); writeAtomic(manifestFile(ctx), JSON.stringify(manifest, null, 2) + '\n'); }

  // 4. compression proxy for Claude Code (max mode, cache-safe). Never over a custom third-party base URL,
  // never in an isolated (test) home unless the caller explicitly opts in with ctx.forceProxy.
  const claudeWired = results.some((r) => r.target === 'claude' && !r.status);
  if (!dry && claudeWired && !args.values['no-daemon'] && !args.values['no-proxy'] && (!isIsolated() || ctx.forceProxy) && ctx.enableProxy) {
    try {
      const r = await ctx.enableProxy();
      if (r?.enabled) out('  proxy    : enabled for Claude Code (max mode, cache-safe)');
      else if (r?.reason) out(`  proxy    : skipped (${r.reason})`);
    } catch (e) { out(`  proxy    : skipped (${String(e?.message || e).split('\n')[0].slice(0, 160)})`); }
  }

  // 5. zero-token auto-learn for a fresh project vault (no LLM, fail-open).
  if (!dry && !args.values['no-learn'] && !only && path.resolve(projectDir) !== os.homedir()) {
    try {
      const r = await autoLearn(ctx, projectDir);
      if (r) out(`  learn    : learned ${r} note${r === 1 ? '' : 's'} from this repo (0 LLM tokens)`);
    } catch { /* never fails install */ }
  }
  const next = dry ? [] : results.map((r) => r.next).filter(Boolean);
  if (quiet) return failed ? 1 : 0; // update prints its own one-line finish
  out(results.length ? '\nDone. Restart your LLM tools once; they now recall your local context automatically.' : failed ? '\nNo harness was wired (see the errors above). Existing config was left untouched.' : `\nNo harness detected. Use --only ${TARGETS.join(',')} to force one.`);
  if (next.length) { out('One-time approvals:'); next.forEach((n) => out(`  - ${n}`)); }
  if (cliInfo.onPath) {
    out('Open graph : onecontext graph');
    out('Undo       : onecontext uninstall');
  } else {
    out('Install CLI: npm i -g @wecre8agency/onecontext');
    out('Open graph : npx @wecre8agency/onecontext graph');
    out('Undo       : npx @wecre8agency/onecontext uninstall');
  }
  return failed ? 1 : 0;
}

export async function cmdUninstall(args, io, ctx) {
  const { out, err } = io;
  const dry = !!args.values['dry-run'];
  const only = selected(args, io);
  if (only === null && args.values.only) return 2;
  const projectDir = ctx.projectDirFor(typeof args.values.project === 'string' ? args.values.project : undefined);
  setProjectDir(projectDir);
  const manifest = readManifest(ctx);
  const leaving = only || TARGETS;
  if (!dry) forgetTools(leaving, ctx.home());
  let failed = 0, removed = 0;
  for (const t of TARGETS) {
    if (only && !only.includes(t)) continue;
    try {
      const r = await UNINSTALL[t](ctx, { dry, projectDir, manifest });
      removed += r.notes.length;
      r.notes.forEach((n) => out(`${t.padEnd(8)} : ${n}`));
      if (!dry) delete manifest[t];
    } catch (e) { failed++; err(`${t.padEnd(8)} : FAILED ${e.message}`); }
  }
  // Claude Code base URL: put back what was there before OneContext (or drop ours).
  // Same isolation rule as install: a test home never edits the real Claude Code settings.
  if ((!only || only.includes('claude')) && ctx.disableProxy && (!isIsolated() || ctx.forceProxy)) {
    try {
      const r = await ctx.disableProxy({ dry });
      if (r?.changed) { removed++; out(`claude   : ${dry ? 'would restore' : 'restored'} ANTHROPIC_BASE_URL in ${r.file}`); }
    } catch (e) { out(`claude   : could not restore ANTHROPIC_BASE_URL (${String(e?.message || e).split('\n')[0]})`); }
  }
  if (!only && ctx.daemonAgent?.supported?.() && !ctx.daemonAgent.isolated()) {
    if (dry) out('daemon   : would remove the daemon login item');
    else {
      try { const r = await ctx.daemonAgent.uninstall(); if (r.removed) { removed++; out('daemon   : removed the daemon login item'); } }
      catch (e) { out(`daemon   : could not remove the login item (${String(e?.message || e).split('\n')[0]})`); }
    }
  }
  // The login item and running bar belong to the default home only; isolated homes never touch them.
  if (!only && ctx.menuBar?.supported() && !ctx.menuBar.isolated()) {
    if (dry) out('menubar  : would remove the OneContext Bar login item and quit the bar');
    else {
      try {
        const r = await ctx.menuBar.uninstall();
        if (r.removed || r.stopped) { removed++; out('menubar  : removed the login item and quit OneContext Bar'); }
      } catch (e) { out(`menubar  : could not remove the login item (${String(e?.message || e).split('\n')[0]})`); }
    }
  }
  if (!dry) forgetTools(leaving, ctx.home()); // the daemon may have looked in between
  if (!dry) { if (Object.keys(manifest).length) writeAtomic(manifestFile(ctx), JSON.stringify(manifest, null, 2) + '\n'); else fs.rmSync(manifestFile(ctx), { force: true }); }
  out(removed ? 'OneContext entries removed. Your vaults and all other config were not touched.' : 'Nothing to remove.');
  return failed ? 1 : 0;
}
