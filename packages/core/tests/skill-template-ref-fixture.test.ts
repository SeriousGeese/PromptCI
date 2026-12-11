/**
 * #412: an unpinned git source is reported; one whose ref is a template slot the reader fills in
 * ("@<primer-revision>", "@{{ primer_rev }}") names a pin and is not.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan } from '../src/scan.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRIGGER = path.resolve(HERE, '../../../examples/fixture-skill-template-ref');
const CLEAN = path.resolve(HERE, '../../../examples/fixture-skill-template-ref-clean');
const unpinned = (issues: Array<{ id: string }>) => issues.filter((i) => i.id.startsWith('skill-supply-chain-unpinned-remote-dep-'));

describe('fixture-skill-template-ref and its clean twin', () => {
  it('reports a git source on a branch', async () => {
    expect(unpinned((await scan({ repoPath: TRIGGER })).issues)).toHaveLength(1);
  });

  it('reports nothing for template-slot refs', async () => {
    expect(unpinned((await scan({ repoPath: CLEAN })).issues)).toEqual([]);
  });
});
