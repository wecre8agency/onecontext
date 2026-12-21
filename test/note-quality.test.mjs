import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanTitle, isMessyTitle, findNearDuplicate, reviewDate, reviewOverdue, isPrivate, isPrivateMarkdown } from '../src/core/note-quality.mjs';
import { usageFactor, notesUsedBy, markRecalled, markUsed, loadUsage } from '../src/core/note-usage.mjs';
import { isListing } from '../src/core/firewall.mjs';

test('cleanTitle: spoken filler and typos are cleaned, good titles kept', () => {
  const r = cleanTitle('Hello hello. So the thing is We have other features like memory under which recalls and ev');
  assert.equal(r.changed, true);
  assert.ok(r.title.length <= 40 && /memory/i.test(r.title), r.title);
  assert.equal(cleanTitle('scrren should always be Away').title, 'Screen should always be Away');
  assert.deepEqual(cleanTitle('Cold email rules'), { title: 'Cold email rules', changed: false });
  assert.equal(isMessyTitle('Cold email rules'), false);
  assert.equal(isMessyTitle('folders in Orca so that I can save it into my workspace. Just add it in Orca.'), true);
});

test('findNearDuplicate: flags the same subject, ignores unrelated notes', () => {
  const pages = [
    { slug: 'erp-cost', title: 'ERP server running cost pricing', body: 'ERP server monthly running cost: hosting, database, backups, pricing for Monik' },
    { slug: 'cold-email', title: 'Cold email rules', body: 'three sentences, real proof, ask on own line' },
    { slug: 'deploy', title: 'Website deploy', body: 'vercel cli from web folder with vault creds' },
  ];
  const d = findNearDuplicate(pages, { title: 'ERP cost quote for Monik', text: 'quote Monik the ERP server running cost: hosting, database, backups' });
  assert.equal(d?.page.slug, 'erp-cost');
  assert.equal(findNearDuplicate(pages, { title: 'Gmail OTP fetch', text: 'search inbox for verification code' }), null);
  assert.equal(findNearDuplicate(pages, { title: 'Cold email rules', text: 'x', slug: 'cold-email' })?.page.slug ?? null, null, 'never matches itself');
});

test('review dates and private flag', () => {
  assert.equal(reviewDate('2027-01-31'), '2027-01-31');
  assert.equal(reviewDate('next week'), '');
  assert.equal(reviewOverdue({ frontmatter: { review_by: '2026-01-01' } }, new Date('2026-12-21')), true);
  assert.equal(reviewOverdue({ frontmatter: { review_by: '2027-01-01' } }, new Date('2026-12-21')), false);
  assert.equal(isPrivate({ frontmatter: { private: 'local' } }), true);
  assert.equal(isPrivate({ frontmatter: {} }), false);
  assert.equal(isPrivateMarkdown('---\ntitle: "x"\nprivate: "local"\n---\n# x'), true);
  assert.equal(isPrivateMarkdown('---\ntitle: "x"\n---\nprivate: local'), false);
});

test('note usage: counts, credit on matching tool calls, ranking factor', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-usage-'));
  markRecalled(['a', 'b'], home); markRecalled(['a'], home); markUsed(['a'], home);
  const u = loadUsage(home).notes;
  assert.equal(u.a.recalled, 2); assert.equal(u.a.used, 1); assert.equal(u.b.used, 0);
  const pending = [{ id: 'p:vercel', domains: ['vercel.com'], tools: ['vercel'] }, { id: 'p:gmail', filePath: '/v/gmail.md' }];
  assert.deepEqual(notesUsedBy({ tool: 'Bash', input: { command: 'vercel deploy --prod' } }, pending), ['p:vercel']);
  assert.deepEqual(notesUsedBy({ tool: 'Read', input: { file_path: '/v/gmail.md' } }, pending), ['p:gmail']);
  assert.deepEqual(notesUsedBy({ tool: 'Bash', input: { command: 'ls' } }, pending), []);
  assert.equal(usageFactor({ recalled: 3, used: 0 }), 1, 'too few recalls to judge');
  assert.ok(usageFactor({ recalled: 20, used: 0 }) < 1);
  assert.ok(usageFactor({ recalled: 20, used: 0 }) >= 0.6);
  assert.ok(usageFactor({ recalled: 20, used: 10 }) > 1);
});

test('firewall: listing commands and --help count as listings', () => {
  assert.equal(isListing('git log --oneline -50'), true);
  assert.equal(isListing('node bin/onecontext.mjs --help'), true);
  assert.equal(isListing('npm test'), false);
});
