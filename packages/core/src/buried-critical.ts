/**
 * Buried critical-instruction detector (FEAT-011).
 *
 * Opinion-grade hint (#183). Some prompt-engineering advice holds that a long
 * file which puts its highest-stakes instructions ("never", "critical", "MUST
 * NOT", "security", "dangerous") at the very bottom may have them applied less
 * reliably. The guidance is contested: Anthropic's long-context advice puts long
 * documents at the top and the query or instructions at the end. So this is an
 * info hint that costs no health-score points, not a defect.
 *
 * Heuristic: for files longer than 100 lines, find the lines carrying a
 * high-severity keyword. If more than 60% of those lines sit in the bottom half
 * of the file, emit an info finding suggesting the critical guidance be
 * promoted toward the top.
 *
 * #412: the finding is kept only when one of the bottom-half keyword lines starts
 * a sentence the sentence-role layer reads as a rule, or is a heading ("### Must
 * Not"). A file whose late hits are all descriptions ("preserving critical
 * context"), examples or questions has no critical rule buried, whatever the
 * ratio; the evidence then cites that rule. The ratio itself still counts every
 * keyword line, so no finding appears that did not before.
 *
 * pcic-55dy: in PromptCI's behaviour evals (2026-11-19, Claude Code 2.1.327 with
 * Sonnet 5.5) a critical rule at the bottom of a long file was followed as often as the
 * same rule at the top, so the finding states that evidence and keeps the
 * move-it-up advice as information only.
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
import { isRule, sentenceRoles } from './sentence-roles.js';

/** Persistent, always-loaded instruction files this detector applies to. */
const TARGET_FILE_TYPES = INSTRUCTION_FILE_TYPES;

/**
 * High-severity keywords. Word-boundary matched, case-insensitive, so "MUST
 * NOT" matches regardless of casing and "security" does not match inside an
 * unrelated longer token.
 */
const HIGH_SEVERITY_KEYWORDS: RegExp[] = [
  /\bnever\b/i,
  /\bcritical\b/i,
  /\bmust\s+not\b/i,
  /\bsecurity\b/i,
  /\bdangerous\b/i,
];

/** A heading that is itself a prohibition, so the list under it is a block of rules. */
const PROHIBITION_HEADING_RE = /\b(?:never|must\s+not|do\s+not|don['’]t|forbidden|prohibited|not\s+allowed)\b/i;

const MIN_LINES = 100; // only long files can meaningfully "bury" content
const BOTTOM_HALF_RATIO_THRESHOLD = 0.6; // > 60% of keyword lines in bottom half

function lineHasKeyword(line: string): boolean {
  return HIGH_SEVERITY_KEYWORDS.some((re) => re.test(line));
}

function issueId(filePath: string): string {
  const hash = crypto.createHash('sha1').update(`buried-critical:${filePath}`).digest('hex').slice(0, 12);
  return `buried-critical-${hash}`;
}

export function detectBuriedCriticalInstructions(files: InstructionFile[]): PromptCiIssue[] {
  const issues: PromptCiIssue[] = [];

  for (const file of files) {
    if (!TARGET_FILE_TYPES.has(file.fileType)) continue;

    const lines = file.content.split(/\r?\n/);
    // Drop a single trailing empty line from a file-final newline so the
    // midpoint reflects real content lines.
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

    const lineCount = lines.length;
    if (lineCount <= MIN_LINES) continue;

    const midpoint = Math.floor(lineCount / 2);

    const keywordLines: number[] = []; // 1-based line numbers
    let bottomHalfCount = 0;
    let inFence = false;

    for (let i = 0; i < lineCount; i++) {
      const line = lines[i] ?? '';
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (!lineHasKeyword(line)) continue;

      keywordLines.push(i + 1);
      if (i >= midpoint) bottomHalfCount++;
    }

    if (keywordLines.length === 0) continue;

    const bottomRatio = bottomHalfCount / keywordLines.length;
    if (bottomRatio <= BOTTOM_HALF_RATIO_THRESHOLD) continue;

    // The first late rule carrying a keyword on one of its bottom-half lines, or a heading that is
    // itself a prohibition ("### Must Not"); a topic heading ("## Security") names no rule.
    const lineStart = new Array<number>(lines.length);
    for (let k = 0, at = 0; k < lines.length; k++) {
      lineStart[k] = at;
      at += lines[k]!.length;
      at += file.content.startsWith('\r\n', at) ? 2 : 1;
    }
    let lateRule: { line: number; text: string } | undefined;
    for (const sentence of sentenceRoles(file.content).sentences) {
      if (sentence.endLine <= midpoint) continue;
      const heading = sentence.role === 'heading';
      if (!isRule(sentence) && !heading) continue;
      if (heading && !PROHIBITION_HEADING_RE.test(sentence.text)) continue;
      // The keyword must sit in this sentence's own source, on a bottom-half line: "The cache never
      // expires. Restart the worker." does not make the second sentence critical.
      let line = 0;
      for (let ln = Math.max(sentence.startLine, midpoint + 1); ln <= sentence.endLine && !line; ln++) {
        const from = Math.max(lineStart[ln - 1]!, sentence.start);
        const to = Math.min(lineStart[ln - 1]! + (lines[ln - 1] ?? '').length, sentence.end);
        if (to > from && lineHasKeyword(file.content.slice(from, to))) line = ln;
      }
      if (!line) continue;
      lateRule = { line, text: sentence.text };
      break;
    }
    if (!lateRule) continue;

    const fileName = path.basename(file.path);
    const pct = Math.round(bottomRatio * 100);
    const bottomLineNumbers = keywordLines.filter((ln) => ln > midpoint);

    issues.push({
      id: issueId(fileIdPath(file)),
      severity: 'info',
      category: 'structure',
      title: 'Critical instructions near the bottom of a long file',
      summary:
        `${pct}% of the high-severity lines in "${fileName}" (${bottomHalfCount} of ` +
        `${keywordLines.length}) sit in the bottom half of a ${lineCount}-line file. Some ` +
        `prompt-writing advice favours putting critical rules near the top of a long file, ` +
        `though other guidance favours the end; this is a style hint, not a known defect. In PromptCI's ` +
        `behaviour evals Claude Code followed a critical rule at the bottom of a long file as often as the same ` +
        `rule at the top (5 of 5 runs each).`,
      filePaths: [file.path],
      locations: bottomLineNumbers.slice(0, 5).map((ln) => ({ filePath: file.path, startLine: ln, endLine: ln })),
      evidence: [
        `Keyword lines in bottom half: ${bottomLineNumbers.slice(0, 8).join(', ')}` +
          (bottomLineNumbers.length > 8 ? ', …' : ''),
        `e.g. line ${lateRule.line}: "${snippet(lateRule.text, 100)}"`,
      ],
      recommendation:
        'No change needed on the evidence so far. If you want the highest-stakes instructions ' +
        '(security rules, "never"/"must not" constraints) easy for people to find, a short summary of ' +
        `them near the top of the file can point to the detail below. ${BEHAVIOUR_EVALS_METHOD}.`,
      confidence: 0.3,
      tags: [UNSCORED_TAG, NO_CHANGE_TAG],
      // #504: one finding per file, about where its keyword lines sit; the line numbers
      // listed and the example are not its identity.
      ...measurementFingerprint(`buried-critical:${fileIdPath(file)}`),
    });
  }

  return issues;
}
