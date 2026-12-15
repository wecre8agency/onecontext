#!/usr/bin/env node
// UserPromptSubmit: (1) recall matching playbooks/knowledge as factual,
// cache-safe additionalContext; (2) a deterministic Brain brief (intent, gaps, micro-skill, verify cue);
// (3) detect user teaching and enqueue it async.
import {
  runHook, daemonRequest, searchKnowledge, formatHits, hostsIn, enqueue, redact, loadCore, readState, writeState, clip, findProjectDir, topicFrom,
} from './hook-runner.mjs';

const TEACH_RES = [
  /\bfrom now on\b/i, /\bnext time\b/i, /\balways\b[^.\n]{3,}/i, /\bnever\b[^.\n]{3,}/i,
  /\bremember (?:how|that|to)\b/i, /\bthe (?:flow|process|way|steps?) (?:is|are|to)\b/i,
  /\bdon'?t (?:click|use|open|press)\b[^.\n]*\b(?:instead|rather)\b/i, /\binstead of\b[^.\n]{3,}/i,
  /\bwhen (?:getting|fetching|you need|logging in|signing in|asked for)\b[^.\n]*\b(?:otp|code|login|password|2fa)\b/i,
  /\bhere'?s how\b/i, /\bgo to\b[^.\n]*\bthen\b/i,
];
// "How many tokens did OneContext save / spend?" -> attach the live meter so the answer uses real numbers.
const SAVINGS_RE = /\btokens?\b[^.?!\n]{0,60}\b(sav(?:e|ed|es|ing|ings)|spent|spend|used|meter|cost)\b|\b(sav(?:ed|ings)|meter|spen[dt]|used)\b[^.?!\n]{0,60}\btokens?\b/i;
const STRICT_RE = /\b(from now on|next time|remember (?:how to|that|to)|the (?:flow|process) is|always|never)\b/i;
const PASTED_RE = /<(?:cross-session-message|system-reminder|task-notification|command-name|local-command|pasted_content|onecontext_brief)\b|^\s*\[(?:Orca|SYSTEM|Cross-session)/i;
function localTeaching(prompt) {
  if (prompt.length > 1500 || PASTED_RE.test(prompt)) return false; // pasted agent/system text is not a teaching
  const hit = TEACH_RES.some((re) => re.test(prompt));
  return hit && prompt.trim().length >= 24;
}

await runHook('user-prompt-submit', async (input, ctx) => {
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

  // ---- brain brief: deterministic, advisory, never blocks (lazy-loaded; skipped for teaching prompts)
  let brief = null;
  if (!isTeaching && ctx && ctx.left() > 600 && process.env.ONECONTEXT_BRAIN !== '0') {
    try {
      const brain = await loadCore('core/brain.mjs');
      if (brain?.buildBrief) {
        brief = brain.buildBrief({
          prompt, cwd, sessionId: input.session_id || null, state,
          deadlineMs: Math.max(5, Math.min(90, ctx.left() - 500)),
        });
      }
    } catch { brief = null; }
  }

  // What this session is about (first real prompt), used to name what it saves.
  const topic = !state.topic && !isTeaching ? topicFrom(prompt) : '';
  if (fresh.length || brief || topic) {
    writeState(input.session_id, {
      ...state,
      ...(topic ? { topic } : {}),
      ...(fresh.length ? {
        injected: [...new Set([...injected, ...fresh.map((h) => h.id)])].slice(-40),
        active: { ...(state.active || {}), ...Object.fromEntries(fresh.map((h) => [h.id, h.title])) },
      } : {}),
      ...(brief ? { lastIntent: brief.intent, briefedRepoHash: brief.repoHash } : {}),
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

  // ---- token meter on request (real recorded numbers, never estimated here)
  let meter = '';
  if (SAVINGS_RE.test(prompt) && !PASTED_RE.test(prompt)) {
    const range = /\btoday\b/i.test(prompt) ? 'today' : /\b(week|7 ?days?)\b/i.test(prompt) ? '7d' : /\b(month|30 ?days?)\b/i.test(prompt) ? '30d' : 'all';
    const r = await daemonRequest('GET', `/api/savings?range=${range}`, undefined, 400);
    if (r?.status === 200 && r.json?.text) meter = `${r.json.text}\n(Live from the local OneContext meter; also in the graph UI nav bar and \`onecontext savings\`.)`;
  }

  // The deterministic brief goes first so the variable recall text never shifts it.
  const context = [brief?.text, additionalContext, meter].filter(Boolean).join('\n\n');
  if (!context) return;
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } };
}, { budgetMs: 3200 });
