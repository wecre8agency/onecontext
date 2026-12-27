import fs from 'node:fs';
import path from 'node:path';
import { cleanTitle, isMessyTitle, findNearDuplicate, reviewOverdue } from './note-quality.mjs';
import {createHash, randomUUID} from 'node:crypto';
import {redactObject,redactText} from './redactor.mjs';
import {slugify} from './markdown.mjs';
import {refreshStructure} from './structure.mjs';
import {registerProject,getOneContextHome,getPersonalVaultDir,getProjectVaultDir,projectRoot,getProjectId,deletedVault} from './paths.mjs';
import {ensureVault,listVaultPages,readPageByPath,savePage,writeRawArtifact,anchorVersion} from './wiki.mjs';
import {eventTransaction} from './event-store.mjs';
import {noteRows,syncVaultToDb,syncAllVaults,buildGraph,recordTelemetry,indexFreshPage} from './index-db.mjs';
import {refreshRepoSnapshot} from './repo-snapshot.mjs';
import {readTeaching} from './teaching.mjs';
import {saveToTopic,findTopic,topicPages} from './topics.mjs';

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
/** A lasting rule, preference or workflow the user states (see teaching.mjs), not a one-off task or a bug report. */
export function detectTeachingSignal(promptText) {
  const rule = redactText(promptText).text.trim();
  const isTeaching = !looksPasted(rule) && readTeaching(rule).strength === 'strong';
  const title = rule.replace(/^(?:please\s+)?(?:from now on|going forward|next time|remember how to|remember to|keep in mind)[,:\s]+/i,'').split(/\n/)[0].slice(0,90);
  return {isTeaching,confidence:isTeaching ? 0.95 : 0,extractedRule:isTeaching ? rule : '',suspectedDomains:domainsIn(rule),suggestedTitle:isTeaching ? title : ''};
}
function resolveVault(e) {
  let dir = e.projectDir;
  const gone = dir && deletedVault(dir); // its notes go to the vault above, else to the personal one
  if (gone) dir = null;
  if (!dir && (gone || e.cwd)) {
    let candidate = path.resolve(gone ? e.projectDir : e.cwd);
    while (candidate !== path.dirname(candidate)) {
      if (gone && getProjectVaultDir(candidate) === path.resolve(getOneContextHome())) break;
      if (fs.existsSync(path.join(getProjectVaultDir(candidate),'wiki'))) {dir=candidate;break;}
      candidate = path.dirname(candidate);
    }
  }
  if (!dir && !gone && (e.scope === 'project' || process.env.ONECONTEXT_PROJECT_DIR)) {dir=projectRoot(); if (deletedVault(dir)) dir=null;}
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

// ---------------------------------------------------------------- workflow relevance
const MAX_WORKFLOW_STEPS = 15;
// Commands that only look around (read, list, search, probe) say nothing about how a task
// is done, so they never become workflow steps.
const READ_ONLY = new Set(('ls ll la cat bat head tail less more grep egrep fgrep rg ag ack find fd awk echo printf pwd cd pushd popd wc which whereis type file stat du df tree sleep true false '
  + 'date env printenv whoami id uname history jq yq sort uniq cut tr diff cmp od xxd hexdump ps top lsof test [ man help realpath dirname basename readlink md5 md5sum shasum sha256sum column nl clear exit source export set unset alias').split(' '));
const READ_ONLY_SUB = {
  git: /^(config\s+(--list|-l|\S+\s*$)|status|log|diff|show|branch\s*$|branch\s+-(a|v|r|l)|remote(\s+-v)?\s*$|rev-parse|config\s+--get|ls-files|ls-remote|blame|describe|shortlog|reflog|fetch|stash\s+list|tag\s*$|tag\s+-l)/,
  npm: /^(view|v|info|ls|list|outdated|ping|whoami|config\s+get|search|help|root|prefix|doctor|audit\s*$)/,
  pnpm: /^(ls|list|outdated|why)/, yarn: /^(list|info|why)/,
  gh: /^(\S+\s+(view|list|status|diff|checks)|api\s+(?!.*-X\s*(POST|PUT|PATCH|DELETE)))/,
  onecontext: /^(status|search|help|lint|brief)/, oc: /^(status|search|help|lint|brief)/,
  docker: /^(ps|images|logs|inspect)/, kubectl: /^(get|describe|logs)/, brew: /^(list|info|search)/,
};
function clipStep(text) {
  const t = String(text || '').replace(/\s+/g,' ').trim();
  return t.length > 160 ? t.slice(0,159) + '…' : t;
}
const SHELL_WORDS = new Set('for while until if then else elif fi do done case esac function in local return break continue'.split(' '));
/** Split a shell line at an operator, but never inside quotes (sed 's/a/b/;s/c/d/' is one command). */
function splitShell(text, operator) {
  const out = ['']; let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) { if (ch === '\\' && quote === '"') { out[out.length - 1] += ch + (text[++i] ?? ''); continue; } if (ch === quote) quote = ''; }
    else if (ch === '\\') { out[out.length - 1] += ch + (text[++i] ?? ''); continue; }
    else if (ch === '"' || ch === "'") quote = ch;
    else { const m = operator.exec(text.slice(i, i + 2)); if (m) { out.push(''); i += m[0].length - 1; continue; } }
    out[out.length - 1] += ch;
  }
  return out.map(s => s.trim());
}
// A sentence that says a choice was made. Words like "store", "design" or "because" are in most sentences of a summary:
// counting those filed stray facts (150 lines from 45 real summaries, now 10) into verified pages that are committed.
const DECISION = /\b(?:decided (?:to|on|that|against|not)|(?:the |our |final )decision(?: is| was|:)|agreed (?:to|on|that)|settled on|opted (?:for|to)|went with|(?:we|they|user|team|i) (?:also )?(?:chose|picked)|chose .{3,80} (?:over|because|instead of))\b/i;
// Saving, moving and publishing files happens in every session; it is not what makes a workflow worth keeping.
const ROUTINE = /^(?:git\s+(?:add|commit|push|pull|checkout|switch|merge|branch|stash|restore|rebase|clone|init|config|rm|mv)|mkdir|cp|mv|rm|rmdir|touch|chmod|ln|kill|pkill|killall)\b/;
/** The part of a shell command worth replaying, or '' when it only reads or probes. */
export function meaningfulCommand(command) {
  let c = String(command || '');
  if (/^\s*\{\s*"command"\s*:/.test(c)) return '';
  c = c.replace(/<<-?\s*['"]?(\w+)['"]?[\s\S]*$/, '<<…');                 // heredoc bodies
  const parts = [];
  for (let seg of splitShell(c, /^(?:&&|\|\||;|\n)/)) {
    seg = splitShell(seg, /^\|/)[0];                                          // a pipeline is judged by its first command
    seg = seg.replace(/\s*\d?>>?\s*(?:&\d|\S+)/g,'').replace(/\s*<\s*\S+/g,'').trim();   // redirects
    seg = seg.replace(/^(?:\w+=\S*\s+)+/,'').replace(/^(?:sudo|time|timeout\s+\S+|nohup|exec)\s+/,'').trim();
    if (!seg || seg === '<<…') continue;
    const [bin, ...rest] = seg.split(/\s+/);
    const name = path.basename(bin), args = rest.join(' ');
    if (!/^[\w@.+-]*[a-z][\w@.+-]*$/i.test(name) || SHELL_WORDS.has(name)) continue; // a fragment, not a command
    if (READ_ONLY.has(name)) continue;
    if (name === 'sed' || seg.includes('/tmp/') || /^\{\s*"command"\s*:/.test(seg)) continue;
    if (READ_ONLY_SUB[name]?.test(args)) continue;
    if (/^(node|python3?|deno|bun|ruby|perl)$/.test(name) && /^(-e|-p|-c|--check|--version|-v)\b/.test(args)) continue;
    if (/(^|\s)(--version|-v|--help|-h)$/.test(args) && rest.length === 1) continue;
    if (name === 'curl' && !/(-X\s*(POST|PUT|PATCH|DELETE)|(^|\s)(-d|--data\S*|-F|--form\S*|-T|--upload-file)\b)/.test(args)) continue;
    if (name === 'open' || name === 'osascript') continue;
    parts.push(seg);
  }
  return parts.length ? clipStep(parts.join(' && ')) : '';
}
function commandSummary(actions) {
  const heads = unique(actions.map(a => String(a).replace(/[`]/g,'').split(/\s+/).slice(0,2).join(' ')));
  return heads.slice(0,3).join(', ');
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
/** Work just finished or the code moved: a new package or repo shows up in the project structure now. */
function relink(vault,changed) {
  try {for (const c of refreshStructure(path.dirname(vault.vaultDir))?.changed || []) changed.set(c.vaultDir,{...c,scope:'project'});} catch {}
}
export function processEvent(db,input) {
  const clean = redactObject(input);
  const e = {...clean.value,id:clean.value.id || randomUUID()};
  const kind = e.type || e.eventType;
  if (!kind) throw new Error('Missing event type');
  return eventTransaction(db, events => compile(db,e,kind,clean.redactedCount,events));
}
function compile(db,e,kind,redactedCount,events) {
  if (events.seen(e.id)) return {duplicate:true};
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
      const title = e.title || cleanTitle(e.signal?.suggestedTitle || signal.suggestedTitle || rule.slice(0,90)).title || rule.slice(0,90);
      const slug = slugify(e.slug || title);
      const type = e.pageType === 'knowledge' ? 'knowledge' : 'playbook';
      const previous = listVaultPages(vault.vaultDir,vault).find(p=>p.slug===slug && p.type===type);
      const norm = t => String(t).toLowerCase().replace(/\s+/g,' ').trim();
      // No page named and none with this title: put the rule INTO the page it belongs to
      // (a fitting playbook or topic), instead of a new page per sentence.
      let routed = null;
      if (!previous && !e.title && !e.slug) {
        const r = saveToTopic(vault.vaultDir,vault,{lines:[rule],text:rule,types:['knowledge','playbook'],allowNewTopic:false,minLinesForSubtopic:Infinity,
          domains:unique([...domains,...signal.suspectedDomains]),evidence:[evidence(vault,'corrections',e)],logDetail:'rule taught'});
        if (r.page) {routed=r; if (r.action !== 'unchanged') {saved.push(r.page);changed.set(vault.vaultDir,vault);}}
      }
      // Already taught (same rule on the same page): no rewrite, no new evidence file.
      if (!routed && !(previous && norm(previous.body).includes(norm(rule)))) {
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
    const browser = /browser|playwright|preview|navigate/i.test(tool);
    const step = session && !failed && action ? (browser ? clipStep(action) : /bash|shell|terminal|command|(?:^|_)cli(?:$|_)|exec/i.test(tool) ? meaningfulCommand(action) : '') : '';
    if (step) {
      const source = evidence(vault,'traces',compactTrace(e));
      events.trace(e.id,session,vault.vaultDir,tool,step,source,JSON.stringify(browser ? domains : []));
    }
  } else if (kind === 'post_compact' || kind === 'session_complete') {
    const steps = session ? events.steps(session,vault.vaultDir) : [];
    // Name what a session saves after what it was about (session title, else its first real
    // prompt, else its main commands), never after its id, so agents can tell what it is.
    const named = clean => String(clean || '').replace(/\s+/g,' ').trim().slice(0,80);
    const sessionName = named(e.title) || named(e.sessionTitle) || named(e.topic);
    const topic = named(e.topic);
    const seen = new Set(), kept = [];
    for (const st of steps) {
      if (seen.has(st.action) || !meaningfulCommand(st.action)) continue;
      seen.add(st.action);
      kept.push(st);
    }
    if (kept.length >= 3 && kept.filter(st => !st.action.split(' && ').every(a => ROUTINE.test(a))).length >= 2) {
      const title = sessionName || 'Workflow: ' + commandSummary(kept.map(st=>st.action));
      const slug = slugify(e.slug || 'workflow ' + title);
      const previous = listVaultPages(vault.vaultDir,vault).find(p=>p.slug===slug && p.type==='playbook');
      const oldSteps = previous ? (String(previous.body).match(/^\d+\.\s+.*$/gm) || []).map(l=>l.replace(/^\d+\.\s+/,'')) : [];
      const fresh = kept.map(st=>'`'+st.action.replace(/`/g,"'")+'`').filter(x=>!oldSteps.includes(x));
      const all = [...oldSteps,...fresh].slice(0,MAX_WORKFLOW_STEPS);
      if (!previous || (previous.status === 'draft' && previous.tags?.includes('auto-captured') && !previous.last_verified_at && fresh.length)) {
        const hosts = unique([...(previous?.domains || []),...kept.flatMap(st=>JSON.parse(st.domains))]);
        const where = vault.scope === 'project' ? ' in `' + path.basename(path.dirname(vault.vaultDir)) + '`' : '';
        const parentTopic = previous?.frontmatter?.parent ? {slug:previous.frontmatter.parent} : findTopic(topicPages(vault.vaultDir,vault),[title,topic,...kept.map(st=>st.action)].join(' ')).page;
        const lines = ['# '+title,'','Auto-captured from a session'+where+' on '+new Date().toISOString().slice(0,10)+'. Draft: these steps ran successfully but were not reviewed; check before relying on them.',''];
        if (parentTopic) lines.push('Part of [['+parentTopic.slug+']].','');
        if (topic && topic !== title) lines.push('**Goal:** '+topic,'');
        lines.push('## Steps','',...all.map((x,i)=>(i+1)+'. '+x),'',related(vault,slug,hosts));
        save(vault,{type:'playbook',title,slug,status:'draft',tags:['auto-captured'],...(parentTopic ? {parent:parentTopic.slug} : {}),triggers:unique([title,topic,...(previous?.triggers || [])]).slice(0,6),domains:hosts,
          tools:unique([...(previous?.tools || []),...kept.map(st=>st.tool)]),body:lines.join('\n'),evidence:unique([...(previous?.evidence || []),...kept.map(st=>st.evidence)]).slice(-MAX_WORKFLOW_STEPS)});
      }
    }
    const summary=e.compact_summary || e.compactSummary;
    if (typeof summary === 'string' && summary.trim()) {
      // Only real decisions are kept; a compaction with none saves nothing.
      const decisions=unique(summary.trim().split(/(?<=[.!?])\s+|\n+/).map(l=>l.replace(/^\s*(?:[-*]|\d+[.)])\s*/,'').trim())
        .filter(l=>l.length>=20 && l.length<=400 && !looksPasted(l) && DECISION.test(l))).slice(0,12);
      // Each decision goes INTO the topic it is about (e.g. Architecture › Backend), marked as
      // auto-captured; only decisions no topic fits land on the session's own decisions page.
      const day=new Date().toISOString().slice(0,10), proof=decisions.length ? evidence(vault,'traces',{id:e.id,ts:e.ts,type:e.type,sessionId:session,decisions}) : null;
      const unplaced=[];
      for (const d of decisions) {
        const r=saveToTopic(vault.vaultDir,vault,{lines:[d+' _(auto, '+day+')_'],text:d,allowNewTopic:false,minLinesForSubtopic:Infinity,evidence:[proof],logDetail:'decision'});
        if (!r.page) unplaced.push(d);
        else if (r.action==='updated') {saved.push(r.page);changed.set(vault.vaultDir,vault);}
      }
      decisions.splice(0,decisions.length,...unplaced);
      if (decisions.length) {
        const title=sessionName ? 'Decisions: '+sessionName : 'Decisions '+new Date().toISOString().slice(0,10);
        const slug=slugify(title);
        const previous=listVaultPages(vault.vaultDir,vault).find(p=>p.slug===slug && p.type==='knowledge');
        const norm=t=>String(t).toLowerCase().replace(/\s+/g,' ').trim();
        const fresh=decisions.filter(d=>!norm(previous?.body || '').includes(norm(d)));
        if (fresh.length) {
          const base=previous ? String(previous.body).split(/\n## Related/)[0].trimEnd() : '# '+title+'\n\nDecisions recorded while compacting a session (auto-captured draft).';
          save(vault,{type:'knowledge',title,slug,status:'draft',tags:['auto-captured'],triggers:unique([title,topic]),
            body:base+'\n\n'+fresh.map(d=>'- '+d).join('\n')+'\n\n'+related(vault,slug,domains),
            evidence:unique([...(previous?.evidence || []),proof])});
        }
      }
    }
    if (kind === 'session_complete' && vault.scope === 'project') {
      try {const r = refreshRepoSnapshot(e.projectDir || path.dirname(vault.vaultDir)); if (r.page) {saved.push(r.page);changed.set(vault.vaultDir,vault);}} catch {}
      relink(vault,changed);
    }
    if (session && (kept.length>=3 || kind==='session_complete')) events.clear(session,vault.vaultDir);
  } else if (kind === 'repo_refresh') {
    if (vault.scope === 'project') {
      const r = refreshRepoSnapshot(e.projectDir || path.dirname(vault.vaultDir),{force:!!e.force});
      if (r.page) {saved.push(r.page);changed.set(vault.vaultDir,vault);}
      relink(vault,changed);
    }
  } else if ((kind==='tool_failure' || kind==='tool_recovery') && !e.isInterrupt) {
    const ids = unique([...(e.pageIds || []),e.playbookId,e.pageId,e.activePlaybookId]);
    const rows = noteRows(db).filter(r=>r.type==='playbook' && (r.scope==='personal' || (vault.projectId && r.project_id===vault.projectId)));
    const explicit = rows.filter(row=>ids.includes(row.id));
    const candidates = explicit.length ? explicit : rows.filter(row=>JSON.parse(row.domains_json).some(d=>domains.includes(d)));
    const row = candidates.length === 1 ? candidates[0] : null;
    if (row) {
      const page = readPageByPath(row.file_path,{vaultDir:row.vault_dir});
      const target = {vaultDir:page.vaultDir,scope:page.scope,projectId:page.projectId};
      const previous = events.failed(page.id);
      const action = details(e), failed = details({input:e.failedInput || previous?.action || ''});
      if (kind==='tool_failure') {
        save(target,{...page.frontmatter,body:page.body,status:'drifted',logDetail:'Failed step: '+action+' '+(e.error || ''),evidence:unique([...page.evidence,evidence(target,'runs',e)])});
        events.fail(page.id,action,session);
      } else if (page.status==='drifted' && (!previous || session===previous.session) && action && action!==failed && e.ok!==false && e.success!==false && !e.error) {
        save(target,{...page.frontmatter,status:'verified',last_verified_at:new Date().toISOString(),body:withRecovery(page.body,failed,action),evidence:unique([...page.evidence,evidence(target,'runs',e)])});
        events.forget(page.id);
      }
    }
  }
  for (const [dir,meta] of changed) syncVaultToDb(db,dir,meta);
  recordTelemetry(db,{...e,type:kind,projectId:e.projectId || vault.projectId,redactedCount:(e.redactedCount || 0)+redactedCount});
  events.mark(e.id);
  return {processed:true,pages:saved};
}
export function runLint(db,{projectDir}={}) {
  const root=projectRoot(projectDir), id=getProjectId(root);
  syncAllVaults(db,root);
  const rows=noteRows(db).filter(r=>r.scope==='personal' || r.project_id===id);
  const stalePages=[],driftedPlaybooks=[],orphans=[],unresolvedLinks=[],reviewDue=[],messyTitles=[],duplicates=[];
  const changed=new Map(), byVault=new Map();
  for (const row of rows) {
    const p=readPageByPath(row.file_path,{vaultDir:row.vault_dir});
    if (!byVault.has(p.vaultDir)) byVault.set(p.vaultDir,[]);
    if (p.frontmatter.origin!=='starter' && !/^(?:project-snapshot|project-map|index)$/.test(p.slug)) byVault.get(p.vaultDir).push(p);
    if (reviewOverdue(p)) reviewDue.push({id:p.id,title:p.title,reason:'review date '+p.frontmatter.review_by+' passed'});
    if (isMessyTitle(p.title)) { const c=cleanTitle(p.title); if (c.changed) messyTitles.push({id:p.id,title:p.title,reason:'suggest: '+c.title}); }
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
  // Same fact saved twice under different titles (each pair once).
  const paired=new Set();
  for (const pages of byVault.values()) for (const p of pages) {
    const d=findNearDuplicate(pages.filter(x=>x.type===p.type),{title:p.title,text:p.body,slug:p.slug});
    if (!d) continue;
    const key=[p.id,d.page.id].sort().join('|');
    if (paired.has(key)) continue; paired.add(key);
    duplicates.push({id:p.id,title:p.title+'  ~  '+d.page.title,reason:Math.round(d.score*100)+'% alike; merge with: onecontext teach --into '+d.page.slug+' ...'});
  }
  return {stalePages,driftedPlaybooks,orphans,unresolvedLinks,reviewDue,messyTitles,duplicates,checkedCount:rows.length};
}
