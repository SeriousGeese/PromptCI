import { RULE_REGISTRY } from '@promptci/core';

const rulesById = new Map(RULE_REGISTRY.map((rule) => [rule.id, rule]));

/**
 * The counts the badge shows. "Ignored" is every check that would otherwise apply
 * to the detected agents and is either turned off or deferred (#491); a lapsed
 * deferral is not ignored, since its findings count again.
 */
export function summarizeBadgeChecks(checks) {
  const detectedAgents = new Set(checks.detectedAgents);
  const deferred = (checks.deferred ?? []).map((entry) => entry.id);
  const ignored = new Set(
    [...checks.disabled, ...deferred].filter((id) => {
      const rule = rulesById.get(id);
      return rule && (rule.agents === 'all' || rule.agents.some((agent) => detectedAgents.has(agent)));
    }),
  ).size;

  return {
    run: checks.applicable,
    ignored,
    overridden: checks.overridden.length,
    modified: checks.disabled.length > 0 || deferred.length > 0 || checks.overridden.length > 0,
  };
}
