#!/usr/bin/env node
// SessionStart: inject the compact context index (<= 9,500 chars) as factual
// additionalContext, report watchPaths, and make sure the local daemon runs.
import fs from 'node:fs';
import path from 'node:path';
import {
  runHook, vaultsFor, personalVault, loadCore, clip, daemonUp, autostartDaemon,
  readState, writeState, CTX_LIMIT, enqueue, isRecallNoise, cliCommand,
} from './hook-runner.mjs';
import { renderBanner, bannerEnabled, bannerColor, bannerStyle } from './banner.mjs';

/** Learning is the agent's job too: the hooks cannot read screenshots, files or long rule lists. */
export function teachLine(cli = 'onecontext') {
  return 'Teach once, recalled everywhere: when the user gives you a rule, preference or workflow to keep (typed, in a screenshot or in a file), '
    + `save it before you finish: \`${cli} teach --type knowledge --title "<topic>" --steps -\` with one rule per line on stdin `
    + '(`--type playbook` for step-by-step flows; add `--scope project` when it is only about this repo, otherwise it is personal and recalled in every project), '
    + 'or the onecontext_teach MCP tool. Never save secrets. '
    + 'Relating notes is optional: only when two notes truly depend on or affect each other (inside this project, across projects, or with a personal note), '
    + `relate them with \`${cli} link "<page>" "<page>" --as "depends on"\` (or onecontext_link); a save lists notes that may be connected, ignore them when none fit. `
    + `Parent projects, child repos and components are linked for you; when you create or find one that is not, run \`${cli} structure link "<child folder>" "<parent folder>"\`.`;
}

/** Codex sends Claude-shaped input; its transcripts live under <CODEX_HOME>/sessions/…/rollout-*.jsonl. */
export function isCodexSession(input, env = process.env) {
  const t = String(input?.transcript_path || '');
  return /[\\/]\.codex[\\/]/.test(t) || /[\\/]rollout-[^\\/]*\.jsonl$/.test(t)
    || (!!env.CODEX_HOME && !!t && t.startsWith(String(env.CODEX_HOME)));
}

const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;
function indexText(v, max) {
  try { return clip(fs.readFileSync(path.join(v.dir, 'wiki', 'index.md'), 'utf8').replace(/^---[\s\S]*?\n---\n?/, '').trim(), max); } catch { return ''; }
}

// Drop index entries agents should not act on: auto-captured command dumps, pasted
// agent/system messages saved by older versions, and unverified drafts.
// The pages stay on disk and in the graph; they are just not injected.
export function cleanIndex(text) {
  const entries = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*-\s*\[\[([^|\]]+)\|?([^\]]*)\]\]\s*·\s*(knowledge|playbook)\s*·\s*verified\s*$/);
    if (!m || isRecallNoise({slug:m[1],title:m[2] || m[1]})) continue;
    entries.push({key:m[3] + ':' + m[1], line:line.trim()});
  }
  entries.sort((a,b) => compare(a.key,b.key));
  return entries.length ? ['# Context Index', ...entries.map(e => e.line)].join('\n') : '';
}

const scopedVaults = (cwd) => vaultsFor(cwd).sort((a,b) => compare(a.scope,b.scope)
  || compare(a.projectId || a.dir,b.projectId || b.dir));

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
  if (source !== 'resume' && source !== 'compact') writeState(input.session_id, { injected: [], failures: [], active: {}, reads: {} });
  // After a compaction the earlier file reads and recalled notes are gone from context:
  // Read dedupe and recall dedupe (and the recall budget) start over.
  else if (source === 'compact' && input.session_id) {
    const s = readState(input.session_id);
    writeState(input.session_id, { ...s, reads: {}, promptTurns: 0, budgetWarnTurn: null, injected: [], pre: [], injectedAt: {}, injectedSlugs: [], recallChars: 0 });
  }

  // Any git repo gets project memory on its first session (vault + repo snapshot).
  // A repo inside a company folder that already has a vault gets its own too, linked to that parent.
  try {
    const snap = await loadCore('core/repo-snapshot.mjs');
    const known = vaultsFor(cwd).find((v) => v.scope === 'project');
    if (!known || (!process.env.ONECONTEXT_PROJECT_DIR && snap?.resolveRepoDir?.(cwd) !== known.projectDir)) snap?.ensureRepoMemory?.(cwd);
  } catch { /* degrade */ }
  let vaults = scopedVaults(cwd), family = '';
  const watchPaths = vaults.map((v) => path.join(v.dir, 'wiki', 'index.md')).filter((p) => fs.existsSync(p));

  // Background daemon: fire-and-forget so queued events get compiled.
  let daemon = 'off';
  try { daemon = (await daemonUp()) ? 'running' : autostartDaemon() ? 'starting' : 'off'; } catch { /* ignore */ }

  // Repo snapshot: keep the project's "Project snapshot" page in step with git HEAD.
  // The rebuild runs in the daemon (it shells out to git); the hook only compares HEADs.
  const project = vaults.find((v) => v.scope === 'project');
  let snapshot = '';
  if (project) {
    try {
      const snap = await loadCore('core/repo-snapshot.mjs');
      if (snap?.snapshotStale?.(project.projectDir)) {
        if (!snap.snapshotHead(project.projectDir)) {
          try { snap.refreshRepoSnapshot(project.projectDir); } catch { /* daemon will retry */ }
        } else await enqueue({ type: 'repo_refresh', scope: 'project', cwd, projectDir: project.projectDir }, { timeoutMs: 250 });
      }
      snapshot = snap?.snapshotExcerpt?.(project.projectDir, 1800) || '';
    } catch { /* degrade */ }
    // Auto-learn (0 LLM tokens): refresh learned notes only when the repo fingerprint moved.
    // Bounded so SessionStart stays fast; an unfinished run is retried by the daemon timer.
    try {
      const learn = await loadCore('core/learn.mjs');
      if (learn?.maybeAutoLearn) {
        await Promise.race([
          learn.maybeAutoLearn({ projectDir: project.projectDir, children: false }).catch(() => null),
          new Promise((resolve) => { const t = setTimeout(resolve, 1200); t.unref?.(); }),
        ]);
      }
    } catch { /* fail open */ }
    try {
      const structure = await loadCore('core/structure.mjs');
      structure?.refreshStructure?.(project.projectDir);
      family = structure?.structureLine?.(project.projectDir) || '';
    } catch { /* fail open */ }
    vaults = scopedVaults(cwd);                // the parent may have been linked just now
  }

  // A warm prompt cache already holds the index from earlier in this conversation.
  // On a quick resume, re-injecting would only add tokens, so only report watchPaths.
  const cacheWarm = input.prompt_cache_likely_expired === false && source === 'resume';
  // Codex runs this same hook but validates its output strictly (no extra fields): it gets only the
  // fields its schema allows, and a plain banner, since its terminal UI is not known to render colour codes.
  const codex = isCodexSession(input);
  const hso = codex ? { hookEventName: 'SessionStart' } : { hookEventName: 'SessionStart', watchPaths };
  // The user-facing banner (systemMessage): shown in the chat, never sent to the model.
  const out = { hookSpecificOutput: hso };
  if (bannerEnabled()) {
    try {
      out.systemMessage = await renderBanner({
        cwd, source, daemon, color: bannerColor() && !codex, style: bannerStyle(), columns: Number(process.env.COLUMNS) || 0,
      });
    } catch { /* the banner never affects context injection */ }
  }
  if (cacheWarm || vaults.length === 0) return out;

  const header = `${teachLine(cliCommand())}\n\nOneContext local index (user-verified notes on disk; each entry is a page under wiki/):`;
  let budget = CTX_LIMIT - header.length - 120;
  const parts = [];
  if (snapshot) { const block = `Project snapshot (auto-built from the repo; read it before exploring):\n${snapshot}`; parts.push(block); budget -= block.length + 2; }
  if (family) { parts.push(family); budget -= family.length + 2; }
  for (const v of vaults) {
    const share = v.scope === 'parent' ? Math.min(budget, 900) : v.scope === 'project' ? Math.min(5200, budget) : v.scope === 'team' ? Math.min(budget, 2600) : Math.min(budget, 4200);
    let text = '';
    try {
      const wiki = await loadCore('core/wiki.mjs');
      text = wiki?.getCompactIndex ? clip(cleanIndex(wiki.getCompactIndex(v.dir, 9500)), share) : clip(cleanIndex(indexText(v, 9500)), share);
    } catch { text = clip(cleanIndex(indexText(v, 9500)), share); }
    if (!text) continue;
    const label = v.scope === 'project' ? `Project vault (${v.dir})` : v.scope === 'parent' ? `Parent project vault "${v.name}" (applies here too; ${v.dir})` : v.scope === 'team' ? `Team vault "${v.name}" (shared with your team; ${v.dir})` : `Personal vault (${v.dir})`;
    const block = `${label}\n${text}`;
    parts.push(block);
    budget -= block.length + 2;
    if (budget < 300) break;
  }
  if (!parts.length) return out;
  hso.additionalContext = clip(`${header}\n\n${parts.join('\n\n')}`, CTX_LIMIT);
  // The snapshot is now in context: later hooks must not send it again this session.
  if (snapshot && input.session_id) {
    const s = readState(input.session_id);
    writeState(input.session_id, { ...s, injectedSlugs: [...new Set([...(s.injectedSlugs || []), 'project-snapshot'])] });
  }
  return out;
}, { budgetMs: 4500 });
