import { BYTES_PER_TOKEN, toTokens, savingsTotals, addProxy, dayKey } from './savings-totals.mjs';
import { draftPenalty, fuzzyMatcher, prefixMatch, searchableText } from './search.mjs';
import { searchTerms } from './terms.mjs';
import { sqliteDriver } from './sqlite.mjs';
import { JsonIndex, pageRow, jsonDaily, jsonSavings } from './json-index.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { getOneContextHome, getPersonalVaultDir, getProjectVaultDir, getProjectId, listProjects, listTeamVaultDirs, projectFamily, projectRoot } from './paths.mjs';
import { listVaultPages } from './wiki.mjs';
import { slugify } from './markdown.mjs';
import { parseRelations } from './relations.mjs';
import { redactObject, redactText } from './redactor.mjs';

export function openIndexDb(dbPath = path.join(getOneContextHome(),'index.sqlite'), options = {}) {
  if (typeof dbPath === 'object') { options = dbPath; dbPath = options.dbPath || path.join(getOneContextHome(),'index.sqlite'); }
  const DatabaseSync = options.forceFallback ? null : sqliteDriver();
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath),{recursive:true,mode:0o700});
  if (!DatabaseSync) return new JsonIndex(dbPath === ':memory:' ? null : path.join(path.dirname(dbPath),'index-fallback.json'));
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA journal_size_limit=8388608;");
  db.exec("CREATE TABLE IF NOT EXISTS pages (id TEXT PRIMARY KEY, slug TEXT, title TEXT, type TEXT, scope TEXT, project_id TEXT, status TEXT, file_path TEXT, vault_dir TEXT, domains_json TEXT, triggers_json TEXT, anchors_json TEXT, evidence_json TEXT, tags_json TEXT, wikilinks_json TEXT, updated_at TEXT, body TEXT, tools_json TEXT); CREATE INDEX IF NOT EXISTS vault_pages ON pages(vault_dir);");
  db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(id UNINDEXED,title,triggers,domains,tags,body)');
  db.exec('CREATE TABLE IF NOT EXISTS telemetry_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, event_type TEXT, project_id TEXT, bytes_in INTEGER, bytes_out INTEGER, est_tokens_saved INTEGER, redactions_count INTEGER, cache_safe INTEGER, detail_json TEXT)');
  return db;
}
/** Give disk space back once a large part of the index is empty pages (VACUUM), and empty the write-ahead log. */
export function shrinkIndexDb(db, { minFreeBytes = 8 * 1024 * 1024 } = {}) {
  if (db instanceof JsonIndex) return false;
  // Up to 0.4.56 `learn` logged the bytes it read as context added to the agent, which overstated the meter's cost.
  try { db.exec("UPDATE telemetry_events SET event_type='repo_learned' WHERE event_type='context_injected' AND detail_json LIKE '%\"kind\":\"learn\"%'"); } catch { /* read-only */ }
  const pragma = name => Number(Object.values(db.prepare('PRAGMA ' + name).get() || {})[0]) || 0;
  // Full-text search keeps the words of deleted rows until its segments are merged: far more search data than text.
  try {
    const size = sql => Number(db.prepare(sql).get()?.n) || 0;
    const words = size('SELECT SUM(LENGTH(block)) n FROM pages_fts_data'), text = size('SELECT SUM(LENGTH(CAST(body AS BLOB))) n FROM pages');
    if (words >= minFreeBytes && words > text * 3) db.exec("INSERT INTO pages_fts(pages_fts) VALUES('optimize')");
  } catch { /* busy or read-only: next start */ }
  const free = pragma('freelist_count'), large = free * pragma('page_size') >= minFreeBytes && free >= pragma('page_count') * 0.3;
  try {
    if (large) db.exec('VACUUM');
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  } catch { return false; /* another process is reading: next start */ }
  return large;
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
export function getPageRow(db, id) {
  return db instanceof JsonIndex ? db.read().pages.find(p => p.id === id) : db.prepare('SELECT * FROM pages WHERE id=?').get(id);
}
export function noteRows(db) {
  return db instanceof JsonIndex ? db.read().pages.filter(p => ['knowledge','playbook'].includes(p.type))
    : db.prepare("SELECT * FROM pages WHERE type IN ('knowledge','playbook')").all();
}
export function matchingPageIds(db, term) {
  const rows = db instanceof JsonIndex ? db.read().pages.filter(p => [p.body,p.title,p.slug].some(s => s.toLowerCase().includes(term)))
    : db.prepare('SELECT id FROM pages WHERE instr(lower(body),?)>0 OR instr(lower(title),?)>0 OR instr(lower(slug),?)>0').all(term,term,term);
  return new Set(rows.map(p=>p.id));
}
export function indexFreshPage(db, page) {
  if (db instanceof JsonIndex) return db.update(data => {
    if (!data.pages.some(p => p.id === page.id)) data.pages.push(pageRow(page));
  });
  if (!db.prepare('SELECT 1 FROM pages WHERE id=?').get(page.id)) pageWriter(db)(page);
}
export function syncVaultToDb(db,vaultDir,meta = {}) {
  const dir = path.resolve(vaultDir);
  if (db instanceof JsonIndex) return db.update(data => {
    const rows = listVaultPages(dir,{...meta,includeRaw:'cited'}).map(pageRow);
    data.pages = data.pages.filter(p => p.vault_dir !== dir).concat(rows);
    return rows.length;
  });
  db.exec('SAVEPOINT sync_vault');
  try {
    const pages = listVaultPages(dir,{...meta,includeRaw:'cited'});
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
export function searchPages(db,{ query = '',domain,tool,scope,projectId,type,notesOnly = false,limit = 6 } = {}) {
  const cleaned = redactText(query).text.trim().toLowerCase();
  const {exact, related, words} = searchTerms(cleaned);
  const host = domainName(domain), toolName = String(tool || '').toLowerCase();
  const count = Math.min(100, Math.max(0, Number(limit) || 0));
  if (!count || (!exact.length && !host && !toolName)) return [];
  const filters = [], args = [];
  if (notesOnly) filters.push("type IN ('knowledge','playbook')");
  for (const [column,value] of [['scope',scope],['type',type]]) {
    if (value && value !== 'all') { filters.push(column + '=?'); args.push(value); }
  }
  // A project also sees the notes of the projects above and below it. Its own pages rank first, and a
  // page it has itself ("Dev runbook") hides the one with the same name in a project above.
  const { ancestors, descendants } = projectId && scope !== 'project' ? projectFamily(projectId) : { ancestors:[],descendants:[] };
  const family = projectId ? [projectId,...ancestors,...descendants] : [], above = new Set(ancestors);
  const own = above.size ? new Set(noteRows(db).filter(r => r.project_id === projectId).map(r => r.slug)) : null;
  if (projectId) { const ids = 'project_id IN (' + family.map(() => '?').join(',') + ')'; filters.push(scope === 'project' ? ids : "(scope IN ('personal','team') OR " + ids + ')'); args.push(...family); }
  const where = filters.length ? ' WHERE ' + filters.join(' AND ') : '';
  const hits = new Map(), now = Date.now();
  const tokens = new Set(cleaned.match(/[\p{L}\p{N}]+/gu) || []);
  function add(row, weight, relevance = 0) {
    if (hits.has(row.id) || (own && above.has(row.project_id) && own.has(row.slug))) return;
    const page = record(row);
    const domainHit = host && page.domains.some(d => domainName(d) === host);
    const toolHit = toolName && page.tools.some(t => t.toLowerCase() === toolName);
    if (!weight && !domainHit && !toolHit) return;
    const trigger = cleaned && page.triggers.some(t => t && (/^[\p{L}\p{N}]+$/u.test(t)
      ? tokens.has(t.toLowerCase()) : cleaned.includes(t.toLowerCase())));
    const title = page.title.toLowerCase();
    const strength = weight === 1 ? exact : related;
    const titleHit = weight >= 0.5 && prefixMatch(title, strength);
    const signal = (domainHit ? 20 : 0) + (trigger ? 32 : 0) + (toolHit ? 5 : 0)
      + (cleaned === title ? 20 : 0) + weight * (4 + (titleHit ? 8 : 0) + Math.min(4,relevance));
    const score = signal + draftPenalty(page, now) - (family.length > 1 && page.scope === 'project' && page.projectId !== projectId ? 6 : 0);
    const pos = words.length ? row.body.toLowerCase().indexOf(words[0]) : 0;
    const start = Math.max(0,pos-45);
    hits.set(page.id, {...page, score, signal, weight, snippet:row.body.slice(start,start+240).replace(/\s+/g,' ').trim()});
  }
  let pool;
  if (db instanceof JsonIndex) {
    pool = db.read().pages.filter(r => (!notesOnly || ['knowledge','playbook'].includes(r.type))
      && (!scope || scope === 'all' || r.scope === scope)
      && (!type || type === 'all' || r.type === type) && (!projectId || r.scope !== 'project' || family.includes(r.project_id)));
    for (const row of pool) {
      const text = searchableText(row);
      add(row, prefixMatch(text, exact) ? 1 : prefixMatch(text, related) ? 0.5 : 0);
    }
  } else {
    for (const [stems, weight] of [[exact,1],[related,0.5]]) {
      if (!stems.length) continue;
      const match = stems.map(t => '"' + t + '"' + (t.length < 3 ? '' : '*')).join(' OR ');
      const sql = 'SELECT p.*, -bm25(pages_fts,0,8,6,4,3,1) relevance FROM pages_fts JOIN pages p ON p.id=pages_fts.id WHERE pages_fts MATCH ?'
        + filters.map(f => ' AND ' + f).join('');
      for (const row of db.prepare(sql).all(match,...args)) add(row,weight,row.relevance);
    }
    for (const [column, value] of [['domains_json',host],['tools_json',toolName]]) {
      if (!value) continue;
      const sql = 'SELECT * FROM pages WHERE EXISTS(SELECT 1 FROM json_each('+column+') WHERE lower(value)=?)'
        + filters.map(f => ' AND ' + f).join('');
      for (const row of db.prepare(sql).all(value,...args)) add(row,0);
    }
  }
  if (hits.size < count && words.some(w => w.length >= 3)) {
    const fuzzy = fuzzyMatcher(words);
    pool ||= db.prepare('SELECT * FROM pages' + where + (where ? ' AND ' : ' WHERE ') + "type IN ('knowledge','playbook')").all(...args);
    for (const row of pool) {
      if (hits.has(row.id) || !['knowledge','playbook'].includes(row.type)) continue;
      const similarity = fuzzy(searchableText(row));
      if (similarity) add(row,0.4*similarity);
    }
  }
  // Prefer reviewed pages over scratch workflows, then exact matches over aliases and typos.
  const draft = p => Number(['draft','auto-captured'].includes(p.status));
  const tier = p => p.weight === 1 || !p.weight ? 2 : p.weight === 0.5 ? 1 : 0;
  return [...hits.values()].sort((a,b) => draft(a)-draft(b) || tier(b)-tier(a) || b.score-a.score || a.id.localeCompare(b.id)).slice(0,count);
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
  const rows = db instanceof JsonIndex ? [...db.read().pages].sort((a,b) => a.id < b.id ? -1 : 1) : db.prepare('SELECT * FROM pages ORDER BY id').all();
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
  const values = [e.ts || new Date().toISOString(),e.event_type || e.eventType || e.type || 'event',e.project_id ?? e.projectId ?? null,e.bytes_in ?? e.bytesIn ?? e.bytesBefore ?? 0,e.bytes_out ?? e.bytesOut ?? e.bytesAfter ?? 0,e.est_tokens_saved ?? e.estTokensSaved ?? 0,e.redactions_count ?? e.redactionsCount ?? e.redactedCount ?? 0,(e.cache_safe ?? e.cacheSafe ?? true) ? 1 : 0, JSON.stringify(e.detail ?? e.details ?? {})];
  if (db instanceof JsonIndex) return db.update(data => {
    const keys = ['ts','event_type','project_id','bytes_in','bytes_out','est_tokens_saved','redactions_count','cache_safe','detail_json'];
    data.events.push(Object.fromEntries(keys.map((k,i) => [k,values[i]])));
    return { changes:1, lastInsertRowid:data.events.length };
  });
  return db.prepare('INSERT INTO telemetry_events(ts,event_type,project_id,bytes_in,bytes_out,est_tokens_saved,redactions_count,cache_safe,detail_json) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(...values);
}
export function getTelemetrySummary(db,projectId) {
  if (db instanceof JsonIndex) {
    const events = db.read().events.filter(e => !projectId || e.project_id === projectId);
    const sum = key => events.reduce((n,e) => n + Number(e[key]), 0);
    return {totalEvents:events.length, bytesIn:sum('bytes_in'), bytesOut:sum('bytes_out'), estTokensSaved:sum('est_tokens_saved'), redactionsCount:sum('redactions_count'), cacheSafeEvents:sum('cache_safe')};
  }
  const sql = 'SELECT count(*) AS totalEvents,coalesce(sum(bytes_in),0) AS bytesIn,coalesce(sum(bytes_out),0) AS bytesOut,coalesce(sum(est_tokens_saved),0) AS estTokensSaved,coalesce(sum(redactions_count),0) AS redactionsCount,coalesce(sum(cache_safe),0) AS cacheSafeEvents FROM telemetry_events';
  return {...db.prepare(sql + (projectId ? ' WHERE project_id=?' : '')).get(...(projectId ? [projectId] : []))};
}

export { BYTES_PER_TOKEN };
/**
 * The token meter, from recorded events only (nothing estimated beyond bytes ÷ 4):
 *  - saved: what the Token Firewall trimmed from large tool outputs (bytes before vs after),
 *  - added: what OneContext injected as context (session index, prompt briefs, playbook reminders),
 *  - without / with OneContext: the tool output the model would have read, vs what it read plus what was added.
 */
export function getSavings(db, { since = null, projectId = null } = {}) {
  const stats = db instanceof JsonIndex ? jsonSavings(db.read().events, projectId, since) : sqliteSavings(db,projectId,since);
  const { f, i, p, firstInjected, activeSince } = stats;
  const top = stats.top
    .map((r) => { let d = {}; try { d = JSON.parse(r.detail_json || '{}'); } catch { /* ignore */ } return { ts: r.ts, tool: d.tool || null, tokensBefore: toTokens(r.bytes_in), tokensAfter: toTokens(r.bytes_out), tokensSaved: Number(r.est_tokens_saved) || 0 }; });
  const daily = lastDays().map((d) => { const day = dayKey(d), r = stats.days.get(day), byProxy = Number(r?.proxy) || 0; return { day, saved: (Number(r?.trimmed) || 0) + byProxy, added: toTokens(r?.added), byProxy }; });
  // Proxy savings are additive: with no proxy_compress events every firewall-era number is unchanged.
  // With them, both sides include the API calls the proxy handled: what it sent, plus what it saved.
  const base = savingsTotals(f, i, firstInjected);
  const savedByFirewall = base.saved.tokens, savedByProxy = Number(p.saved) || 0, proxySent = Math.round(Number(p.sent) || 0);
  const compacted = Number(p.compacted) || 0, links = Number(p.links) || 0, repeats = Number(p.repeats) || 0;
  return {
    since, projectId, bytesPerToken: BYTES_PER_TOKEN,
    ...addProxy(base, p),
    savedByFirewall, savedByProxy, proxyEvents: Number(p.n) || 0,
    proxy: { calls: Number(p.n) || 0, tokensSaved: savedByProxy, tokensBefore: proxySent + savedByProxy, tokensAfter: proxySent },
    // Value at API list prices, only for calls recorded with a known model. Not a bill: a subscription is a flat fee.
    money: { usd: Math.round((Number(p.usd) || 0) * 100) / 100, pricedCalls: Number(p.priced) || 0, calls: Number(p.n) || 0 },
    // Old outputs the agent had to fetch again after the proxy compacted them: the accuracy check on the savings.
    refetches: { count: links + repeats, links, repeats, compacted, rate: compacted ? Math.round(((links + repeats) / compacted) * 1000) / 10 : 0 },
    activeSince: activeSince || null,
    top, daily,
    // Folds the agent undid by reading the raw log: a high rate means the firewall cuts too much.
    rereads: { count: Number(stats.rereads) || 0, rate: f.n ? Math.round(((Number(stats.rereads) || 0) / Number(f.n)) * 1000) / 10 : 0 },
  };
}
/** Midnight of each of the last 14 days on this machine's own calendar, oldest first. */
const lastDays = () => Array.from({ length: 14 }, (_, k) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (13 - k)); return d; });
/**
 * Every trimmed output and recalled note as {ts, tokens, sessionId, agentId}: what measureSavings follows through the
 * session logs. agentId is null in the main chat, and undefined on events from before 0.4.60, which did not record it.
 */
export function getContextEvents(db, { projectId = null } = {}) {
  const rows = db instanceof JsonIndex ? db.read().events.filter((e) => ['firewall', 'context_injected'].includes(e.event_type) && (!projectId || e.project_id === projectId))
    : db.prepare("SELECT ts,event_type,bytes_out,est_tokens_saved,detail_json FROM telemetry_events WHERE event_type IN ('firewall','context_injected')" + (projectId ? ' AND project_id=?' : '')).all(...(projectId ? [projectId] : []));
  const out = { trimmed: [], recalled: [] };
  for (const r of rows) {
    let d = {}; try { d = JSON.parse(r.detail_json || '{}') || {}; } catch { /* ignore */ }
    const fw = r.event_type === 'firewall';
    out[fw ? 'trimmed' : 'recalled'].push({ ts: r.ts, tokens: fw ? Number(r.est_tokens_saved) || 0 : toTokens(r.bytes_out),
      sessionId: typeof d.sessionId === 'string' && d.sessionId ? d.sessionId : null, agentId: d.agentId === undefined ? undefined : d.agentId || null });
  }
  return out;
}
function sqliteSavings(db,projectId,since) {
  const where = (type) => {
    const c = ['event_type=?'], a = [type];
    if (since) { c.push('ts>=?'); a.push(since); }
    if (projectId) { c.push('project_id=?'); a.push(projectId); }
    return [' WHERE ' + c.join(' AND '), a];
  };
  const [fw, fa] = where('firewall'), [ij, ia] = where('context_injected'), [pw, pa] = where('proxy_compress');
  const f = db.prepare('SELECT count(*) AS n,coalesce(sum(bytes_in),0) AS bin,coalesce(sum(bytes_out),0) AS bout,coalesce(sum(est_tokens_saved),0) AS saved FROM telemetry_events' + fw).get(...fa);
  const i = db.prepare('SELECT count(*) AS n,coalesce(sum(bytes_out),0) AS bytes,min(ts) AS first FROM telemetry_events' + ij).get(...ia);
  const p = db.prepare(`SELECT count(*) AS n,coalesce(sum(est_tokens_saved),0) AS saved,
    coalesce(sum(coalesce(json_extract(detail_json,'$.sentTokens'),bytes_out/4.0)),0) AS sent,
    coalesce(sum(json_extract(detail_json,'$.usdSaved')),0) AS usd,count(json_extract(detail_json,'$.usdSaved')) AS priced,
    coalesce(sum(json_extract(detail_json,'$.outputsCompacted')),0) AS compacted,
    coalesce(sum(json_extract(detail_json,'$.linkOpens')),0) AS links,
    coalesce(sum(json_extract(detail_json,'$.repeatFetches')),0) AS repeats FROM telemetry_events` + pw).get(...pa);
  const firstInjected = db.prepare("SELECT min(ts) AS t FROM telemetry_events WHERE event_type='context_injected'").get().t || null;
  const activeSince = db.prepare("SELECT min(ts) AS t FROM telemetry_events WHERE event_type IN ('firewall','context_injected','proxy_compress')").get().t || null;
  const top = db.prepare('SELECT ts,bytes_in,bytes_out,est_tokens_saved,detail_json FROM telemetry_events' + fw + ' ORDER BY est_tokens_saved DESC LIMIT 5').all(...fa);
  const days = new Map(db.prepare(`SELECT date(ts,'localtime') AS day,
    sum(CASE event_type WHEN 'firewall' THEN est_tokens_saved ELSE 0 END) AS trimmed,
    sum(CASE event_type WHEN 'proxy_compress' THEN est_tokens_saved ELSE 0 END) AS proxy,
    sum(CASE event_type WHEN 'context_injected' THEN bytes_out ELSE 0 END) AS added
    FROM telemetry_events WHERE event_type IN ('firewall','proxy_compress','context_injected') AND ts>=?${projectId ? ' AND project_id=?' : ''} GROUP BY day`)
    .all(...[lastDays()[0].toISOString(), projectId].filter(Boolean)).map((r) => [r.day, r]));
  const [rw, ra] = where('fold_reread');
  const rereads = Number(db.prepare('SELECT count(*) AS n FROM telemetry_events' + rw).get(...ra).n) || 0;
  return {f, i, p, firstInjected, activeSince, top, days, rereads};
}
/** One row per day (UTC) of firewall savings and injected context, for the long-term history (Pro). */
export function getDailySavings(db) {
  const rows = db instanceof JsonIndex ? jsonDaily(db.read().events) : db.prepare(`SELECT substr(ts,1,10) AS day,
      sum(CASE WHEN event_type IN ('firewall','proxy_compress') THEN est_tokens_saved ELSE 0 END) AS saved,
      sum(CASE WHEN event_type='context_injected' THEN bytes_out ELSE 0 END) AS added_bytes,
      sum(CASE WHEN event_type='firewall' THEN 1 ELSE 0 END) AS calls,
      sum(CASE WHEN event_type='context_injected' THEN 1 ELSE 0 END) AS injections
    FROM telemetry_events WHERE event_type IN ('firewall','context_injected','proxy_compress') GROUP BY day ORDER BY day`).all();
  return rows.filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.day || ''))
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
  const k = (n) => (Math.abs(n) >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : Math.abs(n) >= 1e4 ? Math.round(n / 1e3) + 'k' : Math.abs(n) >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
  const u = s.use;
  const lines = [
    `OneContext token meter (${label}):`,
    `- Saved: ${k(s.saved.tokens)} tokens trimmed from ${s.saved.calls} large tool outputs (${k(s.saved.tokensBefore)} → ${k(s.saved.tokensAfter)}; full output kept locally).${u ? ` Left out of every later call: ${k(u.trimmed)}.` : ''}`,
    ...(s.savedByProxy > 0 ? [`- Proxy compressed: ${k(s.savedByProxy)} tokens across ${s.proxyEvents} API calls (tool schemas + stale context, counted on every call it was left out of).`] : []),
    ...(s.money?.pricedCalls > 0 ? [`- Worth about ${s.money.usd < 0 ? '-' : ''}$${Math.abs(s.money.usd).toFixed(2)} at API list prices, after cache re-write costs (${s.money.pricedCalls} of ${s.money.calls} proxied calls could be priced).`] : []),
    `- Added: ${k(s.added.tokens)} tokens of recalled context in ${s.added.injections} injections${s.added.trackedSince ? ` (tracked since ${s.added.trackedSince.slice(0, 10)})` : ' (tracking starts now)'}.${u ? ` Read again on every later call: ${k(u.recalled)}.` : ''}`,
    u ? `- Net saved: ${k(s.net)} tokens, ${s.percentSaved}% of the ${k(s.withoutOneContext)} your agents would have used without OneContext. They used ${k(u.used)}${u.since ? ` since ${dayKey(u.since)}, when OneContext started` : ''}.`
      : `- Net saved: ${k(s.net)} tokens. Without OneContext: ${k(s.withoutOneContext)} tokens; with OneContext: ${k(s.withOneContext)} (${s.percentSaved}% less).`,
    `Savings are measured from real byte counts (tokens ≈ bytes ÷ ${s.bytesPerToken})${u ? ', use from the agents\' own logs, both counted on every call' : ''}.`,
  ];
  if (s.rereads?.count > 0) lines.push(`Raw logs re-read after a fold: ${s.rereads.count} (${s.rereads.rate}% of trimmed outputs)${s.rereads.rate >= 15 ? ': high, the firewall may be cutting too much' : ''}.`);
  if (s.refetches?.compacted > 0) lines.push(`Fetched again after the proxy compacted it: ${s.refetches.count} of ${s.refetches.compacted} outputs (${s.refetches.rate}%)${s.refetches.rate >= 10 ? ': high, the proxy may be cutting too much' : ''}.`);
  return lines.join('\n');
}
