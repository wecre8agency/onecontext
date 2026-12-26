// Is the user teaching a standing rule, or just asking for something now? One detector for the prompt hook and
// the compiler. No imports, so the hook can load it on every prompt.
//
// It reads sentence by sentence, because the same words mean different things: "never skip tests" is a rule,
// "the pop-up never appears" is a bug report, "save it on my desktop" is a task. A wrong save is worse than a
// missed one: it becomes a verified note that recall then puts in front of every similar prompt.
//   strong  the sentence says it is meant to last ("from now on", "always run tests"): saved
//   weak    it may be a rule or a spec for this task ("the screen should always be on"): the agent decides
//   none    nothing to keep

const KEEP = [
  /\b(?:from now on|going forward|henceforth|next time(?:,| you| we)|in (?:the )?future,? (?:you|please|always|never|do|don['’]?t|use|make|write|ask|when|if))\b/i,
  /\bnext time (?!i\b|he\b|she\b|they\b|it\b)\w+/i,
  /\bkeep (?:[\w'’]+ ){0,4}in (?:mind|(?:your |the )?memory)\b/i,
  /\bremember(?: (?:how to|that|to|this|these|those|them|it)\b|(?=[,:]))/i,
  /\b(?:don['’]?t|do not|never) (?:ever )?forget\b(?!\s+about it)/i,
  /\b(?:make|take) (?:a )?note\b|\bnote (?:this|these|that) (?:down|rule|for)\b/i,
  /\b(?:save|store|learn|memori[sz]e|add|put) (?:this|these|those|it|them|that)(?: \w+){0,2} (?:as (?:a |an |my )?(?:rules?|preferences?|notes?|playbooks?|workflows?)|(?:in|to|into) (?:your |the |my )?(?:memory|one ?context|knowledge)\b)/i,
  /\b(?:save|learn|memori[sz]e) (?:this|these|the|my|our)(?: \w+)? (?:rules?|preferences?|steps?|workflows?|flow|process|playbook)\b|\b(?:learn|memori[sz]e) (?:this|these)\b/i,
  /\bfollow (?:these|this|the|my|our) (?:\w+ )?(?:rules?|guidelines?|steps?|instructions?)\b/i,
  /\b(?:these|here) are (?:the |my |our |some )?(?:\w+ )?(?:rules?|guidelines?|preferences?)\b|\bhere are (?:the |my |our )?instructions?\b/i,
  /\b(?:the|our|my) (?:flow|process) is\b/i,
  /\b(?:whenever|every ?time|each time) you\b|\bwhen(?:ever)? i (?:say|said|ask|type|write|send)\b|\bthat['’]?s what i mean(?:t)? (?:when|by|with)\b/i,
  /\b(?:i|we)(?:['’]d| would)? (?:always |usually )?prefer\b(?!red)|\bmy preference\b/i,
  /^(?:please |and |also |just |so )*stop (?:doing|using|adding|writing|asking|sending|saying|putting|making|creating)\b/i,
  /\b(?:don['’]?t|do not|never) (?:\w+[ ,]+){1,8}again\b/i,
  /^(?:please |also |and )*when (?:getting|fetching|retrieving|logging in|signing in)\b.*\b(?:otp|code|login|password|2fa|read|use|open)\b/i,
  /^(?:please |also |and )*(?:don['’]?t|do not) [^.]{1,200}\binstead\b/i,
];
// Past tense and third person after always/never describe something that happened; they never order it.
const NOT_A_VERB = /^(?:i|it|you|we|he|she|they|on|in|at|a|an|the|been|had|was|were|has|did|got|went|said|told|made|saw|knew|gave|came|chose|meant|thought|took|found|kept|left|sent|wrote|works?|mind|before|again|really|actually|quite|so|too|that|this|there|here|going|doing|getting|working|been)$/i;
const VERB_S = /(?:ss|us|focus|canvas)$/i, VERB_ED = /^(?:need|feed|embed|speed|proceed|exceed|succeed|seed|shed|wed)$/i;
const orders = (verb) => /^[a-z][a-z'-]*$/i.test(verb) && !NOT_A_VERB.test(verb) && !(/s$/i.test(verb) && !VERB_S.test(verb)) && !(/ed$/i.test(verb) && !VERB_ED.test(verb));
const LEAD = '(?:please|also|and|so|but|just|ok(?:ay)?|yes|no|remember|secondly|firstly|then|now)[, ]+';
// "Always X" / "never X" as an order: at the start of a clause, or with the agent as its subject.
const ORDER = new RegExp(`(?:^|[,;:]\\s*(?:${LEAD})*|\\bto )(?:${LEAD})*(?:always|never)(?: ever)?,? ([\\w'-]+)`, 'gi');
const AGENT = /\b(?:you|the agents?|agents?|claude|the ai|we) (?:should|must|need to|have to|can|will|shall)?\s*(?:always|never)(?: ever)? ([\w'-]+)/gi;
const NOBODY = /\bnever (?:any|use any)\b.*\b(?:again|ever)\b/i;
// It may be a rule, or it may only be about this task: the agent, which knows the context, decides.
const MAYBE = [
  /\b(?:should|must|has to|needs? to) (?:always|never)\b/i,
  /\b(?:don['’]?t|do not|never|not|no)\b.*\bany ?more\b/i,
  /\bhow many times\b.*\b(?:tell|told|say|said|ask|asked)\b|\b(?:told|asked) you (?:before|already|so many times|again and again)\b/i,
];

const CODE = /^\s*(?:[$#>]\s|(?:python3?|node|npx?|npm|pnpm|git|curl|cd|sudo|bash|sh|docker|brew|export|ssh)\s+\S|[{}<\[|]|import\s|const\s|def\s)/;
const QUESTION = /\?\s*$/;
/** The user's sentences: code, commands and quoted blocks are not something they said. */
export function sentences(text) {
  return String(text || '').replace(/```[\s\S]*?(?:```|$)/g, '\n').split(/\n+/).filter((l) => l.trim() && !CODE.test(l))
    .flatMap((l) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s+/, '').split(/(?<=[.!?])\s+/)).map((s) => s.trim()).filter((s) => s.length > 3);
}
function strengthOf(s) {
  if (QUESTION.test(s) && !/\b(?:from now on|going forward|keep .{0,20}in mind)\b/i.test(s)) return 0;
  if (KEEP.some((re) => re.test(s)) || NOBODY.test(s)) return 2;
  for (const re of [ORDER, AGENT]) for (const m of s.matchAll(re)) if (orders(m[1])) return 2;
  return MAYBE.some((re) => re.test(s)) ? 1 : 0;
}
/** { strength: 'strong' | 'weak' | 'none', rules: the sentences that carry it, others: how many do not }. */
export function readTeaching(text) {
  const rated = sentences(text).map((s) => [s, strengthOf(s)]);
  const top = Math.max(0, ...rated.map(([, n]) => n));
  const rules = rated.filter(([, n]) => n === top && n > 0).map(([s]) => s);
  return { strength: top === 2 ? 'strong' : top === 1 ? 'weak' : 'none', rules, others: rated.length - rules.length };
}
