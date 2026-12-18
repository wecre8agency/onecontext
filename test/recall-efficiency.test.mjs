// Recall spends tokens only when it adds something: once per session, on the user's own words,
// within a budget, with linked notes folded into one entry and the repo snapshot sent once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { userText, tooShortToRecall, isTranscriptTitled, foldLinked, formatHits } from '../src/hooks/hook-runner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function mkEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-recall-'));
  const home = path.join(base, 'home'), project = path.join(base, 'proj');
  for (const d of [path.join(home, 'personal', 'wiki', 'knowledge'), path.join(project, '.onecontext', 'wiki', 'playbooks'), path.join(project, '.onecontext', 'wiki', 'knowledge')]) fs.mkdirSync(d, { recursive: true });
  const env = { ...process.env, ONECONTEXT_HOME: home, ONECONTEXT_PROJECT_DIR: project, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1', ONECONTEXT_BRAIN: '0', ONECONTEXT_METER: '0' };
  return { base, home, project, env, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
function page(e, { type = 'playbooks', slug, title, triggers = [], tags = [], status = 'verified', body, parent = '' }) {
  const fm = ['---', `id: "project:test:${type === 'playbooks' ? 'playbook' : 'knowledge'}:${slug}"`, `slug: "${slug}"`, `title: "${title}"`,
    `type: "${type === 'playbooks' ? 'playbook' : 'knowledge'}"`, 'scope: "project"', `status: "${status}"`,
    'triggers:', ...triggers.map((t) => `  - "${t}"`), 'tags:', ...tags.map((t) => `  - "${t}"`), parent ? `parent: "${parent}"` : '', '---', ''].filter((l) => l !== '');
  fs.writeFileSync(path.join(e.project, '.onecontext', 'wiki', type, `${slug}.md`), `${fm.join('\n')}\n\n# ${title}\n\n${body}\n`);
}
const hook = (e, name, payload) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'hooks', `${name}.mjs`)], { env: e.env, cwd: e.project, input: JSON.stringify({ cwd: e.project, ...payload }), encoding: 'utf8', timeout: 10000 });
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
};
const ctxOf = (out) => out?.hookSpecificOutput?.additionalContext || '';
const deployBook = (e) => page(e, { slug: 'deploy-website', title: 'Deploy the website', triggers: ['deploy the website'], body: '## Verified Steps\n\n1. Run vercel deploy from web/\n2. Check the preview URL' });

test('userText drops task notifications and system reminders; short prompts are not searched', () => {
  assert.equal(userText('<task-notification>\n<summary>Agent finished deploy the website</summary>\n</task-notification>'), '');
  assert.equal(userText('<system-reminder>artifact rules</system-reminder>\nhow do I deploy the website?'), 'how do I deploy the website?');
  assert.equal(userText('[SYSTEM NOTIFICATION - NOT USER INPUT]\n'), '');
  assert.equal(tooShortToRecall('ok'), true);
  assert.equal(tooShortToRecall('go on.'), true);
  assert.equal(tooShortToRecall('cat'), false, 'one word can still be an exact trigger');
  assert.equal(tooShortToRecall('deploy the website'), false);
});

test('a note titled with a raw transcript is recognised; a normal title is not', () => {
  const said = 'Hello hello. So the thing is We have other features like memory under which recalls and ev';
  assert.equal(isTranscriptTitled({ title: said, body: `1. ${said}erything, and other features.` }), true);
  assert.equal(isTranscriptTitled({ title: 'Deploy the website', body: '1. Run vercel deploy' }), false);
});

test('graph folding: a hit linked to a higher hit becomes a title on its connected line', () => {
  const hits = [
    { id: 'a', slug: 'cold-email-rules', title: 'Cold email rules', linked: ['Strategy advice'], body: '1. x' },
    { id: 'b', slug: 'strategy-advice', title: 'Strategy advice', parent: 'cold-email-rules', linked: [], body: '1. y' },
    { id: 'c', slug: 'deploy', title: 'Deploy', linked: [], body: '1. z' },
  ];
  const out = foldLinked(hits);
  assert.deepEqual(out.map((h) => h.id), ['a', 'c']);
  assert.deepEqual(out[0].folded, ['b']);
  const text = formatHits(out, { header: 'H', maxChars: 2000 });
  assert.ok(text.includes('connected: Strategy advice'));
  assert.ok(!text.includes('1. y'), 'folded note steps are not repeated');
});

test('UserPromptSubmit: a note is sent in full once; asked again, one pointer line stands in for it', () => {
  const e = mkEnv();
  try {
    deployBook(e);
    const first = ctxOf(hook(e, 'user-prompt-submit', { session_id: 's1', prompt: 'how do I deploy the website?' }));
    assert.ok(first.includes('Run vercel deploy'), 'first time: steps are sent');
    const second = ctxOf(hook(e, 'user-prompt-submit', { session_id: 's1', prompt: 'deploy the website again please' }));
    assert.ok(!second.includes('Run vercel deploy'), 'second time: no repeated steps');
    assert.ok(second.includes('applies again'), 'a short pointer is sent instead');
    assert.ok(second.length < first.length / 2);
  } finally { e.cleanup(); }
});

test('UserPromptSubmit: a task notification or system reminder triggers no recall and no brief', () => {
  const e = mkEnv();
  try {
    deployBook(e);
    const out = hook(e, 'user-prompt-submit', { session_id: 's2', prompt: '<task-notification>\n<summary>Agent "deploy the website" finished</summary>\n</task-notification>' });
    assert.equal(ctxOf(out), '');
  } finally { e.cleanup(); }
});

test('UserPromptSubmit: past the session budget, recall sends index lines (title + file), not steps', () => {
  const e = mkEnv();
  try {
    deployBook(e);
    e.env.ONECONTEXT_RECALL_BUDGET = '0';
    const out = ctxOf(hook(e, 'user-prompt-submit', { session_id: 's3', prompt: 'how do I deploy the website?' }));
    assert.ok(out.includes('Deploy the website'));
    assert.ok(out.includes('file: '));
    assert.ok(!out.includes('Run vercel deploy'));
  } finally { e.cleanup(); }
});

test('PreToolUse: ignores the Bash description, drafts and the repo snapshot; skips notes already sent by prompt recall', () => {
  const e = mkEnv();
  try {
    page(e, { slug: 'never-artifacts', title: 'Never create artifacts', triggers: ['artifact'], body: '1. Keep work local' });
    page(e, { slug: 'draft-curl', title: 'Curl the API', triggers: ['curl'], status: 'draft', body: '1. use -sS' });
    page(e, { type: 'knowledge', slug: 'project-snapshot', title: 'Project snapshot', triggers: ['proj'], tags: ['repo-snapshot', 'auto'], body: 'layout' });
    deployBook(e);
    const desc = hook(e, 'pre-tool-use', { session_id: 's4', tool_name: 'Bash', tool_input: { command: 'ls', description: 'List artifact files' } });
    assert.equal(ctxOf(desc), '', 'description text does not trigger recall');
    assert.equal(ctxOf(hook(e, 'pre-tool-use', { session_id: 's4', tool_name: 'Bash', tool_input: { command: 'curl -sS https://x.dev' } })), '', 'drafts are not attached');
    assert.equal(ctxOf(hook(e, 'pre-tool-use', { session_id: 's4', tool_name: 'Bash', tool_input: { command: `ls ${e.project}/proj` } })), '', 'snapshot is not attached to tool calls');
    hook(e, 'user-prompt-submit', { session_id: 's4', prompt: 'how do I deploy the website?' });
    const again = hook(e, 'pre-tool-use', { session_id: 's4', tool_name: 'Bash', tool_input: { command: 'echo "deploy the website"' } });
    assert.equal(ctxOf(again), '', 'already sent this session by prompt recall');
  } finally { e.cleanup(); }
});

test('SessionStart compaction resets recall dedupe so notes can be recalled into the new context', () => {
  const e = mkEnv();
  try {
    deployBook(e);
    hook(e, 'user-prompt-submit', { session_id: 's5', prompt: 'how do I deploy the website?' });
    hook(e, 'session-start', { session_id: 's5', source: 'compact' });
    const after = ctxOf(hook(e, 'user-prompt-submit', { session_id: 's5', prompt: 'how do I deploy the website?' }));
    assert.ok(after.includes('Run vercel deploy'), 'full steps again after compaction');
  } finally { e.cleanup(); }
});
