// What must never reach an agent.
// isJunkPage: pages older versions saved by mistake - named after a session id, or whose
//   title is pasted machine text (agent/system/Orca messages taken for "teaching").
//   These are archived out of the wiki and never recalled.
// isRecallNoise: junk, plus auto-captured drafts. Drafts are not auto-injected; an agent
//   can still find them by searching (MCP recall), where they are labelled as drafts.
export function isJunkPage(p) {
  const title = String(p?.title || ''), slug = String(p?.slug || '');
  if (/^(?:session-workflow|architecture-notes)-[0-9a-f]{8}-/.test(slug)) return true;
  if (/^(?:orca-rules-update|orca-your-other-chats|look-around-find-what-is-waiting-on-your-owner|system-reminder|task-notification)/.test(slug)) return true;
  if (/^\s*[<[]/.test(title) || /cross-session-message|system-reminder|task-notification/i.test(title + ' ' + slug)) return true;
  return false;
}
export function isRecallNoise(p) {
  const tags = Array.isArray(p?.tags) ? p.tags : [];
  return tags.includes('auto-captured') || isJunkPage(p);
}
