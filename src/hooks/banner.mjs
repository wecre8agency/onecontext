// The session banner: what the person sees in the chat when a Claude Code session starts with OneContext on.
// Returned as SessionStart `systemMessage`, which the harness shows to the user and does not send to the model,
// so it costs no context tokens. Node built-ins only, like every hook module.
import fs from 'node:fs';
import path from 'node:path';

const ESC = '\u001b[';
const paint = (on) => {
  const c = (code) => (s) => (on ? `${ESC}${code}m${s}${ESC}0m` : String(s));
  return { bold: c('1'), dim: c('2'), brand: c('1;38;5;209'), green: c('32'), yellow: c('33'), cyan: c('36') };
};

/** Colour unless the person opted out (NO_COLOR, ONECONTEXT_BANNER_COLOR=0). */
export function bannerColor(env = process.env) {
  return !('NO_COLOR' in env) && env.ONECONTEXT_BANNER_COLOR !== '0';
}
/** ONECONTEXT_BANNER=0 turns the banner off; the context injection is unaffected. */
export function bannerEnabled(env = process.env) {
  return env.ONECONTEXT_BANNER !== '0';
}

export function compactNumber(n) {
  const v = Number(n) || 0, size = Math.abs(v);
  if (size < 1000) return String(Math.round(v));
  const unit = size >= 1e6 ? 1e6 : 1000;
  return Number((v / unit).toFixed(size < 10 * unit ? 1 : 0)) + (unit === 1e6 ? 'M' : 'k');
}

const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…'; };
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

export function packageVersion(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || ''; } catch { return ''; }
}

/**
 * Tally the notes the session will recall: verified/active pages, split by vault scope and type,
 * plus the most recently verified titles. `pages` comes from scanVaults() with noise already removed.
 */
export function tallyNotes(pages) {
  const t = { personal: 0, project: 0, team: 0, playbooks: 0, total: 0, latest: [] };
  for (const p of pages) {
    const scope = p.scope === 'project' || p.scope === 'team' ? p.scope : 'personal';
    t[scope]++;
    t.total++;
    if (p.type === 'playbook') t.playbooks++;
  }
  t.latest = [...pages]
    .sort((a, b) => String(b.verifiedAt || '').localeCompare(String(a.verifiedAt || '')) || String(a.title).localeCompare(String(b.title)))
    .slice(0, 2).map((p) => p.title);
  return t;
}

/**
 * Build the banner text.
 *   source   startup | resume | clear | compact
 *   notes    tallyNotes() result
 *   project  project folder name or ''
 *   daemon   'running' | 'starting' | 'off'
 *   savings  /api/savings payload ({net, percentSaved}) or null
 */
export function buildBanner({ source = 'startup', version = '', notes, project = '', daemon = 'off', savings = null, port = 41973, color = true }) {
  const k = paint(color);
  const n = notes || { personal: 0, project: 0, team: 0, playbooks: 0, total: 0, latest: [] };
  const net = Number(savings?.net);
  const saved = Number.isFinite(net) && net > 0
    ? `${compactNumber(net)} tokens saved${Number.isFinite(Number(savings?.percentSaved)) && savings.percentSaved > 0 ? ` (${Math.round(savings.percentSaved)}%)` : ''}`
    : '';
  const head = `${k.brand('◆ OneContext')}${version ? k.dim(` v${version}`) : ''}`;
  const dot = daemon === 'running' ? k.green('●') : daemon === 'starting' ? k.yellow('●') : k.dim('○');

  // Resumed or compacted sessions already saw the full banner: one line is enough.
  if (source === 'resume' || source === 'compact') {
    const what = source === 'compact' ? 'memory reloaded after compaction' : 'memory still on';
    return [head, k.dim('·'), what, k.dim('·'), plural(n.total, 'note'), saved ? `${k.dim('·')} ${saved}` : ''].filter(Boolean).join(' ');
  }

  const label = (s) => k.dim(s.padEnd(8));
  const memory = [
    `${k.bold(n.personal)} personal`,
    project || n.project ? `${k.bold(n.project)} project${project ? k.dim(` (${short(project, 24)})`) : ''}` : '',
    n.team ? `${k.bold(n.team)} team` : '',
  ].filter(Boolean).join(k.dim(' · '));
  const lines = [
    `${head} ${k.dim('·')} ${k.green('active in this session')}`,
    `  ${label('Memory')}${memory}${n.playbooks ? k.dim(`  (${plural(n.playbooks, 'playbook')})`) : ''}`,
  ];
  if (n.latest.length) lines.push(`  ${label('Latest')}${n.latest.map((t) => short(t, 46)).join(k.dim(' · '))}`);
  else lines.push(`  ${label('Latest')}${k.dim('nothing taught yet. Tell Claude a rule and it is kept for every project')}`);
  const engine = daemon === 'running' ? 'local engine running' : daemon === 'starting' ? 'local engine starting' : 'local engine off';
  lines.push(`  ${label('Engine')}${dot} ${engine}${saved ? `${k.dim(' · ')}${saved}` : ''}`);
  lines.push(`  ${label('Graph')}${k.cyan(`http://127.0.0.1:${port}`)}${k.dim('  ·  teach once, recalled everywhere')}`);
  return lines.join('\n');
}
