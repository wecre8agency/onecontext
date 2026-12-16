#!/usr/bin/env node
// Cursor's prompt hook gates submission. The project rule and MCP provide notes
// to the model. Keep only matching page IDs for subsequent local trace attribution.
import { runHook, promptRecall, enqueue, readState, writeState, findProjectDir } from './hook-runner.mjs';

const event = process.argv[process.argv.indexOf('--event') + 1];
const allow = { continue:true };
await runHook('cursor-hook', async input => {
  const cwd = [input.cwd, input.workspace_roots?.[0]].find(v => typeof v === 'string' && v) || process.cwd();
  const sessionId = input.conversation_id || input.session_id || null;
  if (event === 'beforeSubmitPrompt' && typeof input.prompt === 'string' && input.prompt.trim()) {
    const hits = await promptRecall(input.prompt, cwd);
    if (sessionId) writeState(sessionId, {...readState(sessionId), cursorPages:hits.map(h => h.id)});
  } else if (event === 'afterShellExecution' && typeof input.command === 'string' && input.command.trim()) {
    const code = input.exit_code ?? input.exitCode;
    await enqueue({
      type:'trace_step', tool:'Shell', sessionId, cwd, projectDir:findProjectDir(cwd),
      input:{command:input.command}, pageIds:sessionId ? readState(sessionId).cursorPages || [] : [],
      ...(code == null ? {} : {ok:Number(code) === 0}),
    });
  }
  return allow;
}, { budgetMs:1500, fallback:allow });
