/* OneContext Usage Tracker: background service worker.
   Receives credit snapshots from content.js and the popup, remembers the last one seen,
   and posts it to the local OneContext daemon. Fail-silent when the daemon is offline. */
const DEFAULT_PORT = 41973;
const REPOST_MS = 10 * 60 * 1000;

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const num = (v) => (v === null || v === undefined || v === '' ? undefined : Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) < 1e12 ? Number(v) : undefined);
const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined);

async function getPort() {
  try {
    const { port } = await chrome.storage.local.get('port');
    const p = Number(port);
    return Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_PORT;
  } catch { return DEFAULT_PORT; }
}

function clean(s) {
  if (!s || typeof s !== 'object') return null;
  const platform = str(s.platform, 40);
  if (!platform) return null;
  const out = { platform };
  const domain = str(s.domain, 80); if (domain) out.domain = domain;
  const rem = num(s.creditsRemaining), tot = num(s.creditsTotal);
  if (rem !== undefined) out.creditsRemaining = rem;
  if (tot !== undefined) out.creditsTotal = tot;
  const unit = str(s.creditsUnit, 16); if (unit) out.creditsUnit = unit;
  const plan = str(s.plan, 24); if (plan) out.plan = plan;
  const note = str(s.note, 120); if (note) out.note = note;
  if (rem === undefined && tot === undefined && !note) return null;
  return out;
}

async function post(snap) {
  const port = await getPort();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/usage/platform`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(snap) });
    return { ok: res.ok, status: res.status };
  } catch { return { ok: false, offline: true }; }
}

async function handle(raw, opts) {
  const snap = clean(raw);
  if (!snap) return { ok: false, error: 'nothing to send' };
  const id = slug(snap.platform), sig = JSON.stringify(snap), now = Date.now();
  let seen = {};
  try { seen = (await chrome.storage.local.get('lastSeen')).lastSeen || {}; } catch { /* storage unavailable */ }
  const prev = seen[id];
  if (!opts.force && prev && prev.sig === sig && now - prev.postedAt < REPOST_MS) return { ok: true, skipped: true };
  const r = await post(snap);
  seen[id] = { ...snap, sig, at: now, postedAt: r.ok ? now : 0, favicon: str(raw.favicon, 20000) || (prev && prev.favicon) || undefined };
  try { await chrome.storage.local.set({ lastSeen: seen }); } catch { /* ignore */ }
  return { ...r, platform: snap.platform };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'snapshot') { handle(msg.snapshot, { force: !!msg.force }).then(sendResponse, () => sendResponse({ ok: false })); return true; }
  if (msg.type === 'log') { handle(msg.snapshot, { force: true }).then(sendResponse, () => sendResponse({ ok: false })); return true; }
  return false;
});
