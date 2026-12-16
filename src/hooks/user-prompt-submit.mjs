#!/usr/bin/env node
// UserPromptSubmit: (1) recall matching playbooks/knowledge as factual,
// cache-safe additionalContext; (2) a deterministic Brain brief (intent, gaps, micro-skill, verify cue);
// (3) detect user teaching: save a one-line rule async, or ask the agent to save rules the
// hook cannot read (screenshots, files, long lists).
import {
  runHook, daemonRequest, searchKnowledge, formatHits, hostsIn, enqueue, redact, loadCore, readState, writeState, clip, findProjectDir, topicFrom, cliCommand,
} from './hook-runner.mjs';

// Explicit "keep this" phrasing (same as core/compiler TEACH_PHRASE, kept here so ordinary prompts never load core).
const KEEP_RE = /\b(?:from now on|going forward|next time|in (?:the )?future|keep (?:[\w'’]+ ){0,4}in mind|remember(?: (?:how to|that|to|this|these|those|them|it)|(?=[,:]))|(?:don['’]?t|do not|never) forget|(?:make|take) (?:a )?note|note (?:this|these|that|down)|(?:save|learn|memori[sz]e) (?:this|these|it|them|the(?:se)? (?:rules?|steps?))|follow (?:these|this|the(?:se)?|my|our) (?:rules?|guidelines?|steps?|instructions?)|(?:these|here) are (?:the |my |our )?(?:rules?|guidelines?|instructions?)|the (?:flow|process) is|(?:whenever|every time|each time) you|whenever i (?:say|ask|type|write|send)|i(?:['’]d| would)? (?:always )?prefer|my preference|stop (?:doing|using|adding|writing|asking|sending|saying|putting|making)|(?:don['’]?t|do not|never) (?:\w+ ){1,3}(?:that|this|it) again)\b/i;
const TEACH_RES = [
  KEEP_RE, /\balways\b[^.\n]{3,}/i, /\bnever\b[^.\n]{3,}/i,
  /\bthe (?:flow|process|way|steps?) (?:is|are|to)\b/i,
  /\bdon'?t (?:click|use|open|press)\b[^.\n]*\b(?:instead|rather)\b/i, /\binstead of\b[^.\n]{3,}/i,
  /\bwhen (?:getting|fetching|you need|logging in|signing in|asked for)\b[^.\n]*\b(?:otp|code|login|password|2fa)\b/i,
  /\bhere'?s how\b/i, /\bgo to\b[^.\n]*\bthen\b/i,
];
// "How many tokens did OneContext save / spend?" -> attach the live meter so the answer uses real numbers.
const SAVINGS_RE = /\btokens?\b[^.?!\n]{0,60}\b(sav(?:e|ed|es|ing|ings)|spent|spend|used|meter|cost)\b|\b(sav(?:ed|ings)|meter|spen[dt]|used)\b[^.?!\n]{0,60}\btokens?\b/i;
const STRICT_RE = /\b(from now on|going forward|next time|keep (?:[\w'’]+ ){0,4}in mind|remember (?:how to|that|to|this|these)|(?:don['’]?t|do not|never) forget|the (?:flow|process) is|whenever you|every time you|i prefer|always|never)\b/i;
const PASTED_RE = /<(?:cross-session-message|system-reminder|task-notification|command-name|local-command|pasted_content|onecontext_brief)\b|^\s*\[(?:Orca|SYSTEM|Cross-session)/i;
// The rule itself is somewhere the hook cannot read: a screenshot, a file, the message above.
const ELSEWHERE_RE = /\[(?:image|pasted|file)\b|\.(?:png|jpe?g|gif|webp|heic|pdf|docx?|csv)\b|\b(?:screen ?shots?|attached|attachments?|images?|photos?|pictures?|pdfs?)\b/i;
const POINTER_RE = /\b(?:these|those|them|following|above|below|attached|too|also)\b/i;

function localTeaching(prompt) {
  if (PASTED_RE.test(prompt) || prompt.trim().length < 12) return false; // pasted agent/system text is not a teaching
  // A long message only counts with explicit "keep this" phrasing (a long task brief that says "always" is not a rule list).
  if (prompt.length > 1500) return KEEP_RE.test(prompt);
  return TEACH_RES.some((re) => re.test(prompt));
}
/**
 * 'auto': a short rule stated in the prompt itself; the hook saves it.
 * 'agent': the rules are in a screenshot or file, behind "these", or a long/list message the hook
 * cannot title or split well; the agent (which sees the images and the context) saves them.
 */
async function teachingMode(prompt) {
  if (prompt.length > 600 || ELSEWHERE_RE.test(prompt)) return 'agent';
  if ((prompt.match(/^\s*(?:\d+[.)]|[-*•])\s+\S/gm) || []).length >= 3) return 'agent';
  let content = 1;
  try { const t = await loadCore('core/terms.mjs'); if (t?.topicTerms) content = t.topicTerms(prompt).length; } catch { /* keep auto */ }
  return content === 0 || (POINTER_RE.test(prompt) && content < 4) ? 'agent' : 'auto';
}
function saveRequest(cli) {
  return [
    'OneContext: the user is giving you rules or preferences to keep, and OneContext has NOT saved them yet (its hook reads only the typed text, not screenshots, files or earlier messages).',
    'Before you finish this reply, save every rule to OneContext, transcribing any that are in images or attachments, one rule per line:',
    `  ${cli} teach --type knowledge --title "<short topic, e.g. Cold email rules>" --steps - <<'EOF'`,
    '  <rule 1>', '  <rule 2>', '  EOF',
    '(or the onecontext_teach MCP tool; `--type playbook` for a step-by-step flow, `--scope project` for rules only for this repo). Leave out secrets.',
    `Optional, only if they truly relate to an existing note (in this project, another project or the personal vault; the save lists likely ones): ${cli} link "<new page>" "<existing page>" --as "applies to".`,
    'Then tell the user in one line that the rules are saved in OneContext. Skip this only if the message is instructions for the current task alone.',
  ].join('\n');
}

await runHook('user-prompt-submit', async (input, ctx) => {
  const prompt = String(input.prompt || '');
  const cwd = input.cwd || process.cwd();
  if (!prompt.trim() || prompt.trim().startsWith('/')) return;

  // ---- teaching detection: broad local gate first, then the compiler's stricter
  // detector (only loaded when the gate hits, so ordinary prompts stay fast).
  let signal = null;
  let isTeaching = false;
  let mode = null;
  if (localTeaching(prompt)) {
    mode = await teachingMode(prompt);
    if (mode === 'agent') isTeaching = true;
    else {
      try {
        const compiler = await loadCore('core/compiler.mjs');
        if (compiler?.detectTeachingSignal) { signal = compiler.detectTeachingSignal(prompt); isTeaching = !!signal.isTeaching; }
        else isTeaching = STRICT_RE.test(prompt);
      } catch { isTeaching = STRICT_RE.test(prompt); }
    }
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

  // ---- teaching: a one-line rule is saved async (redacted inside enqueue; never blocks the answer).
  // Rules the hook cannot read or structure are handed to the agent, which sees them.
  let teachNote = '';
  if (isTeaching && mode === 'auto') {
    const red = await redact(clip(prompt, 4000));
    const projectDir = findProjectDir(cwd);
    const queued = await enqueue({
      type: 'user_teaching',
      sessionId: input.session_id || null,
      cwd, projectDir,
      scope: 'personal',
      text: red.text, prompt: red.text,
      signal: signal ? { confidence: signal.confidence, extractedRule: signal.extractedRule, suspectedDomains: signal.suspectedDomains, suggestedTitle: signal.suggestedTitle } : null,
      domains: signal?.suspectedDomains?.length ? signal.suspectedDomains : hosts,
    });
    teachNote = queued ? 'OneContext saved this rule to local memory from the prompt text; no need to save it again.' : saveRequest(cliCommand());
  } else if (isTeaching) teachNote = saveRequest(cliCommand());

  // ---- token meter on request (real recorded numbers, never estimated here)
  let meter = '';
  if (SAVINGS_RE.test(prompt) && !PASTED_RE.test(prompt)) {
    const range = /\btoday\b/i.test(prompt) ? 'today' : /\b(week|7 ?days?)\b/i.test(prompt) ? '7d' : /\b(month|30 ?days?)\b/i.test(prompt) ? '30d' : 'all';
    const r = await daemonRequest('GET', `/api/savings?range=${range}`, undefined, 400);
    if (r?.status === 200 && r.json?.text) meter = `${r.json.text}\n(Live from the local OneContext meter; also in the graph UI nav bar and \`onecontext savings\`.)`;
  }

  // The deterministic brief goes first so the variable recall text never shifts it.
  const context = [brief?.text, additionalContext, meter, teachNote].filter(Boolean).join('\n\n');
  if (!context) return;
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } };
}, { budgetMs: 3200 });
