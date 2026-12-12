import { RULE_REGISTRY } from '@promptci/core';

const rulesById = new Map(RULE_REGISTRY.map((rule) => [rule.id, rule]));

export function summarizeBadgeChecks(checks) {
  const detectedAgents = new Set(checks.detectedAgents);
  const ignored = new Set(
    checks.disabled.filter((id) => {
      const rule = rulesById.get(id);
      return rule && (rule.agents === 'all' || rule.agents.some((agent) => detectedAgents.has(agent)));
    }),
  ).size;

  return {
    run: checks.applicable,
    ignored,
    overridden: checks.overridden.length,
    modified: checks.disabled.length > 0 || checks.overridden.length > 0,
  };
}
