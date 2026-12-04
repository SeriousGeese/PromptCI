/**
 * The version-conflict detector reads a minimum ("Node.js 22 or newer") as a floor, not a pin
 * (2026-12-04 scan review): a floor conflicts only with a version pinned below it.
 */

import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { scan } from '../src/scan.js';

const fixture = (name: string) => path.resolve(__dirname, '../../../examples', name);
const versionConflicts = async (name: string) =>
  (await scan({ repoPath: fixture(name) })).issues.filter((i) => i.id.startsWith('version-conflict-'));

describe('version floors (fixtures)', () => {
  it('fixture-version-floor: a floor the other file meets is no conflict', async () => {
    expect(await versionConflicts('fixture-version-floor')).toEqual([]);
  });

  it('fixture-version-floor-conflict: a version pinned below the floor is, with each file at its line', async () => {
    const issues = await versionConflicts('fixture-version-floor-conflict');
    expect(issues).toHaveLength(1);
    expect(issues[0]!.title).toBe('Version conflict: Node.js (22 vs 20)');
    const lines = Object.fromEntries((issues[0]!.locations ?? []).map((l) => [path.basename(l.filePath), l.startLine]));
    // AGENTS.md's first conflicting mention is the prose floor on line 4; README.md's is line 5.
    expect(lines).toEqual({ 'AGENTS.md': 4, 'README.md': 5 });
  });
});
