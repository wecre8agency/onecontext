// Cache-safe local compression proxy, mounted on the 127.0.0.1 daemon at /proxy/anthropic/* and /proxy/openai/*.
// Every request is forwarded with its own headers (auth included, never logged or stored) and every response is
// piped back unbuffered, so SSE streams pass through as they arrive. Only three POST routes are inspected
// (Anthropic /v1/messages, OpenAI /v1/chat/completions and /v1/responses), and only while OneContext is ON:
//   1. tool-schema prose is compressed by a pure function of the schema, so the tools prefix is byte-stable;
//   2. stale bloat (old base64 images, huge old tool outputs) is evicted in epochs: the evicted range only moves
//      forward when enough is evictable, and every turn in between gets the exact same compacted prefix;
//   3. cache_control markers, thinking blocks, tool_use/tool_call pairing and user text are never touched.
// Anything unexpected (non-JSON, encoded body, over 50 MB, any throw) forwards the original bytes untouched.
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';

export const PROXY_MAX_INSPECT_BYTES = 50 * 1024 * 1024;
export const KEEP_RECENT = 8;
export const TOOL_DESC_MAX = 180;
export const PROP_DESC_MAX = 90;
export const TOOL_OUTPUT_MIN_BYTES = 4096;
export const EPOCH_MIN_TOKENS = 12000;
export const EPOCH_MIN_IMAGES = 3;
export const IMAGE_TOKENS = 1600;
export const RECORD_MIN_TOKENS = 64;
const MAX_CONVERSATIONS = 256;
export const IMAGE_PLACEHOLDER = '[OneContext proxy: earlier image evicted after 8+ turns to save ~1,600 tokens/turn]';

// Built-in harness tools carry behaviour and safety rules in their descriptions (git protocol, edit rules...).
// They are left as sent unless ONECONTEXT_PROXY_SCHEMA_SCOPE=all. MCP and other tools are compressed.
const CORE_TOOLS = new Set(['bash', 'read', 'edit', 'write', 'multiedit', 'glob', 'grep', 'task', 'agent', 'todowrite', 'todoread',
  'webfetch', 'websearch', 'notebookedit', 'notebookread', 'exitplanmode', 'enterplanmode', 'skill', 'bashoutput', 'killshell', 'ls',
  'shell', 'local_shell', 'apply_patch', 'update_plan', 'exec_command', 'write_stdin', 'view_image', 'list', 'patch', 'computer',
  'text_editor', 'str_replace_editor', 'str_replace_based_edit_tool', 'web_search', 'code_execution']);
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
    if (!all && CORE_TOOLS.has(String(holder.name || '').toLowerCase())) continue;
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
export function compactToolText(text) {
  const lines = String(text).split('\n');
  const cap = (l) => (l.length > 200 ? l.slice(0, 197) + '...' : l);
  const head = lines.slice(0, 2), tail = lines.length > 4 ? lines.slice(-2) : lines.slice(2);
  const mid = lines.length > 4 ? lines.slice(2, -2).filter((l) => KEY_LINE.test(l)).slice(0, 2) : [];
  const body = [...head, ...mid, ...tail].map(cap).join('\n');
  return body + `\n[OneContext proxy: earlier tool output compacted from ${k1(text.length)} to ${k1(body.length)} chars]`;
}
const bigText = (t) => typeof t === 'string' && bytes(t) >= TOOL_OUTPUT_MIN_BYTES;
const isDataUrl = (u) => typeof u === 'string' && /^data:image\//i.test(u);

/** Visit every evictable unit of one item. Each visitor returns a replacement (or undefined to keep). */
function visitItem(item, format, onImage, onText) {
  if (!isObj(item)) return;
  if (format === 'anthropic') {
    if (item.role !== 'user' || !Array.isArray(item.content)) return;
    item.content.forEach((b, i) => {
      if (!isObj(b)) return;
      if (b.type === 'image' && b.source?.type === 'base64') { const r = onImage(b); if (r) item.content[i] = r; return; }
      if (b.type !== 'tool_result') return;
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

/** Read-only measurement of what eviction would save on one item. */
function measureItem(item, format) {
  const m = { images: 0, textBytes: 0 };
  visitItem(item, format, () => { m.images++; return undefined; }, (t) => { m.textBytes += bytes(t) - bytes(compactToolText(t)); return undefined; });
  return m;
}
function evictItem(item, format, st) {
  visitItem(item, format, () => { st.images++; return { type: 'text', text: IMAGE_PLACEHOLDER }; }, (t) => {
    const next = compactToolText(t);
    st.textBytes += bytes(t) - bytes(next);
    return next;
  });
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

const itemHash = (item) => crypto.createHash('sha256').update(JSON.stringify(item ?? null)).digest('hex');
/** Small LRU of per-conversation eviction state. */
export function createEpochStore(max = MAX_CONVERSATIONS) {
  const map = new Map();
  return {
    get(key) { const v = map.get(key); if (v) { map.delete(key); map.set(key, v); } return v; },
    set(key, v) { map.delete(key); map.set(key, v); while (map.size > max) map.delete(map.keys().next().value); },
    get size() { return map.size; },
    clear() { map.clear(); },
  };
}

/** Apply epoch-locked eviction in place; returns what was evicted on this request. */
export function evictStale(body, format, store) {
  const st = { images: 0, textBytes: 0, epochAdvanced: false, evictedUpToIndex: -1 };
  const items = itemsOf(body, format);
  if (!items || items.length <= KEEP_RECENT) return st;
  const key = conversationKey(body, format);
  let state = store.get(key) || { evictedUpToIndex: -1, anchor: null };
  const lastOld = items.length - KEEP_RECENT - 1;
  // A rewound, edited or colliding conversation no longer matches its epoch anchor: start over.
  if (state.evictedUpToIndex >= 0 && (state.evictedUpToIndex > lastOld || itemHash(items[state.evictedUpToIndex]) !== state.anchor)) state = { evictedUpToIndex: -1, anchor: null };
  if (lastOld > state.evictedUpToIndex) {
    let images = 0, textBytes = 0;
    for (let i = state.evictedUpToIndex + 1; i <= lastOld; i++) { const m = measureItem(items[i], format); images += m.images; textBytes += m.textBytes; }
    if (images >= EPOCH_MIN_IMAGES || images * IMAGE_TOKENS + Math.round(textBytes / 4) >= EPOCH_MIN_TOKENS) {
      state = { evictedUpToIndex: lastOld, anchor: itemHash(items[lastOld]) }; st.epochAdvanced = true;
    }
  }
  store.set(key, state);
  const upTo = state.evictedUpToIndex;
  for (let i = 0; i <= upTo; i++) evictItem(items[i], format, st);
  st.evictedUpToIndex = upTo;
  return st;
}

/** The whole transform on one parsed body. Returns null when nothing changed. */
export function transformBody(body, format, store, env = process.env) {
  if (!isObj(body)) return null;
  const schema = compressTools(body, format, env);
  const ev = evictStale(body, format, store);
  const schemaTokensSaved = Math.round(schema.schemaBytes / 4), toolTextTokensSaved = Math.round(ev.textBytes / 4);
  const estTokensSaved = schemaTokensSaved + toolTextTokensSaved + ev.images * IMAGE_TOKENS;
  if (!schema.schemaBytes && !ev.textBytes && !ev.images) return null;
  return { schemaTokensSaved, toolTextTokensSaved, imagesEvicted: ev.images, estTokensSaved, epochAdvanced: ev.epochAdvanced, toolsCompressed: schema.tools };
}

// ------------------------------------------------------------------ forwarding
/**
 * One proxy instance per daemon. `handle(req,res,url)` returns true when it owned the request.
 * isEnabled: () => boolean (the pause toggle); record: (event) => void (telemetry, best effort).
 */
export function createProxy({ isEnabled = () => true, record = () => {}, env = process.env } = {}) {
  const store = createEpochStore();
  const stats = { requestsTotal: 0, requestsCompressed: 0, requestsPassthrough: 0, failOpen: 0, upstreamErrors: 0,
    tokensSavedSession: 0, schemaTokensSaved: 0, evictionTokensSaved: 0, imagesEvicted: 0, epochsAdvanced: 0,
    lastRequestAt: null, providersSeen: [], startedAt: new Date().toISOString() };

  function status() {
    return { ...stats, providersSeen: [...stats.providersSeen], conversationsTracked: store.size,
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
      stats.requestsPassthrough++; return true;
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
      if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];
      else headers['transfer-encoding'] = 'chunked';
      forward(req.method, req, res, target, headers, Buffer.concat(chunks), provider, true);
      return true;
    }
    const raw = Buffer.concat(chunks);
    let out = raw, result = null;
    if (isEnabled()) {
      try {
        const ctype = String(req.headers['content-type'] || 'application/json');
        const enc = String(req.headers['content-encoding'] || 'identity').toLowerCase();
        if (/json/i.test(ctype) && enc === 'identity' && raw.length) {
          const body = JSON.parse(raw.toString('utf8'));
          result = transformBody(body, format, store, env);
          if (result) out = Buffer.from(JSON.stringify(body), 'utf8');
        }
      } catch { result = null; out = raw; stats.failOpen++; }
    }
    if (result && out !== raw) {
      stats.requestsCompressed++;
      stats.tokensSavedSession += result.estTokensSaved;
      stats.schemaTokensSaved += result.schemaTokensSaved;
      stats.evictionTokensSaved += result.toolTextTokensSaved + result.imagesEvicted * IMAGE_TOKENS;
      stats.imagesEvicted += result.imagesEvicted;
      if (result.epochAdvanced) stats.epochsAdvanced++;
      if (result.estTokensSaved >= RECORD_MIN_TOKENS) {
        try {
          record({ eventType: 'proxy_compress', bytesIn: raw.length, bytesOut: out.length, estTokensSaved: result.estTokensSaved, cacheSafe: true,
            detail: { provider, format, schemaSaved: result.schemaTokensSaved, evictionSaved: result.toolTextTokensSaved + result.imagesEvicted * IMAGE_TOKENS, imagesEvicted: result.imagesEvicted, epochAdvanced: result.epochAdvanced } });
        } catch { /* metering never blocks a request */ }
      }
    } else stats.requestsPassthrough++;
    headers['content-length'] = String(out.length);
    forward(req.method, null, res, target, headers, out, provider);
    return true;
  }

  function forward(method, req, res, target, headers, body, provider, pipeRest = false) {
    const lib = target.protocol === 'https:' ? https : http;
    let upReq;
    try {
      upReq = lib.request(target, { method, headers, agent: false }, (upRes) => {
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
      stats.upstreamErrors++;
      if (!res.headersSent) sendError(res, 502, provider, 'OneContext proxy: upstream unreachable (' + String(e.code || 'error') + ')');
      else res.destroy();
    });
    // A client that disconnects mid-stream cancels the upstream call (res 'close' fires on abort or finish).
    res.on('close', () => { if (!res.writableFinished) upReq.destroy(); });
    if (req && pipeRest) { if (body?.length) upReq.write(body); req.pipe(upReq); req.resume(); }
    else if (req && !body) req.pipe(upReq);
    else upReq.end(body || undefined);
  }

  return { handle, status, store };
}

function safeBase(u) { try { const x = new URL(u); return x.origin + x.pathname.replace(/\/+$/, ''); } catch { return null; } }
function sendError(res, code, provider, message) {
  if (res.headersSent) { res.destroy(); return; }
  const body = provider === 'anthropic' ? { type: 'error', error: { type: 'api_error', message } } : { error: { message, type: 'proxy_error', code: null } };
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
