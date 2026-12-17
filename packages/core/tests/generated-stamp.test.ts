/**
 * A "generated — do not edit" stamp with a generator note is taken at its word, however long the
 * file. The former `auto-gen-header` check called such files hand-maintained and was wrong on every
 * labelled finding (0/15 train, 0/28 on the fresh6 holdout), so it was removed. A config that still
 * names it keeps working.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { scan } from '../src/scan.js';
import { parseCheckOverrides } from '../src/check-overrides.js';

const FIXTURE = path.resolve(__dirname, '../../../examples/fixture-generated-stamp-clean');

describe('generated-file stamps', () => {
  it('reports neither auto-gen-header nor do-not-edit for a long stamped file', async () => {
    const report = await scan({ repoPath: FIXTURE });
    expect(report.issues.filter((i) => /^(?:auto-gen-header|do-not-edit)-/.test(i.id))).toEqual([]);
  });

  it('accepts and ignores the removed auto-gen-header key in checks', async () => {
    expect(parseCheckOverrides({ 'auto-gen-header': 'off', vague: 'off' })).toEqual({ vague: 'off' });
    expect(parseCheckOverrides({ 'auto-gen-header': { severity: 'warning' } })).toEqual({});
    await expect(scan({ repoPath: FIXTURE, checks: { 'auto-gen-header': 'off' } })).resolves.toBeDefined();
  });
});
