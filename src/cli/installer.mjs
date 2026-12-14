// OneContext universal auto-installer. One command wires every installed LLM harness
// (Claude Code, Codex, Cursor, OpenCode) to the local vaults. Idempotent, reversible,
// never overwrites user config: only OneContext-tagged entries are ever added or removed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export const TARGETS = ['claude', 'codex', 'cursor', 'opencode'];
const TAG = 'ONECONTEXT_MANAGED=1';
const TOML_START = '# onecontext:start';
const TOML_END = '# onecontext:end';
const MD_START = '<!-- onecontext:start -->';
const MD_END = '<!-- onecontext:end -->';
const RULE_MARK = '<!-- onecontext:managed -->';

const dirFor = {
  claude: () => path.resolve(process.env.ONECONTEXT_CLAUDE_DIR || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')),
  codex: () => path.resolve(process.env.ONECONTEXT_CODEX_DIR || path.join(os.homedir(), '.codex')),
  cursor: () => path.resolve(process.env.ONECONTEXT_CURSOR_DIR || path.join(os.homedir(), '.cursor')),
  opencode: () => path.resolve(process.env.ONECONTEXT_OPENCODE_DIR || path.join(os.homedir(), '.config', 'opencode')),
};

// ------------------------------------------------------------------ fs helpers
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); } finally { fs.rmSync(tmp, { force: true }); }
}
function readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
function readJson(file) {
  const raw = readText(file);
  if (raw === null || !raw.trim()) return {};
  try { const v = JSON.parse(raw); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object'); return v; }
  catch (e) { throw new Error(`${file} is not valid JSON (${e.message}); left untouched`); }
}
function writeJson(file, obj) {
  const had = fs.existsSync(file);
  if (had && !fs.existsSync(file + '.onecontext.bak')) fs.copyFileSync(file, file + '.onecontext.bak');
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
function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
const tomlStr = (s) => JSON.stringify(String(s));

// ------------------------------------------------------------------ per-harness
function mcpCommand(ctx) { return { command: 'node', args: [path.join(ctx.ROOT, 'bin', 'onecontext.mjs'), 'mcp'] }; }
function mcpEnv() { return process.env.ONECONTEXT_HOME ? { ONECONTEXT_HOME: path.resolve(process.env.ONECONTEXT_HOME) } : null; }

function claudeHooks(ctx) {
  const spec = JSON.parse(fs.readFileSync(path.join(ctx.ROOT, 'plugin', 'hooks', 'hooks.json'), 'utf8')).hooks;
  const out = {};
  for (const [event, groups] of Object.entries(spec)) {
    out[event] = groups.map((g) => ({
      ...(g.matcher ? { matcher: g.matcher } : {}),
      hooks: g.hooks.map((h) => ({
        ...h,
        command: `${TAG} ` + h.command.replace(/\$\{ONECONTEXT_ROOT:-\$\{CLAUDE_PLUGIN_ROOT\}\/\.\.\}/g, ctx.ROOT),
      })),
    }));
  }
  return out;
}
const isOurs = (h) => typeof h?.command === 'string' && h.command.startsWith(TAG + ' ');
function stripClaudeHooks(settings) {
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

async function installClaude(ctx, o) {
  const dir = dirFor.claude(), file = path.join(dir, 'settings.json');
  const settings = readJson(file);
  const pluginOn = Object.entries(settings.enabledPlugins || {}).some(([k, v]) => k.startsWith('onecontext@') && v);
  const notes = [];
  if (o.dry) return { target: 'claude', notes: [`would register hooks + env.ONECONTEXT_ROOT in ${file}`, `would export verified playbooks to ${path.join(dir, 'skills')}`] };
  stripClaudeHooks(settings);
  if (pluginOn) notes.push('plugin onecontext@* already provides hooks; skipped duplicate hook registration');
  else settings.hooks = mergeHooks(settings.hooks, claudeHooks(ctx));
  settings.env = { ...(settings.env || {}), ONECONTEXT_ROOT: ctx.ROOT };
  writeJson(file, settings);
  notes.push(`hooks + env.ONECONTEXT_ROOT in ${file}`);
  // Export verified playbooks as Claude skills (tracked so uninstall removes only these).
  const wiki = await ctx.core('core/wiki.mjs');
  const skills = [];
  if (fs.existsSync(ctx.personalDir())) skills.push(...(wiki.exportPlaybooksToClaudeSkills(ctx.personalDir(), path.join(dir, 'skills')).exported || []));
  notes.push(`${skills.length} playbook skill(s) exported`);
  return { target: 'claude', notes, manifest: { skills } };
}
function mergeHooks(existing = {}, ours) {
  const out = { ...existing };
  for (const [event, groups] of Object.entries(ours)) out[event] = [...(Array.isArray(out[event]) ? out[event] : []), ...groups];
  return out;
}
function uninstallClaude(ctx, o) {
  const dir = dirFor.claude(), file = path.join(dir, 'settings.json');
  const notes = [];
  if (fs.existsSync(file)) {
    const settings = readJson(file);
    const n = stripClaudeHooks(settings);
    const hadEnv = settings.env?.ONECONTEXT_ROOT !== undefined;
    if (hadEnv) { delete settings.env.ONECONTEXT_ROOT; if (!Object.keys(settings.env).length) delete settings.env; }
    if (n || hadEnv) {
      if (!o.dry) writeJson(file, settings);
      notes.push(`removed ${n} hook(s)${hadEnv ? ' + env.ONECONTEXT_ROOT' : ''} from ${file}`);
    }
  }
  for (const f of o.manifest?.claude?.skills || []) {
    if (!f.startsWith(path.join(dir, 'skills') + path.sep) || !fs.existsSync(f)) continue;
    if (!o.dry) { fs.rmSync(f, { force: true }); try { fs.rmdirSync(path.dirname(f)); } catch { /* not empty */ } }
    notes.push(`removed skill ${path.basename(path.dirname(f))}`);
  }
  return { target: 'claude', notes };
}

function installCodex(ctx, o) {
  const dir = dirFor.codex(), cfg = path.join(dir, 'config.toml'), agents = path.join(dir, 'AGENTS.md');
  if (o.dry) return { target: 'codex', notes: [`would add [mcp_servers.onecontext] to ${cfg}`, `would add auto-recall directive to ${agents}`] };
  const notes = [];
  const { command, args } = mcpCommand(ctx), env = mcpEnv();
  const table = ['[mcp_servers.onecontext]', `command = ${tomlStr(command)}`, `args = [${args.map(tomlStr).join(', ')}]`];
  if (env) table.push(`env = { ${Object.entries(env).map(([k, v]) => `${k} = ${tomlStr(v)}`).join(', ')} }`);
  const src = readText(cfg) ?? '';
  const outside = stripBlock(src, TOML_START, TOML_END) ?? src;
  if (/^\s*\[mcp_servers\.onecontext\]/m.test(outside)) notes.push(`${cfg} already defines [mcp_servers.onecontext] by hand; left as is`);
  else { writeAtomic(cfg, upsertBlock(src, TOML_START, TOML_END, table.join('\n'))); notes.push(`[mcp_servers.onecontext] in ${cfg}`); }
  const directive = [
    '## OneContext (local context)',
    '- At task start, call MCP tool `onecontext_brief` with the user request: it returns intent, gaps, the matching micro-skill and a verify cue (advisory).',
    '- Before any non-trivial task, call MCP tool `onecontext_recall` with the task (and `domain` if a website is involved); follow returned verified playbooks.',
    '- When a task needs a specialized skill (the brief shows `suggest_skill`, or e.g. react, pdf, playwright), call `onecontext_skill_attach` with the topic.',
    '- When the user teaches a repeatable flow or fix, call `onecontext_teach` once. Never include secrets or OTPs.',
  ].join('\n');
  writeAtomic(agents, upsertBlock(readText(agents) ?? '', MD_START, MD_END, directive));
  notes.push(`auto-recall directive in ${agents}`);
  return { target: 'codex', notes };
}
function uninstallCodex(ctx, o) {
  const dir = dirFor.codex(), notes = [];
  for (const [file, start, end] of [[path.join(dir, 'config.toml'), TOML_START, TOML_END], [path.join(dir, 'AGENTS.md'), MD_START, MD_END]]) {
    const src = readText(file);
    if (src === null) continue;
    const out = stripBlock(src, start, end);
    if (out === null) continue;
    if (!o.dry) { if (out.trim()) writeAtomic(file, out); else fs.rmSync(file, { force: true }); }
    notes.push(`removed OneContext block from ${file}`);
  }
  return { target: 'codex', notes };
}

function cursorRule(ctx) {
  return `---\ndescription: OneContext local context and playbooks\nalwaysApply: true\n---\n${RULE_MARK}\n` +
    'At task start, call the `onecontext_brief` MCP tool with the user request for intent, gaps, the matching micro-skill and a verify cue (advisory).\n' +
    'Before any non-trivial task, call the `onecontext_recall` MCP tool with the task (and the website domain if relevant) and follow returned verified playbooks.\n' +
    'When a task needs a specialized skill (the brief shows `suggest_skill`), call the `onecontext_skill_attach` MCP tool with the topic.\n' +
    'When the user teaches a repeatable flow or fix, call `onecontext_teach` once. Never include secrets or OTPs.\n';
}
function installCursor(ctx, o) {
  const dir = dirFor.cursor(), file = path.join(dir, 'mcp.json');
  const rule = path.join(o.projectDir, '.cursor', 'rules', 'onecontext.mdc');
  const projectOk = fs.existsSync(o.projectDir);
  if (o.dry) return { target: 'cursor', notes: [`would merge mcpServers.onecontext into ${file}`, ...(projectOk ? [`would write ${rule}`] : [])] };
  const cfg = readJson(file);
  const entry = { ...mcpCommand(ctx), ...(mcpEnv() ? { env: mcpEnv() } : {}) };
  cfg.mcpServers = { ...(cfg.mcpServers || {}), onecontext: entry };
  writeJson(file, cfg);
  const notes = [`mcpServers.onecontext in ${file}`];
  if (projectOk) {
    const existing = readText(rule);
    if (existing === null || existing.includes(RULE_MARK)) { writeAtomic(rule, cursorRule(ctx)); notes.push(`project rule ${rule}`); }
    else notes.push(`${rule} exists and is not OneContext's; left as is`);
  }
  return { target: 'cursor', notes };
}
function uninstallCursor(ctx, o) {
  const dir = dirFor.cursor(), file = path.join(dir, 'mcp.json'), notes = [];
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

function installOpencode(ctx, o) {
  const dir = dirFor.opencode(), file = path.join(dir, 'opencode.json');
  if (o.dry) return { target: 'opencode', notes: [`would merge mcp.onecontext into ${file}`] };
  if (!fs.existsSync(file) && fs.existsSync(path.join(dir, 'opencode.jsonc'))) {
    const { command, args } = mcpCommand(ctx);
    return { target: 'opencode', status: 'manual', notes: [`${path.join(dir, 'opencode.jsonc')} uses JSONC; left untouched. Add mcp.onecontext: ${JSON.stringify({ type: 'local', command: [command, ...args], enabled: true })}`] };
  }
  const cfg = readJson(file);
  const { command, args } = mcpCommand(ctx);
  if (!fs.existsSync(file)) cfg.$schema = 'https://opencode.ai/config.json';
  cfg.mcp = { ...(cfg.mcp || {}), onecontext: { type: 'local', command: [command, ...args], enabled: true, ...(mcpEnv() ? { environment: mcpEnv() } : {}) } };
  writeJson(file, cfg);
  return { target: 'opencode', notes: [`mcp.onecontext in ${file}`] };
}
function uninstallOpencode(ctx, o) {
  const file = path.join(dirFor.opencode(), 'opencode.json');
  if (!fs.existsSync(file)) return { target: 'opencode', notes: [] };
  const cfg = readJson(file);
  if (!cfg.mcp || !('onecontext' in cfg.mcp)) return { target: 'opencode', notes: [] };
  delete cfg.mcp.onecontext;
  if (!Object.keys(cfg.mcp).length) delete cfg.mcp;
  if (!o.dry) writeJson(file, cfg);
  return { target: 'opencode', notes: [`removed mcp.onecontext from ${file}`] };
}

const INSTALL = { claude: installClaude, codex: installCodex, cursor: installCursor, opencode: installOpencode };
const UNINSTALL = { claude: uninstallClaude, codex: uninstallCodex, cursor: uninstallCursor, opencode: uninstallOpencode };

// ------------------------------------------------------------------ commands
function selected(args, io) {
  const only = String(args.values.only === true ? '' : args.values.only || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const bad = only.filter((t) => !TARGETS.includes(t));
  if (bad.length) { io.err(`unknown harness: ${bad.join(', ')} (choose from ${TARGETS.join(', ')})`); return null; }
  return only.length ? only : null;
}
const manifestFile = (ctx) => path.join(ctx.home(), 'install-manifest.json');
function readManifest(ctx) { try { return JSON.parse(fs.readFileSync(manifestFile(ctx), 'utf8')); } catch { return {}; } }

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
  // Never run global npm install inside isolated test runs (ONECONTEXT_HOME set) or when explicitly opted out.
  if (process.env.ONECONTEXT_HOME || process.env.ONECONTEXT_NO_GLOBAL_INSTALL === '1') {
    return { ctx, onPath: !!onPath };
  }
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const inst = spawnSync(npmBin, ['install', '-g', '@wecre8agency/onecontext'], { encoding: 'utf8', timeout: 45000 });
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

export async function cmdInstall(args, io, ctx) {
  const { out, err } = io;
  const dry = !!args.values['dry-run'];
  const only = selected(args, io);
  if (only === null && args.values.only) return 2;
  const projectDir = ctx.projectDirFor(typeof args.values.project === 'string' ? args.values.project : undefined);
  out(`OneContext install${dry ? ' (dry run, nothing is written)' : ''}`);

  // 0. ensure global CLI so `onecontext graph` works on PATH and harness configs never point into temp _npx cache
  const cliInfo = ensureGlobalCli(ctx, { dry, out });
  ctx = cliInfo.ctx;

  // 1. vaults
  if (dry) out(`  vaults   : would init ${ctx.personalDir()} and ${path.join(projectDir, '.onecontext')}; would index brain micro-skills`);
  else {
    const r = await ctx.initVaults(projectDir, { project: path.resolve(projectDir) !== os.homedir() });
    out(`  vaults   : personal ${r.personal}`);
    if (r.projectVault) out(`             project  ${r.projectVault}  (${r.indexed} pages indexed)`);
    try {
      const reg = await ctx.core('core/skills-registry.mjs');
      const idx = reg.rebuildIndex();
      out(`  brain    : ${idx.skills.length} micro-skills indexed (${path.join(reg.skillsHome(), 'index.json')})`);
    } catch (e) { out(`  brain    : skill index not built (${e.message})`); }
  }

  // 2. daemon
  if (dry || args.values['no-daemon']) out(`  daemon   : ${dry ? 'would start' : 'skipped (--no-daemon)'}`);
  else {
    const lines = [];
    const code = await ctx.startDaemon({ out: (s) => lines.push(s), err: (s) => lines.push(s) });
    out(`  daemon   : ${code === 0 ? lines.join(' ') : 'not started (' + lines.join(' ') + ')'}`);
  }

  // 3. harnesses
  const manifest = readManifest(ctx);
  const results = [];
  let failed = 0;
  for (const t of TARGETS) {
    const explicit = only?.includes(t);
    if (only && !explicit) continue;
    const dir = dirFor[t]();
    if (!fs.existsSync(dir) && !explicit) { out(`  ${t.padEnd(8)} : not detected (${dir})`); continue; }
    try {
      const r = await INSTALL[t](ctx, { dry, projectDir });
      if (r.manifest) manifest[t] = r.manifest;
      results.push(r);
      out(`  ${t.padEnd(8)} : ${dry ? 'plan' : (r.status || 'wired')}`);
      r.notes.forEach((n) => out(`             - ${n}`));
    } catch (e) { failed++; err(`  ${t.padEnd(8)} : FAILED ${e.message}`); }
  }
  if (!dry && Object.keys(manifest).length) { fs.mkdirSync(ctx.home(), { recursive: true }); writeAtomic(manifestFile(ctx), JSON.stringify(manifest, null, 2) + '\n'); }
  out(results.length ? '\nDone. Restart your LLM tools once; they now recall your local context automatically.' : failed ? '\nNo harness was wired (see the errors above). Existing config was left untouched.' : '\nNo harness detected. Use --only claude,codex,cursor,opencode to force one.');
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
  const manifest = readManifest(ctx);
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
  if (!dry) { if (Object.keys(manifest).length) writeAtomic(manifestFile(ctx), JSON.stringify(manifest, null, 2) + '\n'); else fs.rmSync(manifestFile(ctx), { force: true }); }
  out(removed ? 'OneContext entries removed. Your vaults and all other config were not touched.' : 'Nothing to remove.');
  return failed ? 1 : 0;
}
