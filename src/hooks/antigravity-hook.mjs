#!/usr/bin/env node
// Antigravity native hooks (App, CLI, IDE and ACP clients; ~/.gemini/config/hooks.json).
// One script serves SessionStart, PreInvocation, PostToolUse and Stop:
//   SessionStart  -> the same cache-safe vault index as Claude's session-start hook, as injectSteps.
//   PreInvocation -> recall + brief once per NEW user input (it fires before every model call of a
//                    tool loop) and a session bloat watchdog read from the transcript tail.
//   PostToolUse   -> Token Firewall via { overwriteResult }: Read dedupe/diff, giant data files,
//                    shell / web / MCP output. Never touches edits, writes or planning tools.
// Contract: stdout is always a JSON object ({} when unchanged, paused or on any error); exit 0.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  runHook, loadCore, enqueue, redact, readState, writeState, vaultsFor, hostsIn, clip, personalVault, findProjectDir,
} from './hook-runner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NONE = {};
const NEVER_TOUCH = new Set(['write_file', 'edit_file', 'manage_task', 'ask_question', 'update_steps', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']);
const BINARY_EXT = /\.(?:png|jpe?g|gif|webp|bmp|ico|svg|pdf|mp4|mov|webm|mp3|wav|m4a|zip|gz|tgz|wasm|woff2?)$/i;
const MIN_BYTES = 512;
export const BLOAT_TOKENS = 100000;
const BLOAT_EVERY = 12;
const READS_CAP = 300;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const sizeOf = (s) => Buffer.byteLength(String(s ?? ''));

/** Antigravity sometimes JSON-encodes each argument value ('"\/a\/b.js"', '"12"'); accept both forms. */
function argsOf(raw) {
  let a = raw;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = {}; } }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return {};
  const out = {};
  for (const [k, v] of Object.entries(a)) {
    if (typeof v === 'string' && v.length >= 2 && /^["[{]|^-?\d+$/.test(v.trim())) {
      try { out[k] = JSON.parse(v); continue; } catch { /* keep the raw string */ }
    }
    out[k] = v;
  }
  return out;
}
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'tool';

/** Antigravity tool name -> the firewall family name OneContext already knows. */
export function firewallName(toolName, args = {}) {
  const n = String(toolName || '');
  if (n === 'run_command') return 'run_command';
  if (n === 'search_web') return 'web_search';
  if (n === 'read_url_content') return 'web_fetch';
  if (n === 'call_mcp_tool') return 'mcp__' + slug(args.ServerName) + '__' + slug(args.ToolName);
  if (n === 'read_resource') return 'mcp__resource';
  if (/^mcp_/.test(n)) return 'mcp__' + n.slice(4);
  return null;
}

/** Run a sibling Claude-format hook script and return its additionalContext (identical text, no duplication of logic). */
function childContext(script, payload, timeoutMs) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      let text = '';
      try { text = JSON.parse(out)?.hookSpecificOutput?.additionalContext || ''; } catch { text = ''; }
      resolve(typeof text === 'string' ? text : '');
    };
    let child;
    try {
      child = spawn(process.execPath, [path.join(HERE, script)], {
        stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ONECONTEXT_METER: '0' },
      });
    } catch { resolve(''); return; }
    const timer = setTimeout(finish, timeoutMs);
    child.stdout.on('data', (c) => { out += c; });
    child.on('error', finish);
    child.on('close', finish);
    try { child.stdin.end(JSON.stringify(payload)); } catch { finish(); }
  });
}

async function meter(hook, sessionId, cwd, text) {
  if (!text || process.env.ONECONTEXT_METER === '0') return;
  await enqueue({
    type: 'context_injected', sessionId, projectDir: findProjectDir(cwd),
    bytesIn: 0, bytesOut: Buffer.byteLength(text), estTokensSaved: 0,
    detail: { hook, host: 'antigravity', sessionId },
  }, { timeoutMs: 150 });
}
const steps = (texts) => ({ injectSteps: texts.map((t) => ({ systemMessage: { systemMessage: t } })) });

/** Latest per-call context size from the last ~24 KB of an Antigravity transcript. 0 when unknown. */
export function transcriptTokens(file) {
  if (typeof file !== 'string' || !file) return 0;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 24 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i];
      if (!l.includes('_tokens')) continue;
      let d; try { d = JSON.parse(l); } catch { continue; }
      const n = (Number(d.input_tokens) || 0) + (Number(d.cache_read_tokens) || 0) + (Number(d.cache_write_tokens) || 0);
      const t = n || Number(d.prompt_tokens) || 0;
      if (t > 0) return t;
    }
  } catch { /* silent */ } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ } }
  return 0;
}

/** True when the transcript gained a CHECKPOINT (compaction) step since the last scan. Incremental, read-only. */
function checkpointSince(file, state) {
  if (typeof file !== 'string' || !file) return null; // unknown
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const st = fs.fstatSync(fd);
    const prev = state.agTranscript;
    // First sight (or a replaced file): nothing to compare against, the reads map is this session's own.
    if (!prev || prev.ino !== st.ino || st.size < prev.offset) { state.agTranscript = { ino: st.ino, offset: st.size }; return false; }
    if (st.size === prev.offset) return false;
    const len = Math.min(st.size - prev.offset, 8 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    state.agTranscript = { ino: st.ino, offset: st.size };
    return /"type"\s*:\s*"CHECKPOINT"/.test(buf.toString('utf8'));
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ } }
}

// ------------------------------------------------------------------ events
async function sessionStart(input, ctx, sessionId, cwd) {
  const text = await childContext('session-start.mjs', { session_id: sessionId, cwd, source: 'startup', hook_event_name: 'SessionStart' }, Math.max(300, ctx.left() - 400));
  const state = readState(sessionId);
  writeState(sessionId, { ...state, reads: {}, lastPromptHash: '', lastAlertInv: 0, lastStepIdx: 0, agTranscript: null });
  if (!text) return NONE;
  await meter('antigravity-session-start', sessionId, cwd, text);
  return steps([text]);
}

async function preInvocation(input, ctx, sessionId, cwd) {
  const out = [];
  const prompt = typeof input.lastUserInput === 'string' ? input.lastUserInput : '';
  const hash = prompt.trim() ? sha(prompt) : '';
  let state = readState(sessionId);
  if (hash && hash !== state.lastPromptHash) {
    // Save the hash first: a sub-step firing while recall runs must not recall again.
    writeState(sessionId, { ...state, lastPromptHash: hash });
    const text = await childContext('user-prompt-submit.mjs', { session_id: sessionId, cwd, prompt, hook_event_name: 'UserPromptSubmit' }, Math.max(300, ctx.left() - 500));
    if (text) out.push(text);
    state = readState(sessionId);
    state.lastPromptHash = hash;
  }
  const inv = Number(input.invocationNum) || 0;
  if (inv > 0 && (inv % 5 === 0 || inv >= 25)) {
    const last = Number(state.lastAlertInv) || 0;
    const since = inv < last ? inv : inv - last; // a counter reset starts a new window
    if (since >= BLOAT_EVERY) {
      const tokens = transcriptTokens(input.transcriptPath);
      if (tokens >= BLOAT_TOKENS) {
        out.push(clip(`[OneContext budget alert: this conversation is ~${Math.round(tokens / 1000)}k tokens per model call. Suggest compacting or starting a fresh conversation.]`, 180));
        state.lastAlertInv = inv;
      }
    }
  }
  writeState(sessionId, state);
  if (!out.length) return NONE;
  await meter('antigravity-pre-invocation', sessionId, cwd, out.join('\n\n'));
  return steps(out);
}

async function firewallRead(input, args, resultText, sessionId, cwd, fw, vaultDir) {
  const filePath = String(args.Path || args.AbsolutePath || args.file_path || '');
  if (!filePath || BINARY_EXT.test(filePath) || sizeOf(resultText) < MIN_BYTES) return null;
  const state = readState(sessionId);
  const stepIdx = Number(input.stepIdx);
  const cp = checkpointSince(input.transcriptPath, state);
  const lastStep = Number(state.lastStepIdx) || 0;
  // Compacted context (CHECKPOINT), a rewound conversation, or no transcript and a long gap: start lossless again.
  const reset = cp === true || (Number.isFinite(stepIdx) && stepIdx < lastStep)
    || (cp === null && Number.isFinite(stepIdx) && lastStep && stepIdx - lastStep > 15);
  const reads = reset ? {} : { ...(state.reads || {}) };
  const start = Number(args.StartLine) || 0;
  const end = Number(args.EndLine) || 0;
  const limit = end ? Math.max(1, end - Math.max(1, start) + 1) : 0;
  const r = await fw.filterToolOutput({
    toolName: 'Read', toolInput: { file_path: filePath, offset: start || undefined, limit: limit || undefined },
    toolResponse: resultText, vaultDir, cwd, sessionId, reads, turn: Number(state.promptTurns) || 0,
    agentId: input.conversationId || null,
  });
  const latest = readState(sessionId);
  let merged = reset ? {} : { ...(latest.reads || {}) };
  if (r?.readsChanged && r.readKey) {
    merged[r.readKey] = reads[r.readKey];
    const keys = Object.keys(merged);
    if (keys.length > READS_CAP) keys.sort((a, b) => (merged[a].turn || 0) - (merged[b].turn || 0)).slice(0, keys.length - READS_CAP).forEach((k) => delete merged[k]);
  }
  writeState(sessionId, {
    ...latest, reads: merged, agTranscript: state.agTranscript ?? latest.agTranscript ?? null,
    ...(Number.isFinite(stepIdx) ? { lastStepIdx: stepIdx } : {}),
  });
  return r;
}

async function firewallOther(toolName, args, resultText, sessionId, cwd, fw, vaultDir) {
  const name = firewallName(toolName, args);
  if (!name || sizeOf(resultText) < MIN_BYTES) return null;
  // run_command output starts with a small header (timestamps + "Command exited with code N."): keep it verbatim.
  let header = '';
  let body = resultText;
  if (toolName === 'run_command') {
    const m = /^[\s\S]{0,800}?Command output:[^\n]*\n/.exec(resultText);
    if (m) { header = m[0]; body = resultText.slice(header.length); }
  }
  if (sizeOf(body) < MIN_BYTES) return null;
  const r = await fw.filterToolOutput({ toolName: name, toolInput: args, toolResponse: body, vaultDir, cwd, sessionId });
  if (!r?.modified || typeof r.updatedToolOutput !== 'string') return null;
  return { ...r, updatedToolOutput: header + r.updatedToolOutput };
}

async function postToolUse(input, ctx, sessionId, cwd) {
  const toolName = String(input.toolCall?.name || '');
  const args = argsOf(input.toolCall?.args);
  const resultText = typeof input.result === 'string' ? input.result : '';
  const errText = typeof input.error === 'string' ? input.error : '';
  let result = NONE;

  if (toolName && !NEVER_TOUCH.has(toolName) && !errText && resultText) {
    try {
      const fw = await loadCore('core/firewall.mjs');
      if (fw?.filterToolOutput) {
        const vaults = vaultsFor(cwd);
        const vaultDir = (vaults[0] || { dir: personalVault() }).dir;
        const r = toolName === 'read_file' || toolName === 'view_file'
          ? await firewallRead(input, args, resultText, sessionId, cwd, fw, vaultDir)
          : await firewallOther(toolName, args, resultText, sessionId, cwd, fw, vaultDir);
        if (r?.modified && r.updatedToolOutput !== undefined && r.updatedToolOutput !== null) {
          const text = typeof r.updatedToolOutput === 'string' ? r.updatedToolOutput : JSON.stringify(r.updatedToolOutput);
          result = { overwriteResult: text };
          await enqueue({
            type: 'firewall', sessionId, tool: toolName, projectDir: vaults.find((v) => v.scope === 'project')?.projectDir || null,
            bytesIn: r.bytesBefore, bytesOut: r.bytesAfter, estTokensSaved: r.estTokensSaved, redactedCount: r.redactedCount, rawPath: r.rawPath,
            detail: { tool: toolName, mode: r.mode || 'antigravity', host: 'antigravity', sessionId },
          }, { timeoutMs: 200 });
        }
      }
    } catch { result = NONE; /* never block the tool result */ }
  }

  // ---- trace / failure / recovery (redacted)
  try {
    const state = readState(sessionId);
    let inputText = '';
    try { inputText = JSON.stringify(args); } catch { /* ignore */ }
    const hosts = hostsIn(inputText);
    const stepText = (await redact(clip(inputText, 700))).text;
    const outText = (await redact(clip(errText || resultText, 400))).text;
    const base = { sessionId, cwd, tool: toolName, toolUseId: input.toolCall?.id || null, hosts, pageIds: Object.keys(state.active || {}) };
    const failures = state.failures || [];
    if (errText) {
      const domainMap = state.domainMap || {};
      const pageIds = [...new Set(hosts.map((h) => domainMap[h]).filter(Boolean))].slice(0, 1);
      writeState(sessionId, { ...state, failures: [...failures, { tool: toolName, hosts, pageIds, input: stepText, ts: Date.now() }].slice(-8) });
      await enqueue({ type: 'trace_step', ...base, input: stepText, outputPreview: outText, ok: false });
      await enqueue({ type: 'tool_failure', ...base, pageIds, input: stepText, error: (await redact(clip(errText, 600))).text, isInterrupt: false });
    } else {
      const exit = toolName === 'run_command' ? /Command exited with code (-?\d+)/.exec(resultText.slice(0, 800)) : null;
      await enqueue({ type: 'trace_step', ...base, input: stepText, outputPreview: outText, ok: !exit || Number(exit[1]) === 0 });
      const idx = failures.findIndex((f) => f.tool === toolName && (!f.hosts?.length || f.hosts.some((h) => hosts.includes(h))));
      if (idx >= 0) {
        const failed = failures[idx];
        failures.splice(idx, 1);
        writeState(sessionId, { ...readState(sessionId), failures });
        await enqueue({
          type: 'tool_recovery', ...base, pageIds: failed.pageIds?.length ? failed.pageIds : base.pageIds,
          failedInput: failed.input, input: stepText, outputPreview: outText,
        });
      }
    }
  } catch { /* tracing never affects the result */ }
  return result;
}

await runHook('antigravity-hook', async (input, ctx) => {
  const event = String(input.hookEventName || '');
  const cwd = [input.cwd, input.workspacePaths?.[0]].find((v) => typeof v === 'string' && v) || process.cwd();
  const sessionId = String(input.conversationId || input.rootConversationId || 'antigravity-default');
  if (event === 'SessionStart') return sessionStart(input, ctx, sessionId, cwd);
  if (event === 'PreInvocation') return preInvocation(input, ctx, sessionId, cwd);
  if (event === 'PostToolUse') return postToolUse(input, ctx, sessionId, cwd);
  return NONE;
}, { budgetMs: 3800, fallback: NONE });
