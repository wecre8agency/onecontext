#!/usr/bin/env node
// SessionEnd: enqueue session_complete within the 1.5s SessionEnd budget.
import { runHook, enqueue, findProjectDir } from './hook-runner.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { memHome } from './hook-runner.mjs';

await runHook('session-end', async (input) => {
  await enqueue({
    type: 'session_complete', sessionId: input.session_id || null, cwd: input.cwd, projectDir: findProjectDir(input.cwd),
    reason: input.reason || null,
  }, { timeoutMs: 250 });
  try { fs.rmSync(path.join(memHome(), 'sessions', `${String(input.session_id || '').replace(/[^a-zA-Z0-9_-]/g, '')}.json`), { force: true }); } catch { /* ignore */ }
}, { budgetMs: 1200 });
