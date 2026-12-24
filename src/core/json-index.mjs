// Small-vault fallback. Serialize writers, reread under lock, and commit a whole
// event (including page changes and telemetry) with one atomic rename.
import { proxySentTokens } from './savings-totals.mjs';
import fs from 'node:fs';
import { atomicWrite, withFileLock } from './paths.mjs';

const empty = () => ({ pages: [], events: [], compiled: [], traces: [], failures: [] });

export class JsonIndex {
  constructor(file) {
    this.file = file;
    this.memory = empty();
  }
  read() {
    if (this.closed) throw new Error('Index is closed');
    if (this.pending) return this.pending;
    if (!this.file) return this.memory;
    try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return empty(); throw err; }
  }
  update(work) {
    if (this.pending) return work(this.pending);
    const commit = () => {
      this.pending = this.file ? this.read() : structuredClone(this.read());
      try {
        const result = work(this.pending);
        if (this.file) atomicWrite(this.file, JSON.stringify(this.pending));
        else this.memory = this.pending;
        return result;
      } finally { this.pending = null; }
    };
    return this.file ? withFileLock(this.file + '.lock.pid', commit) : commit();
  }
  close() { this.closed = true; }

  // Read-only page projection for existing index inspection clients.
  prepare(sql) {
    const match = /^SELECT ([\w, ]+) FROM pages$/i.exec(sql);
    if (!match) throw new Error('SQL requires node:sqlite');
    const fields = match[1].split(/,\s*/);
    return { all: () => this.read().pages.map(r => Object.fromEntries(fields.map(k => [k, r[k]]))) };
  }
}

export function pageRow(p) {
  const row = { id:p.id, slug:p.slug, title:p.title, type:p.type, scope:p.scope, project_id:p.projectId,
    status:p.status, file_path:p.filePath, vault_dir:p.vaultDir, updated_at:p.updated_at || '', body:p.body };
  for (const k of ['domains','triggers','anchors','evidence','tags','wikilinks','tools']) row[k+'_json'] = JSON.stringify(p[k] || []);
  return row;
}

export function jsonDaily(events) {
  const days = new Map();
  for (const e of events) {
    if (!['firewall','context_injected','proxy_compress'].includes(e.event_type)) continue;
    const day = e.ts.slice(0,10);
    if (!days.has(day)) days.set(day, {day, saved:0, added_bytes:0, calls:0, injections:0});
    const d = days.get(day);
    if (e.event_type === 'firewall') { d.saved += e.est_tokens_saved; d.calls++; }
    else if (e.event_type === 'proxy_compress') d.saved += e.est_tokens_saved;
    else { d.added_bytes += e.bytes_out; d.injections++; }
  }
  return [...days.values()].sort((a,b) => a.day.localeCompare(b.day));
}

export function jsonSavings(events, projectId, since) {
  const f = { n:0, bin:0, bout:0, saved:0 }, i = { n:0, bytes:0 }, p = { n:0, saved:0, sent:0, usd:0, priced:0, compacted:0, links:0, repeats:0 };
  const top = [], scoped = [];
  let firstInjected = null, activeSince = null, rereads = 0;
  for (const e of events) {
    if (e.event_type === 'context_injected' && (!firstInjected || e.ts < firstInjected)) firstInjected = e.ts;
    if (['firewall','context_injected','proxy_compress'].includes(e.event_type) && (!activeSince || e.ts < activeSince)) activeSince = e.ts;
    if (projectId && e.project_id !== projectId) continue;
    scoped.push(e);
    if (since && e.ts < since) continue;
    if (e.event_type === 'firewall') {
      f.n++; f.bin += e.bytes_in; f.bout += e.bytes_out; f.saved += e.est_tokens_saved;
      top.push(e);
    } else if (e.event_type === 'context_injected') { i.n++; i.bytes += e.bytes_out; }
    else if (e.event_type === 'fold_reread') rereads++;
    else if (e.event_type === 'proxy_compress') {
      let d = {}; try { d = JSON.parse(e.detail_json || '{}'); } catch { /* old event */ }
      p.n++; p.saved += e.est_tokens_saved; p.sent += proxySentTokens(e.bytes_out, d);
      if (Number.isFinite(d.usdSaved)) { p.usd += d.usdSaved; p.priced++; }
      p.compacted += Number(d.outputsCompacted) || 0; p.links += Number(d.linkOpens) || 0; p.repeats += Number(d.repeatFetches) || 0;
    }
  }
  const days = jsonDaily(scoped);
  return { f, i, p, firstInjected, activeSince, top:top.sort((a,b) => b.est_tokens_saved-a.est_tokens_saved).slice(0,5),
    daysSaved:new Map(days.map(d=>[d.day,d.saved])), daysAdded:new Map(days.map(d=>[d.day,Math.round(d.added_bytes/4)])), rereads };
}

/** Firewall events as {ts, estTokensSaved, sessionId, tool}, oldest first. */
export function jsonFirewallEvents(events, projectId, since) {
  return events.filter((e) => e.event_type === 'firewall' && (!projectId || e.project_id === projectId) && (!since || e.ts >= since))
    .sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
}
