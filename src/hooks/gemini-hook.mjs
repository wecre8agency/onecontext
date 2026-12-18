#!/usr/bin/env node
// Gemini CLI hook adapter (SessionStart + BeforeAgent). Gemini CLI sends JSON on stdin and reads
// { hookSpecificOutput: { hookEventName, additionalContext } } from stdout. Each event delegates to the
// Claude Code hook that already does the work (same cache-safe vault index, same recall), so behaviour
// stays identical across harnesses. Never blocks or denies anything: off, invalid input or any error
// prints {} and exits 0. AfterTool is deliberately not handled.
import path from 'node:path';
import { spawn } from 'node:child_process';
import { runHook, HERE } from './hook-runner.mjs';

const NONE = {};

function childContext(script, payload, timeoutMs) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    let child;
    let timer;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child?.kill('SIGKILL'); } catch { /* already gone */ }
      let text = '';
      try { text = JSON.parse(out)?.hookSpecificOutput?.additionalContext || ''; } catch { text = ''; }
      resolve(typeof text === 'string' ? text : '');
    };
    try {
      child = spawn(process.execPath, [path.join(HERE, script)], {
        stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ONECONTEXT_METER: '0' },
      });
    } catch { resolve(''); return; }
    timer = setTimeout(finish, timeoutMs);
    child.stdout.on('data', (c) => { out += c; });
    child.on('error', finish);
    child.on('close', finish);
    try { child.stdin.end(JSON.stringify(payload)); } catch { finish(); }
  });
}

export function geminiPrompt(input) {
  for (const k of ['prompt', 'user_prompt', 'input']) if (typeof input?.[k] === 'string' && input[k].trim()) return input[k];
  return '';
}

const wrap = (hookEventName, additionalContext) => (additionalContext ? { hookSpecificOutput: { hookEventName, additionalContext } } : NONE);

await runHook('gemini-hook', async (input, ctx) => {
  const event = String(input.hook_event_name || input.hookEventName || '');
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const sessionId = String(input.session_id || input.sessionId || 'gemini-default');
  const budget = (reserve) => Math.max(300, ctx.left() - reserve);
  if (event === 'SessionStart') {
    const text = await childContext('session-start.mjs', { session_id: sessionId, cwd, source: 'startup', hook_event_name: 'SessionStart' }, budget(400));
    return wrap('SessionStart', text);
  }
  if (event === 'BeforeAgent') {
    const prompt = geminiPrompt(input);
    if (!prompt) return NONE;
    const text = await childContext('user-prompt-submit.mjs', { session_id: sessionId, cwd, prompt, hook_event_name: 'UserPromptSubmit' }, budget(500));
    return wrap('BeforeAgent', text);
  }
  return NONE;
}, { budgetMs: 3800, fallback: NONE });
