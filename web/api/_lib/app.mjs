// OneContext billing + cloud API (served at /api/v1/* by api/v1.mjs on Vercel).
// Payments: Dodo Payments checkout + Standard Webhooks. Licenses: random keys, stored as SHA-256 only.
// Sync: end-to-end encrypted objects; the server stores ciphertext and enforces plan, role and vault access.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { PLANS, FEATURE_LABELS, ROLES, STORAGE_BYTES_PER_SEAT, entitlementFor, isEntitled, planForProduct, productIdFor, publicCatalog } from './plans.mjs';
import { billingConfigured, createDodo, dodoMode, verifyWebhook } from './dodo.mjs';
import { audit, memberByKey, newLicenseKey, randomId, sha256hex, tx, withDb } from './store.mjs';
import { sendMail, validEmail } from './mail.mjs';
import { PACKS } from './packs.mjs';
import { authRoutes } from './auth.mjs';

const MAX_BODY = 4 * 1024 * 1024;           // Vercel's request limit is 4.5 MB
const MAX_BLOB = 1536 * 1024;               // one encrypted page (base64)
const CLAIM_REVEAL_MS = 30 * 60 * 1000;     // a paid license key can be fetched for 30 min after the first claim
const INVITE_TTL_DAYS = 14;

class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }
const fail = (status, message, extra) => { throw new HttpError(status, message, extra); };

export function toIso(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  const s = String(v).trim().replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00');
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
const normAccount = (a) => (a ? { ...a, current_period_end: toIso(a.current_period_end), created_at: toIso(a.created_at), updated_at: toIso(a.updated_at) } : a);

/* ------------------------------------------------------------ request helpers */
async function readRaw(req) {
  if (typeof req.rawBody === 'string') return req.rawBody;
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) fail(413, 'Request body too large');
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  }
  return Buffer.concat(chunks).toString('utf8');
}
function parseJson(raw) {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v;
  } catch { fail(400, 'Expected a JSON object'); }
}
function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(JSON.stringify(data));
}
function clientIp(req) {
  const fwd = String(req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return isIP(fwd) ? fwd : req.socket?.remoteAddress || 'unknown';
}
const buckets = new Map();
function rateLimit(key, max, windowMs, now = Date.now()) {
  for (const [k, b] of buckets) { if (b.expires > now) break; buckets.delete(k); }
  const b = buckets.get(key);
  if (!b) { if (buckets.size > 20000) return; buckets.set(key, { n: 1, expires: now + windowMs }); return; }
  if (++b.n > max) fail(429, 'Too many requests. Try again in a few minutes.');
}
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v, d) => (Number.isInteger(Number(v)) ? Number(v) : d);

/* ------------------------------------------------------------ license sealing (claim → key hand-off) */
function sealKey(secret, claimHash) { return createHmac('sha256', secret).update('oc-claim-seal:' + claimHash).digest(); }
function seal(secret, claimHash, plaintext) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', sealKey(secret, claimHash), iv);
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return [iv, ct, c.getAuthTag()].map((b) => b.toString('base64url')).join('.');
}
function unseal(secret, claimHash, sealed) {
  const [iv, ct, tag] = String(sealed).split('.').map((s) => Buffer.from(s, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', sealKey(secret, claimHash), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

/* ------------------------------------------------------------ the app */
export function createApp({ env = process.env, fetchImpl = globalThis.fetch, mailTransport, now = () => Date.now() } = {}) {
  const site = (env.SITE_URL || 'https://onecontext.wecre8agency.com').replace(/\/+$/, '');
  const supportTo = env.SUPPORT_TO || env.WAITLIST_TO || 'hello@wecre8agency.com';
  const dodo = () => createDodo({ env, fetchImpl });
  const db = (fn) => withDb(env.DATABASE_URL, fn);
  const mail = (m) => sendMail({ ...m, env, transport: mailTransport }).catch((e) => ({ sent: false, reason: e.message }));
  const secret = () => env.ONECONTEXT_SECRET || fail(503, 'Server secret not configured');

  async function auth(client, req, { feature, roles } = {}) {
    const h = String(req.headers.authorization || '');
    const key = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    const found = key ? await memberByKey(client, key) : null;
    if (!found) fail(401, 'Invalid or revoked license key. Run: onecontext plan activate <key>');
    const account = normAccount(found.account);
    const ent = entitlementFor(account, found.member, now());
    if (feature && !ent.features.includes(feature)) {
      const needs = PLANS.pro.features.includes(feature) ? 'pro' : 'team';
      fail(402, `${FEATURE_LABELS[feature]} needs the ${PLANS[needs].name} plan${ent.entitled ? '' : ` (subscription status: ${account.status})`}.`, { upgrade: `onecontext plan buy ${needs}`, feature });
    }
    if (roles && !roles.includes(found.member.role)) fail(403, `This needs the ${roles.join(' or ')} role (you are ${found.member.role}).`);
    return { member: found.member, account, ent };
  }

  /** Read/write rights of a member on a vault. Personal vaults belong to one member; team vaults use roles + grants. */
  async function vaultAccess(client, ctx, vaultId) {
    const { rows } = await client.query('SELECT * FROM oc_vaults WHERE id = $1 AND deleted_at IS NULL', [str(vaultId, 80)]);
    const v = rows[0];
    if (!v) fail(404, 'Vault not found');
    if (v.kind === 'personal') {
      if (v.owner_member_id !== ctx.member.id) fail(404, 'Vault not found');
      return { vault: v, canRead: true, canWrite: true };
    }
    if (v.account_id !== ctx.account.id) fail(404, 'Vault not found');
    if (!ctx.ent.features.includes('team_vaults')) fail(402, 'Shared team vaults need an active Team plan.', { upgrade: 'onecontext plan buy team' });
    if (['owner', 'admin'].includes(ctx.member.role)) return { vault: v, canRead: true, canWrite: true };
    const g = await client.query('SELECT 1 FROM oc_vault_grants WHERE vault_id = $1 AND member_id = $2', [v.id, ctx.member.id]);
    if (!g.rows.length) fail(403, `You have no access to the team vault "${v.name}". Ask a team admin: onecontext team grant <your-email> ${v.name}`);
    return { vault: v, canRead: true, canWrite: ctx.member.role === 'member' };
  }

  async function seatsInUse(client, accountId) {
    const { rows } = await client.query(
      `SELECT (SELECT count(*) FROM oc_members WHERE account_id = $1 AND revoked_at IS NULL)
            + (SELECT count(*) FROM oc_invites WHERE account_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()) AS n`, [accountId]);
    return Number(rows[0].n);
  }

  async function issueKey(client, memberId, mode) {
    const key = newLicenseKey(mode);
    await client.query('UPDATE oc_members SET key_hash = $2 WHERE id = $1', [memberId, sha256hex(key)]);
    return key;
  }

  function licenseEmail({ plan, key, email }) {
    return mail({
      to: email,
      subject: `Your OneContext ${PLANS[plan]?.name || ''} license key`,
      text: [
        `Thanks for subscribing to OneContext ${PLANS[plan]?.name || plan}.`, '',
        'Activate it on every machine you use:', '', `  onecontext plan activate ${key}`, '',
        'Keep this key private: it unlocks your encrypted sync and paid features.',
        'Manage or cancel your subscription any time with: onecontext plan manage', '',
        `Questions: reply to this email or run onecontext support "<message>".`,
      ].join('\n'),
    });
  }

  /* -------------------------------------------------------- webhook: subscription lifecycle */
  const EVENT_STATUS = {
    'subscription.active': 'active', 'subscription.renewed': 'active', 'subscription.unpaused': 'active',
    'subscription.on_hold': 'on_hold', 'subscription.past_due': 'past_due', 'subscription.paused': 'paused',
    'subscription.cancelled': 'cancelled', 'subscription.failed': 'failed', 'subscription.expired': 'expired',
  };
  async function applySubscription(client, type, sub) {
    const subId = str(sub.subscription_id, 120);
    if (!subId) return { ignored: 'no subscription_id' };
    const meta = sub.metadata && typeof sub.metadata === 'object' ? sub.metadata : {};
    const plan = planForProduct(sub.product_id, env) || (['pro', 'team'].includes(meta.plan) ? meta.plan : null);
    if (!plan) return { ignored: `unknown product ${sub.product_id}` };
    const addon = env.DODO_TEAM_SEAT_ADDON && Array.isArray(sub.addons) ? sub.addons.find((a) => a.addon_id === env.DODO_TEAM_SEAT_ADDON) : null;
    const seats = plan === 'pro' ? 1 : Math.max(1, int(addon ? addon.quantity : sub.quantity, 1));
    const status = EVENT_STATUS[type] || str(sub.status, 20) || 'pending';
    const email = str(sub.customer?.email, 254).toLowerCase() || str(meta.email, 254).toLowerCase();
    const periodEnd = toIso(sub.next_billing_date) || toIso(sub.expires_at);
    const mode = dodoMode(env);
    return tx(client, async () => {
      const ins = await client.query(
        `INSERT INTO oc_accounts (id, email, plan, status, seats, dodo_customer_id, dodo_subscription_id, product_id, current_period_end, cancel_at_period_end, mode)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10,$11) ON CONFLICT (dodo_subscription_id) DO NOTHING RETURNING id`,
        [randomId('acct'), email || 'unknown', plan, status, seats, str(sub.customer?.customer_id, 120) || null, subId, str(sub.product_id, 120), periodEnd, !!sub.cancel_at_next_billing_date, mode]);
      if (ins.rows[0]) {
        const accountId = ins.rows[0].id;
        const memberId = randomId('mem');
        await client.query('INSERT INTO oc_members (id, account_id, email, role) VALUES ($1,$2,$3,$4)', [memberId, accountId, email || 'unknown', 'owner']);
        const key = await issueKey(client, memberId, mode);
        const claimHash = /^[a-f0-9]{64}$/.test(String(meta.claim_hash || '')) ? meta.claim_hash : null;
        if (claimHash) {
          await client.query('UPDATE oc_claims SET account_id = $2, sealed_key = $3, ready_at = now() WHERE claim_hash = $1 AND account_id IS NULL',
            [claimHash, accountId, seal(secret(), claimHash, key)]);
        }
        await audit(client, accountId, memberId, 'account.created', { plan, seats, status, subscription: subId });
        if (email) await licenseEmail({ plan, key, email });
        return { created: accountId };
      }
      const upd = await client.query(
        `UPDATE oc_accounts SET plan = $2, status = $3, seats = $4, current_period_end = COALESCE($5::timestamptz, current_period_end),
           cancel_at_period_end = $6, product_id = $7, dodo_customer_id = COALESCE($8, dodo_customer_id), updated_at = now()
         WHERE dodo_subscription_id = $1 RETURNING id`,
        [subId, plan, status, seats, periodEnd, !!sub.cancel_at_next_billing_date, str(sub.product_id, 120), str(sub.customer?.customer_id, 120) || null]);
      const accountId = upd.rows[0]?.id;
      if (accountId) await audit(client, accountId, null, 'subscription.' + type.split('.').pop(), { plan, seats, status });
      return { updated: accountId };
    });
  }

  /* -------------------------------------------------------- routes */
  const routes = {
    'GET config': async () => ({
      ok: true,
      billing: { enabled: billingConfigured(env) && !!env.DATABASE_URL && !!env.ONECONTEXT_SECRET, mode: dodoMode(env), provider: 'dodo' },
      plans: publicCatalog(),
    }),

    /** Before payments are live: who wants to hear about a plan. */
    'POST waitlist': async ({ body, req }) => {
      if (body.company) return { ok: true }; // honeypot
      rateLimit('waitlist:' + clientIp(req), 5, 10 * 60e3);
      const email = str(body.email, 254).toLowerCase();
      if (!validEmail(email) || !['pro', 'team'].includes(body.plan)) fail(400, 'Enter a valid email and plan.');
      await db((c) => c.query('INSERT INTO oc_waitlist (email, plan) VALUES ($1, $2) ON CONFLICT DO NOTHING', [email, body.plan]));
      return { ok: true };
    },

    'POST checkout': async ({ body, req }) => {
      rateLimit('checkout:' + clientIp(req), 10, 10 * 60e3);
      if (!billingConfigured(env)) fail(503, 'Payments are not configured yet. Email hello@wecre8agency.com.');
      const plan = body.plan;
      if (!['pro', 'team'].includes(plan)) fail(400, 'plan must be "pro" or "team"');
      const p = PLANS[plan];
      const seats = plan === 'pro' ? 1 : int(body.seats, p.minSeats);
      if (seats < p.minSeats || seats > p.maxSeats) fail(400, `Team needs between ${p.minSeats} and ${p.maxSeats} seats`);
      const claim = str(body.claim, 100);
      if (!/^[A-Za-z0-9_-]{32,100}$/.test(claim)) fail(400, 'claim must be 32+ random url-safe characters');
      const email = validEmail(str(body.email, 254)) ? str(body.email, 254).toLowerCase() : null;
      const claimHash = sha256hex(claim);
      secret();
      return db(async (client) => {
        const ins = await client.query('INSERT INTO oc_claims (claim_hash, plan, seats, email) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING claim_hash', [claimHash, plan, seats, email]);
        if (!ins.rows[0]) fail(409, 'This checkout was already started. Start a new one.');
        const seatAddon = plan === 'team' ? env.DODO_TEAM_SEAT_ADDON : null;
        const session = await dodo().createCheckout({
          productId: productIdFor(plan, env), quantity: seatAddon ? 1 : seats, addonId: seatAddon, addonQuantity: seatAddon ? seats : undefined,
          email, returnUrl: `${site}/billing/success/?plan=${plan}`, cancelUrl: `${site}/#pricing`,
          metadata: { claim_hash: claimHash, plan, seats: String(seats), source: str(body.source, 40) || 'cli' },
        });
        const url = session?.checkout_url;
        if (!url) fail(502, 'Payment provider did not return a checkout URL');
        await client.query('UPDATE oc_claims SET session_id = $2 WHERE claim_hash = $1', [claimHash, str(session.session_id, 200)]);
        return { ok: true, url, sessionId: session.session_id, plan, seats, mode: dodoMode(env) };
      });
    },

    'GET checkout/claim': async ({ query, req }) => {
      rateLimit('claim:' + clientIp(req), 120, 10 * 60e3);
      const claim = str(query.get('claim'), 100);
      if (!/^[A-Za-z0-9_-]{32,100}$/.test(claim)) fail(400, 'Invalid claim');
      const claimHash = sha256hex(claim);
      return db(async (client) => {
        const { rows } = await client.query('SELECT * FROM oc_claims WHERE claim_hash = $1', [claimHash]);
        const c = rows[0];
        if (!c) fail(404, 'Unknown checkout');
        if (!c.sealed_key) {
          if (Date.parse(toIso(c.created_at)) < now() - 24 * 3600e3) fail(410, 'This checkout expired. Start a new one with onecontext plan buy.');
          return { ok: true, status: 'pending' };
        }
        const firstClaim = toIso(c.claimed_at);
        if (firstClaim && Date.parse(firstClaim) < now() - CLAIM_REVEAL_MS) {
          await client.query('UPDATE oc_claims SET sealed_key = NULL WHERE claim_hash = $1', [claimHash]);
          fail(410, 'This license key was already delivered. It is also in your email; or run onecontext plan recover <email>.');
        }
        if (!firstClaim) await client.query('UPDATE oc_claims SET claimed_at = now() WHERE claim_hash = $1', [claimHash]);
        const acct = await client.query('SELECT plan, email, seats FROM oc_accounts WHERE id = $1', [c.account_id]);
        return { ok: true, status: 'ready', licenseKey: unseal(secret(), claimHash, c.sealed_key), plan: acct.rows[0]?.plan, email: acct.rows[0]?.email, seats: acct.rows[0]?.seats };
      });
    },

    'POST webhooks/dodo': async ({ raw, req }) => {
      let meta;
      try { meta = verifyWebhook({ rawBody: raw, headers: req.headers, secret: env.DODO_WEBHOOK_SECRET, now: now() }); } catch (e) { fail(401, 'Webhook verification failed: ' + e.message); }
      const event = parseJson(raw);
      const type = str(event.type, 80);
      return db(async (client) => {
        const first = await client.query('INSERT INTO oc_webhook_events (id, type, payload) VALUES ($1,$2,$3::jsonb) ON CONFLICT DO NOTHING RETURNING id', [meta.id, type, event]);
        if (!first.rows[0]) return { ok: true, duplicate: true };
        const data = event.data || {};
        if (type.startsWith('subscription.') || data.payload_type === 'Subscription') return { ok: true, ...(await applySubscription(client, type, data)) };
        return { ok: true, ignored: type };
      });
    },

    'POST license/verify': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req);
      const deviceId = str(body.deviceId, 80);
      if (deviceId) {
        await client.query(
          `INSERT INTO oc_devices (member_id, device_id, name, platform, version) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (member_id, device_id) DO UPDATE SET name = EXCLUDED.name, platform = EXCLUDED.platform, version = EXCLUDED.version, last_seen_at = now()`,
          [ctx.member.id, deviceId, str(body.deviceName, 120), str(body.platform, 40), str(body.version, 20)]);
      }
      let syncKey = ctx.member.key_check ? 'set' : 'unset';
      const keyCheck = str(body.keyCheck, 128), publicKey = str(body.publicKey, 128);
      if (keyCheck && publicKey) {
        if (!ctx.member.key_check) {
          await client.query('UPDATE oc_members SET key_check = $2, public_key = $3 WHERE id = $1 AND key_check IS NULL', [ctx.member.id, keyCheck, publicKey]);
          syncKey = 'ok';
        } else syncKey = ctx.member.key_check === keyCheck ? 'ok' : 'mismatch';
      }
      const devices = await client.query('SELECT count(*) AS n FROM oc_devices WHERE member_id = $1', [ctx.member.id]);
      return { ok: true, entitlement: ctx.ent, syncKey, devices: Number(devices.rows[0].n), serverTime: new Date(now()).toISOString() };
    }),

    'POST license/rotate': async ({ req }) => db(async (client) => {
      const ctx = await auth(client, req);
      const key = await issueKey(client, ctx.member.id, ctx.account.mode);
      await audit(client, ctx.account.id, ctx.member.id, 'license.rotated');
      return { ok: true, licenseKey: key };
    }),

    'POST license/recover': async ({ req, body }) => {
      rateLimit('recover:' + clientIp(req), 3, 60 * 60e3);
      const email = str(body.email, 254).toLowerCase();
      if (!validEmail(email)) fail(400, 'Enter the email you subscribed with');
      await db(async (client) => {
        const { rows } = await client.query(
          `SELECT m.id, m.role, a.plan, a.mode FROM oc_members m JOIN oc_accounts a ON a.id = m.account_id
           WHERE lower(m.email) = $1 AND m.revoked_at IS NULL ORDER BY m.created_at DESC LIMIT 3`, [email]);
        for (const m of rows) {
          const key = await issueKey(client, m.id, m.mode);
          await licenseEmail({ plan: m.plan, key, email });
        }
      });
      return { ok: true, message: 'If that email has a OneContext subscription, a new license key is on its way (the old key stops working).' };
    },

    'POST billing/portal': async ({ req }) => db(async (client) => {
      const ctx = await auth(client, req, { roles: ['owner', 'admin'] });
      if (!ctx.account.dodo_customer_id) fail(409, 'No billing customer on file for this account');
      const r = await dodo().portal(ctx.account.dodo_customer_id, `${site}/#pricing`);
      return { ok: true, url: r?.link };
    }),

    'POST billing/cancel': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { roles: ['owner'] });
      const cancel = body.undo ? false : true;
      await dodo().cancelAtPeriodEnd(ctx.account.dodo_subscription_id, cancel);
      await client.query('UPDATE oc_accounts SET cancel_at_period_end = $2, updated_at = now() WHERE id = $1', [ctx.account.id, cancel]);
      await audit(client, ctx.account.id, ctx.member.id, cancel ? 'billing.cancel_scheduled' : 'billing.cancel_undone');
      return { ok: true, cancelAtPeriodEnd: cancel, currentPeriodEnd: ctx.account.current_period_end };
    }),

    'POST billing/seats': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { roles: ['owner', 'admin'] });
      if (ctx.account.plan !== 'team') fail(400, 'Seats apply to the Team plan. Upgrade with: onecontext plan buy team');
      const seats = int(body.seats, 0);
      if (seats < PLANS.team.minSeats || seats > PLANS.team.maxSeats) fail(400, `Seats must be between ${PLANS.team.minSeats} and ${PLANS.team.maxSeats}`);
      const used = await seatsInUse(client, ctx.account.id);
      if (seats < used) fail(409, `${used} seats are in use (members + pending invites). Remove members first.`);
      await dodo().changeQuantity(ctx.account.dodo_subscription_id, { productId: ctx.account.product_id, quantity: seats, addonId: env.DODO_TEAM_SEAT_ADDON });
      await client.query('UPDATE oc_accounts SET seats = $2, updated_at = now() WHERE id = $1', [ctx.account.id, seats]);
      await audit(client, ctx.account.id, ctx.member.id, 'billing.seats', { seats });
      return { ok: true, seats, used };
    }),

    /* ---------------- encrypted sync */
    'POST sync/vaults': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'cloud_sync' });
      const personal = Array.isArray(body.personal) ? body.personal.slice(0, 200) : [];
      for (const p of personal) {
        const name = str(p.name, 80), label = str(p.label, 600);
        if (!/^[a-f0-9]{32,64}$/.test(name)) continue;
        await client.query(
          `INSERT INTO oc_vaults (id, account_id, kind, owner_member_id, name, label, created_by) SELECT $1,$2,'personal',$3,$4,$5,$3
           WHERE NOT EXISTS (SELECT 1 FROM oc_vaults WHERE kind = 'personal' AND owner_member_id = $3 AND name = $4 AND deleted_at IS NULL)`,
          [randomId('vlt'), ctx.account.id, ctx.member.id, name, label || null]);
      }
      const own = await client.query(`SELECT id, kind, name, label FROM oc_vaults WHERE kind = 'personal' AND owner_member_id = $1 AND deleted_at IS NULL ORDER BY created_at`, [ctx.member.id]);
      const vaults = own.rows.map((v) => ({ ...v, canWrite: true }));
      if (ctx.ent.features.includes('team_vaults')) {
        const admin = ['owner', 'admin'].includes(ctx.member.role);
        const team = await client.query(
          `SELECT v.id, v.kind, v.name, v.label, k.wrapped FROM oc_vaults v
           LEFT JOIN oc_vault_keys k ON k.vault_id = v.id AND k.member_id = $2
           WHERE v.kind = 'team' AND v.account_id = $1 AND v.deleted_at IS NULL
             AND ($3 OR EXISTS (SELECT 1 FROM oc_vault_grants g WHERE g.vault_id = v.id AND g.member_id = $2)) ORDER BY v.created_at`,
          [ctx.account.id, ctx.member.id, admin]);
        for (const v of team.rows) {
          let needsKeys = [];
          if (v.wrapped) {
            // Members who may read this vault but have no copy of its key yet: any member holding the key wraps it for them.
            const need = await client.query(
              `SELECT m.id AS "memberId", m.public_key AS "publicKey" FROM oc_members m
               WHERE m.account_id = $1 AND m.revoked_at IS NULL AND m.public_key IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM oc_vault_keys k WHERE k.vault_id = $2 AND k.member_id = m.id)
                 AND (m.role IN ('owner','admin') OR EXISTS (SELECT 1 FROM oc_vault_grants g WHERE g.vault_id = $2 AND g.member_id = m.id))`,
              [ctx.account.id, v.id]);
            needsKeys = need.rows;
          }
          vaults.push({ id: v.id, kind: 'team', name: v.name, label: v.label, wrappedKey: v.wrapped || null, needsKeys, canWrite: admin || ctx.member.role === 'member' });
        }
      }
      return { ok: true, vaults, policy: ctx.account.policy, role: ctx.member.role };
    }),

    'POST sync/pull': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'cloud_sync' });
      const { vault } = await vaultAccess(client, ctx, body.vaultId);
      const cursor = Math.max(0, int(body.cursor, 0));
      const limit = Math.min(500, Math.max(1, int(body.limit, 200)));
      const { rows } = await client.query(
        `SELECT object_id AS "objectId", seq, blob, hash, deleted FROM oc_objects WHERE vault_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
        [vault.id, cursor, limit + 1]);
      const more = rows.length > limit;
      const items = rows.slice(0, limit);
      return { ok: true, items, cursor: items.length ? items.at(-1).seq : cursor, more };
    }),

    'POST sync/push': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'cloud_sync' });
      const { vault, canWrite } = await vaultAccess(client, ctx, body.vaultId);
      if (!canWrite) fail(403, 'Viewers can read team vaults but not change them.');
      const items = Array.isArray(body.items) ? body.items : [];
      if (items.length > 500) fail(400, 'Push at most 500 objects per request');
      let incoming = 0;
      for (const it of items) {
        if (!/^[A-Za-z0-9_-]{16,128}$/.test(String(it.objectId || ''))) fail(400, 'Invalid objectId');
        if (!/^[A-Za-z0-9_-]{16,128}$/.test(String(it.hash || ''))) fail(400, 'Invalid hash');
        if (!it.deleted && (typeof it.blob !== 'string' || !it.blob.startsWith('v1.') || it.blob.length > MAX_BLOB)) fail(413, 'Each encrypted page must be a v1 blob under 1.5 MB');
        incoming += it.deleted ? 0 : it.blob.length;
      }
      const used = await client.query(`SELECT coalesce(sum(o.size),0) AS n FROM oc_objects o JOIN oc_vaults v ON v.id = o.vault_id WHERE v.account_id = $1 AND NOT o.deleted`, [ctx.account.id]);
      const quota = STORAGE_BYTES_PER_SEAT * Math.max(1, ctx.account.seats);
      if (Number(used.rows[0].n) + incoming > quota) fail(507, `Encrypted storage is full (${Math.round(quota / 1024 ** 3)} GB on this plan).`);
      let accepted = 0;
      for (const it of items) {
        const r = await client.query(
          `INSERT INTO oc_objects (vault_id, object_id, blob, hash, size, deleted, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (vault_id, object_id) DO UPDATE SET blob = EXCLUDED.blob, hash = EXCLUDED.hash, size = EXCLUDED.size, deleted = EXCLUDED.deleted,
             seq = nextval('oc_object_seq'), updated_at = now(), updated_by = EXCLUDED.updated_by
           WHERE oc_objects.hash IS DISTINCT FROM EXCLUDED.hash OR oc_objects.deleted IS DISTINCT FROM EXCLUDED.deleted RETURNING seq`,
          [vault.id, it.objectId, it.deleted ? null : it.blob, it.hash, it.deleted ? 0 : it.blob.length, !!it.deleted, ctx.member.id]);
        if (r.rows[0]) accepted++;
      }
      return { ok: true, accepted };
    }),

    'POST sync/keys': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'team_vaults' });
      const { vault } = await vaultAccess(client, ctx, body.vaultId);
      const mine = await client.query('SELECT 1 FROM oc_vault_keys WHERE vault_id = $1 AND member_id = $2', [vault.id, ctx.member.id]);
      if (!mine.rows.length) fail(403, 'Only members who hold this vault key can share it');
      let stored = 0;
      for (const k of (Array.isArray(body.keys) ? body.keys : []).slice(0, 500)) {
        const target = await client.query(
          `SELECT 1 FROM oc_members m WHERE m.id = $1 AND m.account_id = $2 AND m.revoked_at IS NULL
             AND (m.role IN ('owner','admin') OR EXISTS (SELECT 1 FROM oc_vault_grants g WHERE g.vault_id = $3 AND g.member_id = m.id))`,
          [str(k.memberId, 80), ctx.account.id, vault.id]);
        if (!target.rows.length || typeof k.wrapped !== 'string' || k.wrapped.length > 2000) continue;
        const r = await client.query('INSERT INTO oc_vault_keys (vault_id, member_id, wrapped, wrapped_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING 1', [vault.id, k.memberId, k.wrapped, ctx.member.id]);
        stored += r.rows.length;
      }
      return { ok: true, stored };
    }),

    /* ---------------- team administration */
    'GET team': async ({ req }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'team_vaults' });
      const admin = ['owner', 'admin'].includes(ctx.member.role);
      const members = await client.query(
        `SELECT m.id, m.email, m.role, m.created_at::text AS joined, (m.public_key IS NOT NULL) AS "syncReady",
                coalesce((SELECT json_agg(v.name ORDER BY v.name) FROM oc_vault_grants g JOIN oc_vaults v ON v.id = g.vault_id AND v.deleted_at IS NULL WHERE g.member_id = m.id), '[]') AS vaults
         FROM oc_members m WHERE m.account_id = $1 AND m.revoked_at IS NULL ORDER BY m.created_at`, [ctx.account.id]);
      const vaults = await client.query(
        `SELECT v.id, v.name, v.created_at::text AS created, (SELECT count(*) FROM oc_objects o WHERE o.vault_id = v.id AND NOT o.deleted) AS pages
         FROM oc_vaults v WHERE v.account_id = $1 AND v.kind = 'team' AND v.deleted_at IS NULL
           AND ($3 OR EXISTS (SELECT 1 FROM oc_vault_grants g WHERE g.vault_id = v.id AND g.member_id = $2)) ORDER BY v.name`,
        [ctx.account.id, ctx.member.id, admin]);
      const invites = admin ? (await client.query(
        `SELECT id, email, role, vault_ids AS "vaultIds", expires_at::text AS expires FROM oc_invites
         WHERE account_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at`, [ctx.account.id])).rows : [];
      return {
        ok: true, me: { id: ctx.member.id, email: ctx.member.email, role: ctx.member.role },
        account: { plan: ctx.account.plan, status: ctx.account.status, seats: ctx.account.seats, seatsUsed: await seatsInUse(client, ctx.account.id), policy: ctx.account.policy },
        members: members.rows, vaults: vaults.rows, invites,
      };
    }),

    'POST team/vaults': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'team_vaults', roles: ['owner', 'admin'] });
      const name = str(body.name, 60);
      if (!/^[a-z0-9][a-z0-9._-]{0,59}$/i.test(name)) fail(400, 'Vault names use letters, digits, . _ - (max 60)');
      if (typeof body.wrappedKey !== 'string' || body.wrappedKey.length > 2000) fail(400, 'wrappedKey is required (the CLI creates it)');
      const id = randomId('vlt');
      try {
        await client.query(`INSERT INTO oc_vaults (id, account_id, kind, name, created_by) VALUES ($1,$2,'team',$3,$4)`, [id, ctx.account.id, name, ctx.member.id]);
      } catch (e) { if (e.code === '23505') fail(409, `A team vault named "${name}" already exists`); throw e; }
      await client.query('INSERT INTO oc_vault_keys (vault_id, member_id, wrapped, wrapped_by) VALUES ($1,$2,$3,$2)', [id, ctx.member.id, body.wrappedKey]);
      await audit(client, ctx.account.id, ctx.member.id, 'vault.created', { vault: name });
      return { ok: true, vault: { id, name } };
    }),

    'POST team/vaults/delete': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'team_vaults', roles: ['owner', 'admin'] });
      const { vault } = await vaultAccess(client, ctx, body.vaultId);
      if (vault.kind !== 'team') fail(400, 'Only team vaults can be deleted here');
      await client.query('UPDATE oc_vaults SET deleted_at = now() WHERE id = $1', [vault.id]);
      await client.query('DELETE FROM oc_objects WHERE vault_id = $1', [vault.id]);
      await audit(client, ctx.account.id, ctx.member.id, 'vault.deleted', { vault: vault.name });
      return { ok: true };
    }),

    'POST team/invites': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'access_controls', roles: ['owner', 'admin'] });
      const email = str(body.email, 254).toLowerCase();
      if (!validEmail(email)) fail(400, 'Enter a valid email to invite');
      const role = body.role || 'member';
      if (!['admin', 'member', 'viewer'].includes(role)) fail(400, 'role must be admin, member or viewer');
      if (role === 'admin' && ctx.member.role !== 'owner') fail(403, 'Only the owner can invite admins');
      const dup = await client.query(`SELECT 1 FROM oc_members WHERE account_id = $1 AND lower(email) = $2 AND revoked_at IS NULL`, [ctx.account.id, email]);
      if (dup.rows.length) fail(409, `${email} is already a member`);
      const used = await seatsInUse(client, ctx.account.id);
      if (used >= ctx.account.seats) fail(409, `All ${ctx.account.seats} seats are in use. Add seats: onecontext plan seats ${ctx.account.seats + 1}`);
      const wanted = (Array.isArray(body.vaults) ? body.vaults : []).map((v) => str(v, 60)).filter(Boolean);
      const vaultIds = [];
      for (const name of wanted) {
        const r = await client.query(`SELECT id FROM oc_vaults WHERE account_id = $1 AND kind = 'team' AND deleted_at IS NULL AND (id = $2 OR lower(name) = lower($2))`, [ctx.account.id, name]);
        if (!r.rows[0]) fail(404, `No team vault named "${name}"`);
        vaultIds.push(r.rows[0].id);
      }
      const token = randomBytes(24).toString('base64url');
      const id = randomId('inv');
      await client.query(
        `INSERT INTO oc_invites (id, account_id, email, role, vault_ids, token_hash, created_by, expires_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7, now() + interval '${INVITE_TTL_DAYS} days')`,
        [id, ctx.account.id, email, role, vaultIds, sha256hex(token), ctx.member.id]);
      await audit(client, ctx.account.id, ctx.member.id, 'invite.created', { email, role, vaults: wanted });
      const code = `ocinv_${token}`;
      const mailed = await mail({
        to: email, replyTo: validEmail(ctx.member.email) ? ctx.member.email : undefined,
        subject: `${ctx.member.email} invited you to a OneContext team`,
        text: [`${ctx.member.email} invited you to their OneContext Team as ${role}.`, '', 'Install OneContext and join:', '',
          '  npm i -g @wecre8agency/onecontext && onecontext install', `  onecontext team join ${code}`, '', `This invite expires in ${INVITE_TTL_DAYS} days.`].join('\n'),
      });
      return { ok: true, inviteId: id, code, role, email, vaults: wanted, emailed: !!mailed.sent };
    }),

    'POST team/invites/revoke': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'access_controls', roles: ['owner', 'admin'] });
      const r = await client.query(`UPDATE oc_invites SET revoked_at = now() WHERE account_id = $1 AND (id = $2 OR lower(email) = lower($2)) AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id`, [ctx.account.id, str(body.invite, 254)]);
      if (!r.rows.length) fail(404, 'No pending invite found');
      return { ok: true, revoked: r.rows.length };
    }),

    'POST team/join': async ({ req, body }) => {
      rateLimit('join:' + clientIp(req), 20, 10 * 60e3);
      const code = str(body.code, 120);
      const m = /^ocinv_([A-Za-z0-9_-]{24,64})$/.exec(code);
      if (!m) fail(400, 'Invite codes look like ocinv_...');
      return db(async (client) => tx(client, async () => {
        const { rows } = await client.query(`SELECT * FROM oc_invites WHERE token_hash = $1 FOR UPDATE`, [sha256hex(m[1])]);
        const inv = rows[0];
        if (!inv || inv.revoked_at) fail(404, 'This invite is not valid. Ask your team admin for a new one.');
        if (inv.accepted_at) fail(409, 'This invite was already used. Ask your team admin for a new one.');
        if (Date.parse(toIso(inv.expires_at)) < now()) fail(410, 'This invite expired. Ask your team admin for a new one.');
        const acc = normAccount((await client.query('SELECT * FROM oc_accounts WHERE id = $1', [inv.account_id])).rows[0]);
        if (!isEntitled(acc, now()) || acc.plan !== 'team') fail(402, 'The team subscription is not active.');
        const members = await client.query('SELECT count(*) AS n FROM oc_members WHERE account_id = $1 AND revoked_at IS NULL', [acc.id]);
        if (Number(members.rows[0].n) >= acc.seats) fail(409, 'All seats on this team are in use. Ask the owner to add a seat.');
        const memberId = randomId('mem');
        await client.query('INSERT INTO oc_members (id, account_id, email, role) VALUES ($1,$2,$3,$4)', [memberId, acc.id, inv.email, inv.role]);
        for (const vid of inv.vault_ids || []) await client.query('INSERT INTO oc_vault_grants (vault_id, member_id, granted_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [vid, memberId, inv.created_by]);
        await client.query('UPDATE oc_invites SET accepted_at = now() WHERE id = $1', [inv.id]);
        const key = await issueKey(client, memberId, acc.mode);
        await audit(client, acc.id, memberId, 'member.joined', { email: inv.email, role: inv.role });
        return { ok: true, licenseKey: key, role: inv.role, email: inv.email };
      }));
    },

    'POST team/members/role': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'access_controls', roles: ['owner', 'admin'] });
      const role = body.role;
      if (!['admin', 'member', 'viewer'].includes(role)) fail(400, 'role must be admin, member or viewer');
      const t = await findMember(client, ctx, body.member);
      if (t.role === 'owner') fail(403, 'The owner role cannot be changed');
      if ((role === 'admin' || t.role === 'admin') && ctx.member.role !== 'owner') fail(403, 'Only the owner can grant or remove admin');
      await client.query('UPDATE oc_members SET role = $2 WHERE id = $1', [t.id, role]);
      await audit(client, ctx.account.id, ctx.member.id, 'member.role', { email: t.email, from: t.role, to: role });
      return { ok: true, email: t.email, role };
    }),

    'POST team/members/remove': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'access_controls', roles: ['owner', 'admin'] });
      const t = await findMember(client, ctx, body.member);
      if (t.role === 'owner') fail(403, 'The owner cannot be removed');
      if (t.role === 'admin' && ctx.member.role !== 'owner') fail(403, 'Only the owner can remove an admin');
      await client.query('UPDATE oc_members SET revoked_at = now(), key_hash = NULL WHERE id = $1', [t.id]);
      await client.query('DELETE FROM oc_vault_grants WHERE member_id = $1', [t.id]);
      await client.query('DELETE FROM oc_vault_keys WHERE member_id = $1', [t.id]);
      await audit(client, ctx.account.id, ctx.member.id, 'member.removed', { email: t.email });
      return { ok: true, removed: t.email };
    }),

    'POST team/grants': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'access_controls', roles: ['owner', 'admin'] });
      const t = await findMember(client, ctx, body.member);
      const { vault } = await vaultAccess(client, ctx, await vaultIdByName(client, ctx, body.vault));
      if (body.grant === false) {
        await client.query('DELETE FROM oc_vault_grants WHERE vault_id = $1 AND member_id = $2', [vault.id, t.id]);
        if (!['owner', 'admin'].includes(t.role)) await client.query('DELETE FROM oc_vault_keys WHERE vault_id = $1 AND member_id = $2', [vault.id, t.id]);
      } else {
        await client.query('INSERT INTO oc_vault_grants (vault_id, member_id, granted_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [vault.id, t.id, ctx.member.id]);
      }
      await audit(client, ctx.account.id, ctx.member.id, body.grant === false ? 'vault.revoke' : 'vault.grant', { email: t.email, vault: vault.name });
      return { ok: true, email: t.email, vault: vault.name, granted: body.grant !== false };
    }),

    'POST team/policy': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'strict_redaction', roles: ['owner', 'admin'] });
      if (typeof body.strictRedaction !== 'boolean') fail(400, 'strictRedaction must be true or false');
      const policy = { ...(ctx.account.policy || {}), strictRedaction: body.strictRedaction };
      await client.query('UPDATE oc_accounts SET policy = $2::jsonb, updated_at = now() WHERE id = $1', [ctx.account.id, policy]);
      await audit(client, ctx.account.id, ctx.member.id, 'policy.updated', policy);
      return { ok: true, policy };
    }),

    /* ---------------- skill packs */
    'GET packs': async ({ req }) => db(async (client) => {
      await auth(client, req, { feature: 'skill_packs' });
      return { ok: true, packs: PACKS };
    }),

    /* ---------------- long-term savings history */
    'POST savings/sync': async ({ req, body }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'savings_history' });
      const deviceId = str(body.deviceId, 80);
      if (!deviceId) fail(400, 'deviceId is required');
      const days = (Array.isArray(body.days) ? body.days : []).slice(-800);
      let stored = 0;
      for (const d of days) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d.day || ''))) continue;
        await client.query(
          `INSERT INTO oc_savings_days (member_id, device_id, day, saved, added, calls, injections) VALUES ($1,$2,$3::date,$4,$5,$6,$7)
           ON CONFLICT (member_id, device_id, day) DO UPDATE SET saved = EXCLUDED.saved, added = EXCLUDED.added, calls = EXCLUDED.calls, injections = EXCLUDED.injections, updated_at = now()`,
          [ctx.member.id, deviceId, d.day, Math.max(0, int(d.saved, 0)), Math.max(0, int(d.added, 0)), Math.max(0, int(d.calls, 0)), Math.max(0, int(d.injections, 0))]);
        stored++;
      }
      return { ok: true, stored };
    }),

    'GET savings/history': async ({ req, query }) => db(async (client) => {
      const ctx = await auth(client, req, { feature: 'savings_history' });
      const months = Math.min(120, Math.max(1, int(query.get('months'), 12)));
      const { rows } = await client.query(
        `SELECT to_char(date_trunc('month', day), 'YYYY-MM') AS month, sum(saved) AS saved, sum(added) AS added, sum(calls) AS calls, sum(injections) AS injections, count(DISTINCT device_id) AS devices
         FROM oc_savings_days WHERE member_id = $1 AND day >= (date_trunc('month', now()) - make_interval(months => $2 - 1))::date GROUP BY 1 ORDER BY 1`,
        [ctx.member.id, months]);
      const tot = await client.query(`SELECT coalesce(sum(saved),0) AS saved, coalesce(sum(added),0) AS added, min(day)::text AS since, count(DISTINCT device_id) AS devices FROM oc_savings_days WHERE member_id = $1`, [ctx.member.id]);
      const t = tot.rows[0];
      return {
        ok: true,
        months: rows.map((r) => ({ month: r.month, saved: Number(r.saved), added: Number(r.added), net: Number(r.saved) - Number(r.added), calls: Number(r.calls), injections: Number(r.injections), devices: Number(r.devices) })),
        total: { saved: Number(t.saved), added: Number(t.added), net: Number(t.saved) - Number(t.added), since: t.since, devices: Number(t.devices) },
      };
    }),

    /* ---------------- support */
    'POST support': async ({ req, body }) => {
      rateLimit('support:' + clientIp(req), 6, 60 * 60e3);
      const message = str(body.message, 8000);
      if (message.length < 5) fail(400, 'Describe the problem in a few words');
      return db(async (client) => {
        let ctx = null;
        if (req.headers.authorization) ctx = await auth(client, req);
        const priority = ctx?.ent.features.includes('priority_support') ? 'priority' : 'standard';
        const email = ctx?.member.email || (validEmail(str(body.email, 254)) ? str(body.email, 254) : null);
        if (!email) fail(400, 'Add --email so we can reply (or activate your license first)');
        const id = randomId('tkt', 10);
        const subject = str(body.subject, 140) || message.split('\n')[0].slice(0, 80);
        await client.query('INSERT INTO oc_tickets (id, account_id, member_id, email, plan, priority, subject, message) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          [id, ctx?.account.id || null, ctx?.member.id || null, email, ctx?.ent.plan || 'free', priority, subject, message]);
        const plan = ctx?.ent.plan || 'free';
        const sent = await mail({
          to: supportTo, replyTo: email,
          subject: `${priority === 'priority' ? `[PRIORITY · ${PLANS[plan].name}] ` : '[Support] '}${subject} (${id})`,
          text: [`Ticket: ${id}`, `From: ${email}`, `Plan: ${plan}${ctx ? ` (${ctx.member.role}, ${ctx.account.seats} seat(s))` : ''}`, `Priority: ${priority}`,
            `Version: ${str(body.version, 20) || '?'}  Platform: ${str(body.platform, 40) || '?'}`, '', message].join('\n'),
        });
        return {
          ok: true, ticketId: id, priority, emailed: !!sent.sent,
          responseTarget: priority === 'priority' ? 'within 1 business day' : 'best effort (usually within 3 business days)',
        };
      });
    },
  };

  async function findMember(client, ctx, ref) {
    const r = str(ref, 254);
    const { rows } = await client.query(`SELECT * FROM oc_members WHERE account_id = $1 AND revoked_at IS NULL AND (id = $2 OR lower(email) = lower($2))`, [ctx.account.id, r]);
    if (!rows[0]) fail(404, `No team member "${r}"`);
    return rows[0];
  }
  async function vaultIdByName(client, ctx, ref) {
    const r = str(ref, 80);
    const { rows } = await client.query(`SELECT id FROM oc_vaults WHERE account_id = $1 AND kind = 'team' AND deleted_at IS NULL AND (id = $2 OR lower(name) = lower($2))`, [ctx.account.id, r]);
    if (!rows[0]) fail(404, `No team vault "${r}"`);
    return rows[0].id;
  }

  Object.assign(routes, authRoutes({ env, db, fetchImpl, now, site, secret, fail, rateLimit, clientIp, dodo }));

  return async function handler(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://local');
      let route = url.searchParams.get('__path');
      if (route === null) route = url.pathname.replace(/^\/api\/v1\/?/, '');
      route = route.replace(/^\/+|\/+$/g, '');
      url.searchParams.delete('__path');
      const fn = routes[`${req.method} ${route}`];
      if (!fn) {
        const allowed = Object.keys(routes).filter((k) => k.endsWith(' ' + route)).map((k) => k.split(' ')[0]);
        return send(res, allowed.length ? 405 : 404, { ok: false, error: allowed.length ? `Use ${allowed.join(' or ')}` : 'Not found' });
      }
      const raw = req.method === 'GET' ? '' : await readRaw(req);
      const body = route === 'webhooks/dodo' ? {} : req.method === 'GET' ? {} : parseJson(raw);
      const out = await fn({ req, body, raw, query: url.searchParams });
      if (out?.__cookies) { res.setHeader('set-cookie', out.__cookies); delete out.__cookies; }
      if (out && typeof out.__redirect === 'string') { res.statusCode = 302; res.setHeader('location', out.__redirect); res.setHeader('cache-control', 'no-store'); return res.end(); }
      if (out?.__pdf) {
        res.statusCode = 200;
        for (const [k, val] of Object.entries({ 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${out.name}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })) res.setHeader(k, val);
        return res.end(out.__pdf);
      }
      return send(res, 200, out);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e?.status && e.status >= 400 && e.status < 600 ? (e.constructor?.name === 'DodoError' ? 502 : e.status) : 500;
      if (status >= 500) console.error('onecontext api:', e?.message || e);
      return send(res, status, { ok: false, error: status === 500 ? 'Internal error' : e.message, ...(e.extra || {}) });
    }
  };
}
