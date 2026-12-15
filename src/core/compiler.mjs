import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {redactObject,redactText} from './redactor.mjs';
import {slugify} from './markdown.mjs';
import {registerProject,getPersonalVaultDir,getProjectVaultDir,projectRoot,getProjectId} from './paths.mjs';
import {ensureVault,listVaultPages,readPageByPath,savePage,writeRawArtifact,anchorVersion} from './wiki.mjs';
import {syncVaultToDb,syncAllVaults,buildGraph,recordTelemetry,indexFreshPage} from './index-db.mjs';
import {refreshRepoSnapshot} from './repo-snapshot.mjs';

const digest = text => createHash('sha256').update(String(text)).digest('hex').slice(0,24);
const unique = values => [...new Set(values.filter(Boolean))];
function domainsIn(text) {
  return unique([...text.matchAll(/\b(?:https?:\/\/)?((?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|app|co|edu|gov|test|local))\b/gi)].map(m=>m[1].toLowerCase()));
}
/** Pasted machine text (agent/system messages, tool dumps) is never a user teaching, even when it says "always". */
export function looksPasted(text) {
  const t = String(text || '');
  return t.length > 1500 || /<(?:cross-session-message|system-reminder|task-notification|command-name|local-command|pasted_content|onecontext_brief)\b/i.test(t) ||
    /^\s*\[(?:Orca|SYSTEM|Cross-session)/i.test(t);
}
export function detectTeachingSignal(promptText) {
  const rule = redactText(promptText).text.trim();
  const isTeaching = !looksPasted(rule) && /\b(always|never|from now on|next time|when (?:getting|fetching|retrieving) (?:an? )?(?:otp|code)|don['’]?t\b[\s\S]{1,200}\binstead|remember (?:how to|that|to)|the (?:flow|process) is)\b/i.test(rule);
  const title = rule.replace(/^(?:please\s+)?(?:from now on|next time|remember how to|remember to)[,\s]+/i,'').split(/\n/)[0].slice(0,90);
  return {isTeaching,confidence:isTeaching ? 0.95 : 0,extractedRule:isTeaching ? rule : '',suspectedDomains:domainsIn(rule),suggestedTitle:isTeaching ? title : ''};
}
function resolveVault(e) {
  let dir = e.projectDir;
  if (!dir && e.cwd) {
    let candidate = path.resolve(e.cwd);
    while (candidate !== path.dirname(candidate)) {
      if (fs.existsSync(path.join(getProjectVaultDir(candidate),'wiki'))) {dir=candidate;break;}
      candidate = path.dirname(candidate);
    }
  }
  if (!dir && (e.scope === 'project' || process.env.ONECONTEXT_PROJECT_DIR)) dir=projectRoot();
  if (e.scope === 'personal' || !dir) return {vaultDir:getPersonalVaultDir(),scope:'personal',projectId:null};
  const project = registerProject(dir);
  return {vaultDir:getProjectVaultDir(dir),scope:'project',projectId:project.id};
}
function details(e) {
  let value = e.input ?? e.toolInput ?? e.tool_input ?? e.step ?? e.command ?? e.selector ?? '';
  if (typeof value === 'string') {try {value=JSON.parse(value);} catch {}}
  if (value && typeof value === 'object') value=value.command || value.selector || value.url || value.description || JSON.stringify(value);
  return String(value ?? '').replace(/[\r\n]+/g,' ').trim().slice(0,900);
}
function evidence(vault,subdir,event) {
  const filename = 'event-' + digest(event.id) + '.json';
  const relPath = path.join('raw',subdir,filename);
  try {return writeRawArtifact(vault.vaultDir,subdir,filename,event).relPath;}
  catch (err) {if (err.code==='EEXIST') return relPath; throw err;}
}
// Raw evidence keeps what explains the step, not the whole hook payload (tool output,
// injected page lists, transcripts...).
function compactTrace(e) {
  const keep = {};
  for (const k of ['id','ts','type','sessionId','session_id','cwd','tool','toolName','tool_name','hosts','domains','ok','success','status']) if (e[k] !== undefined) keep[k] = e[k];
  const input = e.input ?? e.toolInput ?? e.tool_input;
  if (input !== undefined) keep.input = typeof input === 'string' ? input.slice(0,1200) : JSON.parse(JSON.stringify(input,(k,v)=>typeof v === 'string' ? v.slice(0,1200) : v));
  return keep;
}
function related(vault,slug,domains) {
  const pages = listVaultPages(vault.vaultDir,vault).filter(p=>p.slug!==slug && ['knowledge','playbook'].includes(p.type));
  pages.sort((a,b)=>Number(b.domains?.some(d=>domains.includes(d)))-Number(a.domains?.some(d=>domains.includes(d))));
  return 'Related: [[' + (pages[0]?.id || 'index') + '|' + (pages[0]?.title || 'Context Index') + ']]';
}
function withRecovery(body,failed,replacement) {
  const lines = body.trimEnd().split('\n');
  let heading = lines.findIndex(line=>/^#{1,6}\s+(?:Verified )?Steps\s*$/i.test(line));
  if (heading === -1) {lines.push('','## Verified Steps','');heading=lines.length-2;}
  let end = heading + 1;
  while (end < lines.length && !/^#{1,6}\s/.test(lines[end])) end++;
  const index = failed ? lines.findIndex((line,i)=>i>heading && i<end && line.includes(failed)) : -1;
  if (index >= 0) lines[index]=lines[index].replace(failed,()=>replacement);
  else if (!lines.slice(heading+1,end).some(l=>l.includes(replacement))) {
    const count=lines.slice(heading+1,end).filter(l=>/^\s*(\d+[.)]|[-*])\s/.test(l)).length;
    lines.splice(end,0,(count+1)+'. '+replacement,'');
  }
  return lines.join('\n');
}
function eventState(db) {
  db.exec('CREATE TABLE IF NOT EXISTS compiled_events(id TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS trace_steps(id INTEGER PRIMARY KEY, event_id TEXT UNIQUE, session TEXT, vault TEXT, tool TEXT, action TEXT, evidence TEXT, domains TEXT); CREATE TABLE IF NOT EXISTS failed_steps(page_id TEXT PRIMARY KEY, action TEXT, session TEXT)');
}
export function processEvent(db,input) {
  const clean = redactObject(input);
  const e = {...clean.value,id:clean.value.id || randomUUID()};
  const kind = e.type || e.eventType;
  if (!kind) throw new Error('Missing event type');
  eventState(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = compile(db,e,kind,clean.redactedCount);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
function compile(db,e,kind,redactedCount) {
  if (db.prepare('SELECT id FROM compiled_events WHERE id=?').get(e.id)) return {duplicate:true};
  const vault = resolveVault(e), session = String(e.sessionId || e.session_id || '');
  ensureVault(vault.vaultDir,vault);
  const domains = unique([...(e.domains || []),...(e.hosts || []),e.domain,...domainsIn(details(e))]);
  const saved = [], changed = new Map();
  const save = (v,data) => {
    const p = savePage(v.vaultDir,{...data,...v});
    saved.push(p);changed.set(v.vaultDir,v);
    return p;
  };
  if (kind === 'user_teaching') {
    const rule = e.prompt || e.promptText || e.text || e.rule || e.signal?.extractedRule || '';
    if (rule.trim() && !looksPasted(rule)) {
      const signal = detectTeachingSignal(rule);
      const title = e.title || e.signal?.suggestedTitle || signal.suggestedTitle || rule.slice(0,90);
      const slug = slugify(e.slug || title);
      const type = e.pageType === 'knowledge' ? 'knowledge' : 'playbook';
      const previous = listVaultPages(vault.vaultDir,vault).find(p=>p.slug===slug && p.type===type);
      const norm = t => String(t).toLowerCase().replace(/\s+/g,' ').trim();
      // Already taught (same rule on the same page): no rewrite, no new evidence file.
      if (!(previous && norm(previous.body).includes(norm(rule)))) {
        const source = evidence(vault,'corrections',e);
        const allDomains = unique([...domains,...signal.suspectedDomains,...previous?.domains || []]);
        const added = type === 'playbook' ? withRecovery(previous?.body || '# ' + title,'',rule) : (previous?.body || '# ' + title) + '\n\n' + rule;
        save(vault,{slug,title,type,status:'verified',body:previous ? added : added + '\n\n' + related(vault,slug,allDomains),domains:allDomains,triggers:unique([...(previous?.triggers || []),...(e.triggers || []),title]),evidence:unique([...(previous?.evidence || []),source])});
      }
    }
  } else if (kind === 'trace_step') {
    // Only steps that can become a workflow are kept; every other tool call leaves no file
    // behind (one raw JSON per tool call was most of the vault's size and index).
    const tool = String(e.tool || e.toolName || e.tool_name || ''), action=details(e);
    let response = e.toolResponse ?? e.tool_response ?? e.outputPreview;
    if (typeof response === 'string') {
      try {response = JSON.parse(response);} catch {}
    }
    const failed = e.ok===false || e.success===false || e.error || e.status==='failed' || e.interrupted ||
      response?.isError || response?.interrupted || Number(response?.exitCode || response?.exit_code || 0)!==0;
    if (session && !failed && action && /bash|shell|terminal|command|(?:^|_)cli(?:$|_)|exec|browser|playwright|preview|navigate/i.test(tool)) {
      const source = evidence(vault,'traces',compactTrace(e));
      db.prepare('INSERT OR IGNORE INTO trace_steps(event_id,session,vault,tool,action,evidence,domains) VALUES(?,?,?,?,?,?,?)').run(e.id,session,vault.vaultDir,tool,action,source,JSON.stringify(domains));
    }
  } else if (kind === 'post_compact' || kind === 'session_complete') {
    const steps = session ? db.prepare('SELECT * FROM trace_steps WHERE session=? AND vault=? ORDER BY id').all(session,vault.vaultDir) : [];
    if (steps.length >= 3) {
      const title=e.title || 'Session workflow ' + session;
      const slug=slugify(e.slug || title), hosts=unique(steps.flatMap(s=>JSON.parse(s.domains)));
      // Auto-captured command lists stay drafts (shown in the graph, never auto-injected) until the user promotes one.
      save(vault,{type:'playbook',title,slug,status:'draft',tags:['auto-captured'],triggers:[title],domains:hosts,tools:unique(steps.map(s=>s.tool)),body:'# '+title+'\n\n## Verified Steps\n\n'+steps.map((s,i)=>(i+1)+'. '+s.tool+' — '+s.action).join('\n')+'\n\n'+related(vault,slug,hosts),evidence:steps.map(s=>s.evidence)});
    }
    const summary=e.compact_summary || e.compactSummary;
    if (typeof summary === 'string' && summary.trim()) {
      const lines=summary.trim().split(/(?<=[.!?])\s+|\n+/);
      const decisions=lines.filter(line=>/\b(decid\w*|cho[os]\w*|architect\w*|because|design|store[ds]?|schema|persist\w*)\b/i.test(line));
      const title='Architecture notes '+(session || digest(e.id));
      save(vault,{type:'knowledge',title,status:'draft',tags:['auto-captured'],body:'# '+title+'\n\n'+(decisions.length?decisions:lines).join('\n\n')+'\n\n'+related(vault,slugify(title),domains),evidence:[evidence(vault,'traces',e)]});
    }
    if (kind === 'session_complete' && vault.scope === 'project') {
      try {const r = refreshRepoSnapshot(e.projectDir || path.dirname(vault.vaultDir)); if (r.page) {saved.push(r.page);changed.set(vault.vaultDir,vault);}} catch {}
    }
    if (session && (steps.length>=3 || kind==='session_complete')) db.prepare('DELETE FROM trace_steps WHERE session=? AND vault=?').run(session,vault.vaultDir);
  } else if (kind === 'repo_refresh') {
    if (vault.scope === 'project') {
      const r = refreshRepoSnapshot(e.projectDir || path.dirname(vault.vaultDir),{force:!!e.force});
      if (r.page) {saved.push(r.page);changed.set(vault.vaultDir,vault);}
    }
  } else if ((kind==='tool_failure' || kind==='tool_recovery') && !e.isInterrupt) {
    const ids = unique([...(e.pageIds || []),e.playbookId,e.pageId,e.activePlaybookId]);
    const rows = db.prepare("SELECT * FROM pages WHERE type='playbook' AND (scope='personal' OR project_id=?)").all(vault.projectId);
    const explicit = rows.filter(row=>ids.includes(row.id));
    const candidates = explicit.length ? explicit : rows.filter(row=>JSON.parse(row.domains_json).some(d=>domains.includes(d)));
    const row = candidates.length === 1 ? candidates[0] : null;
    if (row) {
      const page = readPageByPath(row.file_path,{vaultDir:row.vault_dir});
      const target = {vaultDir:page.vaultDir,scope:page.scope,projectId:page.projectId};
      const previous = db.prepare('SELECT * FROM failed_steps WHERE page_id=?').get(page.id);
      const action = details(e), failed = details({input:e.failedInput || previous?.action || ''});
      if (kind==='tool_failure') {
        save(target,{...page.frontmatter,body:page.body,status:'drifted',logDetail:'Failed step: '+action+' '+(e.error || ''),evidence:unique([...page.evidence,evidence(target,'runs',e)])});
        db.prepare('INSERT OR REPLACE INTO failed_steps(page_id,action,session) VALUES(?,?,?)').run(page.id,action,session);
      } else if (page.status==='drifted' && (!previous || session===previous.session) && action && action!==failed && e.ok!==false && e.success!==false && !e.error) {
        save(target,{...page.frontmatter,status:'verified',last_verified_at:new Date().toISOString(),body:withRecovery(page.body,failed,action),evidence:unique([...page.evidence,evidence(target,'runs',e)])});
        db.prepare('DELETE FROM failed_steps WHERE page_id=?').run(page.id);
      }
    }
  }
  for (const [dir,meta] of changed) syncVaultToDb(db,dir,meta);
  recordTelemetry(db,{...e,type:kind,projectId:e.projectId || vault.projectId,redactedCount:(e.redactedCount || 0)+redactedCount});
  db.prepare('INSERT INTO compiled_events(id) VALUES(?)').run(e.id);
  return {processed:true,pages:saved};
}
export function runLint(db,{projectDir}={}) {
  const root=projectRoot(projectDir), id=getProjectId(root);
  syncAllVaults(db,root);
  const rows=db.prepare("SELECT * FROM pages WHERE (project_id=? OR scope='personal') AND type IN ('knowledge','playbook')").all(id);
  const stalePages=[],driftedPlaybooks=[],orphans=[],unresolvedLinks=[];
  const changed=new Map();
  for (const row of rows) {
    const p=readPageByPath(row.file_path,{vaultDir:row.vault_dir});
    if (p.type==='playbook' && p.status==='drifted') driftedPlaybooks.push(p.id);
    if (p.type!=='knowledge' || !p.anchors?.length) continue;
    const stale=p.anchors.some(a=>{
      const current=anchorVersion(root,a), previous=p.frontmatter.anchorCommits?.[a];
      if (!current) return true;
      if (previous) return previous!==current;
      // Older pages may have anchors but no captured commit.
      const verified=Date.parse(p.frontmatter.last_verified_at || p.frontmatter.updated_at || '');
      return !Number.isFinite(verified) || fs.statSync(path.resolve(root,a.split(':')[0])).mtimeMs>verified;
    });
    if (stale) {
      stalePages.push(p.id);
      if (p.status!=='stale') {
        savePage(p.vaultDir,{...p.frontmatter,body:p.body,status:'stale'});
        changed.set(p.vaultDir,{scope:p.scope,projectId:p.projectId});
      }
    }
  }
  for (const [dir,meta] of changed) syncVaultToDb(db,dir,meta);
  const graph=buildGraph(db);
  const nodes=new Map(graph.nodes.map(n=>[n.id,n]));
  const relevant=new Set(rows.map(r=>r.id)), linked=new Set();
  for (const e of graph.edges) {
    if (e.kind!=='wikilink' || nodes.get(e.source)?.type==='index') continue;
    if (relevant.has(e.source) && nodes.get(e.target)?.unresolved) unresolvedLinks.push({source:e.source,target:nodes.get(e.target).title});
    else if (e.source!==e.target && nodes.get(e.target)?.type!=='index') {linked.add(e.source);linked.add(e.target);}
  }
  for (const id of relevant) if (!linked.has(id)) orphans.push(id);
  return {stalePages,driftedPlaybooks,orphans,unresolvedLinks,checkedCount:rows.length};
}
