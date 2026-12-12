import type { ReportChecks } from '@promptci/core';

export type BadgeCheckInput = Pick<ReportChecks, 'applicable' | 'detectedAgents' | 'disabled' | 'overridden'> & {
  deferred?: string[];
};

export type BadgeCheckCounts = {
  run: number;
  ignored: number;
  overridden: number;
  modified: boolean;
};

export function summarizeBadgeChecks(checks: BadgeCheckInput): BadgeCheckCounts;
