import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import card from '../web/api/card.mjs';
import share from '../web/api/share.mjs';
import { escapeXml, parseCardParams, tokenCount } from '../web/api/_lib/card.mjs';

const example = { t: '176k', p: '92.4', n: '38', b: '193k', a: '17k', r: '7d', m: '0', theme: 'dark' };
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const ui = read('../src/ui/index.html');

function request(handler, query) {
  const headers = {};
  const res = {
    setHeader(key, value) { headers[key.toLowerCase()] = value; },
    end(body) { this.body = body; },
  };
  handler({ query }, res);
  assert.equal(res.statusCode, 200);
  return { headers, body: res.body };
}

test('PNG handler renders deterministic dark, light and starter cards at 1200 x 675', () => {
  const samples = [example, { ...example, theme: 'light' }, {}, { ...example, t: '999999999M', n: '999999', m: '1' }];
  const images = samples.map(query => {
    const { headers, body } = request(card, query);
    assert.equal(headers['content-type'], 'image/png');
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['cache-control'], 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
    assert.equal(body.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(body.toString('ascii', 12, 16), 'IHDR');
    assert.equal(body.readUInt32BE(16), 1200);
    assert.equal(body.readUInt32BE(20), 675);
    return body;
  });
  assert.ok(images[0].equals(request(card, example).body));
  assert.ok(!images[0].equals(images[1]));
  assert.ok(!images[0].equals(images[2]));
});

test('both handlers discard hostile, duplicate and out-of-range fields', () => {
  const bad = { t: '"><script>alert(1)</script>', n: '-1', p: '100.01', b: ['13k', '14k'], a: 'NaN',
    r: '__proto__', m: '3', theme: 'light" onload="alert(1)', extra: 'secret' };
  assert.deepEqual(parseCardParams(bad), parseCardParams({}));
  assert.ok(request(card, bad).body.equals(request(card, {}).body));
  const { body } = request(share, bad);
  assert.equal(body, request(share, {}).body);
  assert.ok(body.includes('OneContext Token Firewall is armed and watching. Ready to keep saving.'));
  assert.doesNotMatch(body, /alert\(1\)|secret|onload|__proto__/);
  assert.equal(escapeXml('<>"&\''), '&lt;&gt;&quot;&amp;&#39;');
  for (const p of ['-1', 'Infinity', '1e1', '100.1', '0x10', '', ['42']]) assert.equal(parseCardParams({ p }).p, undefined);
  for (const n of ['1000000', '12.5', '5x']) assert.equal(parseCardParams({ n }).n, 0);
  assert.equal(parseCardParams({ p: '92.00', n: '999999', t: '1.2M', m: '2' }).message,
    '92% less context clutter with OneContext. My agents actually remember now. Keep saving.');
  assert.equal(parseCardParams({ t: '12k', m: '2' }).message, parseCardParams({ t: '12k' }).message);
  assert.equal(parseCardParams({ t: '12+', p: '0', n: '000012', r: 'today' }).canonicalQs,
    't=12%2B&p=0&n=12&r=today&m=0&theme=dark');
  assert.equal(tokenCount('1,250.5K'), 1250500);
  assert.equal(tokenCount('1.3b'), 1300000000);
});

test('share page uses one canonical, escaped query for X, Open Graph and the displayed image', () => {
  const { body, headers } = request(share, { ...example, ignored: 'discard' });
  assert.equal(headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(headers['cache-control'], 'public, max-age=300, s-maxage=3600');
  const qs = 't=176k&amp;p=92.4&amp;n=38&amp;b=193k&amp;a=17k&amp;r=7d&amp;m=0&amp;theme=dark';
  const origin = 'https://onecontext.wecre8agency.com';
  const path = '/api/card.png?' + qs;
  const image = origin + path;
  const title = 'Saved 176k tokens using OneContext';
  const description = title + '. Less log noise, more shipping. Keep saving.';
  const meta = Object.fromEntries([...body.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]*)">/g)]
    .map(([, key, value]) => [key, value]));
  for (const [key, value] of Object.entries({
    'twitter:card': 'summary_large_image', 'twitter:title': title, 'twitter:description': description, 'twitter:image': image,
    'og:type': 'website', 'og:site_name': 'OneContext', 'og:url': origin + '/s?' + qs, 'og:title': title,
    'og:description': description, 'og:image': image, 'og:image:type': 'image/png', 'og:image:width': '1200', 'og:image:height': '675',
  })) assert.equal(meta[key], value, key);
  assert.match(meta['twitter:image:alt'], /176k.*7 days.*92\.4%.*38 logs/);
  assert.ok(body.includes(`<img src="${path}"`));
  assert.ok(body.includes('npm i -g @wecre8agency/onecontext &amp;&amp; onecontext install'));
  assert.ok(body.includes(`<a href="${origin}/">Explore OneContext</a>`));
  assert.ok(body.includes('navigator.clipboard.writeText(command.textContent)'));
  assert.doesNotMatch(body, /discard|[\u2013\u2014]/);
});

test('the actual modal passes its selected preset, range, theme and only aggregate data to X', () => {
  const scripts = [...ui.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 5);
  for (const [, script] of scripts) new Function(script);
  assert.doesNotMatch(ui, /[\u2013\u2014]|\dvh\b|<(?:script|link)\b[^>]*(?:src|href)=["'](?:https?:)?\/\//i);
  const source = ui.slice(ui.indexOf('const SITE = '), ui.indexOf("$('#ocToggleBtn').onclick"));
  let intent;
  const modal = new Function('window', source + '\nreturn ShareCard;')({
    open(href, target) { intent = new URL(href); assert.equal(target, '_blank'); return {}; },
  });
  for (const preset of [0, 1, 2]) {
    for (const range of ['today', '7d', '30d', 'all']) {
      modal.data = { net: 176000, saved: { calls: 38 }, percentSaved: 92.4, withoutOneContext: 193000, withOneContext: 17000, projectId: 'secret' };
      Object.assign(modal, { theme: 'light', range, preset });
      modal.post();
      assert.equal(intent.origin + intent.pathname, 'https://x.com/intent/tweet');
      const link = new URL(intent.searchParams.get('url'));
      assert.equal(link.origin + link.pathname, 'https://onecontext.wecre8agency.com/s');
      const query = Object.fromEntries(link.searchParams);
      assert.deepEqual(query, { ...example, r: range, m: String(preset), theme: 'light' });
      assert.equal(intent.searchParams.get('text'), parseCardParams(query).message);
      assert.equal(link.search.slice(1), parseCardParams(query).canonicalQs);
    }
  }
});

test('Vercel bundles all three TTFs and the waitlist remains CommonJS', () => {
  const config = JSON.parse(read('../web/vercel.json'));
  assert.deepEqual(config.functions['api/card.mjs'], { maxDuration: 15, includeFiles: 'api/_lib/fonts/**' });
  assert.equal(config.functions['api/share.mjs'].maxDuration, 10);
  const routes = Object.fromEntries(config.rewrites.map(rule => [rule.source, rule.destination]));
  assert.equal(routes['/s'], '/api/share');
  assert.equal(routes['/api/card.png'], '/api/card');
  assert.equal(routes['/api/v1/:path*'], '/api/v1?__path=:path*');
  for (const name of ['Geist-Light', 'Geist-Regular', 'GeistMono-Medium']) {
    const font = readFileSync(new URL(`../web/api/_lib/fonts/${name}.ttf`, import.meta.url));
    assert.equal(font.readUInt32BE(0), 0x00010000);
  }
  assert.equal(typeof createRequire(import.meta.url)('../web/api/waitlist.js'), 'function');
});
