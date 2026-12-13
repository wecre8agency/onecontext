#!/usr/bin/env node
// UserPromptSubmit: (1) recall matching playbooks/knowledge as factual,
// cache-safe additionalContext; (2) detect user teaching and enqueue it async.
import {
  runHook, searchKnowledge, formatHits, hostsIn, enqueue, redact, loadCore, readState, writeState, clip, findProjectDir,
} from './hook-runner.mjs';

const TEACH_RES = [
  /\bfrom now on\b/i, /\bnext time\b/i, /\balways\b[^.\n]{3,}/i, /\bnever\b[^.\n]{3,}/i,
  /\bremember (?:how|that|to)\b/i, /\bthe (?:flow|process|way|steps?) (?:is|are|to)\b/i,
  /\bdon'?t (?:click|use|open|press)\b[^.\n]*\b(?:instead|rather)\b/i, /\binstead of\b[^.\n]{3,}/i,
  /\bwhen (?:getting|fetching|you need|logging in|signing in|asked for)\b[^.\n]*\b(?:otp|code|login|password|2fa)\b/i,
  /\bhere'?s how\b/i, /\bgo to\b[^.\n]*\bthen\b/i,
];
const STRICT_RE = /\b(from now on|next time|remember (?:how to|that|to)|the (?:flow|process) is|always|never)\b/i;
function localTeaching(prompt) {
  const hit = TEACH_RES.some((re) => re.test(prompt));
  return hit && prompt.trim().length >= 24;
}

await runHook('user-prompt-submit', async (input) => {
  const prompt = String(input.prompt || '');
  const cwd = input.cwd || process.cwd();
  if (!prompt.trim() || prompt.trim().startsWith('/')) return;

  // ---- teaching detection: broad local gate first, then the compiler's stricter
  // detector (only loaded when the gate hits, so ordinary prompts stay fast).
  let signal = null;
  let isTeaching = false;
  if (localTeaching(prompt)) {
    try {
      const compiler = await loadCore('core/compiler.mjs');
      if (compiler?.detectTeachingSignal) { signal = compiler.detectTeachingSignal(prompt); isTeaching = !!signal.isTeaching; }
      else isTeaching = STRICT_RE.test(prompt);
    } catch { isTeaching = STRICT_RE.test(prompt); }
  }

  // ---- recall
  const hosts = hostsIn(prompt);
  const hits = await searchKnowledge({ text: prompt, domains: hosts, cwd, limit: 3 });
  const state = readState(input.session_id);
  const injected = new Set(state.injected || []);
  // Deterministic: same prompt -> same text. Skip pages already injected this session
  // unless they are the top hit (so repeated asks are still answered, cache-stably).
  const fresh = hits.filter((h, i) => i === 0 || !injected.has(h.id));
  const additionalContext = formatHits(fresh, {
    header: 'OneContext local notes matching this request (taught by the user earlier; secrets are redacted):',
    maxChars: 2600, stepMax: 6,
  });
  if (fresh.length) {
    writeState(input.session_id, {
      ...state,
      injected: [...new Set([...injected, ...fresh.map((h) => h.id)])].slice(-40),
      active: { ...(state.active || {}), ...Object.fromEntries(fresh.map((h) => [h.id, h.title])) },
    });
  }

  // ---- async enqueue of teaching (redacted inside enqueue; never blocks the answer)
  if (isTeaching) {
    const red = await redact(clip(prompt, 4000));
    const projectDir = findProjectDir(cwd);
    await enqueue({
      type: 'user_teaching',
      sessionId: input.session_id || null,
      cwd, projectDir,
      scope: 'personal',
      text: red.text, prompt: red.text,
      signal: signal ? { confidence: signal.confidence, extractedRule: signal.extractedRule, suspectedDomains: signal.suspectedDomains, suggestedTitle: signal.suggestedTitle } : null,
      domains: signal?.suspectedDomains?.length ? signal.suspectedDomains : hosts,
    });
  }

  if (!additionalContext) return;
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } };
}, { budgetMs: 3200 });
