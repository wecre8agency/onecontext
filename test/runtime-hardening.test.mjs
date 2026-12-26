import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { filterToolOutput } from '../src/core/firewall.mjs';
import { openIndexDb, indexFreshPage, syncVaultToDb, syncAllVaults, searchPages, buildGraph,
  recordTelemetry, getSavings, getDailySavings, getTelemetrySummary } from '../src/core/index-db.mjs';
import { savePage, listVaultPages } from '../src/core/wiki.mjs';
import { processEvent } from '../src/core/compiler.mjs';
import { recall } from '../src/core/recall.mjs';
import { syncCloud } from '../src/core/cloud-sync.mjs';
import { newSyncKey } from '../src/core/cloud-crypto.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));
function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'oc runtime '));
  const home = path.join(base,'home'), project = path.join(base,'project'), vault = path.join(home,'personal');
  fs.mkdirSync(project);
  const old = { ...process.env };
  Object.assign(process.env, { ONECONTEXT_HOME:home, ONECONTEXT_PROJECT_DIR:project, ONECONTEXT_NO_AUTOSTART:'1',
    ONECONTEXT_PORT:'1', ONECONTEXT_NO_EXTERNAL:'1', ONECONTEXT_BRAIN:'0', ONECONTEXT_METER:'0' });
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k];
    Object.assign(process.env,old);
    fs.rmSync(base,{recursive:true,force:true});
  });
  function run(script,args=[],payload={}) {
    const r = spawnSync(process.execPath,[path.join(root,script),...args], {cwd:project,encoding:'utf8',
      input:typeof payload === 'string' ? payload : JSON.stringify({cwd:project,...payload}), timeout:6000});
    assert.equal(r.status,0,r.stderr || r.error?.message);
    return r.stdout.trim();
  }
  const add = (title,extra={}) => savePage(vault,{type:'knowledge',title,scope:'personal',status:'verified',body:'# '+title,...extra});
  return {base,home,project,vault,run,add};
}

test('firewall retains a late assertion, diff, location and context after 100 passing tests and warnings', t => {
  const {vault} = setup(t);
  const failure = ['invoice rounding','AssertionError: mismatched cents','Expected: 4200','Received: 4199',
    '    at app.mjs:42:5','    at checkout.mjs:7:3'];
  const stdout = [
    ...Array.from({length:100},(_,i) => 'PASS test '+i+'\nwarning: slow setup '+i),
    'info: compiling dependencies\n'.repeat(1200), ...failure, 'trace: waiting for cleanup\n'.repeat(520),
  ].join('\n');
  const r = filterToolOutput({toolName:'Bash',toolResponse:{stdout},vaultDir:vault});
  assert.ok(r.bytesBefore >= 50000 && r.bytesBefore < 56000);
  assert.ok(r.bytesAfter <= r.bytesBefore * 0.1);
  assert.ok(r.updatedToolOutput.stdout.includes(failure.join('\n')));
  assert.match(r.updatedToolOutput.stdout,/\.\.\. \[\d+ lines omitted\]/);
  assert.equal(fs.readFileSync(r.rawPath,'utf8'),stdout);
});

test('representative benchmark fixtures each remove at least 95 percent of bytes', t => {
  const {vault} = setup(t);
  const log = 'PASS test: invoice checkout completed in 2ms\n'.repeat(1000) + 'AssertionError: bad total\nExpected 4\nReceived 3\n    at invoice.js:4:1\n';
  const diff = Array.from({length:535},(_,i) => [
    'diff --git a/routes/'+i+' b/routes/'+i, '--- a/routes/'+i, '+++ b/routes/'+i, '@@ -1 +1 @@',
    '-export const route = "old";','+export const route = "new";','build succeeded',
  ].join('\n')).join('\n');
  const json = JSON.stringify(Array.from({length:355},(_,id) => ({id,name:'Inventory record',description:'product details '.repeat(7)})));
  for (const [name,output] of [['npm',log],['diff',diff],['json',json]]) {
    const r = filterToolOutput({toolName:name === 'json' ? 'inventory' : 'Bash',vaultDir:vault,
      toolResponse:name === 'json' ? [{type:'text',text:output}] : {stdout:output}});
    assert.ok(r.bytesAfter <= r.bytesBefore * 0.05,name);
    if (name === 'diff') assert.match(r.updatedToolOutput.stdout,/@@ -1 \+1 @@/);
  }
});

for (const forceFallback of [false,true]) test('hybrid recall ranks exact, alias, typo and old drafts, fallback='+forceFallback, t => {
  const {add,vault,project} = setup(t);
  const db = openIndexDb(':memory:',{forceFallback});
  t.after(() => db.close());
  const deploy = add('Deploy', {body:'Production rollout. [[pricing]]'});
  const release = add('Release');
  const pricing = add('Pricing');
  const person = add('Shreyash');
  const database = add('Postgres');
  const stale = add('Deploy scratch',{type:'playbook',status:'draft',tags:['auto-captured'],triggers:['deploy']});
  fs.writeFileSync(stale.filePath,fs.readFileSync(stale.filePath,'utf8').replace(/^updated_at:.*$/m,'updated_at: "2020-01-01T00:00:00Z"'));
  const recent = add('Deploy scratch new',{type:'playbook',status:'draft',tags:['auto-captured'],triggers:['deploy']});
  syncVaultToDb(db,vault);
  const find = query => searchPages(db,{query,type:'knowledge'});
  assert.equal(find('deploy')[0].id,deploy.id);
  assert.equal(find('deploy').find(p=>p.id===release.id).weight,0.5);
  assert.equal(find('db')[0].id,database.id);
  for (const [query,p] of [['deploi',deploy],['priocing',pricing],['shareyash ko dikhao',person],['stripe',pricing]]) {
    assert.ok(find(query).some(h => h.id === p.id),query);
  }
  assert.deepEqual(find('qxzlkrrpp'),[]);
  assert.deepEqual(searchPages(db,{query:'deploi',scope:'project',projectId:'another'}),[]);
  const results = recall(db,{query:'deploy',limit:10}).results;
  assert.equal(results[0].id,deploy.id);
  assert.ok(results.findIndex(p=>p.id===recent.id) < results.findIndex(p=>p.id===stale.id));
  assert.ok(results.find(p=>p.id===stale.id).score < results.find(p=>p.id===recent.id).score);
  assert.ok(buildGraph(db).edges.some(e => e.source === deploy.id && e.target === pricing.id));
  assert.ok(syncAllVaults(db,project) >= 6);
});

test('JSON fallback persists incremental indexing, graph, project telemetry and daily savings across processes', t => {
  const {home,add,run} = setup(t);
  const one = add('Login',{body:'Account access. [[checkout]]'}), two = add('Checkout');
  const db = openIndexDb(undefined,{forceFallback:true});
  for (const page of [one,two,one]) indexFreshPage(db,page);
  recordTelemetry(db,{type:'firewall',projectId:'a',bytesIn:4000,bytesOut:40,estTokensSaved:990,detail:{tool:'Shell'}});
  recordTelemetry(db,{type:'context_injected',projectId:'a',bytesOut:24});
  recordTelemetry(db,{type:'context_injected',projectId:'b',bytesOut:12});
  db.close();
  assert.ok(fs.existsSync(path.join(home,'index-fallback.json')));
  process.env.ONECONTEXT_SQLITE_FALLBACK='1';
  const other = openIndexDb();
  t.after(() => other.close());
  assert.equal(searchPages(other,{query:'oauth'})[0].id,one.id);
  assert.equal(buildGraph(other).stats.totalNodes,2);
  assert.equal(getTelemetrySummary(other,'a').totalEvents,2);
  const s = getSavings(other,{projectId:'a'});
  assert.equal(s.net,984);
  assert.equal(s.top[0].tool,'Shell');
  assert.equal(s.daily.at(-1).added,6);
  assert.equal(getDailySavings(other).at(-1).added,9);
  assert.equal(JSON.parse(run('bin/onecontext.mjs',['status','--json'])).telemetry.totalEvents,3);
});

test('capture needs three steps, two of them more than routine, and cannot demote an existing verified workflow', t => {
  const {add} = setup(t);
  const db = openIndexDb(':memory:');
  t.after(() => db.close());
  function compile(sessionId,commands) {
    for (const command of commands) processEvent(db,{type:'trace_step',tool:'Shell',sessionId,scope:'personal',input:command});
    return processEvent(db,{type:'session_complete',scope:'personal',sessionId,title:'Package release'}).pages;
  }
  const junk = ['sed -i s/foo/bar/ file','node /tmp/adhoc.mjs','{"command":"oops','ls -al','cat package.json','echo foo'];
  assert.deepEqual(compile('first',[...junk,'npm test']),[]);
  assert.deepEqual(compile('routine',['npm test','git add -A','git push']),[]);
  const [draft] = compile('second',[...junk,'npm test','npm run build','git push']);
  assert.equal(draft.status,'draft');
  assert.equal(draft.evidence.length,3);
  assert.doesNotMatch(draft.body,/sed -i|\/tmp\/|oops/);
  const verified = add('Package release',{type:'playbook',slug:draft.slug,body:'keep this'});
  assert.deepEqual(compile('third',['npm run lint','pnpm deploy']),[]);
  assert.match(fs.readFileSync(verified.filePath,'utf8'),/keep this/);
});

test('prune defaults to preview and archives only eligible drafts, rebuilding the index', t => {
  const {add,run,vault} = setup(t);
  const draft = {type:'playbook',status:'draft',tags:['auto-captured'],body:'## Steps\n1. npm test\n2. npm run build'};
  const old = add('Old draft',draft), fresh = add('New draft',draft);
  const noisy = add('Scratch',{...draft,body:'1. ls\n2. sed -i x y'});
  const safe = [fresh,add('Approved',{...draft,status:'verified'}),add('Manual',{...draft,tags:[]}),
    add('Previously verified',{...draft,last_verified_at:'2020-01-01T00:00:00Z'})];
  for (const p of [old,...safe.slice(1)]) fs.writeFileSync(p.filePath,fs.readFileSync(p.filePath,'utf8').replace(/^updated_at:.*$/m,'updated_at: "2020-01-01T00:00:00Z"'));
  const prune = (...args) => JSON.parse(run('bin/onecontext.mjs',['prune','--json',...args])).results.map(p=>p.title).sort();
  assert.deepEqual(prune(),['Old draft']);
  assert.ok(fs.existsSync(old.filePath));
  assert.deepEqual(prune('--noisy','--apply'),['Old draft','Scratch']);
  for (const p of [old,noisy]) assert.ok(fs.existsSync(path.join(vault,'archive/playbooks',path.basename(p.filePath))));
  assert.ok(safe.every(p=>fs.existsSync(p.filePath)));
  assert.doesNotMatch(fs.readFileSync(path.join(vault,'wiki/index.md'),'utf8'),/Old draft|Scratch/);
  const db = openIndexDb();
  try { assert.equal(buildGraph(db).stats.playbookCount,4); } finally { db.close(); }
});

test('SessionStart prefix is byte-stable across sessions and shuffled catalog entries, unrelated prompts stay silent', t => {
  const {add,run,vault,project} = setup(t);
  add('Zulu',{triggers:['cat']});
  add('Alpha');
  add('Aardvark',{type:'playbook'});
  add('Unused workflow',{type:'playbook',status:'draft',tags:['auto-captured']});
  savePage(path.join(project,'.onecontext'),{type:'knowledge',title:'Project policy',scope:'project',status:'verified',body:'project'});
  const start = id => JSON.parse(run('src/hooks/session-start.mjs',[],{session_id:id})).hookSpecificOutput.additionalContext;
  const id = 'b36a58e2-8ba1-4da3-b568-87f3cbed61ba';
  const first = start(id);
  const file = path.join(vault,'wiki/index.md');
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').split('\n').reverse().join('\n')+'\nGenerated at '+new Date().toISOString());
  assert.equal(first,start('other-session'));
  assert.ok(!first.includes(id));
  assert.doesNotMatch(first,/Unused workflow|Generated at/);
  assert.match(first,/Personal vault[\s\S]*Alpha[\s\S]*Zulu[\s\S]*Aardvark[\s\S]*Project vault[\s\S]*Project policy/);
  assert.equal(run('src/hooks/user-prompt-submit.mjs',[],{prompt:'catalogue seashells'}),'');
  assert.match(run('src/hooks/user-prompt-submit.mjs',[],{prompt:'cat'}),/Zulu/);
});

test('Cursor adapters allow malformed input, recall local IDs, and enqueue only redacted shell traces', t => {
  const {add,run,home} = setup(t);
  const p = add('Login check',{triggers:['login check']});
  const invoke = (event,payload) => JSON.parse(run('src/hooks/cursor-hook.mjs',['--event',event],payload));
  const before = 'beforeSubmitPrompt', after = 'afterShellExecution';
  assert.deepEqual(invoke(before,'{'),{continue:true});
  assert.deepEqual(invoke(before,{prompt:'login check',conversation_id:'cursor-1'}),{continue:true});
  assert.deepEqual(invoke(after,{conversation_id:'cursor-1',command:'npm test --password hunter2pw',output:'secret output',exit_code:0}),{continue:true});
  const raw = fs.readFileSync(path.join(home,'queue.jsonl'),'utf8');
  assert.doesNotMatch(raw,/hunter2pw|secret output/);
  const trace = JSON.parse(raw.trim());
  assert.equal(trace.type,'trace_step');
  assert.deepEqual(trace.pageIds,[p.id]);
});

test('two-device encrypted sync preserves both edits and holds uploads through retries until the copy is removed', async t => {
  const {base} = setup(t);
  const key = newSyncKey().toString('base64url');
  let seq = 0;
  const objects = new Map();
  const fetchImpl = async (url,opts) => {
    const req = JSON.parse(opts.body);
    if (url.endsWith('/sync/vaults')) return Response.json({vaults:[{kind:'personal',id:'shared',name:req.personal[0].name}]});
    if (url.endsWith('/sync/pull')) return Response.json({cursor:seq,more:false,items:[...objects.values()].filter(i=>i.seq>req.cursor)});
    if (url.endsWith('/sync/push')) {
      for (const item of req.items) objects.set(item.objectId,{...item,seq:++seq});
      return Response.json({ok:true});
    }
    throw new Error('Unexpected sync route');
  };
  function device(name) {
    const home = path.join(base,name);
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home,'cloud.json'),JSON.stringify({syncKey:key}));
    const dir = path.join(home,'personal');
    const sync = async options => {
      process.env.ONECONTEXT_HOME = home;
      return (await syncCloud({fetchImpl,...options})).results[0];
    };
    return {dir,sync,file:path.join(dir,'wiki/knowledge/plan.md')};
  }
  const a = device('a'), b = device('b');
  savePage(a.dir,{type:'knowledge',title:'Plan',scope:'personal',status:'verified',body:'original'});
  assert.equal((await a.sync()).pushed,1);
  assert.equal((await b.sync()).pulled,1);
  fs.appendFileSync(a.file,'edit on A');
  fs.appendFileSync(b.file,'edit on B');
  assert.equal((await a.sync()).pushed,1);
  const remote = fs.readFileSync(a.file,'utf8'), local = fs.readFileSync(b.file,'utf8');
  const result = await b.sync();
  assert.equal(result.conflicts,1);
  assert.equal(result.pushed,0);
  assert.match(result.conflictFiles[0],/^wiki\/knowledge\/plan\.conflict-\d{8}-\d{6}\.md$/);
  const copy = path.join(b.dir,result.conflictFiles[0]);
  assert.equal(fs.readFileSync(copy,'utf8'),remote);
  assert.equal(fs.readFileSync(b.file,'utf8'),local);
  assert.equal(listVaultPages(b.dir).filter(p=>p.type==='knowledge').length,1);
  assert.deepEqual((await b.sync()).conflictFiles,result.conflictFiles);
  assert.equal((await b.sync({pull:false})).pushed,0);
  assert.equal(seq,2);
  assert.equal(objects.size,1);
  await a.sync();
  assert.equal(fs.readFileSync(a.file,'utf8'),remote);
  fs.writeFileSync(b.file,local+' and A');
  fs.unlinkSync(copy);
  assert.equal((await b.sync()).pushed,1);
  assert.equal((await a.sync()).pulled,1);
  assert.equal(fs.readFileSync(a.file,'utf8'),local+' and A');
});
