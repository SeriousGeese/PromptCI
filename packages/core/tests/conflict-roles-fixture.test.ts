/**
 * #412: the directive-conflict detector reads its directives through the sentence-role layer.
 * fixture-conflict-roles-clean holds shapes v0.5.1 reported (a description of what a worker never
 * does against a rule, a review question against a rule, a prohibited subcommand of an endorsed tool); fixture-conflict-roles holds near
 * misses that must still be reported (a stated practice against a prohibition, a mirrored
 * statement whose copy drifted, a list item that is one quoted rule), and a scoped rule against an always-loaded one, which shareLoadSet
 * places in one session but not one context.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const conflicts = async (name: string) =>
  (await scan({ repoPath: path.join(EXAMPLES, name) })).issues
    .filter((i) => i.category === 'conflict')
    .map((i) => `${i.severity} ${i.title}`)
    .sort();

describe('conflicts on sentence roles (#412)', () => {
  it('fixture-conflict-roles-clean: descriptions and questions are not directives', async () => {
    expect(await conflicts('fixture-conflict-roles-clean')).toEqual([]);
  });

  it('fixture-conflict-roles: a stated practice and a drifted mirror are still reported', async () => {
    // Every directive conflict is an unscored hint at warning (#412); the scoped rule's finding
    // says the agent holds both only under src/api.
    expect(await conflicts('fixture-conflict-roles')).toEqual([
      'warning Possible conflicting instruction: Axios',
      'warning Possible conflicting instruction: Redux',
      'warning Possible conflicting instruction: semicolons',
      'warning Possible conflicting instruction: squashed afterwards',
    ]);
  });
});

describe('conflicts are unscored hints (#412)', () => {
  it('tags every directive conflict unscored and says when a side loads only for part of the work', async () => {
    const issues = (await scan({ repoPath: path.join(EXAMPLES, 'fixture-conflict-roles') })).issues.filter((i) => i.category === 'conflict');
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((i) => i.tags?.includes('unscored'))).toBe(true);
    expect(issues.some((i) => i.severity === 'high' || i.severity === 'critical')).toBe(false);
    expect(issues.find((i) => i.title.endsWith('Axios'))?.summary).toContain('loaded only for part of the work');
  });
});
