// The savings every screen shows: what OneContext recorded, set against what the agents used.
import { getOneContextHome } from './toggle.mjs';
import { atomicWrite } from './paths.mjs';
import { getContextEvents, getSavings, rangeSince } from './index-db.mjs';
import { measureSavings } from './usage.mjs';
import { daysFile, daysJson, dayKey, mergeDays, readDays, sumDays, withUse } from './savings-totals.mjs';

/** The sessions OneContext saw in one project, or null for all of them. */
export function projectSessions(db, projectId) {
  if (!projectId) return null;
  const { trimmed, recalled } = getContextEvents(db, { projectId });
  return new Set([...trimmed, ...recalled].map((e) => e.sessionId).filter(Boolean));
}

/** Reads the session logs for the use that goes with `base` (a getSavings result). Null before anything was recorded. */
export async function measureUse(db, base, { range = 'all', projectId = null, homeDir = getOneContextHome(), sources, now } = {}) {
  const first = Date.parse(base.activeSince), since = Date.parse(rangeSince(range)) || 0;
  if (!Number.isFinite(first)) return null;
  const { trimmed, recalled } = getContextEvents(db, { projectId });
  const use = await measureSavings({ trimmed, recalled, first, since, sessionIds: projectSessions(db, projectId), homeDir, sources, now });
  if (!projectId) {
    const kept = readDays(homeDir);
    use.days = mergeDays(kept, use.days, dayKey(first));
    if (daysJson(use.days) !== daysJson(kept)) atomicWrite(daysFile(homeDir), daysJson(use.days));
    if (range === 'all') Object.assign(use, sumDays(use.days));
  }
  // Agents may have worked here long before OneContext did: then the range starts with OneContext, and says so.
  return { ...use, since: first > since ? base.activeSince : null };
}

export async function savingsFor(db, { range = 'all', projectId = null, ...options } = {}) {
  const base = getSavings(db, { since: rangeSince(range), projectId });
  return withUse(base, await measureUse(db, base, { range, projectId, ...options }).catch(() => null)); // the meter works without session logs
}
