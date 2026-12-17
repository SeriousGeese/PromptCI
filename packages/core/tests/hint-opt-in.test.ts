/**
 * `per-file-behavior` and `duplicate-heading-prefix` are opt-in hints: a default scan reports
 * neither, and a severity in `checks` turns each on.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { scan } from '../src/scan.js';
import { HINT_CHECKS } from './hint-opt-in.js';

const EXAMPLES = path.resolve(__dirname, '../../../examples');
const ids = async (fixture: string, checks = {}) =>
  (await scan({ checks, repoPath: path.join(EXAMPLES, fixture) })).issues
    .map((i) => i.id.replace(/-[0-9a-f]{12}$/, ''))
    .filter((id) => id === 'per-file-behavior' || id === 'duplicate-heading-prefix');

describe('opt-in hints', () => {
  it('reports neither hint by default', async () => {
    expect(await ids('fixture-per-file-load-set')).toEqual([]);
    expect(await ids('fixture-heuristic-hints')).toEqual([]);
  });

  it('reports each when checks gives it a severity', async () => {
    expect(await ids('fixture-per-file-load-set', HINT_CHECKS)).toEqual(['per-file-behavior']);
    expect(await ids('fixture-heuristic-hints', HINT_CHECKS)).toContain('duplicate-heading-prefix');
    expect(await ids('fixture-heuristic-hints', { 'duplicate-heading-prefix': { severity: 'info' } })).not.toContain('per-file-behavior');
  });
});
