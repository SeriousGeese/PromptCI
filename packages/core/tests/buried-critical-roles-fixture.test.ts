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

describe('buried critical: late rule gate (#412 review)', async () => {
  const { detectBuriedCriticalInstructions } = await import('../src/buried-critical.js');
  const file = (lines: string[]) => ({
    path: '/repo/AGENTS.md',
    fileType: 'agents',
    content: lines.join('\n') + '\n',
    sections: [],
    lineCount: lines.length,
    charCount: 0,
    estimatedTokens: 0,
  });
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `The worker copies partition ${i} to storage.`);

  it('does not count a topic heading as a late rule', () => {
    const lines = [...filler(105), '## Critical sections', 'Locks guard the queue.', ...filler(10)];
    expect(detectBuriedCriticalInstructions([file(lines)] as never)).toEqual([]);
  });

  it('counts a prohibition heading', () => {
    const lines = [...filler(105), '### Must Not', '- touch the billing tables.', ...filler(10)];
    expect(detectBuriedCriticalInstructions([file(lines)] as never)).toHaveLength(1);
  });

  it('needs the keyword in the rule itself, not in a description on the same line', () => {
    const lines = [...filler(105), 'The cache never expires. Restart the worker afterwards.', ...filler(10)];
    expect(detectBuriedCriticalInstructions([file(lines)] as never)).toEqual([]);
    const crlf = [...filler(105), 'Restart the worker. Never skip the health check.', ...filler(10)];
    const [issue] = detectBuriedCriticalInstructions([{ ...file(crlf), content: crlf.join('\r\n') + '\r\n' }] as never);
    expect(issue!.evidence.join('\n')).toContain('line 106: "Never skip the health check."');
  });

  it('needs the keyword on a bottom-half line of a sentence that spans the midpoint', () => {
    const lines = [...filler(59), 'You must never', 'push to main.', ...filler(38), 'The cache never expires.', 'Lock-free queues avoid critical sections.', ...filler(19)];
    expect(detectBuriedCriticalInstructions([file(lines)] as never)).toEqual([]);
  });
});
