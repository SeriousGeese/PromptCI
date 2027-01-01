/**
 * #623: the check `promptci fix` and `promptci context optimize --write` run on their own output
 * before writing it. A change that would leave a directive (a rule or a command) reachable by no
 * agent that could reach it before is refused, and so is one the check could not finish
 * comparing: what was not compared is not known to be kept.
 */
import { agentLabel, checkDirectivesKept } from '@promptci/core';
import type { DirectiveChange, DirectiveCheck, FileChange, ScanInput } from '@promptci/core';

type Source = Pick<ScanInput, 'repoPath' | 'projectType' | 'include' | 'exclude'>;

/** Repository text on one line, without control characters. */
export function oneLine(text: string, max = 160): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** The lines that say which directives a change would lose. */
export function directiveLossLines(lost: readonly DirectiveChange[]): string[] {
  const lines = [`This change would lose ${lost.length} directive${lost.length === 1 ? '' : 's'} that an agent can reach now:`];
  for (const d of lost) {
    const agents = d.agents.filter((a) => a.status === 'lost').map((a) => agentLabel(a.agent)).join(', ');
    lines.push(`  - ${d.before.file}:${d.before.line} (${d.before.kind}, lost for ${agents}): ${oneLine(d.before.text)}`);
  }
  lines.push('Directives are matched by wording, so check each one: `promptci diff --base <ref>` shows every match after an edit.');
  return lines;
}

/** The lines that say why a change could not be checked. */
export function directiveIncompleteLines(incomplete: readonly string[]): string[] {
  return [
    'This change could not be checked for lost directives, because the comparison is incomplete:',
    ...incomplete.map((note) => `  - ${oneLine(note, 400)}`),
    'A directive that was not compared is not known to be kept.',
  ];
}

/** The lines that say which directives a change takes out of the files loaded on every turn. Not a refusal. */
export function directiveMovedLines(moved: readonly DirectiveChange[]): string[] {
  const lines = [
    `This change moves ${moved.length} directive${moved.length === 1 ? '' : 's'} out of the files loaded on every turn. ` +
      `${moved.length === 1 ? 'It stays' : 'They stay'} reachable, but an agent reads ${moved.length === 1 ? 'it' : 'them'} only on demand:`,
  ];
  for (const d of moved) {
    const agents = d.agents.filter((a) => a.status === 'moved').map((a) => agentLabel(a.agent)).join(', ');
    const now = d.after ? ` now at ${d.after.file}:${d.after.line}` : '';
    lines.push(`  - ${d.before.file}:${d.before.line} (${d.before.kind}, on demand for ${agents}${now ? `,${now}` : ''}): ${oneLine(d.before.text)}`);
  }
  return lines;
}

/** Why the changes behind `check` must not be written, or undefined when they may be. */
export function directiveRefusalLines(check: DirectiveCheck): string[] | undefined {
  const lines: string[] = [];
  if (check.incomplete.length > 0) lines.push(...directiveIncompleteLines(check.incomplete));
  if (check.lost.length > 0) lines.push(...directiveLossLines(check.lost));
  return lines.length > 0 ? lines : undefined;
}

/** For `applyChangesInteractively`'s `refuse`: why a unit's changes must not be written, or undefined when they may be. */
export function directiveGuard(source: Source): (changes: FileChange[]) => Promise<string[] | undefined> {
  return async (changes) => directiveRefusalLines(await checkDirectivesKept(source, changes));
}
