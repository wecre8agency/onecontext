#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createConnection } from 'node:net';
import { savingsTotals } from '../core/savings-totals.mjs';
import { getOneContextHome, getToggleState } from '../core/toggle.mjs';

// A single HTTP/1.0 request with close framing avoids loading the HTTP/TLS stack
// for every status repaint. Accept only a small JSON response from loopback.
function liveSavings(home) {
  let port = Number(process.env.ONECONTEXT_PORT);
  if (!port) {
    try { port = JSON.parse(fs.readFileSync(path.join(home, 'daemon.json'), 'utf8')).port; } catch {}
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) port = 41973;
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    let raw = '';
    function finish(data) {
      clearTimeout(deadline);
      socket.destroy();
      resolve(data);
    }
    // Reserve time for local fallback if the daemon is busy.
    const deadline = setTimeout(finish, 16);
    socket.setTimeout(250, () => finish());
    socket.on('error', () => finish());
    socket.once('connect', () => socket.write(
      'GET /api/savings?range=all HTTP/1.0\r\nHost: 127.0.0.1:' + port + '\r\nConnection: close\r\n\r\n'
    ));
    socket.setEncoding('utf8');
    socket.on('data', chunk => { raw += chunk; if (raw.length > 65536) finish(); });
    socket.once('end', () => {
      try {
        if (/^HTTP\/1\.[01] 200 /.test(raw)) return finish(JSON.parse(raw.split('\r\n\r\n')[1]));
      } catch {}
      finish();
    });
  });
}

function combineWithProxy(f, p, added) {
  const base = savingsTotals(f, added);
  const savedByProxy = Number(p?.saved) || 0, proxySent = savedByProxy ? Math.round((Number(p?.bout) || 0) / 4) : 0;
  const without = base.withoutOneContext + proxySent + savedByProxy, withOc = base.withOneContext + proxySent;
  return {
    ...base,
    net: base.net + savedByProxy,
    percentSaved: savedByProxy ? (without ? Math.round(((without - withOc) / without) * 1000) / 10 : 0) : base.percentSaved,
  };
}

async function localSavings(home) {
  const sqlite = path.join(home, 'index.sqlite');
  const json = path.join(home, 'index-fallback.json');
  if (!fs.existsSync(sqlite) && !fs.existsSync(json)) return null;
  if (fs.existsSync(sqlite) && process.env.ONECONTEXT_SQLITE_FALLBACK !== '1') {
    try {
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(sqlite, { readOnly: true });
      try {
        const totals = db.prepare(`SELECT event_type, sum(bytes_in) AS bin, sum(bytes_out) AS bout,
          sum(est_tokens_saved) AS saved FROM telemetry_events
          WHERE event_type IN ('firewall','proxy_compress','context_injected') GROUP BY event_type`).all();
        return combineWithProxy(
          totals.find(row => row.event_type === 'firewall') || {},
          totals.find(row => row.event_type === 'proxy_compress') || {},
          { bytes: totals.find(row => row.event_type === 'context_injected')?.bout }
        );
      } finally { db.close(); }
    } catch { /* fall through to a Node 20 index if available */ }
  }
  if (!fs.existsSync(json)) return null;
  const firewall = { bin: 0, bout: 0, saved: 0 }, proxy = { bin: 0, bout: 0, saved: 0 }, added = { bytes: 0 };
  for (const event of JSON.parse(fs.readFileSync(json, 'utf8')).events) {
    if (event.event_type === 'firewall') {
      firewall.bin += event.bytes_in;
      firewall.bout += event.bytes_out;
      firewall.saved += event.est_tokens_saved;
    } else if (event.event_type === 'proxy_compress') {
      proxy.bin += event.bytes_in;
      proxy.bout += event.bytes_out;
      proxy.saved += event.est_tokens_saved;
    } else if (event.event_type === 'context_injected') added.bytes += event.bytes_out;
  }
  return combineWithProxy(firewall, proxy, added);
}

function compact(n) {
  const size = Math.abs(n);
  if (size < 1000) return String(n);
  const unit = size >= 1e6 ? 1e6 : 1000;
  return Number((n / unit).toFixed(size < 10 * unit ? 1 : 0)) + (unit === 1e6 ? 'M' : 'k');
}

let enabled = true, savings;
try {
  // Claude's session payload is optional. Never let an open pipe hold up the prompt.
  let input = '';
  if (!process.stdin.isTTY) {
    process.stdin.setEncoding('utf8');
    process.stdin.on('error', () => {});
    process.stdin.on('data', chunk => { if (input.length < 65536) input += chunk; });
    process.stdin.on('end', () => { try { JSON.parse(input); } catch {} });
  }
  const home = getOneContextHome();
  enabled = getToggleState().enabled;
  const live = await liveSavings(home);
  savings = Number.isFinite(live?.net) ? live : await localSavings(home);
} catch { /* A missing index or a damaged install must never block Claude. */ }
const net = Number.isFinite(savings?.net) ? savings.net : 0;
const pct = enabled && net > 0 && Number.isFinite(savings?.percentSaved) ? ' (' + Math.round(savings.percentSaved) + '%)' : '';
try { fs.writeSync(1, `1C ${enabled ? 'ON' : 'OFF'} · ${compact(net)} saved${pct}\n`); } catch {}
process.exit(0);
