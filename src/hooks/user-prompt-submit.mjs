#!/usr/bin/env node
// UserPromptSubmit: (1) recall matching playbooks/knowledge as factual,
// cache-safe additionalContext; (2) a deterministic Brain brief (intent, gaps, micro-skill, verify cue);
// (3) detect user teaching: save a one-line rule async, or ask the agent to save rules the
// hook cannot read (screenshots, files, long lists).
import fs from 'node:fs';
import {
  runHook, daemonRequest, promptRecall, formatHits, hostsIn, enqueue, redact, loadCore, readState, writeState, clip, findProjectDir, topicFrom, cliCommand,
  userText, tooShortToRecall, foldLinked, seenInSession, wasSeen, recallBudget, REINJECT_AFTER_TURNS,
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

// ---- session bloat watchdog: per-turn context from the transcript tail (read-only, silent on any error)
export const BUDGET_ALERT_TOKENS = 100000;
export const BUDGET_ALERT_EVERY = 12;
/** Latest assistant usage (input + cache read + cache creation) from the last bytes of a Claude JSONL transcript. */
export function lastContextTokens(transcriptPath) {
  if (!transcriptPath) return 0;
  let fd = null;
  try {
    fd = fs.openSync(transcriptPath, 'r');
    const total = fs.fstatSync(fd).size;
    for (const want of [16 * 1024, 128 * 1024]) {
      const len = Math.min(total, want);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, total - len);
      const text = buf.toString('utf8');
      let at = text.lastIndexOf('"usage":');
      while (at >= 0) {
        const chunk = text.slice(at, at + 700);
        const num = (k) => Number((new RegExp('"' + k + '":(\\d+)').exec(chunk) || [])[1] || 0);
        const tokens = num('input_tokens') + num('cache_read_input_tokens') + num('cache_creation_input_tokens');
        if (tokens > 0) return tokens;
        at = text.lastIndexOf('"usage":', at - 1);
      }
      if (len >= total) break;
    }
  } catch { /* silent */ } finally { if (fd !== null) try { fs.closeSync(fd); } catch { /* ignore */ } }
  return 0;
}
/** One line, at most 180 chars, only at or above 100k tokens per turn and at most once per 12 turns. */
export function budgetAlert(state, turns, transcriptPath) {
  if (turns % 5 !== 0 && turns < 25) return null;
  if (state.budgetWarnTurn != null && turns - state.budgetWarnTurn < BUDGET_ALERT_EVERY && turns >= state.budgetWarnTurn) return null;
  const tokens = lastContextTokens(transcriptPath);
  if (tokens < BUDGET_ALERT_TOKENS) return null;
  return clip(`[OneContext budget alert: this session is ~${Math.round(tokens / 1000)}k tokens/turn. Suggest /compact or a fresh session handoff after this step to cut per-turn cost ~60-80%.]`, 180);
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

  // ---- recall: only on the user's own words (task notifications and system reminders are machine text)
  const hosts = hostsIn(prompt);
  const said = userText(prompt);
  const machineOnly = !said;
  const state = readState(input.session_id);
  const promptTurns = (Number(state.promptTurns) || 0) + 1;
  const hits = machineOnly || tooShortToRecall(said) ? [] : foldLinked(await promptRecall(said, cwd));
  const seen = seenInSession(state);
  const injectedAt = state.injectedAt || {};
  // Each note goes in once per session. If it matches again, a one-line pointer stands in for its
  // steps, unless it was sent long ago (REINJECT_AFTER_TURNS prompts) and may be out of focus.
  const stale = (h) => promptTurns - (Number(injectedAt[h.id]) || 0) >= REINJECT_AFTER_TURNS;
  const fresh = hits.filter((h) => !wasSeen(seen, h) || (injectedAt[h.id] != null && stale(h)));
  const reminders = hits.length && wasSeen(seen, hits[0]) && !fresh.includes(hits[0]) ? [hits[0]] : [];
  // Past the session budget, recall sends index lines (title + file) instead of steps.
  const spent = Number(state.recallChars) || 0;
  const additionalContext = formatHits(fresh, {
    header: 'OneContext local notes matching this request (taught by the user earlier; secrets are redacted):',
    maxChars: 2600, stepMax: 6, withSteps: spent < recallBudget(), reminders,
  });

  // ---- brain brief: deterministic, advisory, never blocks (lazy-loaded; skipped for teaching prompts)
  let brief = null;
  if (!isTeaching && !machineOnly && ctx && ctx.left() > 600 && process.env.ONECONTEXT_BRAIN !== '0') {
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
  let alert = null;
  try { alert = budgetAlert(state, promptTurns, input.transcript_path); } catch { alert = null; }
  if (fresh.length) { try { (await loadCore('core/note-usage.mjs'))?.markRecalled(fresh.map((h) => h.id)); } catch { /* counts only */ } }
  if (input.session_id || fresh.length || brief || topic) {
    writeState(input.session_id, {
      ...state,
      promptTurns,
      ...(alert ? { budgetWarnTurn: promptTurns } : {}),
      ...(topic ? { topic } : {}),
      ...(fresh.length ? {
        injected: [...new Set([...(state.injected || []), ...fresh.map((h) => h.id)])].slice(-40),
        injectedAt: Object.fromEntries(Object.entries({ ...injectedAt, ...Object.fromEntries(fresh.map((h) => [h.id, promptTurns])) }).slice(-40)),
        recallChars: spent + additionalContext.length,
        active: { ...(state.active || {}), ...Object.fromEntries(fresh.map((h) => [h.id, h.title])) },
        pendingUse: [...(state.pendingUse || []).filter((x) => !fresh.some((h) => h.id === x.id)), ...fresh.map((h) => ({ id: h.id, filePath: h.filePath, slug: h.slug, domains: h.domains, tools: h.tools, anchors: h.anchors }))].slice(-12),
      } : {}),
      ...(brief ? { lastIntent: brief.intent, briefedRepoHash: brief.repoHash } : {}),
    });
  }

  // ---- teaching: a one-line rule is saved async (redacted inside enqueue; never blocks the answer).
  // Rules the hook cannot read or structure are handed to the agent, which sees them.
  let teachNote = '';
  // ---- correction: "no, not like that" about a note recalled here updates THAT note, not a new one.
  let correction = null;
  if (said && !machineOnly) {
    try {
      const q = await loadCore('core/note-quality.mjs');
      if (q?.looksLikeCorrection?.(said)) correction = q.correctionTarget({ hits, active: state.active || {}, injectedAt, promptTurns });
    } catch { correction = null; }
  }
  if (correction) {
    teachNote = `OneContext: this sounds like a correction to the note "${correction.title}"${correction.filePath ? ` (${correction.filePath})` : ''}. If the note is what led you wrong, rewrite it so the wrong step is replaced, not kept beside the fix: onecontext_teach with into "${correction.slug}" and the corrected steps (CLI: onecontext teach --into ${correction.slug} ...). Do not save a separate note.`;
  } else if (isTeaching && mode === 'auto') {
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
  const context = [brief?.text, additionalContext, meter, teachNote, alert].filter(Boolean).join('\n\n');
  if (!context) return;
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } };
}, { budgetMs: 3200 });
