#!/usr/bin/env node
// SessionEnd: enqueue session_complete within the 1.5s SessionEnd budget.
import { runHook, enqueue, findProjectDir, readState, sessionTitle } from './hook-runner.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { memHome } from './hook-runner.mjs';

await runHook('session-end', async (input) => {
  // Name what the session saves after what it was about, never after its id.
  const state = readState(input.session_id);
  await enqueue({
    type: 'session_complete', sessionId: input.session_id || null, cwd: input.cwd, projectDir: findProjectDir(input.cwd),
    reason: input.reason || null, sessionTitle: sessionTitle(input.transcript_path) || null, topic: state.topic || null,
  }, { timeoutMs: 250 });
  try { fs.rmSync(path.join(memHome(), 'sessions', `${String(input.session_id || '').replace(/[^a-zA-Z0-9_-]/g, '')}.json`), { force: true }); } catch { /* ignore */ }
}, { budgetMs: 1200 });
