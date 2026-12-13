const marker = '[REDACTED]';
// Object keys whose scalar values are always secret (substring match so accessToken, AWS_SECRET_ACCESS_KEY, x-api-key all hit).
const sensitiveKey = /(?:passw(?:or)?d|passcode|pwd|secret|token|credential|api[_-]?key|apikey|access[_-]?key|private[_-]?key|signing[_-]?key|authorization|cookie|verification[_-]?code|^otp$|^pin$)/i;
// ...except usage/accounting counters such as max_tokens, input_tokens, token_count, expires_in.
const countKey = /tokens|token[_-]?(?:count|limit|usage|budget|type|expir)|expir/i;
const MAX_DEPTH = 200;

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
  // Authorization header: Bearer/Basic/Token/Digest or a bare credential.
  apply('authorization', /(\bproxy-authorization|\bauthorization)(["']?[ \t]*[:=][ \t]*["']?(?:(?:basic|token|digest|apikey|negotiate|hmac)[ \t]+)?)(?!\[REDACTED)[^\s"',;]+/gi, (_, key, mid) => key + mid + marker);
  // Credentials embedded in URLs: scheme://user:password@host
  apply('url-credentials', /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/?#]+:)[^\s@/?#]+(@)/gi, (_, head, at) => head + marker + at);
  // CLI flags: --password hunter2, --token=abc, curl -u user:pass
  apply('cli-flag', /(--(?:[a-z0-9]+-)*(?:passw(?:or)?d|passcode|secret|token|api-?key|apikey|credentials?)(?:[ \t]+|=)["']?)(?!\[REDACTED|-)[^\s"']+/gi, (_, head) => head + marker);
  apply('cli-flag', /((?:^|[ \t])(?:-u|--user|--proxy-user)(?:[ \t]+|=)["']?)[^\s"':]+:[^\s"']+/gi, (_, head) => head + marker);
  apply('assignment', /(?:(?<![a-z0-9_.-])|(?<=\x1b\[[0-9;]*m))((?:["']?[a-z0-9_.-]*?)(?:passw(?:or)?d|passcode|pwd|secret(?:[_-]?(?:access[_-]?)?key)?|token|credentials?|(?:api|access|private|signing|encryption|master|auth|session)[_-]?key|apikey)["']?[ \t]*[:=][ \t]*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&#}\x1b\r\n]+)/gi, (_, prefix, val) => {
    if (/^["']?\[REDACTED\]/.test(val)) return _;
    const quote = /^["']/.test(val) ? val[0] : '';
    return prefix + quote + marker + quote;
  });
  // Natural language: "the password is hunter2" (only when the value looks like a secret: has a digit or symbol)
  apply('assignment', /\b((?:password|passcode|passwd|secret|api key|access token)[ \t]+(?:is|was)[ \t]+)(?=[^\s]*[\d!@#$%^&*])["']?[^\s"']{4,}/gi, (_, head) => head + marker);
  apply('api-key', /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{8,}|(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{8,}|(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}|AIza[A-Za-z0-9_-]{30,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{20,}|ya29\.[A-Za-z0-9_-]{20,}|whsec_[A-Za-z0-9]{12,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|shp(?:at|ss|ca|pa)_[a-f0-9]{16,}|xapp-[A-Za-z0-9-]{10,}|dop_v1_[a-f0-9]{16,}|hf_[A-Za-z0-9]{30,}|sk-proj-[A-Za-z0-9_-]{8,})/g);
  apply('webhook', /(\bhooks\.slack\.com\/services\/)[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+/g, (_, head) => head + marker);
  apply('jwt', /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g);
  apply('otp', /(\b(?:otp|passcode|(?:verification|security|authentication|one[- ]time|login|verify)(?:\s+(?:code|pin|password))?|pin|code)\b(?:[ \t]+(?:is|was|of|number|sent|with|using|the|your|code|equals)){0,4}[ \t"'#:=–-]*)(?<!\d)\d{4,8}(?!\d|[./:-]\d)/gi, (_, prefix) => prefix + marker);
  apply('otp', /(?<![\w./:-])\d{4,8}(?!\d|[./:-]\d)([ \t]+(?:is[ \t]+)?(?:(?:your|the)[ \t]+)?(?:otp|passcode|(?:verification|one[- ]time|security|authentication|login) code|pin)\b)/gi, (_, suffix) => marker + suffix);
  apply('otp', /(?<![\w./:-])\d{4,8}(?!\d|[./:-]\d)([ \t]+(?:to (?:verify|authenticate)|is (?:your|the) (?:code|passcode))\b)/gi, (_, suffix) => marker + suffix);
  apply('otp', /(\bG-)\d{6}(?!\d)/g, (_, head) => head + marker);
  apply('otp', /((?:ओटीपी|ओ\.टी\.पी\.?|पासकोड|वेरिफिकेशन कोड|कोड|पिन)[ \t]*(?:है|:|-|=|है:)?[ \t]*)(?<!\d)\d{4,8}(?!\d)/gu, (_, head) => head + marker);
  return result(text, counts, 'text');
}

export function redactObject(obj) {
  const counts = new Map();
  const seen = new WeakSet();
  function visit(value, key, depth) {
    if (sensitiveKey.test(key) && !countKey.test(key) && (typeof value === 'string' || typeof value === 'number')) {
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
    if (value && typeof value === 'object') {
      if (depth >= MAX_DEPTH) return '[TRUNCATED]';
      if (seen.has(value)) return '[CIRCULAR]';
      seen.add(value);
      try {
        if (Array.isArray(value)) return value.map(v => visit(v, key, depth + 1));
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, k, depth + 1)]));
      } finally { seen.delete(value); }
    }
    return value;
  }
  return result(visit(obj, '', 0), counts, 'value');
}
