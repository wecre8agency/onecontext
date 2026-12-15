'use strict';

const tls = require('node:tls');
const { isIP } = require('node:net');

const unavailable = 'Waitlist delivery temporarily unavailable. Please email hello@wecre8agency.com.';
const windowMs = 10 * 60 * 1000;
const attempts = new Map();

function rateLimited(req) {
  const forwarded = req.headers['x-vercel-forwarded-for'] || req.headers['x-forwarded-for'];
  const address = forwarded?.split(',')[0].trim();
  const ip = isIP(address) ? address : req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  // Fixed windows are inserted in expiry order. Bound memory on long-lived instances.
  for (const [key, entry] of attempts) {
    if (entry.expires > now) break;
    attempts.delete(key);
  }
  const entry = attempts.get(ip);
  if (entry) return ++entry.count > 5;
  if (attempts.size >= 10000) return true;
  attempts.set(ip, { count: 1, expires: now + windowMs });
  return false;
}

function allowedRequest({ host, origin }) {
  if (!host) return false;
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host);
  if (!local && ![
    'onecontext.wecre8agency.com', 'memwiki-landing.vercel.app', process.env.VERCEL_URL,
    process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL,
  ].includes(host)) return false;
  return origin === undefined || origin === `https://${host}` || (local && origin === `http://${host}`);
}

function validEmail(value) {
  if (typeof value !== 'string' || value.length > 254 || /[\r\n]/.test(value)) return false;
  const [local, domain, extra] = value.split('@');
  if (!local || local.length > 64 || !domain || extra !== undefined) return false;
  if (!/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/i.test(local) ||
      local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  const labels = domain.split('.');
  return labels.length > 1 && /^[a-z]{2,63}$/i.test(labels.at(-1)) &&
    labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function singleLine(value) {
  return typeof value === 'string' ? value.slice(0, 400).replace(/[^ -~]/g, ' ') : '';
}

async function deliver({ email, plan, source, agent }) {
  const host = process.env.WAITLIST_SMTP_HOST || 'smtp.hostinger.com';
  const port = Number(process.env.WAITLIST_SMTP_PORT || 465);
  const user = process.env.WAITLIST_SMTP_USER;
  const pass = process.env.WAITLIST_SMTP_PASS;
  const to = process.env.WAITLIST_TO || 'hello@wecre8agency.com';
  if (!validEmail(user) || !pass || !validEmail(to) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid SMTP configuration');
  }

  const label = plan === 'team' ? 'Team ($20/seat/mo)' : 'Pro ($9/mo)';
  const now = new Date();
  const message = [
    `From: OneContext Waitlist <${user}>`,
    `To: ${to}`,
    `Reply-To: ${email}`,
    `Subject: [OneContext Waitlist] ${label} - ${email}`,
    `Date: ${now.toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    `Email: ${email}`,
    `Plan: ${label}`,
    `Source: ${singleLine(source) || 'unknown'}`,
    `Timestamp: ${now.toISOString()}`,
    `User-Agent: ${singleLine(agent) || 'unknown'}`,
  ].join('\r\n').replace(/^\./gm, '..');

  const socket = tls.connect({ host, port, servername: isIP(host) ? undefined : host, rejectUnauthorized: true });
  const timeout = () => socket.destroy(new Error('SMTP timeout'));
  socket.setTimeout(8000, timeout);
  // Also bound the whole exchange if the peer keeps sending partial replies.
  const deadline = setTimeout(timeout, 12000);
  socket.setEncoding('utf8');
  const chunks = socket[Symbol.asyncIterator]();
  let buffer = '';

  // A reply can span TLS records, and one record can contain several reply lines.
  async function expect(command, ...codes) {
    if (command !== null) socket.write(command + '\r\n');
    for (let lines = 0; lines < 100; lines++) {
      while (!buffer.includes('\n')) {
        const { value, done } = await chunks.next();
        if (done) throw new Error('SMTP connection closed');
        buffer += value;
        if (buffer.length > 65536) throw new Error('Oversized SMTP response');
      }
      const end = buffer.indexOf('\n');
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!/^\d{3}[- ]/.test(line) || !codes.includes(Number(line.slice(0, 3)))) {
        throw new Error('Unexpected SMTP response');
      }
      if (/^\d{3} /.test(line)) return;
    }
    throw new Error('Too many SMTP reply lines');
  }

  try {
    await expect(null, 220);
    await expect('EHLO onecontext.wecre8agency.com', 250);
    await expect('AUTH LOGIN', 334);
    await expect(Buffer.from(user).toString('base64'), 334);
    await expect(Buffer.from(pass).toString('base64'), 235);
    await expect(`MAIL FROM:<${user}>`, 250);
    await expect(`RCPT TO:<${to}>`, 250, 251);
    await expect('DATA', 354);
    await expect(message + '\r\n.', 250);
    // Acceptance is final. A dropped QUIT reply must not prompt a duplicate signup.
    socket.end('QUIT\r\n');
  } catch (error) {
    socket.destroy();
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Use POST.' });
  }
  if (!allowedRequest(req.headers)) return res.status(403).json({ ok: false, error: 'Invalid origin.' });
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    return res.status(415).json({ ok: false, error: 'Expected JSON.' });
  }
  let body;
  try {
    body = req.body;
    if (typeof body === 'string' || Buffer.isBuffer(body)) body = JSON.parse(body.toString());
  } catch {
    return res.status(400).json({ ok: false, error: 'Invalid JSON.' });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: 'Expected a JSON object.' });
  }
  const { email, plan = 'pro', source, company } = body;
  if (company) return res.status(200).json({ ok: true });
  if (rateLimited(req)) return res.status(429).json({ ok: false, error: 'Try again in 10 minutes.' });
  if (!validEmail(email) || !['pro', 'team'].includes(plan)) {
    return res.status(400).json({ ok: false, error: 'Enter a valid email and plan.' });
  }
  try {
    await deliver({ email, plan, source, agent: req.headers['user-agent'] });
  } catch {
    return res.status(503).json({ ok: false, error: unavailable });
  }
  return res.status(200).json({ ok: true, plan });
};
