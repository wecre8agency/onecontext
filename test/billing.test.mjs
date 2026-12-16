// Pricing end to end: Dodo checkout → signed webhook → license → every paid feature through the real CLI,
// against a real PostgreSQL (temporary cluster) and the real API handler. Dodo itself is simulated here
// (same endpoints, payloads and Standard Webhooks signatures); test/dodo-live.test.mjs hits real test mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createApp } from '../web/api/_lib/app.mjs';
import { signWebhook, verifyWebhook } from '../web/api/_lib/dodo.mjs';
import { PG_BIN, fakeDodo, listen, startPostgres } from '../scripts/billing-sandbox.mjs';
import { PACKS } from '../web/api/_lib/packs.mjs';
import { isEntitled } from '../web/api/_lib/plans.mjs';
import { connect } from '../src/core/pg.mjs';
import { strictScan } from '../src/core/guardrails.mjs';
import * as cc from '../src/core/cloud-crypto.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/* ------------------------------------------------------------------ unit */
test('web/api/_lib/pg.mjs stays identical to src/core/pg.mjs', () => {
  const a = fs.readFileSync(path.join(ROOT, 'src/core/pg.mjs'), 'utf8');
  const b = fs.readFileSync(path.join(ROOT, 'web/api/_lib/pg.mjs'), 'utf8').split('\n').slice(1).join('\n');
  assert.equal(b, a);
});

test('Standard Webhooks signatures: valid, tampered, stale, rotated secrets', () => {
  const secret = 'whsec_' + Buffer.from('test-secret-key-0123456789').toString('base64');
  const rawBody = JSON.stringify({ type: 'subscription.active', data: {} });
  const headers = signWebhook({ id: 'msg_1', rawBody, secret });
  assert.equal(verifyWebhook({ rawBody, headers, secret }).id, 'msg_1');
  assert.throws(() => verifyWebhook({ rawBody: rawBody + ' ', headers, secret }), /invalid webhook signature/);
  assert.throws(() => verifyWebhook({ rawBody, headers, secret, now: Date.now() + 3600e3 }), /tolerance/);
  const multi = { ...headers, 'webhook-signature': 'v1,AAAA ' + headers['webhook-signature'] };
  assert.equal(verifyWebhook({ rawBody, headers: multi, secret }).id, 'msg_1');
});

test('entitlement rules: active, grace, cancelled until period end, expired', () => {
  const now = Date.parse('2027-01-10T00:00:00Z');
  const acct = (status, end) => ({ plan: 'pro', status, current_period_end: end });
  assert.equal(isEntitled(acct('active', null), now), true);
  assert.equal(isEntitled(acct('on_hold', '2027-01-05T00:00:00Z'), now), true);   // 5 days into the 7-day grace
  assert.equal(isEntitled(acct('on_hold', '2027-01-01T00:00:00Z'), now), false);
  assert.equal(isEntitled(acct('cancelled', '2027-01-20T00:00:00Z'), now), true);
  assert.equal(isEntitled(acct('cancelled', '2027-01-09T00:00:00Z'), now), false);
  assert.equal(isEntitled(acct('expired', '2027-02-01T00:00:00Z'), now), false);
  assert.equal(isEntitled({ ...acct('active', null), plan: 'free' }, now), false);
});

test('strict secret guardrail blocks secrets normal text does not trip', () => {
  assert.equal(strictScan('Deploy: run npm test, then vercel --prod from web/.').ok, true);
  assert.equal(strictScan('Release notes for 0.4.19 and commit 14c7e11a2b3c4d5e6f708192a3b4c5d6e7f80912').ok, true);
  assert.equal(strictScan('use key sk-ant-api03-abcdefghijklmnop').ok, false);
  assert.equal(strictScan('STRIPE_SECRET_KEY=rk9Xa82kfL0qPz3').ok, false);
  assert.equal(strictScan('db: postgres://app:hunter2pass@db.internal/app').ok, false);
  assert.equal(strictScan('token Zx9qL2mN8vB4cR7tY1uI5oP3aS6dF0gH2jK').ok, false);
});

test('cloud crypto: recovery codes, key wrapping, authenticated page encryption', () => {
  const key = cc.newSyncKey();
  assert.deepEqual(cc.parseRecoveryCode(cc.recoveryCode(key)), key);
  assert.throws(() => cc.parseRecoveryCode('ocsk_short'), /43 characters/);
  const alice = cc.identityFrom(key), bob = cc.identityFrom(cc.newSyncKey());
  assert.equal(cc.identityFrom(key).publicKey, alice.publicKey); // deterministic from the sync key
  const vaultKey = cc.newSyncKey();
  assert.deepEqual(cc.unwrapKey(cc.wrapKey(vaultKey, bob.publicKey), bob), vaultKey);
  assert.throws(() => cc.unwrapKey(cc.wrapKey(vaultKey, bob.publicKey), alice));
  const c = cc.vaultCipher(vaultKey);
  const id = c.objectId('wiki/playbooks/deploy.md');
  const blob = c.encrypt('wiki/playbooks/deploy.md', '# Deploy\nsecret plan', id);
  assert.ok(!blob.includes('Deploy') && !blob.includes('secret'));
  assert.deepEqual(c.decrypt(blob, id), { rel: 'wiki/playbooks/deploy.md', content: '# Deploy\nsecret plan' });
  assert.throws(() => c.decrypt(blob, c.objectId('wiki/playbooks/other.md'))); // bound to its object id
  assert.throws(() => cc.vaultCipher(cc.newSyncKey()).decrypt(blob, id));
});

/* ------------------------------------------------------------------ end to end */
/** Fake GitHub for skill-pack imports (only what importFromGithub requests). */
function githubFetch(realFetch) {
  return async (url, opts) => {
    const u = String(url);
    if (!u.startsWith('https://api.github.com/') && !u.startsWith('https://raw.githubusercontent.com/')) return realFetch(url, opts);
    const ok = (data, text) => new Response(text ?? JSON.stringify(data), { status: 200 });
    let m = /repos\/([^/]+)\/([^/]+)\/commits\//.exec(u);
    if (m) return ok({ sha: 'a'.repeat(40) });
    m = /repos\/([^/]+)\/([^/]+)\/git\/trees\//.exec(u);
    if (m) {
      const repo = `${m[1]}/${m[2]}`;
      const tree = PACKS.flatMap((p) => p.skills).filter((s) => s.repo === repo).map((s) => ({ path: `${s.path}/SKILL.md`, type: 'blob', mode: '100644', size: 120 }));
      return ok({ tree });
    }
    m = /raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/(.+)\/SKILL\.md$/.exec(u);
    if (m) { const name = decodeURIComponent(m[1]).split('/').pop(); return ok(null, `---\nname: ${name}\ndescription: ${name} skill\n---\n\n# ${name}\n\nFollow the steps.\n`); }
    return new Response('not found', { status: 404 });
  };
}

test('pricing end to end: Dodo checkout, license, Pro + Team features through the CLI', { skip: !PG_BIN && 'PostgreSQL binaries (initdb/pg_ctl) not found', timeout: 180000 }, async (t) => {
  const pg = await startPostgres();
  t.after(() => pg.stop());
  const secret = 'whsec_' + Buffer.from('dodo-webhook-secret-for-tests').toString('base64');
  const env = {
    DATABASE_URL: pg.url, DODO_API_KEY: 'dodo_test_fake', DODO_WEBHOOK_SECRET: secret, DODO_PRODUCT_PRO: 'pdt_pro', DODO_PRODUCT_TEAM: 'pdt_team',
    ONECONTEXT_SECRET: 'server-seal-secret', SITE_URL: 'https://onecontext.example',
  };
  const dodo = fakeDodo({ secret, products: ['pdt_pro', 'pdt_team'] });
  env.DODO_API_BASE = `http://127.0.0.1:${await listen(dodo.server)}`;
  const mails = [];
  const handler = createApp({ env, mailTransport: async (m) => { mails.push(m); } });
  const api = http.createServer(handler);
  const apiUrl = `http://127.0.0.1:${await listen(api)}/api/v1`;
  dodo.api = apiUrl;
  t.after(() => { api.close(); dodo.server.close(); });

  const { main } = await import('../src/cli/commands.mjs');
  const fetchImpl = githubFetch(globalThis.fetch);
  const machines = {};
  const machine = (name) => (machines[name] ||= { home: tmp(`oc-${name}-`), project: tmp(`oc-${name}-proj-`) });
  /** Run the real CLI as machine `name`; returns { rc, out, err }. onOut sees each line as it prints. */
  async function cli(name, argv, { onOut } = {}) {
    const m = machine(name);
    Object.assign(process.env, { ONECONTEXT_HOME: m.home, ONECONTEXT_PROJECT_DIR: m.project, ONECONTEXT_API_URL: apiUrl, ONECONTEXT_NO_BROWSER: '1', ONECONTEXT_POLL_MS: '30' });
    const out = [], err = [];
    const rc = await main(argv, { out: (s) => { out.push(s); onOut?.(s); }, err: (s) => err.push(s), fetchImpl });
    return { rc, out: out.join('\n'), err: err.join('\n') };
  }
  const prevEnv = { ...process.env };
  t.after(() => { for (const k of Object.keys(process.env)) if (!(k in prevEnv)) delete process.env[k]; Object.assign(process.env, prevEnv); });
  const db = await connect(pg.url);
  t.after(() => db.close());
  const sessionFrom = (line) => /session\/(cks_\d+)/.exec(line)?.[1];

  // ---- config + free plan
  const cfg = await (await fetch(`${apiUrl}/config`)).json();
  assert.equal(cfg.billing.enabled, true);
  assert.deepEqual(cfg.plans.map((p) => [p.id, p.priceUsd]), [['free', 0], ['pro', 9], ['team', 20]]);
  let r = await cli('a', ['plan']);
  assert.match(r.out, /OneContext plan: Free/);
  assert.match(r.out, /onecontext plan buy pro/);
  r = await cli('a', ['cloud', 'enable']);
  assert.equal(r.rc, 1);
  assert.match(r.err, /Managed encrypted multi-device vault sync is part of OneContext Pro \(\$9\/mo\)/);
  r = await cli('a', ['skill', 'packs']);
  assert.equal(r.rc, 1);
  assert.match(r.err, /onecontext plan buy pro/);

  // ---- buy Pro: checkout → (customer pays) → signed webhook → license auto-activates in the CLI
  let paid = null;
  r = await cli('a', ['plan', 'buy', 'pro', '--email', 'ana@example.com'], {
    onOut: (s) => { const id = sessionFrom(s); if (id) paid = dodo.pay(id); },
  });
  assert.equal(r.rc, 0, r.err);
  assert.equal((await paid).status, 200);
  assert.match(r.out, /TEST MODE: use card 4242/);
  assert.match(r.out, /activated: OneContext Pro for ana@example\.com/);
  const checkout = dodo.calls.find((c) => c.url === '/checkouts');
  assert.equal(checkout.body.product_cart[0].product_id, 'pdt_pro');
  assert.equal(checkout.body.product_cart[0].quantity, 1);
  assert.match(checkout.body.metadata.claim_hash, /^[a-f0-9]{64}$/);
  assert.equal(checkout.body.return_url, 'https://onecontext.example/billing/success/?plan=pro');
  const proKey = JSON.parse(fs.readFileSync(path.join(machines.a.home, 'license.json'), 'utf8')).key;
  assert.match(proKey, /^oc_test_[A-Za-z0-9]{32}$/);
  assert.ok(mails.some((m) => m.to === 'ana@example.com' && m.text.includes(`onecontext plan activate ${proKey}`)), 'license key emailed');
  const stored = (await db.query('SELECT key_hash FROM oc_members WHERE email = $1', ['ana@example.com'])).rows[0];
  assert.ok(stored.key_hash && !stored.key_hash.includes(proKey), 'only the hash is stored');

  r = await cli('a', ['plan', '--json']);
  const ent = JSON.parse(r.out);
  assert.equal(ent.plan, 'pro');
  assert.deepEqual(ent.features, ['cloud_sync', 'skill_packs', 'savings_history', 'priority_support']);
  r = await cli('a', ['plan']);
  assert.match(r.out, /✓ Managed encrypted multi-device vault sync/);
  assert.match(r.out, /· Shared repo knowledge vaults\s+Team/);

  // the claim can be redeemed for 30 minutes, never by someone without the claim secret
  assert.equal((await fetch(`${apiUrl}/checkout/claim?claim=${'x'.repeat(43)}`)).status, 404);

  // a replayed webhook is ignored, a forged one rejected
  const sub = [...dodo.subs.values()][0];
  const forged = JSON.stringify({ type: 'subscription.expired', data: { ...sub, status: 'expired' } });
  r = await fetch(`${apiUrl}/webhooks/dodo`, { method: 'POST', headers: { 'content-type': 'application/json', ...signWebhook({ id: 'evil', rawBody: forged, secret: 'whsec_' + Buffer.from('wrong').toString('base64') }) }, body: forged });
  assert.equal(r.status, 401);
  const replay = await dodo.send('subscription.active', sub);
  assert.equal(replay.json.created, undefined);
  const again = await fetch(`${apiUrl}/webhooks/dodo`, { method: 'POST', headers: { 'content-type': 'application/json', ...replay.headers }, body: replay.rawBody });
  assert.equal((await again.json()).duplicate, true);
  assert.equal((await db.query('SELECT count(*) AS n FROM oc_accounts')).rows[0].n, 1);

  // ---- Pro: managed encrypted multi-device sync
  r = await cli('a', ['teach', '--title', 'Ship checklist', '--steps', 'run npm test; deploy web with vercel --prod']);
  assert.equal(r.rc, 0, r.err);
  r = await cli('a', ['cloud', 'enable']);
  assert.equal(r.rc, 0, r.err);
  const recovery = /(ocsk_[A-Za-z0-9_-]{43})/.exec(r.out)[1];
  assert.match(r.out, /personal\s+1 pushed/);
  const blobs = (await db.query('SELECT blob FROM oc_objects')).rows.map((x) => x.blob).join('\n');
  assert.ok(blobs.length > 100 && !blobs.includes('Ship checklist') && !blobs.includes('vercel'), 'server stores ciphertext only');

  r = await cli('b', ['plan', 'activate', proKey]);
  assert.equal(r.rc, 0, r.err);
  r = await cli('b', ['cloud', 'enable']);
  assert.equal(r.rc, 1);
  assert.match(r.err, /already has a sync key/);
  r = await cli('b', ['cloud', 'enable', '--key', cc.recoveryCode(cc.newSyncKey())]);
  assert.equal(r.rc, 1);
  assert.match(r.err, /does not match/);
  r = await cli('b', ['cloud', 'enable', '--key', recovery]);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.out, /personal\s+0 pushed, 1 pulled/);
  const pageB = path.join(machines.b.home, 'personal/wiki/playbooks/ship-checklist.md');
  assert.equal(fs.readFileSync(pageB, 'utf8'), fs.readFileSync(path.join(machines.a.home, 'personal/wiki/playbooks/ship-checklist.md'), 'utf8'));
  r = await cli('b', ['search', 'ship checklist']);
  assert.match(r.out, /ship-checklist/);
  fs.rmSync(pageB);
  r = await cli('b', ['cloud', 'sync']);
  assert.match(r.out, /1 deleted remotely/);
  r = await cli('a', ['cloud', 'sync']);
  assert.match(r.out, /1 deleted locally/);
  assert.equal(fs.existsSync(path.join(machines.a.home, 'personal/wiki/playbooks/ship-checklist.md')), false);

  // ---- Pro: curated auto-skill packs & updates
  r = await cli('a', ['skill', 'packs']);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.out, /engineering-core\s+available/);
  r = await cli('a', ['skill', 'packs', 'install', 'engineering-core']);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.out, /Engineering core: 5 skill\(s\) attached/);
  r = await cli('a', ['skill', 'list']);
  assert.match(r.out, /obra-superpowers-writing-plans/);
  r = await cli('a', ['skill', 'packs', 'update']);
  assert.match(r.out, /up to date/);

  // ---- Pro: long-term token savings history (all devices)
  const { openIndexDb, recordTelemetry } = await import('../src/core/index-db.mjs');
  for (const [name, ts, saved] of [['a', '2026-10-03T10:00:00Z', 40000], ['a', '2026-11-20T10:00:00Z', 2500], ['b', '2026-11-21T10:00:00Z', 7500]]) {
    process.env.ONECONTEXT_HOME = machines[name].home;
    const idb = openIndexDb();
    recordTelemetry(idb, { ts, type: 'firewall', bytesIn: saved * 4 + 400, bytesOut: 400, estTokensSaved: saved });
    idb.close();
  }
  await cli('b', ['savings', '--history']);
  r = await cli('a', ['savings', '--history', '--months', '24']);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.out, /2026-10\s+40k/);
  assert.match(r.out, /2026-11\s+10k\s+0\s+10k\s+2/);
  assert.match(r.out, /total\s+50k/);

  // ---- Pro: priority support
  r = await cli('a', ['support', 'cloud sync shows a conflict on my laptop']);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.out, /priority support.*within 1 business day/);
  assert.ok(mails.some((m) => m.subject.startsWith('[PRIORITY · Pro]') && m.replyTo === 'ana@example.com'));
  r = await cli('free', ['support', 'question about pricing', '--email', 'f@example.com']);
  assert.match(r.out, /standard support/);

  // ---- Team: buy 3 seats
  paid = null;
  r = await cli('c', ['plan', 'buy', 'team', '--seats', '3', '--email', 'cara@example.com', '--no-wait']);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.out, /\$60\/month/);
  await dodo.pay(sessionFrom(r.out));
  r = await cli('c', ['plan']);
  assert.match(r.out, /activated: OneContext Team for cara@example\.com \(owner\)/);
  assert.match(r.out, /✓ Role & vault access controls/);
  const teamCheckout = dodo.calls.filter((c) => c.url === '/checkouts').at(-1);
  assert.equal(teamCheckout.body.product_cart[0].product_id, 'pdt_team');
  assert.equal(teamCheckout.body.product_cart[0].quantity, 3);
  r = await cli('a', ['team']); // a Pro account has no team features
  assert.equal(r.rc, 1);
  assert.match(r.err, /Team \(\$20\/seat\/mo\)/);

  // ---- Team: shared vault + team playbook + strict secret guardrail
  r = await cli('c', ['team', 'vault', 'create', 'backend']);
  assert.equal(r.rc, 0, r.err);
  r = await cli('c', ['teach', '--scope', 'team', '--vault', 'backend', '--title', 'Deploy API', '--steps', 'run migrations; npm run deploy; check /health']);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.out, /shared with your team in "backend" \(1 page\(s\) pushed\)/);
  r = await cli('c', ['teach', '--scope', 'team', '--vault', 'backend', '--title', 'DB access', '--steps', 'connect with postgres://admin:SuperSecret123@db.internal/app']);
  assert.equal(r.rc, 1);
  assert.match(r.err, /strict secret guardrail/);
  // a page written by hand with a secret is never shared either
  fs.writeFileSync(path.join(machines.c.home, 'teams/backend/wiki/knowledge/keys.md'), '# Keys\n\nSTRIPE_SECRET_KEY=rk_live_9Xa82kfL0qPz3wVb\n');
  r = await cli('c', ['cloud', 'sync']);
  assert.equal(r.rc, 1);
  assert.match(r.out, /blocked by strict secret guardrail: wiki\/knowledge\/keys\.md/);
  fs.rmSync(path.join(machines.c.home, 'teams/backend/wiki/knowledge/keys.md'));

  // ---- Team: invites, seats, roles
  r = await cli('c', ['team', 'invite', 'dev@example.com', '--vaults', 'backend']);
  assert.equal(r.rc, 0, r.err);
  const devCode = /(ocinv_[A-Za-z0-9_-]+)/.exec(r.out)[1];
  assert.ok(mails.some((m) => m.to === 'dev@example.com' && m.text.includes(devCode)));
  r = await cli('c', ['team', 'invite', 'viewer@example.com', '--role', 'viewer', '--vaults', 'backend']);
  const viewCode = /(ocinv_[A-Za-z0-9_-]+)/.exec(r.out)[1];
  r = await cli('c', ['team', 'invite', 'extra@example.com']);
  assert.equal(r.rc, 1);
  assert.match(r.err, /All 3 seats are in use/);

  r = await cli('d', ['team', 'join', devCode]);
  assert.equal(r.rc, 0, r.err);
  assert.match(r.out, /Joined as member/);
  assert.match(r.out, /team:backend\s+waiting for a teammate/);
  r = await cli('d', ['team', 'join', devCode]);
  assert.equal(r.rc, 1);
  assert.match(r.err, /already used/);
  r = await cli('c', ['cloud', 'sync']); // the owner's client shares the vault key with the new member
  assert.match(r.out, /vault key shared with 1 teammate/);
  r = await cli('d', ['cloud', 'sync']);
  assert.match(r.out, /team:backend\s+0 pushed, 1 pulled/);
  r = await cli('d', ['search', 'deploy api migrations']);
  assert.match(r.out, /deploy-api/, 'team playbooks are recalled by every member');
  r = await cli('d', ['teach', '--scope', 'team', '--vault', 'backend', '--title', 'Rollback', '--steps', 'vercel rollback; post in #eng']);
  assert.equal(r.rc, 0, r.err);
  r = await cli('c', ['cloud', 'sync']);
  assert.match(r.out, /team:backend\s+0 pushed, 1 pulled/);
  r = await cli('d', ['team', 'invite', 'x@example.com']);
  assert.equal(r.rc, 1);
  assert.match(r.err, /needs the owner or admin role/);

  r = await cli('e', ['team', 'join', viewCode]);
  assert.equal(r.rc, 0, r.err);
  await cli('c', ['cloud', 'sync']);
  r = await cli('e', ['cloud', 'sync']);
  assert.match(r.out, /team:backend\s+0 pushed, 2 pulled, read-only/);
  r = await cli('e', ['teach', '--scope', 'team', '--vault', 'backend', '--title', 'Nope', '--steps', 'x']);
  assert.equal(r.rc, 1);
  assert.match(r.err, /read-only \(viewer\)/);
  const viewerKey = JSON.parse(fs.readFileSync(path.join(machines.e.home, 'license.json'), 'utf8')).key;
  const vaultId = JSON.parse(fs.readFileSync(path.join(machines.e.home, 'cloud.json'), 'utf8')).teamVaults[0].id;
  const direct = await fetch(`${apiUrl}/sync/push`, { method: 'POST', headers: { authorization: `Bearer ${viewerKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ vaultId, items: [] }) });
  assert.equal(direct.status, 403, 'the server enforces read-only too');

  r = await cli('d', ['team', 'role', 'viewer@example.com', 'member']);
  assert.equal(r.rc, 1);
  r = await cli('c', ['team', 'role', 'viewer@example.com', 'member']);
  assert.match(r.out, /viewer@example\.com is now member/);
  r = await cli('c', ['team', 'revoke', 'dev@example.com', 'backend']);
  assert.match(r.out, /no longer has access to "backend"/);
  r = await cli('d', ['cloud', 'sync']);
  assert.doesNotMatch(r.out, /team:backend/);
  r = await cli('c', ['team', 'remove', 'viewer@example.com']);
  assert.match(r.out, /removed viewer@example\.com/);
  r = await cli('e', ['plan', 'refresh']);
  assert.match(r.out, /revoked or replaced/);
  r = await cli('c', ['team']);
  assert.match(r.out, /team: 2\/3 seats used/);
  r = await cli('c', ['team', 'policy', '--strict', 'off']);
  assert.match(r.out, /guardrail: off/);

  // ---- billing management: seats, portal, cancel at period end, expiry
  r = await cli('c', ['plan', 'seats', '5']);
  assert.equal(r.rc, 0, r.err);
  assert.equal(dodo.calls.find((c) => c.url.endsWith('/change-plan')).body.quantity, 5);
  assert.equal((await db.query(`SELECT seats FROM oc_accounts WHERE email = 'cara@example.com'`)).rows[0].seats, 5);
  r = await cli('c', ['plan', 'manage']);
  assert.match(r.out, /customer\.dodopayments\.com\/cus_/);
  r = await cli('a', ['plan', 'cancel']);
  assert.match(r.out, /paid features stay on until/);
  r = await cli('a', ['plan', 'refresh']);
  assert.match(r.out, /cancels \d{4}-\d{2}-\d{2}/);
  await dodo.send('subscription.expired', { ...dodo.subs.get(sub.subscription_id), status: 'expired' });
  r = await cli('a', ['plan', 'refresh']);
  assert.match(r.out, /OneContext plan: Free/);
  assert.match(r.out, /pro subscription is expired/);
  r = await cli('a', ['cloud', 'sync']);
  assert.equal(r.rc, 1);
  assert.match(r.err, /part of OneContext Pro/);
  assert.ok(fs.existsSync(path.join(machines.a.home, 'personal/wiki')), 'local vaults stay after a subscription ends');
});
