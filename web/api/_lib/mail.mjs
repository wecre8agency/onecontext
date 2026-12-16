// Plain SMTP-over-TLS sender (same transport as api/waitlist.js), zero dependencies.
// Uses WAITLIST_SMTP_* (Hostinger hello@ mailbox). When unconfigured, sending is skipped, never fatal.
import tls from 'node:tls';
import { isIP } from 'node:net';

const header = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300);
export const validEmail = (value) => {
  if (typeof value !== 'string' || value.length > 254 || /[\r\n\s]/.test(value)) return false;
  const [local, domain, extra] = value.split('@');
  if (!local || local.length > 64 || !domain || extra !== undefined) return false;
  if (!/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/i.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  const labels = domain.split('.');
  return labels.length > 1 && /^[a-z]{2,63}$/i.test(labels.at(-1)) && labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(l));
};

export function mailConfigured(env = process.env) {
  return validEmail(env.WAITLIST_SMTP_USER) && !!env.WAITLIST_SMTP_PASS;
}

/** Send one plain-text email. Returns { sent: boolean, reason? }. */
export async function sendMail({ to, subject, text, replyTo, env = process.env, transport }) {
  if (transport) { await transport({ to, subject, text, replyTo }); return { sent: true }; }
  if (!mailConfigured(env)) return { sent: false, reason: 'smtp not configured' };
  if (!validEmail(to) || (replyTo && !validEmail(replyTo))) return { sent: false, reason: 'invalid address' };
  const host = env.WAITLIST_SMTP_HOST || 'smtp.hostinger.com';
  const port = Number(env.WAITLIST_SMTP_PORT || 465);
  const user = env.WAITLIST_SMTP_USER, pass = env.WAITLIST_SMTP_PASS;
  const message = [
    `From: OneContext <${user}>`, `To: ${to}`, ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
    `Subject: ${header(subject)}`, `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', '', String(text).replace(/\r?\n/g, '\r\n'),
  ].join('\r\n').replace(/^\./gm, '..');

  const socket = tls.connect({ host, port, servername: isIP(host) ? undefined : host, rejectUnauthorized: true });
  const timeout = () => socket.destroy(new Error('SMTP timeout'));
  socket.setTimeout(8000, timeout);
  const deadline = setTimeout(timeout, 12000);
  socket.setEncoding('utf8');
  const chunks = socket[Symbol.asyncIterator]();
  let buffer = '';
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
      if (!/^\d{3}[- ]/.test(line) || !codes.includes(Number(line.slice(0, 3)))) throw new Error('Unexpected SMTP response');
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
    socket.end('QUIT\r\n');
    return { sent: true };
  } catch (error) {
    socket.destroy();
    throw error;
  } finally { clearTimeout(deadline); }
}
