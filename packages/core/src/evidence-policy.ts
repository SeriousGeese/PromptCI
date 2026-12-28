/**
 * The evidence policy: two rules the scan applies to every detector's findings
 * in one place, after the detectors run and before per-check config.
 *
 * 1. A cross-reference check (`evidenceType: 'cross-reference'` in the rule
 *    registry) reads a mention in the prose as a claim (a path, a command, a
 *    version, a package, a tool) and compares it with something else: the
 *    repository's files, another instruction, or a table of what is current.
 *    Whether a mention is such a claim is the part these checks get wrong, on
 *    repositories they were not tuned on far more often than not
 *    (benchmarks/precision). Their findings are reported as hints:
 *    tagged `unscored`, so they cost no health-score points, and at `warning`
 *    or below, like the path and command hints of #395.
 *
 * 2. A finding that sits only in reference documents no agent loads (an
 *    un-imported README or CONTRIBUTING, `RepoContext.unloadedReferenceDocs`)
 *    is not reported: it says nothing about what an agent is told. Five kinds
 *    stay: security findings (a credential in a README is real wherever it is),
 *    findings of the repository's own custom rules (it chose the files),
 *    `context-bloat-file` (its own note on a large reference document is
 *    deliberate), `lost-directive` (#624: a rule in such a document is lost
 *    because agents stopped loading the document), and everything in a
 *    repository with no agent-loaded instruction file at all, where the
 *    reference documents are all there is.
 *
 * Pure and deterministic: it reads the findings and the scan's file lists only.
 * A finding's id and wording are left as the check wrote them.
 */

import * as path from 'node:path';
import { isSecurityCheck } from './check-overrides.js';
import { UNSCORED_TAG } from './health-score.js';
import { LOST_DIRECTIVE_CHECK_ID } from './lost-directives.js';
import { findRule } from './rule-registry.js';
import type { InstructionFile, PromptCiIssue } from './types.js';

/** The files the policy needs from a scan's context. */
export type EvidencePolicyContext = {
  readonly files: readonly Pick<InstructionFile, 'path'>[];
  readonly unloadedReferenceDocs?: readonly Pick<InstructionFile, 'path'>[];
};

/** The one check whose findings on a reference document are deliberate. */
const REFERENCE_DOC_CHECK_ID = 'context-bloat-file';

function isReferenceDocOnly(issue: PromptCiIssue, unloaded: ReadonlySet<string>): boolean {
  const paths = issue.filePaths ?? [];
  return paths.length > 0 && paths.every((p) => unloaded.has(path.resolve(p)));
}

/**
 * A cross-reference finding as a hint: unscored, and no higher than `warning`.
 * One its check already reports as a hint is returned as it is, severity included.
 */
function asHint(issue: PromptCiIssue): PromptCiIssue {
  if ((issue.tags ?? []).includes(UNSCORED_TAG)) return issue;
  const capped = issue.severity === 'high' || issue.severity === 'critical';
  return { ...issue, ...(capped ? { severity: 'warning' as const } : {}), tags: [...(issue.tags ?? []), UNSCORED_TAG] };
}

/** Whether a finding is a hint from a cross-reference check: what `ScanInput.hideCrossReferenceHints` sets aside. */
export function isCrossReferenceHint(issue: PromptCiIssue): boolean {
  return findRule(issue.id)?.evidenceType === 'cross-reference' && (issue.tags ?? []).includes(UNSCORED_TAG);
}

/**
 * Apply the evidence policy to a scan's findings. Order is kept, and the input
 * array itself is returned when nothing changes.
 */
export function applyEvidencePolicy(issues: PromptCiIssue[], context: EvidencePolicyContext): PromptCiIssue[] {
  const unloaded = new Set((context.unloadedReferenceDocs ?? []).map((file) => path.resolve(file.path)));
  // With no agent-loaded file, the reference documents are the whole scan: keep their findings.
  const scopeToLoaded = unloaded.size > 0 && context.files.some((file) => !unloaded.has(path.resolve(file.path)));
  let changed = false;
  const out: PromptCiIssue[] = [];
  for (const issue of issues) {
    const rule = findRule(issue.id);
    if (
      scopeToLoaded &&
      issue.category !== 'security' &&
      issue.category !== 'custom' &&
      !(rule !== undefined && isSecurityCheck(rule)) &&
      rule?.id !== REFERENCE_DOC_CHECK_ID &&
      // #624: a lost rule in such a document is lost because agents stopped loading the document.
      rule?.id !== LOST_DIRECTIVE_CHECK_ID &&
      isReferenceDocOnly(issue, unloaded)
    ) {
      changed = true;
      continue;
    }
    if (rule?.evidenceType === 'cross-reference') {
      const hint = asHint(issue);
      changed ||= hint !== issue;
      out.push(hint);
      continue;
    }
    out.push(issue);
  }
  return changed ? out : issues;
}
