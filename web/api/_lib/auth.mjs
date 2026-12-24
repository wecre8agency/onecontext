// Account login for the CLI (device flow, like `gh auth login` / `claude login`) with Google sign-in,
// plus an anonymous daily usage ping and an admin stats view.
//
// Flow: CLI POST auth/device -> {device_code, user_code, verification_url}. The user opens
// /login?code=USER-CODE, clicks "Continue with Google" -> auth/google/start -> Google -> auth/google/callback,
// which verifies the Google ID token, upserts the user and approves the request. The CLI polls
// auth/token until it gets a long-lived token. Only SHA-256 hashes of device codes and tokens are stored.
//
// Website login: /login -> auth/google/web -> the same Google callback -> an HttpOnly session cookie -> /account.
// The account page shows the profile, plans, payments and signed-in sessions of that verified email.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { randomId, sha256hex, EXTRA_SCHEMA } from './store.mjs';
import { PLANS } from './plans.mjs';

export const AUTH_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS oc_users (
  id            text PRIMARY KEY,
  email         text NOT NULL,
  name          text,
  google_sub    text UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS oc_waitlist (
  email         text NOT NULL,
  plan          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (email, plan)
);
CREATE UNIQUE INDEX IF NOT EXISTS oc_users_email ON oc_users (lower(email));
CREATE TABLE IF NOT EXISTS oc_login_requests (
  device_hash   text PRIMARY KEY,
  user_code     text NOT NULL UNIQUE,
  user_id       text REFERENCES oc_users(id) ON DELETE CASCADE,
  client        jsonb NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  approved_at   timestamptz,
  issued_at     timestamptz
);
CREATE TABLE IF NOT EXISTS oc_user_tokens (
  token_hash    text PRIMARY KEY,
  user_id       text NOT NULL REFERENCES oc_users(id) ON DELETE CASCADE,
  install_id    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz
);
CREATE TABLE IF NOT EXISTS oc_installs (
  install_id    text PRIMARY KEY,
  user_id       text REFERENCES oc_users(id) ON DELETE SET NULL,
  version       text,
  os            text,
  node          text,
  agents        jsonb NOT NULL DEFAULT '[]',
  saved_tokens  bigint NOT NULL DEFAULT 0,
  notes         integer NOT NULL DEFAULT 0,
  commands      jsonb NOT NULL DEFAULT '{}',
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS oc_install_days (
  install_id    text NOT NULL,
  day           date NOT NULL,
  PRIMARY KEY (install_id, day)
);
ALTER TABLE oc_user_tokens ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'cli';
ALTER TABLE oc_user_tokens ADD COLUMN IF NOT EXISTS os text;
ALTER TABLE oc_user_tokens ADD COLUMN IF NOT EXISTS expires_at timestamptz;
`;
const WEB_SESSION_DAYS = 30;

const LOGIN_TTL_MS = 10 * 60 * 1000;
const POLL_SECONDS = 3;
const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789'; // no vowels (no words), no 0/O/1/I
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_TOKENINFO = 'https://oauth2.googleapis.com/tokeninfo';

function userCode() {
  const b = randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[b[i] % CODE_ALPHABET.length];
  return s.slice(0, 4) + '-' + s.slice(4);
}
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(.{4})(.{4})$/, '$1-$2');
const clip = (v, n) => String(v ?? '').slice(0, n);
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

/** State for the Google round trip: the user code, signed so it cannot be swapped mid-flow. */
function signState(secret, code) {
  const mac = createHmac('sha256', secret).update('oc-login-state:' + code).digest('base64url').slice(0, 32);
  return `${code}.${mac}`;
}
function readState(secret, state) {
  const [code, mac] = String(state || '').split('.');
  return code && mac && safeEq(signState(secret, code), `${code}.${mac}`) ? code : null;
}

function cookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
/** "Chrome on macOS" from a User-Agent; enough to recognise a session, no fingerprint. */
export function browserLabel(ua) {
  const s = String(ua || '');
  const b = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox' : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'Browser';
  const o = /iPhone|iPad/.test(s) ? 'iOS' : /Android/.test(s) ? 'Android' : /Mac OS X/.test(s) ? 'macOS' : /Windows/.test(s) ? 'Windows' : /Linux/.test(s) ? 'Linux' : '';
  return o ? `${b} on ${o}` : b;
}

export function authRoutes({ env, db, fetchImpl, now, site, secret, fail, rateLimit, clientIp, dodo }) {
  const googleId = () => env.GOOGLE_CLIENT_ID || fail(503, 'Google sign-in is not configured yet');
  const googleSecret = () => env.GOOGLE_CLIENT_SECRET || fail(503, 'Google sign-in is not configured yet');
  const redirectUri = () => `${site}/api/v1/auth/google/callback`;
  const page = (path, params = {}) => `${site}${path}${Object.keys(params).length ? '?' + new URLSearchParams(params) : ''}`;

  async function userFromToken(client, req) {
    const m = /^Bearer\s+(oc_user_[A-Za-z0-9]+)$/.exec(String(req.headers.authorization || ''));
    if (!m) return null;
    const { rows } = await client.query(
      `UPDATE oc_user_tokens t SET last_used_at = now() FROM oc_users u
       WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND u.id = t.user_id
       RETURNING u.id, u.email, u.name, t.token_hash`, [sha256hex(m[1])]);
    return rows[0] || null;
  }

  const secure = site.startsWith('https:') ? '; Secure' : '';
  const setCookie = (name, value, { maxAge, path = '/', httpOnly = true }) => `${name}=${value}; Path=${path}; Max-Age=${maxAge}; SameSite=Lax${httpOnly ? '; HttpOnly' : ''}${secure}`;
  // oc_in only tells the static pages to say "Account" instead of "Log in"; it grants nothing.
  const sessionCookies = (token) => {
    const maxAge = token ? WEB_SESSION_DAYS * 86400 : 0;
    return [setCookie('oc_session', token, { maxAge, path: '/api/v1' }), setCookie('oc_in', token ? '1' : '', { maxAge, httpOnly: false })];
  };

  async function webUser(client, req) {
    const token = cookie(req, 'oc_session');
    if (!/^oc_user_[A-Za-z0-9]+$/.test(token)) return null;
    const { rows } = await client.query(
      `UPDATE oc_user_tokens t SET last_used_at = now() FROM oc_users u
       WHERE t.token_hash = $1 AND t.kind = 'web' AND t.revoked_at IS NULL AND t.expires_at > now() AND u.id = t.user_id
       RETURNING u.id, u.email, u.name, u.created_at, t.token_hash`, [sha256hex(token)]);
    return rows[0] || null;
  }
  const needWebUser = async (client, req) => (await webUser(client, req)) || fail(401, 'Log in to see your account');
  /** Cookie-authenticated writes must come from our own pages. */
  /** Payment customers whose bills this user may see (plans they own). */
  const customersOf = (req) => db(async (c) => {
    const u = await needWebUser(c, req);
    return [...new Set((await accountsOf(c, u.email)).filter((a) => a.role === 'owner' && a.dodo_customer_id).map((a) => a.dodo_customer_id))];
  });
  const sameOrigin = (req) => { if (String(req.headers.origin || '') !== new URL(site).origin) fail(403, 'Cross-site request refused'); };

  /** Plans this verified email belongs to. Bills are shown to the owner only. */
  async function accountsOf(client, email) {
    const { rows } = await client.query(
      `SELECT a.*, m.role FROM oc_members m JOIN oc_accounts a ON a.id = m.account_id
       WHERE lower(m.email) = lower($1) AND m.revoked_at IS NULL ORDER BY a.created_at DESC`, [email]);
    return rows;
  }
  const isoDate = (v) => { const d = v instanceof Date ? v : new Date(String(v ?? '').replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')); return v && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };

  return {
    /** Website login: Google with a one-time nonce that only this browser holds. */
    'GET auth/google/web': async ({ req }) => {
      rateLimit('web-login:' + clientIp(req), 40, 10 * 60 * 1000);
      const nonce = 'web' + randomBytes(16).toString('hex');
      const params = { client_id: googleId(), redirect_uri: redirectUri(), response_type: 'code', scope: 'openid email profile',
        state: signState(secret(), nonce), prompt: 'select_account', access_type: 'online' };
      return { __redirect: `${GOOGLE_AUTH}?${new URLSearchParams(params)}`, __cookies: [setCookie('oc_login', nonce, { maxAge: 600, path: '/api/v1/auth' })] };
    },

    'GET account': async ({ req }) => db(async (c) => {
      const u = await needWebUser(c, req);
      const { rows: sessions } = await c.query(
        `SELECT t.token_hash, t.kind, t.created_at, t.last_used_at, t.os FROM oc_user_tokens t
         WHERE t.user_id = $1 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) ORDER BY t.last_used_at DESC LIMIT 50`, [u.id]);
      const plans = (await accountsOf(c, u.email)).map((a) => ({
        id: a.id, plan: PLANS[a.plan]?.name || a.plan, priceUsd: PLANS[a.plan]?.priceUsd ?? null, unit: PLANS[a.plan]?.unit || 'month', status: a.status, role: a.role, seats: Number(a.seats),
        periodEnd: isoDate(a.current_period_end), cancelAtPeriodEnd: !!a.cancel_at_period_end, test: a.mode === 'test', since: isoDate(a.created_at),
        billing: a.role === 'owner' && !!a.dodo_customer_id,
      }));
      return { ok: true, user: { id: u.id, email: u.email, name: u.name, createdAt: isoDate(u.created_at) }, plans,
        sessions: sessions.map((s) => ({ id: s.token_hash.slice(0, 16), kind: s.kind, os: s.os || null,
          createdAt: isoDate(s.created_at), lastUsedAt: isoDate(s.last_used_at), current: s.token_hash === u.token_hash })) };
    }),

    /** Payments of the plans this user owns, live from Dodo. */
    /** One bill as a PDF, only when it belongs to a customer this user owns. */
    'GET account/invoice': async ({ req, query }) => {
      const id = String(query.get('id') || '');
      if (!/^pay_[A-Za-z0-9_]{1,80}$/.test(id)) fail(400, 'Bill id required');
      const customers = await customersOf(req);
      const lists = await Promise.all(customers.map((c) => dodo().payments(c)));
      if (!lists.some((l) => (l?.items || []).some((p) => p.payment_id === id))) fail(404, 'Bill not found');
      return { __pdf: await dodo().invoice(id), name: `onecontext-${id}.pdf` };
    },

    'GET account/payments': async ({ req }) => {
      const customers = await customersOf(req);
      let unavailable = false;
      const lists = await Promise.all(customers.map((id) => dodo().payments(id).catch((e) => { console.error('onecontext payments:', e?.message); unavailable = true; return { items: [] }; })));
      const payments = lists.flatMap((l) => l?.items || []).map((p) => ({ id: p.payment_id, amount: Number(p.total_amount) || 0, currency: p.currency || 'USD', status: p.status || 'processing', createdAt: isoDate(p.created_at) }))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      return { ok: true, payments, unavailable };
    },

    /** Dodo's own page: invoices, card and cancellation. */
    'POST account/portal': async ({ req, body }) => {
      sameOrigin(req);
      const a = await db(async (c) => {
        const u = await needWebUser(c, req);
        return (await accountsOf(c, u.email)).find((x) => x.id === body.id && x.role === 'owner');
      });
      if (!a?.dodo_customer_id) fail(404, 'No billing on file for this plan');
      return { ok: true, url: (await dodo().portal(a.dodo_customer_id, page('/#account')))?.link };
    },

    'POST account/sessions/revoke': async ({ req, body }) => {
      sameOrigin(req);
      const id = String(body.id || '');
      if (!/^[0-9a-f]{16}$/.test(id)) fail(400, 'Session id required');
      return db(async (c) => {
        const u = await needWebUser(c, req);
        await c.query(`UPDATE oc_user_tokens SET revoked_at = now() WHERE user_id = $1 AND left(token_hash, 16) = $2 AND revoked_at IS NULL`, [u.id, id]);
        return { ok: true, ...(u.token_hash.startsWith(id) ? { __cookies: sessionCookies('') } : {}) };
      });
    },

    'POST account/logout': async ({ req }) => {
      sameOrigin(req);
      await db(async (c) => { const u = await webUser(c, req); if (u) await c.query(`UPDATE oc_user_tokens SET revoked_at = now() WHERE token_hash = $1`, [u.token_hash]); });
      return { ok: true, __cookies: sessionCookies('') };
    },

    /** Step 1 (CLI): start a login. */
    'POST auth/device': async ({ req, body }) => {
      rateLimit('device:' + clientIp(req), 20, 10 * 60 * 1000); // throws 429 when over the limit
      const device = randomId('ocd', 40), code = userCode();
      const client = { version: clip(body.version, 20), os: clip(body.os, 40) };
      await db((c) => c.query(
        `INSERT INTO oc_login_requests (device_hash, user_code, client, expires_at) VALUES ($1, $2, $3, $4)`,
        [sha256hex(device), code, JSON.stringify(client), new Date(now() + LOGIN_TTL_MS).toISOString()]));
      return { ok: true, device_code: device, user_code: code, verification_url: page('/login/', { code }),
        interval: POLL_SECONDS, expires_in: LOGIN_TTL_MS / 1000 };
    },

    /** Step 3 (CLI): poll until the browser side approved; returns the token once. */
    'POST auth/token': async ({ body }) => {
      const hash = sha256hex(String(body.device_code || ''));
      return db(async (c) => {
        const { rows } = await c.query(
          `SELECT r.*, u.email, u.name FROM oc_login_requests r LEFT JOIN oc_users u ON u.id = r.user_id WHERE r.device_hash = $1`, [hash]);
        const r = rows[0];
        if (!r) fail(404, 'Unknown login request; run onecontext login again');
        if (r.issued_at) fail(410, 'This login was already used; run onecontext login again');
        if (!r.approved_at) {
          if (new Date(r.expires_at).getTime() < now()) fail(410, 'Login timed out; run onecontext login again');
          return { ok: true, status: 'pending', interval: POLL_SECONDS };
        }
        const claimed = await c.query(`UPDATE oc_login_requests SET issued_at = now() WHERE device_hash = $1 AND issued_at IS NULL RETURNING 1`, [hash]);
        if (!claimed.rowCount) fail(410, 'This login was already used; run onecontext login again');
        const token = randomId('oc_user', 40);
        await c.query(`INSERT INTO oc_user_tokens (token_hash, user_id, os) VALUES ($1, $2, $3)`, [sha256hex(token), r.user_id, r.client?.os || null]);
        return { ok: true, status: 'approved', token, user: { email: r.email, name: r.name } };
      });
    },

    /** The /login page checks the code before showing the Google button. */
    'GET auth/device/check': async ({ query }) => {
      const code = normCode(query.get('code'));
      const { rows } = await db((c) => c.query(`SELECT expires_at, approved_at FROM oc_login_requests WHERE user_code = $1`, [code]));
      const r = rows[0];
      if (!r) return { ok: true, valid: false, reason: 'unknown' };
      if (r.approved_at) return { ok: true, valid: false, reason: 'used' };
      if (new Date(r.expires_at).getTime() < now()) return { ok: true, valid: false, reason: 'expired' };
      return { ok: true, valid: true, code, google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) };
    },

    /** Step 2a (browser): hand off to Google. */
    'GET auth/google/start': async ({ query }) => {
      const code = normCode(query.get('code'));
      if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) return { __redirect: page('/login/', { error: 'code' }) };
      const params = { client_id: googleId(), redirect_uri: redirectUri(), response_type: 'code', scope: 'openid email profile',
        state: signState(secret(), code), prompt: 'select_account', access_type: 'online' };
      return { __redirect: `${GOOGLE_AUTH}?${new URLSearchParams(params)}` };
    },

    /** Step 2b (browser): Google returns; verify the ID token, upsert the user, approve the login. */
    'GET auth/google/callback': async ({ req, query }) => {
      const state = readState(secret(), query.get('state'));
      const web = !!state && state.startsWith('web');
      if (web && !safeEq(state, cookie(req, 'oc_login'))) return { __redirect: page('/login/', { error: 'web' }) };
      const code = web ? '' : state;
      if (!state) return { __redirect: page('/login/', { error: 'state' }) };
      if (query.get('error') || !query.get('code')) return { __redirect: page('/login/', { ...(code ? { code } : {}), error: 'cancelled' }) };
      const tr = await fetchImpl(GOOGLE_TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code: query.get('code'), client_id: googleId(), client_secret: googleSecret(), redirect_uri: redirectUri(), grant_type: 'authorization_code' }) });
      const tj = await tr.json().catch(() => ({}));
      if (!tr.ok || !tj.id_token) return { __redirect: page('/login/', { ...(code ? { code } : {}), error: 'google' }) };
      const ir = await fetchImpl(`${GOOGLE_TOKENINFO}?id_token=${encodeURIComponent(tj.id_token)}`);
      const id = await ir.json().catch(() => ({}));
      const verified = id.email_verified === true || id.email_verified === 'true';
      if (!ir.ok || id.aud !== googleId() || !/^(?:https:\/\/)?accounts\.google\.com$/.test(String(id.iss || '')) || !id.sub || !id.email || !verified) {
        return { __redirect: page('/login/', { ...(code ? { code } : {}), error: 'google' }) };
      }
      const upsert = (c) => c.query(
        `INSERT INTO oc_users (id, email, name, google_sub) VALUES ($1, $2, $3, $4)
         ON CONFLICT (google_sub) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name, last_seen_at = now()
         RETURNING id`, [randomId('usr'), clip(id.email, 200), clip(id.name, 120) || null, String(id.sub)]);
      if (web) {
        const token = randomId('oc_user', 40);
        await db(async (c) => {
          const u = await upsert(c);
          await c.query(`INSERT INTO oc_user_tokens (token_hash, user_id, kind, os, expires_at) VALUES ($1, $2, 'web', $3, $4)`,
            [sha256hex(token), u.rows[0].id, browserLabel(req.headers['user-agent']), new Date(now() + WEB_SESSION_DAYS * 864e5).toISOString()]);
        });
        return { __redirect: page('/#account'), __cookies: [...sessionCookies(token), setCookie('oc_login', '', { maxAge: 0, path: '/api/v1/auth' })] };
      }
      const result = await db(async (c) => {
        const { rows } = await c.query(`SELECT expires_at, approved_at FROM oc_login_requests WHERE user_code = $1`, [code]);
        const r = rows[0];
        if (!r || r.approved_at || new Date(r.expires_at).getTime() < now()) return 'expired';
        const u = await upsert(c);
        await c.query(`UPDATE oc_login_requests SET user_id = $2, approved_at = now() WHERE user_code = $1 AND approved_at IS NULL`, [code, u.rows[0].id]);
        return 'ok';
      });
      return { __redirect: result === 'ok' ? page('/login/done/', { email: id.email }) : page('/login/', { error: 'expired' }) };
    },

    'GET auth/me': async ({ req }) => {
      const u = await db((c) => userFromToken(c, req));
      if (!u) fail(401, 'Not logged in; run onecontext login');
      return { ok: true, user: { email: u.email, name: u.name } };
    },

    'POST auth/logout': async ({ req }) => {
      await db(async (c) => {
        const u = await userFromToken(c, req);
        if (u) await c.query(`UPDATE oc_user_tokens SET revoked_at = now() WHERE token_hash = $1`, [u.token_hash]);
      });
      return { ok: true };
    },

    /** Anonymous daily usage ping, never tied to a login (0.4.50 sent its token; it is ignored): counts only, never note contents, prompts, code or paths. */
    'POST telemetry/ping': async ({ body }) => {
      const installId = clip(body.installId, 64);
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(installId)) fail(400, 'installId required');
      try { rateLimit('ping:' + installId, 30, 60 * 60 * 1000); } catch { return { ok: true, throttled: true }; }
      const agents = (Array.isArray(body.agents) ? body.agents : []).map((a) => clip(a, 30)).filter((a) => /^[a-z0-9-]+$/.test(a)).slice(0, 50);
      const commands = {};
      for (const [k, v] of Object.entries(body.commands && typeof body.commands === 'object' ? body.commands : {}).slice(0, 60)) {
        if (/^[a-z][a-z0-9-]{0,30}$/.test(k) && Number.isFinite(Number(v))) commands[k] = Math.min(100000, Math.max(0, Math.round(Number(v))));
      }
      const saved = Math.min(1e15, Math.max(0, Math.round(Number(body.savedTokens) || 0)));
      const notes = Math.min(1e7, Math.max(0, Math.round(Number(body.notes) || 0)));
      await db(async (c) => {
        await c.query(
          `INSERT INTO oc_installs (install_id, user_id, version, os, node, agents, saved_tokens, notes, commands)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (install_id) DO UPDATE SET user_id = NULL, version = EXCLUDED.version,
             os = EXCLUDED.os, node = EXCLUDED.node, agents = EXCLUDED.agents, saved_tokens = EXCLUDED.saved_tokens, notes = EXCLUDED.notes,
             commands = (SELECT COALESCE(jsonb_object_agg(k, COALESCE((oc_installs.commands->>k)::bigint, 0) + COALESCE((EXCLUDED.commands->>k)::bigint, 0)), '{}'::jsonb)
                         FROM (SELECT jsonb_object_keys(oc_installs.commands || EXCLUDED.commands) AS k) keys),
             last_seen_at = now()`,
          [installId, null, clip(body.version, 20), clip(body.os, 40), clip(body.node, 20), JSON.stringify(agents), saved, notes, JSON.stringify(commands)]);
        await c.query(`INSERT INTO oc_install_days (install_id, day) VALUES ($1, (now() AT TIME ZONE 'utc')::date) ON CONFLICT DO NOTHING`, [installId]);
      });
      return { ok: true };
    },

    /** Founder view: users, active installs, versions, agents, commands. Needs ONECONTEXT_ADMIN_KEY. */
    'GET admin/stats': async ({ req }) => {
      const want = env.ONECONTEXT_ADMIN_KEY;
      const got = String(req.headers['x-admin-key'] || '');
      if (!want || !got || !safeEq(sha256hex(got), sha256hex(want))) fail(401, 'Admin key required');
      return db(async (c) => {
        const one = async (sql) => (await c.query(sql)).rows[0];
        const all = async (sql) => (await c.query(sql)).rows;
        const users = await one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS new_7d,
                                        count(*) FILTER (WHERE last_seen_at > now() - interval '7 days')::int AS active_7d FROM oc_users`);
        const installs = await one(`SELECT count(*)::int AS total,
          count(*) FILTER (WHERE last_seen_at > now() - interval '1 day')::int AS active_1d,
          count(*) FILTER (WHERE last_seen_at > now() - interval '7 days')::int AS active_7d,
          count(*) FILTER (WHERE last_seen_at > now() - interval '30 days')::int AS active_30d,
          COALESCE(sum(saved_tokens), 0)::bigint AS saved_tokens FROM oc_installs`);
        const versions = await all(`SELECT version, count(*)::int AS n FROM oc_installs WHERE last_seen_at > now() - interval '30 days' GROUP BY version ORDER BY n DESC LIMIT 15`);
        const os = await all(`SELECT os, count(*)::int AS n FROM oc_installs WHERE last_seen_at > now() - interval '30 days' GROUP BY os ORDER BY n DESC LIMIT 10`);
        const agents = await all(`SELECT a AS agent, count(*)::int AS n FROM oc_installs, jsonb_array_elements_text(agents) a WHERE last_seen_at > now() - interval '30 days' GROUP BY a ORDER BY n DESC LIMIT 30`);
        const commands = await all(`SELECT k AS command, sum(v::bigint)::bigint AS n FROM oc_installs, jsonb_each_text(commands) AS e(k, v) GROUP BY k ORDER BY n DESC LIMIT 30`);
        const daily = await all(`SELECT day::text, count(*)::int AS active FROM oc_install_days WHERE day > (now() - interval '30 days')::date GROUP BY day ORDER BY day`);
        const recentUsers = await all(`SELECT email, name, created_at, last_seen_at FROM oc_users ORDER BY created_at DESC LIMIT 25`);
        return { ok: true, users, installs: { ...installs, saved_tokens: Number(installs.saved_tokens) }, versions, os, agents,
          commands: commands.map((r) => ({ ...r, n: Number(r.n) })), daily, recentUsers };
      });
    },
  };
}
EXTRA_SCHEMA.push(AUTH_SCHEMA_SQL);
