// Website account: session cookie, plans, bills and sessions against real PostgreSQL. Google itself is never
// simulated: the test starts from a stored session, the way the callback leaves it. Dodo is the local sandbox.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../web/api/_lib/app.mjs';
import { browserLabel } from '../web/api/_lib/auth.mjs';
import { sha256hex, withDb } from '../web/api/_lib/store.mjs';
import { PG_BIN, fakeDodo, listen, startPostgres } from '../scripts/billing-sandbox.mjs';

test('browserLabel names the browser and system', () => {
  assert.equal(browserLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0 Safari/537.36'), 'Chrome on macOS');
  assert.equal(browserLabel(''), 'Browser');
});

test('account page API: own plans, bills and sessions only', { skip: !PG_BIN && 'PostgreSQL not installed', timeout: 120000 }, async (t) => {
  const pg = startPostgres();
  t.after(() => pg.stop());
  const secret = 'whsec_' + Buffer.from('x'.repeat(24)).toString('base64');
  const dodo = fakeDodo({ secret, products: ['pdt_pro', 'pdt_team'] });
  const site = 'https://onecontext.example';
  const env = { DATABASE_URL: pg.url, ONECONTEXT_SECRET: 's', SITE_URL: site, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'x', DODO_API_KEY: 'dodo_test_fake', DODO_WEBHOOK_SECRET: secret,
    DODO_PRODUCT_PRO: 'pdt_pro', DODO_PRODUCT_TEAM: 'pdt_team', DODO_API_BASE: `http://127.0.0.1:${await listen(dodo.server)}` };
  const server = http.createServer(createApp({ env, mailTransport: async () => {} }));
  const api = `http://127.0.0.1:${await listen(server)}/api/v1`;
  dodo.api = api;
  t.after(() => { server.close(); dodo.server.close(); });

  const buy = async (email) => {
    const r = await (await fetch(`${api}/checkout`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'pro', email, claim: sha256hex(email) }) })).json();
    await dodo.pay([...dodo.sessions.keys()].at(-1), { email });
    return r;
  };
  await buy('Ann@example.com');
  await buy('bob@example.com');
  const day = 864e5;
  await withDb(pg.url, async (c) => {
    await c.query(`INSERT INTO oc_users (id, email, name, google_sub) VALUES ('usr_a', 'ann@example.com', 'Ann', 'a'), ('usr_b', 'bob@example.com', 'Bob', 'b')`);
    const add = (tok, u, kind, exp) => c.query(`INSERT INTO oc_user_tokens (token_hash, user_id, kind, os, expires_at) VALUES ($1, $2, $3, 'darwin', $4)`, [sha256hex(tok), u, kind, exp]);
    await add('oc_user_web', 'usr_a', 'web', new Date(Date.now() + day).toISOString());
    await add('oc_user_old', 'usr_a', 'web', new Date(Date.now() - day).toISOString());
    await add('oc_user_cli', 'usr_a', 'cli', null);
    await add('oc_user_bob', 'usr_b', 'cli', null);
  });
  const get = (path, tok) => fetch(`${api}/${path}`, { headers: tok ? { cookie: `oc_session=${tok}` } : {} });
  const post = (path, body, origin = site, tok = 'oc_user_web') => fetch(`${api}/${path}`, { method: 'POST', headers: { cookie: `oc_session=${tok}`, 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });

  for (const tok of [null, 'oc_user_old', 'oc_user_cli', 'oc_user_nope']) assert.equal((await get('account', tok)).status, 401, `refused: ${tok}`);
  const me = await (await get('account', 'oc_user_web')).json();
  assert.equal(me.user.id, 'usr_a');
  assert.equal(me.plans.length, 1, 'only the plan bought with this email, any letter case');
  assert.equal(me.plans[0].plan, 'Pro');
  assert.ok(me.plans[0].periodEnd && me.plans[0].billing && me.plans[0].test);
  assert.deepEqual(me.sessions.map((s) => s.kind).sort(), ['cli', 'web']);
  assert.ok(!JSON.stringify(me).includes(sha256hex('oc_user_cli')), 'token hashes stay on the server');

  const bills = await (await get('account/payments', 'oc_user_web')).json();
  assert.deepEqual([bills.payments.length, bills.payments[0].amount, bills.unavailable], [1, 900, false]);
  const pdf = await get('account/invoice?id=' + bills.payments[0].id, 'oc_user_web');
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.match(pdf.headers.get('content-disposition'), /attachment; filename="onecontext-pay_/);
  assert.equal(await pdf.text(), '%PDF-1.4 ' + bills.payments[0].id);
  const bobSub = [...dodo.subs.values()].find((s) => s.customer.email === 'bob@example.com').subscription_id;
  assert.equal((await get('account/invoice?id=pay_' + bobSub, 'oc_user_web')).status, 404, "never someone else's bill");
  assert.equal((await get('account/invoice?id=' + bills.payments[0].id)).status, 401);
  const join = (b) => fetch(`${api}/waitlist`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  assert.deepEqual([(await join({ email: 'Z@example.com', plan: 'pro' })).status, (await join({ email: 'z@example.com', plan: 'pro' })).status, (await join({ email: 'nope', plan: 'pro' })).status], [200, 200, 400]);
  assert.equal(await withDb(pg.url, async (c) => (await c.query('SELECT count(*)::int AS n FROM oc_waitlist')).rows[0].n), 1);
  assert.match((await (await post('account/portal', { id: me.plans[0].id })).json()).url, /customer\.dodopayments/);
  const bobs = await withDb(pg.url, async (c) => (await c.query(`SELECT id FROM oc_accounts WHERE email = 'bob@example.com'`)).rows[0].id);
  assert.equal((await post('account/portal', { id: bobs })).status, 404, "never someone else's billing");

  assert.equal((await post('account/logout', {}, 'https://evil.example')).status, 403);
  assert.equal((await post('account/logout', {}, null)).status, 403);
  const cli = me.sessions.find((s) => s.kind === 'cli');
  await post('account/sessions/revoke', { id: sha256hex('oc_user_bob').slice(0, 16) });
  assert.equal((await fetch(`${api}/auth/me`, { headers: { authorization: 'Bearer oc_user_bob' } })).status, 200, "cannot sign out another user");
  await post('account/sessions/revoke', { id: cli.id });
  assert.equal((await fetch(`${api}/auth/me`, { headers: { authorization: 'Bearer oc_user_cli' } })).status, 401);

  const start = await fetch(`${api}/auth/google/web`, { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  assert.match(start.headers.get('set-cookie'), /oc_login=web[0-9a-f]{32};.*HttpOnly; Secure/);
  const other = await fetch(`${api}/auth/google/callback?code=x&state=${state}`, { redirect: 'manual' });
  assert.match(other.headers.get('location'), /error=web/, 'a sign-in link only works in the browser that started it');

  const out = await post('account/logout', {});
  assert.match(out.headers.get('set-cookie'), /oc_session=; .*Max-Age=0/);
  assert.equal((await get('account', 'oc_user_web')).status, 401);
});
