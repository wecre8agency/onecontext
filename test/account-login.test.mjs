// CLI login: local checks only. The Google sign-in itself is verified live against real Google, never simulated.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('loginRequired: only an interactive terminal, never CI/hooks or opted out', async () => {
  const { loginRequired } = await import('../src/core/account.mjs');
  const home = tmp('oc-acct-');
  const env = { ONECONTEXT_HOME: home };
  assert.equal(loginRequired(env, false), false, 'non-TTY never blocks');
  assert.equal(loginRequired({ ...env, CI: 'true' }, true), false);
  assert.equal(loginRequired({ ...env, ONECONTEXT_NO_LOGIN: '1' }, true), false);
});

test('telemetry ping payload carries counts only, and respects opt-out', async () => {
  const home = tmp('oc-tel-');
  const prev = process.env.ONECONTEXT_HOME;
  process.env.ONECONTEXT_HOME = home;
  try {
    const a = await import('../src/core/account.mjs');
    const p = a.pingPayload({ version: '9.9.9', agents: ['claude'], savedTokens: 1234, notes: 7 });
    assert.match(p.installId, /^[a-z0-9_-]{8,}$/i);
    assert.equal(p.savedTokens, 1234);
    for (const k of Object.keys(p)) assert.ok(!/email|path|prompt|content|token$/i.test(k), `no personal field: ${k}`);
    a.setTelemetry(false);
    let called = 0;
    const r = await a.maybePing(async () => ({ version: '1' }), { fetchImpl: async () => { called++; return new Response('{}'); }, env: process.env });
    assert.equal(called, 0, 'opted out: no request');
    assert.ok(!r || r.sent === false);
  } finally { if (prev === undefined) delete process.env.ONECONTEXT_HOME; else process.env.ONECONTEXT_HOME = prev; }
});

test('daily ping: sent once a day, failed tries wait an hour, never carries the login', async () => {
  const prev = process.env.ONECONTEXT_HOME;
  process.env.ONECONTEXT_HOME = tmp('oc-ping-');
  try {
    const a = await import('../src/core/account.mjs');
    let calls = 0, status = 200;
    a.saveAccount({ token: 'oc_user_abc123', email: 'x@example.com' });
    const fetchImpl = async (u, init) => { calls++; assert.ok(!init.headers.authorization && !init.body.includes('x@example.com')); if (!status) throw new Error('offline'); return new Response('{"ok":true}', { status }); };
    const t0 = Date.parse('2026-12-24T08:00:00Z');
    const ping = (now, extra = {}) => a.maybePing(async () => ({ version: '1' }), { fetchImpl, env: {}, now, ...extra });
    status = 0;
    assert.equal(await ping(t0), false);
    status = 200;
    assert.equal(await ping(t0 + 60e3), false, 'no retry within the hour');
    assert.equal(calls, 1);
    a.countCommand('status', {});
    assert.equal(await ping(t0 + 3601e3), true);
    assert.deepEqual(a.telemetryState({}).commands, {}, 'counts reset once delivered');
    assert.equal(await ping(t0 + 3 * 3600e3), false, 'once a day');
    assert.equal(await ping(t0 + 24 * 3600e3), true, 'next day');
    assert.equal(calls, 3);
  } finally { if (prev === undefined) delete process.env.ONECONTEXT_HOME; else process.env.ONECONTEXT_HOME = prev; }
});
