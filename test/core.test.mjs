import {test,beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {getOneContextHome,getPersonalVaultDir,getProjectVaultDir,getProjectId,registerProject,listProjects} from '../src/core/paths.mjs';
import {redactText,redactObject} from '../src/core/redactor.mjs';
import {slugify,serializeMarkdownPage,parseMarkdownPage,extractWikilinks} from '../src/core/markdown.mjs';
import {ensureVault,seedStarterExamples,savePage,deletePage,readPageByPath,writeRawArtifact,getCompactIndex,listVaultPages,exportPlaybooksToClaudeSkills} from '../src/core/wiki.mjs';
import {openIndexDb,syncVaultToDb,syncAllVaults,searchPages,buildGraph,getTelemetrySummary} from '../src/core/index-db.mjs';
import {filterToolOutput} from '../src/core/firewall.mjs';
import {detectTeachingSignal,processEvent,runLint} from '../src/core/compiler.mjs';
import {enqueueEvent,drainQueue} from '../src/daemon/queue.mjs';
import {startDaemonServer} from '../src/daemon/server.mjs';

const envNames=['ONECONTEXT_HOME','ONECONTEXT_PROJECT_DIR'];
let temp,home,project,personal,db,oldEnv;
const personalMeta={scope:'personal',projectId:null};
const add=(slug,body,extra={})=>savePage(personal,{...personalMeta,slug,title:slug,body,...extra});
beforeEach(()=>{
  oldEnv=envNames.map(k=>process.env[k]);
  temp=fs.mkdtempSync(path.join(os.tmpdir(),'onecontext-core-'));
  home=process.env.ONECONTEXT_HOME=path.join(temp,'home');
  project=process.env.ONECONTEXT_PROJECT_DIR=path.join(temp,'repo');
  fs.mkdirSync(project);personal=getPersonalVaultDir();db=openIndexDb();
});
afterEach(()=>{
  db.close();
  for (let i=0;i<envNames.length;i++) {
    if (oldEnv[i]===undefined) delete process.env[envNames[i]];else process.env[envNames[i]]=oldEnv[i];
  }
  fs.rmSync(temp,{recursive:true,force:true});
});
test('redaction scrubs secrets and preserves ordinary numeric context',()=>{
  const privateKey='-----BEGIN RSA PRIVATE KEY-----\nexample-data\n-----END RSA PRIVATE KEY-----';
  const secrets=['123456','765432','sk-ant-exampleABC123','ghp_abcdefghij','AKIA'+'A'.repeat(16),'xoxb-abcdefghijk','eyJheader.payload.signature','secretvalue','session=abc','abcdef','topsecret',privateKey];
  const text=['OTP: '+secrets[0],secrets[1]+' is your verification code',...secrets.slice(2,7),'password="secretvalue"','Set-Cookie: session=abc','Bearer abcdef','https://example.test/?access_token=topsecret',privateKey].join('\n');
  const safe=redactText(text);
  for (const value of secrets) assert.ok(!safe.text.includes(value),value);
  assert.equal(safe.redactedCount,secrets.length);
  assert.equal(redactText(safe.text).redactedCount,0);
  const normal='Step 4 on port 41973. See line 4390 on 2026-12-13. Verify port 8080 and code changes at line 3456.';
  assert.equal(redactText(normal).text,normal);
  const source={nested:[{otp:123456,password:'short',note:'code is 993311'}]};
  const clean=redactObject(source);
  assert.equal(clean.redactedCount,3);assert.equal(source.nested[0].otp,123456);
  assert.ok(!JSON.stringify(clean.value).includes('993311'));
});
test('markdown round-trips fields, aliases and fenced code',()=>{
  const fm={title:'A: "quoted" title # tag',domains:['example.test'],anchors:['src/a.js:symbol'],anchorCommits:{'src/a.js:symbol':'abc'},projectId:null};
  const fenced=String.fromCharCode(96).repeat(3);
  const body=['[[Case Sensitive|alias]]',fenced+'md','[[skip]]',fenced,'~~~','[[also skip]]','~~~','[[end]]'].join('\n');
  const parsed=parseMarkdownPage(serializeMarkdownPage(fm,body));
  assert.deepEqual(parsed.frontmatter,fm);assert.deepEqual(parsed.wikilinks,[{target:'Case Sensitive',alias:'alias'},{target:'end',alias:null}]);
  assert.deepEqual(extractWikilinks('before [[Target]] after'),[{target:'Target',alias:null}]);
  assert.equal(slugify('  Café / Notes!'),'cafe-notes');
});
test('isolated vault creation, seeded tracks, immutable raw, CRUD, bounded catalog and skill export',()=>{
  assert.equal(getOneContextHome(),home);assert.equal(getProjectVaultDir(),path.join(project,'.onecontext'));
  assert.match(getProjectId(),/^repo-[0-9a-f]{6}$/);
  assert.equal(registerProject().id,registerProject(project).id);assert.equal(listProjects().length,1);
  for (const [vault,meta] of [[personal,personalMeta],[getProjectVaultDir(),{scope:'project',projectId:getProjectId()}]]) {
    ensureVault(vault,meta);
    assert.equal(seedStarterExamples(vault,meta).length,3);
    assert.deepEqual(seedStarterExamples(vault,meta),[]);
    const pages=listVaultPages(vault,{...meta,includeRaw:true});
    assert.equal(pages.length,5);assert.ok(pages.some(p=>p.type==='raw'));
  }
  assert.match(fs.readFileSync(path.join(getProjectVaultDir(),'.gitignore'),'utf8'),/^raw\//m);
  const page=add('case','OTP 444411',{title:'A new note',status:'verified'});
  assert.equal(page.body,'OTP [REDACTED]\n');assert.deepEqual(page,readPageByPath(page.filePath,{vaultDir:personal}));
  assert.match(getCompactIndex(personal),/A new note/);assert.ok(getCompactIndex(personal,24).length<=24);
  const updated=add('case','changed');assert.equal(updated.title,'case');
  const raw=writeRawArtifact(personal,'runs','case.log','Bearer bearerValue');
  assert.equal(raw.redactedCount,1);assert.ok(!fs.readFileSync(raw.absPath,'utf8').includes('bearerValue'));
  assert.throws(()=>writeRawArtifact(personal,'runs','case.log','again'),{code:'EEXIST'});
  assert.throws(()=>writeRawArtifact(personal,'runs','../outside',''));
  assert.throws(()=>deletePage(raw.absPath,personal));
  deletePage(page.filePath,personal);assert.ok(!getCompactIndex(personal).includes('[[case|'));
  const log=fs.readFileSync(path.join(personal,'wiki/log.md'),'utf8');assert.match(log,/create \| A new note/);assert.match(log,/delete \| case/);
  add('unverified','draft',{type:'playbook'});
  const {exported}=exportPlaybooksToClaudeSkills(personal,path.join(temp,'skills'));assert.equal(exported.length,2);
  assert.match(parseMarkdownPage(fs.readFileSync(exported[0],'utf8')).frontmatter.name,/^onecontext-/);
});
test('SQLite FTS, domain and trigger boosts, scoped updates and deletions',()=>{
  const first=add('exact','Read the guide',{triggers:['matching trigger'],domains:['example.test'],tools:['Bash']});
  add('other','matching trigger, matching trigger');
  syncAllVaults(db);
  for (const options of [{query:'matching trigger'},{query:'guide',domain:'example.test'},{domain:'example.test'},{tool:'Bash'}]) {
    const [hit]=searchPages(db,options);assert.equal(hit.id,first.id);assert.ok(hit.score>0);assert.ok(hit.snippet);
  }
  assert.deepEqual(searchPages(db,{query:'matching',scope:'project'}),[]);
  assert.doesNotThrow(()=>searchPages(db,{query:'" NEAR(*) OR - «'}));
  deletePage(first.filePath,personal);syncVaultToDb(db,personal,personalMeta);assert.deepEqual(searchPages(db,{domain:'example.test'}),[]);
});
test('graph resolves case and aliases, evidence, domains, ghosts, filters and undirected BFS',()=>{
  const a=add('alpha','[[Beta Page|B]] [[No Such Page]]',{domains:['a.test']});
  const raw=writeRawArtifact(personal,'runs','g.log','observed');
  const b=add('beta','[[GAMMA]]',{title:'Beta Page',domains:['a.test'],evidence:[raw.relPath]});
  const c=add('gamma','[[delta]]'),d=add('delta','');
  const projectPage=savePage(getProjectVaultDir(),{scope:'project',projectId:getProjectId(),title:'Gamma',body:'elsewhere',type:'playbook',status:'stale'});
  syncAllVaults(db,project);
  const graph=buildGraph(db,{vault:'personal'}), ghost=graph.nodes.find(n=>n.unresolved);
  assert.equal(ghost.title,'No Such Page');assert.ok(graph.backlinks[b.id].includes(a.id));
  assert.ok(graph.edges.some(e=>e.kind==='domain' && e.source===a.id && e.target===b.id));
  assert.ok(graph.edges.some(e=>e.kind==='evidence' && e.source===b.id && e.target.includes(raw.relPath)));
  assert.ok(graph.outlinks[b.id].includes(c.id));
  const hop=(depth)=>buildGraph(db,{vault:'personal',focusId:ghost.id,depth}).nodes.map(n=>n.id);
  assert.deepEqual(new Set(hop(1)),new Set([ghost.id,a.id]));assert.ok(hop(2).includes(b.id));assert.ok(!hop(2).includes(d.id));
  assert.deepEqual(buildGraph(db,{type:'playbook',status:'stale',vault:'project:'+getProjectId()}).nodes.map(n=>n.id),[projectPage.id]);
});
test('graph enrichment: truthful labels, direction, domains, project names, excerpts; nothing fabricated',()=>{
  const a=add('alpha','# alpha\n\nSee [[Beta Page|B]] and [[No Such Page]] for **details**.',{domains:['a.test','shared.test']});
  const raw=writeRawArtifact(personal,'runs','g.log','observed');
  const b=add('beta','[[GAMMA]]',{title:'Beta Page',type:'playbook',domains:['shared.test','a.test'],evidence:[raw.relPath]});
  const c=add('gamma','[[delta]]',{type:'playbook'}),d=add('delta','x'.repeat(400));
  const pp=savePage(getProjectVaultDir(),{scope:'project',projectId:getProjectId(),title:'Proj note',body:'proj',anchors:['module.js:run','lib.js']});
  syncAllVaults(db,project);
  const g=buildGraph(db,{vault:'all'}),byId=new Map(g.nodes.map(n=>[n.id,n]));
  const pageIds=new Set(db.prepare('SELECT id FROM pages').all().map(r=>r.id));
  // No fabricated nodes: every node is a stored page or a ghost derived from a stored wikilink / evidence path.
  for (const n of g.nodes) {
    if (n.unresolved) {assert.match(n.id,/:unresolved:/);assert.ok(['unresolved','raw'].includes(n.type));assert.equal(n.excerpt,'');assert.equal(n.anchorsCount,0);}
    else assert.ok(pageIds.has(n.id),n.id);
    assert.ok(!['project','folder','tag'].includes(n.type),'no materialized project/tag nodes');
    assert.equal(typeof n.projectName,'string');assert.ok(n.projectName.length>0);
    assert.equal(typeof n.excerpt,'string');assert.ok(n.excerpt.length<=180);
    assert.equal(typeof n.anchorsCount,'number');
  }
  assert.equal(byId.get(a.id).projectName,'Personal Vault');
  assert.equal(byId.get(pp.id).projectName,getProjectId(),'unregistered project falls back to its id');assert.equal(byId.get(pp.id).anchorsCount,2);
  const reg=registerProject(project),named=buildGraph(db,{vault:'all'}).nodes.find(n=>n.id===pp.id);
  assert.equal(named.projectName,reg.name || path.basename(reg.rootPath),'registered project resolves to its name');
  const ex=byId.get(a.id).excerpt;
  assert.ok(ex.startsWith('See B and No Such Page'),ex);assert.ok(!/[\[\]*#]/.test(ex),'markdown syntax stripped');
  assert.ok(byId.get(d.id).excerpt.endsWith('…'));assert.ok(byId.get(d.id).excerpt.length<=180);
  // Every edge: both ends exist, has directed/label/detail, and is backed by stored data.
  const LABELS=new Set(['indexes','unresolved link','uses','calls','references','cites evidence','same domain']);
  const stored=new Map(db.prepare('SELECT id, wikilinks_json, evidence_json, domains_json FROM pages').all().map(r=>[r.id,{w:JSON.parse(r.wikilinks_json),e:JSON.parse(r.evidence_json),d:JSON.parse(r.domains_json)}]));
  for (const e of g.edges) {
    assert.ok(byId.has(e.source)&&byId.has(e.target),'edge ends are visible nodes');
    assert.ok(LABELS.has(e.label),e.label);assert.equal(typeof e.directed,'boolean');
    assert.equal(e.directed,e.kind!=='domain');
    if (e.kind==='domain') {
      assert.ok(Array.isArray(e.domains)&&e.domains.length);assert.equal(e.detail,e.domains.join(', '));
      for (const dm of e.domains) {assert.ok(stored.get(e.source).d.includes(dm));assert.ok(stored.get(e.target).d.includes(dm));}
    } else {
      assert.equal(e.detail,null);const src=stored.get(e.source);assert.ok(src,'directed edges start at a stored page');
      assert.ok(e.kind==='evidence' ? src.e.length>0 : src.w.length>0,'backed by stored wikilinks/evidence');
    }
  }
  const find=(s,t,k)=>g.edges.find(e=>e.source===s&&e.target===t&&e.kind===k);
  const dom=g.edges.find(e=>e.kind==='domain'&&[e.source,e.target].sort().join()===[a.id,b.id].sort().join());
  assert.deepEqual([...dom.domains].sort(),['a.test','shared.test']);assert.equal(dom.label,'same domain');assert.equal(dom.directed,false);
  assert.equal(find(a.id,b.id,'wikilink').label,'references');
  assert.equal(find(b.id,c.id,'wikilink').label,'calls');
  assert.equal(find(c.id,d.id,'wikilink').label,'uses');
  const ghost=g.nodes.find(n=>n.type==='unresolved'&&n.title==='No Such Page');
  assert.equal(find(a.id,ghost.id,'wikilink').label,'unresolved link');
  assert.equal(g.edges.find(e=>e.kind==='evidence'&&e.source===b.id).label,'cites evidence');
  // Total edge count equals stored relationships: no invented links.
  const directedCount=g.edges.filter(e=>e.directed).length;
  const storedCount=[...stored.values()].reduce((sum,r)=>sum+r.w.length+r.e.length,0);
  assert.ok(directedCount<=storedCount,`directed edges ${directedCount} <= stored refs ${storedCount}`);
});
test('token firewall retains Bash and MCP schemas, diagnostics, spill contents and unchanged short output',()=>{
  const common={vaultDir:personal,thresholdBytes:500,toolInput:{}};
  assert.deepEqual(filterToolOutput({...common,toolName:'Bash',toolResponse:{stdout:'ok',stderr:''}}),{modified:false,bytesBefore:2,bytesAfter:2,estTokensSaved:0,redactedCount:0});
  const noisy='BEGIN\n'+('normal output\n'.repeat(200))+'FAILURE middle\n'+('normal output\n'.repeat(200))+'END';
  const r=filterToolOutput({...common,toolName:'Bash',toolResponse:{stdout:noisy,stderr:'error: password=badSecret',interrupted:false,isImage:false}});
  assert.deepEqual(Object.keys(r.updatedToolOutput),['stdout','stderr','interrupted','isImage']);
  assert.match(r.updatedToolOutput.stdout,/BEGIN[\s\S]*FAILURE middle[\s\S]*END/);assert.ok(r.updatedToolOutput.stdout.includes(r.rawPath));assert.ok(r.estTokensSaved>0);
  assert.ok(!fs.readFileSync(r.rawPath,'utf8').includes('badSecret'));
  for (const response of [noisy,[{type:'text',text:noisy}],{content:[{type:'text',text:noisy}],isError:false}]) {
    const m=filterToolOutput({...common,toolName:'mcp__local__test',toolResponse:response});
    assert.ok(m.modified);const out=m.updatedToolOutput;
    if (typeof response==='string') assert.equal(typeof out,'string');else assert.equal((out.content || out)[0].type,'text');
  }
});
test('teaching, buffered successful traces, durable queue redaction, compaction and deduplication',()=>{
  for (const prompt of ['Always check the manifest','Never skip tests','From now on use the inbox','Next time open the guide','When getting OTP read the sender','Don’t click delete, instead archive','Remember how to test','The flow is open the project']) assert.ok(detectTeachingSignal(prompt).isTeaching,prompt);
  assert.equal(detectTeachingSignal('What files exist?').isTeaching,false);
  const sent={type:'user_teaching',scope:'personal',id:'teaching-1',prompt:'Always verify example.test with OTP: 555522',title:'Intake workflow'};
  enqueueEvent(sent);enqueueEvent(sent);
  assert.ok(!fs.readFileSync(path.join(home,'queue.jsonl'),'utf8').includes('555522'));
  assert.equal(drainQueue(db).processed,2);assert.equal(drainQueue(db).processed,0);
  const taught=listVaultPages(personal,personalMeta).find(p=>p.slug==='intake-workflow');
  assert.equal(taught.type,'playbook');assert.ok(taught.wikilinks.length);assert.deepEqual(taught.domains,['example.test']);
  for (const [input,ok] of [['list files',true],['failed detour',false],['read manifest',true],['run tests',true]]) {
    processEvent(db,{type:'trace_step',scope:'project',sessionId:'abc',tool:'Bash',input,ok});
  }
  const compiled=processEvent(db,{type:'post_compact',scope:'project',sessionId:'abc',compact_summary:'We decided to store metadata in SQLite. Temporary console details.'}).pages;
  const playbook=compiled.find(p=>p.type==='playbook');
  assert.ok(playbook.body.includes('run tests'));assert.ok(!playbook.body.includes('failed detour'));assert.equal(playbook.evidence.length,3);
  assert.match(compiled.find(p=>p.type==='knowledge').body,/store metadata in SQLite/);
  assert.deepEqual(processEvent(db,{type:'session_complete',scope:'project',sessionId:'abc'}).pages.map(p=>p.slug),['project-snapshot']);
  assert.ok(getTelemetrySummary(db).totalEvents>=6);
});
test('Git SHA staleness, unresolved links, orphans, drift and verified recovery',()=>{
  const git=(...args)=>execFileSync('git',['-C',project,...args],{stdio:'pipe'});
  git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.test');
  const source=path.join(project,'module.js');
  fs.writeFileSync(source,'v1');git('add','module.js');git('commit','-qm','initial');
  const p=savePage(getProjectVaultDir(),{scope:'project',type:'knowledge',title:'Anchored note',anchors:['module.js:run'],body:'[[missing note]]',status:'verified'});
  assert.match(p.frontmatter.anchorCommits['module.js:run'],/^[a-f0-9]{40}$/);
  assert.equal(runLint(db,{projectDir:project}).stalePages.length,0);
  fs.writeFileSync(source,'v2');git('commit','-qam','changed');
  const flow=add('app-flow','## Verified Steps\n\n1. Use #old-button\n2. Review the result',{type:'playbook',status:'verified',domains:['example.test']});
  syncAllVaults(db,project);
  const base={sessionId:'session',hosts:['example.test'],scope:'personal',tool:'browser'};
  const drifted=processEvent(db,{...base,type:'tool_failure',input:'#old-button',error:'Selector missing'}).pages[0];
  assert.equal(drifted.status,'drifted');assert.match(fs.readFileSync(path.join(personal,'wiki/log.md'),'utf8'),/Failed step: #old-button/);
  const report=runLint(db,{projectDir:project});assert.ok(report.stalePages.includes(p.id));assert.ok(report.orphans.includes(p.id));
  assert.ok(report.unresolvedLinks.some(l=>l.target==='missing note'));assert.ok(report.driftedPlaybooks.includes(flow.id));
  const healed=processEvent(db,{...base,type:'tool_recovery',input:'#new-button',failedInput:'#old-button',pageIds:[flow.id]}).pages[0];
  assert.equal(healed.status,'verified');assert.match(healed.body,/1\. Use #new-button/);assert.ok(!healed.body.includes('#old-button'));assert.ok(healed.last_verified_at);
});
test('loopback daemon serves assets, page APIs, telemetry, async ingest, lint and export',async()=>{
  const uiDir=path.join(temp,'ui');fs.mkdirSync(path.join(uiDir,'assets'),{recursive:true});
  fs.writeFileSync(path.join(uiDir,'index.html'),'<main>Local wiki</main>');fs.writeFileSync(path.join(uiDir,'assets','main.css'),'main{}');
  const daemon=await startDaemonServer({port:0,projectDir:project,uiDir});
  const api=async(route,method='GET',data)=>{
    const res=await fetch(daemon.url+route,{method,headers:data?{'content-type':'application/json'}:undefined,body:data?JSON.stringify(data):undefined});
    assert.ok(res.ok,method+' '+route+' '+res.status);return res.json();
  };
  try {
    assert.equal(daemon.server.address().address,'127.0.0.1');
    assert.equal((await fetch(daemon.url+'/api/brain/discover?q=')).status,400,'discover needs a query');
    assert.equal((await fetch(daemon.url+'/api/brain/discover?q=docx')).status,200);
    assert.deepEqual(await api('/api/health'),{ok:true,localOnly:true,host:'127.0.0.1',port:daemon.port,pid:process.pid,version:'0.4.42'});
    assert.equal((await api('/api/projects')).activeProjectId,getProjectId());
    assert.match(await (await fetch(daemon.url)).text(),/Local wiki/);assert.equal(await (await fetch(daemon.url+'/assets/main.css')).text(),'main{}');
    const p=await api('/api/page','POST',{scope:'personal',title:'API testcase',type:'knowledge',body:'OTP 778899 [[gmail-otp-fetch]]'});
    assert.ok(!p.rawMarkdown.includes('778899'));const item='/api/page?id='+encodeURIComponent(p.id);
    const page=await api(item);assert.ok(page.wikilinks.length);assert.ok(page.outlinks.length);
    assert.equal(page.projectName,'Personal Vault');
    for (const k of ['incomingEdges','outgoingEdges','sharedDomainEdges']) assert.ok(Array.isArray(page[k]),k);
    assert.ok(page.outgoingEdges.length>0 && page.outgoingEdges.every(e=>e.kind==='wikilink' && typeof e.label==='string' && e.id && e.projectName));
    assert.deepEqual(page.outgoingEdges.map(e=>e.id).sort(),[...page.outlinks].sort(),'outgoingEdges mirror outlinks');
    const peerId=page.outgoingEdges[0].id;
    if (!page.outgoingEdges[0].unresolved) {
      const peer=await api('/api/page?id='+encodeURIComponent(peerId));
      assert.ok(peer.incomingEdges.some(e=>e.id===p.id && e.kind==='wikilink'),'reverse edge appears as incoming');
    }
    const dp1=await api('/api/page','POST',{scope:'personal',title:'Domain one',type:'knowledge',body:'one',domains:['shared.test']});
    const dp2=await api('/api/page','POST',{scope:'personal',title:'Domain two',type:'playbook',body:'two',domains:['shared.test']});
    const dpage=await api('/api/page?id='+encodeURIComponent(dp1.id));
    assert.ok(dpage.incomingEdges.every(e=>e.type==='index' && e.label==='indexes'),'only the stored Context Index link points in');
    assert.deepEqual(dpage.outgoingEdges,[]);
    assert.deepEqual(dpage.sharedDomainEdges.map(e=>[e.id,e.kind,e.label,e.detail]),[[dp2.id,'domain','same domain','shared.test']]);
    assert.ok((await api('/api/pages?vault=personal&type=knowledge&q=testcase')).pages.some(n=>n.id===p.id));
    assert.ok((await api('/api/graph?vault=personal&focus='+encodeURIComponent(p.id)+'&depth=1')).nodes.some(n=>n.id===p.id));
    assert.ok((await api('/api/search','POST',{query:'testcase'})).results.some(n=>n.id===p.id));
    const response=await fetch(daemon.url+'/api/ingest/event',{method:'POST',body:JSON.stringify({type:'user_teaching',prompt:'Always record the result',title:'Queued teaching',scope:'personal'})});
    assert.equal(response.status,202);assert.deepEqual(await response.json(),{queued:true});
    let found=false;
    for (let i=0;i<30 && !found;i++) {
      found=(await api('/api/pages?q=Queued%20teaching&type=playbook')).pages.length>0;
      if (!found) await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.ok(found);assert.ok((await api('/api/stats')).totalEvents>0);
    assert.ok((await api('/api/lint','POST',{})).checkedCount>0);
    const ex=await api('/api/export-skills','POST',{scope:'personal'});assert.ok(ex.exported.length);assert.ok(ex.exported.every(file=>file.startsWith(home+path.sep)));
    assert.equal((await api(item,'DELETE')).deleted,true);assert.equal((await fetch(daemon.url+item)).status,404);
    assert.equal((await fetch(daemon.url+'/api/page',{method:'POST',headers:{origin:'https://foreign.test'},body:'{}'})).status,403);
  } finally {await daemon.close();}
});

test('graph labels each vault index node with the vault name',()=>{
  add('alpha','note');
  savePage(getProjectVaultDir(),{scope:'project',projectId:getProjectId(),title:'Proj note',body:'proj'});
  syncAllVaults(db,project);
  const idx=buildGraph(db,{vault:'all'}).nodes.filter(n=>n.type==='index');
  assert.ok(idx.some(n=>n.scope==='personal') && idx.some(n=>n.scope==='project'));
  for (const n of idx) {
    assert.notEqual(n.title,'Context Index');
    if (n.scope==='personal') assert.equal(n.title,'Personal'); else assert.equal(n.title,n.projectName);
  }
});
