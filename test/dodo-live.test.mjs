// Real Dodo Payments TEST mode (skipped unless DODO_API_KEY=dodo_test_... and product ids are set):
//   DODO_API_KEY=... DODO_PRODUCT_PRO=pdt_... DODO_PRODUCT_TEAM=pdt_... node --test test/dodo-live.test.mjs
// Confirms our request shapes against the real API: checkout sessions for Pro and per-seat Team.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDodo, dodoMode } from '../web/api/_lib/dodo.mjs';

const ready = /^dodo_test_/.test(process.env.DODO_API_KEY || '') && process.env.DODO_PRODUCT_PRO && process.env.DODO_PRODUCT_TEAM;

test('real Dodo test mode: Pro and Team checkout sessions', { skip: !ready && 'set DODO_API_KEY (dodo_test_...), DODO_PRODUCT_PRO, DODO_PRODUCT_TEAM' }, async () => {
  assert.equal(dodoMode(), 'test');
  const dodo = createDodo();
  const pro = await dodo.createCheckout({ productId: process.env.DODO_PRODUCT_PRO, quantity: 1, email: 'qa+pro@wecre8agency.com', returnUrl: 'https://onecontext.wecre8agency.com/billing/success/?plan=pro', metadata: { claim_hash: 'a'.repeat(64), plan: 'pro', seats: '1', source: 'live-test' } });
  assert.match(pro.session_id, /\S/);
  assert.match(pro.checkout_url, /^https:\/\/[^/]*dodopayments\.com\//);
  const team = await dodo.createCheckout({ productId: process.env.DODO_PRODUCT_TEAM, quantity: 3, addonId: process.env.DODO_TEAM_SEAT_ADDON, addonQuantity: process.env.DODO_TEAM_SEAT_ADDON ? 3 : undefined, email: 'qa+team@wecre8agency.com', returnUrl: 'https://onecontext.wecre8agency.com/billing/success/?plan=team', metadata: { claim_hash: 'b'.repeat(64), plan: 'team', seats: '3', source: 'live-test' } });
  assert.match(team.checkout_url, /^https:\/\/[^/]*dodopayments\.com\//);
  console.log('Pro checkout :', pro.checkout_url);
  console.log('Team checkout:', team.checkout_url);
});
