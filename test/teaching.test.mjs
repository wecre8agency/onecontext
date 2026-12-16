// Teaching: rules the user gives must end up in OneContext, whether typed in one line, listed,
// or shown in a screenshot (the hook cannot read images, so it asks the agent to save them).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectTeachingSignal } from '../src/core/compiler.mjs';
import { topicTerms } from '../src/core/terms.mjs';
import { findTopic, saveToTopic } from '../src/core/topics.mjs';
import { ensureVault, savePage, listVaultPages } from '../src/core/wiki.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'onecontext.mjs');
const HOOKS = path.join(ROOT, 'src', 'hooks');

function mkEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-teach-'));
  const home = path.join(base, 'home'), project = path.join(base, 'proj');
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(project, { recursive: true });
  const env = { ...process.env, ONECONTEXT_HOME: home, ONECONTEXT_PROJECT_DIR: project, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1', ONECONTEXT_BRAIN: '0' };
  return { base, home, project, env, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
const run = (args, env, input) => spawnSync(process.execPath, [BIN, ...args], { env, cwd: env.ONECONTEXT_PROJECT_DIR, input, encoding: 'utf8', timeout: 10000 });
function prompt(ctx, text) {
  const r = spawnSync(process.execPath, [path.join(HOOKS, 'user-prompt-submit.mjs')], {
    env: ctx.env, cwd: ctx.project, encoding: 'utf8', timeout: 6000,
    input: JSON.stringify({ session_id: 'teach-1', cwd: ctx.project, prompt: text }) });
  assert.equal(r.status, 0, r.stderr);
  const queue = path.join(ctx.home, 'queue.jsonl');
  const teachings = fs.existsSync(queue) ? fs.readFileSync(queue, 'utf8').split('\n').filter((l) => l.includes('"user_teaching"')) : [];
  fs.rmSync(queue, { force: true });
  return { context: r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '', teachings };
}

test('teaching phrases: "keep in mind", "remember these", "going forward", "follow these rules" count; tasks do not', () => {
  for (const p of ['Mail rules too keep in mind !!', 'Keep these email rules in mind', 'Remember these for later', 'Going forward, write commit messages in past tense',
    'Please follow these rules when writing emails', "Don't forget to tag the release", 'Here are my rules for outreach'])
    assert.ok(detectTeachingSignal(p).isTeaching, p);
  for (const p of ['What files exist in src?', 'Fix the login bug and make sure tests pass', "Hello, let's move forward to the client acquisition phase"])
    assert.equal(detectTeachingSignal(p).isTeaching, false, p);
});

test('general preferences and corrections count, in any domain; bug reports and questions do not', () => {
  for (const p of ['Whenever you send an email, cc me', 'Every time you open a PR, add a changelog entry', 'I prefer tabs over spaces',
    'Stop using emojis in commit messages', "Don't ever do that again", 'Remember, the staging DB is read only', 'Whenever I say ship it, run the release flow'])
    assert.ok(detectTeachingSignal(p).isTeaching, p);
  for (const p of ['Every time I run the tests they fail, fix it', 'Which one do you prefer?', 'Stop the daemon',
    'By default the server uses port 3000, why?', 'Remember when we fixed this?'])
    assert.equal(detectTeachingSignal(p).isTeaching, false, p);
});

test('rules in a screenshot (the original miss): the hook asks the agent to transcribe and save them, and saves no junk page', () => {
  const ctx = mkEnv();
  try {
    assert.equal(run(['init', ctx.project], ctx.env).status, 0);
    for (const text of ['Mail rules too keep in mind !!', 'Keep these email rules in mind [Image #1]', 'Remember this',
      'Here are my rules:\n1. Three sentences max\n2. Say what we do first\n3. Put the ask on its own line']) {
      const r = prompt(ctx, text);
      assert.match(r.context, /has NOT saved them yet/, text);
      assert.match(r.context, /teach --type knowledge --title "[^"]*" --steps - <<'EOF'/, text);
      assert.match(r.context, /screenshots, files/, text);
      assert.equal(r.teachings.length, 0, 'nothing half-saved from the prompt text: ' + text);
    }
  } finally { ctx.cleanup(); }
});

test('a one-line typed rule is still saved by the hook, and the agent is told not to save it twice', () => {
  const ctx = mkEnv();
  try {
    assert.equal(run(['init', ctx.project], ctx.env).status, 0);
    for (const text of ['From now on always run tests', 'Going forward, write commit messages in past tense', 'Remember to always use pnpm in this repo']) {
      const r = prompt(ctx, text);
      assert.equal(r.teachings.length, 1, text);
      assert.match(r.context, /saved this rule to local memory/, text);
      assert.doesNotMatch(r.context, /has NOT saved/, text);
    }
    const r = prompt(ctx, 'What files exist in src?');
    assert.equal(r.teachings.length, 0);
    assert.doesNotMatch(r.context, /saved this rule|has NOT saved/);
  } finally { ctx.cleanup(); }
});

test('topic routing ignores rule phrasing: "always run tests" never lands on an unrelated "...always..." page', () => {
  assert.deepEqual(topicTerms('Mail rules too keep in mind'), ['mail']);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-route-'));
  try {
    const vault = path.join(base, 'personal'), meta = { scope: 'personal', projectId: null };
    ensureVault(vault, meta);
    savePage(vault, { ...meta, type: 'playbook', slug: 'screen-should-always-be-away', title: 'screen should always be Away', status: 'verified',
      triggers: ['screen should always be Away'], body: '# screen should always be Away\n\n## Verified Steps\n\n1. screen should always be Away\n' });
    const pages = listVaultPages(vault, meta);
    assert.equal(findTopic(pages, 'From now on always run tests', { types: ['knowledge', 'playbook'] }).page, null);
    const r = saveToTopic(vault, meta, { lines: ['From now on always run tests'], text: 'From now on always run tests', types: ['knowledge', 'playbook'], allowNewTopic: false });
    assert.equal(r.action, 'skipped');
    assert.doesNotMatch(fs.readFileSync(path.join(vault, 'wiki', 'playbooks', 'screen-should-always-be-away.md'), 'utf8'), /run tests/);
    // a real topic match still routes
    assert.equal(findTopic(pages, 'Always keep the screen status away during calls', { types: ['playbook'] }).page?.slug, 'screen-should-always-be-away');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('teach --steps - saves one rule per line from stdin (rules may contain ; and ,), as one knowledge page', () => {
  const ctx = mkEnv();
  try {
    const rules = '1. Three sentences, max; no fluff\n2. Say what we do first, then the proof\n- Put the ask on its own line\n\n';
    const r = run(['teach', '--type', 'knowledge', '--title', 'Cold email rules', '--steps', '-'], ctx.env, rules);
    assert.equal(r.status, 0, r.stderr);
    const file = path.join(ctx.home, 'personal', 'wiki', 'knowledge', 'cold-email-rules.md');
    const md = fs.readFileSync(file, 'utf8');
    assert.match(md, /- Three sentences, max; no fluff\n- Say what we do first, then the proof\n- Put the ask on its own line/);
    const found = JSON.parse(run(['search', 'cold email rules', '--json'], ctx.env).stdout);
    assert.ok((Array.isArray(found) ? found : found.results || []).some((x) => x.slug === 'cold-email-rules'));
  } finally { ctx.cleanup(); }
});

test('SessionStart tells every agent to save what the user teaches (screenshots and files included)', () => {
  const ctx = mkEnv();
  try {
    assert.equal(run(['init', ctx.project], ctx.env).status, 0);
    const r = spawnSync(process.execPath, [path.join(HOOKS, 'session-start.mjs')], { env: ctx.env, cwd: ctx.project, encoding: 'utf8', timeout: 6000,
      input: JSON.stringify({ session_id: 'teach-2', cwd: ctx.project, source: 'startup', prompt_cache_likely_expired: true }) });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
    assert.match(out, /^Teach once, recalled everywhere: .*in a screenshot or in a file.*teach --type knowledge --title "<topic>" --steps -/);
    assert.match(out, /across projects.*link "<page>" "<page>" --as "depends on"/);
    assert.ok(out.length <= 9500);
  } finally { ctx.cleanup(); }
});

test('agents can relate notes inside a project, across projects and to the personal vault, with clean reverse labels', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-link-'));
  try {
    const env = { ...process.env, ONECONTEXT_HOME: path.join(base, 'home'), ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1' };
    delete env.ONECONTEXT_PROJECT_DIR;
    const at = (dir, args, input) => spawnSync(process.execPath, [BIN, ...args], { env, cwd: dir, input, encoding: 'utf8', timeout: 10000 });
    const shop = path.join(base, 'shop'), crm = path.join(base, 'crm');
    for (const d of [shop, crm]) { fs.mkdirSync(d); spawnSync('git', ['init', '-q'], { cwd: d }); assert.equal(at(d, ['init', '.']).status, 0); }
    const teach = (dir, slug, title, scope) => assert.equal(at(dir, ['teach', '--type', 'knowledge', ...(scope ? ['--scope', scope] : []), '--slug', slug, '--title', title, '--steps', 'x ' + slug]).status, 0);
    teach(shop, 'checkout-flow', 'Checkout flow', 'project'); teach(shop, 'payments-api', 'Payments API', 'project');
    teach(crm, 'customer-sync', 'Customer sync', 'project'); teach(crm, 'stripe-rules', 'Stripe account rules');
    const link = (dir, a, b, rel) => { const r = at(dir, ['link', a, b, '--as', rel]); assert.equal(r.status, 0, r.stderr); return r.stdout; };
    assert.match(link(shop, 'Checkout flow', 'Payments API', 'depends on'), /Payments API -required by-> Checkout flow/);   // inside a project
    assert.match(link(shop, 'Payments API', 'Stripe account rules', 'follows'), /Stripe account rules -followed by-> Payments API/); // to personal
    assert.match(link(crm, 'Customer sync', 'Checkout flow', 'reads from'), /Checkout flow -read by-> Customer sync/);       // across projects
    assert.match(link(crm, 'Customer sync', 'Payments API', 'mirrors'), /Payments API -linked from-> Customer sync/);      // unknown label
    const checkout = fs.readFileSync(path.join(shop, '.onecontext', 'wiki', 'knowledge', 'checkout-flow.md'), 'utf8');
    assert.match(checkout, /- depends on: \[\[payments-api\|Payments API\]\]/);
    assert.match(checkout, /- read by: \[\[project:crm-[^:]+:knowledge:customer-sync\|Customer sync\]\]/);
    assert.doesNotMatch(fs.readFileSync(path.join(shop, '.onecontext', 'wiki', 'knowledge', 'payments-api.md'), 'utf8'), /from from|\(from\)/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
