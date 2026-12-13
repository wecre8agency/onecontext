#!/usr/bin/env node
// PostToolUseFailure: flag drifted playbooks and remember the failure so a later
// success of the same tool/domain is recorded as a self-healing tool_recovery.
import { runHook, enqueue, redact, readState, writeState, hostsIn, clip } from './hook-runner.mjs';

await runHook('post-tool-failure', async (input) => {
  const tool = String(input.tool_name || '');
  let inputText = '';
  try { inputText = JSON.stringify(input.tool_input ?? {}); } catch { /* ignore */ }
  const hosts = hostsIn(inputText);
  const state = readState(input.session_id);
  const domainMap = state.domainMap || {};
  // The compiler marks a playbook drifted only when attribution is unambiguous, so send the single best page.
  const pageIds = [...new Set(hosts.map((h) => domainMap[h]).filter(Boolean))].slice(0, 1);

  const err = (await redact(clip(String(input.error || input.tool_response || ''), 600))).text;
  const stepText = (await redact(clip(inputText, 700))).text;
  const failures = [...(state.failures || []), { tool, hosts, pageIds, input: stepText, ts: Date.now() }].slice(-8);
  writeState(input.session_id, { ...state, failures });

  await enqueue({
    type: 'tool_failure', sessionId: input.session_id || null, cwd: input.cwd, tool, hosts, pageIds,
    input: stepText, error: err, isInterrupt: !!input.is_interrupt, toolUseId: input.tool_use_id || null,
  });
}, { budgetMs: 2200 });
