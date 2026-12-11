/**
 * #412: stale-instruction patterns are matched per sentence, skipping table cells, headings,
 * examples, quotations and prohibitions.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { scan } from '../src/scan.js';

const TRIGGER = path.resolve(__dirname, '../../../examples/fixture-stale-roles');
const CLEAN = path.resolve(__dirname, '../../../examples/fixture-stale-roles-clean');
const stale = (issues: Array<{ id: string; category: string }>) =>
  issues.filter((i) => i.id.startsWith('stale-') && i.category === 'stale_instruction');

describe('fixture-stale-roles and its clean twin', () => {
  it('reports an old runtime in a rule and a remove-when note', async () => {
    const found = stale((await scan({ repoPath: TRIGGER })).issues) as Array<{ evidence: string[] }>;
    const evidence = found.flatMap((i) => i.evidence).join('\n');
    expect(found).toHaveLength(2);
    expect(evidence).toContain('Node.js 16 or earlier');
    expect(evidence).toMatch(/Cleanup keyword\(s\): remove this when/i);
  });

  it('reports nothing for table cells, prohibitions, list numbers or quoted examples', async () => {
    expect(stale((await scan({ repoPath: CLEAN })).issues)).toEqual([]);
  });
});

describe('stale per sentence (#412)', async () => {
  const { detectStaleInstructions } = await import('../src/stale-instructions.js');
  const file = (content: string) => ({
    path: '/repo/AGENTS.md',
    fileType: 'agents',
    content,
    sections: [{ filePath: '/repo/AGENTS.md', heading: 'Setup', startLine: 1, endLine: content.split('\n').length, text: content, normalizedText: content }],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: 0,
  });

  it('does not read "Node" at the end of one line and a list number on the next as Node 1', () => {
    const content = '## Setup\nStart the workers on the same Node\n1. Install the agent.\n2. Start it.\n';
    expect(detectStaleInstructions([file(content)] as never)).toEqual([]);
  });

  it('keeps the negation look-back inside the sentence', () => {
    const content = '## Setup\nNever push on Fridays. The service targets Node 12 for builds.\n';
    expect(detectStaleInstructions([file(content)] as never)).toHaveLength(1);
  });

  it('reads cleanup keywords inside HTML comments', () => {
    expect(detectStaleInstructions([file('## Setup\n<!-- TODO remove this workaround -->\nRun the build.\n')] as never)).toHaveLength(1);
  });

  it('still reads a sentence that continues past a dated citation line', () => {
    const year = new Date().getFullYear() - 3;
    const content = `## Setup\n- [Talk ${year}](http://x)\n  Since ${year - 1} we must pin the old build.\n`;
    expect(detectStaleInstructions([file(content)] as never)).toHaveLength(1);
  });

  it('does not let a previous sentence negate a cleanup marker', () => {
    expect(detectStaleInstructions([file('## Setup\n- Answer yes or no\n- Temporary workaround for X\n')] as never)).toHaveLength(1);
  });

  it('stays linear on one long cited list line', () => {
    const content = '## Setup\n- [x](http://y) ' + 'Use A. '.repeat(20_000) + '\n';
    const t = performance.now();
    detectStaleInstructions([file(content)] as never);
    expect(performance.now() - t).toBeLessThan(3000);
  });
});
