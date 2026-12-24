/**
 * #623: the check `promptci fix` and `promptci context optimize --write` run on their own output
 * before writing it. A change that would leave a directive (a rule or a command) reachable by no
 * agent that could reach it before is refused.
 */
import { agentLabel, directivesLostByChanges } from '@promptci/core';
import type { DirectiveChange, FileChange, ScanInput } from '@promptci/core';

type Source = Pick<ScanInput, 'repoPath' | 'projectType' | 'include' | 'exclude'>;

/** Repository text on one line, without control characters. */
function oneLine(text: string, max = 160): string {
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

/** For `applyChangesInteractively`'s `refuse`: the loss lines of a unit's changes, or undefined when it loses nothing. */
export function directiveGuard(source: Source): (changes: FileChange[]) => Promise<string[] | undefined> {
  return async (changes) => {
    const lost = await directivesLostByChanges(source, changes);
    return lost.length > 0 ? directiveLossLines(lost) : undefined;
  };
}
