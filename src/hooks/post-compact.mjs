#!/usr/bin/env node
// PostCompact: fast, non-blocking enqueue of the (redacted) compact summary so the
// compiler can distill decisions into wiki/knowledge/.
import { runHook, enqueue, clip, findProjectDir, readState, writeState, sessionTitle } from './hook-runner.mjs';

await runHook('post-compact', async (input) => {
  // Compaction removed earlier file reads from the model's context: Read dedupe must start over,
  // and the per-turn budget watchdog restarts its count.
  if (input.session_id) {
    const s = readState(input.session_id);
    writeState(input.session_id, { ...s, reads: {}, promptTurns: 0, budgetWarnTurn: null });
  }
  const summary = input.compact_summary || input.summary || input.custom_instructions || '';
  await enqueue({
    type: 'post_compact', sessionId: input.session_id || null, cwd: input.cwd, projectDir: findProjectDir(input.cwd),
    trigger: input.trigger || null, sessionTitle: sessionTitle(input.transcript_path) || null, topic: readState(input.session_id).topic || null, compact_summary: clip(summary, 12000), compactSummary: clip(summary, 12000),
  }, { timeoutMs: 300 });
}, { budgetMs: 1800 });
