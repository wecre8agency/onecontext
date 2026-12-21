// Billing + sync store on PostgreSQL (Neon in production). One short-lived connection per request.
// The server never sees vault plaintext: sync objects are AES-256-GCM ciphertext made on the client.
import { createHash, randomBytes } from 'node:crypto';
import { connect } from './pg.mjs';

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS oc_accounts (
  id                    text PRIMARY KEY,
  email                 text NOT NULL,
  plan                  text NOT NULL,
  status                text NOT NULL DEFAULT 'pending',
  seats                 integer NOT NULL DEFAULT 1,
  dodo_customer_id      text,
  dodo_subscription_id  text UNIQUE,
  product_id            text,
  current_period_end    timestamptz,
  cancel_at_period_end  boolean NOT NULL DEFAULT false,
  policy                jsonb NOT NULL DEFAULT '{"strictRedaction": true}',
  mode                  text NOT NULL DEFAULT 'test',
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS oc_members (
  id          text PRIMARY KEY,
  account_id  text NOT NULL REFERENCES oc_accounts(id) ON DELETE CASCADE,
  email       text NOT NULL,
  role        text NOT NULL,
  key_hash    text UNIQUE,
  public_key  text,
  key_check   text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS oc_members_email ON oc_members (account_id, lower(email)) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS oc_devices (
  member_id    text NOT NULL REFERENCES oc_members(id) ON DELETE CASCADE,
  device_id    text NOT NULL,
  name         text,
  platform     text,
  version      text,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, device_id)
);
CREATE TABLE IF NOT EXISTS oc_claims (
  claim_hash   text PRIMARY KEY,
  plan         text NOT NULL,
  seats        integer NOT NULL DEFAULT 1,
  email        text,
  session_id   text,
  account_id   text REFERENCES oc_accounts(id) ON DELETE CASCADE,
  sealed_key   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  ready_at     timestamptz,
  claimed_at   timestamptz
);
CREATE TABLE IF NOT EXISTS oc_invites (
  id          text PRIMARY KEY,
  account_id  text NOT NULL REFERENCES oc_accounts(id) ON DELETE CASCADE,
  email       text NOT NULL,
  role        text NOT NULL,
  vault_ids   jsonb NOT NULL DEFAULT '[]',
  token_hash  text NOT NULL UNIQUE,
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at  timestamptz
);
CREATE TABLE IF NOT EXISTS oc_vaults (
  id               text PRIMARY KEY,
  account_id       text NOT NULL REFERENCES oc_accounts(id) ON DELETE CASCADE,
  kind             text NOT NULL,
  owner_member_id  text REFERENCES oc_members(id) ON DELETE CASCADE,
  name             text NOT NULL,
  label            text,
  created_by       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS oc_vaults_personal ON oc_vaults (owner_member_id, name) WHERE kind = 'personal' AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS oc_vaults_team ON oc_vaults (account_id, lower(name)) WHERE kind = 'team' AND deleted_at IS NULL;
CREATE TABLE IF NOT EXISTS oc_vault_grants (
  vault_id   text NOT NULL REFERENCES oc_vaults(id) ON DELETE CASCADE,
  member_id  text NOT NULL REFERENCES oc_members(id) ON DELETE CASCADE,
  granted_by text,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (vault_id, member_id)
);
CREATE TABLE IF NOT EXISTS oc_vault_keys (
  vault_id   text NOT NULL REFERENCES oc_vaults(id) ON DELETE CASCADE,
  member_id  text NOT NULL REFERENCES oc_members(id) ON DELETE CASCADE,
  wrapped    text NOT NULL,
  wrapped_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (vault_id, member_id)
);
CREATE SEQUENCE IF NOT EXISTS oc_object_seq;
CREATE TABLE IF NOT EXISTS oc_objects (
  vault_id    text NOT NULL REFERENCES oc_vaults(id) ON DELETE CASCADE,
  object_id   text NOT NULL,
  seq         bigint NOT NULL DEFAULT nextval('oc_object_seq'),
  blob        text,
  hash        text NOT NULL,
  size        integer NOT NULL DEFAULT 0,
  deleted     boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text,
  PRIMARY KEY (vault_id, object_id)
);
CREATE INDEX IF NOT EXISTS oc_objects_changes ON oc_objects (vault_id, seq);
CREATE TABLE IF NOT EXISTS oc_savings_days (
  member_id   text NOT NULL REFERENCES oc_members(id) ON DELETE CASCADE,
  device_id   text NOT NULL,
  day         date NOT NULL,
  saved       bigint NOT NULL DEFAULT 0,
  added       bigint NOT NULL DEFAULT 0,
  calls       integer NOT NULL DEFAULT 0,
  injections  integer NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, device_id, day)
);
CREATE TABLE IF NOT EXISTS oc_webhook_events (
  id          text PRIMARY KEY,
  type        text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload     jsonb
);
CREATE TABLE IF NOT EXISTS oc_tickets (
  id          text PRIMARY KEY,
  account_id  text,
  member_id   text,
  email       text,
  plan        text,
  priority    text NOT NULL,
  subject     text,
  message     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS oc_audit (
  id          bigserial PRIMARY KEY,
  account_id  text,
  member_id   text,
  action      text NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}',
  at          timestamptz NOT NULL DEFAULT now()
);
`;

export const sha256hex = (s) => createHash('sha256').update(String(s)).digest('hex');
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export function randomId(prefix, len = 20) {
  const bytes = randomBytes(len * 2);
  let s = '';
  for (let i = 0; s.length < len && i < bytes.length; i++) if (bytes[i] < 248) s += B62[bytes[i] % 62];
  return `${prefix}_${s}`;
}
export const newLicenseKey = (mode) => randomId(mode === 'live' ? 'oc_live' : 'oc_test', 32);

const schemaReady = new Map();
/** Extra tables (login, telemetry) registered by other modules; created with the main schema. */
export const EXTRA_SCHEMA = [];
/** Run fn with a connected client; the schema is created once per URL per process. */
export async function withDb(url, fn) {
  if (!url) throw Object.assign(new Error('DATABASE_URL is not configured'), { status: 503 });
  const client = await connect(url);
  try {
    if (!schemaReady.has(url)) {
      const p = client.exec(SCHEMA_SQL + EXTRA_SCHEMA.join('\n'));
      schemaReady.set(url, p);
      try { await p; } catch (e) { schemaReady.delete(url); throw e; }
    } else await schemaReady.get(url);
    return await fn(client);
  } finally { await client.close().catch(() => {}); }
}

export async function tx(client, fn) {
  await client.query('BEGIN');
  try { const r = await fn(); await client.query('COMMIT'); return r; } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
}

export async function audit(client, accountId, memberId, action, detail = {}) {
  await client.query('INSERT INTO oc_audit (account_id, member_id, action, detail) VALUES ($1,$2,$3,$4::jsonb)', [accountId, memberId, action, detail]);
}

/** The member (with its account) a license key belongs to, or null. Revoked keys never match. */
export async function memberByKey(client, key) {
  if (typeof key !== 'string' || !/^oc_(live|test)_[A-Za-z0-9]{20,64}$/.test(key)) return null;
  const { rows } = await client.query(
    `SELECT m.id AS member_id, m.email AS member_email, m.role, m.public_key, m.key_check, a.*
     FROM oc_members m JOIN oc_accounts a ON a.id = m.account_id
     WHERE m.key_hash = $1 AND m.revoked_at IS NULL`, [sha256hex(key)]);
  if (!rows[0]) return null;
  const r = rows[0];
  const member = { id: r.member_id, email: r.member_email, role: r.role, public_key: r.public_key, key_check: r.key_check, account_id: r.id };
  const { member_id, member_email, role, public_key, key_check, ...account } = r;
  return { member, account };
}
