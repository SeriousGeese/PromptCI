/**
 * #459: the rule registry is the one source for check ids, categories, default
 * severities, scoring and agents. These tests keep it true:
 *
 *  - structure: ids are unique and shaped so that no finding id can resolve to two
 *    entries, and every entry names real detectors, categories and agents;
 *  - registration: every finding any fixture under examples/ produces resolves to
 *    exactly one entry and agrees with it. A detector that starts emitting an id
 *    the registry does not cover fails here.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DETECTORS } from '../src/detectors.js';
import { UNSCORED_TAG } from '../src/health-score.js';
import { AGENT_IDS } from '../src/load-model.js';
import { RULE_REGISTRY, SUPPRESSION_DETECTOR_ID, findRule, matchingRules, rulesForDetector } from '../src/rule-registry.js';
import type { RuleEntry } from '../src/rule-registry.js';
import { scan } from '../src/scan.js';
import type { IssueCategory, IssueSeverity, PromptCiIssue } from '../src/types.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

const CATEGORIES: readonly IssueCategory[] = [
  'duplicate', 'conflict', 'context_bloat', 'missing_context', 'stale_instruction', 'vague_guidance',
  'structure', 'command_validity', 'agent_practices', 'ai_config', 'security', 'custom',
];
const SEVERITIES: readonly IssueSeverity[] = ['info', 'warning', 'high', 'critical'];

/** What is wrong with one finding as far as the registry is concerned; empty when nothing is. */
function registrationProblems(issue: Pick<PromptCiIssue, 'id' | 'category' | 'severity' | 'tags'>): string[] {
  const matches = matchingRules(issue.id);
  if (matches.length === 0) return [`${issue.id}: no registry entry covers this finding id`];
  if (matches.length > 1) return [`${issue.id}: matches ${matches.length} registry entries (${matches.map((m) => m.id).join(', ')})`];
  const entry = matches[0]!;
  const problems: string[] = [];
  if (!entry.categories.includes(issue.category)) {
    problems.push(`${issue.id}: category ${issue.category} is not in entry "${entry.id}" (${entry.categories.join(', ')})`);
  }
  if (entry.defaultSeverity !== 'varies' && entry.defaultSeverity !== issue.severity) {
    problems.push(`${issue.id}: severity ${issue.severity}, but entry "${entry.id}" says ${entry.defaultSeverity}`);
  }
  const scoring = (issue.tags ?? []).includes(UNSCORED_TAG) ? 'hint' : 'scored';
  if (entry.scoring !== 'varies' && entry.scoring !== scoring) {
    problems.push(`${issue.id}: finding is ${scoring}, but entry "${entry.id}" says ${entry.scoring}`);
  }
  return problems;
}

describe('rule registry structure', () => {
  it('has unique ids of the documented shape', () => {
    const ids = RULE_REGISTRY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it('cannot resolve one finding id to two entries', () => {
    // An id never contains ":" (checked above), so a keyed finding id (`<id>:<key>`)
    // matches no exact or hashed entry. An exact id that ended in a 12-hex segment
    // could also read as `<other id>-<hash>`; none does. Two hashed entries cannot
    // share a finding id either: the hash has a fixed length, so the stems would be equal.
    for (const entry of RULE_REGISTRY) expect(entry.id).not.toMatch(/-[0-9a-f]{12}$/);
    const hash = '0123456789ab';
    for (const entry of RULE_REGISTRY) {
      const sample = entry.idForm === 'exact' ? entry.id : entry.idForm === 'hashed' ? `${entry.id}-${hash}` : `${entry.id}:some/file.md:1`;
      expect(matchingRules(sample)).toEqual([entry]);
      expect(findRule(sample)).toBe(entry);
    }
  });

  it('matches only the id form an entry declares', () => {
    expect(findRule('dead-ref-0123456789ab')?.id).toBe('dead-ref');
    expect(findRule('dead-ref')).toBeUndefined();
    expect(findRule('dead-ref-0123456789AB')).toBeUndefined();
    expect(findRule('dead-ref-0123456789abc')).toBeUndefined();
    expect(findRule('context-bloat-total')?.id).toBe('context-bloat-total');
    expect(findRule('context-bloat-total-0123456789ab')).toBeUndefined();
    expect(findRule('custom:require-license')?.id).toBe('custom');
    expect(findRule('custom:no-todo:2d5d10cfc503')?.id).toBe('custom');
    expect(findRule('custom:')).toBeUndefined();
    expect(findRule('custom')).toBeUndefined();
    // The hashed `manifest` entry and the exact and keyed manifest entries stay apart.
    expect(findRule('manifest-0123456789ab')?.id).toBe('manifest');
    expect(findRule('manifest-package-manager-mismatch')?.id).toBe('manifest-package-manager-mismatch');
    expect(findRule('manifest-node-version-mismatch:AGENTS.md:18')?.id).toBe('manifest-node-version-mismatch');
    expect(findRule('')).toBeUndefined();
  });

  it('names only real detectors, and covers every detector', () => {
    const detectorIds = new Set([...DETECTORS.map((d) => d.id), SUPPRESSION_DETECTOR_ID]);
    for (const entry of RULE_REGISTRY) {
      expect(entry.detectors.length).toBeGreaterThan(0);
      for (const detector of entry.detectors) expect(detectorIds, `${entry.id}: detector ${detector}`).toContain(detector);
    }
    for (const id of detectorIds) expect(rulesForDetector(id).length, `detector ${id} has no registry entry`).toBeGreaterThan(0);
    expect(rulesForDetector('no-such-detector')).toEqual([]);
  });

  it('lists entries by detector, in DETECTORS order', () => {
    const order = [...DETECTORS.map((d) => d.id), SUPPRESSION_DETECTOR_ID];
    const positions = RULE_REGISTRY.map((e) => order.indexOf(e.detectors[0]!));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('carries valid categories, severities, scoring and agents', () => {
    for (const entry of RULE_REGISTRY) {
      expect(entry.categories.length, entry.id).toBeGreaterThan(0);
      expect(new Set(entry.categories).size, entry.id).toBe(entry.categories.length);
      for (const category of entry.categories) expect(CATEGORIES, entry.id).toContain(category);
      expect([...SEVERITIES, 'varies'], entry.id).toContain(entry.defaultSeverity);
      expect(['scored', 'hint', 'varies'], entry.id).toContain(entry.scoring);
      expect(entry.title.trim(), entry.id).not.toBe('');
      if (entry.agents === 'all') continue;
      expect(entry.agents.length, entry.id).toBeGreaterThan(0);
      // Known agents, each once, in AGENT_IDS order.
      expect(AGENT_IDS.filter((a) => entry.agents.includes(a)), entry.id).toEqual([...entry.agents]);
    }
  });

  it('is frozen', () => {
    expect(Object.isFrozen(RULE_REGISTRY)).toBe(true);
    for (const entry of RULE_REGISTRY) {
      expect(Object.isFrozen(entry)).toBe(true);
      expect(Object.isFrozen(entry.detectors)).toBe(true);
      expect(Object.isFrozen(entry.categories)).toBe(true);
    }
  });
});

describe('rule registration', () => {
  it('reports a finding whose id no entry covers, or that disagrees with its entry', () => {
    const base = { category: 'structure', severity: 'warning' } as const;
    expect(registrationProblems({ ...base, id: 'brand-new-check-0123456789ab' })).toEqual([
      'brand-new-check-0123456789ab: no registry entry covers this finding id',
    ]);
    expect(registrationProblems({ ...base, id: 'dead-ref-0123456789ab', tags: [UNSCORED_TAG] })).toEqual([]);
    expect(registrationProblems({ ...base, id: 'dead-ref-0123456789ab', category: 'security', severity: 'high' })).toEqual([
      'dead-ref-0123456789ab: category security is not in entry "dead-ref" (structure)',
      'dead-ref-0123456789ab: severity high, but entry "dead-ref" says warning',
      'dead-ref-0123456789ab: finding is scored, but entry "dead-ref" says hint',
    ]);
  });

  const fixtures = fs
    .readdirSync(EXAMPLES, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  // The opt-in checks (`optIn`) are off by default. Each is asked for at its default severity,
  // so the scan runs every detector and a severity still has to agree with the entry.
  const EVERY_OPT_IN = Object.fromEntries(
    RULE_REGISTRY.filter((entry) => entry.optIn === true).map((entry) => [entry.id, { severity: entry.defaultSeverity as IssueSeverity }]),
  );

  it('every finding of every fixture under examples/ resolves to exactly one entry and agrees with it', async () => {
    expect(fixtures.length).toBeGreaterThan(100);
    const problems: string[] = [];
    const seen = new Set<RuleEntry>();
    let findings = 0;
    for (const fixture of fixtures) {
      const report = await scan({ repoPath: path.join(EXAMPLES, fixture), checks: EVERY_OPT_IN });
      for (const issue of [...report.issues, ...(report.suppressedIssues ?? [])]) {
        findings += 1;
        for (const problem of registrationProblems(issue)) problems.push(`${fixture}: ${problem}`);
        const entry = findRule(issue.id);
        if (entry) seen.add(entry);
      }
    }
    expect(problems).toEqual([]);
    // The corpus is what gives the check its teeth: it must keep exercising a broad set of checks.
    expect(findings).toBeGreaterThan(500);
    expect(seen.size).toBeGreaterThan(90);
  }, 180_000);
});
