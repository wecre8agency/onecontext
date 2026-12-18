// Regression tests for the QA / security hardening pass. Every test pins a bug that was found with a real payload.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { redactText, redactObject } from '../src/core/redactor.mjs';
import { filterToolOutput } from '../src/core/firewall.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'onecontext.mjs');

// The temp base deliberately contains a space (the real parent path is "Claude files").
function mkEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'one context qa-'));
  const d = (n) => { const p = path.join(base, n); fs.mkdirSync(p, { recursive: true }); return p; };
  const dirs = { home: d('home'), project: d('my project'), claude: d('claude'), codex: d('codex'), cursor: d('cursor'), opencode: d('opencode'), gemini: d('gemini'), hermes: d('hermes') };
  const env = {
    ...process.env, ONECONTEXT_HOME: dirs.home, ONECONTEXT_PROJECT_DIR: dirs.project, ONECONTEXT_NO_AUTOSTART: '1', ONECONTEXT_PORT: '1',
    ONECONTEXT_CLAUDE_DIR: dirs.claude, ONECONTEXT_CODEX_DIR: dirs.codex, ONECONTEXT_CURSOR_DIR: dirs.cursor, ONECONTEXT_OPENCODE_DIR: dirs.opencode,
    ONECONTEXT_GEMINI_DIR: dirs.gemini, ONECONTEXT_HERMES_DIR: dirs.hermes, ONECONTEXT_NO_EXTERNAL: '1',
  };
  delete env.CLAUDE_CONFIG_DIR;
  return { base, dirs, env, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
const cli = (args, env) => spawnSync(process.execPath, [BIN, ...args], { env, cwd: env.ONECONTEXT_PROJECT_DIR, encoding: 'utf8', timeout: 20000 });
const hook = (name, stdin, env) => spawnSync(process.execPath, [path.join(ROOT, 'src', 'hooks', name + '.mjs')], { env, cwd: env.ONECONTEXT_PROJECT_DIR, input: stdin, encoding: 'utf8', timeout: 10000 });

test('redactor: cloud keys, auth headers, URL credentials, CLI flags, ANSI-wrapped and Hindi OTPs', () => {
  const cases = [
    ['AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalrXUtn'],
    ['{"accessToken":"abc123def456ghi"}', 'abc123def456'],
    ['Authorization: Basic dXNlcjpwYXNzd29yZA==', 'dXNlcjpw'],
    ['postgres://admin:S3cr3tPass@db.example.com:5432/app', 'S3cr3tPass'],
    ['curl -u alice:hunter2pw https://x.com', 'hunter2pw'],
    ['mysql --password=hunter2pw -h x', 'hunter2pw'],
    ['tool --token abcdef123456xyz run', 'abcdef123456xyz'],
    ['glpat-abcdefghij1234567890', 'abcdefghij12'],
    ['npm_abcdefghijklmnopqrstuvwxyz0123456789', 'abcdefghijklmnop'],
    ['https://hooks.slack.com/services/T0123ABCD/B0123ABCD/abcdefghijklmnopqrstuvwx', 'abcdefghijklmnop'],
    ['whsec_abcdefghijklmnop1234', 'abcdefghijklmnop'],
    ['the password is hunter2pw ok', 'hunter2pw'],
    ['\x1b[32mpassword=hunter2pw\x1b[0m', 'hunter2pw'],
    ['आपका ओटीपी 482913 है', '482913'],
    ['G-482913 is your Google verification code', '482913'],
    ['SECRET_KEY=django-insecure-abcdefghijklmnopqrstuvwxyz', 'django-insecure'],
    ['password=hunter2pw\r\nuser=bob\r\n', 'hunter2pw'],
  ];
  for (const [input, secret] of cases) assert.ok(!redactText(input).text.includes(secret), `leaked: ${input}`);
  const keep = 'token_count=500 max_tokens: 100 tokens: 5 author=bob authorization_status=ok';
  assert.equal(redactText(keep).text, keep);
});

test('redactor: pathological inputs stay linear; deep and circular objects do not overflow the stack', () => {
  const t = Date.now();
  for (const s of ['a'.repeat(1e6) + '=', '--password '.repeat(50000), 'http://a:'.repeat(50000), 'password is '.repeat(50000), '\x1b[0m'.repeat(100000) + 'password=x']) redactText(s);
  assert.ok(Date.now() - t < 5000, 'regexes must not backtrack catastrophically');
  const deep = JSON.parse('['.repeat(3000) + ']'.repeat(3000));
  assert.doesNotThrow(() => redactObject(deep));
  const cyc = { name: 'x', password: 'hunter2pw' }; cyc.self = cyc;
  const out = redactObject(cyc).value;
  assert.equal(out.password, '[REDACTED]');
  const usage = redactObject({ input_tokens: 5, max_tokens: 10, AWS_SECRET_ACCESS_KEY: 'k', hasToken: true }).value;
  assert.equal(usage.input_tokens, 5); assert.equal(usage.max_tokens, 10); assert.equal(usage.AWS_SECRET_ACCESS_KEY, '[REDACTED]');
});

test('firewall: images and image blocks pass through untouched; ANSI, CR progress bars and control bytes are stripped from summaries', () => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-fw-'));
  try {
    const b64 = Buffer.alloc(60000, 7).toString('base64');
    const bashImg = filterToolOutput({ toolName: 'Bash', toolInput: {}, vaultDir, toolResponse: { stdout: b64, stderr: '', isImage: true } });
    assert.equal(bashImg.modified, false);
    const mcpImg = filterToolOutput({ toolName: 'mcp__x__shot', toolInput: {}, vaultDir, toolResponse: { content: [{ type: 'text', text: 'shot' }, { type: 'image', data: b64, mimeType: 'image/png' }] } });
    assert.equal(mcpImg.modified, false);
    const mixed = filterToolOutput({ toolName: 'mcp__x__y', toolInput: {}, vaultDir, toolResponse: { content: [{ type: 'text', text: 'line\n'.repeat(5000) }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }] } });
    assert.equal(mixed.modified, true);
    assert.ok(mixed.updatedToolOutput.content.some((b) => b.type === 'image' && b.data === 'AAAA'), 'image block must survive');
    const noisy = ('\x1b[31mERROR\x1b[0m boom\nDownloading 10%\rDownloading 100%\nbin\u0000ary\n').repeat(800);
    const r = filterToolOutput({ toolName: 'Bash', toolInput: {}, vaultDir, toolResponse: { stdout: noisy, stderr: '' } });
    assert.equal(r.modified, true);
    assert.ok(!/\x1b|\u0000|\r/.test(r.updatedToolOutput.stdout));
    assert.ok(r.updatedToolOutput.stdout.includes('Downloading 100%') && !r.updatedToolOutput.stdout.includes('Downloading 10%\n'));
  } finally { fs.rmSync(vaultDir, { recursive: true, force: true }); }
});

test('hooks: null, array and scalar stdin degrade silently (exit 0, no errors logged)', () => {
  const e = mkEnv();
  try {
    for (const name of ['session-start', 'user-prompt-submit', 'pre-tool-use', 'post-tool-use', 'post-tool-failure', 'pre-compact', 'post-compact', 'session-end']) {
      for (const stdin of ['null', '[1]', '"str"', '5', '', '{not json']) {
        const r = hook(name, stdin, e.env);
        assert.equal(r.status, 0, `${name} <- ${JSON.stringify(stdin)}`);
      }
    }
    assert.ok(!fs.existsSync(path.join(e.dirs.home, 'hook-errors.log')), 'no hook may throw');
  } finally { e.cleanup(); }
});

test('hooks: secrets in a huge tool output are redacted on disk and in the summary, even with a space in the project path', () => {
  const e = mkEnv();
  try {
    cli(['init'], e.env);
    const secrets = 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY\nAuthorization: Basic dXNlcjpwYXNzd29yZA==\nDB_PASSWORD=supersecret99\nYour verification code is 482913\n';
    const stdout = Array.from({ length: 4000 }, (_, i) => `[${i}] INFO item ${i}`).join('\n') + '\n' + secrets + 'Error: done\n';
    const r = hook('post-tool-use', JSON.stringify({ session_id: 's1', cwd: e.dirs.project, tool_name: 'Bash', tool_input: { command: 'x' }, tool_response: { stdout, stderr: '', interrupted: false } }), e.env);
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout).hookSpecificOutput.updatedToolOutput;
    const rawPath = /\[OneContext full redacted output: ([^\]]+)\]/.exec(out.stdout)[1];
    assert.ok(rawPath.includes('my project'));
    const raw = fs.readFileSync(rawPath, 'utf8');
    for (const s of ['wJalrXUtn', 'dXNlcjpw', 'supersecret99', '482913']) assert.ok(!raw.includes(s) && !r.stdout.includes(s), s);
  } finally { e.cleanup(); }
});

function frames(buf) {
  const out = []; let rest = buf;
  while (rest.length) {
    const m = /^Content-Length: (\d+)\r\n\r\n/.exec(rest.subarray(0, 60).toString('latin1'));
    if (!m) throw new Error('bad frame: ' + rest.subarray(0, 80).toString());
    out.push(JSON.parse(rest.subarray(m[0].length, m[0].length + Number(m[1])).toString('utf8')));
    rest = rest.subarray(m[0].length + Number(m[1]));
  }
  return out;
}
const lsp = (o) => { const b = JSON.stringify(o); return `Content-Length: ${Buffer.byteLength(b)}\r\n\r\n${b}`; };

test('MCP stdio: Content-Length framed clients get framed replies (split across chunks), NDJSON stays NDJSON, recall hides index/raw pages', async () => {
  const e = mkEnv();
  try {
    cli(['init'], e.env);
    cli(['teach', '--title', 'Gmail OTP fetch', '--steps', 'open mail; read the code', '--domains', 'mail.google.com'], e.env);
    const run = (payload, chunked) => new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, 'mcp'], { env: e.env, cwd: e.dirs.project, stdio: ['pipe', 'pipe', 'pipe'] });
      const chunks = []; child.stdout.on('data', (d) => chunks.push(d));
      child.on('close', () => resolve(Buffer.concat(chunks)));
      const buf = Buffer.from(payload);
      if (chunked) { for (let i = 0; i < buf.length; i += 7) child.stdin.write(buf.subarray(i, i + 7)); } else child.stdin.write(buf);
      child.stdin.end();
    });
    const msgs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 'x', result: {} }, // a client *response*: must be ignored, not answered
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'onecontext_recall', arguments: { query: 'gmail otp mail.google.com' } } },
    ];
    const replies = frames(await run(msgs.map(lsp).join(''), true));
    assert.deepEqual(replies.map((r) => r.id), [1, 2]);
    const hits = JSON.parse(replies[1].result.content[0].text).results;
    assert.ok(hits.length >= 1 && hits.every((h) => h.type === 'playbook' || h.type === 'knowledge'), JSON.stringify(hits.map((h) => h.id)));
    const nd = (await run(msgs.map((m) => JSON.stringify(m)).join('\r\n') + '\r\n', false)).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.deepEqual(nd.map((r) => r.id), [1, 2]);
    const tools = JSON.parse((await run(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }), false)).toString().trim()).result.tools; // no trailing newline at EOF
    assert.equal(tools.length, 10);
  } finally { e.cleanup(); }
});

function request(port, { method = 'GET', url = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject); if (body) req.write(body); req.end();
  });
}

test('daemon: CSP + framing headers, HEAD /, health pid, traversal and non-string titles refused, UI payloads stored verbatim as inert data', async () => {
  const e = mkEnv();
  const saved0 = { h: process.env.ONECONTEXT_HOME, p: process.env.ONECONTEXT_PROJECT_DIR };
  Object.assign(process.env, { ONECONTEXT_HOME: e.env.ONECONTEXT_HOME, ONECONTEXT_PROJECT_DIR: e.env.ONECONTEXT_PROJECT_DIR });
  const { startDaemonServer } = await import('../src/daemon/server.mjs');
  const d = await startDaemonServer({ port: 0, projectDir: e.dirs.project });
  try {
    const page = await request(d.port, { url: '/' });
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'], /default-src 'none'.*connect-src 'self'.*frame-ancestors 'none'/);
    assert.equal(page.headers['x-frame-options'], 'DENY');
    assert.equal((await request(d.port, { method: 'HEAD', url: '/' })).status, 200);
    assert.equal(JSON.parse((await request(d.port, { url: '/api/health' })).text).pid, process.pid);
    for (const u of ['/assets/../../../../etc/passwd', '/assets/..%2f..%2fpackage.json', '/assets/%ZZ', '/assets/%2e%2e/%2e%2e/package.json']) {
      const r = await request(d.port, { url: u });
      assert.ok([400, 404].includes(r.status) && !r.text.includes('root:') && !r.text.includes('"name"'), u);
    }
    const post = (obj) => request(d.port, { method: 'POST', url: '/api/page', headers: { 'content-type': 'application/json' }, body: JSON.stringify(obj) });
    assert.equal((await post({ title: { a: 1 } })).status, 400);
    assert.equal((await post({ title: 'x', slug: ['a'] })).status, 400);
    const xss = await post({ title: '<img src=x onerror=alert(1)>', slug: '../../../tmp/evil', body: '[[<svg onload=alert(1)>]] password=hunter2pw', scope: 'personal' });
    const saved = JSON.parse(xss.text);
    assert.equal(saved.slug, 'tmp-evil');
    assert.ok(!fs.existsSync('/tmp/evil.md'));
    assert.ok(!saved.rawMarkdown.includes('hunter2pw'));
    assert.equal((await request(d.port, { url: '/', headers: { host: 'evil.example' } })).status, 403);
  } finally {
    await d.close(); e.cleanup();
    for (const [k, v] of [['ONECONTEXT_HOME', saved0.h], ['ONECONTEXT_PROJECT_DIR', saved0.p]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('daemon stop never signals an unrelated process named by a stale pid file', () => {
  const e = mkEnv();
  const bystander = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' });
  try {
    fs.writeFileSync(path.join(e.dirs.home, 'daemon.pid'), String(bystander.pid));
    const env = { ...e.env, ONECONTEXT_PORT: '47991' }; // nothing listens here
    const r = cli(['daemon', 'stop'], env);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /stale pid file/);
    assert.doesNotThrow(() => process.kill(bystander.pid, 0), 'bystander must still be alive');
    assert.ok(!fs.existsSync(path.join(e.dirs.home, 'daemon.pid')));
  } finally { bystander.kill(); e.cleanup(); }
});

test('CLI: unknown flags exit 2; install reports failures honestly; uninstall of nothing says so; all of it works under a path with spaces', () => {
  const e = mkEnv();
  try {
    const bad = cli(['search', '--nonsense', 'foo'], e.env);
    assert.equal(bad.status, 2); assert.match(bad.stderr, /unknown option: --nonsense/);
    // v0.3.0 skill discovery flags are registered (no network with --offline).
    const offline = cli(['skill', 'find', 'pdf', '--offline', '--json'], e.env);
    assert.equal(offline.status, 0, offline.stderr);
    assert.equal(JSON.parse(offline.stdout).candidates[0].id, 'anthropic-pdf');
    assert.ok(!/unknown option/.test(cli(['skill', 'find', '--attach', '--offline'], e.env).stderr));
    fs.writeFileSync(path.join(e.dirs.claude, 'settings.json'), '{bad json');
    const inst = cli(['install', '--no-daemon', '--only', 'claude'], e.env);
    assert.equal(inst.status, 1);
    assert.match(inst.stdout, /No harness was wired/);
    assert.ok(!/Done\./.test(inst.stdout));
    assert.equal(fs.readFileSync(path.join(e.dirs.claude, 'settings.json'), 'utf8'), '{bad json');
    const e2 = mkEnv();
    try {
      fs.writeFileSync(path.join(e2.dirs.claude, 'settings.json'), '{"theme":"dark"}');
      const none = cli(['uninstall', '--only', 'claude'], e2.env);
      assert.match(none.stdout, /Nothing to remove/);
      assert.equal(fs.readFileSync(path.join(e2.dirs.claude, 'settings.json'), 'utf8'), '{"theme":"dark"}');
      // hook commands written by install must execute through a shell although the path contains a space
      assert.equal(cli(['install', '--no-daemon', '--only', 'claude'], e2.env).status, 0);
      const settings = JSON.parse(fs.readFileSync(path.join(e2.dirs.claude, 'settings.json'), 'utf8'));
      for (const [event, groups] of Object.entries(settings.hooks)) {
        const command = groups[0].hooks[0].command;
        const r = spawnSync('/bin/sh', ['-c', command], { env: e2.env, cwd: e2.dirs.project, input: '{}', encoding: 'utf8', timeout: 10000 });
        assert.equal(r.status, 0, `${event}: ${command}`);
        assert.equal(r.stderr, '', event);
      }
    } finally { e2.cleanup(); }
    cli(['init'], e.env);
    const s = cli(['search', 'architecture'], e.env);
    assert.ok(!/\bindex\b\s+Context Index/.test(s.stdout), 'search must not list the generated index page');
  } finally { e.cleanup(); }
});
