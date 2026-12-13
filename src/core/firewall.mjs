import { randomUUID } from 'node:crypto';
import { redactObject, redactText } from './redactor.mjs';
import { getPersonalVaultDir } from './paths.mjs';
import { writeRawArtifact } from './wiki.mjs';
import { slugify } from './markdown.mjs';

const size = value => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value ?? ''));
// Terminal noise that only costs tokens: ANSI colour/cursor codes, progress-bar carriage returns, control bytes.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const cleanLine = line => (line.replace(ANSI, '').split('\r').filter(Boolean).pop() ?? '').replace(CONTROL, '');
function compact(text) {
  if (!text) return '';
  const lines = text.split(/\r?\n/).map(cleanLine);
  const positions = new Set([0,1,lines.length-2,lines.length-1]);
  let diagnostics = 0;
  for (let i=0;i<lines.length && diagnostics<8;i++) {
    if (/\b(?:error|fatal|failed|failure|exception|exit(?:ed)?(?: code| status)?|warning|tests?)\b/i.test(lines[i])) {
      positions.add(i); diagnostics++;
    }
  }
  return [...positions].filter(i => i>=0 && i<lines.length).sort((a,b)=>a-b).map(i => {
    const line = lines[i];
    return line.length>240 ? line.slice(0,145) + ' … ' + line.slice(-80) : line;
  }).join('\n');
}
export function filterToolOutput({toolName,toolInput,toolResponse,vaultDir=getPersonalVaultDir(),thresholdBytes=8192}) {
  const bash = String(toolName).toLowerCase() === 'bash' && toolResponse && typeof toolResponse === 'object';
  // Binary payloads (screenshots) must reach the model byte-for-byte.
  if (bash && toolResponse.isImage) return {modified:false,bytesBefore:0,bytesAfter:0,estTokensSaved:0,redactedCount:0};
  const blocks = !bash && (Array.isArray(toolResponse) ? toolResponse : Array.isArray(toolResponse?.content) ? toolResponse.content : null);
  // Non-text MCP blocks (images, audio, resources) are preserved untouched; only text is firewalled.
  const keep = blocks ? blocks.filter(b => b?.type !== 'text') : [];
  const textBlocks = blocks ? blocks.filter(b => b?.type === 'text') : null;
  const target = blocks ? (Array.isArray(toolResponse) ? textBlocks : {...toolResponse, content: textBlocks}) : toolResponse;
  const before = bash ? size(toolResponse.stdout || '') + size(toolResponse.stderr || '') : size(target);
  const text = bash ? String(toolResponse.stdout || '') + '\n' + String(toolResponse.stderr || '') : typeof target === 'string' ? target : JSON.stringify(target ?? '');
  const noisy = bash && before > 1024 && (text.match(/^(?:\[[^\]\n]+\]|\s*(?:DEBUG|TRACE|INFO|npm (?:http|verbose)))\s/gim) || []).length >= 16;
  if (before <= thresholdBytes && !noisy) return {modified:false,bytesBefore:before,bytesAfter:before,estTokensSaved:0,redactedCount:0};
  const clean = redactObject(target);
  const safe = clean.value;
  const raw = bash ? String(safe.stdout || '') + (safe.stdout && safe.stderr ? '\n' : '') + String(safe.stderr || '') : typeof safe === 'string' ? safe : JSON.stringify(safe);
  const filename = Date.now() + '-' + randomUUID() + '-' + slugify(redactText(toolName).text).slice(0,48) + '.log';
  const artifact = writeRawArtifact(vaultDir,'runs',filename,raw);
  const footer = '[OneContext full redacted output: ' + artifact.absPath + ']';
  let updatedToolOutput;
  if (bash) {
    updatedToolOutput = {stdout:[compact(String(safe.stdout || '')),footer].filter(Boolean).join('\n'),stderr:compact(String(safe.stderr || '')),interrupted:Boolean(toolResponse.interrupted),isImage:Boolean(toolResponse.isImage)};
  } else {
    const blocks = Array.isArray(safe) ? safe : safe?.content;
    const preview = Array.isArray(blocks) ? blocks.filter(b=>b?.type==='text').map(b=>b.text).join('\n') : raw;
    const summary = compact(preview) + '\n' + footer;
    const content = [{type:'text', text:summary}, ...keep];
    if (Array.isArray(safe)) updatedToolOutput = content;
    else if (safe && typeof safe === 'object' && Array.isArray(safe.content)) updatedToolOutput = {...safe,content};
    else updatedToolOutput = summary;
  }
  const after = bash ? size(updatedToolOutput.stdout) + size(updatedToolOutput.stderr) : size(updatedToolOutput);
  return {modified:true,updatedToolOutput,rawPath:artifact.absPath,bytesBefore:before,bytesAfter:after,estTokensSaved:Math.max(0,Math.floor((before-after)/4)),redactedCount:clean.redactedCount+artifact.redactedCount};
}
