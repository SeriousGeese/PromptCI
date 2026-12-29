/**
 * The possible-lost-rule check (#624): a rule or command the base of a directive comparison had
 * and no agent can reach now, in any text that reads like it.
 *
 * Without this check the health score rewards deleting instructions: a shorter file has fewer
 * findings. The check has nothing to read on its own. It reports what a comparison the caller
 * made says (`ScanInput.directiveComparison`, the one `promptci diff` prints), and without one it
 * reports nothing.
 *
 * Only `lost` is reported. A `moved` directive is still reachable, and moving rules out of the
 * files loaded on every turn is what `promptci context optimize` does on purpose. A `weakened` or
 * `reworded` one is still stated, and whether the new wording asks for less is the author's call.
 * `promptci diff` lists all three.
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { measurementFingerprint } from './baseline.js';
import { namesCommand } from './directives.js';
import type { DirectiveChange, DirectivePlace } from './directive-inventory.js';
import { agentLabel } from './directive-inventory.js';
import { fileIdPath } from './finding-id.js';
import { LOST_COMMAND_TAG, LOST_DIRECTIVE_TAG, LOST_PROHIBITION_TAG } from './health-score.js';
import type { RepoContext } from './repo-context.js';
import type { PromptCiIssue } from './types.js';

/** The registry id of the check: a finding id is `lost-directive-<hash>`. */
export const LOST_DIRECTIVE_CHECK_ID = 'lost-directive';

/**
 * How sure the check is that a `lost` directive is gone. The comparison matches by wording, so a
 * rule rewritten past recognition reads as lost too. With the `warning` weight this is 3 points
 * for an ordinary rule and 6 for a command or a prohibition.
 */
const CONFIDENCE = 0.75;

/** How many of the places a rule stood in a finding names. */
const MAX_PLACES_SHOWN = 5;

/** Repository text on one line, cut to `max` characters: it goes into a title, a summary and evidence. */
function shown(text: string, max: number): string {
  // Whole characters, so the cut never splits a surrogate pair.
  const out: string[] = [];
  let gap = false;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    // Control characters, line and paragraph separators and plain white space all read as one space.
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) {
      gap = out.length > 0;
      continue;
    }
    if (gap) out.push(' ');
    gap = false;
    out.push(ch);
    if (out.length > max) return `${out.slice(0, max - 1).join('')}…`;
  }
  return out.join('');
}

/** What a directive is called in a finding. A preference against something is a prohibition here, as it is for the score. */
const KIND_WORDS: Record<DirectivePlace['kind'], string> = {
  must: 'rule',
  must_not: 'prohibition',
  should: 'rule',
  should_not: 'prohibition',
  command: 'command',
  sequence: 'rule',
};

/**
 * Where the note that accepts a removal is best written, lowest first. The recommendation names
 * the first file. An HTML comment is not text to an agent in a Markdown file; in a plain rules file
 * (`.cursorrules`, `.windsurfrules`) the agent reads it as part of its instructions.
 */
function noteRank(rel: string): number {
  if (rel === 'AGENTS.md') return 0;
  if (rel === 'CLAUDE.md') return 1;
  return isMarkdown(rel) ? 2 : 3;
}

function isMarkdown(rel: string): boolean {
  const lower = rel.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.mdc');
}

function findingId(change: DirectiveChange): string {
  return crypto.createHash('sha1').update(identity(change)).digest('hex').slice(0, 12);
}

/** What a finding is about: the file the rule was in and its words, never its line. */
function identity(change: DirectiveChange): string {
  return `${LOST_DIRECTIVE_CHECK_ID}:${change.before.file}:${change.before.kind}:${shown(change.before.text, Number.MAX_SAFE_INTEGER).toLowerCase()}`;
}

function isProhibition(place: DirectivePlace): boolean {
  return place.kind === 'must_not' || place.kind === 'should_not';
}

/**
 * One finding per directive that `context.directiveComparison` reports as lost, in the
 * comparison's order. Nothing without a comparison.
 */
export function detectLostDirectives(context: RepoContext): PromptCiIssue[] {
  const comparison = context.directiveComparison;
  if (!comparison) return [];

  // The scanned files by their path from the scan root, as the comparison names them.
  const scanned = new Map<string, string>();
  for (const file of [...context.files, ...context.onDemandFiles]) scanned.set(fileIdPath(file), file.path);
  // Where a note about a removal can go when the rule's own file is not scanned: it was deleted,
  // or it is a document the base reached through a pointer, which a scan does not read for
  // annotations. The instruction files at the scan root, in the order of `noteRank` and then by
  // name, so the order of discovery does not change a finding.
  const rootFiles = [...scanned.entries()]
    .filter(([rel]) => !rel.includes('/'))
    .sort(([a], [b]) => noteRank(a) - noteRank(b) || (a < b ? -1 : a > b ? 1 : 0))
    .map(([, abs]) => abs);

  const incomplete = comparison.diff.incomplete.length > 0 ? shown(comparison.diff.incomplete.join(' '), 400) : undefined;

  const issues: PromptCiIssue[] = [];
  const seen = new Set<string>();
  for (const change of comparison.diff.directives) {
    if (change.status !== 'lost') continue;
    const before = change.before;
    const places = [{ file: before.file, line: before.line }, ...(change.beforeCopies ?? [])];
    const kept = [...new Set(places.map((place) => scanned.get(place.file)).filter((abs): abs is string => abs !== undefined))];
    const gone = kept.length === 0;
    const filePaths = gone ? (rootFiles.length > 0 ? rootFiles : [path.resolve(context.repoRoot, before.file)]) : kept;

    const noteFile = path.relative(context.repoRoot, filePaths[0]!).replace(/\\/g, '/');
    // Only when the finding is listed against the root files: a rule's own file already holds the rule.
    const plainNoteFile = gone && rootFiles.length > 0 && !isMarkdown(noteFile);

    const command = namesCommand(before);
    const prohibition = isProhibition(before);
    const text = shown(before.text, 300);
    // A rule the base states in many places names the first few.
    const where =
      places.slice(0, MAX_PLACES_SHOWN).map((place) => `${shown(place.file, 200)}:${place.line}`).join(', ') +
      (places.length > MAX_PLACES_SHOWN ? ` and ${places.length - MAX_PLACES_SHOWN} more` : '');
    const lostFor = change.agents.filter((a) => a.status === 'lost').map((a) => agentLabel(a.agent));
    const id = `${LOST_DIRECTIVE_CHECK_ID}-${findingId(change)}`;
    // The same words in the same file are one finding, however the comparison grouped them.
    if (seen.has(id)) continue;
    seen.add(id);
    const weight = command && prohibition ? 'a prohibition that names a command' : command ? 'a rule that names a command' : prohibition ? 'a prohibition' : undefined;

    issues.push({
      id,
      severity: 'warning',
      category: 'missing_context',
      title: `Possible lost rule: "${shown(before.text, 80)}"`,
      summary:
        `The base (${shown(comparison.base, 120)}) has this ${KIND_WORDS[before.kind]} at ${where}, and it may be lost: ` +
        (change.after
          ? `the closest text now, at ${change.after.file}:${change.after.line}, is in a file ${lostFor.join(', ') || 'an agent'} no longer loads.`
          : 'no rule or command an agent can reach now reads like it.') +
        ' The comparison matches by wording and is a heuristic, so a rule rewritten in other words can read as lost.',
      filePaths,
      // No location: the line is the base's and may not exist now, and the finding covers no text
      // of the file as it is, so it carries no token figure either.
      locations: [],
      evidence: [
        `In the base (${shown(comparison.base, 120)}): ${where}${before.heading ? `, under "${shown(before.heading, 80)}"` : ''}`,
        `"${text}"`,
        ...(lostFor.length > 0 ? [`Could reach it before and cannot now: ${lostFor.join(', ')}`] : []),
        ...(change.reason ? [shown(change.reason, 400)] : []),
        ...(weight ? [`Counts double in the health score: it is ${weight}.`] : []),
        ...(incomplete ? [`The comparison is incomplete, so this may be a rule it did not reach: ${incomplete}`] : []),
        ...(gone ? [`${shown(before.file, 200)} is not a file this scan reads now, so this finding is listed against ${rootFiles.length > 0 ? 'the instruction files at the scan root' : 'the path it had'}.`] : []),
      ],
      recommendation:
        'If the rule still applies, put it back in a file the agent loads, or in a document that file points to. ' +
        'If it was removed on purpose, say so where a reviewer will see it: add ' +
        `\`<!-- promptci-ignore: finding/${id} reason: <why the rule was removed> -->\` to ` +
        (gone && rootFiles.length === 0 ? 'an instruction file once one exists, or defer the `lost-directive` check in `.promptci/config.json` with a reason' : shown(noteFile, 200)) +
        '.' +
        (plainNoteFile
          ? ' An agent may read a comment in that file as part of its instructions: to keep the note out of it, defer the `lost-directive` check in `.promptci/config.json` with a reason instead.'
          : '') +
        ' The note can come out once the base no longer has the rule. `promptci diff` shows every rule the comparison moved, weakened or reworded.',
      confidence: CONFIDENCE,
      tags: [LOST_DIRECTIVE_TAG, ...(command ? [LOST_COMMAND_TAG] : []), ...(prohibition ? [LOST_PROHIBITION_TAG] : [])],
      // The evidence states the base's line, which is not what the finding is about.
      ...measurementFingerprint(identity(change)),
    });
  }
  return issues;
}
