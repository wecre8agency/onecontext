// Copied from src/core/pg.mjs (keep identical; test/billing.test.mjs checks). Vercel deploys web/ only.
// Minimal zero-dependency PostgreSQL client (wire protocol v3) for OneContext's optional remote store.
// Supports: TLS (sslmode disable|prefer|require|verify-ca|verify-full, SNI for Neon), SCRAM-SHA-256 /
// MD5 / cleartext auth, parameterized queries via the extended protocol, and multi-statement scripts.
import net from 'node:net';
import tls from 'node:tls';
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/** Parse a postgres:// or postgresql:// URL into connection options (libpq semantics for sslmode). */
export function parseDatabaseUrl(input) {
  const text = String(input || '').trim();
  let url;
  try { url = new URL(text); } catch { throw new Error('Not a valid URL. Expected postgres://user:password@host:5432/database'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Database URL must start with postgres:// or postgresql://');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new Error('Database URL is missing a host');
  const q = url.searchParams;
  const sslmode = (q.get('sslmode') || (LOCAL_HOSTS.has(host) ? 'prefer' : 'require')).toLowerCase();
  if (!['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full', 'no-verify'].includes(sslmode)) throw new Error('Unsupported sslmode: ' + sslmode);
  return {
    host,
    port: Number(url.port) || 5432,
    user: decodeURIComponent(url.username || '') || 'postgres',
    password: decodeURIComponent(url.password || ''),
    database: decodeURIComponent(url.pathname.replace(/^\//, '')) || decodeURIComponent(url.username || '') || 'postgres',
    sslmode,
    options: q.get('options') || null,
    applicationName: q.get('application_name') || 'onecontext',
    connectTimeoutMs: (Number(q.get('connect_timeout')) || 15) * 1000,
  };
}

/** The URL with its password masked, safe to print or log. */
export function redactDatabaseUrl(input) {
  try {
    const url = new URL(String(input).trim());
    if (url.password) url.password = '****';
    for (const k of [...url.searchParams.keys()]) if (/pass|secret|token|key/i.test(k)) url.searchParams.set(k, '****');
    return url.toString();
  } catch { return 'postgres://(invalid url)'; }
}

/* ------------------------------------------------------------ SCRAM-SHA-256 (RFC 5802 / 7677) */
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();
const sha256 = (data) => createHash('sha256').update(data).digest();
const xor = (a, b) => Buffer.from(a.map((v, i) => v ^ b[i]));
const saslName = (s) => s.replace(/=/g, '=3D').replace(/,/g, '=2C');

export function scramClientFirst(nonce = randomBytes(18).toString('base64')) {
  const bare = 'n=*,r=' + nonce;
  return { nonce, bare, message: 'n,,' + bare };
}
export function scramClientFinal({ password, nonce, clientFirstBare, serverFirst }) {
  const attrs = Object.fromEntries(serverFirst.split(',').map((p) => [p[0], p.slice(2)]));
  if (!attrs.r || !attrs.s || !attrs.i) throw new Error('Malformed SCRAM server-first message');
  if (!attrs.r.startsWith(nonce)) throw new Error('SCRAM server nonce does not extend the client nonce');
  const iterations = Number(attrs.i);
  if (!Number.isInteger(iterations) || iterations < 1) throw new Error('Invalid SCRAM iteration count');
  const salted = pbkdf2Sync(String(password).normalize('NFKC'), Buffer.from(attrs.s, 'base64'), iterations, 32, 'sha256');
  const clientKey = hmac(salted, 'Client Key');
  const withoutProof = 'c=biws,r=' + attrs.r;
  const authMessage = clientFirstBare + ',' + serverFirst + ',' + withoutProof;
  const proof = xor(clientKey, hmac(sha256(clientKey), authMessage)).toString('base64');
  const serverSignature = hmac(hmac(salted, 'Server Key'), authMessage).toString('base64');
  return { message: withoutProof + ',p=' + proof, serverSignature };
}
export function scramVerifyServerFinal(serverFinal, expected) {
  const v = /(?:^|,)v=([^,]+)/.exec(serverFinal)?.[1];
  if (!v) throw new Error(/(?:^|,)e=([^,]+)/.exec(serverFinal)?.[1] || 'SCRAM server-final missing signature');
  const a = Buffer.from(v), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Error('SCRAM server signature mismatch');
}

/* ------------------------------------------------------------ message framing */
function msg(type, ...parts) {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  const head = Buffer.alloc(type ? 5 : 4);
  if (type) { head.write(type, 0, 'ascii'); head.writeInt32BE(body.length + 4, 1); } else head.writeInt32BE(body.length + 4, 0);
  return Buffer.concat([head, body]);
}
const cstr = (s) => Buffer.from(String(s) + '\0', 'utf8');
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const i16 = (n) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };

function parseError(body) {
  const fields = {};
  let i = 0;
  while (i < body.length && body[i] !== 0) {
    const code = String.fromCharCode(body[i]); const end = body.indexOf(0, i + 1);
    fields[code] = body.toString('utf8', i + 1, end); i = end + 1;
  }
  const e = new Error(fields.M || 'PostgreSQL error');
  Object.assign(e, { code: fields.C, severity: fields.S, detail: fields.D, hint: fields.H });
  return e;
}

const PARSERS = {
  16: (v) => v === 't', 20: Number, 21: Number, 23: Number, 700: Number, 701: Number, 1700: Number,
  114: JSON.parse, 3802: JSON.parse,
};

/* ------------------------------------------------------------ client */
export class PgClient {
  constructor(urlOrOptions) {
    this.opts = typeof urlOrOptions === 'string' ? parseDatabaseUrl(urlOrOptions) : urlOrOptions;
    this.buf = Buffer.alloc(0);
    this.waiters = [];
    this.queue = Promise.resolve();
    this.closed = false;
    this.params = {};
  }

  async connect() {
    const o = this.opts;
    let sock = await new Promise((resolve, reject) => {
      const s = net.connect({ host: o.host, port: o.port });
      const t = setTimeout(() => { s.destroy(); reject(new Error(`Timed out connecting to ${o.host}:${o.port}`)); }, o.connectTimeoutMs);
      s.once('connect', () => { clearTimeout(t); resolve(s); });
      s.once('error', (e) => { clearTimeout(t); reject(e); });
    });
    if (o.sslmode !== 'disable') {
      sock.write(msg(null, i32(80877103)));
      const answer = await new Promise((resolve, reject) => {
        sock.once('data', (d) => resolve(String.fromCharCode(d[0])));
        sock.once('error', reject);
      });
      if (answer === 'S') {
        const verify = o.sslmode === 'verify-ca' || o.sslmode === 'verify-full';
        sock = await new Promise((resolve, reject) => {
          const t = tls.connect({ socket: sock, servername: net.isIP(o.host) ? undefined : o.host, rejectUnauthorized: verify,
            checkServerIdentity: o.sslmode === 'verify-full' ? tls.checkServerIdentity : () => undefined });
          t.once('secureConnect', () => resolve(t));
          t.once('error', reject);
        });
      } else if (['require', 'verify-ca', 'verify-full', 'no-verify'].includes(o.sslmode)) {
        sock.destroy();
        throw new Error('Server does not support TLS but sslmode=' + o.sslmode);
      }
    }
    this.sock = sock;
    sock.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); this.pump(); });
    sock.on('error', (e) => this.fail(e));
    sock.on('close', () => this.fail(new Error('Connection closed')));

    const startup = [cstr('user'), cstr(o.user), cstr('database'), cstr(o.database), cstr('application_name'), cstr(o.applicationName), cstr('client_encoding'), cstr('UTF8')];
    if (o.options) startup.push(cstr('options'), cstr(o.options));
    sock.write(msg(null, i32(196608), ...startup, Buffer.from([0])));
    await this.authenticate();
    return this;
  }

  /* raw message reader */
  pump() {
    while (this.buf.length >= 5) {
      const len = this.buf.readInt32BE(1);
      if (this.buf.length < len + 1) break;
      const m = { type: String.fromCharCode(this.buf[0]), body: this.buf.subarray(5, len + 1) };
      this.buf = this.buf.subarray(len + 1);
      if (m.type === 'N' || m.type === 'A') continue; // notices / notifications
      if (m.type === 'S') { const b = m.body, z = b.indexOf(0); this.params[b.toString('utf8', 0, z)] = b.toString('utf8', z + 1, b.length - 1); continue; }
      const w = this.waiters.shift();
      if (w) w.resolve(m); else (this.backlog ||= []).push(m);
    }
  }
  next() {
    if (this.backlog?.length) return Promise.resolve(this.backlog.shift());
    if (this.closed) return Promise.reject(this.closeError || new Error('Connection closed'));
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }
  fail(err) {
    if (this.closed) return;
    this.closed = true; this.closeError = err;
    for (const w of this.waiters.splice(0)) w.reject(err);
  }

  async authenticate() {
    const o = this.opts;
    let scram = null;
    for (;;) {
      const m = await this.next();
      if (m.type === 'E') throw parseError(m.body);
      if (m.type === 'K') continue;
      if (m.type === 'Z') return;
      if (m.type !== 'R') continue;
      const code = m.body.readInt32BE(0);
      if (code === 0) continue;
      if (code === 3) { this.sock.write(msg('p', cstr(o.password))); continue; }
      if (code === 5) {
        const salt = m.body.subarray(4, 8);
        const inner = createHash('md5').update(o.password + o.user).digest('hex');
        this.sock.write(msg('p', cstr('md5' + createHash('md5').update(Buffer.concat([Buffer.from(inner), salt])).digest('hex'))));
        continue;
      }
      if (code === 10) {
        const mechs = m.body.toString('utf8', 4).split('\0').filter(Boolean);
        if (!mechs.includes('SCRAM-SHA-256')) throw new Error('Server offers no supported SASL mechanism: ' + mechs.join(', '));
        if (!o.password) throw new Error('Database URL has no password');
        scram = scramClientFirst();
        const first = Buffer.from(scram.message);
        this.sock.write(msg('p', cstr('SCRAM-SHA-256'), i32(first.length), first));
        continue;
      }
      if (code === 11) {
        const fin = scramClientFinal({ password: o.password, nonce: scram.nonce, clientFirstBare: scram.bare, serverFirst: m.body.toString('utf8', 4) });
        scram.expected = fin.serverSignature;
        this.sock.write(msg('p', fin.message));
        continue;
      }
      if (code === 12) { scramVerifyServerFinal(m.body.toString('utf8', 4), scram.expected); continue; }
      throw new Error('Unsupported authentication method (code ' + code + ')');
    }
  }

  /** Run one statement with $1..$n text parameters. Returns { rows, rowCount, command }. */
  query(sql, params = []) {
    const run = this.queue.then(() => this.#query(sql, params));
    this.queue = run.catch(() => {});
    return run;
  }
  async #query(sql, params) {
    const values = params.map((v) => (v === null || v === undefined ? null : Buffer.from(typeof v === 'object' ? JSON.stringify(v) : typeof v === 'boolean' ? (v ? 't' : 'f') : String(v))));
    const bindParts = [cstr(''), cstr(''), i16(0), i16(values.length)];
    for (const v of values) { if (v === null) bindParts.push(i32(-1)); else bindParts.push(i32(v.length), v); }
    bindParts.push(i16(0));
    this.sock.write(Buffer.concat([
      msg('P', cstr(''), cstr(sql), i16(0)),
      msg('B', ...bindParts),
      msg('D', Buffer.from('P'), cstr('')),
      msg('E', cstr(''), i32(0)),
      msg('S'),
    ]));
    return this.#collect();
  }
  /** Run a multi-statement script (no parameters), e.g. schema DDL. */
  exec(sql) {
    const run = this.queue.then(() => { this.sock.write(msg('Q', cstr(sql))); return this.#collect(); });
    this.queue = run.catch(() => {});
    return run;
  }
  async #collect() {
    let fields = [], rows = [], error = null, command = '';
    for (;;) {
      const m = await this.next();
      switch (m.type) {
        case 'T': {
          const n = m.body.readInt16BE(0); let i = 2; fields = [];
          for (let k = 0; k < n; k++) { const z = m.body.indexOf(0, i); const name = m.body.toString('utf8', i, z); i = z + 1; const oid = m.body.readInt32BE(i + 6); i += 18; fields.push({ name, oid }); }
          break;
        }
        case 'D': {
          const n = m.body.readInt16BE(0); let i = 2; const row = {};
          for (let k = 0; k < n; k++) {
            const len = m.body.readInt32BE(i); i += 4;
            const f = fields[k];
            if (len === -1) row[f.name] = null;
            else { const s = m.body.toString('utf8', i, i + len); i += len; const p = PARSERS[f.oid]; row[f.name] = p ? p(s) : s; }
          }
          rows.push(row);
          break;
        }
        case 'C': command = m.body.toString('utf8', 0, m.body.length - 1); break;
        case 'E': error = parseError(m.body); break;
        case 'Z': if (error) throw error; return { rows, rowCount: rows.length || Number(command.split(' ').pop()) || 0, command };
        default: break; // 1, 2, n, s, I
      }
    }
  }

  async close() {
    if (this.closed) return;
    try { this.sock.write(msg('X')); } catch { /* already gone */ }
    this.closed = true;
    this.sock.end();
  }
}

export async function connect(url) {
  const c = new PgClient(url);
  try { return await c.connect(); } catch (e) { try { c.sock?.destroy(); } catch {} throw e; }
}
