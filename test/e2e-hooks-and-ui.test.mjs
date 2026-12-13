import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startDaemonServer } from '../src/daemon/server.mjs';
import { openIndexDb } from '../src/core/index-db.mjs';
import { drainQueue } from '../src/daemon/queue.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'onecontext.mjs');
const HOOKS_DIR = path.join(ROOT, 'src', 'hooks');

function mkEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'onecontext-e2e-'));
  const home = path.join(base, 'home');
  const project = path.join(base, 'demo-project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'app.js'), 'export const version = 1;\n');
  const env = {
    ...process.env,
    ONECONTEXT_HOME: home,
    ONECONTEXT_PROJECT_DIR: project,
    ONECONTEXT_NO_AUTOSTART: '1',
    ONECONTEXT_PORT: '1', // unreachable port so hooks cleanly fall back to local queue/core unless overridden
  };
  return { base, home, project, env, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

function runCli(args, env, cwd) {
  return spawnSync(process.execPath, [BIN, ...args], {
    env,
    cwd: cwd || env.ONECONTEXT_PROJECT_DIR,
    encoding: 'utf8',
    timeout: 10000,
  });
}

function runHookScript(scriptName, payload, env) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [path.join(HOOKS_DIR, scriptName)], {
    env,
    cwd: env.ONECONTEXT_PROJECT_DIR,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 6000,
  });
  return { ...res, durationMs: Date.now() - started };
}

function reqJson(port, method, urlPath, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      headers: {
        ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
        ...extraHeaders,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* html or plain */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('CLI lifecycle: init, teach (with secret redaction), search, lint, status, export-skills', () => {
  const ctx = mkEnv();
  try {
    const init = runCli(['init', ctx.project], ctx.env);
    assert.equal(init.status, 0, init.stderr);
    assert.match(init.stdout, /OneContext initialised/i);
    assert.ok(fs.existsSync(path.join(ctx.home, 'personal', 'wiki', 'index.md')));
    assert.ok(fs.existsSync(path.join(ctx.project, '.onecontext', 'wiki', 'index.md')));

    const teach = runCli([
      'teach',
      '--title', 'Portal OTP Login',
      '--steps', 'Open mail.google.com; Search OTP verification code 482913; Paste into portal',
      '--domains', 'mail.google.com,portal.example.com',
      '--triggers', 'portal otp,fetch otp',
      '--scope', 'personal',
      '--status', 'verified',
    ], ctx.env);
    assert.equal(teach.status, 0, teach.stderr);

    const savedFile = path.join(ctx.home, 'personal', 'wiki', 'playbooks', 'portal-otp-login.md');
    assert.ok(fs.existsSync(savedFile), 'playbook markdown written to personal vault');
    const savedMd = fs.readFileSync(savedFile, 'utf8');
    assert.ok(!savedMd.includes('482913'), 'OTP code must be redacted before disk write');
    assert.match(savedMd, /\[REDACTED/i);

    const search = runCli(['search', 'portal otp', '--json'], ctx.env);
    assert.equal(search.status, 0, search.stderr);
    const results = JSON.parse(search.stdout);
    assert.ok(Array.isArray(results) && results.some((r) => r.slug === 'portal-otp-login'));

    const lint = runCli(['lint', '--json'], ctx.env);
    assert.equal(lint.status, 0, lint.stderr);
    const lintData = JSON.parse(lint.stdout);
    assert.equal(typeof lintData.checkedCount, 'number');

    const status = runCli(['status', '--json'], ctx.env);
    assert.equal(status.status, 0, status.stderr);

    const skillsDir = path.join(ctx.base, 'exported-skills');
    const exp = runCli(['export-skills', '--to', skillsDir, '--scope', 'personal'], ctx.env);
    assert.equal(exp.status, 0, exp.stderr);
    assert.ok(fs.existsSync(path.join(skillsDir, 'onecontext-portal-otp-login', 'SKILL.md')));
  } finally {
    ctx.cleanup();
  }
});

test('Claude Code hooks E2E: SessionStart cache-awareness, teach-once recall, PreToolUse domain hint, PostToolUse Token Firewall, Drift self-heal, Pre/PostCompact, fast SessionEnd', () => {
  const ctx = mkEnv();
  try {
    assert.equal(runCli(['init', ctx.project], ctx.env).status, 0);

    // 1. SessionStart cold startup injects index + watchPaths
    const startCold = runHookScript('session-start.mjs', {
      session_id: 'sess-e2e-1',
      cwd: ctx.project,
      source: 'startup',
      prompt_cache_likely_expired: true,
    }, ctx.env);
    assert.equal(startCold.status, 0, startCold.stderr);
    const coldOut = JSON.parse(startCold.stdout);
    assert.equal(coldOut.hookSpecificOutput.hookEventName, 'SessionStart');
    assert.ok(coldOut.hookSpecificOutput.additionalContext.length > 40);
    assert.ok(coldOut.hookSpecificOutput.additionalContext.length <= 9500);
    assert.ok(Array.isArray(coldOut.hookSpecificOutput.watchPaths) && coldOut.hookSpecificOutput.watchPaths.length >= 1);

    // 2. SessionStart warm resume skips re-injecting additionalContext (cache-safe!)
    const startWarm = runHookScript('session-start.mjs', {
      session_id: 'sess-e2e-1',
      cwd: ctx.project,
      source: 'resume',
      prompt_cache_likely_expired: false,
    }, ctx.env);
    assert.equal(startWarm.status, 0);
    const warmOut = JSON.parse(startWarm.stdout);
    assert.equal(warmOut.hookSpecificOutput.additionalContext, undefined);

    // 3. UserPromptSubmit teaches a custom flow with an OTP secret -> enqueues redacted user_teaching
    const teachPrompt = runHookScript('user-prompt-submit.mjs', {
      session_id: 'sess-e2e-1',
      cwd: ctx.project,
      prompt: 'From now on, when fetching an OTP from mail.google.com, always search in:anywhere subject:verification (last code was 918273) and copy the 6-digit code without archiving.',
    }, ctx.env);
    assert.equal(teachPrompt.status, 0, teachPrompt.stderr);

    // Drain offline queue just like the background daemon does
    process.env.ONECONTEXT_HOME = ctx.home;
    process.env.ONECONTEXT_PROJECT_DIR = ctx.project;
    const db = openIndexDb(path.join(ctx.home, 'index.sqlite'));
    drainQueue(db);

    // Verify queue compiled a playbook AND scrubbed 918273 everywhere
    const personalPlaybooksDir = path.join(ctx.home, 'personal', 'wiki', 'playbooks');
    const allPlaybooks = fs.readdirSync(personalPlaybooksDir).map((f) => fs.readFileSync(path.join(personalPlaybooksDir, f), 'utf8')).join('\n');
    assert.ok(!allPlaybooks.includes('918273'), 'raw OTP must never persist in playbooks');
    assert.match(allPlaybooks, /in:anywhere/i);

    // 4. New session asks to get OTP -> UserPromptSubmit recalls the taught playbook automatically
    const recallPrompt = runHookScript('user-prompt-submit.mjs', {
      session_id: 'sess-e2e-2',
      cwd: ctx.project,
      prompt: 'Please get the OTP verification code from mail.google.com',
    }, ctx.env);
    assert.equal(recallPrompt.status, 0);
    const recallOut = JSON.parse(recallPrompt.stdout);
    assert.equal(recallOut.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(recallOut.hookSpecificOutput.additionalContext, /mail\.google\.com|OTP|in:anywhere/i);

    // 5. PreToolUse domain-triggered recall without updatedInput (auto-mode safe)
    const preTool = runHookScript('pre-tool-use.mjs', {
      session_id: 'sess-e2e-2',
      cwd: ctx.project,
      tool_name: 'mcp__browser__navigate',
      tool_input: { url: 'https://mail.google.com/mail/u/0/#inbox' },
    }, ctx.env);
    assert.equal(preTool.status, 0);
    const preOut = JSON.parse(preTool.stdout);
    assert.equal(preOut.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.equal(preOut.hookSpecificOutput.updatedInput, undefined, 'must not mutate updatedInput');
    assert.match(preOut.hookSpecificOutput.additionalContext, /mail\.google\.com|OTP/i);

    // 6. PostToolUse Token Firewall spills >8KB Bash noise & preserves Bash schema
    const noisyStdout = Array.from({ length: 400 }, (_, i) => `info line ${i}: compiling module_${i}.mjs with bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456`).join('\n')
      + '\nFAIL src/auth.test.mjs: Expected 200 received 401\n';
    const postBash = runHookScript('post-tool-use.mjs', {
      session_id: 'sess-e2e-2',
      cwd: ctx.project,
      tool_name: 'Bash',
      tool_input: { command: 'npm test' },
      tool_response: { stdout: noisyStdout, stderr: '', interrupted: false, isImage: false },
    }, ctx.env);
    assert.equal(postBash.status, 0, postBash.stderr);
    const bashOut = JSON.parse(postBash.stdout);
    assert.equal(bashOut.hookSpecificOutput.hookEventName, 'PostToolUse');
    const updated = bashOut.hookSpecificOutput.updatedToolOutput;
    assert.equal(typeof updated.stdout, 'string');
    assert.equal(typeof updated.stderr, 'string');
    assert.equal(updated.interrupted, false);
    assert.equal(updated.isImage, false);
    assert.ok(updated.stdout.length < noisyStdout.length / 4, 'noisy output must shrink dramatically');
    assert.match(updated.stdout, /FAIL src\/auth\.test\.mjs|401/);
    assert.ok(!updated.stdout.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'), 'JWT must be redacted');

    // 7. PostToolUseFailure -> drift -> PostToolUse recovery -> self-heal
    const failHook = runHookScript('post-tool-failure.mjs', {
      session_id: 'sess-e2e-2',
      cwd: ctx.project,
      tool_name: 'mcp__browser__navigate',
      tool_input: { url: 'https://mail.google.com/old-selector', selector: '#old-btn' },
      error: 'Selector #old-btn not found',
    }, ctx.env);
    assert.equal(failHook.status, 0);
    drainQueue(db);

    const recoverHook = runHookScript('post-tool-use.mjs', {
      session_id: 'sess-e2e-2',
      cwd: ctx.project,
      tool_name: 'mcp__browser__navigate',
      tool_input: { url: 'https://mail.google.com/mail/u/0/#search/in%3Aanywhere+OTP', selector: '[aria-label="Search mail"]' },
      tool_response: 'ok',
    }, ctx.env);
    assert.equal(recoverHook.status, 0);
    drainQueue(db);

    // 8. PreCompact outputs plain text <= 9,500 chars; PostCompact & SessionEnd return quickly
    const preCompact = runHookScript('pre-compact.mjs', {
      session_id: 'sess-e2e-2',
      cwd: ctx.project,
    }, ctx.env);
    assert.equal(preCompact.status, 0);
    assert.ok(preCompact.stdout.length > 20 && preCompact.stdout.length <= 9500);

    const postCompact = runHookScript('post-compact.mjs', {
      session_id: 'sess-e2e-2',
      cwd: ctx.project,
      compact_summary: 'We decided to store all vault data locally in SQLite FTS5 because users require zero cloud egress.',
    }, ctx.env);
    assert.equal(postCompact.status, 0);

    const sessEnd = runHookScript('session-end.mjs', {
      session_id: 'sess-e2e-2',
      cwd: ctx.project,
      reason: 'exit',
    }, ctx.env);
    assert.equal(sessEnd.status, 0);
    assert.ok(sessEnd.durationMs < 1500, `SessionEnd must finish under 1.5s budget, took ${sessEnd.durationMs}ms`);

    drainQueue(db);
    db.close();
  } finally {
    delete process.env.ONECONTEXT_HOME;
    delete process.env.ONECONTEXT_PROJECT_DIR;
    ctx.cleanup();
  }
});

test('Local 127.0.0.1 Daemon + Minimal Obsidian Graph & MD Preview UI serving and traversal', async () => {
  const ctx = mkEnv();
  const prevHome = process.env.ONECONTEXT_HOME;
  const prevProj = process.env.ONECONTEXT_PROJECT_DIR;
  process.env.ONECONTEXT_HOME = ctx.home;
  process.env.ONECONTEXT_PROJECT_DIR = ctx.project;

  const daemon = await startDaemonServer({
    port: 0,
    projectDir: ctx.project,
    uiDir: path.join(ROOT, 'src', 'ui'),
  });

  try {
    // 1. UI HTML loads cleanly with ZERO external CDN links
    const uiRes = await reqJson(daemon.port, 'GET', '/');
    assert.equal(uiRes.status, 200);
    assert.match(uiRes.headers['content-type'], /text\/html/);
    assert.ok(!/https?:\/\/(?:cdn|unpkg|cdnjs|fonts\.googleapis)/i.test(uiRes.text), 'UI must have zero external CDN dependencies');
    assert.match(uiRes.text, /<canvas/i, 'UI must include interactive graph canvas');

    // 2. Host / Cross-site security check rejects non-loopback headers
    const badOrigin = await reqJson(daemon.port, 'GET', '/api/health', undefined, { origin: 'https://evil.example' });
    assert.equal(badOrigin.status, 403);

    // 3. Graph API returns starter context nodes, edges, and supports 1-hop BFS traversal
    const fullGraph = await reqJson(daemon.port, 'GET', '/api/graph?vault=all');
    assert.equal(fullGraph.status, 200);
    assert.ok(fullGraph.json.nodes.length >= 4);
    assert.ok(fullGraph.json.edges.length >= 2);

    const firstPlaybook = fullGraph.json.nodes.find((n) => n.type === 'playbook');
    assert.ok(firstPlaybook, 'starter playbook node must exist');

    const hop1 = await reqJson(daemon.port, 'GET', `/api/graph?vault=all&focus=${encodeURIComponent(firstPlaybook.id)}&depth=1`);
    assert.equal(hop1.status, 200);
    assert.equal(hop1.json.focusId, firstPlaybook.id);
    assert.ok(hop1.json.nodes.some((n) => n.id === firstPlaybook.id));

    // 4. Page detail returns rawMarkdown, frontmatter, wikilinks, backlinks & outlinks for MD Preview
    const pageRes = await reqJson(daemon.port, 'GET', `/api/page?id=${encodeURIComponent(firstPlaybook.id)}`);
    assert.equal(pageRes.status, 200);
    assert.equal(typeof pageRes.json.rawMarkdown, 'string');
    assert.ok(Array.isArray(pageRes.json.backlinks));
    assert.ok(Array.isArray(pageRes.json.outlinks));

    // 5. Creating a page via UI POST /api/page redacts secrets & updates project graph immediately
    const created = await reqJson(daemon.port, 'POST', '/api/page', {
      scope: 'project',
      type: 'knowledge',
      title: 'Auth Architecture',
      body: '# Auth Architecture\n\nUses [[architecture-overview]] and rejects leaked keys like sk-ant-secretkey1234567890.\n',
      tags: ['auth'],
      status: 'verified',
    });
    assert.equal(created.status, 200);
    assert.ok(!created.json.rawMarkdown.includes('sk-ant-secretkey1234567890'));
    assert.ok(created.json.wikilinks.some((w) => w.target === 'architecture-overview'));

    const projects = await reqJson(daemon.port, 'GET', '/api/projects');
    assert.equal(projects.status, 200);
    assert.ok(projects.json.projects.length >= 1);
    const projGraph = await reqJson(daemon.port, 'GET', `/api/graph?vault=${encodeURIComponent('project:' + projects.json.activeProjectId)}`);
    assert.equal(projGraph.status, 200);
    assert.ok(projGraph.json.nodes.some((n) => n.slug === 'auth-architecture'));
  } finally {
    await daemon.close();
    if (prevHome === undefined) delete process.env.ONECONTEXT_HOME; else process.env.ONECONTEXT_HOME = prevHome;
    if (prevProj === undefined) delete process.env.ONECONTEXT_PROJECT_DIR; else process.env.ONECONTEXT_PROJECT_DIR = prevProj;
    ctx.cleanup();
  }
});
