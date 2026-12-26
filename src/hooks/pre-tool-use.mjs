#!/usr/bin/env node
// PreToolUse: when a tool call touches a known domain/intent (browser, MCP,
// Bash curl, WebFetch), attach the matching playbook + gotchas as additionalContext.
// Never returns updatedInput or a permission decision: safe in auto mode.
import {
  runHook, scanVaults, scorePages, hostsIn, formatHits, readState, writeState, clip, isRecallNoise,
  seenInSession, wasSeen, recallBudget, isTranscriptTitled, TRANSCRIPT_MIN_SCORE, isAutoWritten, isSuperseded,
} from './hook-runner.mjs';

function gotchasOf(body, max = 3) {
  const m = /^#{1,4}\s*(?:Gotchas?|Pitfalls?|Warnings?)[^\n]*\n([\s\S]*?)(?=^#{1,4}\s|$(?![\s\S]))/im.exec(body || '');
  if (!m) return [];
  return m[1].split('\n').map((l) => l.trim()).filter((l) => /^([-*]|\d+[.)])\s+/.test(l)).slice(0, max).map((l) => clip(l, 180));
}

await runHook('pre-tool-use', async (input) => {
  const tool = String(input.tool_name || '');
  if (!tool) return;
  // Score what the call does, not the agent's own prose about it (a Bash `description` that says
  // "artifact" must not pull in the artifacts playbook).
  let hay = '';
  try {
    const ti = input.tool_input && typeof input.tool_input === 'object' && !Array.isArray(input.tool_input) ? { ...input.tool_input } : (input.tool_input ?? {});
    if (ti && typeof ti === 'object') delete ti.description;
    hay = JSON.stringify(ti);
  } catch { hay = ''; }
  hay = hay.slice(0, 6000);
  const hosts = hostsIn(hay);
  // Same bar as prompt recall: verified/active notes only. Notes OneContext wrote from the repo (snapshot, module
  // overviews) are orientation: a command that names src/cli does not need an outline of src/cli attached.
  const pages = scanVaults(input.cwd || process.cwd(), { types: ['playbooks', 'knowledge'] })
    .filter((p) => !isRecallNoise(p) && ['verified', 'active'].includes(p.status) && !isAutoWritten(p) && !isSuperseded(p));
  if (!pages.length) return;

  const text = `${hay} ${tool.replace(/^mcp__/, '').replace(/__/g, ' ').replace(/_/g, ' ')}`;
  const hits = scorePages(pages, { text, domains: hosts, tool })
    .filter((p) => p.score >= (isTranscriptTitled(p) ? TRANSCRIPT_MIN_SCORE : 6)).slice(0, 2);
  if (!hits.length) return;

  const state = readState(input.session_id);
  const seen = seenInSession(state);
  const fresh = hits.filter((h) => !wasSeen(seen, h));
  // Remember the best playbook per host so a later failure can be attributed to exactly one page.
  const domainMap = { ...(state.domainMap || {}), ...Object.fromEntries(hosts.map((h) => [h, hits[0].id])) };
  if (!fresh.length) { writeState(input.session_id, { ...state, domainMap }); return; }

  const spent = Number(state.recallChars) || 0;
  const withSteps = spent < recallBudget();
  let ctx = formatHits(fresh, {
    header: 'OneContext note on file for this action (secrets redacted):', maxChars: 1700, stepMax: 5, withSteps,
  });
  const gotchas = withSteps ? fresh.flatMap((h) => gotchasOf(h.body)) : [];
  if (gotchas.length) ctx = clip(`${ctx}\n  Gotchas on file:\n${gotchas.map((g) => `    ${g}`).join('\n')}`, 2000);

  writeState(input.session_id, {
    ...state,
    recallChars: spent + ctx.length,
    pre: [...(state.pre || []), ...fresh.map((h) => h.id)].slice(-40),
    active: { ...(state.active || {}), ...Object.fromEntries(fresh.map((h) => [h.id, h.title])) },
    domainMap,
  });
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: ctx } };
}, { budgetMs: 2200 });
