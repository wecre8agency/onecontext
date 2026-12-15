import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDatabaseUrl, redactDatabaseUrl, scramClientFinal, scramVerifyServerFinal, connect } from '../src/core/pg.mjs';

test('SCRAM-SHA-256 matches the RFC 7677 test vector', () => {
  const nonce = 'rOprNGfwEbeRWgbNEkqO';
  const serverFirst = 'r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096';
  const fin = scramClientFinal({ password: 'pencil', nonce, clientFirstBare: 'n=user,r=' + nonce, serverFirst });
  assert.equal(fin.message, 'c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=');
  assert.equal(fin.serverSignature, '6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=');
  scramVerifyServerFinal('v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=', fin.serverSignature);
  assert.throws(() => scramVerifyServerFinal('v=AAAA', fin.serverSignature), /mismatch/);
  assert.throws(() => scramClientFinal({ password: 'x', nonce: 'abc', clientFirstBare: 'n=*,r=abc', serverFirst: 'r=zzz,s=AA==,i=1' }), /nonce/);
});

test('database URLs: Neon, plain Postgres, sslmode defaults and redaction', () => {
  const neon = parseDatabaseUrl('postgresql://neondb_owner:npg_S3cr%40t@ep-cool-river-a1b2c3.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require');
  assert.deepEqual({ host: neon.host, port: neon.port, user: neon.user, password: neon.password, database: neon.database, sslmode: neon.sslmode },
    { host: 'ep-cool-river-a1b2c3.us-east-2.aws.neon.tech', port: 5432, user: 'neondb_owner', password: 'npg_S3cr@t', database: 'neondb', sslmode: 'require' });
  assert.equal(parseDatabaseUrl('postgres://u:p@localhost:6543/app').sslmode, 'prefer');
  assert.equal(parseDatabaseUrl('postgres://u:p@db.example.com/app').sslmode, 'require');
  assert.equal(parseDatabaseUrl('postgres://u:p@db.example.com').database, 'u');
  assert.throws(() => parseDatabaseUrl('mysql://u:p@h/db'), /postgres/);
  assert.throws(() => parseDatabaseUrl('not a url'), /valid URL/);
  const red = redactDatabaseUrl('postgresql://neondb_owner:npg_S3cr%40t@ep-x.neon.tech/neondb?sslmode=require');
  assert.ok(!red.includes('npg_'));
  assert.ok(red.includes('neondb_owner:****@ep-x.neon.tech'));
});

// Full round trip against a real server: ONECONTEXT_TEST_PG_URL=postgres://... npm test
const PG = process.env.ONECONTEXT_TEST_PG_URL;
test('two machines share memory through Postgres', { skip: !PG && 'set ONECONTEXT_TEST_PG_URL to run' }, async () => {
  const schema = 'oc_test_' + process.pid + '_' + Date.now();
  const admin = await connect(PG);
  await admin.exec(`CREATE SCHEMA ${schema}`);
  const url = PG + (PG.includes('?') ? '&' : '?') + 'options=' + encodeURIComponent(`-c search_path=${schema}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-remote-'));
  const saved = { home: process.env.ONECONTEXT_HOME, url: process.env.ONECONTEXT_DATABASE_URL };
  const as = async (name, fn) => {
    process.env.ONECONTEXT_HOME = path.join(tmp, name);
    process.env.ONECONTEXT_DATABASE_URL = url;
    const v = Date.now() + Math.random();
    const wiki = await import('../src/core/wiki.mjs?' + v);
    const rdb = await import('../src/core/remote-db.mjs?' + v);
    return fn({ wiki, rdb, personal: path.join(tmp, name, 'personal') });
  };
  try {
    await as('a', async ({ wiki, rdb, personal }) => {
      wiki.ensureVault(personal, { scope: 'personal' });
      wiki.savePage(personal, { title: 'Ship it', type: 'playbook', status: 'verified', body: '1. build\n2. deploy', domains: ['vercel.com'] });
      const r = await rdb.syncAll();
      assert.equal(r.results.find((x) => x.vault === 'personal').pushed, 1);
    });
    await as('b', async ({ rdb, personal }) => {
      const r = await rdb.syncAll();
      assert.equal(r.results.find((x) => x.vault === 'personal').pulled, 1);
      const file = path.join(personal, 'wiki/playbooks/ship-it.md');
      assert.match(fs.readFileSync(file, 'utf8'), /deploy/);
      assert.match(fs.readFileSync(path.join(personal, 'wiki/index.md'), 'utf8'), /ship-it/);
      fs.rmSync(file);
      assert.equal((await rdb.syncAll()).results.find((x) => x.vault === 'personal').deletedRemote, 1);
    });
    await as('a', async ({ rdb, personal }) => {
      assert.equal((await rdb.syncAll()).results.find((x) => x.vault === 'personal').deletedLocal, 1);
      assert.ok(!fs.existsSync(path.join(personal, 'wiki/playbooks/ship-it.md')));
      const again = (await rdb.syncAll()).results.find((x) => x.vault === 'personal');
      assert.deepEqual([again.pushed, again.pulled], [0, 0]);
    });
    const { rows } = await admin.query(`SELECT slug, deleted FROM ${schema}.onecontext_pages WHERE type = 'playbook'`);
    assert.deepEqual(rows, [{ slug: 'ship-it', deleted: true }]);
  } finally {
    process.env.ONECONTEXT_HOME = saved.home ?? ''; if (saved.home === undefined) delete process.env.ONECONTEXT_HOME;
    if (saved.url === undefined) delete process.env.ONECONTEXT_DATABASE_URL; else process.env.ONECONTEXT_DATABASE_URL = saved.url;
    await admin.exec(`DROP SCHEMA ${schema} CASCADE`).catch(() => {});
    await admin.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
