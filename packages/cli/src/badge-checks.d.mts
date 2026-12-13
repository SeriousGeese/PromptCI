import type { ReportChecks } from '@promptci/core';

export type BadgeCheckInput = Pick<ReportChecks, 'applicable' | 'detectedAgents' | 'disabled' | 'overridden'> & {
  /** #491: the checks deferred on the scan date; only `id` is read. */
  deferred?: ReadonlyArray<Pick<NonNullable<ReportChecks['deferred']>[number], 'id'>>;
};

export type BadgeCheckCounts = {
  run: number;
  ignored: number;
  overridden: number;
  modified: boolean;
};

export function summarizeBadgeChecks(checks: BadgeCheckInput): BadgeCheckCounts;
