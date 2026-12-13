export function slugify(str) {
  return String(str ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 150).replace(/-$/, '') || 'untitled';
}
export function extractWikilinks(text) {
  const links = [];
  let fence = null;
  for (const line of String(text).split(/\r?\n/)) {
    const delim = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (delim && !fence) { fence = delim[1]; continue; }
    if (fence) {
      if (delim && delim[1][0] === fence[0] && delim[1].length >= fence.length && !delim[2].trim()) fence = null;
      continue;
    }
    for (const match of line.matchAll(/\[\[([^\[\]|\n]+?)(?:\|([^\[\]\n]*))?\]\]/g)) {
      if (match[1].trim()) links.push({ target: match[1].trim(), alias: match[2]?.trim() || null });
    }
  }
  return links;
}
function scalar(raw) {
  // Ignore YAML comments outside quotes while preserving literal hashes in titles.
  let quote = '', end = raw.length;
  for (let i=0;i<raw.length;i++) {
    const char = raw[i];
    if (quote) {
      if (quote==='"' && char==='\\') i++;
      else if (char===quote) quote='';
    } else if ((char==='"' || char==="'") && (i===0 || /[\s[:,]/.test(raw[i-1]))) quote=char;
    else if (char==='#' && (i===0 || /\s/.test(raw[i-1]))) { end=i; break; }
  }
  const text = raw.slice(0,end).trim();
  try { return JSON.parse(text); } catch {}
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
  if (text.startsWith('[') && text.endsWith(']')) return text.slice(1,-1).split(',').map(s => scalar(s.trim()));
  return text.replace(/\s+#.*$/, '');
}
export function parseMarkdownPage(rawContent) {
  const text = String(rawContent).replace(/^\uFEFF/, '');
  const match = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text);
  if (!match || match.index !== 0) return { frontmatter: {}, body: text, wikilinks: extractWikilinks(text) };
  const pairs = new Map();
  let active;
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(line);
    if (field) {
      active = field[1]; pairs.set(active, field[2].trim() ? scalar(field[2]) : null); continue;
    }
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && active) {
      if (!Array.isArray(pairs.get(active))) pairs.set(active, []);
      pairs.get(active).push(scalar(item[1])); continue;
    }
    const mapping = /^\s+(.+?):\s+(.+)$/.exec(line);
    if (mapping && active) pairs.set(active, { ...pairs.get(active), [scalar(mapping[1])]: scalar(mapping[2]) });
  }
  const body = text.slice(match[0].length).replace(/^\r?\n/, '');
  return { frontmatter: Object.fromEntries(pairs), body, wikilinks: extractWikilinks(body) };
}
export function serializeMarkdownPage(frontmatter, body) {
  const lines = ['---'];
  for (const [k,v] of Object.entries(frontmatter)) {
    if (!/^[A-Za-z][\w-]*$/.test(k) || v === undefined) continue;
    if (Array.isArray(v) && v.length) {
      lines.push(k + ':', ...v.map(item => '  - ' + JSON.stringify(item)));
    } else lines.push(k + ': ' + JSON.stringify(v));
  }
  return lines.join('\n') + '\n---\n\n' + String(body ?? '').trimEnd() + '\n';
}
