// Shared rule for what must never be auto-injected into an agent's context.
// Auto-captured command lists and session notes stay drafts until the user promotes one,
// and pages whose title is pasted machine text (agent / system messages that older
// versions mistook for "teaching") are kept out of recall.
export function isRecallNoise(p) {
  const title = String(p?.title || ''), slug = String(p?.slug || '');
  const tags = Array.isArray(p?.tags) ? p.tags : [];
  if (tags.includes('auto-captured')) return true;
  if (/^(?:session-workflow|architecture-notes)-[0-9a-f]{8}-/.test(slug)) return true;
  if (/^(?:orca-rules-update|orca-your-other-chats|system-reminder|task-notification)/.test(slug)) return true; // pasted Orca/system injections
  if (/^\s*[<[]/.test(title) || /cross-session-message|system-reminder|task-notification/i.test(title + ' ' + slug)) return true;
  return false;
}
