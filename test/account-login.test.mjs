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
