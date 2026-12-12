import { findRule, parseCheckOverrides, RULE_REGISTRY } from '@promptci/core';
import type { RuleEntry } from '@promptci/core';

type MeasuredPrecision = {
  right: number;
  judged: number;
};

// These are the committed v0.5.1 train-set counts. Omit checks below the
// benchmark's minJudged threshold (5); holdout labels are never used.
const TRAIN_PRECISION: Readonly<Record<string, MeasuredPrecision>> = {
  'agent-practice': { right: 10, judged: 25 },
  'ai-config-mcp-unpinned-launch': { right: 5, judged: 5 },
  'ai-config-skill-dead-ref': { right: 1, judged: 32 },
  'ai-config-skill-name-dir-mismatch': { right: 33, judged: 33 },
  'buried-critical': { right: 9, judged: 13 },
  'ci-align': { right: 4, judged: 8 },
  'cmd-validity': { right: 9, judged: 22 },
  'context-bloat-file': { right: 66, judged: 84 },
  'context-bloat-total': { right: 8, judged: 8 },
  'dead-ref': { right: 11, judged: 52 },
  duplicate: { right: 28, judged: 45 },
  'missing-context': { right: 5, judged: 11 },
  'negative-overload': { right: 20, judged: 30 },
  'per-file-behavior': { right: 2, judged: 7 },
  'security-pack': { right: 8, judged: 12 },
  'skill-supply-chain-remote-exec': { right: 6, judged: 6 },
  'skill-supply-chain-unpinned-remote-dep': { right: 7, judged: 8 },
  stale: { right: 0, judged: 6 },
  vague: { right: 1, judged: 19 },
};

const PRECISION_SOURCE = 'v0.5.1 train sets';
export type CheckExplanation = {
  checkId: string;
  findingId?: string;
  title: string;
  categories: RuleEntry['categories'];
  defaultSeverity: RuleEntry['defaultSeverity'];
  scoring: RuleEntry['scoring'];
  agents: RuleEntry['agents'];
  covers?: RuleEntry['covers'];
  precision?: {
    right: number;
    judged: number;
    percent: number;
    source: string;
  };
  configuration: {
    checks: Record<string, 'off' | { defer: { until: string; reason: string } }>;
    securityNote?: string;
    inlineSuppression: string;
  };
};

function disableConfiguration(
  rule: RuleEntry,
  findingId?: string,
): Pick<CheckExplanation, 'configuration'>['configuration'] {
  const isSecurity = rule.categories.includes('security');
  return {
    checks: {
      [rule.id]: isSecurity
        ? { defer: { until: 'YYYY-MM-DD', reason: 'Explain why this exception is needed.' } }
        : 'off',
    },
    ...(isSecurity
      ? { securityNote: 'Security checks cannot be switched off; a deferral expires after at most 90 days.' }
      : {}),
    inlineSuppression: `<!-- promptci-ignore: finding/${findingId ?? '<finding-id>'} reason: Explain why this finding does not apply. -->`,
  };
}

function suggestedCheckId(input: string): string | undefined {
  const base = input.includes(':')
    ? input.slice(0, input.indexOf(':'))
    : input.replace(/-[0-9a-f]{12}$/i, '');
  for (const candidate of base === input ? [input] : [input, base]) {
    try {
      parseCheckOverrides({ [candidate]: 'off' }, 'explain');
    } catch (err) {
      const suggestion = /\(did you mean "([^"]+)"\?\)/.exec(err instanceof Error ? err.message : '');
      if (suggestion?.[1]) return suggestion[1];
    }
  }
  return undefined;
}

export function explainCheck(input: string): CheckExplanation {
  const rule = RULE_REGISTRY.find((entry) => entry.id === input) ?? findRule(input);
  if (!rule) {
    const suggestion = suggestedCheckId(input);
    throw new Error(
      `Unknown check or finding id ${JSON.stringify(input)}${suggestion ? ` (did you mean "${suggestion}"?)` : ''}`,
    );
  }

  const precision = TRAIN_PRECISION[rule.id];
  return {
    checkId: rule.id,
    ...(rule.id !== input ? { findingId: input } : {}),
    title: rule.title,
    categories: rule.categories,
    defaultSeverity: rule.defaultSeverity,
    scoring: rule.scoring,
    agents: rule.agents,
    ...(rule.covers ? { covers: rule.covers } : {}),
    ...(precision
      ? {
          precision: {
            ...precision,
            percent: Math.round((1000 * precision.right) / precision.judged) / 10,
            source: PRECISION_SOURCE,
          },
        }
      : {}),
    configuration: disableConfiguration(rule, rule.id === input ? undefined : input),
  };
}

export function formatExplanation(explanation: CheckExplanation): string {
  const lines = [
    `Check: ${explanation.checkId}`,
    ...(explanation.findingId ? [`Finding: ${explanation.findingId}`] : []),
    `Looks for: ${explanation.title}`,
    `Categories: ${explanation.categories.join(', ')}`,
    `Default severity: ${explanation.defaultSeverity === 'varies' ? 'varies by finding' : explanation.defaultSeverity}`,
    `Scoring: ${explanation.scoring === 'hint' ? 'hint (unscored)' : explanation.scoring === 'varies' ? 'varies by finding' : 'scored'}`,
    `Agents: ${explanation.agents === 'all' ? 'all' : explanation.agents.join(', ')}`,
  ];
  if (explanation.covers) lines.push('Also covers:', ...explanation.covers.map((item) => `  - ${item}`));
  if (explanation.precision) {
    const { percent, right, judged, source } = explanation.precision;
    lines.push(`Measured precision: ${percent}% (${right}/${judged} judged; ${source})`);
  }
  lines.push(
    `Configure: ${JSON.stringify({ checks: explanation.configuration.checks })}`,
  );
  if (explanation.configuration.securityNote) lines.push(explanation.configuration.securityNote);
  lines.push(`Inline suppression: ${explanation.configuration.inlineSuppression}`);
  return `${lines.join('\n')}\n`;
}

export function runExplain(input: string, json = false): void {
  const explanation = explainCheck(input);
  process.stdout.write(json ? `${JSON.stringify(explanation, null, 2)}\n` : formatExplanation(explanation));
}
