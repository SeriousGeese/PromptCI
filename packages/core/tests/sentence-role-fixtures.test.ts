/**
 * #412: the wording checks that read instruction text through the sentence-role layer, against
 * two fixtures. fixture-sentence-roles-clean holds the shapes a word list misread on real
 * repositories (descriptions of behaviour, table headers, negations inside a condition, positive
 * rules with a parenthetical "never"); fixture-sentence-roles holds near misses that must still be
 * reported.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const ROLE_CHECKS = /^(?:negative-overload)-/;

describe('examples/fixture-sentence-roles-clean', () => {
  it('reports none of the misread shapes', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-sentence-roles-clean') });
    expect(report.issues.filter((i) => ROLE_CHECKS.test(i.id)).map((i) => i.title)).toEqual([]);
  });
});

describe('examples/fixture-sentence-roles', () => {
  it('still reports each near miss', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-sentence-roles') });
    const negative = report.issues.find((i) => i.id.startsWith('negative-overload-'));
    // Prohibitions through a person modal, a thing with "must not" and a condition all count, and
    // the descriptions of behaviour ("is always idempotent") do not dilute them: v0.5.1 counted
    // those as positive directives and stayed under 40%.
    expect(negative?.summary).toContain('(5 of 9)');
    expect(negative?.locations.map((l) => l.startLine)).toEqual([10, 11, 12]);
  });
});
