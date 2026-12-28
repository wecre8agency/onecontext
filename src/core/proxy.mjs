// Cache-safe local compression proxy, mounted on the 127.0.0.1 daemon at /proxy/anthropic/* and /proxy/openai/*.
// Every request is forwarded with its own headers (auth included, never logged or stored) and every response is
// piped back unbuffered, so SSE streams pass through as they arrive. Only three POST routes are inspected
// (Anthropic /v1/messages, OpenAI /v1/chat/completions and /v1/responses), and only while OneContext is ON:
//   1. tool-schema prose is compressed by a pure function of the schema, so the tools prefix is byte-stable;
//   2. stale bloat (old base64 images, huge old tool outputs) is evicted in epochs: the evicted range only moves
//      forward when enough is evictable, and every turn in between gets the exact same compacted prefix;
//   3. cache_control markers, thinking blocks, tool_use/tool_call pairing and user text are never touched.
// Inside the evicted range the proxy also folds giant old Write/Edit/patch tool inputs (the file is on disk) and
// compacts verbose old assistant replies. The range advances on cache economics: at once when the prompt cache has
// already expired (an idle gap past its TTL, so the next turn pays a full cache write anyway), otherwise only when
// the saving is large next to the prefix it re-writes. Two profiles: balanced (default) and max, picked by
// <home>/proxy.json ({"mode":"max"}), re-read by mtime on each request, or by ONECONTEXT_PROXY_MODE.
// Every compacted text keeps a path to its redacted original (proxy-originals.mjs), and outputs still in use (files
// being edited, failures not fixed yet) stay whole.
// gzip, deflate and br request bodies are decompressed (size capped) to be inspected; when compressed they go upstream as
// plain JSON with content-encoding removed. Anything unexpected (non-JSON, unknown encoding, corrupt or oversized body,
// over 50 MB, any throw) forwards the original bytes and headers untouched.
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createOriginalStore, ORIGINAL_REF } from './proxy-originals.mjs';
import { priceOf, usdSaved } from './pricing.mjs';

export const PROXY_MAX_INSPECT_BYTES = 50 * 1024 * 1024;
const DECODERS = {
  identity: null,
  gzip: zlib.gunzipSync, 'x-gzip': zlib.gunzipSync,
  deflate: zlib.inflateSync,
  br: zlib.brotliDecompressSync,
};
export const KEEP_RECENT = 8;
export const TOOL_DESC_MAX = 180;
export const PROP_DESC_MAX = 90;
export const TOOL_OUTPUT_MIN_BYTES = 4096;
export const EPOCH_MIN_TOKENS = 12000;
export const EPOCH_MIN_IMAGES = 3;
export const IMAGE_TOKENS = 1600;
export const RECORD_MIN_TOKENS = 64;
export const TTL_SWEEP_MIN_TOKENS = 2000;
export const HEREDOC_MIN_BYTES = 2048;
const MAX_CONVERSATIONS = 256;
const STATE_FILE = 'proxy-state.json', STATE_MAX_AGE_MS = 24 * 3600e3, STATE_FLUSH_MS = 1000;
export const IMAGE_PLACEHOLDER = '[OneContext proxy: earlier image evicted to save ~1,600 tokens/turn]';

// ------------------------------------------------------------------ 0. mode profiles
const TTL_5M_FREE_MS = 270000; // 4.5 min: safely past Anthropic's 5-minute ephemeral cache
const TTL_1H_FREE_MS = 3540000; // 59 min: requests that ask for the 1-hour cache
const TTL_24H_FREE_MS = 84600000; // 23.5 h: OpenAI prompt_cache_retention "24h"
// payback: a mid-burst compaction makes everything after it be written to the cache again (25 to 40 times the price of
// a cached read), so it waits until it removes at least this share of what must be re-written (see paybackFor).
export const PROFILES = Object.freeze({
  balanced: Object.freeze({ keepTail: 8, epochMinTokens: 12000, payback: 1, paybackFloor: 1, toolResultMinBytes: 4096, toolInputMinBytes: 2048, assistantMinBytes: 6000, ttlFreeMs: TTL_5M_FREE_MS }),
  max: Object.freeze({ keepTail: 6, epochMinTokens: 6000, payback: 0.6, toolResultMinBytes: 1536, toolInputMinBytes: 1024, assistantMinBytes: 2400, ttlFreeMs: TTL_5M_FREE_MS }),
});
export const DEFAULT_MODE = 'balanced';
export const PAYBACK_HORIZON = 60; // calls a compaction may count on to earn its re-write back
/**
 * How much a mid-burst compaction must remove, as a share of what it makes the cache write again, to come out ahead:
 * (write - read) / (read * calls still to come). A chat that has made n calls is expected to make about n more, so a
 * short chat waits and a long one compacts sooner. Models without a known price use the profile's fixed share.
 */
export function paybackFor(profile, { model, calls, longCache = false, sentTokens = 0 }) {
  const price = priceOf(model, sentTokens);
  if (!price || !price[1]) return profile.payback;
  const [input, read] = price, write = input * (longCache ? 2 : 1.25);
  return Math.max(profile.paybackFloor ?? 0, (write - read) / (read * Math.max(1, Math.min(calls, PAYBACK_HORIZON))));
}
export const PROXY_CONFIG_FILE = 'proxy.json';
export const isProxyMode = (m) => Object.prototype.hasOwnProperty.call(PROFILES, m);
const defaultHome = (env) => path.resolve(env.ONECONTEXT_HOME || path.join(os.homedir(), '.onecontext'));

/** Write <home>/proxy.json atomically. The daemon picks it up on the next request (mtime check). */
export function writeProxyMode(home, mode) {
  if (!isProxyMode(mode)) throw new Error(`unknown proxy mode: ${mode} (balanced, max)`);
  const file = path.join(home, PROXY_CONFIG_FILE);
  fs.mkdirSync(home, { recursive: true });
  let prev = {};
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (isObj(j)) prev = j; } catch { /* missing or broken: start clean */ }
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ ...prev, mode }, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return file;
}
/** Read the configured mode once (no cache). Env wins, then proxy.json, then balanced. */
export function readProxyMode(home, env = process.env) {
  const e = String(env.ONECONTEXT_PROXY_MODE || '').toLowerCase();
  if (isProxyMode(e)) return { mode: e, source: 'env' };
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, PROXY_CONFIG_FILE), 'utf8'));
    if (isProxyMode(j?.mode)) return { mode: j.mode, source: 'file' };
  } catch { /* missing or broken file: default */ }
  return { mode: DEFAULT_MODE, source: 'default' };
}
/** Live mode lookup: one stat per call, the file is only re-read when its mtime or size changes. */
export function createModeSource({ home, env = process.env } = {}) {
  const file = path.join(home || defaultHome(env), PROXY_CONFIG_FILE);
  let cache = { mtimeMs: -1, size: -1, mode: DEFAULT_MODE };
  return () => {
    const e = String(env.ONECONTEXT_PROXY_MODE || '').toLowerCase();
    if (isProxyMode(e)) return e;
    let s;
    try { s = fs.statSync(file); } catch { cache = { mtimeMs: -1, size: -1, mode: DEFAULT_MODE }; return DEFAULT_MODE; }
    if (s.mtimeMs !== cache.mtimeMs || s.size !== cache.size) {
      let mode = DEFAULT_MODE;
      try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (isProxyMode(j?.mode)) mode = j.mode; } catch { /* default */ }
      cache = { mtimeMs: s.mtimeMs, size: s.size, mode };
    }
    return cache.mode;
  };
}

// Built-in harness tools carry behaviour and safety rules in their descriptions (git protocol, edit rules...).
// They are left as sent unless ONECONTEXT_PROXY_SCHEMA_SCOPE=all. MCP and other tools are compressed.
const CORE_TOOLS = new Set(['bash', 'read', 'edit', 'write', 'multiedit', 'glob', 'grep', 'task', 'agent', 'todowrite', 'todoread',
  'webfetch', 'websearch', 'notebookedit', 'notebookread', 'exitplanmode', 'enterplanmode', 'skill', 'bashoutput', 'killshell', 'ls',
  'shell', 'local_shell', 'apply_patch', 'update_plan', 'exec_command', 'write_stdin', 'view_image', 'list', 'patch', 'computer',
  'text_editor', 'str_replace_editor', 'str_replace_based_edit_tool', 'web_search', 'code_execution']);
// Claude Code names its own tools in PascalCase (Artifact, Workflow, AskUserQuestion, ScheduleWakeup...) and MCP
// tools mcp__server__tool, so on the Anthropic route any PascalCase name is a harness tool and keeps its rules.
const isHarnessTool = (name, format) => {
  const n = String(name || '');
  return CORE_TOOLS.has(n.toLowerCase()) || (format === 'anthropic' && /^[A-Z][A-Za-z0-9]*$/.test(n));
};
const HOP = new Set(['host', 'content-length', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'proxy-authorization']);
const RES_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'trailer']);
const ROUTES = { anthropic: { '/v1/messages': 'anthropic' }, openai: { '/v1/chat/completions': 'chat', '/v1/responses': 'responses' } };

const bytes = (s) => Buffer.byteLength(String(s), 'utf8');
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** Upstream base for a provider (env override for tests and self-hosted gateways). */
export function upstreamFor(provider, env = process.env) {
  return provider === 'anthropic' ? env.ONECONTEXT_PROXY_ANTHROPIC_UPSTREAM || 'https://api.anthropic.com'
    : env.ONECONTEXT_PROXY_OPENAI_UPSTREAM || 'https://api.openai.com';
}

// ------------------------------------------------------------------ 1. deterministic schema compression
/** Pure: the same text always gives the same result. Short, plain descriptions are returned unchanged. */
export function compressDescription(text, max) {
  if (typeof text !== 'string') return text;
  if (text.length <= max) return text;
  let t = text.replace(/```[\s\S]*?(?:```|$)/g, ' ');
  t = t.replace(/(^|\n)\s*(?:#+\s*)?(?:examples?|usage|example usage|for example)\s*:[\s\S]*$/i, '');
  const paras = t.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  t = (paras[0] || t).replace(/^#+\s*/gm, '').replace(/^\s*[-*]\s+/gm, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
  if (!t) t = text.replace(/\s+/g, ' ').trim();
  const sentences = t.split(/(?<=[.!?])\s+/).filter(Boolean);
  let out = '';
  for (const s of sentences.slice(0, 2)) {
    const next = (out ? out + ' ' : '') + s.trim();
    if (next.length > max) break;
    out = next;
  }
  if (!out) {
    const cut = t.slice(0, max - 3), sp = cut.lastIndexOf(' ');
    out = (sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:]+$/, '') + '...';
  }
  return out.length < text.length ? out : text;
}

function compressSchema(schema, st) {
  if (!isObj(schema)) return;
  if (isObj(schema.properties)) {
    for (const key of Object.keys(schema.properties)) {
      const sub = schema.properties[key];
      if (!isObj(sub)) continue;
      if (typeof sub.description === 'string') {
        const next = compressDescription(sub.description, PROP_DESC_MAX);
        if (next !== sub.description) { st.schemaBytes += bytes(sub.description) - bytes(next); sub.description = next; }
      }
      compressSchema(sub, st);
    }
  }
  if (Array.isArray(schema.items)) schema.items.forEach((s) => compressSchema(s, st));
  else compressSchema(schema.items, st);
  for (const k of ['anyOf', 'oneOf', 'allOf']) if (Array.isArray(schema[k])) schema[k].forEach((s) => compressSchema(s, st));
  if (isObj(schema.$defs)) Object.values(schema.$defs).forEach((s) => compressSchema(s, st));
  if (isObj(schema.definitions)) Object.values(schema.definitions).forEach((s) => compressSchema(s, st));
}

/** Compress tools[] in place. Names, types, required, enums, keys and order are never changed. */
export function compressTools(body, format, env = process.env) {
  const st = { schemaBytes: 0, tools: 0 };
  if (!Array.isArray(body?.tools)) return st;
  const all = String(env.ONECONTEXT_PROXY_SCHEMA_SCOPE || '').toLowerCase() === 'all';
  for (const tool of body.tools) {
    if (!isObj(tool)) continue;
    const holder = format === 'chat' ? (isObj(tool.function) ? tool.function : null) : tool;
    if (!holder) continue;
    if (!all && isHarnessTool(holder.name, format)) continue;
    const before = st.schemaBytes;
    if (typeof holder.description === 'string') {
      const next = compressDescription(holder.description, TOOL_DESC_MAX);
      if (next !== holder.description) { st.schemaBytes += bytes(holder.description) - bytes(next); holder.description = next; }
    }
    compressSchema(format === 'anthropic' ? holder.input_schema : holder.parameters, st);
    if (st.schemaBytes > before) st.tools++;
  }
  return st;
}

// ------------------------------------------------------------------ 2. epoch-locked eviction
const KEY_LINE = /(error|exception|traceback|fail(?:ed|ure)?|fatal|panic|denied|not found|warn(?:ing)?)\b|(?:^|[\s'"(])(?:\/[\w.@-]+){2,}|[A-Za-z]:\\[\w\\. -]+|\b[\w./-]+\.\w{1,6}:\d+/i;
const k1 = (n) => (n / 1000).toFixed(1) + 'k';
/** Pure 6-line summary of a large tool output: first 2 lines, up to 2 error/path lines, last 2 lines, marker. */
const wayBack = (ref) => (ref ? `; full redacted text: ${ref} (open it for any detail missing here)` : '');
/** Where the original was saved: a path, undefined when nothing is saved (no store), null when saving failed (keep the text). */
const saveOriginal = (profile, text) => (profile.save ? profile.save(text) : undefined);
export function compactToolText(text, ref) {
  const lines = String(text).split('\n');
  const cap = (l) => (l.length > 200 ? l.slice(0, 197) + '...' : l);
  const head = lines.slice(0, 2), tail = lines.length > 4 ? lines.slice(-2) : lines.slice(2);
  const mid = lines.length > 4 ? lines.slice(2, -2).filter((l) => KEY_LINE.test(l)).slice(0, 2) : [];
  const body = [...head, ...mid, ...tail].map(cap).join('\n');
  return body + `\n[OneContext proxy: earlier tool output compacted from ${k1(text.length)} to ${k1(body.length)} chars${wayBack(ref)}]`;
}
const isDataUrl = (u) => typeof u === 'string' && /^data:image\//i.test(u);
const wellFormed = (s) => (typeof s.toWellFormed === 'function' ? s.toWellFormed() : s);

// ------------------------------------------------------------------ 2a. old Write/Edit/patch tool inputs
// File-writing tools whose result is a tiny "OK" while their input (a whole file, a big diff) rides along in
// every later request. Matched on the last "__" segment, so MCP filesystem servers count too.
const FILE_TOOLS = new Set(['write', 'edit', 'multiedit', 'notebookedit', 'write_file', 'edit_file', 'apply_patch', 'replace_file_content',
  'multi_replace_file_content', 'create_file', 'str_replace_editor', 'str_replace_based_edit_tool', 'write_to_file', 'text_editor']);
const SHELL_TOOLS = new Set(['bash', 'shell', 'local_shell', 'exec_command', 'shell_command', 'run_terminal_cmd', 'run_command']);
const FOLD_FIELDS = new Set(['content', 'Content', 'contents', 'new_string', 'old_string', 'new_str', 'old_str', 'new_source', 'Replacement', 'Target',
  'ReplacementContent', 'TargetContent', 'CodeContent', 'code_edit', 'patch', 'file_text', 'input', 'command', 'cmd']);
const NESTED_EDITS = ['edits', 'ReplacementChunks', 'chunks'];
const PATH_FIELDS = ['file_path', 'path', 'Path', 'notebook_path', 'TargetFile', 'filePath', 'target_file', 'filename'];
const toolKind = (name) => {
  const n = String(name || '').toLowerCase().split('__').pop();
  return FILE_TOOLS.has(n) ? 'file' : SHELL_TOOLS.has(n) ? 'shell' : null;
};
const baseName = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop().slice(0, 80) || 'file';
function targetName(input, text) {
  if (isObj(input)) for (const k of PATH_FIELDS) if (typeof input[k] === 'string' && input[k]) return baseName(input[k]);
  const s = typeof text === 'string' ? text : '';
  const patch = /\*\*\* (?:Add|Update) File: ([^\n]+)/.exec(s) || /^\+\+\+ (?:b\/)?([^\n\t]+)/m.exec(s);
  if (patch) return baseName(patch[1].trim());
  const redirect = /(?:>>?|\btee(?:\s+-a)?)\s*['"]?([^\s'"<>|;&]+)['"]?[^\n]*<</.exec(s) || /<<-?\s*['"]?\w+['"]?\s*>>?\s*['"]?([^\s'"<>|;&]+)/.exec(s);
  return redirect ? baseName(redirect[1]) : null;
}
/** Pure, deterministic stub for one folded string field. */
export function foldStub(byteLen, field, name, shell, ref) {
  const tok = Math.round(byteLen / 4).toLocaleString('en-US');
  return shell && !name ? `[OneContext proxy: folded ${byteLen}B ${field} (saved ~${tok} tok; the command already ran${wayBack(ref)})]`
    : `[OneContext proxy: folded ${byteLen}B ${field} for ${name || 'file'} (saved ~${tok} tok; file is on disk if needed${wayBack(ref)})]`;
}
/**
 * Fold the giant string fields of one tool input object (in place when apply). Short metadata, ids, names, paths
 * and line numbers are never touched. Returns {saved, folds}.
 */
function foldInputObject(kind, input, profile, apply) {
  const r = { saved: 0, folds: 0 };
  if (!isObj(input)) return r;
  const name = targetName(input, null);
  const fold = (holder, key) => {
    const v = holder[key];
    if (kind === 'shell') {
      if (key !== 'command' && key !== 'cmd' && key !== 'input') return;
      const strs = typeof v === 'string' ? [[holder, key]] : Array.isArray(v) ? v.map((_, i) => [v, i]).filter(([a, i]) => typeof a[i] === 'string') : [];
      for (const [h, k] of strs) {
        const s = h[k], n = bytes(s);
        if (n < Math.max(HEREDOC_MIN_BYTES, profile.toolInputMinBytes) || !s.includes('<<')) continue;
        const ref = apply ? saveOriginal(profile, s) : undefined;
        if (ref === null) continue;
        const stub = foldStub(n, key, targetName(null, s), true, ref);
        r.saved += n - bytes(stub); r.folds++;
        if (apply) h[k] = stub;
      }
      return;
    }
    if (typeof v !== 'string') return;
    const n = bytes(v);
    if (n < profile.toolInputMinBytes) return;
    const ref = apply ? saveOriginal(profile, v) : undefined;
    if (ref === null) return;
    const stub = foldStub(n, key, name || targetName(null, v), false, ref);
    r.saved += n - bytes(stub); r.folds++;
    if (apply) holder[key] = stub;
  };
  for (const key of Object.keys(input)) {
    if (FOLD_FIELDS.has(key)) fold(input, key);
    else if (kind === 'file' && NESTED_EDITS.includes(key) && Array.isArray(input[key])) {
      for (const e of input[key]) if (isObj(e)) for (const k of Object.keys(e)) if (FOLD_FIELDS.has(k)) {
        if (typeof e[k] !== 'string') continue;
        const n = bytes(e[k]);
        if (n < profile.toolInputMinBytes) continue;
        const ref = apply ? saveOriginal(profile, e[k]) : undefined;
        if (ref === null) continue;
        const stub = foldStub(n, key + '[].' + k, name, false, ref);
        r.saved += n - bytes(stub); r.folds++;
        if (apply) e[k] = stub;
      }
    }
  }
  return r;
}
/** OpenAI arguments are a JSON string: parse, fold, re-stringify only when something folded; unparsable stays. */
function foldArguments(kind, args, profile) {
  if (typeof args !== 'string' || bytes(args) < profile.toolInputMinBytes) return null;
  let obj; try { obj = JSON.parse(args); } catch { return null; }
  if (!isObj(obj)) return null;
  const r = foldInputObject(kind, obj, profile, true);
  if (!r.folds) return null;
  const next = JSON.stringify(obj);
  return next.length < args.length ? { next, saved: bytes(args) - bytes(next), folds: r.folds } : null;
}
/** A raw (non-JSON) patch input, as in a Responses custom_tool_call for apply_patch. */
function foldRawInput(kind, text, profile) {
  if (kind !== 'file' || typeof text !== 'string') return null;
  const n = bytes(text);
  if (n < profile.toolInputMinBytes) return null;
  const ref = saveOriginal(profile, text);
  if (ref === null) return null;
  const next = foldStub(n, 'input', targetName(null, text), false, ref);
  return { next, saved: n - bytes(next), folds: 1 };
}

// ------------------------------------------------------------------ 2b. verbose old assistant replies
const HEADING = /^\s{0,3}#{1,6}\s+\S/;
/** Pure: first 360 chars, up to 6 heading/path/error lines, last 240 chars, marker. */
export function compactAssistantText(text, ref) {
  const s = String(text);
  if (s.length <= 700) return s;
  const head = s.slice(0, 360), tail = s.slice(-240);
  const mid = s.slice(360, -240).split('\n').filter((l) => l.trim() && (HEADING.test(l) || KEY_LINE.test(l))).slice(0, 6)
    .map((l) => (l.length > 200 ? l.slice(0, 197) + '...' : l));
  const body = wellFormed(head + '\n...\n' + (mid.length ? mid.join('\n') + '\n...\n' : '') + tail);
  return body + `\n[OneContext proxy: earlier assistant reply compacted from ${s.length} to ${body.length} chars${wayBack(ref)}]`;
}
/** The compacted text when it saves at least 40%, else null. */
function foldAssistantText(t, profile) {
  if (typeof t !== 'string' || bytes(t) < profile.assistantMinBytes) return null;
  if (compactAssistantText(t).length >= t.length * 0.6) return null;
  const ref = saveOriginal(profile, t);
  return ref === null ? null : compactAssistantText(t, ref);
}

/**
 * Visit the assistant side of one item: tool-call inputs and text replies. onFold(kind, saved, folds) is called
 * for every fold; the item is changed only when apply is true. user items and thinking/reasoning are never visited.
 */
function visitAssistant(item, format, profile, apply, onFold) {
  if (!isObj(item)) return;
  const text = (holder, key) => {
    const next = foldAssistantText(holder[key], profile);
    if (next === null) return;
    onFold('assistant', bytes(holder[key]) - bytes(next), 1);
    if (apply) holder[key] = next;
  };
  const args = (holder, key, name) => {
    const kind = toolKind(name);
    if (!kind) return;
    const r = foldArguments(kind, holder[key], profile);
    if (!r) return;
    onFold('tool', r.saved, r.folds);
    if (apply) holder[key] = r.next;
  };
  if (format === 'anthropic') {
    if (item.role !== 'assistant') return;
    if (typeof item.content === 'string') { text(item, 'content'); return; }
    if (!Array.isArray(item.content)) return;
    for (const b of item.content) {
      if (!isObj(b)) continue;
      if (b.type === 'text') text(b, 'text');
      else if (b.type === 'tool_use') {
        const kind = toolKind(b.name);
        if (!kind || !isObj(b.input)) continue;
        const r = foldInputObject(kind, b.input, profile, apply);
        if (r.folds) onFold('tool', r.saved, r.folds);
      }
    }
    return;
  }
  if (format === 'chat') {
    if (item.role !== 'assistant') return;
    if (typeof item.content === 'string') text(item, 'content');
    else if (Array.isArray(item.content)) for (const c of item.content) if (isObj(c) && (c.type === 'text' || c.type === 'output_text')) text(c, 'text');
    if (Array.isArray(item.tool_calls)) for (const tc of item.tool_calls) if (isObj(tc) && isObj(tc.function)) args(tc.function, 'arguments', tc.function.name);
    if (isObj(item.function_call)) args(item.function_call, 'arguments', item.function_call.name);
    return;
  }
  // Responses API
  if (item.type === 'function_call') { args(item, 'arguments', item.name); return; }
  if (item.type === 'custom_tool_call') {
    const r = foldRawInput(toolKind(item.name), item.input, profile);
    if (!r) return;
    onFold('tool', r.saved, r.folds);
    if (apply) item.input = r.next;
    return;
  }
  if ((item.type === 'message' || !item.type) && item.role === 'assistant') {
    if (typeof item.content === 'string') text(item, 'content');
    else if (Array.isArray(item.content)) for (const c of item.content) if (isObj(c) && c.type === 'output_text') text(c, 'text');
  }
}

/** Visit every evictable unit of one item. Each visitor returns a replacement (or undefined to keep). */
function visitItem(item, format, onImage, onText, minBytes = TOOL_OUTPUT_MIN_BYTES, protect = null) {
  if (!isObj(item)) return;
  const bigText = (t) => typeof t === 'string' && bytes(t) >= minBytes;
  if (format === 'anthropic') {
    if (item.role !== 'user' || !Array.isArray(item.content)) return;
    item.content.forEach((b, i) => {
      if (!isObj(b)) return;
      if (b.type === 'image' && b.source?.type === 'base64') { const r = onImage(b); if (r) item.content[i] = r; return; }
      if (b.type !== 'tool_result') return;
      if (protect?.has(b.tool_use_id)) return;
      if (typeof b.content === 'string') { if (bigText(b.content)) { const r = onText(b.content); if (r !== undefined) b.content = r; } return; }
      if (!Array.isArray(b.content)) return;
      b.content.forEach((c, j) => {
        if (!isObj(c)) return;
        if (c.type === 'image' && c.source?.type === 'base64') { const r = onImage(c); if (r) b.content[j] = r; }
        else if (c.type === 'text' && bigText(c.text)) { const r = onText(c.text); if (r !== undefined) c.text = r; }
      });
    });
    return;
  }
  if (format === 'chat') {
    if (item.role === 'tool') {
      if (protect?.has(item.tool_call_id)) return;
      if (bigText(item.content)) { const r = onText(item.content); if (r !== undefined) item.content = r; }
      else if (Array.isArray(item.content)) item.content.forEach((c) => { if (isObj(c) && c.type === 'text' && bigText(c.text)) { const r = onText(c.text); if (r !== undefined) c.text = r; } });
      return;
    }
    if (item.role === 'user' && Array.isArray(item.content)) item.content.forEach((c, i) => {
      if (isObj(c) && c.type === 'image_url' && isDataUrl(c.image_url?.url ?? c.image_url)) { const r = onImage(c); if (r) item.content[i] = { type: 'text', text: r.text }; }
    });
    return;
  }
  // Responses API
  if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output' || item.type === 'local_shell_call_output') {
    if (protect?.has(item.call_id)) return;
    if (bigText(item.output)) { const r = onText(item.output); if (r !== undefined) item.output = r; }
    else if (Array.isArray(item.output)) item.output.forEach((c, i) => {
      if (!isObj(c)) return;
      if (c.type === 'input_image' && isDataUrl(c.image_url)) { const r = onImage(c); if (r) item.output[i] = { type: 'input_text', text: r.text }; }
      else if ((c.type === 'input_text' || c.type === 'output_text') && bigText(c.text)) { const r = onText(c.text); if (r !== undefined) c.text = r; }
    });
    return;
  }
  if ((item.type === 'message' || !item.type) && item.role === 'user' && Array.isArray(item.content)) item.content.forEach((c, i) => {
    if (isObj(c) && c.type === 'input_image' && isDataUrl(c.image_url)) { const r = onImage(c); if (r) item.content[i] = { type: 'input_text', text: r.text }; }
  });
}

/** Read-only measurement of what eviction would save on one item, in tokens (images at IMAGE_TOKENS). */
function measureItem(item, format, profile, protect = null) {
  const m = { images: 0, textBytes: 0, toolInputBytes: 0, assistantBytes: 0 };
  visitItem(item, format, () => { m.images++; return undefined; }, (t) => { m.textBytes += bytes(t) - bytes(compactToolText(t)); return undefined; }, profile.toolResultMinBytes, protect);
  visitAssistant(item, format, profile, false, (kind, saved) => { if (kind === 'tool') m.toolInputBytes += saved; else m.assistantBytes += saved; });
  m.tokens = m.images * IMAGE_TOKENS + Math.round((m.textBytes + m.toolInputBytes + m.assistantBytes) / 4);
  return m;
}
function visitToolText(item, format, profile, st, protect = null) {
  visitItem(item, format, () => { st.images++; return { type: 'text', text: IMAGE_PLACEHOLDER }; }, (t) => {
    const ref = saveOriginal(profile, t);
    if (ref === null) return undefined;
    const next = compactToolText(t, ref);
    st.textBytes += bytes(t) - bytes(next); st.texts++;
    return next;
  }, profile.toolResultMinBytes, protect);
}
function evictItem(item, format, profile, st, protect = null) {
  visitToolText(item, format, profile, st, protect);
  visitAssistant(item, format, profile, true, (kind, saved, folds) => {
    if (kind === 'tool') { st.toolInputBytes += saved; st.toolInputs += folds; } else { st.assistantBytes += saved; st.assistantBlocks += folds; }
  });
}

/** Free-sweep window: past the cache TTL the request asks for, the next turn re-writes the prefix anyway. */
export function cacheFreeAfterMs(body, format, profile) {
  if (!isObj(body)) return profile.ttlFreeMs;
  if (format !== 'anthropic') return String(body.prompt_cache_retention || '').toLowerCase() === '24h' ? TTL_24H_FREE_MS : profile.ttlFreeMs;
  const long = (b) => isObj(b) && isObj(b.cache_control) && b.cache_control.ttl === '1h';
  // Only breakpoints that cover the messages matter: a 1h system/tools breakpoint keeps that part warm, but the
  // evictable messages sit behind the message breakpoints, which expire on their own TTL.
  if (long(body)) return TTL_1H_FREE_MS;
  if (Array.isArray(body.messages)) for (const m of body.messages) if (isObj(m) && Array.isArray(m.content) && m.content.some(long)) return TTL_1H_FREE_MS;
  return profile.ttlFreeMs;
}

function itemsOf(body, format) {
  if (format === 'responses') return Array.isArray(body.input) ? body.input : null;
  return Array.isArray(body.messages) ? body.messages : null;
}
const flat = (v) => (typeof v === 'string' ? v : JSON.stringify(v ?? ''));
/** Fingerprint of (provider, system prefix, first user message): stable for the whole conversation. */
export function conversationKey(body, format) {
  const items = itemsOf(body, format) || [];
  let system = '';
  if (format === 'anthropic') system = flat(body.system);
  else if (format === 'responses') system = flat(body.instructions) + flat(items.find((m) => isObj(m) && (m.role === 'system' || m.role === 'developer'))?.content);
  else system = flat(items.find((m) => isObj(m) && (m.role === 'system' || m.role === 'developer'))?.content);
  const first = items.find((m) => isObj(m) && m.role === 'user');
  return crypto.createHash('sha256').update(format + '\0' + system.slice(0, 256) + '\0' + flat(first?.content).slice(0, 256)).digest('hex');
}

// Read dedupe/diff stubs (from the output firewall) say "the full text is in your earlier Read above".
const STUB_RE = /OneContext Read (?:dedupe|diff): (.+?) (?:is unchanged|changed) since/g;
/** Tool-call ids of the earlier full Reads that later stubs point back to: evicting them would leave the model with neither copy. */
export function stubTargets(items, format, from, to) {
  const names = new Set();
  for (let i = from; i < items.length; i++) {
    const t = JSON.stringify(items[i] ?? null);
    if (!t.includes('OneContext Read ')) continue;
    for (const m of t.matchAll(STUB_RE)) names.add(m[1]);
  }
  const ids = new Set();
  if (!names.size) return ids;
  const latest = new Map();
  for (let i = 0; i <= to && i < items.length; i++) {
    const it = items[i];
    if (!isObj(it)) continue;
    const calls = format === 'anthropic' ? (it.role === 'assistant' && Array.isArray(it.content) ? it.content.filter((b) => isObj(b) && b.type === 'tool_use').map((b) => [b.id, b.input]) : [])
      : format === 'chat' ? (Array.isArray(it.tool_calls) ? it.tool_calls.map((c) => { try { return [c.id, JSON.parse(c.function?.arguments || '{}')]; } catch { return [c.id, {}]; } }) : [])
      : it.type === 'function_call' ? (() => { try { return [[it.call_id, JSON.parse(it.arguments || '{}')]]; } catch { return []; } })() : [];
    for (const [id, input] of calls) {
      const fp = isObj(input) ? String(input.file_path || input.path || '') : '';
      const base = fp.split(/[\\/]/).pop();
      if (base && names.has(base)) latest.set(base, id);
    }
  }
  for (const id of latest.values()) if (id) ids.add(id);
  return ids;
}

// ------------------------------------------------------------------ 2c. outputs still in use
export const IN_USE_LOOKBACK = 24; // an edit this recent (in messages) marks its file as being worked on
export const IN_USE_MAX_BYTES = 120000;
const MAX_OPEN_FAILURES = 2;
const COMPACTED = '[OneContext proxy: earlier tool output compacted';
// A new output counts as a re-fetch when at least half of its 5+ distinctive lines had been compacted away.
const REFETCH_MIN_CHARS = 20, REFETCH_MIN_LINES = 5, REFETCH_SHARE = 0.5;
const FAILED = /^\s*(?:<error>)?\s*Exit code [1-9]|\bexited with code [1-9]|^\s*(?:\S+\s+)?fail(?:ed|ures?)?:? [1-9]\d*\s*$|^Tests?:.*\b[1-9]\d* failed|^=+ .*\b[1-9]\d* failed|^npm ERR!|^Traceback \(most recent call last\)/im;
/** Every tool call as {i, id, name, input} (input as text), in order. */
function toolCalls(items, format) {
  const out = [];
  items.forEach((it, i) => {
    if (!isObj(it)) return;
    const add = (id, name, input) => { if (id) out.push({ i, id, name: String(name || ''), input: flat(input) }); };
    if (format === 'anthropic') { if (it.role === 'assistant' && Array.isArray(it.content)) for (const b of it.content) if (isObj(b) && b.type === 'tool_use') add(b.id, b.name, b.input); }
    else if (format === 'chat') { if (Array.isArray(it.tool_calls)) for (const c of it.tool_calls) if (isObj(c)) add(c.id, c.function?.name, c.function?.arguments); }
    else if (it.type === 'function_call') add(it.call_id, it.name, it.arguments);
    else if (it.type === 'custom_tool_call') add(it.call_id, it.name, it.input);
    else if (it.type === 'local_shell_call') add(it.call_id, 'local_shell', it.action);
  });
  return out;
}
/** Tool results by call id: {text, error}. */
function toolResults(items, format) {
  const out = new Map();
  const text = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((c) => (isObj(c) && typeof c.text === 'string' ? c.text : '')).join('\n') : '');
  for (const it of items) {
    if (!isObj(it)) continue;
    if (format === 'anthropic') { if (it.role === 'user' && Array.isArray(it.content)) for (const b of it.content) if (isObj(b) && b.type === 'tool_result') out.set(b.tool_use_id, { text: text(b.content), error: b.is_error === true }); }
    else if (format === 'chat') { if (it.role === 'tool') out.set(it.tool_call_id, { text: text(it.content), error: false }); }
    else if (/_call_output$/.test(String(it.type))) out.set(it.call_id, { text: text(it.output), error: false });
  }
  return out;
}
/** Files one edit call touches, as their last two path segments (so src/a.js and /repo/src/a.js agree). */
function editedPaths(input) {
  const found = [];
  let obj = null; try { obj = JSON.parse(input); } catch { /* raw patch */ }
  if (isObj(obj)) for (const k of PATH_FIELDS) if (typeof obj[k] === 'string' && obj[k]) found.push(obj[k]);
  for (const m of input.matchAll(/\*\*\* (?:Add|Update) File: (.+?)(?:\\n|\n|$)/g)) found.push(m[1].trim());
  return found.map((p) => p.split(/[\\/]+/).filter(Boolean).slice(-2).join('/')).filter(Boolean);
}
/**
 * Ids of old outputs the agent still needs whole: the latest look at each file it is editing now, and the latest
 * failures with no later success of the same call. Newest first, up to IN_USE_MAX_BYTES in all.
 */
export function inUseIds(items, format, lastOld, minBytes, calls = toolCalls(items, format), results = toolResults(items, format)) {
  const ids = new Set();
  let budget = IN_USE_MAX_BYTES;
  const keep = (id) => {
    if (ids.has(id)) return true;
    const n = bytes(results.get(id)?.text ?? '');
    if (n > budget) return false;
    budget -= n; ids.add(id);
    return true;
  };
  const edited = new Set();
  for (const c of calls) if (c.i > items.length - IN_USE_LOOKBACK && toolKind(c.name) === 'file') for (const p of editedPaths(c.input)) edited.add(p);
  const settled = new Set();
  let failures = 0;
  for (let k = calls.length - 1; k >= 0; k--) {
    const c = calls[k], r = results.get(c.id);
    if (!r) continue;
    const sig = c.name + '\0' + c.input, big = c.i <= lastOld && bytes(r.text) >= minBytes && !r.text.includes(COMPACTED);
    if (!settled.has(sig)) {
      settled.add(sig);
      if ((r.error || FAILED.test(r.text)) && failures < MAX_OPEN_FAILURES) { failures++; if (big) keep(c.id); }
    }
    if (toolKind(c.name) === 'file') continue;
    for (const p of edited) if (c.input.includes(p)) { if (!big || keep(c.id)) edited.delete(p); }
  }
  return ids;
}
/** Distinctive lines of an output, without the line numbers that Read, grep -n and cat -n put in front. */
function contentLines(text) {
  const out = new Set();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^\s*\d+(?:\t|[:-]|\s{2})/, '').trim();
    if (line.length >= REFETCH_MIN_CHARS) out.add(line);
  }
  return out;
}
/**
 * New calls that fetch again what the proxy compacted. links = a saved original opened; repeats = the same call made
 * again, or any other command whose output is mostly lines that were compacted and are visible nowhere else.
 * `raw` holds the outputs as the client sent them, `results` what the model sees now.
 */
function countRefetches(calls, raw, results, from) {
  const r = { links: 0, repeats: 0 };
  const fresh = calls.filter((c) => c.i >= from);
  if (!fresh.length) return r;
  const sigs = new Set(), hidden = new Set(), visible = new Set();
  for (const c of calls) {
    if (c.i >= from) continue;
    const before = raw.get(c.id)?.text ?? '', now = results.get(c.id)?.text ?? '';
    if (before !== now) sigs.add(c.name + '\0' + c.input);
    for (const line of contentLines(before)) (before !== now ? hidden : visible).add(line);
  }
  for (const c of fresh) {
    if (ORIGINAL_REF.test(c.input)) { r.links++; continue; }
    if (sigs.has(c.name + '\0' + c.input)) { r.repeats++; continue; }
    const lines = contentLines(raw.get(c.id)?.text ?? '');
    if (lines.size < REFETCH_MIN_LINES) continue;
    let again = 0;
    for (const line of lines) if (hidden.has(line) && !visible.has(line)) again++;
    if (again >= lines.size * REFETCH_SHARE) r.repeats++;
  }
  return r;
}
/** Tokens in items[from..], with images at IMAGE_TOKENS instead of their base64 length. */
function weigh(items, format, from = 0) {
  let n = 0;
  for (let i = from; i < items.length; i++) {
    n += bytes(JSON.stringify(items[i] ?? null)) / 4;
    visitItem(items[i], format, (b) => { n += IMAGE_TOKENS - bytes(JSON.stringify(b)) / 4; return undefined; }, () => undefined, Infinity);
  }
  return Math.round(n);
}

const MAX_BRANCHES = 8;
const sameTrim = (a, b) => a.sig === b.sig && a.evictedUpToIndex === b.evictedUpToIndex && a.anchor === b.anchor;
/** Every trim state remembered for one conversation, the last used first. */
const branchesOf = (entry) => (entry ? [{ ...entry, branches: undefined }, ...(Array.isArray(entry.branches) ? entry.branches : [])] : []);
/**
 * The state this request continues. Forks, side questions and the main chat share one history (one key) but grow
 * apart, and may carry other tools. With a single state each of them undid the others' trim and had its whole
 * history written to the cache again, on nearly every turn. So: the furthest trim whose anchor is in this request's
 * history, among states with the same prefix (sig). None with this prefix: its cache is cold, so take over the trim
 * of another prefix and let the sweep be free.
 */
function pickBranch(entry, sig, items, lastOld) {
  const all = branchesOf(entry), hashes = new Map();
  const hashAt = (i) => { if (!hashes.has(i)) hashes.set(i, itemHash(items[i])); return hashes.get(i); };
  const fits = (s) => s.evictedUpToIndex < 0 || (s.evictedUpToIndex <= lastOld && hashAt(s.evictedUpToIndex) === s.anchor);
  const furthest = (list) => list.filter(fits).reduce((best, s) => (!best || s.evictedUpToIndex > best.evictedUpToIndex ? s : best), null);
  const same = all.filter((s) => s.sig === sig || typeof s.sig !== 'string');
  const fresh = { evictedUpToIndex: -1, anchor: null, lastSeenAt: null };
  if (same.length) return { state: { ...(furthest(same) || fresh) }, prefixChanged: false };
  return { state: { ...(furthest(all) || fresh) }, prefixChanged: all.length > 0 };
}
/** Store a state next to the other branches of its conversation (newest first, a few at most). */
function keepBranch(store, key, state) {
  const others = branchesOf(store.get(key)).filter((s) => !sameTrim(s, state)).map(({ branches, ...s }) => s);
  store.set(key, { ...state, branches: others.slice(0, MAX_BRANCHES - 1) });
}
const itemHash = (item) => crypto.createHash('sha256').update(JSON.stringify(item ?? null)).digest('hex');
/**
 * Small LRU of per-conversation eviction state. With `file` it survives a daemon restart: without that, every open
 * chat is compacted from scratch after an update and its whole cache is written again. The file holds hashes,
 * positions and tool-call ids only, never conversation text.
 */
export function createEpochStore(max = MAX_CONVERSATIONS, { file = null, now = Date.now } = {}) {
  const map = new Map();
  let timer = null;
  if (file) {
    try {
      for (const [key, v] of JSON.parse(fs.readFileSync(file, 'utf8')).conversations) {
        const ok = typeof key === 'string' && isObj(v) && Number.isInteger(v.evictedUpToIndex) && Number.isFinite(v.lastSeenAt);
        if (ok && now() - v.lastSeenAt < STATE_MAX_AGE_MS) map.set(key, v); // older: the prompt cache is long gone
      }
    } catch { /* first run or unreadable: start empty */ }
  }
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!file) return;
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, conversations: [...map] }), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch { try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ } }
  };
  return {
    get(key) { const v = map.get(key); if (v) { map.delete(key); map.set(key, v); } return v; },
    set(key, v) {
      const moved = !branchesOf(map.get(key)).some((s) => sameTrim(s, v));
      map.delete(key); map.set(key, v);
      while (map.size > max) map.delete(map.keys().next().value);
      if (!file) return;
      if (moved) flush(); // a trim must never be forgotten; the rest can wait
      else if (!timer) { timer = setTimeout(flush, STATE_FLUSH_MS); timer.unref?.(); }
    },
    flush,
    get size() { return map.size; },
    clear() { map.clear(); },
  };
}

/**
 * Apply epoch-locked eviction in place; returns what was evicted on this request.
 * opts: { profile (default balanced), now: () => ms (injectable clock) }.
 * The evicted range [0, evictedUpToIndex] only moves forward, and only when:
 *   - the cache is already gone and >= 2k tokens are newly evictable (free sweep): idle >= the request's cache TTL,
 *     or the tools/system/model prefix changed since the last turn, or
 *   - mid-burst: new savings >= epochMinTokens and >= payback * the tokens that must be written to the cache again.
 * Between moves the compacted prefix is byte-identical, so every turn reads it from the prompt cache.
 */
export function evictStale(body, format, store, opts = {}) {
  const base = opts.profile || PROFILES[DEFAULT_MODE];
  const profile = opts.save ? { ...base, save: opts.save } : base;
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const st = { images: 0, textBytes: 0, toolInputBytes: 0, toolInputs: 0, assistantBytes: 0, assistantBlocks: 0,
    texts: 0, newTexts: 0, rewriteTokens: 0, links: 0, repeats: 0,
    epochAdvanced: false, ttlSweep: false, prefixSweep: false, evictedUpToIndex: -1 };
  const items = itemsOf(body, format);
  if (!items) return st;
  const key = conversationKey(body, format);
  // The cache prefix is tools -> system -> messages, per model: when any of those changed since the last turn
  // (a tool was loaded, the model switched), the message cache is already gone and a sweep costs nothing extra.
  const sig = crypto.createHash('sha256').update(String(body.model ?? '') + '\0' + JSON.stringify(body.tools ?? null) + '\0'
    + JSON.stringify(format === 'responses' ? body.instructions ?? null : format === 'anthropic' ? body.system ?? null : null)).digest('hex');
  const lastOld = items.length - profile.keepTail - 1;
  const branch = pickBranch(store.get(key), sig, items, lastOld), state = branch.state;
  const prefixChanged = profile.sweepOnPrefixChange !== false && branch.prefixChanged;
  const idleMs = Number.isFinite(state.lastSeenAt) ? now - state.lastSeenAt : 0;
  state.lastSeenAt = now;
  state.sig = sig;
  // Items the last turn had not seen yet: only those can hold a new re-fetch. Unknown for a first or rewound turn.
  const seen = Number.isInteger(state.seenLen) && state.seenLen <= items.length ? state.seenLen : items.length;
  state.seenLen = items.length;
  if (items.length <= profile.keepTail) { keepBranch(store, key, state); return st; }
  const locked = state.evictedUpToIndex;
  // Reads kept whole at an earlier epoch stay whole on replay, so the cached prefix never changes.
  const kept = new Set(Array.isArray(state.protectedIds) ? state.protectedIds : []);
  const inUse = new Set(Array.isArray(state.inUseIds) ? state.inUseIds : []);
  const whole = new Set([...kept, ...inUse]);
  const raw = locked >= 0 && seen < items.length ? toolResults(items, format) : null; // before anything is compacted
  for (let i = 0; i <= locked; i++) evictItem(items[i], format, profile, st, whole);
  const calls = toolCalls(items, format), results = toolResults(items, format);
  if (raw) Object.assign(st, countRefetches(calls, raw, results, seen));
  if (lastOld > locked) {
    const needed = inUseIds(items, format, lastOld, profile.toolResultMinBytes, calls, results);
    for (const id of needed) whole.add(id);
    let tokens = 0;
    for (let i = locked + 1; i <= lastOld; i++) tokens += measureItem(items[i], format, base, whole).tokens;
    let advance = false;
    if (tokens >= TTL_SWEEP_MIN_TOKENS && idleMs >= cacheFreeAfterMs(body, format, profile)) { advance = true; st.ttlSweep = true; }
    else if (tokens >= TTL_SWEEP_MIN_TOKENS && prefixChanged) { advance = true; st.prefixSweep = true; }
    else if (tokens >= profile.epochMinTokens) {
      const left = Math.max(0, weigh(items, format, locked + 1) - tokens);
      const share = format === 'anthropic' ? paybackFor(profile, { model: body.model, calls: items.filter((m) => m?.role === 'assistant').length,
        longCache: cacheFreeAfterMs(body, format, profile) >= TTL_1H_FREE_MS, sentTokens: left }) : profile.payback;
      advance = tokens >= share * left;
    }
    if (advance) {
      state.anchor = itemHash(items[lastOld]); state.evictedUpToIndex = lastOld; st.epochAdvanced = true;
      for (const id of stubTargets(items, format, lastOld + 1, lastOld)) kept.add(id);
      state.protectedIds = [...kept].slice(-200);
      const free = st.ttlSweep || st.prefixSweep, before = st.texts;
      if (free) {
        // The cache is being re-written anyway: let go of outputs that are no longer in use.
        const done = new Set([...inUse].filter((id) => !needed.has(id) && !kept.has(id)));
        if (done.size) for (let i = 0; i <= locked; i++) visitToolText(items[i], format, profile, st, { has: (id) => !done.has(id) });
        for (const id of done) { inUse.delete(id); whole.delete(id); }
      }
      for (const id of needed) inUse.add(id);
      for (const id of kept) whole.add(id);
      state.inUseIds = [...inUse].slice(-200);
      st.protectedReads = kept.size; st.inUse = inUse.size;
      for (let i = locked + 1; i <= lastOld; i++) evictItem(items[i], format, profile, st, whole);
      st.newTexts = st.texts - before;
      // Mid-burst, everything from the first newly compacted message on leaves the cache and is written again.
      // Messages this turn added are written either way, so they are not a cost of compacting.
      if (!free) st.rewriteTokens = Math.max(0, weigh(items, format, locked + 1) - weigh(items, format, Math.max(locked + 1, seen)));
    }
  }
  keepBranch(store, key, state);
  st.evictedUpToIndex = state.evictedUpToIndex;
  return st;
}

/** The whole transform on one parsed body. Returns null when nothing changed. opts: { profile, now, mode }. */
export function transformBody(body, format, store, env = process.env, opts = {}) {
  if (!isObj(body)) return null;
  const schema = compressTools(body, format, env);
  const ev = evictStale(body, format, store, opts);
  const schemaTokensSaved = Math.round(schema.schemaBytes / 4), toolTextTokensSaved = Math.round(ev.textBytes / 4);
  const toolInputTokensSaved = Math.round(ev.toolInputBytes / 4), assistantTokensSaved = Math.round(ev.assistantBytes / 4);
  const estTokensSaved = schemaTokensSaved + toolTextTokensSaved + ev.images * IMAGE_TOKENS + toolInputTokensSaved + assistantTokensSaved;
  if (!schema.schemaBytes && !ev.textBytes && !ev.images && !ev.toolInputBytes && !ev.assistantBytes) return null;
  return { schemaTokensSaved, toolTextTokensSaved, imagesEvicted: ev.images, toolInputTokensSaved, toolInputsFolded: ev.toolInputs,
    assistantTokensSaved, assistantBlocksFolded: ev.assistantBlocks, estTokensSaved, epochAdvanced: ev.epochAdvanced, ttlSweep: ev.ttlSweep,
    prefixSweep: ev.prefixSweep, toolsCompressed: schema.tools, outputsCompacted: ev.newTexts, rewriteTokens: ev.rewriteTokens,
    linkOpens: ev.links, repeatFetches: ev.repeats };
}

// ------------------------------------------------------------------ forwarding
/**
 * One proxy instance per daemon. `handle(req,res,url)` returns true when it owned the request.
 * isEnabled: () => boolean (the pause toggle); record: (event) => void (telemetry, best effort).
 */
export function createProxy({ isEnabled = () => true, record = () => {}, env = process.env, home, now = () => Date.now(), getMode } = {}) {
  // Only an explicit home gets files written into it, so a bare createProxy() never touches the real one.
  const originalsHome = home || env.ONECONTEXT_HOME;
  const store = createEpochStore(MAX_CONVERSATIONS, { file: originalsHome ? path.join(path.resolve(originalsHome), STATE_FILE) : null, now });
  const originals = originalsHome ? createOriginalStore({ home: path.resolve(originalsHome) }) : null;
  const modeOf = typeof getMode === 'function' ? getMode : createModeSource({ home, env });
  const stats = { requestsTotal: 0, requestsCompressed: 0, requestsPassthrough: 0, failOpen: 0, upstreamErrors: 0,
    tokensSavedSession: 0, schemaTokensSaved: 0, evictionTokensSaved: 0, imagesEvicted: 0, epochsAdvanced: 0,
    toolInputsFolded: 0, toolInputTokensSaved: 0, assistantBlocksFolded: 0, assistantTokensSaved: 0, ttlSweeps: 0, prefixSweeps: 0,
    outputsCompacted: 0, linkOpens: 0, repeatFetches: 0,
    lastRequestAt: null, providersSeen: [], startedAt: new Date().toISOString() };
  // Passthrough diagnostics: counters and a small ring of safe metadata only (never headers, prompts or credentials).
  const passthroughReasons = { nonInspectRoute: 0, disabled: 0, overflow: 0, nonJson: 0, unsupportedEncoding: 0, noSavings: 0, failOpen: 0 };
  const recentRequests = [];
  function note(provider, path, reason, encoding, bytesIn, bytesOut, saved) {
    if (reason) passthroughReasons[reason]++;
    recentRequests.push({ ts: new Date().toISOString(), provider, path: String(path).slice(0, 120), status: reason ? 'passthrough' : 'compressed',
      reason: reason || null, encoding, bytesIn, bytesOut, saved });
    if (recentRequests.length > 8) recentRequests.shift();
  }

  function status() {
    const mode = modeOf();
    return { ...stats, mode, profile: { ...PROFILES[mode] }, providersSeen: [...stats.providersSeen], conversationsTracked: store.size,
      passthroughReasons: { ...passthroughReasons }, recentRequests: recentRequests.map((r) => ({ ...r })),
      upstreams: { anthropic: safeBase(upstreamFor('anthropic', env)), openai: safeBase(upstreamFor('openai', env)) } };
  }

  async function handle(req, res, url) {
    const m = /^\/proxy\/(anthropic|openai)(\/.*)?$/.exec(url.pathname);
    if (!m) return false;
    const provider = m[1], rest = m[2] || '/';
    stats.requestsTotal++; stats.lastRequestAt = new Date().toISOString();
    if (!stats.providersSeen.includes(provider)) stats.providersSeen.push(provider);
    let target;
    try {
      const base = new URL(upstreamFor(provider, env));
      target = new URL(base.href);
      target.pathname = base.pathname.replace(/\/+$/, '') + rest;
      target.search = url.search;
    } catch {
      sendError(res, 502, provider, 'OneContext proxy: invalid upstream URL');
      return true;
    }
    const format = req.method === 'POST' ? ROUTES[provider][rest.replace(/\/+$/, '')] : null;
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k.toLowerCase())) headers[k] = v;

    // Methods without a body (and routes we never inspect) stream straight through.
    if (!format) {
      if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];
      forward(req.method, req, res, target, headers, null, provider);
      stats.requestsPassthrough++;
      note(provider, rest, 'nonInspectRoute', String(req.headers['content-encoding'] || 'identity').toLowerCase(), Number(req.headers['content-length']) || 0, Number(req.headers['content-length']) || 0, 0);
      return true;
    }

    // Buffer up to the inspection limit; past it, replay what was read and pipe the rest untouched.
    const chunks = []; let length = 0, overflow = false;
    try {
      await new Promise((resolve, reject) => {
        const onData = (c) => {
          chunks.push(c); length += c.length;
          if (length > PROXY_MAX_INSPECT_BYTES) { overflow = true; req.pause(); req.off('data', onData); req.off('end', resolve); resolve(); }
        };
        req.on('data', onData); req.once('end', resolve); req.once('error', reject);
      });
    } catch { if (!res.headersSent) sendError(res, 400, provider, 'OneContext proxy: client request aborted'); return true; }
    if (overflow) {
      stats.failOpen++; stats.requestsPassthrough++;
      note(provider, rest, 'overflow', String(req.headers['content-encoding'] || 'identity').toLowerCase(), length, length, 0);
      if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];
      else headers['transfer-encoding'] = 'chunked';
      forward(req.method, req, res, target, headers, Buffer.concat(chunks), provider, true);
      return true;
    }
    const raw = Buffer.concat(chunks);
    let out = raw, result = null, bytesIn = raw.length, reason = null;
    const enc = String(req.headers['content-encoding'] || 'identity').trim().toLowerCase();
    if (!isEnabled()) reason = 'disabled';
    else {
      try {
        const ctype = String(req.headers['content-type'] || 'application/json');
        const decode = Object.hasOwn(DECODERS, enc) ? DECODERS[enc] : null;
        if (!/json/i.test(ctype) || !raw.length) reason = 'nonJson';
        else if (enc !== 'identity' && !decode) reason = 'unsupportedEncoding';
        else {
          const plain = enc === 'identity' ? raw : decode(raw, { maxOutputLength: PROXY_MAX_INSPECT_BYTES });
          const body = JSON.parse(plain.toString('utf8'));
          const mode = modeOf();
          result = transformBody(body, format, store, env, { profile: PROFILES[mode], now, save: originals?.save });
          if (!result) reason = 'noSavings';
          else {
            result.mode = mode;
            result.model = typeof body.model === 'string' ? body.model.slice(0, 80) : null;
            out = Buffer.from(JSON.stringify(body), 'utf8');
            const list = itemsOf(body, format) || [];
            // Base64 is not billed by length: count each image left in the request at IMAGE_TOKENS.
            result.sentTokens = Math.max(0, Math.round((out.length - bytes(JSON.stringify(list))) / 4) + weigh(list, format));
            result.usdSaved = provider !== 'anthropic' ? null : usdSaved({ model: result.model, savedTokens: result.estTokensSaved,
              sentTokens: result.sentTokens, rewriteTokens: result.rewriteTokens, cacheExpired: result.ttlSweep || result.prefixSweep,
              longCache: cacheFreeAfterMs(body, format, PROFILES[mode]) >= TTL_1H_FREE_MS });
            bytesIn = plain.length;
            // The body is now plain UTF-8 JSON, so a request that arrived encoded must not claim an encoding upstream.
            for (const k of Object.keys(headers)) if (k.toLowerCase() === 'content-encoding') delete headers[k];
          }
        }
      } catch { result = null; out = raw; bytesIn = raw.length; reason = 'failOpen'; stats.failOpen++; }
    }
    // Metered once the API has answered: a refused or overloaded call used no tokens, and the agent sends it again.
    let meter = null;
    if (result && out !== raw) meter = () => {
      stats.requestsCompressed++;
      stats.tokensSavedSession += result.estTokensSaved;
      stats.schemaTokensSaved += result.schemaTokensSaved;
      const evictionSaved = result.toolTextTokensSaved + result.imagesEvicted * IMAGE_TOKENS + result.toolInputTokensSaved + result.assistantTokensSaved;
      stats.evictionTokensSaved += evictionSaved;
      stats.imagesEvicted += result.imagesEvicted;
      stats.toolInputsFolded += result.toolInputsFolded; stats.toolInputTokensSaved += result.toolInputTokensSaved;
      stats.assistantBlocksFolded += result.assistantBlocksFolded; stats.assistantTokensSaved += result.assistantTokensSaved;
      if (result.epochAdvanced) stats.epochsAdvanced++;
      if (result.ttlSweep) stats.ttlSweeps++;
      if (result.prefixSweep) stats.prefixSweeps++;
      stats.outputsCompacted += result.outputsCompacted; stats.linkOpens += result.linkOpens; stats.repeatFetches += result.repeatFetches;
      note(provider, rest, null, enc, bytesIn, out.length, result.estTokensSaved);
      if (result.estTokensSaved >= RECORD_MIN_TOKENS) {
        try {
          record({ eventType: 'proxy_compress', bytesIn, bytesOut: out.length, estTokensSaved: result.estTokensSaved, cacheSafe: true,
            detail: { provider, format, mode: result.mode, schemaSaved: result.schemaTokensSaved, evictionSaved, imagesEvicted: result.imagesEvicted,
              toolInputsFolded: result.toolInputsFolded, assistantBlocksFolded: result.assistantBlocksFolded, epochAdvanced: result.epochAdvanced, ttlSweep: result.ttlSweep, prefixSweep: result.prefixSweep,
              model: result.model, usdSaved: result.usdSaved, sentTokens: result.sentTokens, rewriteTokens: result.rewriteTokens, outputsCompacted: result.outputsCompacted,
              linkOpens: result.linkOpens, repeatFetches: result.repeatFetches } });
        } catch { /* metering never blocks a request */ }
      }
    };
    else { stats.requestsPassthrough++; note(provider, rest, reason || 'noSavings', enc, raw.length, raw.length, 0); }
    headers['content-length'] = String(out.length);
    forward(req.method, null, res, target, headers, out, provider, false, meter);
    return true;
  }

  function forward(method, req, res, target, headers, body, provider, pipeRest = false, onAnswer = null) {
    const lib = target.protocol === 'https:' ? https : http;
    // A buffered request can be sent again: a network blip (DNS, reset, refused, timeout) before any
    // response byte arrives is retried with backoff instead of failing the agent's whole session.
    const replayable = !(req && (pipeRest || !body));
    let closed = false, upReq = null;
    res.on('close', () => { closed = true; if (!res.writableFinished) upReq?.destroy(); });
    const attempt = (n) => {
      let got = false;
      try {
        upReq = lib.request(target, { method, headers, agent: false }, (upRes) => {
          got = true;
          if (upRes.statusCode >= 200 && upRes.statusCode < 300) onAnswer?.();
          const out = {};
          for (const [k, v] of Object.entries(upRes.headers)) if (!RES_HOP.has(k.toLowerCase())) out[k] = v;
          res.writeHead(upRes.statusCode || 502, out);
          if (typeof res.flushHeaders === 'function') res.flushHeaders();
          upRes.pipe(res);
          upRes.on('error', () => res.destroy());
        });
      } catch {
        stats.upstreamErrors++;
        sendError(res, 502, provider, 'OneContext proxy: could not reach upstream');
        return;
      }
      upReq.setNoDelay?.(true);
      upReq.on('error', (e) => {
        if (!got && !res.headersSent && !closed && replayable && n < UPSTREAM_RETRIES && RETRYABLE.has(e.code)) {
          stats.upstreamRetries = (stats.upstreamRetries || 0) + 1;
          setTimeout(() => { if (!closed) attempt(n + 1); }, retryDelayMs(n));
          return;
        }
        stats.upstreamErrors++;
        if (!res.headersSent) sendError(res, 502, provider, 'OneContext proxy: upstream unreachable (' + String(e.code || 'error') + ')' + (n ? ' after ' + (n + 1) + ' tries' : ''));
        else res.destroy();
      });
      if (req && pipeRest) { if (body?.length) upReq.write(body); req.pipe(upReq); req.resume(); }
      else if (req && !body) req.pipe(upReq);
      else upReq.end(body || undefined);
    };
    attempt(0);
  }

  return { handle, status, store };
}

// Network errors worth retrying: the request never reached the API, so sending it again is safe.
const RETRYABLE = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'UND_ERR_SOCKET']);
export const UPSTREAM_RETRIES = Number(process.env.ONECONTEXT_PROXY_RETRIES ?? 5);
/** 0.5s, 1s, 2s, 4s, 8s (about 15s in all), with a little jitter. */
export function retryDelayMs(n) { return Math.round(500 * 2 ** n * (0.85 + Math.random() * 0.3)); }
function safeBase(u) { try { const x = new URL(u); return x.origin + x.pathname.replace(/\/+$/, ''); } catch { return null; } }
function sendError(res, code, provider, message) {
  if (res.headersSent) { res.destroy(); return; }
  const body = provider === 'anthropic' ? { type: 'error', error: { type: 'api_error', message } } : { error: { message, type: 'proxy_error', code: null } };
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
