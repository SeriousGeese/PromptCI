/**
 * A rewording release must not break a committed baseline: the findings 0.4.18 reworded
 * (size evidence, directive-conflict titles, agent-practice gap titles, per-agent file
 * names) keep the fingerprint they had in 0.4.17 through `fingerprintBasis`.
 *
 * `fixtures/baseline-0.4.17-reworded-findings.json` was written by `@promptci/core` 0.4.17
 * (built from the v0.4.17 sources) with `createBaseline` over a scan of
 * `examples/fixture-reworded-findings` at contextBudget 10,000 and fileContextBudget 3,000.
 *
 * The fixture's conflict yields one finding: where 0.4.17 reports one pair of lines as
 * two conflict findings, both share a fingerprint and the baseline keeps one severity, so
 * the higher one reads as worsened even against 0.4.17's own baseline (unchanged here).
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { scan } from '../src/scan.js';
import { assertValidBaseline, computeFingerprint, earlierFingerprints, filterNewIssues } from '../src/baseline.js';
import { LOADER_TAG } from '../src/effective-context.js';

const repoPath = path.resolve(__dirname, '../../../examples/fixture-reworded-findings');
const baseline: unknown = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/baseline-0.4.17-reworded-findings.json'), 'utf8'),
);
assertValidBaseline(baseline);

describe('a baseline written by 0.4.17 still matches the reworded findings', () => {
  it('reports no new and no resolved finding on the same input', async () => {
    const scanned = await scan({ repoPath, contextBudget: 10_000, fileContextBudget: 3_000 });
    // Loader findings (pcic-k1t3.2) are new checks since 0.4.17, not rewordings: they are left out.
    const report = { ...scanned, issues: scanned.issues.filter((i) => !i.tags?.includes(LOADER_TAG)) };
    // The fixture exercises the rewording: these findings read differently now.
    const reworded = report.issues.filter((i) => i.fingerprintBasis !== undefined);
    expect(reworded.map((i) => i.id).sort()).toEqual(
      [
        'conflict-67fffd48bdaa',
        'context-bloat-file-0f01752a45df',
        'context-bloat-file-37dd68363fc1',
        'context-bloat-file-5350685f7672',
        'context-bloat-file-c6b01f3ef273',
        'context-bloat-total',
        'per-file-behavioral-gap-0abecd080f6d',
        'per-file-behavioral-gap-9290750a29c4',
      ].sort(),
    );

    const { newIssues } = filterNewIssues(report.issues, baseline, repoPath);
    expect(newIssues.map((i) => `${i.id} ${i.title}`)).toEqual([]);

    // #370: 0.4.17 reported "Missing .promptci/ ignore in .gitignore" on every repository
    // without the entry, so its baseline holds `security-pack-no-promptci-gitignore`. The
    // check now fires only where `.promptci/` holds a config, baseline or custom rules,
    // and fixture-reworded-findings has none, so the finding is gone for a narrowed
    // rule, not reworded. It is the one entry left out; every other entry must still match.
    // #410: the per-file guidance checks judge a file with what its agent reads with it. Copilot
    // and Cursor read AGENTS.md, which states the rules, so the four gaps 0.4.17 reported for
    // copilot-instructions.md and .cursor/rules/style.mdc are gone for a narrowed rule as well.
    const narrowed = new Set([
      'security-pack-no-promptci-gitignore',
      'per-file-behavior-6ac74fe56dfd',
      'per-file-behavioral-gap-5434ad0a7fef',
      'per-file-behavioral-gap-ae4a0b154760',
    ]);
    const expected = baseline.filter((entry) => !narrowed.has(entry.id));
    expect(expected).toHaveLength(baseline.length - narrowed.size);
    // #492: the size findings now have a stable key; the fingerprint 0.4.17 wrote is their earlier one.
    const current = new Set(report.issues.flatMap((i) => [computeFingerprint(i, repoPath), ...earlierFingerprints(i, repoPath)]));
    const resolved = expected.filter((entry) => !current.has(entry.fingerprint));
    expect(resolved.map((e) => `${e.id} ${e.title}`)).toEqual([]);
    expect(report.issues).toHaveLength(expected.length);
  });
});
