import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import card, { cardSvg } from '../web/api/card.mjs';
import share from '../web/api/share.mjs';
import { escapeXml, ledger, parseAgents, parseCardParams, tokenCount } from '../web/api/_lib/card.mjs';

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
  assert.ok(body.includes('Armed and learning with OneContext.'));
  assert.doesNotMatch(body, /alert\(1\)|secret|onload|__proto__/);
  assert.equal(escapeXml('<>"&\''), '&lt;&gt;&quot;&amp;&#39;');
  for (const p of ['-1', 'Infinity', '1e1', '100.1', '0x10', '', ['42']]) assert.equal(parseCardParams({ p }).p, undefined);
  for (const n of ['1000000', '12.5', '5x']) assert.equal(parseCardParams({ n }).n, 0);
  assert.equal(parseCardParams({ p: '92.00', n: '999999', t: '1.2M', m: '2' }).message,
    '92% of my AI tokens saved with OneContext. My agents actually remember now. Keep saving.');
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
  assert.match(meta['twitter:image:alt'], /176k.*7 days.*92\.4% saved out of 193k tokens/);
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
  const modal = new Function('window', 'HUD_GRAPH', source + '\nreturn ShareCard;')({
    open(href, target) { intent = new URL(href); assert.equal(target, '_blank'); return {}; },
  }, false);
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
});

// A synthetic vault whose titles, slugs and paths must never reach the card, the caption or the URL.
function vault(count = 260) {
  const nodes = [], edges = [];
  for (let i = 0; i < count; i++) {
    nodes.push({ id: `project:knowledge:secret-${i}`, title: `Secret Title ${i}`, slug: `secret-${i}`, filePath: `/Users/me/secret-${i}.md`,
      type: i % 5 ? 'raw' : 'knowledge', scope: i % 7 ? 'project' : 'personal', projectId: i % 7 ? 'p1' : null, backlinksCount: i % 9 });
    if (i) edges.push({ source: nodes[i].id, target: nodes[Math.floor(i / 3)].id, kind: 'wikilink' });
    if (i > 4) edges.push({ source: nodes[i].id, target: nodes[i - 4].id, kind: 'evidence' });
  }
  nodes.push({ id: 'ghost', title: 'Ghost Title', unresolved: true, type: 'unresolved' });
  edges.push({ source: nodes[0].id, target: 'ghost' }, { source: nodes[1].id, target: nodes[0].id }, { source: nodes[2].id, target: nodes[2].id });
  return { nodes, edges };
}

test('the share modal puts real usage, per-agent totals and vault counts on the card and in a short X link', () => {
  const source = ui.slice(ui.indexOf('const SITE = '), ui.indexOf("$('#ocToggleBtn').onclick"));
  let intent;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const api = new Function('window', 'HUD_GRAPH', 'clamp', source + '\nreturn { ShareCard, mgBuild, shCounts, shLedger };')({
    open(href) { intent = new URL(href); return {}; },
  }, false, clamp);
  const { nodes, edges } = vault();
  const G = api.mgBuild(nodes, edges, 'p1');
  assert.equal(G.notes, 260, 'unresolved ghosts are not notes');
  const realLinks = new Set(edges.filter(e => e.target !== 'ghost' && e.source !== e.target)
    .map(e => [e.source, e.target].sort().join('|'))).size;
  assert.equal(G.links, realLinks, 'links are the exact deduplicated edge count');

  api.ShareCard.data = { net: 237000, saved: { calls: 38 }, percentSaved: 92.4, withoutOneContext: 260000, withOneContext: 23000, added: { injections: 63 } };
  api.ShareCard.usage = {
    totals: { totalTokens: 584000000 },
    byAgent: [
      { agent: 'codex', label: 'Codex', totalTokens: 25900000, firewallSupported: true },
      { agent: 'antigravity', label: 'Antigravity', totalTokens: 450500000, firewallSupported: false },
      { agent: 'claude', label: 'Claude Code', totalTokens: 107500000, firewallSupported: true },
      { agent: 'secret', label: '/Users/secret/project', totalTokens: 999 },
      { agent: 'idle', label: 'Idle', totalTokens: 0 },
    ],
    platforms: [{ id: 'private', platform: 'My Secret Studio', creditsRemaining: 40 }],
  };
  Object.assign(api.ShareCard, { theme: 'dark', range: 'all', preset: 0, graph: G });
  const m = api.ShareCard.model();
  assert.equal(m.msg, 'OneContext remembered 260 things for me and saved 237k tokens.');
  assert.equal(api.shCounts(m), `260 notes · ${realLinks} links · 63 recalls`);
  assert.equal(m.used, '584M');
  assert.deepEqual(m.agents.map(a => [a.label, a.v, a.kind]), [
    ['Antigravity', 450500000, ''], ['Claude Code', 107500000, 'f'], ['Codex', 25900000, 'f'],
  ], 'top real agents by tokens; paths, zero rows and free-typed platforms never leave the app');
  const led = api.shLedger(m);
  assert.equal(led.saved, '92.4%'); assert.equal(led.savedLabel, 'SAVED');
  assert.equal(led.used, '260k', 'the % sits next to the total it is a share of'); assert.equal(led.usedLabel, 'OUT OF'); assert.equal(led.usedSub, 'tokens');
  assert.deepEqual(led.rows.map(r => r.val), ['77%', '18%', '4%']);

  api.ShareCard.post();
  const text = intent.searchParams.get('text'), link = new URL(intent.searchParams.get('url'));
  assert.ok(link.href.length < 500, `share URL is ${link.href.length} chars`);
  assert.doesNotMatch(intent.href + text, /secret|Secret|Ghost|Users|knowledge|project|Studio/);
  assert.equal(link.searchParams.get('g'), null, 'the old coordinate dump is gone');
  assert.equal(link.searchParams.get('used'), '584M');
  assert.equal(link.searchParams.get('ag'), 'Antigravity:450500000,Claude Code:107500000:f,Codex:25900000:f');
  const query = Object.fromEntries(link.searchParams);
  const card = parseCardParams(query);
  assert.equal(text, card.message);
  assert.equal(link.search.slice(1), card.canonicalQs);
  assert.equal(card.notes, 260); assert.equal(card.links, realLinks); assert.equal(card.recalls, 63);
  const vled = ledger(card);
  assert.deepEqual(vled.rows.map(r => [r.label, r.val, r.sage]), led.rows.map(r => [r.label, r.val, r.sage]), 'the X preview lists exactly the rows the app drew');
  assert.equal(vled.used, led.used); assert.equal(vled.usedSub, led.usedSub); assert.equal(vled.title, led.title);

  // No usage API: the right half falls back to the real Without OneContext figure, never a blank or a made-up number.
  api.ShareCard.usage = null;
  const off = api.ShareCard.model(), offLed = api.shLedger(off);
  assert.equal(off.used, ''); assert.deepEqual(off.agents, []);
  assert.equal(offLed.used, '260k'); assert.equal(offLed.usedLabel, 'OUT OF'); assert.equal(offLed.title, 'TOKENS');
  api.ShareCard.post();
  const offQ = Object.fromEntries(new URL(intent.searchParams.get('url')).searchParams);
  assert.equal(offQ.used, undefined); assert.equal(offQ.ag, undefined);
  assert.equal(ledger(parseCardParams(offQ)).used, offLed.used);

  // Graceful copy: no made-up numbers, recalls omitted at zero.
  api.ShareCard.data = { net: 0, added: { injections: 0 } };
  const starter = api.ShareCard.model();
  assert.equal(starter.msg, 'OneContext remembered 260 things for me across my AI tools.');
  assert.equal(api.shCounts(starter), `260 notes · ${realLinks} links`);
  api.ShareCard.graph = api.mgBuild([], [], null);
  assert.equal(api.ShareCard.model().msg, 'Armed and learning with OneContext.');
  assert.equal(api.shCounts(api.ShareCard.model()), '');
});

test('usage params are sanitized: hostile labels, duplicates, out-of-range numbers and old g= are dropped', () => {
  for (const ag of ['<script>:1', 'A:1,B:2,C:3,D:4,E:5', 'Claude:-1', 'Claude:1e9', 'Claude:', ':5', 'A:1,a:2', 'x'.repeat(21) + ':1',
    'Claude Code:1:z', ' Claude:1', 'Claude  Code:1', 'Claude"onload:1', 'Clau\nde:1', 'C:9999999999999999', ['Claude:1'], 'A:1,,B:2'])
    assert.equal(parseAgents(ag), null, JSON.stringify(ag));
  assert.deepEqual(parseAgents('Claude Code:107500000:f,Morphic:1200:c'), [
    { label: 'Claude Code', v: 107500000, kind: 'f' }, { label: 'Morphic', v: 1200, kind: 'c' }]);
  for (const used of ['<b>', '-5', 'Infinity', '1e9', ['5M'], '12345678901M']) assert.equal(parseCardParams({ ...example, used }).used, undefined, String(used));
  const hostile = parseCardParams({ ...example, used: '"><svg onload=alert(1)>', ag: 'Evil<img>:5', na: '1000', g: '000001002.001001009' });
  assert.deepEqual(hostile, parseCardParams(example), 'hostile usage params fall away; the old g= is ignored, not echoed');
  assert.equal(parseCardParams({ ...example, na: '7' }).na, 0, 'na needs real agents');
  assert.equal(parseCardParams({ ...example, ag: 'Codex:5', na: '1' }).na, 0, 'na only above the listed agents');
  assert.equal(parseCardParams({ ...example, ag: 'Codex:5', na: '6' }).na, 6);
  for (const bad of ['-1', '1e3', '1000000', 'x', ['5']]) {
    const c = parseCardParams({ ...example, notes: bad, links: bad, recalls: bad });
    assert.equal(c.notes, 0); assert.equal(c.links, 0); assert.equal(c.recalls, 0);
  }
  const c = parseCardParams({ ...example, notes: '142', links: '31', recalls: '0' });
  assert.equal(c.message, 'OneContext remembered 142 things for me and saved 176k tokens.');
  assert.doesNotMatch(c.canonicalQs, /recalls|g=/);
});

test('PNG handler draws the USAGE & SAVINGS panel in both themes and never any text outside the allowlist', () => {
  const full = { ...example, notes: '205', links: '251', recalls: '108', used: '584M', ag: 'Antigravity:450500000:f,Claude Code:107500000:f,Codex:25900000' };
  const png = query => request(card, query).body;
  const a = png(full), b = png(full), c = png({ ...example, notes: '205', links: '251' }), d = png({ ...full, theme: 'light' });
  assert.ok(a.equals(b), 'deterministic');
  assert.ok(!a.equals(c) && !a.equals(d), 'usage, counts-only and light theme render differently');
  assert.ok(a.length > 1000 && a.subarray(1, 4).toString() === 'PNG');
  const svg = cardSvg(parseCardParams(full));
  for (const s of ['USAGE &amp; SAVINGS', 'SAVED', '92.4%', 'OUT OF', '193k', 'AI TOOLS I USED', 'Antigravity', '77%', 'Claude Code', '18%', 'Codex', '4%', '92.4% saved', 'out of 193k tokens',
    'MEMORY VAULT', '205 notes · 251 links · 108 recalls', 'With OneContext', 'Without OneContext']) assert.ok(svg.includes(s), s);
  assert.doesNotMatch(svg, /MEMORY GRAPH|less noise|logs? trimmed|WOULD USE/);
  const legacy = cardSvg(parseCardParams(example));
  assert.ok(legacy.includes('OUT OF') && legacy.includes('193k') && legacy.includes('>TOKENS<'), 'old links fall back to real without/with figures');
  assert.doesNotMatch(cardSvg(parseCardParams({ ...full, ag: 'x<y:1', used: '<b>' })), /x<y|<b>/);
});
