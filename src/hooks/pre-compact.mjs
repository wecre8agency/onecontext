#!/usr/bin/env node
// PreCompact: plain-text stdout (<= 9,500 chars) that steers compaction towards
// what must survive: verified decisions, symbol anchors, active playbooks.
import { runHook, scanVaults, readState, clip, CTX_LIMIT } from './hook-runner.mjs';

await runHook('pre-compact', async (input) => {
  const cwd = input.cwd || process.cwd();
  const state = readState(input.session_id);
  const pages = scanVaults(cwd, { types: ['playbooks', 'knowledge'] });
  const active = Object.entries(state.active || {});
  const lines = [
    'Compaction focus (kept by the local OneContext):',
    '- Keep verified decisions with their reason, and say which facts are verified versus assumed.',
    '- Keep symbol anchors as path/to/file:symbol, exact commands that worked, and exact error strings still unresolved.',
    '- Keep the current goal, the next concrete step, and files already changed.',
    '- Drop pasted logs and raw tool output; large outputs are saved under raw/runs/ in the wiki vault and can be re-read by path.',
  ];
  if (active.length) {
    lines.push('Playbooks used in this session (keep their names and the domains they apply to):');
    for (const [id, title] of active.slice(0, 12)) {
      const p = pages.find((x) => x.id === id);
      lines.push(`- ${title}${p?.domains?.length ? ` (${p.domains.slice(0, 3).join(', ')})` : ''}`);
    }
  }
  const anchors = pages.flatMap((p) => p.anchors.map((a) => `${a}`)).slice(0, 25);
  if (anchors.length) lines.push('Anchored code locations on file: ' + anchors.join(', '));
  const known = pages.filter((p) => p.type === 'knowledge').slice(0, 15).map((p) => p.title);
  if (known.length) lines.push('Knowledge pages on file: ' + known.join('; '));
  return clip(lines.join('\n') + '\n', CTX_LIMIT);
}, { budgetMs: 2800 });
