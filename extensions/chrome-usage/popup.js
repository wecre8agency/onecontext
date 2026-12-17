/* OneContext Usage Tracker popup. Every number shown here comes live from the local daemon
   (GET /api/usage) or from this browser's last-seen cache. Nothing is hardcoded. */
const DEFAULT_PORT = 41973;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const tk = (n) => { n = Number(n) || 0; const f = (v, d) => String(+v.toFixed(d)); return n >= 1e9 ? f(n / 1e9, 2) + 'B' : n >= 1e8 ? f(n / 1e6, 0) + 'M' : n >= 1e6 ? f(n / 1e6, 1) + 'M' : n >= 1e4 ? f(n / 1e3, 0) + 'k' : n >= 1e3 ? f(n / 1e3, 1) + 'k' : String(Math.round(n)); };
const fnum = (n) => { n = Number(n) || 0; return n.toLocaleString('en-US', { maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }); };
const ago = (t) => { const ms = Date.now() - new Date(t).getTime(); if (!Number.isFinite(ms)) return ''; const m = Math.max(0, Math.round(ms / 6e4)); return m < 1 ? 'just now' : m < 60 ? m + 'm ago' : m < 1440 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + 'd ago'; };

let port = DEFAULT_PORT;
const base = () => `http://127.0.0.1:${port}`;
const store = {
  async get(k) { try { return (await chrome.storage.local.get(k))[k]; } catch { return undefined; } },
  async set(o) { try { await chrome.storage.local.set(o); } catch { /* ignore */ } },
};

function say(text, kind) { const m = $('#msg'); m.textContent = text || ''; m.className = 'msg' + (kind ? ' ' + kind : ''); }
function setConn(online) {
  const c = $('#conn'); c.classList.toggle('on', online === true); c.classList.toggle('off', online === false);
  $('#connTxt').textContent = `127.0.0.1:${port} ${online === true ? 'online' : online === false ? 'offline' : ''}`.trim();
}

function platValue(p, raw) {
  const e = raw ? (s) => String(s) : esc;
  const unit = p.creditsUnit || 'credits', has = Number.isFinite(p.creditsRemaining), tot = Number(p.creditsTotal) || 0;
  if (!has) return e(p.note || 'No balance reported');
  if (unit === '%') return `${fnum(p.creditsRemaining)}% left`;
  if (unit === '$' || /^usd$/i.test(unit)) return `$${fnum(p.creditsRemaining)}${tot ? ' / $' + fnum(tot) : ''}`;
  return `${fnum(p.creditsRemaining)}${tot ? ' / ' + fnum(tot) : ''} ${e(unit)}`;
}
function platIcon(p, favs) {
  const key = ocLogoKey(p.id) || ocLogoKey(p.platform) || ocLogoKey(p.domain);
  if (key) return ocLogo(key, p.platform, 16);
  const fav = favs[slug(p.platform)];
  if (fav) return `<img class="fav" src="${esc(fav)}" alt="" data-fallback="${esc(p.platform)}">`;
  return ocLogo('', p.platform, 16);
}

function paintAgents(d) {
  const el = $('#agents'), agents = [...((d && d.byAgent) || [])].filter((a) => a.totalTokens > 0).sort((a, b) => b.totalTokens - a.totalTokens);
  $('#agN').textContent = d ? `${tk(d.totals && d.totals.totalTokens)} total` : '';
  if (!d) { el.innerHTML = '<div class="empty">Daemon offline. Start OneContext, then reopen this popup.</div>'; return; }
  if (!agents.length) { el.innerHTML = '<div class="empty">No local agent usage recorded in the last 7 days.</div>'; return; }
  el.innerHTML = agents.slice(0, 5).map((a) => `<div class="row">${ocLogo(ocLogoKey(a.agent) || ocLogoKey(a.label), a.label, 16)}<span class="rn" title="${esc(a.label)}">${esc(a.label)}</span><span class="rv">${tk(a.totalTokens)}<small>${fnum(a.calls)} calls</small></span></div>`).join('');
}
function paintPlats(list, favs, cached) {
  const el = $('#plats');
  $('#plN').textContent = list.length ? (cached ? 'cached' : `${list.length} tracked`) : '';
  if (!list.length) { el.innerHTML = '<div class="empty">Nothing tracked yet. Open Higgsfield, Morphic, Runway or any AI site, or use Scan This Tab.</div>'; return; }
  el.innerHTML = list.map((p) => `<div class="row">${platIcon(p, favs)}<span class="rn" title="${esc(p.domain || p.platform)}">${esc(p.platform)}${p.plan ? `<span class="badge">${esc(p.plan)}</span>` : ''}</span><span class="rv">${platValue(p)}<small>${esc(ago(p.observedAt || p.at))}</small></span></div>`).join('');
}

let busy = false;
async function refresh() {
  if (busy) return;
  busy = true;
  const seen = (await store.get('lastSeen')) || {};
  const favs = {};
  Object.values(seen).forEach((s) => { if (s.favicon) favs[slug(s.platform)] = s.favicon; });
  try {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 3000);
    const res = await fetch(`${base()}/api/usage?range=7d`, { signal: ctl.signal });
    clearTimeout(t);
    if (!res.ok) throw new Error(String(res.status));
    const d = await res.json();
    setConn(true); paintAgents(d); paintPlats(d.platforms || [], favs, false);
  } catch {
    setConn(false); paintAgents(null);
    paintPlats(Object.values(seen).map((s) => ({ ...s, id: slug(s.platform), observedAt: s.at })), favs, true);
  }
  busy = false;
}

async function scan() {
  const btn = $('#scanBtn');
  btn.disabled = true; say('Scanning this tab...');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/^https?:/.test(tab.url || '')) { say('Open a website tab first.', 'bad'); btn.disabled = false; return; }
    let r;
    try { r = await chrome.tabs.sendMessage(tab.id, { type: 'scanNow' }); }
    catch {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      r = await chrome.tabs.sendMessage(tab.id, { type: 'scanNow' });
    }
    if (!r || !r.found) say(`No credit readout visible on ${(r && r.platform) || 'this page'}. Open its billing or usage view, or use Quick manual log.`, 'bad');
    else if (r.offline || r.sent === false) say(`Read ${r.snap.platform}, but OneContext is offline on port ${port}.`, 'bad');
    else say(`Found ${r.snap.platform}: ${platValue(r.snap, true)}`, 'ok');
  } catch (e) { say('Could not scan this tab: ' + (e && e.message ? e.message : 'blocked page'), 'bad'); }
  btn.disabled = false;
  refresh();
}

$('#scanBtn').addEventListener('click', scan);
$('#openBtn').addEventListener('click', () => chrome.tabs.create({ url: base() }));
$('#logBtn').addEventListener('click', () => {
  const f = $('#logForm'), open = f.hidden;
  f.hidden = !open;
  $('#logBtn').setAttribute('aria-expanded', String(open));
  $('#logSign').textContent = open ? '-' : '+';
  if (open) $('#lgPlat').focus();
});
$('#logForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const platform = $('#lgPlat').value.trim(), raw = $('#lgRem').value.trim().replace(/,/g, ''), unit = $('#lgUnit').value.trim() || 'credits';
  const rem = Number(raw);
  if (!platform) { say('Enter a platform name.', 'bad'); return; }
  if (raw === '' || !Number.isFinite(rem) || rem < 0) { say('Remaining must be a number.', 'bad'); return; }
  const r = await chrome.runtime.sendMessage({ type: 'log', snapshot: { platform, creditsRemaining: rem, creditsUnit: unit } });
  if (r && r.ok) { say(`Saved ${platform}.`, 'ok'); $('#lgPlat').value = ''; $('#lgRem').value = ''; refresh(); }
  else say(r && r.offline ? `OneContext is offline on port ${port}.` : 'Could not save.', 'bad');
});
$('#portBtn').addEventListener('click', async () => {
  const p = Number($('#port').value);
  if (!Number.isInteger(p) || p < 1 || p > 65535) { say('Port must be 1 to 65535.', 'bad'); return; }
  port = p;
  await store.set({ port: p });
  say(`Port set to ${p}.`, 'ok'); setConn(undefined); refresh();
});
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img && img.tagName === 'IMG' && img.dataset.fallback !== undefined) {
    const t = document.createElement('span');
    t.innerHTML = ocLogo('', img.dataset.fallback, 16);
    img.replaceWith(t.firstChild);
  }
}, true);

(async () => {
  const p = Number(await store.get('port'));
  if (Number.isInteger(p) && p > 0 && p < 65536) port = p;
  $('#port').value = String(port);
  setConn(undefined);
  await refresh();
  setInterval(refresh, 8000);
})();
