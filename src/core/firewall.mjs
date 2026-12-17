import { randomUUID } from 'node:crypto';
import { redactObject, redactText } from './redactor.mjs';
import { getPersonalVaultDir } from './paths.mjs';
import { writeRawArtifact } from './wiki.mjs';
import { slugify } from './markdown.mjs';

// Tool families the firewall knows by name (case-insensitive). Claude Code calls its shell "Bash";
// Codex hosts use shell / exec_command / shell_command; some MCP-style hosts use run_command.
// Read / Edit / Write are deliberately absent: source files must reach the model losslessly.
export const SHELL_TOOLS = new Set(['bash', 'shell', 'exec_command', 'shell_command', 'run_command']);
export const SEARCH_TOOLS = new Set(['grep', 'glob', 'ripgrep', 'find_files', 'list_files']);
export const WEB_TOOLS = new Set(['webfetch', 'websearch', 'web_fetch', 'web_search']);
// Never trimmed, even when a host (Codex) runs PostToolUse for every tool without a matcher.
export const LOSSLESS_TOOLS = new Set(['read', 'edit', 'write', 'multiedit', 'notebookedit', 'notebookread', 'apply_patch', 'read_file', 'write_file', 'edit_file', 'view_image']);
export function toolFamily(toolName) {
  const n = String(toolName ?? '').toLowerCase();
  return LOSSLESS_TOOLS.has(n) ? 'lossless' : SHELL_TOOLS.has(n) ? 'shell' : SEARCH_TOOLS.has(n) ? 'search' : WEB_TOOLS.has(n) ? 'web' : 'other';
}

const size = value => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value ?? ''));
// Terminal noise that only costs tokens: ANSI colour/cursor codes, progress-bar carriage returns, control bytes.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const cleanLine = line => (line.replace(ANSI, '').split('\r').filter(Boolean).pop() ?? '').replace(CONTROL, '');
const clipLine = line => (line.length > 240 ? line.slice(0, 145) + ' … ' + line.slice(-80) : line);
function compact(text) {
  if (!text) return '';
  const lines = text.split(/\r?\n/).map(cleanLine);
  const failure = /\b(?:AssertionError|TypeError|ReferenceError|SyntaxError|RangeError|Error:|ERR_|FAIL\b|not ok\s|Expected\b|Actual\b|Received\b|Assertion\b|Traceback\b|panic:|fatal:|exit code [1-9]|exited with (?:code )?[1-9]|TS\d{4}:|error\[E\d+\])|✖/i;
  const hunk = /^(?:diff --git |\+\+\+ |--- |@@ )/;
  const frame = /^\s+(?:at\s+|File\s+")/;
  const primary = [], frames = [], headers = [], secondary = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:PASS\b|ok\s+\d+\b|✓|✔|(?:#\s*)?fail\s+0\b|warnings?\b)/i.test(line)) secondary.push(i);
    else if (failure.test(line)) primary.push(i);
    else if (frame.test(line)) frames.push(i);
    else if (hunk.test(line)) headers.push(i);
    else if (/\b(?:warnings?|tests?|pass(?:ed)?|fail(?:ed|ure)?|duration|summary)\b/i.test(line)) secondary.push(i);
  }
  // Select before rendering. Repeated diff headers and passing tests cannot hide an exception.
  const positions = new Set();
  function take(indices, limit) {
    for (const i of indices) {
      if (positions.size >= limit) break;
      if (i >= 0 && i < lines.length) positions.add(i);
    }
  }
  take(primary, 20);
  take(frames, 20);
  take(primary.slice(0, 20).flatMap(i => [i - 1, i + 1]), 20);
  take(headers, 20);
  take(headers.slice(0, 20).flatMap(i => [i - 1, i + 1]), 20);
  take(secondary.slice(0, 6), 20);
  take([0, 1, lines.length - 2, lines.length - 1], 24);
  const out = [];
  let last = -1;
  for (const i of [...positions].sort((a,b) => a-b)) {
    if (i > last + 1) out.push('... [' + (i - last - 1) + ' lines omitted]');
    out.push(clipLine(lines[i]));
    last = i;
  }
  return out.join('\n');
}

// ------------------------------------------------------------------ Grep / Glob
const MAX_FILES = 25;
const MATCH = /^(.+?):(\d+)[:-]/;
const SEARCH_ERROR = /(?:\berror\b|permission denied|no such file|not found|invalid|regex parse|unrecognized|failed|cannot|unable to)/i;
function searchSummary(lines, files, footerPath) {
  return '[OneContext Grep/Glob summary: ' + lines + ' lines across ' + files + ' files -> full output: ' + footerPath + ']';
}
/** Errors first, then the first informative line of up to 25 distinct files, then a one-line summary. */
function compactSearch(text, footerPath) {
  const lines = String(text || '').split(/\r?\n/).map(cleanLine).filter(l => l.trim());
  const errors = [], files = new Map();
  let heading = null;
  for (const line of lines) {
    const m = MATCH.exec(line);
    if (m && !/^\d+$/.test(m[1])) { if (!files.has(m[1])) files.set(m[1], [line]); continue; }
    if (/^\d+[:-]/.test(line) && heading) { // ripgrep --heading: "12:text" under a bare path line
      const kept = files.get(heading);
      if (kept.length < 2) kept.push(line);
      continue;
    }
    if (SEARCH_ERROR.test(line) && !/^[./~\w-][^\s]*$/.test(line)) { if (errors.length < 10) errors.push(line); continue; }
    heading = line.trim();
    if (!files.has(heading)) files.set(heading, [heading]);
  }
  const out = [...errors];
  let n = 0;
  for (const kept of files.values()) { if (n++ >= MAX_FILES) break; out.push(...kept); }
  if (files.size > MAX_FILES) out.push('... [' + (files.size - MAX_FILES) + ' more files omitted]');
  out.push(searchSummary(lines.length, files.size, footerPath));
  return out.map(clipLine).join('\n');
}

// ------------------------------------------------------------------ WebFetch / WebSearch
const URL_RE = /https?:\/\/[^\s"'<>)\]}]+/g;
const ASSET = /\.(?:css|js|mjs|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|map)(?:[?#].*)?$/i;
const BOILER = /^(?:skip to (?:main )?content|menu|home|search|sign (?:in|up|out)|log ?(?:in|out)|subscribe|share|cookies?|accept(?: all)?(?: cookies)?|privacy(?: policy)?|terms(?: of (?:use|service))?|all rights reserved|copyright|©|back to top|toggle navigation|loading\.*|advertisement)\b/i;
const WEB_ERROR = /^(?:error\b|.*\b(?:HTTP|status)(?: code)?:?\s*[45]\d\d\b|request failed|failed to fetch|access denied|forbidden|not found\b)/i;
function stripHtml(text) {
  if (!/<(?:!doctype|html|head|body|div|p|span|a|meta|script|section|article|li)\b/i.test(text)) return text;
  return text
    .replace(/<(script|style|noscript|svg|nav|footer|iframe|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<title[^>]*>/gi, '\n# ')
    .replace(/<h([1-6])[^>]*>/gi, (_, n) => '\n' + '#'.repeat(Number(n)) + ' ')
    .replace(/<(?:br|hr)\s*\/?>|<\/(?:p|div|li|h[1-6]|tr|section|article|title|header|blockquote|pre|ul|ol|table)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
}
function keyUrls(text, limit = 10) {
  const seen = new Set();
  for (const u of String(text || '').match(URL_RE) || []) {
    const url = u.replace(/[.,;:!?]+$/, '');
    if (!ASSET.test(url)) seen.add(url);
    if (seen.size >= limit) break;
  }
  return [...seen];
}
/** Title and headings, the first ~12 informative lines, key URLs, then a footer to the raw artifact. */
function compactWeb(text, footerPath, { footer = true, urls: extraUrls = [] } = {}) {
  const raw = String(text || '');
  const lines = stripHtml(raw).split(/\r?\n/).map(l => cleanLine(l).replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  const errors = [], picks = new Set();
  let headings = 0, info = 0;
  lines.forEach((line, i) => {
    if (WEB_ERROR.test(line) && errors.length < 5) { errors.push(i); return; }
    if (/^(?:#{1,6}\s+\S|Title:\s*\S)/.test(line)) { if (headings < 8) { picks.add(i); headings++; } return; }
    if (line.length >= 25 && !BOILER.test(line) && info < 12) { picks.add(i); info++; }
  });
  const out = errors.map(i => lines[i]);
  let last = -1;
  for (const i of [...picks].sort((a, b) => a - b)) {
    if (i > last + 1 && last >= 0) out.push('... [' + (i - last - 1) + ' lines omitted]');
    out.push(clipLine(lines[i]));
    last = i;
  }
  if (last >= 0 && last < lines.length - 1) out.push('... [' + (lines.length - 1 - last) + ' lines omitted]');
  const urls = [...new Set([...extraUrls, ...keyUrls(raw)])].slice(0, 10);
  if (urls.length) out.push('Key URLs:', ...urls.map(u => '- ' + clipLine(u)));
  if (footer) out.push('[OneContext WebFetch/WebSearch summary: ' + lines.length + ' lines, ' + urls.length + ' URLs -> full output: ' + footerPath + ']');
  return out.join('\n');
}
/** Claude's WebSearch result: [commentary strings | {tool_use_id, content:[{title,url}]}]. */
function compactSearchResults(results, footerPath) {
  let links = 0;
  const out = results.map((entry) => {
    if (typeof entry === 'string') return size(entry) > 600 ? compactWeb(entry, footerPath, { footer: false }) : entry;
    if (entry && typeof entry === 'object' && Array.isArray(entry.content)) {
      const content = entry.content.filter(() => links++ < 12).map(c => (c && typeof c === 'object' ? { ...c, ...(typeof c.title === 'string' ? { title: clipLine(c.title) } : {}) } : c));
      return { ...entry, content };
    }
    return entry;
  });
  out.push('[OneContext WebFetch/WebSearch summary: ' + results.length + ' result entries -> full output: ' + footerPath + ']');
  return out;
}

// ------------------------------------------------------------------ shapes
const textBlocksOf = blocks => blocks.filter(b => b?.type === 'text').map(b => String(b.text ?? '')).join('\n');
/** Where the text lives in a host response: stdio (stdout/stderr), output, string, MCP-style blocks, or other. */
function shapeOf(resp) {
  if (typeof resp === 'string') return 'string';
  if (Array.isArray(resp)) return 'blocks';
  if (resp && typeof resp === 'object') {
    if (Array.isArray(resp.content)) return 'content';
    if (typeof resp.stdout === 'string' || typeof resp.stderr === 'string') return 'stdio';
    if (typeof resp.output === 'string') return 'output';
  }
  return 'other';
}
/** The largest top-level string field of an object (for unknown structured shapes). */
function largestStringKey(obj) {
  let best = null, n = 0;
  for (const [k, v] of Object.entries(obj)) if (typeof v === 'string' && v.length > n) { best = k; n = v.length; }
  return best;
}

export function filterToolOutput({toolName,toolInput,toolResponse,vaultDir=getPersonalVaultDir(),thresholdBytes=4096}) {
  const name = String(toolName ?? '').toLowerCase();
  const family = toolFamily(name);
  const none = (b = 0) => ({modified:false,bytesBefore:b,bytesAfter:b,estTokensSaved:0,redactedCount:0});
  // Binary payloads (screenshots) must reach the model byte-for-byte.
  if (toolResponse && typeof toolResponse === 'object' && toolResponse.isImage) return none();
  if (toolResponse === undefined || toolResponse === null || family === 'lossless') return none();
  const shape = shapeOf(toolResponse);
  const stdio = shape === 'stdio' && (family === 'shell' || name === 'bash');
  const blocks = (shape === 'blocks' || shape === 'content') ? (shape === 'blocks' ? toolResponse : toolResponse.content) : null;
  // Non-text blocks (images, audio, resources) are preserved untouched; only text is firewalled.
  const keep = blocks ? blocks.filter(b => b?.type !== 'text') : [];
  const textBlocks = blocks ? blocks.filter(b => b?.type === 'text') : null;
  const target = blocks ? (shape === 'blocks' ? textBlocks : {...toolResponse, content: textBlocks}) : toolResponse;
  const shellOutput = family === 'shell' && shape === 'output';
  const before = stdio ? size(toolResponse.stdout || '') + size(toolResponse.stderr || '')
    : shellOutput ? size(toolResponse.output) : size(target);
  const text = stdio ? String(toolResponse.stdout || '') + '\n' + String(toolResponse.stderr || '')
    : shellOutput ? toolResponse.output : blocks ? textBlocksOf(textBlocks) : typeof target === 'string' ? target : JSON.stringify(target ?? '');
  const noisy = family === 'shell' && before > 1024 && (text.match(/^(?:\[[^\]\n]+\]|\s*(?:DEBUG|TRACE|INFO|npm (?:http|verbose)))\s/gim) || []).length >= 16;
  if (before <= thresholdBytes && !noisy) return none(before);
  const clean = redactObject(target);
  const safe = clean.value;
  const raw = stdio ? String(safe.stdout || '') + (safe.stdout && safe.stderr ? '\n' : '') + String(safe.stderr || '')
    : shellOutput ? String(safe.output)
    : typeof safe === 'string' ? safe
    : blocks && family !== 'other' ? textBlocksOf(Array.isArray(safe) ? safe : safe.content)
    : JSON.stringify(safe, null, family === 'other' ? 0 : 2);
  const filename = Date.now() + '-' + randomUUID() + '-' + slugify(redactText(toolName).text).slice(0,48) + '.log';
  const artifact = writeRawArtifact(vaultDir,'runs',filename,raw);
  const rawPath = artifact.absPath;
  const footer = '[OneContext full redacted output: ' + rawPath + ']';
  const compactText = family === 'search' ? t => compactSearch(t, rawPath)
    : family === 'web' ? t => compactWeb(t, rawPath)
    : t => compact(t) + '\n' + footer;
  let updatedToolOutput;
  if (stdio) {
    const hasStdout = 'stdout' in safe || !('stderr' in safe);
    updatedToolOutput = {...safe};
    if (hasStdout) updatedToolOutput.stdout = [compact(String(safe.stdout || '')),footer].filter(Boolean).join('\n');
    if ('stderr' in safe || name === 'bash') updatedToolOutput.stderr = [compact(String(safe.stderr || '')), hasStdout ? '' : footer].filter(Boolean).join('\n');
    if (name === 'bash') { updatedToolOutput.interrupted = Boolean(toolResponse.interrupted); updatedToolOutput.isImage = Boolean(toolResponse.isImage); }
  } else if (shellOutput) {
    updatedToolOutput = {...safe, output: compactText(String(safe.output))};
  } else if (blocks) {
    const list = Array.isArray(safe) ? safe : safe.content;
    const content = [{type:'text', text:compactText(textBlocksOf(list))}, ...keep];
    updatedToolOutput = Array.isArray(safe) ? content : {...safe, content};
  } else if (typeof safe === 'string' || family === 'other' || !safe || typeof safe !== 'object') {
    updatedToolOutput = compactText(typeof safe === 'string' ? safe : raw);
  } else if (family === 'search') {
    updatedToolOutput = {...safe};
    const names = Array.isArray(safe.filenames) ? safe.filenames : null;
    if (typeof safe.content === 'string' && safe.content) {
      updatedToolOutput.content = compactSearch(safe.content, rawPath);
      if (names && names.length > MAX_FILES) updatedToolOutput.filenames = names.slice(0, MAX_FILES);
    } else if (names) {
      const kept = names.slice(0, MAX_FILES).map(n => (typeof n === 'string' ? clipLine(n) : n));
      if (names.length > MAX_FILES) kept.push('... [' + (names.length - MAX_FILES) + ' more files omitted]');
      kept.push(searchSummary(names.length, new Set(names).size, rawPath));
      updatedToolOutput.filenames = kept;
    } else {
      const key = largestStringKey(safe);
      if (!key) return none(before);
      updatedToolOutput[key] = compactSearch(safe[key], rawPath);
    }
  } else {
    updatedToolOutput = {...safe};
    if (typeof safe.result === 'string') {
      updatedToolOutput.result = compactWeb(safe.result, rawPath, { urls: typeof safe.url === 'string' ? [safe.url] : [] });
    } else if (Array.isArray(safe.results)) {
      updatedToolOutput.results = compactSearchResults(safe.results, rawPath);
    } else {
      const key = largestStringKey(safe);
      if (!key) return none(before);
      updatedToolOutput[key] = compactWeb(safe[key], rawPath);
    }
  }
  const after = stdio ? size(updatedToolOutput.stdout || '') + size(updatedToolOutput.stderr || '')
    : shellOutput ? size(updatedToolOutput.output) : size(updatedToolOutput);
  // A summary that is not smaller than the original is worse than the original.
  if (after >= before) return none(before);
  return {modified:true,updatedToolOutput,rawPath,bytesBefore:before,bytesAfter:after,estTokensSaved:Math.max(0,Math.floor((before-after)/4)),redactedCount:clean.redactedCount+artifact.redactedCount};
}
