// Friendly CLI surface: home screen, grouped help, per-command help, "did you mean", colour.
// Pure formatting; the data (status, savings, checks) is gathered by commands.mjs and passed in.
// Colour only on a real terminal, never for agents, pipes or NO_COLOR, so machine readers see plain text.

export function useColor(stream = process.stdout, env = process.env) {
  if ('NO_COLOR' in env || env.ONECONTEXT_COLOR === '0' || env.TERM === 'dumb') return false;
  if (env.FORCE_COLOR && env.FORCE_COLOR !== '0') return true;
  return !!stream?.isTTY;
}

export function paint(on) {
  const w = (a, b) => (s) => (on ? `\x1b[${a}m${s}\x1b[${b}m` : String(s));
  return { bold: w(1, 22), dim: w(2, 22), green: w(32, 39), yellow: w(33, 39), red: w(31, 39), cyan: w(36, 39) };
}

export const tidyPath = (p, home = process.env.HOME || '') => (home && String(p || '').startsWith(home) ? '~' + String(p).slice(home.length) : String(p || ''));

// ---------------------------------------------------------------- grouped help
export const GROUPS = [
  ['Get started', [
    ['start', 'Start OneContext and show the Mac bar'],
    ['install', 'Set up OneContext and connect every AI tool on this machine'],
    ['login', 'Log in with Google (once)'],
    ['logout', 'Log out of this machine'],
    ['doctor', 'Check that everything works, with the fix for anything that does not'],
    ['update', 'Update to the latest version'],
    ['status', 'Daemon, memory and integration details'],
  ]],
  ['Memory', [
    ['teach', 'Save a rule, fact or workflow so every agent remembers it'],
    ['search', 'Find notes in memory'],
    ['import', 'Bring in Claude memory, CLAUDE.md and Cursor rules'],
    ['lint', 'Find duplicates, messy titles and outdated notes (--fix cleans titles)'],
    ['merge', 'Fold a duplicate note into another'],
    ['learn', 'Read this project once and write notes about it'],
    ['link', 'Connect two related notes'],
    ['graph', 'Open the memory graph in your browser'],
  ]],
  ['Token savings', [
    ['savings', 'How many tokens OneContext saved'],
    ['usage', 'Token usage per agent and model'],
    ['proxy', 'The compression proxy: status, enable, disable, mode'],
    ['share', 'Open your savings card'],
  ]],
  ['Your AI tools', [
    ['on / off', 'Pause or resume all automatic hooks'],
    ['uninstall', 'Remove OneContext from your AI tools (memory is kept)'],
    ['daemon', 'Start, stop or check the local server'],
    ['menubar', 'The macOS menu bar app'],
  ]],
  ['Plans & account', [
    ['plan', 'Your plan, upgrade, billing'],
    ['cloud', 'Encrypted sync across your devices (Pro)'],
    ['team', 'Shared team memory (Team)'],
  ]],
];

export function renderHelp({ version, color = false }) {
  const c = paint(color);
  const lines = [`${c.bold('onecontext')} ${version}  ${c.dim('memory and token savings for your AI coding agents')}`, '', `${c.dim('Usage:')} onecontext <command> [options]`];
  for (const [title, cmds] of GROUPS) {
    lines.push('', c.bold(title));
    for (const [name, desc] of cmds) lines.push(`  ${c.cyan(name.padEnd(11))} ${desc}`);
  }
  lines.push('', c.dim('More:  onecontext help <command>   help for one command, with examples'),
    c.dim('       onecontext help --all       every command, flag and setting'));
  return lines.join('\n');
}

// ---------------------------------------------------------------- per-command help
export const EXAMPLES = {
  teach: ['onecontext teach --title "Deploy" --steps "npm test; npm run build; vercel --prod"',
    'onecontext teach --type knowledge --title "API base URL" --steps "Prod API is api.example.com" --scope project',
    'onecontext teach --title "Deploy" --into deploy --steps "Run migrations first"'],
  search: ['onecontext search "deploy"', 'onecontext search "auth" --json'],
  import: ['onecontext import            # preview', 'onecontext import --apply    # save the new notes'],
  lint: ['onecontext lint', 'onecontext lint --fix   # clean titles, list the rest'],
  merge: ['onecontext merge "ERP cost quote" "ERP server running cost"', 'onecontext merge old-note kept-note --dry-run'],
  savings: ['onecontext savings', 'onecontext savings --range 7d'],
  proxy: ['onecontext proxy status', 'onecontext proxy enable', 'onecontext proxy mode balanced'],
  install: ['onecontext install', 'onecontext install --only claude,cursor', 'onecontext install --dry-run'],
  update: ['onecontext update', 'onecontext update --dry-run'],
  doctor: ['onecontext doctor', 'onecontext doctor --fix', 'onecontext doctor --json'],
  link: ['onecontext link "Backend caching" "Decision: use Redis" --as "decided by"'],
  usage: ['onecontext usage --range today'],
  plan: ['onecontext plan', 'onecontext plan buy pro'],
};
const ALIASES = { connect: 'install', setup: 'install', upgrade: 'update', relate: 'link', tokens: 'savings', ui: 'graph', open: 'graph',
  skills: 'skill', database: 'db', billing: 'plan', license: 'plan', on: 'on', off: 'on', toggle: 'on' };

/** The full-help lines for one command (its entry plus indented continuation lines), from the --all text. */
export function commandSection(fullHelp, name) {
  const want = ALIASES[name] || name;
  const lines = String(fullHelp).split('\n'), out = [];
  const starts = (l) => new RegExp(`^  (?:[\\w-]+\\|)*${want.replace(/[-]/g, '\\-')}(?:\\|[\\w-]+)*(?=[\\s\\[|<]|$)`).test(l) || (want === 'on' && /^  on \| off/.test(l))
    || (want === 'graph' && /^  graph\|ui\|open/.test(l));
  for (let i = 0; i < lines.length; i++) {
    if (!starts(lines[i])) continue;
    out.push(lines[i]);
    for (let j = i + 1; j < lines.length && /^ {4,}/.test(lines[j]); j++) out.push(lines[j]);
  }
  return out;
}

export function renderCommandHelp({ name, fullHelp, version, color = false }) {
  const c = paint(color);
  const want = ALIASES[name] || name;
  const section = commandSection(fullHelp, name);
  if (!section.length && !EXAMPLES[want]) return null;
  const lines = [`${c.bold('onecontext ' + want)}  ${c.dim(version)}`, ''];
  lines.push(...(section.length ? section : [`  onecontext ${want}`]));
  if (EXAMPLES[want]) { lines.push('', c.bold('Examples')); for (const e of EXAMPLES[want]) lines.push('  ' + e); }
  return lines.join('\n');
}

// ---------------------------------------------------------------- did you mean
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
export function suggestCommand(input, names) {
  const s = String(input || '').toLowerCase();
  let best = null, score = Infinity;
  for (const n of names) {
    const d = n.startsWith(s) && s.length >= 2 ? 0.5 : distance(s, n);
    if (d < score) { score = d; best = n; }
  }
  return score <= Math.max(1, Math.floor(s.length / 3)) ? best : null;
}

// ---------------------------------------------------------------- home screen
export function renderHome(s, { color = false } = {}) {
  const c = paint(color);
  const ok = (b) => (b ? c.green('●') : c.red('○'));
  const k = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n || 0));
  const lines = [`${c.bold('onecontext')} ${s.version}${s.paused ? '  ' + c.yellow('(paused: onecontext on to resume)') : ''}`, ''];
  lines.push(`  ${ok(s.daemon)} Daemon     ${s.daemon ? 'running' : c.yellow('stopped')}`);
  lines.push(`  ${ok(s.proxy)} Proxy      ${s.proxy ? 'Claude Code routed through it' : c.yellow('not routing Claude Code')}`);
  lines.push(`  ${ok(s.notes > 0)} Memory     ${s.notes} notes${s.projectNotes != null ? ` (${s.projectNotes} for this project)` : ''}`);
  if (s.savedToday != null) lines.push(`  ${c.green('●')} Saved      ${k(s.savedToday)} tokens today, ${k(s.savedAll)} all time`);
  if (s.next) lines.push('', `  ${c.cyan('→')} ${s.next}`);
  lines.push('', c.bold('Common'),
    `  ${c.cyan('onecontext start')}     start OneContext and show the bar`,
    `  ${c.cyan('onecontext teach')}     save a rule or workflow`,
    `  ${c.cyan('onecontext search')}    find a note`,
    `  ${c.cyan('onecontext savings')}   see tokens saved`,
    `  ${c.cyan('onecontext doctor')}    check everything works`,
    `  ${c.cyan('onecontext graph')}     open the memory graph`,
    '', c.dim('All commands: onecontext help'));
  return lines.join('\n');
}

/** One suggested next step, most urgent first. */
export function nextStep(s) {
  if (!s.daemon) return 'OneContext is stopped: run onecontext start';
  if (s.updateAvailable) return `Version ${s.updateAvailable} is out: run onecontext update`;
  if (!s.notes) return 'Memory is empty: run onecontext import to bring in your existing rules';
  if (!s.proxy && s.proxyPossible) return 'Save more tokens: run onecontext proxy enable';
  if (s.lintIssues) return `${s.lintIssues} notes need cleanup: run onecontext lint`;
  return null;
}

// ---------------------------------------------------------------- doctor
export function renderDoctor(checks, { color = false } = {}) {
  const c = paint(color);
  const mark = { ok: c.green('✓'), warn: c.yellow('!'), fail: c.red('✗') };
  const lines = [c.bold('onecontext doctor'), ''];
  for (const x of checks) {
    lines.push(`  ${mark[x.state]} ${x.name.padEnd(18)} ${x.detail || ''}`);
    if (x.state !== 'ok' && x.fix) lines.push(`    ${c.dim('fix:')} ${x.fix}${x.fixed ? c.green('  (fixed)') : ''}`);
  }
  const bad = checks.filter((x) => x.state === 'fail').length, warn = checks.filter((x) => x.state === 'warn').length;
  lines.push('', bad ? c.red(`${bad} problem${bad > 1 ? 's' : ''}`) + (warn ? `, ${warn} warning${warn > 1 ? 's' : ''}` : '')
    : warn ? c.yellow(`All working, ${warn} warning${warn > 1 ? 's' : ''}`) : c.green('Everything works.'));
  return lines.join('\n');
}
