/* OneContext Usage Tracker: privacy-first passive credit reader.
   Reads only short visible labels (<= 80 chars) from buttons, links, spans, divs and paragraphs.
   Never touches inputs, chat messages, cookies, storage or emails. Sends only to the background worker. */
(() => {
  if (window.__ocUsageLoaded) return;
  window.__ocUsageLoaded = true;

  const KNOWN = [
    [/(^|\.)higgsfield\.ai$/, 'Higgsfield'], [/(^|\.)morphic\.(com|studio)$/, 'Morphic'], [/(^|\.)chatgpt\.com$/, 'ChatGPT'],
    [/(^|\.)claude\.ai$/, 'Claude'], [/(^|\.)runwayml\.com$/, 'Runway'], [/(^|\.)cursor\.com$/, 'Cursor'],
    [/(^|\.)klingai\.com$/, 'Kling'], [/(^|\.)midjourney\.com$/, 'Midjourney'], [/(^|\.)elevenlabs\.io$/, 'ElevenLabs'],
    [/(^|\.)suno\.com$/, 'Suno'], [/(^|\.)openrouter\.ai$/, 'OpenRouter'], [/(^|\.)v0\.dev$/, 'v0'],
    [/(^|\.)lovable\.dev$/, 'Lovable'], [/(^|\.)perplexity\.ai$/, 'Perplexity'],
  ];
  const host = location.hostname.toLowerCase();
  const known = (KNOWN.find(([re]) => re.test(host)) || [])[1] || '';
  const fallbackName = () => {
    const parts = host.replace(/^www\./, '').split('.');
    const main = parts.length > 1 ? parts[parts.length - 2] : parts[0];
    return main ? main.charAt(0).toUpperCase() + main.slice(1) : host;
  };
  const platformName = () => known || fallbackName();

  const SKIP = 'textarea,input,select,[contenteditable],[role="textbox"],[data-message-author-role],[class*="message" i],[class*="prose" i],article,pre,code,script,style,noscript';
  const PROMO = /\b(buy|get|upgrade|earn|unlock|per month|\/\s*mo|a month|for \$|from \$|free trial|save \d+%|off)\b/i;
  const NUM = '(\\d[\\d,]*(?:\\.\\d+)?)\\s*([kKmM])?';
  const parseNum = (n, suf) => {
    const v = parseFloat(String(n).replace(/,/g, ''));
    if (!Number.isFinite(v)) return undefined;
    return suf ? v * (/k/i.test(suf) ? 1e3 : 1e6) : v;
  };
  const UNIT = '(credits?|cr|tokens?|requests?|generations?|messages?)';
  const RES = [
    { rank: 5, re: new RegExp(NUM + '\\s*(?:\\/|of)\\s*' + NUM + '\\s*' + UNIT + '\\b', 'i'), f: (m) => ({ creditsRemaining: parseNum(m[1], m[2]), creditsTotal: parseNum(m[3], m[4]), creditsUnit: unit(m[5]) }) },
    { rank: 4, re: new RegExp('\\b' + UNIT + '\\s*(?:left|remaining|balance)?\\s*[:\\-]\\s*' + NUM, 'i'), f: (m) => ({ creditsRemaining: parseNum(m[2], m[3]), creditsUnit: unit(m[1]) }) },
    { rank: 3, re: new RegExp('^' + NUM + '\\s*' + UNIT + '(?:\\s*(?:left|remaining|available))?$', 'i'), f: (m) => ({ creditsRemaining: parseNum(m[1], m[2]), creditsUnit: unit(m[3]) }) },
    { rank: 3, re: new RegExp('\\b' + NUM + '\\s*' + UNIT + '\\s*(?:left|remaining|available)\\b', 'i'), f: (m) => ({ creditsRemaining: parseNum(m[1], m[2]), creditsUnit: unit(m[3]) }) },
    { rank: 2, re: /\bbalance\s*:?\s*\$\s*(\d[\d,]*(?:\.\d+)?)/i, f: (m) => ({ creditsRemaining: parseNum(m[1]), creditsUnit: '$' }) },
    { rank: 2, re: /\$\s*(\d[\d,]*(?:\.\d+)?)\s*(?:remaining|left|balance|available)\b/i, f: (m) => ({ creditsRemaining: parseNum(m[1]), creditsUnit: '$' }) },
    { rank: 1, re: /\b(\d{1,3}(?:\.\d+)?)\s*%\s*(used|left|remaining)\b/i, f: (m) => { const v = parseFloat(m[1]); return /used/i.test(m[2]) ? { creditsRemaining: Math.max(0, 100 - v), creditsTotal: 100, creditsUnit: '%' } : { creditsRemaining: v, creditsTotal: 100, creditsUnit: '%' }; } },
  ];
  function unit(u) { u = String(u || 'credits').toLowerCase(); return u === 'cr' || u.startsWith('credit') ? 'credits' : u.replace(/s$/, '') + 's'; }

  const visible = (el) => !!(el.getClientRects && el.getClientRects().length);
  const inChrome = (el) => !!el.closest('header,nav,aside,[role="navigation"],[role="banner"],button,[class*="credit" i],[class*="balance" i],[class*="usage" i],[class*="billing" i]');
  const onBilling = /billing|usage|credit|account|subscription|plan|settings/i.test(location.pathname);

  function favicon() {
    try {
      const l = document.querySelector('link[rel~="icon"],link[rel="shortcut icon"],link[rel="apple-touch-icon"]');
      const h = l && l.href;
      if (h && h.length <= 20000 && /^(https?:|data:image)/.test(h)) return h;
    } catch { /* ignore */ }
    return undefined;
  }

  function scan() {
    let best = null;
    const els = document.querySelectorAll('button,a,span,div,p,li');
    for (const el of els) {
      if (el.childElementCount > 6) continue;
      const raw = el.textContent;
      if (!raw || raw.length > 90) continue;
      const text = raw.replace(/\s+/g, ' ').trim();
      if (!text || text.length > 80 || !/\d/.test(text) || PROMO.test(text)) continue;
      if (el.closest(SKIP) || !visible(el)) continue;
      for (const r of RES) {
        const m = text.match(r.re);
        if (!m) continue;
        const v = r.f(m);
        if (v.creditsRemaining === undefined || (v.creditsTotal !== undefined && v.creditsTotal < v.creditsRemaining)) continue;
        const score = r.rank * 10 + (inChrome(el) ? 4 : 0) + (onBilling ? 3 : 0) - Math.min(text.length, 80) / 100;
        if (!best || score > best.score) best = { score, v, text };
        break;
      }
    }
    if (!best) return null;
    const snap = { platform: platformName(), domain: host.replace(/^www\./, ''), ...best.v, favicon: favicon() };
    Object.keys(snap).forEach((k) => snap[k] === undefined && delete snap[k]);
    return snap;
  }

  let lastSig = '';
  const send = (snap, force) => new Promise((resolve) => {
    try { chrome.runtime.sendMessage({ type: 'snapshot', snapshot: snap, force }, (r) => { void chrome.runtime.lastError; resolve(r || { ok: false }); }); }
    catch { resolve({ ok: false }); }
  });

  async function run(force) {
    const snap = scan();
    if (!snap) return { found: false, platform: platformName() };
    const sig = JSON.stringify([snap.platform, snap.creditsRemaining, snap.creditsTotal, snap.creditsUnit]);
    if (!force && sig === lastSig) return { found: true, unchanged: true, snap };
    lastSig = sig;
    const r = await send(snap, force);
    return { found: true, snap, sent: !!r.ok, offline: !!r.offline };
  }

  chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (msg && msg.type === 'scanNow') { run(true).then(sendResponse); return true; }
    return false;
  });

  /* Passive mode only on known AI sites. Other sites are scanned only when the popup asks. */
  if (known) {
    let timer = 0;
    const later = () => { if (timer) return; timer = setTimeout(() => { timer = 0; if (document.visibilityState === 'visible') run(false); }, 4000); };
    setTimeout(() => run(false), 2500);
    setTimeout(() => run(false), 9000);
    setInterval(later, 90000);
    try { new MutationObserver(later).observe(document.body || document.documentElement, { childList: true, subtree: true, characterData: true }); } catch { /* ignore */ }
  }
})();
