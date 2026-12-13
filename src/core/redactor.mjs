const marker = '[REDACTED]';
const sensitiveKey = /^(?:password|passwd|pwd|(?:client[_-]?)?secret|(?:api|access|private)[_-]?key|(?:access[_-]?|id[_-]?|refresh[_-]?)?token|authorization|cookie|set-cookie|otp|pin|verification[_-]?code)$/i;

function result(value, counts, key) {
  const redactions = [...counts].map(([kind, count]) => ({ kind, count }));
  return { [key]: value, redactions, redactedCount: redactions.reduce((sum, item) => sum + item.count, 0) };
}

export function redactText(input, options = {}) {
  let text = String(input ?? '');
  const counts = new Map();
  function apply(kind, regex, replacement = () => marker) {
    text = text.replace(regex, (...args) => {
      const next = replacement(...args);
      if (next !== args[0]) counts.set(kind, (counts.get(kind) || 0) + 1);
      return next;
    });
  }
  apply('private-key', /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g);
  apply('cookie', /(^|[\r\n])([ \t]*(?:set-cookie|cookie):[ \t]*)[^\r\n]+/gi, (_, nl, prefix) => nl + prefix + marker);
  apply('bearer', /\b(bearer[ \t]+)[A-Za-z0-9+=._~/-]+/gi, (_, prefix) => prefix + marker);
  apply('query', /([?&](?:code|auth|authorization|key|session(?:_id)?|api[_-]?key|(?:access_|refresh_|id_)?token|signature|sig|password|secret)=)[^&#\s"'<>]+/gi, (_, prefix) => prefix + marker);
  apply('assignment', /((?<![\w-])["']?(?:(?:[a-z0-9]+[_-])*(?:passw(?:or)?d|pwd|secret|token)|(?:[a-z0-9]+[_-])*api[_-]?key)["']?[ \t]*[:=][ \t]*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&#}\r\n]+)/gi, (_, prefix, val) => {
    const quote = /^["']/.test(val) ? val[0] : '';
    return prefix + quote + marker + quote;
  });
  apply('api-key', /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{8,}|(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{8,}|(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}|AIza[A-Za-z0-9_-]{30,})/g);
  apply('jwt', /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g);
  apply('otp', /(\b(?:otp|passcode|(?:verification|security|authentication|one[- ]time|login|verify)(?:\s+(?:code|pin|password))?|pin|code)\b(?:[ \t]+(?:is|was|of|number|sent|with|using|the|your|code|equals)){0,4}[ \t"'#:=–-]*)(?<!\d)\d{4,8}(?!\d|[./:-]\d)/gi, (_, prefix) => prefix + marker);
  apply('otp', /(?<![\w./:-])\d{4,8}(?!\d|[./:-]\d)([ \t]+(?:is[ \t]+)?(?:(?:your|the)[ \t]+)?(?:otp|passcode|(?:verification|one[- ]time|security|authentication|login) code|pin)\b)/gi, (_, suffix) => marker + suffix);
  apply('otp', /(?<![\w./:-])\d{4,8}(?!\d|[./:-]\d)([ \t]+(?:to (?:verify|authenticate)|is (?:your|the) (?:code|passcode))\b)/gi, (_, suffix) => marker + suffix);
  return result(text, counts, 'text');
}

export function redactObject(obj) {
  const counts = new Map();
  function visit(value, key) {
    if (sensitiveKey.test(key) && value !== null && typeof value !== 'object') {
      if (value !== marker && value !== '') {
        counts.set('field', (counts.get('field') || 0) + 1);
        return marker;
      }
    }
    if (typeof value === 'string') {
      const item = redactText(value);
      for (const { kind, count } of item.redactions) counts.set(kind, (counts.get(kind) || 0) + count);
      return item.text;
    }
    if (Array.isArray(value)) return value.map(v => visit(v, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, visit(v, k)]));
    return value;
  }
  return result(visit(obj, ''), counts, 'value');
}
