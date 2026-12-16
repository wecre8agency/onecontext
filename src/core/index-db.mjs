import {terms as queryTerms} from './terms.mjs';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { getOneContextHome, getPersonalVaultDir, getProjectVaultDir, getProjectId, listProjects, listTeamVaultDirs, projectRoot } from './paths.mjs';
import { listVaultPages } from './wiki.mjs';
import { slugify } from './markdown.mjs';
import { parseRelations } from './relations.mjs';
import { redactObject, redactText } from './redactor.mjs';

export function openIndexDb(dbPath = path.join(getOneContextHome(),'index.sqlite')) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath),{recursive:true,mode:0o700});
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;");
  db.exec("CREATE TABLE IF NOT EXISTS pages (id TEXT PRIMARY KEY, slug TEXT, title TEXT, type TEXT, scope TEXT, project_id TEXT, status TEXT, file_path TEXT, vault_dir TEXT, domains_json TEXT, triggers_json TEXT, anchors_json TEXT, evidence_json TEXT, tags_json TEXT, wikilinks_json TEXT, updated_at TEXT, body TEXT, tools_json TEXT); CREATE INDEX IF NOT EXISTS vault_pages ON pages(vault_dir);");
  db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(id UNINDEXED,title,triggers,domains,tags,body)');
  db.exec('CREATE TABLE IF NOT EXISTS telemetry_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, event_type TEXT, project_id TEXT, bytes_in INTEGER, bytes_out INTEGER, est_tokens_saved INTEGER, redactions_count INTEGER, cache_safe INTEGER, detail_json TEXT)');
  return db;
}
function pageWriter(db) {
    const insert = db.prepare('INSERT INTO pages (id,slug,title,type,scope,project_id,status,file_path,vault_dir,domains_json,triggers_json,anchors_json,evidence_json,tags_json,wikilinks_json,updated_at,body,tools_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const fts = db.prepare('INSERT INTO pages_fts(id,title,triggers,domains,tags,body) VALUES (?,?,?,?,?,?)');
  return page => {
      const fields = ['domains','triggers','anchors','evidence','tags','wikilinks'].map(key => JSON.stringify(page[key] || []));
      insert.run(page.id,page.slug,page.title,page.type,page.scope,page.projectId,page.status,page.filePath,page.vaultDir,...fields,page.updated_at || '',page.body,JSON.stringify(page.tools || []));
      fts.run(page.id,page.title,(page.triggers || []).join(' '),(page.domains || []).join(' '),(page.tags || []).join(' '),page.body);
    }
}
export function indexFreshPage(db, page) {
  if (!db.prepare('SELECT 1 FROM pages WHERE id=?').get(page.id)) pageWriter(db)(page);
}
export function syncVaultToDb(db,vaultDir,meta = {}) {
  const dir = path.resolve(vaultDir);
  db.exec('SAVEPOINT sync_vault');
  try {
    const pages = listVaultPages(dir,{...meta,includeRaw:true});
    db.prepare('DELETE FROM pages_fts WHERE id IN (SELECT id FROM pages WHERE vault_dir=?)').run(dir);
    db.prepare('DELETE FROM pages WHERE vault_dir=?').run(dir);
    const write = pageWriter(db);
    for (const page of pages) write(page);
    db.exec('RELEASE sync_vault');
    return pages.length;
  } catch (err) { db.exec('ROLLBACK TO sync_vault; RELEASE sync_vault'); throw err; }
}
export function syncAllVaults(db,projectDir) {
  let count = syncVaultToDb(db,getPersonalVaultDir(),{scope:'personal'});
  const projects = new Map(listProjects().map(p => [p.id,p.rootPath]));
  if (projectDir || process.env.ONECONTEXT_PROJECT_DIR) projects.set(getProjectId(projectDir),projectRoot(projectDir));
  for (const [projectId,dir] of projects) count += syncVaultToDb(db,getProjectVaultDir(dir),{scope:'project',projectId});
  for (const t of listTeamVaultDirs()) count += syncVaultToDb(db,t.dir,{scope:'team',projectId:t.id});
  return count;
}
function record(r) {
  return { id:r.id, slug:r.slug, title:r.title, type:r.type, scope:r.scope, projectId:r.project_id,status:r.status, filePath:r.file_path,vaultDir:r.vault_dir,
    domains:JSON.parse(r.domains_json),triggers:JSON.parse(r.triggers_json),tags:JSON.parse(r.tags_json),tools:JSON.parse(r.tools_json || '[]'), updated_at:r.updated_at };
}
function domainName(str) {
  if (!str) return '';
  try {return new URL(str.includes('://') ? str : 'https://' + str).hostname.toLowerCase();} catch {return String(str).toLowerCase();}
}
export function searchPages(db,{ query = '',domain,tool,scope,projectId,type,limit = 6 } = {}) {
  const cleaned = redactText(query).text.trim().toLowerCase();
  const tokens = [...new Set(cleaned.match(/[\p{L}\p{N}]+/gu) || [])].slice(0,40);
  const host = domainName(domain);
  const filters = [], args = [];
  for (const [column,value] of [['scope',scope],['type',type]]) {
    if (value && value !== 'all') {filters.push(column + '=?');args.push(value);}
  }
  if (projectId) { filters.push(scope === 'project' ? 'project_id=?' : "(scope IN ('personal','team') OR project_id=?)"); args.push(projectId); }
  const candidates = [], candidateArgs = [];
  // Meaningful terms only (no "the/how/to"), matched by stem prefix so "tests" finds "test"
  // and "databases" finds "database". Falls back to raw tokens for all-stopword queries.
  const stems = [...new Set(queryTerms(cleaned))].slice(0,24);
  if (stems.length || tokens.length) {
    candidates.push('SELECT id,-bm25(pages_fts,0,8,6,4,3,1) AS relevance FROM pages_fts WHERE pages_fts MATCH ?');
    candidateArgs.push(stems.length ? stems.map(t => '"' + t.replace(/"/g,'') + '"*').join(' OR ') : tokens.map(t => '"' + t + '"').join(' OR '));
  }
  if (host) { candidates.push('SELECT id,0 FROM pages WHERE EXISTS(SELECT 1 FROM json_each(domains_json) WHERE lower(value)=?)'); candidateArgs.push(host); }
  if (tool) { candidates.push('SELECT id,0 FROM pages WHERE EXISTS(SELECT 1 FROM json_each(tools_json) WHERE lower(value)=?)'); candidateArgs.push(String(tool).toLowerCase()); }
  if (!candidates.length) return [];
  const sql = 'WITH hits(id,relevance) AS MATERIALIZED (' + candidates.join(' UNION ALL ') + ') SELECT p.*, (SELECT max(relevance) FROM hits WHERE hits.id=p.id) AS relevance FROM pages p WHERE id IN (SELECT id FROM hits)' + filters.map(f => ' AND ' + f).join('');
  const rows = db.prepare(sql).all(...candidateArgs,...args);
  return rows.map(r => {
    const page = record(r);
    const domainHit = host && page.domains.some(d => domainName(d) === host);
    const trigger = cleaned && page.triggers.some(t => cleaned.includes(t.toLowerCase()) && t);
    const toolHit = tool && page.tools.some(t => t.toLowerCase() === String(tool).toLowerCase());
    const score = r.relevance + (domainHit ? 20 : 0) + (trigger ? 32 : 0) + (toolHit ? 5 : 0) + (cleaned === page.title.toLowerCase() ? 20 : 0);
    const pos = tokens.length ? r.body.toLowerCase().indexOf(tokens[0]) : 0;
    const start = Math.max(0,pos-45);
    return {...page, score, snippet:r.body.slice(start,start+240).replace(/\s+/g,' ').trim()};
  }).sort((a,b) => b.score-a.score || a.id.localeCompare(b.id)).slice(0,Math.min(100,Math.max(0,Number(limit) || 0)));
}

/** One clean line of plain text from a page body: no title heading, no Markdown syntax, at most 180 chars. */
export function bodyExcerpt(body,title='',max=180) {
  const lines=String(body || '').replace(/\r\n?/g,'\n').split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  const first=/^#\s+(.*)$/.exec(lines[0] || '');
  if (first && first[1].trim().toLowerCase()===String(title || '').trim().toLowerCase()) lines.shift();
  const text=lines.join('\n')
    .replace(/^\s*(`{3,}|~{3,}).*$/gm,' ')
    .replace(/!?\[\[([^\]\n|]+?)(?:\|([^\]\n]+?))?\]\]/g,(_,target,alias)=>alias || target)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1')
    .replace(/^\s{0,3}>\s?\[![\w-]+\][+-]?\s*/gm,'')
    .replace(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm,(_,h)=>/[.:!?]$/.test(h) ? h : h+':')
    .replace(/^\s{0,3}(?:>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/gm,'')
    .replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/gm,' ')
    .replace(/[*_~=`|]+/g,' ')
    .replace(/\s+/g,' ').trim();
  return text.length>max ? text.slice(0,max-1).trimEnd()+'…' : text;
}
/** Relationship label derived only from the stored edge kind and the two endpoint node types. */
function edgeLabel(kind,source,target) {
  if (kind==='evidence') return 'cites evidence';
  if (kind==='domain') return 'same domain';
  if (source?.type==='index') return 'indexes';
  if (target?.unresolved) return 'unresolved link';
  if (source?.type==='playbook' && target?.type==='knowledge') return 'uses';
  if (source?.type==='playbook' && target?.type==='playbook') return 'calls';
  return 'references';
}
function projectNameLookup() {
  let projects=[];
  try {projects=listProjects();} catch {/* unreadable registry: fall back to ids */}
  return new Map(projects.map(p=>[p.id,p.name || path.basename(String(p.rootPath || '')) || p.id]));
}
export function projectNameFor(scope,projectId,names=projectNameLookup()) {
  return scope==='personal' ? 'Personal Vault' : (names.get(projectId) || projectId || 'Project');
}

export function buildGraph(db,{vault='all',focusId=null,depth='all',type='all',status='all'}={}) {
  const rows = db.prepare('SELECT id, slug, title, type, scope, project_id, status, file_path, vault_dir, domains_json, triggers_json, tags_json, tools_json, anchors_json, updated_at, wikilinks_json, evidence_json, body FROM pages ORDER BY id').all();
  const projectNames = projectNameLookup();
  const nodes = new Map(), groups = new Map(), links = new Map(), edges = new Map();
  const domains = new Map();
  const addEdge = (source,target,kind,domain) => {
    const key = JSON.stringify([source,target,kind]);
    let edge = edges.get(key);
    if (!edge) { edge = kind==='domain' ? {source,target,kind,domains:[]} : {source,target,kind}; edges.set(key,edge); }
    if (domain && !edge.domains.includes(domain)) edge.domains.push(domain);
  };
  const arrayLength = (json) => { try { const v = JSON.parse(json || '[]'); return Array.isArray(v) ? v.length : 0; } catch { return 0; } };
  for (const row of rows) {
    const node = record(row);
    if (vault !== 'all' && vault !== (node.scope === 'personal' ? 'personal' : 'project:' + node.projectId)) continue;
    node.excerpt = bodyExcerpt(row.body,node.title);
    node.anchorsCount = arrayLength(row.anchors_json);
    nodes.set(node.id,node);
    if (!groups.has(node.vaultDir)) groups.set(node.vaultDir,new Map());
    const group = groups.get(node.vaultDir);
    for (const key of [node.id.toLowerCase(),node.slug.toLowerCase(),slugify(node.slug),slugify(node.title)]) {
      if (!group.has(key)) group.set(key,node.id);
    }
    links.set(node.id,{wikilinks:JSON.parse(row.wikilinks_json),evidence:JSON.parse(row.evidence_json),relations:new Map(parseRelations(row.body).map(r=>[r.target.toLowerCase(),r.label]))});
    for (const domain of new Set(node.domains.map(domainName).filter(Boolean))) {
      const key = node.vaultDir + '\n' + domain;
      const others = domains.get(key) || [];
      for (const id of others) addEdge(id,node.id,'domain',domain);
      others.push(node.id); domains.set(key,others);
    }
  }
  const globalIds = new Map([...nodes.keys()].map(id => [id.toLowerCase(),id]));
  function connect(node,target,kind,relation) {
    const group = groups.get(node.vaultDir);
    const clean = target.trim().replace(/^\.\//,'');
    let id = globalIds.get(clean.toLowerCase()) || group.get(clean.toLowerCase());
    if (!id && kind === 'wikilink') id = group.get(slugify(clean.replace(/\.md$/i,'')));
    if (!id) {
      const base = node.scope === 'personal' ? 'personal' : 'project:' + node.projectId;
      id = base + ':unresolved:' + (kind === 'evidence' ? clean : slugify(clean));
      if (!nodes.has(id)) nodes.set(id,{id,slug:slugify(clean),title:clean,type:kind==='evidence'?'raw':'unresolved',scope:node.scope,projectId:node.projectId,status:'unresolved',unresolved:true,domains:[],triggers:[],tags:[],filePath:null,excerpt:'',anchorsCount:0});
    }
    addEdge(node.id,id,kind);
    if (relation) edges.get(JSON.stringify([node.id,id,kind])).relation = relation;
  }
  for (const [id,refs] of links) {
    const node = nodes.get(id);
    for (const link of refs.wikilinks) connect(node,link.target,'wikilink',refs.relations.get(String(link.target).trim().toLowerCase()));
    for (const raw of refs.evidence) connect(node,raw,'evidence');
  }
  for (const node of nodes.values()) {
    node.projectName = projectNameFor(node.scope,node.projectId,projectNames);
    // Each vault's hub is its index page; label it with the vault's name, not a generic "Context Index".
    if (node.type === 'index') node.title = node.scope === 'personal' ? 'Personal' : node.projectName;
  }
  // Raw evidence is only worth drawing when a page cites it; uncited trace files are clutter.
  const cited = new Set([...edges.values()].filter(e => e.kind === 'evidence').map(e => e.target));
  let keep = new Set([...nodes.values()].filter(n => (type === 'all' || n.type === type) && (status === 'all' || n.status === status) && (n.type !== 'raw' || cited.has(n.id))).map(n => n.id));
  let visible = [...edges.values()].filter(e => keep.has(e.source) && keep.has(e.target));
  const hops = Number(depth);
  if (focusId && [1,2].includes(hops)) {
    const seen = new Set(keep.has(focusId) ? [focusId] : []);
    let frontier = new Set(seen);
    for (let i=0;i<hops;i++) {
      const next = new Set();
      for (const {source,target} of visible) {
        if (frontier.has(source) && !seen.has(target)) next.add(target);
        if (frontier.has(target) && !seen.has(source)) next.add(source);
      }
      for (const id of next) seen.add(id);
      frontier = next;
    }
    keep = seen;
    visible = visible.filter(e => keep.has(e.source) && keep.has(e.target));
  }
  // Every annotation below is computed from (source node, target node, stored kind) only: nothing is invented.
  visible = visible.map(e => ({...e,directed:e.kind !== 'domain',label:e.relation || edgeLabel(e.kind,nodes.get(e.source),nodes.get(e.target)),detail:e.kind === 'domain' ? (e.domains || []).join(', ') : null}));
  const back = new Map([...keep].map(id=>[id,new Set()])), out = new Map([...keep].map(id=>[id,new Set()]));
  for (const {source,target} of visible) {back.get(target).add(source); out.get(source).add(target);}
  const selected = [...keep].map(id => ({...nodes.get(id), degree:new Set([...back.get(id),...out.get(id)]).size,backlinksCount:back.get(id).size,outlinksCount:out.get(id).size}));
  const obj = map => Object.fromEntries([...map].map(([id,ids])=>[id,[...ids]]));
  const count = (k,v) => selected.filter(n=>n[k]===v).length;
  return {nodes:selected,edges:visible,backlinks:obj(back),outlinks:obj(out),focusId,depth,stats:{totalNodes:selected.length,totalEdges:visible.length,knowledgeCount:count('type','knowledge'),playbookCount:count('type','playbook'),rawCount:count('type','raw'),staleCount:count('status','stale'),driftedCount:count('status','drifted')}};
}
export function recordTelemetry(db,input) {
  const e = redactObject(input).value;
  return db.prepare('INSERT INTO telemetry_events(ts,event_type,project_id,bytes_in,bytes_out,est_tokens_saved,redactions_count,cache_safe,detail_json) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(e.ts || new Date().toISOString(),e.event_type || e.eventType || e.type || 'event',e.project_id ?? e.projectId ?? null,e.bytes_in ?? e.bytesIn ?? e.bytesBefore ?? 0,e.bytes_out ?? e.bytesOut ?? e.bytesAfter ?? 0,e.est_tokens_saved ?? e.estTokensSaved ?? 0,e.redactions_count ?? e.redactionsCount ?? e.redactedCount ?? 0,(e.cache_safe ?? e.cacheSafe ?? true) ? 1 : 0, JSON.stringify(e.detail ?? e.details ?? {}));
}
export function getTelemetrySummary(db,projectId) {
  const sql = 'SELECT count(*) AS totalEvents,coalesce(sum(bytes_in),0) AS bytesIn,coalesce(sum(bytes_out),0) AS bytesOut,coalesce(sum(est_tokens_saved),0) AS estTokensSaved,coalesce(sum(redactions_count),0) AS redactionsCount,coalesce(sum(cache_safe),0) AS cacheSafeEvents FROM telemetry_events';
  return {...db.prepare(sql + (projectId ? ' WHERE project_id=?' : '')).get(...(projectId ? [projectId] : []))};
}

/** Bytes → tokens, the same ratio the firewall uses (≈4 bytes per token for English text and code). */
export const BYTES_PER_TOKEN = 4;
const toTokens = (bytes) => Math.round((Number(bytes) || 0) / BYTES_PER_TOKEN);
/**
 * The token meter, from recorded events only (nothing estimated beyond bytes ÷ 4):
 *  - saved: what the Token Firewall trimmed from large tool outputs (bytes before vs after),
 *  - added: what OneContext injected as context (session index, prompt briefs, playbook reminders),
 *  - without / with OneContext: the tool output the model would have read, vs what it read plus what was added.
 */
export function getSavings(db, { since = null, projectId = null } = {}) {
  const where = (type) => {
    const c = ['event_type=?'], a = [type];
    if (since) { c.push('ts>=?'); a.push(since); }
    if (projectId) { c.push('project_id=?'); a.push(projectId); }
    return [' WHERE ' + c.join(' AND '), a];
  };
  const [fw, fa] = where('firewall'), [ij, ia] = where('context_injected');
  const f = db.prepare('SELECT count(*) AS n,coalesce(sum(bytes_in),0) AS bin,coalesce(sum(bytes_out),0) AS bout,coalesce(sum(est_tokens_saved),0) AS saved FROM telemetry_events' + fw).get(...fa);
  const i = db.prepare('SELECT count(*) AS n,coalesce(sum(bytes_out),0) AS bytes,min(ts) AS first FROM telemetry_events' + ij).get(...ia);
  const firstInjected = db.prepare("SELECT min(ts) AS t FROM telemetry_events WHERE event_type='context_injected'").get().t || null;
  const top = db.prepare('SELECT ts,bytes_in,bytes_out,est_tokens_saved,detail_json FROM telemetry_events' + fw + ' ORDER BY est_tokens_saved DESC LIMIT 5').all(...fa)
    .map((r) => { let d = {}; try { d = JSON.parse(r.detail_json || '{}'); } catch { /* ignore */ } return { ts: r.ts, tool: d.tool || null, tokensBefore: toTokens(r.bytes_in), tokensAfter: toTokens(r.bytes_out), tokensSaved: Number(r.est_tokens_saved) || 0 }; });
  const dayStart = new Date(Date.now() - 13 * 864e5).toISOString().slice(0, 10);
  const dayWhere = (type) => `SELECT substr(ts,1,10) AS day,sum(${type === 'firewall' ? 'est_tokens_saved' : 'bytes_out'}) AS v FROM telemetry_events WHERE event_type='${type}' AND ts>=?${projectId ? ' AND project_id=?' : ''} GROUP BY day`;
  const dargs = projectId ? [dayStart, projectId] : [dayStart];
  const daysSaved = new Map(db.prepare(dayWhere('firewall')).all(...dargs).map((r) => [r.day, Number(r.v) || 0]));
  const daysAdded = new Map(db.prepare(dayWhere('context_injected')).all(...dargs).map((r) => [r.day, toTokens(r.v)]));
  const daily = Array.from({ length: 14 }, (_, k) => { const day = new Date(Date.now() - (13 - k) * 864e5).toISOString().slice(0, 10); return { day, saved: daysSaved.get(day) || 0, added: daysAdded.get(day) || 0 }; });
  const saved = Number(f.saved) || 0, added = toTokens(i.bytes);
  const without = toTokens(f.bin), withOc = toTokens(f.bout) + added;
  return {
    since, projectId, bytesPerToken: BYTES_PER_TOKEN,
    saved: { tokens: saved, calls: f.n, tokensBefore: without, tokensAfter: toTokens(f.bout) },
    added: { tokens: added, injections: i.n, trackedSince: firstInjected },
    net: saved - added,
    withoutOneContext: without, withOneContext: withOc,
    percentSaved: without ? Math.round(((without - withOc) / without) * 1000) / 10 : 0,
    top, daily,
  };
}
/** One row per day (UTC) of firewall savings and injected context, for the long-term history (Pro). */
export function getDailySavings(db) {
  return db.prepare(`SELECT substr(ts,1,10) AS day,
      sum(CASE WHEN event_type='firewall' THEN est_tokens_saved ELSE 0 END) AS saved,
      sum(CASE WHEN event_type='context_injected' THEN bytes_out ELSE 0 END) AS added_bytes,
      sum(CASE WHEN event_type='firewall' THEN 1 ELSE 0 END) AS calls,
      sum(CASE WHEN event_type='context_injected' THEN 1 ELSE 0 END) AS injections
    FROM telemetry_events WHERE event_type IN ('firewall','context_injected') GROUP BY day ORDER BY day`).all()
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.day || ''))
    .map((r) => ({ day: r.day, saved: Number(r.saved) || 0, added: toTokens(r.added_bytes), calls: Number(r.calls) || 0, injections: Number(r.injections) || 0 }));
}
/** "Today" / "7d" / "30d" / "all" → ISO start time (local midnight for today). */
export function rangeSince(range) {
  const r = String(range || 'all').toLowerCase();
  if (r === 'today') { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString(); }
  const m = /^(\d+)d$/.exec(r);
  return m ? new Date(Date.now() - Number(m[1]) * 864e5).toISOString() : null;
}
/** One plain-text paragraph for the CLI, the MCP tool and the prompt hook. */
export function formatSavings(s, label = 'all time') {
  const k = (n) => (Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : Math.abs(n) >= 1e4 ? Math.round(n / 1e3) + 'k' : Math.abs(n) >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
  const lines = [
    `OneContext token meter (${label}):`,
    `- Saved: ${k(s.saved.tokens)} tokens trimmed from ${s.saved.calls} large tool outputs (${k(s.saved.tokensBefore)} → ${k(s.saved.tokensAfter)}; full output kept locally).`,
    `- Added: ${k(s.added.tokens)} tokens of recalled context in ${s.added.injections} injections${s.added.trackedSince ? ` (tracked since ${s.added.trackedSince.slice(0, 10)})` : ' (tracking starts now)'}.`,
    `- Net saved: ${k(s.net)} tokens. Without OneContext: ${k(s.withoutOneContext)} tokens; with OneContext: ${k(s.withOneContext)} (${s.percentSaved}% less).`,
    `Measured from real byte counts; tokens ≈ bytes ÷ ${s.bytesPerToken}.`,
  ];
  return lines.join('\n');
}
