/**
 * #412: a buried-critical hint needs a late keyword line that is a rule (or a heading), read by the
 * sentence-role layer. Late descriptions that merely use "never" or "critical" bury no rule.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { scan } from '../src/scan.js';

const TRIGGER = path.resolve(__dirname, '../../../examples/fixture-buried-critical-roles');
const CLEAN = path.resolve(__dirname, '../../../examples/fixture-buried-critical-roles-clean');
const buried = (issues: Array<{ id: string }>) => issues.filter((i) => i.id.startsWith('buried-critical-'));

describe('fixture-buried-critical-roles and its clean twin', () => {
  it('reports late critical rules and cites one', async () => {
    const found = buried((await scan({ repoPath: TRIGGER })).issues) as Array<{ evidence: string[] }>;
    expect(found).toHaveLength(1);
    expect(found[0]!.evidence.join('\n')).toContain('Never run migrations against the production database');
  });

  it('reports nothing when the late keyword lines are descriptions', async () => {
    expect(buried((await scan({ repoPath: CLEAN })).issues)).toEqual([]);
  });
});
