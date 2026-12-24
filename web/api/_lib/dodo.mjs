// Dodo Payments (merchant of record) over plain fetch. Docs: https://docs.dodopayments.com
// Test mode: https://test.dodopayments.com with a dodo_test_ key. Live: https://live.dodopayments.com.
import { createHmac, timingSafeEqual } from 'node:crypto';

export function dodoMode(env = process.env) {
  const mode = (env.DODO_MODE || '').toLowerCase();
  if (mode === 'live' || mode === 'test') return mode;
  return String(env.DODO_API_KEY || '').startsWith('dodo_live_') ? 'live' : 'test';
}
export function dodoBaseUrl(env = process.env) {
  if (env.DODO_API_BASE) return env.DODO_API_BASE.replace(/\/+$/, '');
  return dodoMode(env) === 'live' ? 'https://live.dodopayments.com' : 'https://test.dodopayments.com';
}
export function billingConfigured(env = process.env) {
  return !!(env.DODO_API_KEY && env.DODO_WEBHOOK_SECRET && env.DODO_PRODUCT_PRO && env.DODO_PRODUCT_TEAM);
}

export class DodoError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; }
}

export function createDodo({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const base = dodoBaseUrl(env);
  async function call(method, path, body, query) {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    const res = await fetchImpl(url, {
      method,
      headers: { authorization: `Bearer ${env.DODO_API_KEY}`, 'content-type': 'application/json', accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
    if (!res.ok) {
      const detail = json?.message || json?.error || json?.code || text.slice(0, 200) || res.statusText;
      throw new DodoError(`Dodo Payments ${method} ${path} failed (${res.status}): ${detail}`, res.status, json);
    }
    return json;
  }
  return {
    base,
    mode: dodoMode(env),
    /** POST /checkouts → { session_id, checkout_url } */
    createCheckout({ productId, quantity = 1, email, name, returnUrl, cancelUrl, metadata, addonId, addonQuantity }) {
      const item = { product_id: productId, quantity };
      if (addonId && addonQuantity) item.addons = [{ addon_id: addonId, quantity: addonQuantity }];
      const body = { product_cart: [item], return_url: returnUrl, metadata };
      if (cancelUrl) body.cancel_url = cancelUrl;
      if (email) body.customer = { email, ...(name ? { name } : {}) };
      return call('POST', '/checkouts', body);
    },
    getSubscription(id) { return call('GET', `/subscriptions/${encodeURIComponent(id)}`); },
    cancelAtPeriodEnd(id, cancel = true) { return call('PATCH', `/subscriptions/${encodeURIComponent(id)}`, { cancel_at_next_billing_date: !!cancel }); },
    /** Seats: POST /subscriptions/{id}/change-plan with the new total quantity, prorated now. */
    changeQuantity(id, { productId, quantity, addonId }) {
      const body = { product_id: productId, quantity: addonId ? 1 : quantity, proration_billing_mode: 'prorated_immediately' };
      if (addonId) body.addons = [{ addon_id: addonId, quantity }];
      return call('POST', `/subscriptions/${encodeURIComponent(id)}/change-plan`, body);
    },
    /** GET /payments?customer_id= → { items } (newest first) */
    payments(customerId) { return call('GET', '/payments', undefined, { customer_id: customerId, page_size: 50 }); },
    /** GET /invoices/payments/{id} → PDF bytes */
    async invoice(paymentId) {
      const res = await fetchImpl(`${base}/invoices/payments/${encodeURIComponent(paymentId)}`, { headers: { authorization: `Bearer ${env.DODO_API_KEY}` }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new DodoError(`Dodo Payments invoice failed (${res.status})`, res.status);
      return Buffer.from(await res.arrayBuffer());
    },
    /** POST /customers/{id}/customer-portal/session → { link } */
    portal(customerId, returnUrl) {
      return call('POST', `/customers/${encodeURIComponent(customerId)}/customer-portal/session`, undefined, { return_url: returnUrl });
    },
  };
}

/**
 * Standard Webhooks verification (what Dodo uses): HMAC-SHA256 over `${webhook-id}.${webhook-timestamp}.${rawBody}`
 * with the base64 key after the `whsec_` prefix; `webhook-signature` holds space-separated `v1,<base64>` entries.
 */
export function verifyWebhook({ rawBody, headers, secret, toleranceSec = 300, now = Date.now() }) {
  const id = headers['webhook-id'], ts = headers['webhook-timestamp'], sigHeader = headers['webhook-signature'];
  if (!id || !ts || !sigHeader) throw new Error('missing webhook headers');
  if (!/^\d+$/.test(String(ts)) || Math.abs(now / 1000 - Number(ts)) > toleranceSec) throw new Error('webhook timestamp outside tolerance');
  const key = String(secret || '').startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(String(secret || ''), 'utf8');
  if (!key.length) throw new Error('webhook secret not configured');
  const expected = createHmac('sha256', key).update(`${id}.${ts}.${rawBody}`).digest();
  for (const part of String(sigHeader).split(' ')) {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) continue;
    const got = Buffer.from(sig, 'base64');
    if (got.length === expected.length && timingSafeEqual(got, expected)) return { id: String(id), timestamp: Number(ts) };
  }
  throw new Error('invalid webhook signature');
}

/** Build the headers a Standard Webhooks sender would send (used by tests and the local simulator). */
export function signWebhook({ id, timestamp = Math.floor(Date.now() / 1000), rawBody, secret }) {
  const key = String(secret).startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(String(secret), 'utf8');
  const sig = createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest('base64');
  return { 'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': `v1,${sig}` };
}
