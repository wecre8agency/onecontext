// Precision: only real rules are saved, only notes that concern the prompt are attached, one bad file or a wrong
// working folder stops nothing, and the index holds notes instead of logs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-precision-'));
process.env.ONECONTEXT_HOME = HOME; process.env.ONECONTEXT_NO_AUTOSTART = '1'; process.env.ONECONTEXT_PORT = '1';
delete process.env.ONECONTEXT_PROJECT_DIR; delete process.env.ONECONTEXT_DATABASE_URL;
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

const { readTeaching } = await import('../src/core/teaching.mjs');
const { meaningfulCommand, processEvent } = await import('../src/core/compiler.mjs');
const { ensureVault, savePage, writeRawArtifact } = await import('../src/core/wiki.mjs');
const idx = await import('../src/core/index-db.mjs');
const { recall } = await import('../src/core/recall.mjs');
const { promptRecall, isTranscriptTitled } = await import('../src/hooks/hook-runner.mjs');
const { syncVault, withoutNul } = await import('../src/core/remote-db.mjs');
const { daemonProjectDir, projectsReadable } = await import('../src/cli/commands.mjs');
const { discoverChildRepos } = await import('../src/core/discover.mjs');
const { buildRepoSnapshot } = await import('../src/core/repo-snapshot.mjs');
const { buildBanner } = await import('../src/hooks/banner.mjs');

const personal = path.join(HOME, 'personal'), meta = { scope: 'personal', projectId: null };
ensureVault(personal, meta);
const note = (title, body, extra = {}) => savePage(personal, { ...meta, type: 'knowledge', status: 'verified', slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), title, body: `# ${title}\n\n${body}`, ...extra });

test('teaching: standing rules are strong; bug reports, tasks, questions and pasted commands are not', () => {
  for (const p of ['Always reply in English', 'never commit directly to main', 'Claude must never read the .env file', 'Save this as a rule: PRs need two reviewers',
    'add this to your memory: the API key lives in the vault', 'when i say deploy, run the release script', 'We always deploy from release, so never push hotfixes to main'])
    assert.equal(readTeaching(p).strength, 'strong', p);
  for (const p of ['The pop-up never appears when a user visits the website', 'it always fails on CI', 'Save it to my desktop', 'Create a document and save it', 'I never said that',
    'why does the test always pass?', 'He never replied to my email', 'The spinner is always on after login', "python3 -c 'print(\"never always remember this\")'", 'next time I open the app it crashes'])
    assert.equal(readTeaching(p).strength, 'none', p);
  assert.equal(readTeaching('the screen should always be on').strength, 'weak', 'a rule or a spec: the agent decides');
  assert.deepEqual(readTeaching('Fix the header. From now on use pnpm. Then deploy.').rules, ['From now on use pnpm.']);
});

test('recall: notes that concern the prompt are attached; one shared everyday word is not enough', async () => {
  note('Cold email rules', '- Three sentences\n- Put the ask on its own line');
  note('Screen should always be Away', '- Set the status to Away\n- it should be balanced');
  note('Run tests and previews muted', '- Mute audio in every preview');
  note('Module: web', '- Path: `web/`', { triggers: ['web', 'web module'], tags: ['learned'] });
  note('Checkout provider: Stripe', '- Use Stripe\n\n## Related\n\n- superseded by: [[checkout-provider-dodo|Checkout provider: Dodo]]');
  note('Checkout provider: Dodo', '- Use Dodo');
  const said = 'hello hello so the thing is we have other features like memory under which recalls and';
  note('Other features like memory', '- ' + said, { triggers: [said] });
  const titles = async (q) => (await promptRecall(q, HOME)).map((h) => h.title);
  assert.deepEqual(await titles('draft a cold email to the lead'), ['Cold email rules']);
  assert.deepEqual(await titles('it should have a balanced approach'), []);
  assert.deepEqual(await titles('search on the web for better tools'), [], 'an outline written by OneContext needs its own name');
  assert.deepEqual(await titles('what does the web module contain'), ['Module: web']);
  assert.deepEqual(await titles('which checkout provider do we use'), ['Checkout provider: Dodo'], 'the replaced note stays out');
  assert.deepEqual(await titles('what other features are left'), []);
  assert.equal(isTranscriptTitled({ title: 'Other features like memory', triggers: [said] }), true);
});

test('index: notes and the evidence they cite, not every log; a replaced note goes last and names its replacement', () => {
  const cited = writeRawArtifact(personal, 'runs', 'cited.log', 'proof '.repeat(1000)).relPath;
  writeRawArtifact(personal, 'runs', 'other.log', 'noise');
  fs.mkdirSync(path.join(personal, 'raw', 'read-snaps', 's1'), { recursive: true });
  fs.writeFileSync(path.join(personal, 'raw', 'read-snaps', 's1', 'a.txt'), 'copy of a file');
  note('Proven thing', '- it works', { evidence: [cited, 'raw/runs/gone.log'] });
  const db = idx.openIndexDb(path.join(HOME, 'index-test.sqlite'));
  try {
    idx.syncVaultToDb(db, personal, meta);
    const raw = db.prepare("SELECT file_path, body FROM pages").all().filter((r) => /[\\/]raw[\\/]/.test(r.file_path));
    assert.deepEqual(raw.map((r) => path.basename(r.file_path)), ['cited.log']);
    assert.ok(raw[0].body.length <= 2000);
    const { results } = recall(db, { query: 'checkout provider' });
    assert.deepEqual(results.slice(0, 2).map((r) => r.title), ['Checkout provider: Dodo', 'Checkout provider: Stripe']);
    assert.equal(results[1].supersededBy, 'checkout-provider-dodo');
    // learn reads files itself: older events are taken out of "context added"
    idx.recordTelemetry(db, { type: 'context_injected', bytesOut: 50000, detail: { kind: 'learn' } });
    idx.recordTelemetry(db, { type: 'context_injected', bytesOut: 400, detail: { hook: 'session-start' } });
    idx.shrinkIndexDb(db);
    assert.equal(db.prepare("SELECT sum(bytes_out) AS n FROM telemetry_events WHERE event_type='context_injected'").get().n, 400);
  } finally { db.close(); }
});

test('database sync: a file Postgres refuses is skipped and named, the rest goes through, the read cache never leaves', async () => {
  fs.writeFileSync(path.join(personal, 'raw', 'runs', 'nul.log'), 'a\0b');
  const stored = new Map(), sql = [];
  const client = { query: async (q, args = []) => {
    sql.push(q);
    if (/INSERT INTO onecontext_pages/.test(q)) {
      assert.ok(!JSON.stringify(args).includes('\\u0000'), 'no NUL reaches the server');
      if (args[1].endsWith('other.log')) throw Object.assign(new Error('value too long'), { code: '22001' });
      stored.set(args[1], args);
    }
    return { rows: [], rowCount: 0 };
  } };
  const state = { vaults: { personal: { files: { 'raw/read-snaps/s0/old.txt': { hash: 'x' } } } } };
  const r = await syncVault(client, { key: 'personal', vaultDir: personal, ...meta }, state, { pull: false });
  assert.equal(r.skipped, 1);
  assert.equal(r.skippedFile, 'raw/runs/other.log');
  assert.ok(stored.has('raw/runs/nul.log') && stored.has('wiki/knowledge/cold-email-rules.md'));
  assert.ok(![...stored.keys()].some((k) => k.includes('read-snaps')));
  assert.equal(sql.filter((q) => /^DELETE FROM onecontext_pages/.test(q)).length, 1, 'copies uploaded by older versions are removed');
  const down = { query: async (q) => { if (/INSERT INTO onecontext_pages/.test(q)) throw Object.assign(new Error('reset'), { code: 'ECONNRESET' }); return { rows: [] }; } };
  await assert.rejects(syncVault(down, { key: 'personal', vaultDir: personal, ...meta }, { vaults: {} }, { pull: false }), /reset/);
  assert.deepEqual(withoutNul({ a: ['x\0y'], n: 1, d: null }), { a: ['xy'], n: 1, d: null });
});

test('service: started in "/" it serves the project opened last, else home; a usable folder is kept', () => {
  const a = path.join(HOME, 'a'), b = path.join(HOME, 'b');
  for (const d of [a, b]) fs.mkdirSync(path.join(d, '.onecontext', 'wiki'), { recursive: true });
  const projects = [{ rootPath: a, lastOpenedAt: '2026-01-01' }, { rootPath: b, lastOpenedAt: '2026-02-01' }, { rootPath: '/', lastOpenedAt: '2026-03-01' }, { rootPath: path.join(HOME, 'gone'), lastOpenedAt: '2026-04-01' }];
  assert.equal(daemonProjectDir('/', projects), b);
  assert.equal(daemonProjectDir('/', []), os.homedir());
  assert.equal(daemonProjectDir(a, projects), a);
});

test('session drafts: quoted text is not split into commands, reads and routine git are not a workflow', () => {
  assert.equal(meaningfulCommand("cat log | sed -E 's/a/b/;s/[0-9]+/N/g' | sort"), '');
  assert.equal(meaningfulCommand('git config user.email'), '');
  assert.equal(meaningfulCommand('for f in a b; do echo $f; done'), '');
  assert.equal(meaningfulCommand('npm run build && git status'), 'npm run build');
  const repo = path.join(HOME, 'repo'); fs.mkdirSync(repo, { recursive: true });
  const db = idx.openIndexDb(path.join(HOME, 'drafts.sqlite'));
  const session = (id, commands) => {
    commands.forEach((command) => processEvent(db, { type: 'trace_step', sessionId: id, projectDir: repo, tool: 'Bash', input: { command } }));
    return processEvent(db, { type: 'session_complete', sessionId: id, projectDir: repo }).pages.filter((p) => p.tags?.includes('auto-captured')).length;
  };
  try {
    assert.equal(session('s1', ['git add -A', 'git commit -m x', 'git push', 'mkdir out']), 0);
    assert.equal(session('s2', ['npm run build', 'vercel deploy --prod', 'git push']), 1);
    // The draft holds the user's own words, so it is kept out of git and out of the committed index.
    const vault = path.join(repo, '.onecontext'), draft = fs.readdirSync(path.join(vault, 'wiki', 'playbooks')).find((f) => f.startsWith('workflow-'));
    assert.ok(draft);
    assert.match(fs.readFileSync(path.join(vault, '.gitignore'), 'utf8'), /^wiki\/playbooks\/workflow-\*\.md$/m);
    assert.match(fs.readFileSync(path.join(vault, '.gitignore'), 'utf8'), /^wiki\/knowledge\/project-snapshot\.md$/m, 'a commit does not dirty the repo again');
    assert.ok(!fs.readFileSync(path.join(vault, 'wiki', 'index.md'), 'utf8').includes(draft.replace('.md', '')));
  } finally { db.close(); }
});

test('banner: a database copy that stopped updating is said, once, in every layout', () => {
  const alert = 'Database copy is out of date: run onecontext db status';
  for (const o of [{ source: 'startup' }, { source: 'startup', style: 'compact' }, { source: 'resume' }]) {
    assert.equal(buildBanner({ ...o, color: false, alert }).split(alert).length, 2);
    assert.ok(!buildBanner({ ...o, color: false }).includes('Database'));
  }
});

test('a compaction summary files choices, not every sentence that mentions a design or a store', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-dec-')), db = idx.openIndexDb(':memory:');
  try {
    fs.mkdirSync(path.join(repo, '.git'));
    const run = (compact_summary) => processEvent(db, { type: 'post_compact', scope: 'project', projectDir: repo, sessionId: 'd1', sessionTitle: 'Billing', compact_summary }).pages;
    assert.equal(run('Earlier pushes failed because of a large video file. The key is stored in the vault under billing. Store the recovery codes in the vault. The schema has two tables.').length, 0);
    const [page] = run('The popup is dark because the theme is pinned. We decided to bill per seat, not per project.');
    assert.match(page.body, /bill per seat/);
    assert.doesNotMatch(page.body, /popup is dark/);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test('the login service never waits on a macOS folder permission: home scans skip personal folders, and unreadable projects end it cleanly', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-home-')), before = process.env.HOME;
  try {
    for (const d of ['Desktop/secret-app/.git', 'Documents/client/.git', 'code/shop/.git']) fs.mkdirSync(path.join(home, d), { recursive: true });
    process.env.HOME = home;
    const read = [], real = fs.readdirSync;
    fs.readdirSync = (dir, ...rest) => { read.push(path.relative(home, String(dir))); return real(dir, ...rest); };
    try {
      assert.deepEqual(discoverChildRepos(home).map((r) => r.rel), ['code/shop']);
      buildRepoSnapshot(home);
    } finally { fs.readdirSync = real; }
    assert.deepEqual(read.filter((d) => /^(?:Desktop|Documents)/.test(d)), [], 'not even listed');
    assert.deepEqual(discoverChildRepos(path.join(home, 'Documents')).map((r) => r.rel), ['client'], 'a project the user opened there still works');
  } finally { process.env.HOME = before; fs.rmSync(home, { recursive: true, force: true }); }
  const fail = (code) => async () => { throw Object.assign(new Error(code), { code }); };
  assert.equal(await projectsReadable(['/a'], fail('EPERM')), false);
  assert.equal(await projectsReadable(['/gone'], fail('ENOENT')), true, 'a deleted project does not stop the service');
});

test('an upgraded index gives back the search data of rows that are gone', () => {
  const db = idx.openIndexDb(path.join(HOME, 'shrink.sqlite'));
  const add = db.prepare('INSERT INTO pages_fts(id,title,triggers,domains,tags,body) VALUES (?,?,?,?,?,?)');
  const words = () => Number(db.prepare('SELECT SUM(LENGTH(block)) n FROM pages_fts_data').get().n);
  db.exec('BEGIN');
  for (let i = 0; i < 300; i++) add.run('x' + i, 't', '', '', '', Array.from({ length: 120 }, (_, j) => 'w' + (i * 7919 + j * 104729).toString(36)).join(' '));
  db.exec('COMMIT');
  db.exec("DELETE FROM pages_fts WHERE id LIKE 'x%'");
  const before = words();
  idx.shrinkIndexDb(db, { minFreeBytes: 1024 });
  assert.ok(words() < before / 10, `${before} -> ${words()}`);
  db.close();
});

test('the proxy comes back when another tool rewrites Claude settings, and stays off when the user wants it off', async () => {
  const { keepWired, claudeUsesProxy, optOutFile, readMarker, writeSettings, wiredSettingsFile } = await import('../src/core/proxy-wiring.mjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-wire-')), file = path.join(home, 'settings.json'), url = 'http://127.0.0.1:41973/proxy/anthropic';
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8')), put = (env) => fs.writeFileSync(file, JSON.stringify({ model: 'opus', env }));
  const t0 = Date.now(), look = (min) => keepWired({ home, file, port: 41973, now: t0 + min * 60e3 });
  try {
    assert.equal(claudeUsesProxy(file), null, 'no Claude Code here');
    put({ A: '1' }); assert.equal(look(0), 'never-on'); assert.equal(claudeUsesProxy(file), false);
    put({ A: '1', ANTHROPIC_BASE_URL: url }); assert.equal(look(1), 'on'); assert.equal(claudeUsesProxy(file), true);
    put({ TOKEN: 'secret' }); fs.chmodSync(file, 0o600);           // a token switcher drops the line
    assert.equal(look(2), 'restored');
    assert.deepEqual(read(), { model: 'opus', env: { TOKEN: 'secret', ANTHROPIC_BASE_URL: url } }, 'everything else is kept');
    if (process.platform !== 'win32') for (const f of [file, file + '.onecontext.bak']) assert.equal(fs.statSync(f).mode & 0o777, 0o600, 'a settings file with a token stays private');
    put({ TOKEN: 'next' }); assert.equal(look(60), 'restored', 'and again the next time');
    put({ TOKEN: 'next' }); assert.equal(look(61), 'left-off', 'removed again at once: someone means it'); assert.equal(look(200), 'left-off');
    assert.ok(readMarker(home).stopped);
    // A new login is a token switch, however soon it follows the last one, and also after the proxy was left off.
    put({ CLAUDE_CODE_OAUTH_TOKEN: 'tok-a' }); assert.equal(look(201), 'restored');
    for (const [i, t] of ['tok-b', 'tok-c', 'tok-d'].entries()) { put({ CLAUDE_CODE_OAUTH_TOKEN: t }); assert.equal(look(202 + i), 'restored', t); assert.equal(read().env.CLAUDE_CODE_OAUTH_TOKEN, t); }
    assert.ok(!fs.readFileSync(path.join(home, 'proxy-wired.json'), 'utf8').includes('tok-'), 'the marker never holds a token');
    put({ CLAUDE_CODE_OAUTH_TOKEN: 'tok-d' }); assert.equal(look(206), 'left-off', 'the same login without the line, again at once: someone means it');
    put({ ANTHROPIC_BASE_URL: url }); assert.equal(look(300), 'on'); assert.ok(!readMarker(home).stopped);
    put({ CLAUDE_CODE_USE_BEDROCK: '1' }); assert.equal(look(301), 'other-provider');
    put({ ANTHROPIC_BASE_URL: 'https://gateway.example/v1' }); assert.equal(look(302), 'other-gateway'); assert.equal(read().env.ANTHROPIC_BASE_URL, 'https://gateway.example/v1');
    put({}); assert.equal(look(303), 'restored', 'a trial of another provider is over: the proxy comes back');
    put({ ANTHROPIC_BASE_URL: 'https://gateway.example/v1' }); assert.equal(look(304), 'other-gateway'); put({}); assert.equal(look(305), 'restored', 'also after a short one');
    put({ ANTHROPIC_BASE_URL: url }); look(305); fs.writeFileSync(optOutFile(home), 'x'); put({}); assert.equal(look(305), 'opted-out'); assert.equal(read().env.ANTHROPIC_BASE_URL, undefined);
    fs.writeFileSync(file, '{broken'); fs.rmSync(optOutFile(home)); assert.equal(look(306), 'unreadable'); assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
    if (process.platform !== 'win32') { // dotfiles: settings.json is often a link into a repo
      const real = path.join(home, 'dotfiles.json'); fs.writeFileSync(real, '{}'); fs.rmSync(file); fs.symlinkSync(real, file);
      writeSettings(file, { env: { B: '2' } }); assert.ok(fs.lstatSync(file).isSymbolicLink()); assert.match(fs.readFileSync(real, 'utf8'), /"B"/);
    }
    const saved = [process.env.ONECONTEXT_CLAUDE_DIR, process.env.CLAUDE_CONFIG_DIR]; delete process.env.ONECONTEXT_CLAUDE_DIR; delete process.env.CLAUDE_CONFIG_DIR;
    try { assert.equal(wiredSettingsFile(home), null, 'a test home never touches the real ~/.claude'); }
    finally { if (saved[0]) process.env.ONECONTEXT_CLAUDE_DIR = saved[0]; if (saved[1]) process.env.CLAUDE_CONFIG_DIR = saved[1]; }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
