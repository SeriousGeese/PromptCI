/**
 * Negative-instruction overload detector (FEAT-010).
 *
 * Models follow positive directives ("use const") more reliably than
 * prohibitions ("don't use var"). A file whose directive sentences are
 * overwhelmingly phrased as prohibitions is harder to follow than the same
 * guidance framed positively.
 *
 * Heuristic: read the file's sentences through the sentence-role layer
 * (sentence-roles.ts), count the directives by polarity, and — when there are
 * enough directives to be meaningful — flag files where more than 40% of the
 * directives are negative. Info severity only; the wording is deliberately
 * cautious and the recommendation offers a positive-rewrite hint.
 *
 * pcic-55dy: an unscored information hint. In PromptCI's behaviour evals
 * (2026-11-19, Claude Code 2.1.327 with Sonnet 5.5) a rule phrased as a prohibition was
 * followed as often as the same rule phrased positively, so the finding states
 * that evidence and keeps the rewrite advice as information only.
 *
 * Deterministic and rule-based: no clock, network, or randomness.
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { InstructionFile, PromptCiIssue } from './types.js';
import { INSTRUCTION_FILE_TYPES } from './types.js';
import { snippet } from './evidence.js';
import { fileIdPath } from './finding-id.js';
import { measurementFingerprint } from './baseline.js';
import { NO_CHANGE_TAG, UNSCORED_TAG } from './health-score.js';
import { BEHAVIOUR_EVALS_METHOD } from './behaviour-evals.js';
import { isRule, sentenceRoles, type RoledSentence } from './sentence-roles.js';

/** Persistent, always-loaded instruction files this detector applies to. */
const TARGET_FILE_TYPES = INSTRUCTION_FILE_TYPES;

const MIN_DIRECTIVES = 8; // below this the ratio is too noisy to be meaningful
const NEGATIVE_RATIO_THRESHOLD = 0.4; // > 40% negative → finding

/**
 * #412: the directives come from the sentence-role layer, not from a marker list. A sentence counts
 * only when it asks something of the reader: an imperative, a prohibition, a person with a modal,
 * a thing with must/should, or the directive part of a conditional. Descriptions of behaviour
 * ("this module never checks membership", "the extension host can't require it"), headings, table
 * cells, quoted examples and questions do not count, and a negation inside a condition ("if they
 * don't make sense, ask") does not make the rule negative. A rule's polarity is its leading verb's:
 * "Use bun (never npm)" is a positive rule with a parenthetical.
 */
function directivesOf(content: string): { negatives: RoledSentence[]; positives: number } {
  const negatives: RoledSentence[] = [];
  let positives = 0;
  for (const s of sentenceRoles(content).sentences) {
    if (!isRule(s)) continue;
    if (s.directive!.polarity === 'dont') negatives.push(s);
    else positives++;
  }
  return { negatives, positives };
}

function issueId(filePath: string): string {
  const hash = crypto.createHash('sha1').update(`negative-overload:${filePath}`).digest('hex').slice(0, 12);
  return `negative-overload-${hash}`;
}

export function detectNegativeInstructionOverload(files: InstructionFile[]): PromptCiIssue[] {
  const issues: PromptCiIssue[] = [];

  for (const file of files) {
    if (!TARGET_FILE_TYPES.has(file.fileType)) continue;

    const { negatives, positives: positiveCount } = directivesOf(file.content);
    const total = negatives.length + positiveCount;
    if (total < MIN_DIRECTIVES) continue;

    const ratio = negatives.length / total;
    if (ratio <= NEGATIVE_RATIO_THRESHOLD) continue;

    const fileName = path.basename(file.path);
    const pct = Math.round(ratio * 100);
    const examples = negatives.slice(0, 3);

    issues.push({
      id: issueId(fileIdPath(file)),
      severity: 'info',
      category: 'agent_practices',
      title: 'High proportion of negative instructions',
      summary:
        `About ${pct}% of the directive sentences in "${fileName}" are phrased as prohibitions ` +
        `(${negatives.length} of ${total}). Some prompt-writing advice holds that models follow positive ` +
        `directives more reliably than prohibitions, but in PromptCI's behaviour evals Claude Code followed a rule ` +
        `phrased as a prohibition as often as the same rule phrased positively (5 of 5 runs each). This is ` +
        `information, not a defect, and it does not count toward the health score.`,
      filePaths: [file.path],
      locations: examples.map((e) => ({ filePath: file.path, startLine: e.startLine, endLine: e.endLine })),
      evidence: examples.map((e) => `Negative directive (line ${e.startLine}): "${snippet(e.text, 100)}"`),
      recommendation:
        'No change needed on the evidence so far. If you prefer positive phrasing for readability, a ' +
        'prohibition can often be rewritten as a positive directive, e.g. instead of "don\'t use var", write ' +
        '"always use const or let"; keep prohibitions where no positive form is possible. ' +
        `${BEHAVIOUR_EVALS_METHOD}.`,
      confidence: 0.5,
      tags: [UNSCORED_TAG, NO_CHANGE_TAG],
      // #504: one finding per file, about the file's ratio; the three directives shown are
      // examples, so neither their line numbers nor which three come first is its identity.
      ...measurementFingerprint(`negative-overload:${fileIdPath(file)}`),
    });
  }

  return issues;
}
