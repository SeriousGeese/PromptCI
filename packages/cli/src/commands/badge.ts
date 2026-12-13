import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { scan } from '@promptci/core';
import { loadConfig } from '../config.js';
import { resolveAsOf } from '../lib/as-of.js';
import { checkDirectory, errorDetail, isMissingPathError } from '../lib/directory.js';
import { BADGE_LABEL, badgeMarkdown, buildBadge, gitignoreException } from '../badge.js';
import type { ShieldsBadge } from '../badge.js';
import { summarizeBadgeChecks } from '../badge-checks.mjs';
import type { BadgeCheckInput } from '../badge-checks.mjs';

/**
 * `promptci badge` — write a Shields.io endpoint JSON for the health score.
 *
 * The badge is self-reported: commit the file and point a shields.io endpoint
 * badge at its raw URL. Only the score and check counts are written — no finding
 * text, file names, or file contents.
 */

export const DEFAULT_BADGE_PATH = path.join('.promptci', 'health-badge.json');

export type BadgeOptions = {
  scanPath?: string;
  /** Read the score from an existing report.json instead of scanning (relative to scanPath). */
  report?: string;
  /** Where to write the badge JSON (relative to scanPath). */
  output?: string;
  label?: string;
};

export type BadgeResult = {
  outputPath: string;
  badge: ShieldsBadge;
  score: number;
};

async function assertDirectory(resolvedPath: string): Promise<void> {
  const error = await checkDirectory(resolvedPath);
  if (error !== null) throw new Error(error);
}

type BadgeReport = {
  score: number;
  checks?: BadgeCheckInput;
};

function isBadgeCheckInput(value: unknown): value is BadgeCheckInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const checks = value as Record<string, unknown>;
  return (
    typeof checks.applicable === 'number' &&
    Number.isInteger(checks.applicable) &&
    checks.applicable >= 0 &&
    Array.isArray(checks.detectedAgents) &&
    checks.detectedAgents.every((agent) => typeof agent === 'string') &&
    Array.isArray(checks.disabled) &&
    checks.disabled.every((id) => typeof id === 'string') &&
    Array.isArray(checks.overridden) &&
    // #491: present only when a check is deferred; each entry names its check.
    (checks.deferred === undefined ||
      (Array.isArray(checks.deferred) &&
        checks.deferred.every(
          (entry) => typeof entry === 'object' && entry !== null && typeof (entry as { id?: unknown }).id === 'string',
        )))
  );
}

async function scoreFromReport(reportPath: string): Promise<BadgeReport> {
  let raw: string;
  try {
    raw = await fs.readFile(reportPath, 'utf-8');
  } catch (err) {
    if (isMissingPathError(err)) {
      throw new Error(`report file not found: "${reportPath}". Run "promptci scan" first, or omit --report to scan now.`, {
        cause: err,
      });
    }
    throw new Error(`cannot read report file "${reportPath}": ${errorDetail(err)}`, { cause: err });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `report file "${reportPath}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  const report = parsed as { healthScore?: unknown; checks?: unknown } | null;
  const score = report?.healthScore;
  if (typeof score !== 'number' || !Number.isFinite(score)) {
    throw new Error(`report file "${reportPath}" has no numeric "healthScore" field.`);
  }
  if (report?.checks !== undefined && !isBadgeCheckInput(report.checks)) {
    throw new Error(`report file "${reportPath}" has an invalid "checks" block.`);
  }
  return { score, ...(report?.checks ? { checks: report.checks } : {}) };
}

async function scoreFromScan(resolvedPath: string): Promise<BadgeReport> {
  // Same config the `scan` command applies, so the badge shows the score a
  // `promptci scan` of this repo would print. Reports are not written.
  const config = await loadConfig(resolvedPath);
  const report = await scan({
    repoPath: resolvedPath,
    projectType: config.projectType,
    include: config.include,
    exclude: config.exclude,
    contextBudget: config.contextBudget,
    fileContextBudget: config.fileContextBudget,
    targetModel: config.targetModel,
    vagueGuidanceSeverity: config.vagueGuidanceSeverity,
    actionPinning: config.actionPinning,
    checks: config.checks,
    asOf: config.asOf ?? resolveAsOf(),
    dataTables: config.dataTables,
  });
  return {
    score: report.healthScore,
    ...(report.checks ? { checks: report.checks } : {}),
  };
}

/**
 * The enclosing git work tree root (nearest ancestor holding `.git`), or
 * `start` itself when there is none. The raw.githubusercontent URL is relative
 * to the repository root, not to a nested `--path` package.
 */
function repoRootFor(start: string): string {
  let dir = start;
  for (;;) {
    if (existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return start;
    dir = parent;
  }
}

export async function runBadge(options: BadgeOptions): Promise<BadgeResult> {
  const resolvedPath = path.resolve(options.scanPath ?? process.cwd());
  await assertDirectory(resolvedPath);

  const label = options.label?.trim() || BADGE_LABEL;
  const result = options.report
    ? await scoreFromReport(path.resolve(resolvedPath, options.report))
    : await scoreFromScan(resolvedPath);

  const checks = result.checks ? summarizeBadgeChecks(result.checks) : undefined;
  const badge = buildBadge(result.score, label, checks);
  const outputPath = path.resolve(resolvedPath, options.output ?? DEFAULT_BADGE_PATH);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, JSON.stringify(badge, null, 2) + '\n', 'utf-8');

  const posixRel = (from: string) => path.relative(from, outputPath).replace(/\\/g, '/') || outputPath;
  const shown = posixRel(resolvedPath);
  const repoPath = posixRel(repoRootFor(resolvedPath));
  process.stdout.write(
    `Wrote ${shown} (${badge.message}, ${badge.color}).\n` +
      '\n' +
      'Commit it, then add a shields.io endpoint badge to your README:\n' +
      '\n' +
      `  ${badgeMarkdown(label, repoPath, checks)}\n`,
  );
  const exception = gitignoreException(repoPath);
  if (exception) {
    // The recommended stanza ignores `.promptci/*`; without a negation the
    // badge file would silently never be committed.
    process.stdout.write(
      '\nThe recommended PromptCI .gitignore stanza ignores .promptci/*; add an exception so the\n' +
        'badge file can be committed:\n' +
        '\n' +
        `  ${exception}\n`,
    );
  }

  return { outputPath, badge, score: result.score };
}
