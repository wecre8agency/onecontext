import fs from 'node:fs';
import path from 'node:path';
import { reviewDate, isPrivate } from './note-quality.mjs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { slugify, parseMarkdownPage, serializeMarkdownPage, extractWikilinks } from './markdown.mjs';
import { redactObject, redactText } from './redactor.mjs';
import { atomicWrite, withLock, getProjectId, getPersonalVaultDir } from './paths.mjs';
import { isRecallNoise, isJunkPage } from './recall-filter.mjs';

const dirs = ['raw/traces', 'raw/corrections', 'raw/runs', 'wiki/knowledge', 'wiki/playbooks'];
// Never committed with a vault: raw evidence, and the project map, which names this machine's folders and
// the (maybe private) projects around a repo that may itself be public. It is rebuilt on every machine.
const VAULT_IGNORE = ['raw/', 'archive/', '.onecontext-lock*', 'learn-state.json', 'wiki/knowledge/project-map.md',
  // What a session did, in the user's own words: scratch notes for this machine, never something to publish with the code.
  'wiki/playbooks/workflow-*.md','wiki/knowledge/decisions-*.md',
  // Rebuilt on every machine. The snapshot names the latest commit, so while it was tracked each commit made the repo dirty again.
  'wiki/knowledge/project-snapshot.md','wiki/log.md'];
const listFields = ['triggers', 'domains', 'tools', 'anchors', 'evidence', 'tags'];
const statuses = new Set(['verified','active','drifted','stale','draft']);
function metaFor(dir, meta = {}) {
  const scope = meta.scope || (path.resolve(dir) === getPersonalVaultDir() || path.basename(dir) === 'personal' ? 'personal' : 'project');
  const projectId = scope === 'personal' ? null : meta.projectId || getProjectId(path.dirname(path.resolve(dir)));
  return { scope, projectId };
}
function prefix({scope, projectId}) { return scope === 'personal' ? scope : scope === 'team' ? 'team:' + projectId : 'project:' + projectId; }
function initial(file, content) {
  try { fs.writeFileSync(file, content, { mode: 0o600, flag: 'wx' }); }
  catch (err) { if (err.code !== 'EEXIST') throw err; }
}
export function vaultPath(dir, relative) {
  const root = path.resolve(dir), target = path.resolve(root, relative);
  if (!target.startsWith(root + path.sep)) throw new Error('Invalid vault path');
  let current = root;
  for (const part of ['', ...path.relative(root, target).split(path.sep)]) {
    current = path.join(current, part);
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Vault symlink refused');
  }
  return target;
}
export function ensureVault(vaultDir, meta = {}) {
  const {scope} = metaFor(vaultDir, meta);
  for (const name of dirs) fs.mkdirSync(vaultPath(vaultDir, name), { recursive: true, mode: 0o700 });
  initial(vaultPath(vaultDir,'CLAUDE.md'), '# OneContext vault\n\nKeep redacted evidence in raw/. Write durable facts in wiki/knowledge/ and repeatable procedures in wiki/playbooks/. Link related pages with [[wikilinks]], cite raw evidence and verify steps before marking them verified.\n');
  initial(vaultPath(vaultDir,'wiki/index.md'), '# Context Index\n');
  initial(vaultPath(vaultDir,'wiki/log.md'), '# Wiki log\n');
  if (scope === 'project') {
    const ignore = vaultPath(vaultDir,'.gitignore');
    initial(ignore, VAULT_IGNORE.join('\n') + '\n');
    const existing = fs.readFileSync(ignore,'utf8');
    const missing = VAULT_IGNORE.filter(rule=>!existing.split(/\r?\n/).includes(rule));
    if (missing.length) fs.appendFileSync(ignore,'\n' + missing.join('\n') + '\n');
  }
}
export function readPageByPath(filePath, meta = {}) {
  const abs = path.resolve(filePath);
  let vaultDir = meta.vaultDir;
  if (!vaultDir) {
    let dir = path.dirname(abs);
    while (!['wiki','raw'].includes(path.basename(dir)) && dir !== path.dirname(dir)) dir = path.dirname(dir);
    if (dir === path.dirname(dir)) throw new Error('Page outside a vault');
    vaultDir = path.dirname(dir);
  }
  const rel = path.relative(vaultDir, abs);
  const raw = rel.startsWith('raw/'), index = rel === 'wiki/index.md';
  const rawMarkdown = redactText(fs.readFileSync(vaultPath(vaultDir, rel), 'utf8')).text;
  const parsed = raw || index ? {frontmatter: {}, body: rawMarkdown, wikilinks: raw ? [] : extractWikilinks(rawMarkdown)} : parseMarkdownPage(rawMarkdown);
  const {frontmatter: fm} = parsed;
  const identity = metaFor(vaultDir, {...fm, ...meta});
  const type = raw ? 'raw' : index ? 'index' : rel.startsWith('wiki/playbooks/') ? 'playbook' : 'knowledge';
  const slug = raw ? rel : index ? 'index' : path.basename(abs, '.md');
  const id = prefix(identity) + ':' + type + ':' + slug;
  return { ...fm, ...identity, id, slug, type, title: fm.title || (index ? 'Context Index' : path.basename(abs)), status: fm.status || 'verified', ...parsed, rawMarkdown, filePath: abs, vaultDir: path.resolve(vaultDir) };
}
function walk(dir, deep = false) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, {withFileTypes:true}).sort((a,b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const file = path.join(dir,entry.name);
    if (entry.isFile()) return [file];
    return deep && entry.isDirectory() ? walk(file, true) : [];
  });
}
export const isConflictCopy = name => /\.conflict-[^/]+\.md$/i.test(name);
export function listVaultPages(vaultDir, meta = {}) {
  const index = vaultPath(vaultDir,'wiki/index.md');
  const files = fs.existsSync(index) ? [index] : [];
  for (const name of ['wiki/knowledge','wiki/playbooks']) files.push(...walk(vaultPath(vaultDir,name)).filter(p => p.endsWith('.md') && !isConflictCopy(p)));
  if (meta.includeRaw === true) files.push(...walk(vaultPath(vaultDir,'raw'),true));
  const pages = files.map(file => readPageByPath(file,{ ...meta,vaultDir }));
  return meta.includeRaw === 'cited' ? pages.concat(citedRaw(vaultDir,pages,meta)) : pages;
}
const RAW_EXCERPT = 2000;
/**
 * The raw files some note names as its evidence, with a short excerpt. Everything else under raw/ (tool-output logs,
 * read snapshots) is reached by path, never by search: indexing it made the index 100 times larger than the notes.
 */
function citedRaw(vaultDir, pages, meta) {
  const out = [];
  for (const rel of new Set(pages.flatMap(p => p.evidence || []).map(e => path.normalize(String(e))))) {
    if (!rel.startsWith('raw' + path.sep)) continue;
    try {
      const page = readPageByPath(vaultPath(vaultDir,rel),{ ...meta,vaultDir });
      out.push({ ...page, body:String(page.body || '').slice(0,RAW_EXCERPT) });
    } catch { /* pruned since: the graph shows it as unresolved evidence */ }
  }
  return out;
}
function catalog(vaultDir, meta) {
  // Drawn as a topic tree: subtopics indented under their parent, so the index shows where
  // knowledge lives instead of a flat, ever-growing list.
  const lines = ['# Context Index',''];
  let len = lines.join('\n').length;
  // index.md is committed with the project: the drafts of single sessions are found by search, not listed here.
  const pages = listVaultPages(vaultDir, meta).filter(p => p.type !== 'index' && !(p.tags || []).includes('auto-captured'));
  const bySlug = new Map(pages.map(p => [p.slug, p]));
  const kids = new Map();
  const roots = [];
  for (const p of pages) {
    const parent = p.frontmatter?.parent;
    if (parent && bySlug.has(parent) && parent !== p.slug) (kids.get(parent) || kids.set(parent, []).get(parent)).push(p);
    else roots.push(p);
  }
  const order = (a, b) => (a.type === b.type ? 0 : a.type === 'knowledge' ? -1 : 1);
  const seen = new Set();
  const walk = (page, depth) => {
    if (seen.has(page.slug) || depth > 6) return;
    seen.add(page.slug);
    const label = page.title.replace(/[\n\r|\[\]]/g, ' ').slice(0,160);
    const line = '  '.repeat(depth) + '- [[' + page.slug + '|' + label + ']] · ' + page.type + ' · ' + page.status;
    if (len + line.length + 2 > 9500) return;
    lines.push(line); len += line.length + 1;
    for (const c of (kids.get(page.slug) || []).sort(order)) walk(c, depth + 1);
  };
  for (const r of roots.sort(order)) walk(r, 0);
  atomicWrite(vaultPath(vaultDir,'wiki/index.md'),lines.join('\n') + '\n');
}
/** Regenerate wiki/index.md after pages change outside savePage (e.g. a remote database pull). */
export function rebuildCatalog(vaultDir, meta = {}) { catalog(vaultDir, metaFor(vaultDir, meta)); }
function log(dir, op, title) {
  const stamp = new Date().toISOString().slice(0,16).replace('T',' ');
  fs.appendFileSync(vaultPath(dir,'wiki/log.md'), '\n## [' + stamp + '] ' + op + ' | ' + redactText(title).text.replace(/[\r\n]+/g,' ') + '\n');
}
export function anchorVersion(dir, anchor) {
  const name = String(anchor).split(':')[0];
  const root = path.resolve(dir), file = path.resolve(root,name);
  if (!file.startsWith(root + path.sep) || !fs.statSync(file,{throwIfNoEntry:false})?.isFile()) return null;
  const git = (...args) => execFileSync('git', ['-C', root, ...args], {encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:3000}).trim();
  try {
    const sha = git('--literal-pathspecs','log','-n','1','--format=%H','--',name);
    if (sha && !git('--literal-pathspecs','status','--porcelain','--',name)) return sha;
  } catch {}
  return 'mtime:' + fs.statSync(file).mtimeMs;
}
function persist(vaultDir, input, meta) {
  const fm = { ...input.frontmatter, ...input, ...meta };
  const type = fm.type || 'knowledge';
  if (!['playbook','knowledge'].includes(type)) throw new Error('Invalid page type');
  const slug = slugify(fm.slug || fm.title);
  const relative = (type === 'playbook' ? 'wiki/playbooks/' : 'wiki/knowledge/') + slug + '.md';
  const file = vaultPath(vaultDir,relative), existed = fs.existsSync(file);
  const old = existed ? readPageByPath(file, {vaultDir,...meta}) : null;
  const now = new Date().toISOString(), status = fm.status || old?.status || 'draft';
  if (!statuses.has(status)) throw new Error('Invalid page status');
  const fields = { id: prefix(meta) + ':' + type + ':' + slug, slug, title: String(fm.title || old?.title || slug), type, ...meta, status };
  for (const key of listFields) {
    const value = fm[key] ?? old?.frontmatter[key] ?? [];
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error('Invalid ' + key);
    fields[key] = value;
  }
  // Topic tree: the slug of the page this one is a subtopic of (same vault). '' clears it.
  const parent = fm.parent !== undefined ? fm.parent : old?.frontmatter.parent;
  if (parent && slugify(parent) !== slug) fields.parent = slugify(parent);
  // Provenance: 'starter' (seeded example), 'learned' (written by `onecontext learn`, with the
  // sha256 of the body it wrote so later hand edits are detected). A new body drops 'starter'.
  const origin = fm.origin !== undefined ? fm.origin : (old?.frontmatter.origin === 'starter' && input.body !== undefined && String(input.body).trim() !== String(old.body ?? '').trim() ? undefined : old?.frontmatter.origin);
  if (typeof origin === 'string' && origin) fields.origin = origin;
  const learnedHash = fm.learned_hash !== undefined ? fm.learned_hash : old?.frontmatter.learned_hash;
  if (fields.origin && typeof learnedHash === 'string' && learnedHash) fields.learned_hash = learnedHash;
  // Review date: after it passes, lint flags the page and recall marks it as possibly stale.
  const reviewBy = reviewDate(fm.review_by !== undefined ? fm.review_by : old?.frontmatter.review_by);
  if (reviewBy) fields.review_by = reviewBy;
  // Local-only: the page never leaves this machine (no cloud sync, team vault or remote mirror).
  if (isPrivate({ private: fm.private !== undefined ? fm.private : old?.frontmatter.private })) fields.private = 'local';
  fields.anchorCommits = Object.fromEntries(fields.anchors.map(anchor => [anchor, fm.anchorCommits?.[anchor] ?? (status==='verified' && old?.status!=='verified' ? undefined : old?.frontmatter.anchorCommits?.[anchor]) ?? anchorVersion(path.dirname(vaultDir),anchor)]));
  fields.last_verified_at = fm.last_verified_at || (status === 'verified' && old?.status !== 'verified' ? now : old?.frontmatter.last_verified_at || null);
  fields.updated_at = now;
  atomicWrite(file,serializeMarkdownPage(fields,input.body ?? old?.body ?? ''));
  catalog(vaultDir,meta);
  log(vaultDir,existed ? 'update' : 'create', fields.title + (input.logDetail ? ' | ' + input.logDetail : ''));
  return readPageByPath(file, { vaultDir, ...meta });
}
export function savePage(vaultDir, pageInput) {
  const parsed = typeof pageInput.rawMarkdown === 'string' ? parseMarkdownPage(pageInput.rawMarkdown) : {};
  const input = redactObject({...parsed.frontmatter, ...pageInput, body: pageInput.body ?? parsed.body}).value;
  const meta = metaFor(vaultDir, {...input.frontmatter,...input});
  ensureVault(vaultDir,meta);
  return withLock(vaultPath(vaultDir,'.onecontext-lock'),() => persist(vaultDir,input,meta));
}
export function deletePage(filePath,vaultDir) {
  const rel = path.relative(vaultDir,path.resolve(filePath));
  if (!/^wiki\/(?:knowledge|playbooks)\/[^/]+\.md$/.test(rel)) throw new Error('Only wiki pages can be deleted');
  return withLock(vaultPath(vaultDir,'.onecontext-lock'),() => {
    const page = readPageByPath(filePath,{vaultDir});
    fs.unlinkSync(vaultPath(vaultDir,rel)); catalog(vaultDir,page); log(vaultDir,'delete',page.title);
    return {deleted:true,id:page.id};
  });
}
export function writeRawArtifact(vaultDir,subdir,filename,content) {
  if (!['traces','corrections','runs'].includes(subdir) || /[/\\\0]/.test(filename) || !filename || ['.','..'].includes(filename)) throw new Error('Invalid raw artifact path');
  const safeName = redactText(filename).text;
  const original = typeof content === 'string' ? content : JSON.stringify(content);
  const clean = typeof content === 'string' ? redactText(content) : redactObject(content);
  const stored = clean.text ?? JSON.stringify(clean.value);
  const rawDir = vaultPath(vaultDir,'raw/' + subdir);
  fs.mkdirSync(rawDir,{recursive:true, mode:0o700});
  const relPath = path.join('raw',subdir,safeName), absPath = vaultPath(vaultDir,relPath);
  fs.writeFileSync(absPath,stored,{flag:'wx',mode:0o600});
  return {relPath,absPath,redactedCount:clean.redactedCount,originalBytes:Buffer.byteLength(original),storedBytes:Buffer.byteLength(stored)};
}
/**
 * Retention for raw evidence: traces and runs older than maxAgeDays, or beyond the newest
 * maxFiles, are deleted unless a page cites them. Corrections (user teachings) are kept.
 * Token Firewall output logs (raw/runs/*.log, one per trimmed tool output) are ranked on their own:
 * kept for maxAgeDays (14) and capped at the newest maxLogs (500), so they never push evidence out.
 */
export function pruneRaw(vaultDir,{maxAgeDays = 14,maxFiles = 150,maxLogs = 500,now = Date.now()} = {}) {
  const cited = new Set();
  try {for (const p of listVaultPages(vaultDir,{})) for (const ev of p.evidence || []) cited.add(path.normalize(String(ev)));} catch {return {removed:0};}
  let removed = 0;
  const groups = [['traces',f=>f.endsWith('.json') || f.endsWith('.md'),maxFiles],['runs',f=>f.endsWith('.json') || f.endsWith('.md'),maxFiles],['runs',f=>f.endsWith('.log'),maxLogs]];
  for (const [sub,match,cap] of groups) {
    const dir = path.join(vaultDir,'raw',sub);
    let files;
    try {files = fs.readdirSync(dir).filter(match).map(f=>({f,t:fs.statSync(path.join(dir,f)).mtimeMs}));} catch {continue;}
    files.sort((a,b)=>b.t-a.t);
    files.forEach(({f,t},i)=>{
      if (cited.has(path.join('raw',sub,f))) return;
      if (i >= cap || now - t > maxAgeDays * 864e5) {try {fs.rmSync(path.join(dir,f));removed++;} catch {}}
    });
  }
  return {removed};
}
/**
 * Move pages older versions saved by mistake (named after a session id, or pasted
 * agent/system text) out of wiki/ into <vault>/archive/. Nothing is deleted: move a
 * file back into wiki/ to restore it. Returns the archived titles.
 */
export function archiveJunkPages(vaultDir) {
  return archivePages(vaultDir, isJunkPage);
}
export function archivePages(vaultDir, eligible) {
  return withLock(vaultPath(vaultDir,'.onecontext-lock'), () => archiveLocked(vaultDir,eligible));
}
function archiveLocked(vaultDir,eligible) {
  const moved = [];
  const pages = listVaultPages(vaultDir,{});
  for (const page of pages) {
    if (!eligible(page) || !page.filePath) continue;
    const rel = path.relative(vaultPath(vaultDir,'wiki'),page.filePath);
    if (rel.startsWith('..')) continue;
    let dest = vaultPath(vaultDir,path.join('archive',rel));
    if (fs.existsSync(dest)) dest = dest.slice(0,-3) + '-' + randomUUID() + '.md';
    fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
    fs.renameSync(page.filePath,dest);
    moved.push(page.title);
    log(vaultDir,'archive',page.title);
  }
  if (moved.length) rebuildCatalog(vaultDir);
  return moved;
}
export function getCompactIndex(vaultDir,maxChars = 9000) {
  const file = vaultPath(vaultDir,'wiki/index.md');
  return fs.existsSync(file) ? redactText(fs.readFileSync(file,'utf8')).text.slice(0,Math.min(9500,Math.max(0,maxChars))) : '';
}
export function exportPlaybooksToClaudeSkills(vaultDir,targetSkillsDir) {
  const exported = [];
  const root = path.resolve(targetSkillsDir);
  const rootStat = fs.statSync(root,{throwIfNoEntry:false});
  if (rootStat && !rootStat.isDirectory()) throw new Error('Skills target is not a directory');
  if (!rootStat) fs.mkdirSync(root,{recursive:true,mode:0o700});
  const realRoot = fs.realpathSync(root);
  for (const page of listVaultPages(vaultDir,{})) {
    if (page.type !== 'playbook') continue;
    const name = 'onecontext-' + page.slug;
    if (page.status !== 'verified' || isRecallNoise(page)) {
      // Never export auto-captured or pasted junk; drop a copy an older version exported.
      if (isRecallNoise(page)) { try { vaultPath(realRoot,path.join(name,'SKILL.md')); fs.rmSync(path.join(root,name),{recursive:true,force:true}); } catch {} }
      continue;
    }
    vaultPath(realRoot,path.join(name,'SKILL.md'));
    const file = path.join(root,name,'SKILL.md');
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    atomicWrite(file,serializeMarkdownPage({name,description:page.title + (page.triggers.length ? '. Use for ' + page.triggers.join(', ') : '')},page.body));
    exported.push(file);
  }
  return {exported};
}
const STARTER_EXAMPLES = personal => personal ? [
  ['playbook','gmail-otp-fetch','Find your requested Gmail verification message','1. Open your signed-in inbox.\n2. Match the sender and request time.\n3. Complete your own verification in the requesting tab.\n\nSee [[browser-navigation-rules]].',['gmail otp','verification code'],['mail.google.com']],
  ['playbook','browser-navigation-rules','Browser navigation rules','1. Confirm the active tab and origin.\n2. Read the current page labels before choosing an action.\n3. Check the resulting page.\n\nSee [[daily-workflow-principles]].',['browser navigation'],['mail.google.com']],
  ['knowledge','daily-workflow-principles','Daily workflow principles','Capture the result and keep only the steps that reproduced it. For a recurring inbox task, see [[gmail-otp-fetch]].',['daily workflow'],[]]
] : [
  ['knowledge','architecture-overview','Architecture overview','Markdown is the source of truth. SQLite indexes can be rebuilt. Follow [[dev-runbook]] and record decisions in [[decision-log]].',['architecture'],[]],
  ['playbook','dev-runbook','Development runbook','1. Read the project manifest.\n2. Run the local tests.\n3. Record the outcome in [[decision-log]].',['run tests'],[]],
  ['knowledge','decision-log','Decision log','Keep raw evidence local and version the reviewed wiki pages. See [[architecture-overview]].',['project decisions'],[]]
];
const starterBody = (type, title, body) => '# ' + title + '\n\n' + (type === 'playbook' ? '## Verified Steps\n\n' : '') + body;
/** True for a seeded example page nobody has changed since (tagged or marked starter, body still the seed). */
export function isStarterPage(page) {
  if (!page) return false;
  const fm = page.frontmatter || {}, tags = Array.isArray(fm.tags) ? fm.tags : (Array.isArray(page.tags) ? page.tags : []);
  if (fm.origin !== 'starter' && !tags.includes('starter')) return false;
  const seed = [...STARTER_EXAMPLES(true), ...STARTER_EXAMPLES(false)].find(([type, slug]) => type === page.type && slug === page.slug);
  return !!seed && starterBody(seed[0], seed[2], seed[3]).trim() === String(page.body ?? '').trim();
}
export function seedStarterExamples(vaultDir, meta = {}) {
  const identity = metaFor(vaultDir,meta);
  ensureVault(vaultDir,identity);
  return withLock(vaultPath(vaultDir,'.onecontext-lock'),() => {
    if (listVaultPages(vaultDir,identity).some(p => p.type !== 'index')) return [];
    const personal = identity.scope === 'personal';
    const examples = STARTER_EXAMPLES(personal);
    const artifact = writeRawArtifact(vaultDir,'runs','starter-' + randomUUID() + '.md',personal ? 'Example review: verified the inbox origin, message sender and timestamp before continuing.' : 'Example design review: Markdown is durable. Search and graph data can be rebuilt locally.');
    return examples.map(([type,slug,title,body,triggers,domains]) => persist(vaultDir,{ type,slug,title,body: starterBody(type,title,body),status:'verified',triggers,domains,evidence:[artifact.relPath],tags:['starter'],origin:'starter' },identity));
  });
}
