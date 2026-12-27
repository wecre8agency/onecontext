// Repo snapshot: a "Project snapshot" knowledge page built from the repository itself
// (manifest, README, layout, recent commits). Refreshed whenever git HEAD moves, so the
// project memory agents read at session start always matches the code on disk.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {registerProject,getProjectVaultDir,deletedVault} from './paths.mjs';
import {ensureVault,readPageByPath,savePage} from './wiki.mjs';
import {discoverChildRepos,groupsRepos,isPersonalFolder,isWorktree} from './discover.mjs';
import {getOneContextHome} from './toggle.mjs';
import {createHash} from 'node:crypto';

export const SNAPSHOT_SLUG = 'project-snapshot';
const HEAD_MARK = /<!-- onecontext:repo-head ([0-9a-f]{7,40}|none) -->/;
const SKIP_DIRS = new Set(['node_modules','.git','.onecontext','dist','build','out','.next','.turbo','coverage','.cache','vendor','target','__pycache__','.venv','venv']);

function git(dir,args) {
  try {return execFileSync('git',args,{cwd:dir,encoding:'utf8',timeout:2500,stdio:['ignore','pipe','ignore']}).trim();}
  catch {return '';}
}
function readJSON(file) {try {return JSON.parse(fs.readFileSync(file,'utf8'));} catch {return null;}}
function read(file,max = 20000) {try {return fs.readFileSync(file,'utf8').slice(0,max);} catch {return '';}}

/** Cheap HEAD lookup without spawning git (safe inside fast hooks). Returns null outside a git repo. */
export function readHead(projectDir) {
  try {
    let gitDir = path.join(projectDir,'.git');
    const st = fs.statSync(gitDir);
    if (st.isFile()) gitDir = path.resolve(projectDir,fs.readFileSync(gitDir,'utf8').replace(/^gitdir:\s*/,'').trim());
    const head = fs.readFileSync(path.join(gitDir,'HEAD'),'utf8').trim();
    if (!head.startsWith('ref:')) return head.slice(0,40);
    const ref = head.slice(4).trim();
    const loose = path.join(gitDir,ref);
    if (fs.existsSync(loose)) return fs.readFileSync(loose,'utf8').trim().slice(0,40);
    const common = fs.existsSync(path.join(gitDir,'commondir')) ? path.resolve(gitDir,fs.readFileSync(path.join(gitDir,'commondir'),'utf8').trim()) : gitDir;
    const commonLoose = path.join(common,ref);
    if (fs.existsSync(commonLoose)) return fs.readFileSync(commonLoose,'utf8').trim().slice(0,40);
    const packed = read(path.join(common,'packed-refs'),2_000_000).split('\n').find(l=>l.endsWith(' '+ref));
    return packed ? packed.split(' ')[0].slice(0,40) : null;
  } catch {return null;}
}

/**
 * A folder of repositories has no commit of its own, so its version is made of its folders and the
 * commit of every repo inside: the parent's snapshot follows its children. Null for any other folder.
 */
function workspaceHead(dir,repos = discoverChildRepos(dir)) {
  if (!groupsRepos(dir,repos)) return null;
  let names = [];
  try {names = fs.readdirSync(dir).filter(n=>!n.startsWith('.')).sort();} catch {}
  return createHash('sha1').update(JSON.stringify([names,repos.map(r=>[r.rel,readHead(r.dir)])])).digest('hex');
}
const currentHead = dir => readHead(dir) || workspaceHead(dir) || 'none';

function snapshotFile(projectDir) {return path.join(getProjectVaultDir(projectDir),'wiki','knowledge',SNAPSHOT_SLUG+'.md');}

/** The commit the current snapshot page was built from ('none' outside git), or null when there is no snapshot yet. */
export function snapshotHead(projectDir) {
  const m = HEAD_MARK.exec(read(snapshotFile(projectDir)));
  return m ? m[1] : null;
}
/** True when the snapshot is missing or was built from a different commit than HEAD. */
export function snapshotStale(projectDir) {
  const built = snapshotHead(projectDir);
  if (!built) return true;
  return built !== currentHead(projectDir);
}

function readmeSummary(dir) {
  const name = ['README.md','readme.md','README.markdown','README'].find(f=>fs.existsSync(path.join(dir,f)));
  if (!name) return {intro:'',headings:[]};
  const text = read(path.join(dir,name)).replace(/<!--[\s\S]*?-->/g,'').replace(/```[\s\S]*?```/g,'');
  const lines = text.split('\n');
  const headings = lines.filter(l=>/^#{2,3}\s+\S/.test(l)).map(l=>l.replace(/^#+\s+/,'').trim()).slice(0,14);
  const paras = text.split(/\n\s*\n/).map(p=>p.trim()).filter(p=>p && !/^#|^!\[|^\[!\[|^<|^\||^[-*]\s*$/.test(p));
  const intro = paras.slice(0,2).join('\n\n').replace(/\s+\n/g,'\n').slice(0,700);
  return {intro,headings};
}

function manifest(dir) {
  const out = [];
  const pkg = readJSON(path.join(dir,'package.json'));
  if (pkg) {
    out.push(`- **Package:** \`${pkg.name || path.basename(dir)}\`${pkg.version ? ' v'+pkg.version : ''}${pkg.description ? ' — '+pkg.description : ''}`);
    if (pkg.engines?.node) out.push(`- **Node:** ${pkg.engines.node}`);
    const scripts = Object.entries(pkg.scripts || {}).slice(0,10);
    if (scripts.length) out.push('- **Scripts:** '+scripts.map(([k,v])=>`\`npm run ${k}\` (${String(v).slice(0,60)})`).join(', '));
    const deps = Object.keys(pkg.dependencies || {});
    out.push(`- **Dependencies:** ${deps.length ? deps.slice(0,16).join(', ')+(deps.length>16?` (+${deps.length-16} more)`:'') : 'none (zero-dependency)'}`);
    if (pkg.bin) out.push('- **CLI:** '+(typeof pkg.bin==='string' ? pkg.bin : Object.keys(pkg.bin).map(b=>'`'+b+'`').join(', ')));
  }
  const other = [['pyproject.toml','Python (pyproject)'],['requirements.txt','Python (requirements.txt)'],['go.mod','Go module'],['Cargo.toml','Rust crate'],['Gemfile','Ruby (Gemfile)'],['pom.xml','Java (Maven)'],['build.gradle','Gradle'],['composer.json','PHP (Composer)'],['Dockerfile','Dockerfile'],['docker-compose.yml','Docker Compose']];
  for (const [file,label] of other) if (fs.existsSync(path.join(dir,file))) out.push(`- **${label}:** \`${file}\``);
  return out;
}

function layout(dir) {
  const lines = [];
  let entries = [];
  try {entries = fs.readdirSync(dir,{withFileTypes:true});} catch {return lines;}
  const dirs = entries.filter(e=>e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)).map(e=>e.name).sort();
  const files = entries.filter(e=>e.isFile() && !e.name.startsWith('.')).map(e=>e.name).sort();
  for (const d of dirs.slice(0,14)) {
    let kids = [];
    if (!isPersonalFolder(dir,d)) try {kids = fs.readdirSync(path.join(dir,d),{withFileTypes:true}).filter(e=>!e.name.startsWith('.') && !SKIP_DIRS.has(e.name)).map(e=>e.name+(e.isDirectory()?'/':'')).sort();} catch {}
    lines.push(`- \`${d}/\`${kids.length ? ' — '+kids.slice(0,10).join(', ')+(kids.length>10?`, … (${kids.length} entries)`:'') : ''}`);
  }
  if (files.length) lines.push('- Root files: '+files.slice(0,14).map(f=>'`'+f+'`').join(', ')+(files.length>14?' …':''));
  return lines;
}

/** Build the snapshot markdown for a repo directory. Pure read: never writes. */
export function buildRepoSnapshot(projectDir) {
  const dir = path.resolve(projectDir);
  const head = readHead(dir);
  const name = readJSON(path.join(dir,'package.json'))?.name || path.basename(dir);
  const branch = head ? git(dir,['rev-parse','--abbrev-ref','HEAD']) : '';
  const remote = head ? git(dir,['remote','get-url','origin']).replace(/\/\/[^@/]+@/,'//') : '';
  const commits = head ? git(dir,['log','-12','--date=short','--pretty=format:%h %ad %s']).split('\n').filter(Boolean) : [];
  const dirty = head ? git(dir,['status','--porcelain','--untracked-files=no']).split('\n').filter(Boolean).length : 0;
  const {intro,headings} = readmeSummary(dir);
  const parts = [`# Project snapshot: ${name}`,'',
    `Auto-generated from the repository by OneContext. It refreshes whenever git HEAD changes; edit other pages for hand-written notes.`,''];
  parts.push('## Repository','');
  parts.push(`- **Path:** \`${dir}\``);
  if (branch) parts.push(`- **Branch:** \`${branch}\` at \`${head.slice(0,10)}\`${dirty ? ` (${dirty} uncommitted change${dirty===1?'':'s'} when captured)` : ''}`);
  if (remote) parts.push(`- **Remote:** ${remote}`);
  parts.push(...manifest(dir),'');
  if (intro) parts.push('## What it is','',intro,'');
  if (headings.length) parts.push('## README sections','',headings.map(h=>'- '+h).join('\n'),'');
  const repos = head ? [] : discoverChildRepos(dir);
  if (!head && groupsRepos(dir,repos)) parts.push('## Projects in this folder','',...repos.map(r=>{
    const last = git(r.dir,['log','-1','--date=short','--pretty=format:%h %ad %s']);
    return `- **${r.name}** (\`${r.rel}/\`)${last ? ': last commit '+last.slice(0,120) : ''}`;
  }),'');
  const lay = layout(dir);
  if (lay.length) parts.push('## Layout','',...lay,'');
  if (commits.length) parts.push('## Recent commits','',...commits.map(c=>'- '+c),'');
  const mark = head || workspaceHead(dir,repos) || 'none';
  parts.push(`<!-- onecontext:repo-head ${mark} -->`);
  return {markdown:parts.join('\n'),head:mark,name};
}

/** Write (or refresh) the snapshot page in the project's vault. Skips when HEAD has not moved unless force. */
export function refreshRepoSnapshot(projectDir,{force = false} = {}) {
  const dir = path.resolve(projectDir);
  const vaultDir = getProjectVaultDir(dir);
  if (!fs.existsSync(path.join(vaultDir,'wiki'))) return {skipped:'no-vault'};
  if (!force && !snapshotStale(dir)) return {skipped:'fresh',head:snapshotHead(dir)};
  const project = registerProject(dir);
  const meta = {vaultDir,scope:'project',projectId:project.id};
  ensureVault(vaultDir,meta);
  const {markdown,head,name} = buildRepoSnapshot(dir);
  const page = savePage(vaultDir,{...meta,slug:SNAPSHOT_SLUG,title:'Project snapshot',type:'knowledge',status:'verified',
    triggers:['project snapshot','project structure','repo structure','architecture','how to run','how to test','recent commits','what is this repo',name],
    tags:['repo-snapshot','auto'],body:markdown,logDetail:'repo snapshot @ '+head.slice(0,10)});
  return {refreshed:true,head,page};
}

/** Short excerpt suitable for session-start injection. */
export function snapshotExcerpt(projectDir,maxChars = 1800) {
  const raw = read(snapshotFile(projectDir));
  if (!raw) return '';
  const body = raw.replace(/^---[\s\S]*?\n---\n?/,'').replace(HEAD_MARK,'').trim();
  return body.length > maxChars ? body.slice(0,maxChars-1)+'…' : body;
}

export function readSnapshotPage(projectDir) {
  const file = snapshotFile(projectDir);
  return fs.existsSync(file) ? readPageByPath(file,{vaultDir:getProjectVaultDir(projectDir)}) : null;
}

// ---------------------------------------------------------------- any repo, any CLI
/** Nearest ancestor holding `.git` (dir or worktree file); null outside a repo or at $HOME. */
export function findGitRoot(cwd) {
  let dir = path.resolve(cwd || process.cwd());
  const home = path.resolve(process.env.HOME || process.env.USERPROFILE || '/');
  for (let i = 0; i < 25; i++) {
    if (dir === home) return null;            // never treat the home folder as a project
    if (fs.existsSync(path.join(dir,'.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

// Keep the local vault out of `git status` without touching the tracked .gitignore.
export function excludeFromGit(projectDir) {
  try {
    let gitDir = path.join(projectDir,'.git');
    if (fs.statSync(gitDir).isFile()) {
      const m = read(gitDir,2000).match(/^gitdir:\s*(.+)$/m);
      if (!m) return;
      gitDir = path.resolve(projectDir,m[1].trim());
      const common = read(path.join(gitDir,'commondir'),2000).trim();
      if (common) gitDir = path.resolve(gitDir,common);
    }
    if (read(path.join(projectDir,'.gitignore')).split('\n').some(l => /^\/?\.onecontext\/?$/.test(l.trim()))) return;
    const file = path.join(gitDir,'info','exclude');
    const cur = read(file);
    if (cur.split('\n').some(l => /^\/?\.onecontext\/?$/.test(l.trim()))) return;
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.appendFileSync(file,(cur && !cur.endsWith('\n') ? '\n' : '') + '# OneContext local project memory\n.onecontext/\n');
  } catch {}
}

/**
 * The project a folder belongs to: the nearest vault, except that a repository sitting below the
 * vault's folder is a project of its own (a product inside a company folder). Worktrees and checkouts
 * in hidden or dependency folders stay with the vault above. The OneContext home is never a project.
 */
export function resolveRepoDir(cwd) {
  const home = path.resolve(getOneContextHome());
  let vaultRoot = null;
  for (let d = path.resolve(cwd || process.cwd()), i = 0; i < 25; i++) {
    if (path.join(d,'.onecontext') !== home && fs.existsSync(path.join(d,'.onecontext','wiki'))) {vaultRoot = d; break;}
    const up = path.dirname(d); if (up === d) break; d = up;
  }
  let repo = findGitRoot(cwd);
  if (repo && deletedVault(repo)) repo = null; // stays deleted: the vault above, if any, takes over
  if (!vaultRoot || !repo) return vaultRoot || repo;
  const below = path.relative(vaultRoot,repo);
  if (!below || below.startsWith('..') || process.env.ONECONTEXT_STRUCTURE === '0') return vaultRoot;
  return isWorktree(repo) || below.split(path.sep).some(s=>s.startsWith('.') || SKIP_DIRS.has(s) && s !== path.basename(repo) || s === 'node_modules') ? vaultRoot : repo;
}

/**
 * Make sure the repo around `cwd` has project memory and a current snapshot.
 * Works for any git repo, from any harness (hooks, MCP, daemon). Returns the
 * project dir, or null when cwd is not inside a git repo (or auto-setup is off).
 */
export function ensureRepoMemory(cwd,{refresh = true} = {}) {
  if (process.env.ONECONTEXT_AUTO_PROJECT === '0') return null;
  const projectDir = resolveRepoDir(cwd);
  if (!projectDir) return null;
  const vaultDir = getProjectVaultDir(projectDir);
  if (!fs.existsSync(path.join(vaultDir,'wiki'))) {
    const project = registerProject(projectDir);
    ensureVault(vaultDir,{vaultDir,scope:'project',projectId:project.id,projectName:project.name});
    excludeFromGit(projectDir);
  }
  if (refresh) try {refreshRepoSnapshot(projectDir);} catch {}
  return projectDir;
}

/** Daemon sweep: refresh the snapshot of every registered repo whose HEAD moved. */
export function refreshRegisteredRepos(projects) {
  const out = [];
  for (const p of projects || []) {
    const dir = p?.rootPath;
    if (!dir || !fs.existsSync(path.join(dir,'.onecontext','wiki'))) continue;
    try {if (snapshotStale(dir)) {const r = refreshRepoSnapshot(dir); if (r.page) out.push({dir,page:r.page});}} catch {}
  }
  return out;
}
