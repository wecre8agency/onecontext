// End-to-end encryption for OneContext Cloud. The server only ever stores ciphertext.
//  - Each member has one 32-byte sync key (shown once as a recovery code; import it on every device).
//  - Personal vaults: per-vault AES-256-GCM keys derived from the sync key with HKDF.
//  - Team vaults: a random vault key, shared with each member by X25519 key wrapping (ECIES) to the
//    member's public key, which is itself derived from their sync key. Admins never see your sync key.
import { createCipheriv, createDecipheriv, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto';

const b64u = (b) => Buffer.from(b).toString('base64url');
const unb64u = (s) => Buffer.from(String(s), 'base64url');
const hkdf = (key, info, salt = Buffer.alloc(0), len = 32) => Buffer.from(hkdfSync('sha256', key, salt, Buffer.from(info), len));
const hmacB64 = (key, data) => createHmac('sha256', key).update(data).digest('base64url');

export function newSyncKey() { return randomBytes(32); }
export function recoveryCode(key) { return 'ocsk_' + b64u(key); }
export function parseRecoveryCode(code) {
  const m = /^ocsk_([A-Za-z0-9_-]{43})$/.exec(String(code || '').trim());
  if (!m) throw new Error('Recovery codes look like ocsk_ followed by 43 characters');
  const key = unb64u(m[1]);
  if (key.length !== 32) throw new Error('Invalid recovery code');
  return key;
}
/** A verifier the server keeps so a device with a different sync key is caught before it writes. */
export const keyCheck = (syncKey) => hmacB64(syncKey, 'onecontext-key-check-v1');

/* ------------------------------------------------------------ X25519 identity (from the sync key) */
const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
export function identityFrom(syncKey) {
  const raw = hkdf(syncKey, 'onecontext-x25519-v1');
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_X25519, raw]), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(privateKey).export({ format: 'jwk' }).x;
  return { privateKey, publicKey };
}
const pubFromX = (x) => createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x }, format: 'jwk' });

/** Wrap a 32-byte vault key for a member's public key (ephemeral X25519 + HKDF + AES-256-GCM). */
export function wrapKey(vaultKey, recipientPublicX) {
  const eph = generateKeyPairSync('x25519');
  const ephX = eph.publicKey.export({ format: 'jwk' }).x;
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: pubFromX(recipientPublicX) });
  const k = hkdf(shared, 'onecontext-wrap-v1', Buffer.from(ephX + '.' + recipientPublicX));
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(vaultKey), c.final()]);
  return ['w1', ephX, b64u(iv), b64u(ct), b64u(c.getAuthTag())].join('.');
}
export function unwrapKey(wrapped, identity) {
  const [v, ephX, iv, ct, tag] = String(wrapped).split('.');
  if (v !== 'w1') throw new Error('Unknown key wrapping');
  const shared = diffieHellman({ privateKey: identity.privateKey, publicKey: pubFromX(ephX) });
  const k = hkdf(shared, 'onecontext-wrap-v1', Buffer.from(ephX + '.' + identity.publicKey));
  const d = createDecipheriv('aes-256-gcm', k, unb64u(iv));
  d.setAuthTag(unb64u(tag));
  return Buffer.concat([d.update(unb64u(ct)), d.final()]);
}

/* ------------------------------------------------------------ vault keys and objects */
/** Opaque, stable cloud name for a personal vault (the server never learns which repo it is). */
export const personalVaultName = (syncKey, vaultKey) => createHmac('sha256', hkdf(syncKey, 'onecontext-vault-names-v1')).update(vaultKey).digest('hex').slice(0, 48);
export const personalVaultKey = (syncKey, vaultKey) => hkdf(syncKey, 'onecontext-personal-vault-v1:' + vaultKey);

export function vaultCipher(vaultKey) {
  const encKey = hkdf(vaultKey, 'onecontext-enc-v1');
  const idKey = hkdf(vaultKey, 'onecontext-ids-v1');
  return {
    objectId: (rel) => hmacB64(idKey, 'path:' + rel).slice(0, 43),
    /** Keyed hash, so equal content can be detected without the server learning anything. */
    hash: (content) => hmacB64(idKey, 'content:' + content).slice(0, 43),
    encrypt(rel, content, objectId) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', encKey, iv);
      c.setAAD(Buffer.from(objectId));
      const ct = Buffer.concat([c.update(JSON.stringify({ rel, content }), 'utf8'), c.final()]);
      return ['v1', b64u(iv), b64u(ct), b64u(c.getAuthTag())].join('.');
    },
    decrypt(blob, objectId) {
      const [v, iv, ct, tag] = String(blob).split('.');
      if (v !== 'v1') throw new Error('Unknown blob version');
      const d = createDecipheriv('aes-256-gcm', encKey, unb64u(iv));
      d.setAAD(Buffer.from(objectId));
      d.setAuthTag(unb64u(tag));
      return JSON.parse(Buffer.concat([d.update(unb64u(ct)), d.final()]).toString('utf8'));
    },
    sealLabel(text) { return this.encrypt('label', String(text), 'label'); },
    openLabel(blob) { try { return this.decrypt(blob, 'label').content; } catch { return null; } },
  };
}
