// The compiler uses these operations inside one transaction per queued event.
import { JsonIndex } from './json-index.mjs';

function memoryEvents(data) {
  const matches = (r,session,vault) => r.session === session && r.vault === vault;
  return {
    seen: id => data.compiled.includes(id),
    mark: id => data.compiled.push(id),
    trace(event_id,session,vault,tool,action,evidence,domains) {
      data.traces.push({event_id,session,vault,tool,action,evidence,domains});
    },
    steps: (session,vault) => data.traces.filter(r => matches(r,session,vault)),
    clear(session,vault) { data.traces = data.traces.filter(r => !matches(r,session,vault)); },
    failed: id => data.failures.find(r => r.page_id === id),
    forget(id) { data.failures = data.failures.filter(r => r.page_id !== id); },
    fail(page_id,action,session) { this.forget(page_id); data.failures.push({page_id,action,session}); },
  };
}
function sqliteEvents(db) {
  return {
    seen: id => db.prepare('SELECT id FROM compiled_events WHERE id=?').get(id),
    mark: id => db.prepare('INSERT INTO compiled_events(id) VALUES(?)').run(id),
    trace: (...args) => db.prepare('INSERT OR IGNORE INTO trace_steps(event_id,session,vault,tool,action,evidence,domains) VALUES(?,?,?,?,?,?,?)').run(...args),
    steps: (session,vault) => db.prepare('SELECT * FROM trace_steps WHERE session=? AND vault=? ORDER BY id').all(session,vault),
    clear: (session,vault) => db.prepare('DELETE FROM trace_steps WHERE session=? AND vault=?').run(session,vault),
    failed: id => db.prepare('SELECT * FROM failed_steps WHERE page_id=?').get(id),
    forget: id => db.prepare('DELETE FROM failed_steps WHERE page_id=?').run(id),
    fail: (...args) => db.prepare('INSERT OR REPLACE INTO failed_steps(page_id,action,session) VALUES(?,?,?)').run(...args),
  };
}
export function eventTransaction(db, work) {
  if (db instanceof JsonIndex) return db.update(data => work(memoryEvents(data)));
  db.exec('CREATE TABLE IF NOT EXISTS compiled_events(id TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS trace_steps(id INTEGER PRIMARY KEY, event_id TEXT UNIQUE, session TEXT, vault TEXT, tool TEXT, action TEXT, evidence TEXT, domains TEXT); CREATE TABLE IF NOT EXISTS failed_steps(page_id TEXT PRIMARY KEY, action TEXT, session TEXT)');
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work(sqliteEvents(db));
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
