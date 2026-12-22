/**
 * How a version is read from prose next to a runtime or framework name, shared by the conflict
 * checks (conflicts.ts) and the manifest checks (manifest-consistency.ts) so the two read a
 * mention the same way (#371, #380).
 */

/**
 * #371: whether the number a version pattern read belongs to the name before it. The patterns
 * allow any whitespace between the two, so a heading ending in "to Python" (or "a New Node")
 * followed by a numbered list item "1. Add ..." read as "Python 1". The name and number may sit
 * on one line, or across a single hard wrap inside a paragraph ("requires Python\n3.12"); not
 * across a blank line, out of a heading, or onto a number that starts a list item.
 *
 * A wrapped line that opens with "18." or "18)" is a list item only when the marker is followed by
 * text and, as CommonMark has it, an ordered list may start there: it interrupts a paragraph only
 * when it starts at 1, unless the line above is itself a list item. So "Requires Node\n18." and
 * "Requires Node\n16.\nThen run." still read a version; "Add a Node\n1. Create it." does not.
 *
 * `m[1]` must be the captured version number.
 */
export function numberInSamePhrase(content: string, m: RegExpExecArray): boolean {
  const at = m[0].indexOf(m[1]!);
  const gap = m[0].slice(0, at);
  const breaks = gap.split('\n').length - 1;
  if (breaks === 0) return true;
  if (breaks > 1) return false;
  const lineStart = content.lastIndexOf('\n', m.index - 1) + 1;
  const nameLine = content.slice(lineStart, m.index + 1);
  if (/^ {0,3}#/.test(nameLine)) return false;
  const marker = /^(\d+)[.)][ \t]+\S/.exec(content.slice(m.index + at, m.index + at + 14));
  if (!marker) return true;
  return !(marker[1] === '1' || /^\s*(?:[-*+]|\d+[.)])\s/.test(nameLine));
}

/**
 * BUG-009, #380: whether the mention at `index` names the release a feature arrived in or left,
 * a fact about that release rather than the version the project targets: "deprecated in Go 1.16",
 * "added in Node 18", "`node:sqlite` is built into Node 24". Only these phrases directly before the
 * name; "built on Node 18", "built with Node 18" and "the image ships with Node 18" still state
 * the version in use. After "deprecated / removed / introduced / added in" the name may be one
 * token away ("added in `Node 18`"), as before #380, but not across the end of a sentence or
 * clause: "removed in March. Node 18 is required." still states a version. "Built into" takes the
 * name right after it, so "built into a Node 16 image" still does. "Since" right before the name
 * dates a feature when the version ends its phrase ("Since Laravel 11, middleware is registered
 * in ...", "supported since Node 18"), or when "available / supported / stable / default since"
 * comes before it; "Since Node 18 is our runtime, ..." gives a reason and still states a version.
 * Case-insensitive. Reads a bounded window, so a long line costs nothing extra.
 */
export function isReleaseFact(content: string, index: number): boolean {
  const preceding = content.slice(Math.max(0, index - 50), index).toLowerCase();
  if (/\bsince\s+$/.test(preceding)) {
    return /\b(?:available|supported|stable|default)\s+since\s+$/.test(preceding) ||
      /^[^\n\d]{0,30}\d{1,4}(?:\.[\dx]{1,4}){0,3}\+?[ \t]{0,3}(?:[,.;:)]|\r?\n|$)/i.test(content.slice(index, index + 60));
  }
  return /\b(?:deprecated|removed|introduced|added)\s+in\s+[^\s.!?;:,]*\s*$|\bbuilt\s+into\s+$/.test(preceding);
}

/**
 * #443: whether the mention at `index` names the version a migration left behind, a statement of
 * history rather than the version the project targets: "Migrated from Django 4 last year",
 * "after upgrading the API from Node 18". Only a word of moving (migrate, migration, upgrade, move,
 * switch, port, convert, transition) followed by "from" directly before the name, with at most two words
 * between them; "from Django 4 to Django 5" still states 5, and "imports from React 18" states a
 * version in use. Case-insensitive. Reads a bounded window, so a long line costs nothing extra.
 */
export function isMigrationSource(content: string, index: number): boolean {
  const preceding = content.slice(Math.max(0, index - 60), index).toLowerCase();
  return /\b(?:migrat|upgrad|mov|switch|port|convert|transition)(?:e|ed|ing|es|s|ion)?\s+(?:[\w-]{1,20}\s+){0,2}from\s+$/.test(preceding);
}
