// Node 20 and some Node 22 builds have no built-in SQLite module.
import { createRequire } from 'node:module';

let sqlite;
export function sqliteDriver() {
  if (process.env.ONECONTEXT_SQLITE_FALLBACK === '1') return null;
  if (sqlite === undefined) {
    try { sqlite = createRequire(import.meta.url)('node:sqlite').DatabaseSync; }
    catch (err) {
      if (err.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw err;
      sqlite = null;
    }
  }
  return sqlite;
}
