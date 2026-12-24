#!/usr/bin/env node
// Local billing sandbox: a temporary PostgreSQL, the real /api/v1 handler, the website, and either the real
// Dodo Payments TEST mode (when DODO_API_KEY etc. are set) or a built-in Dodo simulator with a checkout page.
//   node scripts/billing-sandbox.mjs            → http://127.0.0.1:4173/pricing/
//   onecontext against it: ONECONTEXT_API_URL=http://127.0.0.1:4173/api/v1 onecontext plan buy pro
// The simulator is also used by test/billing.test.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { signWebhook } from '../web/api/_lib/dodo.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PG_BIN = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/lib/postgresql/18/bin', '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin'].find((d) => fs.existsSync(path.join(d, 'initdb')));
const readBody = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c).toString('utf8'))); });
export const listen = (server, port = 0) => new Promise((r) => server.listen(port, '127.0.0.1', () => r(server.address().port)));

/** A throwaway PostgreSQL cluster (trust auth on 127.0.0.1). */
export function startPostgres() {
  if (!PG_BIN) throw new Error('PostgreSQL binaries (initdb, pg_ctl) not found');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-pg-'));
  const env = { ...process.env, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' };
  const init = spawnSync(path.join(PG_BIN, 'initdb'), ['-D', path.join(dir, 'data'), '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C'], { encoding: 'utf8', env });
  if (init.status !== 0) throw new Error(init.stderr);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const st = spawnSync(path.join(PG_BIN, 'pg_ctl'), ['-D', path.join(dir, 'data'), '-l', path.join(dir, 'log'), '-w', '-o', `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1`, 'start'], { encoding: 'utf8', env });
  if (st.status !== 0) throw new Error(st.stderr + fs.readFileSync(path.join(dir, 'log'), 'utf8'));
  return {
    url: `postgres://postgres@127.0.0.1:${port}/postgres?sslmode=disable`,
    stop: () => { spawnSync(path.join(PG_BIN, 'pg_ctl'), ['-D', path.join(dir, 'data'), '-m', 'immediate', 'stop']); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

/**
 * Dodo Payments simulator: POST /checkouts, GET/PATCH /subscriptions/:id, POST /subscriptions/:id/change-plan,
 * POST /customers/:id/customer-portal/session, and signed Standard Webhooks to our API when a customer pays.
 * GET /session/:id renders a checkout page ("Pay with test card") for browser testing.
 */
export function fakeDodo({ secret, products, apiKey = 'dodo_test_fake' }) {
  const sessions = new Map(), subs = new Map(), calls = [];
  let n = 0, apiUrl = null, selfUrl = null;
  const send = async (type, sub) => {
    const rawBody = JSON.stringify({ business_id: 'bus_test', type, timestamp: new Date().toISOString(), data: { payload_type: 'Subscription', ...sub } });
    const headers = signWebhook({ id: `msg_${++n}_${type}`, rawBody, secret });
    const res = await fetch(`${apiUrl}/webhooks/dodo`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: rawBody });
    return { status: res.status, json: await res.json(), headers, rawBody };
  };
  async function pay(sessionId, { email } = {}) {
    const s = sessions.get(sessionId);
    if (!s) throw new Error('unknown session ' + sessionId);
    const item = s.product_cart[0];
    const sub = {
      subscription_id: `sub_${++n}`, product_id: item.product_id, quantity: item.quantity, addons: item.addons || [], status: 'active',
      customer: { customer_id: `cus_${n}`, email: email || s.customer?.email || 'buyer@example.com', name: 'Test Buyer' },
      metadata: s.metadata, next_billing_date: new Date(Date.now() + 30 * 864e5).toISOString(), cancel_at_next_billing_date: false,
    };
    subs.set(sub.subscription_id, sub);
    s.paid = true;
    return send('subscription.active', sub);
  }
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const url = new URL(req.url, 'http://x');
    const reply = (code, data) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    // Browser checkout page (no API key: it is "Dodo's hosted checkout")
    let m = /^\/session\/(cks_\d+)$/.exec(url.pathname);
    if (m && req.method === 'GET') {
      const s = sessions.get(m[1]);
      if (!s) return reply(404, { message: 'no session' });
      const item = s.product_cart[0];
      const label = item.product_id === products[1] ? `Team × ${item.quantity} seats` : 'Pro';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><meta name=viewport content="width=device-width"><title>Checkout (simulated Dodo)</title><body style="font:15px system-ui;max-width:420px;margin:60px auto;padding:0 20px">
        <p style="color:#a00;font-weight:600">SIMULATED DODO CHECKOUT (local sandbox, no real charge)</p><h2>OneContext ${label}</h2>
        <form method=post action="/session/${m[1]}/pay"><label>Email <input name=email value="${(s.customer?.email || '').replace(/"/g, '')}" required style="width:100%;padding:8px"></label>
        <p>Card 4242 4242 4242 4242 · 06/32 · 123</p><button style="padding:10px 18px">Pay with test card</button></form>`);
    }
    m = /^\/session\/(cks_\d+)\/pay$/.exec(url.pathname);
    if (m && req.method === 'POST') {
      const email = new URLSearchParams(body).get('email');
      await pay(m[1], { email });
      res.writeHead(303, { location: sessions.get(m[1]).return_url + '&status=active' });
      return res.end();
    }
    calls.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
    if (req.headers.authorization !== `Bearer ${apiKey}`) return reply(401, { message: 'invalid api key' });
    if (req.method === 'POST' && url.pathname === '/checkouts') {
      const b = JSON.parse(body);
      if (!products.includes(b.product_cart?.[0]?.product_id)) return reply(422, { message: 'unknown product' });
      const id = `cks_${++n}`;
      sessions.set(id, b);
      return reply(200, { session_id: id, checkout_url: `${selfUrl || 'https://test.checkout.dodopayments.com'}/session/${id}` });
    }
    m = /^\/subscriptions\/([^/]+)(\/change-plan)?$/.exec(url.pathname);
    if (m && req.method === 'GET') return reply(200, subs.get(m[1]));
    if (m && !m[2] && req.method === 'PATCH') { const s = subs.get(m[1]); Object.assign(s, JSON.parse(body)); await send('subscription.updated', s); return reply(200, s); }
    if (m && m[2] && req.method === 'POST') {
      const s = subs.get(m[1]), b = JSON.parse(body);
      s.quantity = b.quantity; if (b.addons) s.addons = b.addons;
      await send('subscription.plan_changed', s);
      return reply(200, { invoice_id: 'inv_sim' });
    }
    if (req.method === 'GET' && url.pathname === '/payments') {
      const items = [...subs.values()].filter((s) => s.customer.customer_id === url.searchParams.get('customer_id'))
        .map((s) => ({ payment_id: 'pay_' + s.subscription_id, total_amount: 900, currency: 'USD', status: 'succeeded', created_at: new Date().toISOString(), subscription_id: s.subscription_id, customer: s.customer }));
      return reply(200, { items });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/invoices/payments/')) { res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end('%PDF-1.4 ' + url.pathname.split('/').pop()); }
    m = /^\/customers\/([^/]+)\/customer-portal\/session$/.exec(url.pathname);
    if (m && req.method === 'POST') return reply(200, { link: `https://test.customer.dodopayments.com/${m[1]}` });
    reply(404, { message: 'not found' });
  });
  return {
    server, calls, subs, sessions, send, pay,
    set api(u) { apiUrl = u; },
    set self(u) { selfUrl = u; },
  };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json' };
/** Serve web/ like Vercel: /api/v1/* → handler, static files with directory index.html. */
export function siteServer(handler) {
  const web = path.join(ROOT, 'web');
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/v1/')) return handler(req, res);
    const to = JSON.parse(fs.readFileSync(path.join(web, 'vercel.json'), 'utf8')).redirects.find((r) => r.source === url.pathname);
    if (to) { res.writeHead(307, { location: to.destination }); return res.end(); }
    let file = path.join(web, decodeURIComponent(url.pathname));
    if (!file.startsWith(web)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { createApp } = await import('../web/api/_lib/app.mjs');
  const port = Number(process.env.PORT) || 4173;
  const site = `http://127.0.0.1:${port}`;
  const real = !!process.env.DODO_API_KEY;
  const pg = process.env.DATABASE_URL ? null : startPostgres();
  const env = {
    ...process.env, DATABASE_URL: process.env.DATABASE_URL || pg.url, SITE_URL: site, ONECONTEXT_SECRET: process.env.ONECONTEXT_SECRET || 'sandbox-secret',
  };
  let dodo = null;
  if (!real) {
    Object.assign(env, { DODO_API_KEY: 'dodo_test_fake', DODO_WEBHOOK_SECRET: 'whsec_' + Buffer.from('sandbox').toString('base64'), DODO_PRODUCT_PRO: 'pdt_pro_sim', DODO_PRODUCT_TEAM: 'pdt_team_sim' });
    dodo = fakeDodo({ secret: env.DODO_WEBHOOK_SECRET, products: [env.DODO_PRODUCT_PRO, env.DODO_PRODUCT_TEAM] });
    const dport = await listen(dodo.server);
    env.DODO_API_BASE = `http://127.0.0.1:${dport}`;
    dodo.self = env.DODO_API_BASE;
    dodo.api = `${site}/api/v1`;
  }
  const mails = [];
  const app = createApp({ env, mailTransport: real && process.env.WAITLIST_SMTP_USER ? undefined : async (m) => { mails.push(m); console.log(`[mail] to ${m.to}: ${m.subject}`); } });
  await listen(siteServer(app), port);
  console.log(`OneContext billing sandbox (${real ? 'REAL Dodo test mode' : 'simulated Dodo'}): ${site}/pricing/`);
  console.log(`CLI: ONECONTEXT_API_URL=${site}/api/v1 onecontext plan buy pro`);
  const stop = () => { pg?.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
