// Strict secret-redaction guardrail for shared (team) vaults. Normal redaction masks the secrets it
// recognises; strict mode goes further and refuses to share a page that still looks like it holds one:
// anything the redactor would change, plus high-entropy tokens, private key blocks, credentialed URLs
// and .env-style assignments that slipped through as plain text.
import { redactText } from './redactor.mjs';

const ENV_LINE = /^[ \t]*(?:export[ \t]+)?[A-Z][A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASS|PWD|CREDENTIALS?|DSN|DATABASE_URL|CONN(?:ECTION)?_STRING)[ \t]*=[ \t]*["']?(?!\[REDACTED\])[^\s"'#]{6,}/gm;
const CONN = /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqps?):\/\/[^\s:@/]+:(?!\[REDACTED\])[^\s@/]+@/gi;

function entropy(s) {
  const n = new Map();
  for (const ch of s) n.set(ch, (n.get(ch) || 0) + 1);
  let h = 0;
  for (const c of n.values()) { const p = c / s.length; h -= p * Math.log2(p); }
  return h;
}
/** Long random-looking tokens (API keys the pattern list does not know yet). */
function highEntropyTokens(text) {
  const out = [];
  for (const m of text.matchAll(/[A-Za-z0-9+/_=-]{32,}/g)) {
    const t = m[0];
    if (/^[a-f0-9]{40}$/i.test(t) || /^[a-f0-9]{64}$/i.test(t)) continue;          // git / sha256 hashes
    if (/^[A-Za-z]+$/.test(t) || /^[0-9]+$/.test(t)) continue;
    if (/^(?:[A-Za-z0-9]+[-_/]){3,}[A-Za-z0-9]+$/.test(t) && !/\d/.test(t)) continue; // slugs, paths
    const classes = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((r) => r.test(t)).length;
    if (classes >= 3 && entropy(t) >= 4.2) out.push(t);
  }
  return out;
}

/** Scan text. Returns { ok, findings: [{kind, count}] } where ok=false means "do not share". */
export function strictScan(text) {
  const s = String(text ?? '');
  const findings = new Map();
  const add = (kind, n = 1) => { if (n) findings.set(kind, (findings.get(kind) || 0) + n); };
  for (const r of redactText(s).redactions) add(r.kind, r.count);
  add('env-assignment', (s.match(ENV_LINE) || []).length);
  add('connection-string', (s.match(CONN) || []).length);
  add('high-entropy-token', highEntropyTokens(s).length);
  const list = [...findings].map(([kind, count]) => ({ kind, count }));
  return { ok: list.length === 0, findings: list };
}
export const describeFindings = (f) => f.map((x) => `${x.kind}${x.count > 1 ? ` x${x.count}` : ''}`).join(', ');
