/**
 * `promptci doctor --checks` (#460): the resolved check setup for one
 * repository. Read-only: it scans in memory and prints, and writes no report,
 * baseline or config.
 */

import * as path from 'node:path';
import { AGENT_LABELS, MAX_DEFERRAL_DAYS, formatDaysLeft, resolveChecks, scan } from '@promptci/core';
import type { AgentId, ResolvedCheck, RuleEntry } from '@promptci/core';
import { loadConfig } from '../config.js';
import type { CliConfig } from '../config.js';
import { requireDirectoryOrExit } from '../lib/directory.js';

export type DoctorChecksOptions = {
  scanPath?: string;
};

function agentNames(agents: readonly AgentId[]): string {
  return agents.map((agent) => AGENT_LABELS[agent]).join(', ');
}

function severityOf(check: ResolvedCheck): string {
  const fallback = check.rule.defaultSeverity === 'varies' ? 'varies by finding' : check.rule.defaultSeverity;
  return check.severity === undefined ? fallback : `${check.severity} (default: ${fallback})`;
}

/** `scored`, `hint` or `varies`; the older vague-guidance key is the one setting that changes it. */
function scoringOf(check: ResolvedCheck): string {
  return check.severitySource === 'vagueGuidanceSeverity' ? 'scored' : check.rule.scoring;
}

function coversLines(rule: RuleEntry, indent: string): string[] {
  if (!rule.covers) return [];
  return [`${indent}one id for ${rule.covers.length} checks, configured together:`, ...rule.covers.map((c) => `${indent}  - ${c}`)];
}

/** #491: a deferral with its end date and the days left, or the day it lapsed. */
function deferralOf(check: ResolvedCheck): string | undefined {
  const deferral = check.deferral;
  if (deferral === undefined) return undefined;
  return deferral.active
    ? `deferred until ${deferral.until} (${formatDaysLeft(deferral.daysLeft)}): ${deferral.reason}`
    : `deferral lapsed on ${deferral.until}, findings are reported again (was: ${deferral.reason})`;
}

function overrideLines(resolved: readonly ResolvedCheck[], config: CliConfig, width: number): string[] {
  const lines: string[] = [];
  for (const check of resolved) {
    const parts: string[] = [];
    if (check.state === 'off') {
      parts.push('off');
    } else if (check.severitySource === 'vagueGuidanceSeverity') {
      parts.push(`severity ${check.severity}, scored (from vagueGuidanceSeverity)`);
    } else if (check.severity !== undefined) {
      const on = check.rule.id === 'action-pin' ? 'on, ' : '';
      parts.push(`${on}severity ${severityOf(check)}`);
    } else if (check.rule.id === 'action-pin' && config.actionPinning === true) {
      parts.push('on (from actionPinning: true)');
    }
    const deferral = deferralOf(check);
    if (deferral !== undefined) parts.push(deferral);
    if (parts.length > 0) lines.push(`  ${check.rule.id.padEnd(width)}  ${parts.join('; ')}`);
  }
  return lines;
}

/** The text `doctor --checks` prints. Pure, so tests can read it without a process. */
export function formatDoctorChecks(resolved: readonly ResolvedCheck[], agents: readonly AgentId[], config: CliConfig): string {
  // Wide enough for most ids; the few longer ones push their own line out.
  const width = Math.min(36, Math.max(...resolved.map((check) => check.rule.id.length)));
  const on = resolved.filter((check) => check.state === 'on');
  const off = resolved.filter((check) => check.state === 'off' || check.state === 'off-by-default');
  const noAgent = resolved.filter((check) => check.state === 'no-agent');
  const lines: string[] = [];

  lines.push('PromptCI checks');
  lines.push('--------------------------------------------------');
  lines.push(
    `Detected agents: ${agents.length > 0 ? agentNames(agents) : 'none (no agent-specific instruction file; the files are read as one generic context)'}`,
  );
  lines.push(`Checks that apply: ${on.length} of ${resolved.length}`);
  if (config.asOf !== undefined) lines.push(`Scan date for deferrals: ${config.asOf} (UTC; set PROMPTCI_AS_OF to use another)`);
  lines.push('');

  const overrides = overrideLines(resolved, config, width);
  lines.push('Overrides in effect (.promptci/config.json):');
  lines.push(...(overrides.length > 0 ? overrides : ['  none']));
  lines.push('');

  lines.push(`Checks that apply (${on.length}): id, severity, scored or hint, what it reports`);
  for (const check of on) {
    lines.push(`  ${check.rule.id.padEnd(width)}  ${severityOf(check)}, ${scoringOf(check)}: ${check.rule.title}`);
    lines.push(...coversLines(check.rule, '      '));
  }
  lines.push('');

  if (off.length > 0) {
    lines.push(`Off (${off.length}):`);
    for (const check of off) {
      const why =
        check.state === 'off'
          ? 'turned off in checks'
          : 'off by default; turn it on with "actionPinning": true or a severity in checks';
      lines.push(`  ${check.rule.id.padEnd(width)}  ${why}`);
      lines.push(...coversLines(check.rule, '      '));
    }
    lines.push('');
  }

  if (noAgent.length > 0) {
    lines.push(`Not applicable here, the agent was not detected (${noAgent.length}):`);
    for (const check of noAgent) {
      lines.push(`  ${check.rule.id.padEnd(width)}  ${agentNames(check.rule.agents === 'all' ? [] : check.rule.agents)}`);
    }
    lines.push('');
  }

  lines.push('Configure a check by its id under "checks" in .promptci/config.json: "off", or { "severity": "info|warning|high|critical" }.');
  lines.push(
    `A security check cannot be "off" or lowered. Any check can be deferred for at most ${MAX_DEFERRAL_DAYS} days: { "defer": { "until": "YYYY-MM-DD", "reason": "..." } }.`,
  );
  return lines.join('\n') + '\n';
}

export async function runDoctorChecks(options: DoctorChecksOptions): Promise<void> {
  const resolvedPath = path.resolve(options.scanPath ?? process.cwd());
  await requireDirectoryOrExit(resolvedPath);

  let config: CliConfig;
  try {
    config = await loadConfig(resolvedPath);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  // The same inputs `promptci scan` uses, so the agents and the counts match its
  // report. scan() only reads; the report is not written anywhere.
  const report = await scan({
    repoPath: resolvedPath,
    projectType: config.projectType,
    include: config.include,
    exclude: config.exclude,
    vagueGuidanceSeverity: config.vagueGuidanceSeverity,
    actionPinning: config.actionPinning,
    checks: config.checks,
    asOf: config.asOf,
    dataTables: config.dataTables,
  });
  const agents = report.checks?.detectedAgents ?? [];
  const resolved = resolveChecks({
    checks: config.checks,
    asOf: config.asOf,
    actionPinning: config.actionPinning,
    vagueGuidanceSeverity: config.vagueGuidanceSeverity,
    agents,
    findingIds: [
      ...report.issues,
      ...(report.suppressedIssues ?? []),
      ...(report.checks?.deferred ?? []).flatMap((entry) => entry.findings),
    ].map((issue) => issue.id),
  });
  process.stdout.write(formatDoctorChecks(resolved, agents, config));
}
