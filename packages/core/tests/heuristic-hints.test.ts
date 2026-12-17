/**
 * #372: the heuristic checks (duplicate, stale, vague, missing-context, ci-align) against
 * two fixtures. fixture-heuristic-hints-clean holds the shapes the detector precision
 * audit (Docs/research/detector-precision/) found misread on real repositories;
 * fixture-heuristic-hints holds the near misses that must still be reported.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { HINT_CHECKS } from './hint-opt-in.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const HEURISTIC = /^(?:duplicate|stale|vague|missing-context|ci-align)-/;

describe('examples/fixture-heuristic-hints-clean', () => {
  it('reports none of the misread shapes', async () => {
    const report = await scan({ checks: HINT_CHECKS, repoPath: path.join(EXAMPLES, 'fixture-heuristic-hints-clean') });
    expect(report.issues.filter((i) => HEURISTIC.test(i.id)).map((i) => i.title)).toEqual([]);
  });
});

describe('examples/fixture-heuristic-hints', () => {
  it('still reports each near miss', async () => {
    const report = await scan({ checks: HINT_CHECKS, repoPath: path.join(EXAMPLES, 'fixture-heuristic-hints') });
    const found = (title: string) => report.issues.find((i) => i.title === title);

    // Pointer sections that link to the same page are still near-duplicates.
    expect(found('Possible duplicate: Rendering / Layout')?.severity).toBe('warning');
    // Sibling headings where one is a prefix of the other: an unscored hint.
    const overlap = found('Overlapping section headings in one file: "Testing" / "Testing Guidelines"');
    expect(overlap?.severity).toBe('info');
    expect(overlap?.tags).toContain('unscored');
    // A workaround marked temporary is a cleanup marker.
    expect(found('Instruction may reference outdated content')?.evidence.join(' ')).toMatch(/Temporary workaround/i);
    // Three real variable names, and a named JWT secret.
    // Both are unscored hints: no right finding on any precision-benchmark train set.
    expect(found('Environment variables referenced but no comprehensive list documented')?.tags).toContain('unscored');
    expect(found('Security-sensitive project missing secret rotation / incident response guidance')?.tags).toContain('unscored');
    // A pull-request workflow step, and a root script nothing defines.
    expect(found('CI runs `format` but no instruction file appears to include it')).toBeDefined();
    expect(found('Possible reference to missing script: `docs:preview` (not in CI or package.json)')).toBeDefined();
    // Vague guidance: an unscored info hint by default.
    const vague = found('Vague guidance detected');
    expect(vague?.severity).toBe('info');
    expect(vague?.tags).toContain('unscored');
  });
});
