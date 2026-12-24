// The account card: opens over the page you are on (Account in the nav, or #account). No separate page.
(() => {
  const base = new URL('.', document.currentScript.src).href;
  const loggedIn = () => /(^|; )oc_in=1/.test(document.cookie);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const day = (v) => v ? new Date(v).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const when = (v) => v ? new Date(v).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
  const cap = (s) => String(s || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const OS = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
  const CSS = `
  .oca { width:min(560px, calc(100vw - 24px)); max-height:min(760px, calc(100dvh - 24px)); margin:auto; padding:0; overflow:auto; overscroll-behavior:contain; background:#101012; color:#ececef; border:1px solid rgba(255,255,255,.18); font:400 14px/1.5 "Geist",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
  .oca::backdrop { background:rgba(0,0,0,.66); }
  .oca * { box-sizing:border-box; }
  .oca [hidden] { display:none !important; }
  .oca header { position:sticky; top:0; z-index:1; display:flex; align-items:flex-start; justify-content:space-between; gap:16px; padding:22px 24px 16px; background:#101012; border-bottom:1px solid rgba(255,255,255,.09); }
  .oca h2 { margin:0; font-size:19px; font-weight:500; line-height:1.3; letter-spacing:-.01em; overflow-wrap:anywhere; }
  .oca h3 { margin:22px 0 4px; font:500 11px/1.5 "Geist Mono",ui-monospace,Menlo,monospace; letter-spacing:.1em; text-transform:uppercase; color:#82858e; }
  .oca .oca-in { padding:2px 24px 22px; }
  .oca .oca-row { display:flex; align-items:center; justify-content:space-between; gap:14px; padding:11px 0; border-bottom:1px solid rgba(255,255,255,.09); }
  .oca .oca-row > div:first-child { min-width:0; overflow-wrap:anywhere; }
  .oca .oca-row small, .oca .oca-mut { display:block; margin:0; color:#82858e; font-size:12.5px; }
  .oca .oca-mut { padding:10px 0; }
  .oca .oca-end { display:flex; align-items:center; gap:12px; flex:none; font:400 13px "Geist Mono",ui-monospace,Menlo,monospace; }
  .oca .oca-tag { margin-left:8px; padding:1px 6px; border:1px solid rgba(255,255,255,.18); color:#7ea895; font:400 11px "Geist Mono",ui-monospace,Menlo,monospace; white-space:nowrap; }
  .oca .oca-tag.oca-warn { color:#d8a35d; }
  .oca .oca-b { display:inline-block; padding:7px 12px; background:transparent; color:#ececef; border:1px solid rgba(255,255,255,.18); font:500 12.5px "Geist",-apple-system,sans-serif; text-decoration:none; white-space:nowrap; cursor:pointer; }
  .oca .oca-b:hover { border-color:rgba(255,255,255,.4); } .oca .oca-b:disabled { opacity:.5; cursor:default; }
  .oca .oca-x { width:34px; height:34px; padding:0; font-size:18px; line-height:1; flex:none; }
  .oca :focus-visible { outline:2px solid #7ea895; outline-offset:2px; }
  .oca .oca-msg { padding:14px 0 0; margin:0; color:#d8a35d; font-size:13.5px; }
  .oca footer { display:flex; align-items:center; justify-content:space-between; gap:14px; padding-top:18px; color:#82858e; font-size:12.5px; }
  .oca footer a { color:#b6b8bf; text-decoration:underline; text-underline-offset:3px; }
  @media (max-width:520px) { .oca header { padding:18px 16px 14px; } .oca .oca-in { padding:2px 16px 18px; } }`;
  let box, ui;

  function row(title, sub, end, tags = []) {
    const r = el('div', 'oca-row'), l = el('div'); l.append(el('span', '', title));
    for (const [text, warn] of tags) l.append(el('span', 'oca-tag' + (warn ? ' oca-warn' : ''), text));
    if (sub) l.append(el('small', '', sub));
    r.append(l);
    if (end) { const e = el('div', 'oca-end'); e.append(...[].concat(end)); r.append(e); }
    return r;
  }
  const say = (t) => { ui.msg.textContent = t; ui.msg.hidden = !t; };
  const toLogin = () => { document.cookie = 'oc_in=; Path=/; Max-Age=0'; location.href = base + 'login/'; };
  async function api(path, body) {
    const r = await fetch(base + 'api/v1/' + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { toLogin(); throw new Error('Log in again'); }
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again.');
    return j;
  }
  function button(label, fn) {
    const b = el('button', 'oca-b', label); b.type = 'button';
    b.onclick = async () => { b.disabled = true; say(''); try { await fn(); } catch (e) { say(e.message); box.scrollTop = 0; } b.disabled = false; };
    return b;
  }
  function money(p) {
    try { const f = new Intl.NumberFormat(undefined, { style: 'currency', currency: p.currency }); return f.format(p.amount / 10 ** f.resolvedOptions().maximumFractionDigits); } catch { return p.amount / 100 + ' ' + p.currency; }
  }
  async function invoice(id) {
    const r = await fetch(base + 'api/v1/account/invoice?id=' + encodeURIComponent(id));
    if (r.status === 401) return toLogin();
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The bill could not be downloaded. Try again.');
    const a = el('a'); a.href = URL.createObjectURL(await r.blob()); a.download = 'onecontext-' + id + '.pdf';
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  function build() {
    document.head.append(el('style', '', CSS));
    box = el('dialog', 'oca'); box.setAttribute('aria-labelledby', 'oca-h');
    const head = el('header'), id = el('div'), h = el('h2', '', 'Your account'), mail = el('small', 'oca-mut'); h.id = 'oca-h'; mail.style.padding = '0';
    const x = el('button', 'oca-b oca-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.onclick = () => box.close();
    id.append(h, mail); head.append(id, x);
    const inner = el('div', 'oca-in'), msg = el('p', 'oca-msg'), body = el('div'); msg.setAttribute('role', 'status');
    const plans = el('div'), bills = el('div'), sessions = el('div'), foot = el('footer'), links = el('span');
    const pv = el('a', '', 'Privacy'); pv.href = base + 'privacy/'; const help = el('a', '', 'Help'); help.href = 'mailto:hello@wecre8agency.com';
    links.append(pv, ' · ', help);
    foot.append(links, button('Log out', async () => { await api('account/logout', {}); location.href = base; }));
    body.append(el('h3', '', 'Plan'), plans, el('h3', '', 'Bills'), bills, el('h3', '', 'Signed-in sessions'), sessions, foot);
    inner.append(msg, body); box.append(head, inner); document.body.append(box);
    box.addEventListener('click', (e) => { if (e.target === box) box.close(); });
    box.addEventListener('close', () => { if (location.hash === '#account') history.replaceState(null, '', location.pathname + location.search); });
    ui = { h, mail, msg, body, plans, bills, sessions };
  }

  async function load() {
    const d = await api('account');
    ui.h.textContent = d.user.name || 'Your account';
    ui.mail.textContent = d.user.email + ' · ' + d.user.id + ' · since ' + day(d.user.createdAt);
    const see = el('a', 'oca-b', 'See plans'); see.href = base + '#pricing'; see.onclick = () => box.close();
    ui.plans.replaceChildren(...(d.plans.length ? d.plans.map((p) => {
      const end = p.periodEnd ? (p.cancelAtPeriodEnd ? 'Ends ' : 'Renews ') + day(p.periodEnd) : 'Since ' + day(p.since);
      const price = p.role === 'owner' && p.priceUsd ? ' · $' + p.priceUsd + ' / ' + p.unit : '';
      return row(p.plan, end + price + (p.seats > 1 ? ' · ' + p.seats + ' seats' : '') + (p.role !== 'owner' ? ' · you are ' + p.role : ''),
        p.billing ? button('Manage billing', async () => { location.href = (await api('account/portal', { id: p.id })).url; }) : null,
        [[cap(p.status), p.status !== 'active'], ...(p.test ? [['Test', true]] : [])]);
    }) : [row('Free', 'Bought with another email? Log in with that Google account.', see)]));
    ui.sessions.replaceChildren(...d.sessions.map((s) => row(s.kind === 'web' ? (s.os || 'Browser') : 'Terminal' + (s.os ? ' on ' + (OS[s.os] || s.os) : ''),
      'Last used ' + when(s.lastUsedAt), s.current ? null : button('Sign out', async () => { await api('account/sessions/revoke', { id: s.id }); await load(); }), s.current ? [['This browser']] : [])));
    ui.body.hidden = false; say('');
  }
  async function bills() {
    try {
      const d = await api('account/payments');
      ui.bills.replaceChildren(...d.payments.map((p) => row(day(p.createdAt), money(p),
        p.status === 'succeeded' ? button('Download', () => invoice(p.id)) : null, [[p.status === 'succeeded' ? 'Paid' : cap(p.status), p.status !== 'succeeded']])));
      if (d.unavailable) ui.bills.append(el('p', 'oca-mut', 'Some bills could not be loaded. Try again later.'));
      else if (!d.payments.length) ui.bills.append(el('p', 'oca-mut', 'No bills yet.'));
    } catch (e) { ui.bills.replaceChildren(el('p', 'oca-mut', 'Bills could not be loaded: ' + e.message)); }
  }
  function open() {
    if (!loggedIn()) { location.href = base + 'login/'; return; }
    if (!box) build();
    if (box.open) return;
    ui.body.hidden = true; say('Loading...'); ui.bills.replaceChildren(el('p', 'oca-mut', 'Loading...'));
    box.showModal();
    load().then(bills).catch((e) => say(e.message));
  }

  document.querySelectorAll('[data-login]').forEach((a) => {
    if (loggedIn()) { a.textContent = 'Account'; a.setAttribute('href', '#account'); }
    a.addEventListener('click', (e) => { if (loggedIn()) { e.preventDefault(); open(); } });
  });
  const fromHash = () => { if (location.hash === '#account') open(); };
  addEventListener('hashchange', fromHash); fromHash();
})();
