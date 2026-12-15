import {test,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {getProjectVaultDir} from '../src/core/paths.mjs';
import {ensureVault,savePage} from '../src/core/wiki.mjs';
import {openIndexDb} from '../src/core/index-db.mjs';
import {processEvent,detectTeachingSignal,looksPasted} from '../src/core/compiler.mjs';
import {buildRepoSnapshot,refreshRepoSnapshot,snapshotStale,snapshotHead,snapshotExcerpt,readHead} from '../src/core/repo-snapshot.mjs';
import {isRecallNoise} from '../src/core/recall-filter.mjs';
import {isRecallNoise as hookNoise} from '../src/hooks/hook-runner.mjs';

const envNames=['ONECONTEXT_HOME','ONECONTEXT_PROJECT_DIR'];
let temp,repo,db,oldEnv;
const git=(...a)=>execFileSync('git',a,{cwd:repo,stdio:'ignore',env:{...process.env,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@t.test',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@t.test'}});
const commit=msg=>{git('add','-A');git('commit','-qm',msg);};

beforeEach(()=>{
  oldEnv=envNames.map(k=>process.env[k]);
  temp=fs.mkdtempSync(path.join(os.tmpdir(),'onecontext-snap-'));
  process.env.ONECONTEXT_HOME=path.join(temp,'home');
  repo=process.env.ONECONTEXT_PROJECT_DIR=path.join(temp,'repo');
  fs.mkdirSync(path.join(repo,'src','api'),{recursive:true});
  fs.writeFileSync(path.join(repo,'package.json'),JSON.stringify({name:'demo-app',version:'1.2.3',description:'A demo service',scripts:{test:'node --test',dev:'node src/index.js'},dependencies:{express:'^4'}}));
  fs.writeFileSync(path.join(repo,'README.md'),'# Demo\n\nDemo app that serves widgets over HTTP.\n\n## Setup\n\nRun it.\n\n## Deploy\n\nShip it.\n');
  fs.writeFileSync(path.join(repo,'src','index.js'),'console.log(1)\n');
  git('init','-q','-b','main');commit('first commit');
  ensureVault(getProjectVaultDir(repo),{scope:'project',projectId:'demo'});
  db=openIndexDb();
});
afterEach(()=>{
  db.close();
  for (let i=0;i<envNames.length;i++) {if (oldEnv[i]===undefined) delete process.env[envNames[i]];else process.env[envNames[i]]=oldEnv[i];}
  fs.rmSync(temp,{recursive:true,force:true});
});

test('snapshot is built from the repo: manifest, README, layout and commits',()=>{
  const {markdown,head}=buildRepoSnapshot(repo);
  assert.equal(head,readHead(repo));
  assert.match(head,/^[0-9a-f]{40}$/);
  for (const s of ['demo-app','v1.2.3','A demo service','npm run test','express','Demo app that serves widgets','- Setup','- Deploy','`src/`','first commit','Branch:** `main`']) assert.ok(markdown.includes(s),s);
});

test('snapshot page refreshes only when git HEAD moves',()=>{
  assert.equal(snapshotStale(repo),true);
  const first=refreshRepoSnapshot(repo);
  assert.equal(first.refreshed,true);
  assert.equal(first.page.status,'verified');
  assert.equal(snapshotHead(repo),readHead(repo));
  assert.equal(snapshotStale(repo),false);
  assert.equal(refreshRepoSnapshot(repo).skipped,'fresh');
  fs.writeFileSync(path.join(repo,'src','api','users.js'),'export {}\n');commit('add users api');
  assert.equal(snapshotStale(repo),true);
  const second=refreshRepoSnapshot(repo);
  assert.equal(second.refreshed,true);
  assert.ok(snapshotExcerpt(repo).includes('add users api'));
  assert.ok(!snapshotExcerpt(repo).includes('onecontext:repo-head'));
});

test('repo_refresh and session_complete events rebuild the snapshot in the daemon compiler',()=>{
  processEvent(db,{type:'repo_refresh',scope:'project',projectDir:repo});
  assert.equal(snapshotHead(repo),readHead(repo));
  fs.writeFileSync(path.join(repo,'NOTES.md'),'x\n');commit('second commit');
  processEvent(db,{type:'session_complete',sessionId:'s1',projectDir:repo});
  assert.equal(snapshotHead(repo),readHead(repo));
  assert.ok(snapshotExcerpt(repo,5000).includes('second commit'));
});

test('auto-captured session workflows are drafts and never recalled',()=>{
  for (let i=0;i<3;i++) processEvent(db,{type:'trace_step',sessionId:'abc12345-0000-4000-8000-000000000000',projectDir:repo,tool:'Bash',input:{command:'npm test '+i}});
  const out=processEvent(db,{type:'session_complete',sessionId:'abc12345-0000-4000-8000-000000000000',projectDir:repo});
  const wf=out.pages.find(p=>p.type==='playbook');
  assert.equal(wf.status,'draft');
  assert.ok(wf.tags.includes('auto-captured'));
  assert.equal(isRecallNoise(wf),true);
  assert.equal(hookNoise(wf),true);
});

test('pasted agent/system text is not saved as a teaching; real teachings still are',()=>{
  const pasted='<cross-session-message from="uds:/tmp/x.sock">Always keep the build green, never publish 0.4.1</cross-session-message>';
  assert.equal(looksPasted(pasted),true);
  assert.equal(detectTeachingSignal(pasted).isTeaching,false);
  assert.equal(detectTeachingSignal('[Orca rules update: always use the CLI]').isTeaching,false);
  const r=processEvent(db,{type:'user_teaching',scope:'personal',prompt:pasted});
  assert.equal(r.pages.length,0);
  assert.equal(detectTeachingSignal('From now on, always run npm test before committing').isTeaching,true);
});

test('recall filter keeps real pages and drops junk titles',()=>{
  const ok={title:'Find your Gmail verification message',slug:'gmail-otp-fetch',tags:[],status:'verified'};
  const junk=[{title:'<cross-session-message from=x',slug:'cross-session-message-from-x'},{title:'[Orca: your other chats',slug:'orca-your-other-chats'},
    {title:'Session workflow 1',slug:'session-workflow-fc02e384-e940-43af-b9a5-8515ae414e68',status:'verified'},{title:'x',slug:'x',tags:['auto-captured']}];
  for (const f of [isRecallNoise,hookNoise]) {
    assert.equal(f(ok),false);
    for (const j of junk) assert.equal(f(j),true,j.title);
  }
  const snap=refreshRepoSnapshot(repo).page;
  assert.equal(isRecallNoise(snap),false);
});

test('skill export skips junk playbooks and removes copies an older version exported',async()=>{
  const {exportPlaybooksToClaudeSkills}=await import('../src/core/wiki.mjs');
  const vault=getProjectVaultDir(repo), skills=path.join(temp,'skills');
  savePage(vault,{scope:'project',projectId:'demo',type:'playbook',slug:'deploy-flow',title:'Deploy flow',status:'verified',body:'# Deploy flow\n\n1. ship'});
  savePage(vault,{scope:'project',projectId:'demo',type:'playbook',slug:'session-workflow-abc12345-0000-4000-8000-000000000000',title:'Session workflow x',status:'verified',body:'# x'});
  const stale=path.join(skills,'onecontext-session-workflow-abc12345-0000-4000-8000-000000000000');
  fs.mkdirSync(stale,{recursive:true});fs.writeFileSync(path.join(stale,'SKILL.md'),'old');
  const {exported}=exportPlaybooksToClaudeSkills(vault,skills);
  assert.ok(exported.some(f=>f.includes('onecontext-deploy-flow')));
  assert.ok(!exported.some(f=>f.includes('session-workflow')));
  assert.equal(fs.existsSync(stale),false);
});

test('any git repo gets project memory on first use, kept out of git status',async()=>{
  const {ensureRepoMemory,findGitRoot}=await import('../src/core/repo-snapshot.mjs');
  const fresh=path.join(temp,'fresh');fs.mkdirSync(path.join(fresh,'pkg','lib'),{recursive:true});
  fs.writeFileSync(path.join(fresh,'package.json'),JSON.stringify({name:'fresh-app',scripts:{start:'node .'}}));
  execFileSync('git',['init','-q'],{cwd:fresh});
  assert.equal(ensureRepoMemory(path.join(fresh,'pkg','lib')),fresh,'walks up from a subfolder to the repo root');
  assert.ok(fs.existsSync(path.join(fresh,'.onecontext','wiki','knowledge','project-snapshot.md')));
  assert.match(fs.readFileSync(path.join(fresh,'.git','info','exclude'),'utf8'),/^\.onecontext\/$/m);
  assert.equal(execFileSync('git',['status','--porcelain'],{cwd:fresh,encoding:'utf8'}).includes('.onecontext'),false);
  ensureRepoMemory(fresh);
  assert.equal(fs.readFileSync(path.join(fresh,'.git','info','exclude'),'utf8').match(/\.onecontext\//g).length,1,'exclude added once');
  const plain=path.join(temp,'plain');fs.mkdirSync(plain);
  assert.equal(ensureRepoMemory(plain),null,'non-git folders are left alone');
  assert.equal(fs.existsSync(path.join(plain,'.onecontext')),false);
  const oldHome=process.env.HOME;process.env.HOME=fresh;
  try {assert.equal(findGitRoot(path.join(fresh,'pkg')),null,'home folder is never a project');} finally {process.env.HOME=oldHome;}
  process.env.ONECONTEXT_AUTO_PROJECT='0';
  try {assert.equal(ensureRepoMemory(fresh),null);} finally {delete process.env.ONECONTEXT_AUTO_PROJECT;}
});

test('MCP-only CLIs (Cursor, Codex, OpenCode...) create and refresh repo memory through the MCP server',async()=>{
  const {spawn}=await import('node:child_process');
  const fresh=path.join(temp,'mcp-repo');fs.mkdirSync(fresh);
  fs.writeFileSync(path.join(fresh,'README.md'),'# Mcp repo\n\nServes things.\n');
  execFileSync('git',['init','-q'],{cwd:fresh});
  const env={...process.env};delete env.ONECONTEXT_PROJECT_DIR;
  const child=spawn(process.execPath,[path.resolve('bin/onecontext.mjs'),'mcp'],{cwd:fresh,env,stdio:['pipe','pipe','ignore']});
  let out='';child.stdout.on('data',d=>{out+=d;});
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'t',version:'1'}}})+'\n');
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'onecontext_recall',arguments:{query:'what is this repo project structure'}}})+'\n');
  const deadline=Date.now()+15000;
  while (!out.includes('"id":2') && Date.now()<deadline) await new Promise(r=>setTimeout(r,50));
  child.kill();
  assert.ok(fs.existsSync(path.join(fresh,'.onecontext','wiki','knowledge','project-snapshot.md')));
  assert.match(out,/Project snapshot/);
});

test('daemon sweep refreshes registered repos whose HEAD moved',async()=>{
  const {refreshRegisteredRepos}=await import('../src/core/repo-snapshot.mjs');
  refreshRepoSnapshot(repo);
  assert.equal(refreshRegisteredRepos([{rootPath:repo}]).length,0,'fresh snapshot is left alone');
  fs.writeFileSync(path.join(repo,'x.txt'),'1');commit('commit from another tool');
  const r=refreshRegisteredRepos([{rootPath:repo},{rootPath:path.join(temp,'gone')}]);
  assert.equal(r.length,1);
  assert.ok(snapshotExcerpt(repo,5000).includes('commit from another tool'));
});

test('saving stays lean: no raw file per tool call, compact traces, duplicate teachings skipped',()=>{
  const traces=path.join(getProjectVaultDir(repo),'raw','traces');
  const count=()=>fs.existsSync(traces)?fs.readdirSync(traces).length:0;
  processEvent(db,{type:'trace_step',scope:'project',projectDir:repo,sessionId:'s9',tool:'Read',input:{file_path:'/x'}});
  processEvent(db,{type:'trace_step',scope:'project',projectDir:repo,sessionId:'s9',tool:'Bash',input:{command:'npm test'},ok:false});
  assert.equal(count(),0,'reads and failed steps leave no raw file');
  processEvent(db,{type:'trace_step',scope:'project',projectDir:repo,sessionId:'s9',tool:'Bash',input:{command:'npm test'},tool_response:'x'.repeat(50000),pageIds:Array(50).fill('p')});
  assert.equal(count(),1);
  const raw=fs.readFileSync(path.join(traces,fs.readdirSync(traces)[0]),'utf8');
  assert.ok(raw.length<2000,'tool output and injected page lists are not stored');
  const t={type:'user_teaching',scope:'project',projectDir:repo,title:'Release flow',prompt:'Always run npm test before publishing'};
  assert.equal(processEvent(db,{...t,id:'t1'}).pages.length,1);
  assert.equal(processEvent(db,{...t,id:'t2'}).pages.length,0,'same rule again is not re-saved');
  const corrections=fs.readdirSync(path.join(getProjectVaultDir(repo),'raw','corrections')).length;
  assert.equal(corrections,1);
});

test('pruneRaw drops old uncited raw evidence and keeps cited files',async()=>{
  const {pruneRaw}=await import('../src/core/wiki.mjs');
  const vault=getProjectVaultDir(repo), dir=path.join(vault,'raw','traces');fs.mkdirSync(dir,{recursive:true});
  for (let i=0;i<5;i++) fs.writeFileSync(path.join(dir,`event-${i}.json`),'{}');
  const old=Date.now()/1000-30*86400;
  for (const i of [0,1,2]) fs.utimesSync(path.join(dir,`event-${i}.json`),old,old);
  savePage(vault,{scope:'project',projectId:'demo',type:'knowledge',slug:'cites',title:'Cites',status:'verified',body:'# c',evidence:[path.join('raw','traces','event-0.json')]});
  assert.equal(pruneRaw(vault).removed,2);
  assert.deepEqual(fs.readdirSync(dir).sort(),['event-0.json','event-3.json','event-4.json']);
  assert.equal(pruneRaw(vault,{maxFiles:1}).removed,1,'cap on file count, cited files exempt');
});

test('MCP teach merges into the existing page and skips saves with nothing new',async()=>{
  const {spawn}=await import('node:child_process');
  const env={...process.env,ONECONTEXT_PROJECT_DIR:repo};
  const child=spawn(process.execPath,[path.resolve('bin/onecontext.mjs'),'mcp'],{cwd:repo,env,stdio:['pipe','pipe','ignore']});
  let out='';child.stdout.on('data',d=>{out+=d;});
  const send=(id,args)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'onecontext_teach',arguments:{scope:'project',...args}}})+'\n');
  const wait=async id=>{const end=Date.now()+15000;while(!out.includes(`"id":${id}`)&&Date.now()<end) await new Promise(r=>setTimeout(r,30));};
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:0,method:'initialize',params:{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'t',version:'1'}}})+'\n');
  send(1,{title:'Deploy the app to production',steps:['npm run build','npm run deploy'],body:'Use the prod profile. '+'x'.repeat(5000)});await wait(1);
  send(2,{title:'Deploy app to production',steps:['npm run build','check the health URL']});await wait(2);
  send(3,{title:'Deploy app to production',steps:['npm run build']});await wait(3);
  child.kill();
  const pages=fs.readdirSync(path.join(getProjectVaultDir(repo),'wiki','playbooks')).filter(f=>f.startsWith('deploy'));
  assert.equal(pages.length,1,'near-duplicate title merged, not a second page');
  const body=fs.readFileSync(path.join(getProjectVaultDir(repo),'wiki','playbooks',pages[0]),'utf8');
  assert.equal(body.match(/npm run build/g).length,1);
  assert.match(body,/check the health URL/);
  assert.ok(body.length<2600,'body is capped');
  assert.match(out,/unchanged/);
});

test('session workflows are named after the session, keep only real actions, and merge by name',()=>{
  const sid='11111111-2222-4333-8444-555555555555';
  const run=(cmd,extra={})=>processEvent(db,{type:'trace_step',scope:'project',projectDir:repo,sessionId:sid,tool:'Bash',input:{command:cmd},...extra});
  for (const c of ['ls -la','cat package.json','git status','grep -rn foo src','node -e "1"','curl -s localhost:3000/api']) run(c);
  assert.equal(processEvent(db,{type:'session_complete',sessionId:sid,projectDir:repo,sessionTitle:'Fix login redirect'}).pages.filter(p=>p.type==='playbook').length,0,'look-around only: nothing saved');
  for (const c of ['cd /x && npm test > /tmp/out 2>&1; tail -5 /tmp/out','npm run build','npm test','git add -A && git commit -m fix && git push origin main','ls']) run(c);
  const out=processEvent(db,{type:'session_complete',sessionId:sid,projectDir:repo,sessionTitle:'Fix login redirect',topic:'the login page redirects to a 404 after sign in'});
  const wf=out.pages.find(p=>p.type==='playbook');
  assert.equal(wf.title,'Fix login redirect');
  assert.equal(wf.slug,'workflow-fix-login-redirect');
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(wf.slug+wf.title),'no session id in the name');
  assert.match(wf.body,/\*\*Goal:\*\* the login page redirects to a 404 after sign in/);
  assert.match(wf.body,/in `repo`/);
  assert.equal((wf.body.match(/^\d+\. /gm)||[]).length,3,'npm test, npm run build, git commit+push (deduped, no ls/cat/tail)');
  assert.ok(!/tmp\/out|ls|tail/.test(wf.body.split('## Steps')[1].split('##')[0]));
  assert.deepEqual(wf.domains,[],'github/git hosts from shell commands are not domains');
  // same session name later: merged into the same page, only new steps added
  const sid2='99999999-2222-4333-8444-555555555555';
  for (const c of ['npm test','npm run lint -- --fix','npm run e2e','npm run build']) processEvent(db,{type:'trace_step',scope:'project',projectDir:repo,sessionId:sid2,tool:'Bash',input:{command:c}});
  const again=processEvent(db,{type:'session_complete',sessionId:sid2,projectDir:repo,sessionTitle:'Fix login redirect'}).pages.find(p=>p.type==='playbook');
  assert.equal(again.slug,wf.slug);
  assert.equal((again.body.match(/^\d+\. /gm)||[]).length,5);
  const files=fs.readdirSync(path.join(getProjectVaultDir(repo),'wiki','playbooks')).filter(f=>f.startsWith('workflow-'));
  assert.equal(files.length,1);
  // browser steps do carry their domain
  const sid3='77777777-2222-4333-8444-555555555555';
  for (const u of ['https://app.example.test/login','https://app.example.test/settings','https://app.example.test/billing']) processEvent(db,{type:'trace_step',scope:'project',projectDir:repo,sessionId:sid3,tool:'browser_navigate',input:{url:u}});
  const web=processEvent(db,{type:'session_complete',sessionId:sid3,projectDir:repo,topic:'check the billing page after login'}).pages.find(p=>p.type==='playbook');
  assert.equal(web.title,'check the billing page after login');
  assert.deepEqual(web.domains,['app.example.test']);
});

test('compaction notes keep only real decisions and are named after the session',()=>{
  assert.equal(processEvent(db,{type:'post_compact',scope:'project',projectDir:repo,sessionId:'s-c',sessionTitle:'Payments',compact_summary:'Ran tests. Looked at files. Fixed a typo.'}).pages.length,0);
  const p=processEvent(db,{type:'post_compact',scope:'project',projectDir:repo,sessionId:'s-c',sessionTitle:'Payments',compact_summary:'We decided to store invoices in Postgres because SQLite locks under load. Fixed a typo.'}).pages[0];
  assert.equal(p.title,'Decisions: Payments');
  assert.match(p.body,/store invoices in Postgres/);
  assert.ok(!/typo/.test(p.body));
  assert.equal(processEvent(db,{type:'post_compact',scope:'project',projectDir:repo,sessionId:'s-c',sessionTitle:'Payments',compact_summary:'We decided to store invoices in Postgres because SQLite locks under load.'}).pages.length,0,'same decision is not saved twice');
});

test('old junk pages are archived out of the wiki, not deleted',async()=>{
  const {archiveJunkPages}=await import('../src/core/wiki.mjs');
  const vault=getProjectVaultDir(repo), meta={scope:'project',projectId:'demo'};
  savePage(vault,{...meta,type:'playbook',slug:'session-workflow-fc02e384-e940-43af-b9a5-8515ae414e68',title:'Session workflow fc02e384',status:'verified',body:'# x'});
  savePage(vault,{...meta,type:'playbook',slug:'cross-session-message-from-x',title:'<cross-session-message from=x',status:'verified',body:'# y'});
  savePage(vault,{...meta,type:'playbook',slug:'deploy',title:'Deploy',status:'verified',body:'# Deploy'});
  assert.deepEqual(archiveJunkPages(vault).length,2);
  const left=fs.readdirSync(path.join(vault,'wiki','playbooks'));
  assert.deepEqual(left,['deploy.md']);
  assert.ok(fs.existsSync(path.join(vault,'archive','playbooks','session-workflow-fc02e384-e940-43af-b9a5-8515ae414e68.md')));
  assert.ok(!fs.readFileSync(path.join(vault,'wiki','index.md'),'utf8').includes('session-workflow'));
  assert.equal(archiveJunkPages(vault).length,0);
});

test('hooks read the session name from the transcript and a topic from the first real prompt',async()=>{
  const {sessionTitle,topicFrom}=await import('../src/hooks/hook-runner.mjs');
  const t=path.join(temp,'t.jsonl');
  fs.writeFileSync(t,['{"type":"user","message":"hi"}','{"type":"ai-title","aiTitle":"Fix login redirect","sessionId":"x"}','{"type":"assistant"}'].join('\n'));
  assert.equal(sessionTitle(t),'Fix login redirect');
  fs.appendFileSync(t,'\n{"type":"custom-title","customTitle":"Login bug","sessionId":"x"}\n{"type":"ai-title","aiTitle":"Something else","sessionId":"x"}\n');
  assert.equal(sessionTitle(t),'Login bug','a title the user set wins');
  assert.equal(sessionTitle(path.join(temp,'missing.jsonl')),'');
  assert.equal(topicFrom('Fix the redirect after login in /src/auth/cb.ts please. Also run tests.'),'Fix the redirect after login in please');
  assert.equal(topicFrom('<cross-session-message from="x">always do y</cross-session-message>'),'');
  assert.equal(topicFrom('ok'),'');
});

test('knowledge is saved INTO the topic tree at the right depth, not appended as new index entries',async()=>{
  const {saveToTopic}=await import('../src/core/topics.mjs');
  const {recall}=await import('../src/core/recall.mjs');
  const {syncAllVaults}=await import('../src/core/index-db.mjs');
  const vault=getProjectVaultDir(repo), meta={scope:'project',projectId:'demo'};
  const kfiles=()=>fs.readdirSync(path.join(vault,'wiki','knowledge')).sort();
  savePage(vault,{...meta,type:'knowledge',slug:'architecture',title:'Architecture',status:'verified',body:'# Architecture\n\n## Overview\n\nA web app with a backend and a frontend.\n'});
  savePage(vault,{...meta,type:'knowledge',slug:'backend',title:'Backend',parent:'architecture',status:'verified',body:'# Backend\n\nPart of [[architecture]].\n\n## API\n\n- REST over Fastify.\n\n## Database\n\n- Postgres 16.\n'});
  savePage(vault,{...meta,type:'knowledge',slug:'frontend',title:'Frontend',parent:'architecture',status:'verified',body:'# Frontend\n\nPart of [[architecture]].\n\n## Components\n\n- React.\n'});
  const before=kfiles();

  // 1) a backend API fact updates Backend, inside its API section; no new page
  let r=saveToTopic(vault,meta,{lines:['The backend API validates every request with JSON schema']});
  assert.equal(r.action,'updated');assert.equal(r.page.slug,'backend');assert.equal(r.path,'Architecture › Backend');
  const backend=()=>fs.readFileSync(path.join(vault,'wiki','knowledge','backend.md'),'utf8');
  assert.match(backend(),/## API\n\n- REST over Fastify\.\n- The backend API validates every request with JSON schema\n\n## Database/);
  assert.deepEqual(kfiles(),before);
  // 2) same fact again: nothing written
  assert.equal(saveToTopic(vault,meta,{lines:['The backend API validates every request with JSON schema']}).action,'unchanged');
  // 3) a distinct, substantial subject under Backend becomes a subtopic page linked from Backend
  r=saveToTopic(vault,meta,{title:'Backend caching',lines:['Redis caches backend API responses for 60 seconds','Cache keys include the user id']});
  assert.equal(r.action,'subtopic');assert.equal(r.page.frontmatter.parent,'backend');assert.equal(r.path,'Architecture › Backend › Backend caching');
  assert.match(backend(),/## Subtopics\n\n- \[\[backend-caching\|Backend caching\]\]/);
  // 4) frontend facts go to Frontend, not Backend
  assert.equal(saveToTopic(vault,meta,{lines:['Frontend components use React server components']}).page.slug,'frontend');
  // 5) nothing fits: a new top-level topic
  r=saveToTopic(vault,meta,{title:'Office network',lines:['The office wifi password rotates monthly']});
  assert.equal(r.action,'created');assert.equal(r.page.frontmatter.parent,undefined);
  // 6) the index is a tree
  const index=fs.readFileSync(path.join(vault,'wiki','index.md'),'utf8');
  assert.match(index,/^- \[\[architecture\|Architecture\]\][^\n]*\n  - \[\[backend\|Backend\]\][^\n]*\n    - \[\[backend-caching/m);
  // 7) compaction decisions and taught rules land in the topic they are about
  processEvent(db,{type:'post_compact',scope:'project',projectDir:repo,sessionId:'s-t',compact_summary:'We decided to store user sessions in the backend Postgres database because it is already backed up.'});
  assert.match(backend(),/## Database\n\n- Postgres 16\.\n- We decided to store user sessions in the backend Postgres database because it is already backed up\. _\(auto, \d{4}-\d\d-\d\d\)_/);
  processEvent(db,{type:'user_teaching',scope:'project',projectDir:repo,prompt:'Always run the backend database migrations before deploying the API'});
  assert.match(backend(),/Always run the backend database migrations before deploying the API/);
  assert.ok(!fs.readdirSync(path.join(vault,'wiki','playbooks')).some(f=>f.startsWith('always')),'no page per taught sentence');
  // 8) recall walks the graph: direct match + parent topic + subtopic, each saying how it was reached
  syncAllVaults(db,repo);
  const res=recall(db,{query:'redis cache keys',depth:2,limit:1});
  assert.equal(res.results[0].title,'Backend caching');
  assert.equal(res.results[0].path,'Architecture › Backend › Backend caching');
  const rel=Object.fromEntries(res.related.map(x=>[x.title,x]));
  assert.equal(rel.Backend.relation,'part of');assert.equal(rel.Backend.hop,1);
  assert.equal(rel.Architecture.hop,2);
  assert.equal(recall(db,{query:'redis cache keys',depth:0}).related.length,0);
});
