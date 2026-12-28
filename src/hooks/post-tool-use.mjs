#!/usr/bin/env node
// PostToolUse: Token Firewall (updatedToolOutput ONLY when modified, exact tool
// output schema preserved) + redacted trace_step / tool_recovery enqueue.
import path from 'node:path';
import {
  runHook, loadCore, enqueue, redact, readState, writeState, vaultsFor, hostsIn, clip, personalVault,
} from './hook-runner.mjs';

function sizeOf(v) {
  try { return Buffer.byteLength(typeof v === 'string' ? v : JSON.stringify(v ?? '')); } catch { return 0; }
}

await runHook('post-tool-use', async (input) => {
  const tool = String(input.tool_name || '');
  const cwd = input.cwd || process.cwd();
  const response = input.tool_response;
  const result = {};

  // ---- Token Firewall
  if (sizeOf(response) >= 512) {
    try {
      const fw = await loadCore('core/firewall.mjs');
      if (fw?.filterToolOutput) {
        const vaults = vaultsFor(cwd);
        const vaultDir = (vaults[0] || { dir: personalVault() }).dir;
        // Read dedupe needs this session's read fingerprints (cleared on compaction / new session).
        const isRead = tool.toLowerCase() === 'read' && !!input.session_id;
        const readCtx = isRead ? readState(input.session_id) : null;
        const reads = isRead ? { ...(readCtx.reads || {}) } : null;
        const r = await fw.filterToolOutput({
          toolName: tool, toolInput: input.tool_input, toolResponse: response, vaultDir, cwd,
          sessionId: input.session_id || null, reads, turn: readCtx?.promptTurns || 0, agentId: input.agent_id || null,
        });
        if (isRead && r?.readsChanged && r.readKey) {
          // Merge only this key into the freshest state so parallel tool hooks do not drop each other's entries.
          const latest = readState(input.session_id);
          const merged = { ...(latest.reads || {}), [r.readKey]: reads[r.readKey] };
          const keys = Object.keys(merged);
          if (keys.length > 300) keys.sort((a, b) => (merged[a].turn || 0) - (merged[b].turn || 0)).slice(0, keys.length - 300).forEach((k) => delete merged[k]);
          writeState(input.session_id, { ...latest, reads: merged });
        }
        if (r?.modified && r.updatedToolOutput !== undefined) {
          result.hookSpecificOutput = { hookEventName: 'PostToolUse', updatedToolOutput: r.updatedToolOutput };
          // telemetry is recorded daemon-side from this event
          await enqueue({
            type: 'firewall', sessionId: input.session_id, tool, projectDir: vaults.find((v) => v.scope === 'project')?.projectDir || null,
            bytesIn: r.bytesBefore, bytesOut: r.bytesAfter, estTokensSaved: r.estTokensSaved, redactedCount: r.redactedCount, rawPath: r.rawPath,
            detail: { tool, ...(r.mode ? { mode: r.mode } : {}), sessionId: input.session_id || null, agentId: input.agent_id || null }, // whose context it is: a subagent has its own
          }, { timeoutMs: 200 });
        }
      }
    } catch { /* never block the tool result */ }
  }

  // ---- note usage: credit recalled notes this call acted on (each note once per recall)
  try {
    const st = readState(input.session_id);
    if (st.pendingUse?.length) {
      const nu = await loadCore('core/note-usage.mjs');
      const used = nu?.notesUsedBy({ tool, input: input.tool_input || {} }, st.pendingUse) || [];
      if (used.length) {
        nu.markUsed(used);
        writeState(input.session_id, { ...readState(input.session_id), pendingUse: st.pendingUse.filter((x) => !used.includes(x.id)) });
      }
    }
  } catch { /* counts only */ }

  // ---- fold re-read meter: the agent opened a raw log the firewall saved, i.e. the fold cost it a re-read.
  try {
    const ti = input.tool_input || {};
    const target = String(ti.file_path || ti.path || ti.command || '');
    if (/[\\/]\.onecontext[\\/]raw[\\/]runs[\\/][^\s'"]+\.log/.test(target)) {
      await enqueue({ type: 'fold_reread', sessionId: input.session_id, tool, projectDir: null, detail: { tool } }, { timeoutMs: 200 });
    }
  } catch { /* meter only */ }

  // ---- trace / recovery
  const state = readState(input.session_id);
  let inputText = '';
  try { inputText = JSON.stringify(input.tool_input ?? {}); } catch { /* ignore */ }
  const hosts = hostsIn(inputText);
  const failures = state.failures || [];
  const idx = failures.findIndex((f) => f.tool === tool && (!f.hosts?.length || f.hosts.some((h) => hosts.includes(h))));
  const interrupted = !!(response && typeof response === 'object' && response.interrupted);

  const stepText = (await redact(clip(inputText, 700))).text;
  const outText = (await redact(clip(typeof response === 'string' ? response : JSON.stringify(response ?? ''), 400))).text;
  const base = {
    sessionId: input.session_id || null, cwd, tool, toolUseId: input.tool_use_id || null, hosts,
    pageIds: Object.keys(state.active || {}),
  };
  await enqueue({ type: 'trace_step', ...base, input: stepText, outputPreview: outText, ok: !interrupted });

  if (idx >= 0 && !interrupted) {
    const failed = failures[idx];
    failures.splice(idx, 1);
    writeState(input.session_id, { ...state, failures });
    await enqueue({
      type: 'tool_recovery', ...base, pageIds: failed.pageIds?.length ? failed.pageIds : base.pageIds,
      failedInput: failed.input, input: stepText, outputPreview: outText,
    });
  }

  if (!result.hookSpecificOutput) return;
  return result;
}, { budgetMs: 3200 });
