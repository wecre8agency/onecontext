import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {getOneContextHome,getPersonalVaultDir,getProjectVaultDir,projectRoot,registerProject,listProjects,getToggleState,setEnabled,toggleEnabled} from '../core/paths.mjs';
import {ensureVault,seedStarterExamples,savePage,deletePage,readPageByPath,exportPlaybooksToClaudeSkills,vaultPath} from '../core/wiki.mjs';
import {parseMarkdownPage} from '../core/markdown.mjs';
import {redactText} from '../core/redactor.mjs';
import {getPageRow,matchingPageIds,openIndexDb,syncAllVaults,syncVaultToDb,searchPages,buildGraph,getTelemetrySummary,projectNameFor,getSavings,rangeSince,formatSavings,recordTelemetry,shrinkIndexDb} from '../core/index-db.mjs';
import {createProxy} from '../core/proxy.mjs';
import {claudeUsesProxy,keepWired,markProxyUsed,wiredSettingsFile} from '../core/proxy-wiring.mjs';
import {keepToolsWired} from '../core/keep-wired.mjs';
import {runLint} from '../core/compiler.mjs';
import {measureUse,projectSessions} from '../core/savings.mjs';
import {readDays,sumDays,withUse} from '../core/savings-totals.mjs';
import {enqueueEvent,drainQueue} from './queue.mjs';
import {snapshotStale} from '../core/repo-snapshot.mjs';
import {maybeAutoLearn} from '../core/learn.mjs';
import {refreshStructure,structureFingerprint,structureEnabled} from '../core/structure.mjs';
import {editVault,deleteVault,holdsOneContextHome} from '../core/vault-admin.mjs';
import {isUnsafeParent} from '../core/discover.mjs';
import {pruneRaw,archiveJunkPages} from '../core/wiki.mjs';
import {pruneOriginals} from '../core/proxy-originals.mjs';

function error(status,message) {return Object.assign(new Error(message),{status});}
let connecting=null;
function toolsReport(tools) {
  return {ok:true,total:tools.length,wiredCount:tools.filter((t)=>t.wired).length,detectedCount:tools.filter((t)=>t.detected).length,tools};
}
// The local Chrome extension, or a page served from loopback on any port.
const USAGE_ORIGIN=/^(?:chrome-extension:\/\/[a-z0-9]{1,64}|http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?)$/;
async function readBody(req) {
  const chunks=[];let length=0;
  for await (const bytes of req) {
    length+=bytes.length;
    if (length>4*1024*1024) throw error(413,'Request too large');
    chunks.push(bytes);
  }
  try {
    const data=JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (!data || typeof data!=='object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {throw error(400,'Expected a JSON object');}
}
export async function startDaemonServer({port=Number(process.env.ONECONTEXT_PORT || 41973),projectDir=projectRoot(),uiDir=fileURLToPath(new URL('../ui/',import.meta.url)),fetchImpl=globalThis.fetch}={}) {
  const active=registerProject(projectDir);
  const personal={vaultDir:getPersonalVaultDir(),scope:'personal',projectId:null};
  function projectVault(root) {
    const p=registerProject(root);
    return {vaultDir:getProjectVaultDir(p.rootPath),scope:'project',projectId:p.id};
  }
  const current={vaultDir:getProjectVaultDir(active.rootPath),scope:'project',projectId:active.id};
  for (const vault of [personal,current]) {ensureVault(vault.vaultDir,vault);seedStarterExamples(vault.vaultDir,vault);}
  const db=openIndexDb();
  try {syncAllVaults(db,projectDir);shrinkIndexDb(db);} catch(err) {db.close();throw err;}
  // learn reads and writes only the daemon's own project or one already registered with OneContext.
  function learnDir(dir) {
    if (dir===undefined || dir===null || dir==='') return projectDir;
    if (typeof dir!=='string') throw error(400,'Invalid projectDir');
    const root=projectRoot(dir);
    if (root!==projectRoot(projectDir) && !listProjects().some(p=>p.rootPath===root)) throw error(404,'Unknown project');
    return root;
  }
  function selectVault(data) {
    if (data.scope==='personal' || (!data.scope && !data.projectDir && !data.projectId)) return personal;
    if (data.scope && data.scope!=='project') throw error(400,'Invalid scope');
    if (data.projectDir) return projectVault(data.projectDir);
    if (!data.projectId || data.projectId===active.id) return current;
    const record=listProjects().find(p=>p.id===data.projectId);
    if (!record) throw error(404,'Unknown project');
    return projectVault(record.rootPath);
  }
  let draining=false,closed=false;
  function scheduleDrain() {
    if (closed || draining) return;
    draining=true;
    setImmediate(()=>{
      try {if (!closed) drainQueue(db);}
      catch(err) {console.error('OneContext queue:',redactText(err.message).text);}
      finally {draining=false;}
    });
  }
  // Optional Postgres mirror (onecontext db set <url>). Config is re-read every cycle, so set/unset needs no restart.
  let remoteTimer=null,remoteBusy=false;
  const remoteStatus={enabled:false,lastSyncAt:null,lastError:null};
  async function remoteSync() {
    if (closed || remoteBusy) return;
    remoteBusy=true;
    try {
      const rdb=await import('../core/remote-db.mjs');
      remoteStatus.enabled=!!rdb.getDatabaseConfig();
      if (!remoteStatus.enabled) return;
      const res=await rdb.syncAll();
      for (const r of res.results) if (r.touchedLocal) {
        const v=rdb.listVaults().find(x=>x.key===r.vault);
        if (v && !closed) syncVaultToDb(db,v.vaultDir,{scope:v.scope,projectId:v.projectId});
      }
      remoteStatus.lastSyncAt=new Date().toISOString();remoteStatus.lastError=null;
    } catch(err) {
      remoteStatus.lastError=redactText(String(err.message || err)).text;
      console.error('OneContext database sync:',remoteStatus.lastError);
    } finally {remoteBusy=false;}
  }
  function scheduleRemoteSync(delay=2500) {
    if (closed) return;
    clearTimeout(remoteTimer);
    remoteTimer=setTimeout(()=>{remoteSync().finally(()=>scheduleRemoteSync(30000));},delay);
    remoteTimer.unref?.();
  }
  // Savings against what the agents used. Screens show it next to /api/usage, which reads the logs fresh, so this does too
  // (about 15 ms): otherwise used + saved would not be the total next to them. The status line and the banner (wait=0) have
  // no time for that: they get the last measurement, and a newer one is made after the answer.
  const measured=new Map();
  async function savings(range,projectId=null,wait=true) {
    const base=getSavings(db,{since:rangeSince(range),projectId}),key=range+'|'+(projectId || '');
    let m=measured.get(key);
    if (!m) measured.set(key,m={use:range==='all' && !projectId ? sumDays(readDays(getOneContextHome())) : null,at:0,job:null});
    if (!m.job && (wait || Date.now()-m.at>5000)) m.job=new Promise(setImmediate).then(()=>closed ? m.use : measureUse(db,base,{range,projectId}))
      .then(use=>{m.use=use;}).catch(err=>console.error('OneContext savings:',redactText(err.message).text))
      .finally(()=>{m.at=Date.now();m.job=null;});
    if (wait) await m.job;
    return withUse(base,m.use);
  }
  // Loopback compression proxy: forwards with the caller's own auth (never stored), meters what it saved.
  const proxy=createProxy({isEnabled:()=>getToggleState().enabled,home:getOneContextHome(),record:(e)=>{if (!closed) recordTelemetry(db,e);}});
  let boundPort=0;
  const server=http.createServer(async (req,res)=>{
    let cors=null;
    function json(code,data) {
      const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'};
      if (cors) Object.assign(headers,{'access-control-allow-origin':cors,vary:'Origin'});
      res.writeHead(code,headers);
      res.end(JSON.stringify(data));
    }
    try {
      // server.address() is null once the daemon is stopping, while connections that were open still send requests.
      const ownPort=boundPort, authority='127.0.0.1:'+ownPort;
      const hosts=new Set([authority,'localhost:'+ownPort]);
      if (!hosts.has(req.headers.host)) throw error(403,'Invalid local host');
      const url=new URL(req.url,'http://'+authority), route=url.pathname;
      const q=Object.fromEntries(url.searchParams);
      const method=req.method;
      // Usage routes also accept the local Chrome extension and other loopback pages (never a web origin).
      const origin=req.headers.origin;
      const usageRoute=route==='/api/usage' || route==='/api/usage/platform' || route==='/api/tools';
      if (usageRoute && origin && USAGE_ORIGIN.test(origin)) {
        cors=origin;
        if (method==='OPTIONS') {
          res.writeHead(204,{'access-control-allow-origin':origin,'access-control-allow-methods':route==='/api/usage' || route==='/api/tools' ? 'GET, OPTIONS' : 'POST, DELETE, OPTIONS','access-control-allow-headers':'Content-Type','access-control-max-age':'600',vary:'Origin'});
          res.end();return;
        }
      } else {
        if (origin && ![...hosts].some(host=>origin==='http://'+host)) throw error(403,'Invalid request origin');
        if (req.headers['sec-fetch-site']==='cross-site') throw error(403,'Cross-site request refused');
        if (usageRoute && method==='OPTIONS') throw error(403,'Invalid request origin');
      }
      // Stopping: finish what an AI tool sends on its open connection, and have it connect to the next daemon after that.
      if (closed) res.shouldKeepAlive=false;
      if (route.startsWith('/proxy/')) {markProxyUsed(); if (await proxy.handle(req,res,url)) return;}
      if (closed) throw error(503,'OneContext is restarting');
      if (method==='GET' && route==='/api/proxy/status') {
        const base='http://127.0.0.1:'+ownPort;
        return json(200,{ok:true,enabled:getToggleState().enabled,anthropicUrl:base+'/proxy/anthropic',openaiUrl:base+'/proxy/openai/v1',...proxy.status()});
      }
      if ((method==='GET' || method==='HEAD') && (route==='/' || route.startsWith('/assets/'))) {
        const rel=route==='/' ? 'index.html' : decodeURIComponent(route.slice(1));
        const file=vaultPath(uiDir,rel);
        if (!fs.statSync(file,{throwIfNoEntry:false})?.isFile()) throw error(404,'Asset not found');
        const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'};
        // The UI is one self-contained page: no remote scripts, styles, images or connections are ever allowed.
        const csp="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
        res.writeHead(200,{'content-type':mime[path.extname(file)] || 'application/octet-stream','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY','content-security-policy':csp,'cache-control':'no-store'});
        res.end(fs.readFileSync(file));return;
      }
      if (method==='GET' && route==='/api/health') return json(200,{ok:true,localOnly:true,host:'127.0.0.1',port:ownPort,pid:process.pid,version:'0.4.62'});
      if (method==='GET' && route==='/api/learn/plan') {
        const {planLearn}=await import('../core/learn.mjs');
        return json(200,{ok:true,...planLearn(learnDir(q.projectDir))});
      }
      if (method==='GET' && route==='/api/usage') {
        const usage=await import('../core/usage.mjs');
        return json(200,{ok:true,...await usage.getUsage({range:q.range,force:q.force==='1',sessionIds:projectSessions(db,q.projectId)})});
      }
      if (method==='DELETE' && route==='/api/usage/platform') {
        const usage=await import('../core/usage.mjs');
        return json(200,{ok:true,removed:usage.deletePlatformUsage(String(q.id || ''))});
      }
      if (method==='GET' && route==='/api/brain') {
        // Read-only view. Network is used only by the explicit discover (?github=1) and attach routes below.
        const [brain,reg]=await Promise.all([import('../core/brain.mjs'),import('../core/skills-registry.mjs')]);
        const skills=reg.listSkills().map(s=>{
          const full=reg.getSkill(s.id) || s;
          return {id:s.id,name:s.name,description:s.description || '',source:s.source,origin:s.origin || null,trust:s.trust || null,manualOnly:!!s.manualOnly,intents:s.intents || [],markdown:String(full.markdown || '').slice(0,20000)};
        });
        return json(200,{enabled:brain.isBrainEnabled(),version:brain.BRAIN_VERSION,briefMaxChars:brain.BRIEF_MAX_CHARS,skills,intentRules:brain.describeIntentRules()});
      }
      if (method==='GET' && route==='/api/brain/discover') {
        const query=String(q.q || '').trim();
        if (!query) throw error(400,'q is required');
        if (query.length>200) throw error(400,'q is too long');
        const reg=await import('../core/skills-registry.mjs');
        return json(200,await reg.discoverSkills(query,{fetchImpl,includeGithub:q.github==='1',limit:Number(q.limit) || 6}));
      }
      if (method==='GET' && route==='/api/db') {
        const rdb=await import('../core/remote-db.mjs'),pg=await import('../core/pg.mjs');
        const cfg=rdb.getDatabaseConfig();
        return json(200,{enabled:!!cfg,url:cfg ? pg.redactDatabaseUrl(cfg.url) : null,...rdb.getSyncState(),daemon:remoteStatus});
      }
      if (method==='GET' && route==='/api/projects'){
        // locked: cannot be deleted. canParent: may hold child projects. hasNotes: a vault exists on disk.
        const projects=listProjects().map(p=>({...p,locked:p.id===active.id || holdsOneContextHome(p.rootPath),canParent:!isUnsafeParent(p.rootPath),hasNotes:fs.existsSync(path.join(getProjectVaultDir(p.rootPath),'wiki'))}));
        return json(200,{projects,activeProjectId:active.id});
      }
      if (method==='DELETE' && route==='/api/vault') {
        drainQueue(db); // a queued snapshot rebuild must not bring the vault back
        const r=deleteVault(String(q.id || ''),{activeId:active.id});
        syncVaultToDb(db,r.vaultDir,{scope:'project',projectId:r.id});
        for (const c of r.changed) syncVaultToDb(db,c.vaultDir,{scope:'project',projectId:c.projectId});
        scheduleRemoteSync();
        return json(200,r);
      }
      if (method==='GET' && route==='/api/stats') {
        const graph=buildGraph(db,{vault:q.projectId ? 'project:'+q.projectId : 'all'});
        const telemetry=getTelemetrySummary(db,q.projectId);
        return json(200,{...telemetry,...graph.stats,telemetry,counts:graph.stats});
      }
      if (method==='GET' && route==='/api/toggle') return json(200,{ok:true,...getToggleState()});
      if (method==='GET' && route==='/api/tools') {
        // Read-only: which of the supported AI tools are installed here and which ones OneContext has wired.
        const {inspectTools}=await import('../cli/installer.mjs');
        return json(200,toolsReport(inspectTools({})));
      }
      if (method==='GET' && route==='/api/savings') {
        const range=['today','7d','30d','all'].includes(q.range) ? q.range : 'all';
        const sv=await savings(range,q.projectId || null,q.wait!=='0');
        return json(200,{range,...sv,proxyOn:claudeUsesProxy(),enabled:getToggleState().enabled,text:formatSavings(sv,{today:'today','7d':'last 7 days','30d':'last 30 days',all:'all time'}[range])});
      }
      if (method==='GET' && route==='/api/graph') return json(200,buildGraph(db,{...q,focusId:q.focus || q.focusId || null}));
      if (method==='GET' && route==='/api/pages') {
        const term=(q.q || '').trim().toLowerCase();
        let pages=buildGraph(db,q).nodes.filter(p=>!p.unresolved);
        if (term) {
          const ids=matchingPageIds(db,term);
          pages=pages.filter(p=>ids.has(p.id));
        }
        return json(200,{pages});
      }
      if ((method==='GET' || method==='DELETE') && route==='/api/page') {
        const row=getPageRow(db,q.id || '');
        if (!row) throw error(404,'Page not found');
        const meta={vaultDir:row.vault_dir,scope:row.scope,projectId:row.project_id};
        if (method==='DELETE') {
          if (!['knowledge','playbook'].includes(row.type)) throw error(400,'Only wiki pages can be deleted');
          const removed=deletePage(row.file_path,row.vault_dir);
          syncVaultToDb(db,row.vault_dir,meta);scheduleRemoteSync();return json(200,removed);
        }
        const page=readPageByPath(row.file_path,meta);
        const graph=buildGraph(db,{focusId:page.id,depth:1});
        // Relationship arrays are projections of the same truthful 1-hop graph: stored kinds + endpoint types only.
        const byId=new Map(graph.nodes.map(n=>[n.id,n]));
        const peer=(id,e)=>{
          const n=byId.get(id) || {id};
          return {id:n.id,title:n.title,type:n.type,status:n.status,scope:n.scope,projectName:n.projectName,unresolved:!!n.unresolved,kind:e.kind,label:e.label,detail:e.detail};
        };
        const directed=graph.edges.filter(e=>e.directed);
        if (page.type==='index' && byId.get(page.id)) page.title=byId.get(page.id).title;
        return json(200,{...page,backlinks:graph.backlinks[page.id] || [],outlinks:graph.outlinks[page.id] || [],
          projectName:byId.get(page.id)?.projectName || projectNameFor(row.scope,row.project_id),
          incomingEdges:directed.filter(e=>e.target===page.id).map(e=>peer(e.source,e)),
          outgoingEdges:directed.filter(e=>e.source===page.id).map(e=>peer(e.target,e)),
          sharedDomainEdges:graph.edges.filter(e=>e.kind==='domain' && (e.source===page.id || e.target===page.id)).map(e=>peer(e.source===page.id ? e.target : e.source,e))});
      }
      if (method==='POST') {
        const data=await readBody(req);
        if (route==='/api/vault') {
          if (typeof data.id!=='string') throw error(400,'id is required');
          if (data.parentId!==undefined && data.parentId!==null && typeof data.parentId!=='string') throw error(400,'Invalid parentId');
          const r=editVault(data.id,data);
          for (const c of r.changed) syncVaultToDb(db,c.vaultDir,{scope:'project',projectId:c.projectId});
          scheduleRemoteSync();
          return json(200,{ok:true,project:r.project});
        }
        if (route==='/api/learn') {
          // Writes notes, so it needs an explicit confirm in a JSON body (a stray GET or form post never runs it).
          if (data.confirm!==true) throw error(400,'Set confirm: true to run learn');
          const {runLearn}=await import('../core/learn.mjs');
          const result=await runLearn(learnDir(data.projectDir),{db});
          return json(200,{ok:true,...result});
        }
        if (route==='/api/connect') {
          // Wires every detected tool (same code as onecontext install), without restarting this daemon,
          // launching GUI windows, learning or touching the proxy. One run at a time.
          const {inspectTools}=await import('../cli/installer.mjs');
          const before=new Set(inspectTools({}).filter((t)=>t.wired).map((t)=>t.id));
          const run=connecting || (connecting=import('../cli/commands.mjs').then((m)=>m.connectTools()).finally(()=>{connecting=null;}));
          const r=await run;
          const tools=inspectTools({});
          return json(200,{...toolsReport(tools),ok:r.rc===0,newlyWired:tools.filter((t)=>t.wired && !before.has(t.id)).map((t)=>t.id),log:r.lines});
        }
        if (route==='/api/toggle') {
          const next=Object.hasOwn(data,'enabled') ? setEnabled(data.enabled) : toggleEnabled();
          return json(200,{ok:true,...next});
        }
        if (route==='/api/usage/platform') {
          const usage=await import('../core/usage.mjs');
          return json(200,{ok:true,platform:usage.recordPlatformUsage(data)});
        }
        if (route==='/api/refresh') {
          // Usage: drop the in-memory copy so the next /api/usage re-checks every log against the disk cache.
          (await import('../core/usage.mjs')).invalidateUsageCache();
          const pagesSynced=syncAllVaults(db,projectDir);
          return json(200,{ok:true,pagesSynced,...getToggleState(),savings:await savings('7d')});
        }
        if (route==='/api/ingest/event') {
          enqueueEvent(data);json(202,{queued:true});scheduleDrain();return;
        }
        if (route==='/api/search') return json(200,{results:searchPages(db,data)});
        if (route==='/api/brain/attach') {
          // Downloads only from GitHub, only on this explicit local request; JSON content-type forces a CORS preflight.
          if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) throw error(415,'Expected application/json');
          const query=typeof data.query==='string' ? data.query.trim() : '';
          if (!query) throw error(400,'query is required');
          if (query.length>300) throw error(400,'query is too long');
          const reg=await import('../core/skills-registry.mjs');
          let r;
          try {r=await reg.autoAttachSkill(query,{fetchImpl,includeGithub:data.includeGithub!==false});}
          catch(e) {throw error(502,'Attach failed: '+(e?.message || e));}
          const skill=r.skill ? {id:r.skill.id,name:r.skill.name,description:r.skill.description || '',origin:r.skill.origin || null,trust:r.skill.trust || null} : null;
          return json(200,{ok:true,attached:r.attached,alreadyInstalled:!!r.alreadyInstalled,added:r.added || [],skipped:r.skipped || [],skill,candidate:r.candidate || null,candidates:r.candidates || [],reason:r.reason || null});
        }
        if (route==='/api/lint') return json(200,runLint(db,{projectDir:data.projectDir || projectDir}));
        if (route==='/api/page') {
          const parsed=typeof data.rawMarkdown==='string' ? parseMarkdownPage(data.rawMarkdown) : {};
          const input={...parsed.frontmatter,...data};
          for (const key of ['title','slug']) if (input[key]!==undefined && input[key]!==null && typeof input[key]!=='string') throw error(400,key+' must be a string');
          if (!(input.title || input.slug)) throw error(400,'Page requires a title or slug');
          const v=selectVault(input);
          const page=savePage(v.vaultDir,{...input,...v});syncVaultToDb(db,v.vaultDir,v);scheduleRemoteSync();
          return json(200,page);
        }
        if (route==='/api/export-skills') {
          const v=selectVault(data);
          const target=data.targetSkillsDir || (process.env.ONECONTEXT_HOME ? path.join(getOneContextHome(),'skills') : path.join(os.homedir(),'.claude','skills'));
          return json(200,exportPlaybooksToClaudeSkills(v.vaultDir,target));
        }
      }
      throw error(404,'Route not found');
    } catch(err) {
      if (req.url?.startsWith('/proxy/') && !err.status) {
        // A fault of ours must not end a chat: AI tools try again after a 503, and give up on a 4xx.
        const message='OneContext proxy: '+redactText(String(err?.message || err)).text;
        if (!res.headersSent) json(503,req.url.startsWith('/proxy/openai') ? {error:{message,type:'proxy_error',code:null}} : {type:'error',error:{type:'api_error',message}}); else res.destroy();
        return;
      }
      const code=err.status || (err.code==='ENOENT' ? 404 : 400);
      if (!res.headersSent) json(code,{error:redactText(err.message).text});
      else res.destroy();
    }
  });
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
  } catch(err) {db.close();throw err;}
  boundPort=server.address().port;
  scheduleDrain();
  const timer=setInterval(scheduleDrain,1500);timer.unref();
  // Repo sweep: whichever tool (or plain git) moved HEAD, queue a snapshot rebuild so
  // project memory follows the code even for harnesses without lifecycle hooks.
  // Every connected tool stays connected, whatever rewrites its config (ONECONTEXT_KEEP_WIRED=0 turns this off).
  let keeping=false;
  async function keepConnected() {
    if (keeping || connecting || process.env.ONECONTEXT_KEEP_WIRED==='0' || !getToggleState().enabled) return;
    keeping=true;
    try {
      const {inspectTools,wiredPieces}=await import('../cli/installer.mjs');
      const rewire=(id)=>(connecting=import('../cli/commands.mjs').then((m)=>m.connectTools({only:id})).finally(()=>{connecting=null;}));
      const back=await keepToolsWired({inspect:()=>inspectTools({}),pieces:wiredPieces,rewire});
      if (back.length) console.error('OneContext: its entry had been removed from '+back.join(', ')+'; connected again');
      if (keepWired({port:boundPort})==='restored') console.error('OneContext: another tool removed the proxy from Claude Code\'s settings; it is back on');
    } catch(err) {console.error('OneContext keep connected:',redactText(String(err.message || err)).text);}
    finally {keeping=false;}
  }
  // A session started right after a token switch must find the proxy, so its settings file is also watched. Two seconds
  // after the last write: a tool that saves several times is answered once.
  let settingsWatch=null,settingsTimer=null;
  const settingsFile=process.env.ONECONTEXT_KEEP_WIRED==='0' ? null : wiredSettingsFile();
  if (settingsFile) try {
    settingsWatch=fs.watch(path.dirname(settingsFile),{persistent:false},(_,name)=>{
      if (closed || name!==path.basename(settingsFile)) return;
      clearTimeout(settingsTimer);
      settingsTimer=setTimeout(()=>{if (!closed) keepConnected();},2000);settingsTimer.unref();
    });
    settingsWatch.on('error',()=>{});
  } catch {/* no such folder yet: the look once a minute is enough */}
  const sweepRepos=()=>{
    if (closed) return;
    keepConnected();
    for (const p of listProjects()) {
      const dir=p?.rootPath;
      try {if (dir && fs.existsSync(path.join(dir,'.onecontext','wiki')) && snapshotStale(dir)) enqueueEvent({type:'repo_refresh',scope:'project',projectDir:dir,id:'repo-refresh-'+p.id+'-'+Date.now()});} catch {}
    }
    sweepStructure();
  };
  // Structure sweep: a package, service or repo added while someone is building is linked to its parent
  // within a minute. Only a project whose fingerprint moved is rebuilt; the rest cost a few stats.
  const structureSeen=new Map();
  const sweepStructure=()=>{
    if (!structureEnabled()) return;
    let linked=false;
    for (const p of listProjects()) {
      try {
        if (!fs.existsSync(path.join(p.rootPath,'.onecontext','wiki')) || structureSeen.get(p.id)===structureFingerprint(p.rootPath)) continue;
        for (const c of refreshStructure(p.rootPath)?.changed || []) {syncVaultToDb(db,c.vaultDir,{scope:'project',projectId:c.projectId});linked=true;}
        structureSeen.set(p.id,structureFingerprint(p.rootPath));
      } catch {}
    }
    if (linked) learnFamily().catch(()=>{});
  };
  // Projects that belong together are learned together (0 LLM tokens, skipped when nothing moved).
  let learningFamily=false;
  async function learnFamily() {
    if (learningFamily) return;
    learningFamily=true;
    try {
      for (const p of listProjects()) {
        if (closed) return;
        if (p.parentId) await maybeAutoLearn({projectDir:p.rootPath,db,children:false});
      }
    } finally {learningFamily=false;}
  }
  const repoTimer=setInterval(sweepRepos,Number(process.env.ONECONTEXT_REPO_SWEEP_MS)||60000);repoTimer.unref();
  setTimeout(sweepRepos,2000).unref();
  // Raw evidence retention, so the vault does not grow with every tool call ever made.
  const pruneVaults=()=>{
    if (closed) return;
    pruneOriginals(getOneContextHome());
    let n=0;
    for (const dir of [getPersonalVaultDir(),...listProjects().map(p=>p?.rootPath && path.join(p.rootPath,'.onecontext'))]) {
      if (dir && fs.existsSync(path.join(dir,'wiki'))) try {n+=archiveJunkPages(dir).length;} catch {}
      if (dir && fs.existsSync(path.join(dir,'raw'))) try {n+=pruneRaw(dir).removed;} catch {}
    }
    if (n) try {syncAllVaults(db);} catch {}
  };
  const pruneTimer=setInterval(pruneVaults,6*3600e3);pruneTimer.unref();
  // Auto-learn (0 LLM tokens): re-learn the active project only when its repo fingerprint moved.
  // Unchanged fingerprint = 0 disk writes. ONECONTEXT_AUTO_LEARN_INTERVAL_MS=0 disables the timer.
  const autoLearnTick=()=>{
    if (closed) return;
    maybeAutoLearn({projectDir,db,children:false}).then(learnFamily).catch(()=>{});
  };
  const autoLearnEvery=process.env.ONECONTEXT_AUTO_LEARN_INTERVAL_MS===undefined ? 30*60e3 : Number(process.env.ONECONTEXT_AUTO_LEARN_INTERVAL_MS);
  const autoLearnTimer=Number.isFinite(autoLearnEvery) && autoLearnEvery>0 ? setInterval(autoLearnTick,autoLearnEvery) : null;
  autoLearnTimer?.unref();
  setTimeout(pruneVaults,5000).unref();
  if (process.env.ONECONTEXT_DB_SYNC!=='0') scheduleRemoteSync(3000);
  // OneContext Cloud (Pro/Team): encrypted vault sync every minute; savings history and skill-pack
  // updates a few times a day. Every step is a no-op without a license and cloud enabled on this device.
  let cloudTimer=null,cloudBusy=false,lastPaidChores=0;
  async function cloudCycle() {
    if (closed || cloudBusy) return;
    cloudBusy=true;
    try {
      const L=await import('../core/license.mjs');
      if (!L.licenseKey()) return;
      const cs=await import('../core/cloud-sync.mjs');
      const cfg=cs.getCloudConfig();
      if (cfg?.syncKey && !cfg.paused) {
        const ent=await L.entitlement();
        if (ent.features?.includes('cloud_sync')) {
          const res=await cs.syncCloud();
          if (res.results.some(r=>r.touchedLocal) && !closed) syncAllVaults(db,projectDir);
        }
      }
      if (Date.now()-lastPaidChores>6*3600e3) {
        lastPaidChores=Date.now();
        const ent=await L.entitlement();
        const home=(await import('../core/paths.mjs')).getOneContextHome;
        const {makePlanCommands}=await import('../cli/plan-commands.mjs');
        const paid=makePlanCommands({core:(rel)=>import(new URL('../'+rel,import.meta.url).href),home,version:null,openBrowser:()=>false,projectDirFor:()=>projectDir});
        if (ent.features?.includes('savings_history')) await paid.pushSavings({}).catch(e=>console.error('OneContext savings history:',redactText(e.message).text));
        if (ent.features?.includes('skill_packs') && paid.readPacks().auto!==false && Object.keys(paid.readPacks().installed||{}).length) {
          await paid.updatePacks({}).catch(e=>console.error('OneContext skill packs:',redactText(e.message).text));
        }
      }
    } catch(err) {console.error('OneContext cloud sync:',redactText(String(err.message || err)).text);}
    finally {cloudBusy=false;}
  }
  function scheduleCloud(delay) {
    if (closed) return;
    clearTimeout(cloudTimer);
    cloudTimer=setTimeout(()=>{cloudCycle().finally(()=>scheduleCloud(Number(process.env.ONECONTEXT_CLOUD_SYNC_MS)||60000));},delay);
    cloudTimer.unref?.();
  }
  if (process.env.ONECONTEXT_CLOUD_SYNC!=='0') scheduleCloud(8000);
  let closing;
  function close() {
    if (!closing) {
      closed=true;settingsWatch?.close();clearTimeout(settingsTimer);clearInterval(timer);clearInterval(repoTimer);clearInterval(pruneTimer);if (autoLearnTimer) clearInterval(autoLearnTimer);clearTimeout(remoteTimer);clearTimeout(cloudTimer);
      closing=new Promise((resolve,reject)=>server.close(err=>{
        try {drainQueue(db);} catch(e) {err ||= e;} finally {db.close();}
        if (err) reject(err);else resolve();
      }));
    }
    return closing;
  }
  return {server,port:boundPort,url:'http://127.0.0.1:'+boundPort,close,autoLearnTimer,autoLearnTick};
}
