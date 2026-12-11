/**
 * #412: vague guidance counts only where the sentence-role layer reads guidance: a rule, or a bare
 * noun phrase in a list introduced by a colon. Headings, table cells, descriptions, labels,
 * pointers to other documents and quoted phrases are not guidance in the file's own words.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { scan } from '../src/scan.js';

const TRIGGER = path.resolve(__dirname, '../../../examples/fixture-vague-roles');
const CLEAN = path.resolve(__dirname, '../../../examples/fixture-vague-roles-clean');

describe('fixture-vague-roles and its clean twin', () => {
  it('reports the vague rule and the vague values list', async () => {
    const report = await scan({ repoPath: TRIGGER });
    const vague = report.issues.filter((i) => i.category === 'vague_guidance');
    expect(vague).toHaveLength(2);
    expect(vague.some((i) => i.summary.includes('clean code'))).toBe(true);
    expect(vague.some((i) => i.summary.includes('delightful'))).toBe(true);
  });

  it('reports nothing for vague words outside guidance', async () => {
    const report = await scan({ repoPath: CLEAN });
    expect(report.issues.filter((i) => i.category === 'vague_guidance')).toEqual([]);
  });
});
