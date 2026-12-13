#!/usr/bin/env node
// SessionStart: inject the compact context index (<= 9,500 chars) as factual
// additionalContext, report watchPaths, and make sure the local daemon runs.
import fs from 'node:fs';
import path from 'node:path';
import {
  runHook, vaultsFor, personalVault, loadCore, clip, daemonUp, autostartDaemon,
  readState, writeState, CTX_LIMIT,
} from './hook-runner.mjs';

function indexText(v, max) {
  try { return clip(fs.readFileSync(path.join(v.dir, 'wiki', 'index.md'), 'utf8').replace(/^---[\s\S]*?\n---\n?/, '').trim(), max); } catch { return ''; }
}

await runHook('session-start', async (input) => {
  const cwd = input.cwd || process.cwd();
  const source = input.source || 'startup';

  // First run: create the personal vault with starter pages (cheap, local only).
  if (!fs.existsSync(path.join(personalVault(), 'wiki', 'index.md'))) {
    try {
      const wiki = await loadCore('core/wiki.mjs');
      if (wiki?.ensureVault) {
        wiki.ensureVault(personalVault(), { scope: 'personal', projectId: null, projectName: 'Personal' });
        wiki.seedStarterExamples?.(personalVault(), { scope: 'personal', projectId: null });
      }
    } catch { /* degrade */ }
  }

  // Fresh session state for this session id (keeps injection de-duplication honest).
  if (source !== 'resume' && source !== 'compact') writeState(input.session_id, { injected: [], failures: [], active: {} });

  const vaults = vaultsFor(cwd);
  const watchPaths = vaults.map((v) => path.join(v.dir, 'wiki', 'index.md')).filter((p) => fs.existsSync(p));

  // Background daemon: fire-and-forget so queued events get compiled.
  try { if (!(await daemonUp())) autostartDaemon(); } catch { /* ignore */ }

  // A warm prompt cache already holds the index from earlier in this conversation.
  // On a quick resume, re-injecting would only add tokens, so only report watchPaths.
  const cacheWarm = input.prompt_cache_likely_expired === false && source === 'resume';
  const hso = { hookEventName: 'SessionStart', watchPaths };
  if (cacheWarm || vaults.length === 0) return { hookSpecificOutput: hso };

  const header = 'OneContext local index (user-verified notes on disk; each entry is a page under wiki/):';
  let budget = CTX_LIMIT - header.length - 120;
  const parts = [];
  for (const v of vaults) {
    const share = v.scope === 'project' ? Math.min(5200, budget) : Math.min(budget, 4200);
    let text = '';
    try {
      const wiki = await loadCore('core/wiki.mjs');
      text = wiki?.getCompactIndex ? clip(wiki.getCompactIndex(v.dir, share), share) : indexText(v, share);
    } catch { text = indexText(v, share); }
    if (!text) continue;
    const label = v.scope === 'project' ? `Project vault (${v.dir})` : `Personal vault (${v.dir})`;
    const block = `${label}\n${text}`;
    parts.push(block);
    budget -= block.length + 2;
    if (budget < 300) break;
  }
  if (!parts.length) return { hookSpecificOutput: hso };
  hso.additionalContext = clip(`${header}\n\n${parts.join('\n\n')}`, CTX_LIMIT);
  return { hookSpecificOutput: hso };
}, { budgetMs: 4500 });
