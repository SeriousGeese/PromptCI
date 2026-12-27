/**
 * #625: a scan with fitted token factors. This file swaps in a test table with
 * round factors, so its arithmetic does not move when the bundled factors are
 * refitted: every helper the scan calls reads it in place of the bundled one.
 * It shows which figures a factor scales and which it leaves.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

vi.mock('../src/token-calibration.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/token-calibration.js')>();
  const table: import('../src/token-calibration.js').TokenFactorTable = {
    version: 'test-1',
    factors: {
      'claude-code': { factor: 1.5, ci95: [1.4, 1.6], iqr: [1.3, 1.7], samples: 30, groups: 6 },
      codex: { factor: 0.5, ci95: [0.4, 0.6], iqr: [0.25, 0.8], samples: 34, groups: 7 },
    },
  };
  return {
    ...actual,
    TOKEN_FACTOR_VERSION: table.version,
    AGENT_TOKEN_FACTORS: table.factors,
    TOKEN_FACTOR_TABLE: table,
    agentTokenFactor: (agent: Parameters<typeof actual.agentTokenFactor>[0]) => actual.agentTokenFactor(agent, table),
    calibrateTokens: (tokens: number, agent: Parameters<typeof actual.calibrateTokens>[1]) => actual.calibrateTokens(tokens, agent, table),
    headlineContext: (model: Parameters<typeof actual.headlineContext>[0]) => actual.headlineContext(model, table),
    tokenEstimatorInfo: (agents: Parameters<typeof actual.tokenEstimatorInfo>[0]) => actual.tokenEstimatorInfo(agents, table),
  };
});

const { scan } = await import('../src/scan.js');
const { computeAddressableTokens } = await import('../src/token-estimates.js');
const { generateMarkdownReport } = await import('../src/report.js');

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function repo(files: Record<string, string>): string {
  const dir = makeTempRepo('promptci-token-factors-');
  cleanups.push(dir);
  for (const [rel, body] of Object.entries(files)) writeFile(dir, rel, body);
  return dir;
}

const paragraph = (topic: string, sentences: number) =>
  Array.from({ length: sentences }, (_, i) => `Rule ${i + 1} about ${topic}: keep the ${topic} module small and covered by tests.`).join('\n');

// Codex's AGENTS.md is the larger file; Claude Code's CLAUDE.md is half its size and repeats a section.
const CLAUDE_MD = `# Claude notes\n\n## Style\n\n${paragraph('style', 12)}\n\n## Style again\n\n${paragraph('style', 12)}\n`;
const AGENTS_MD = `# Agents\n\n## Build\n\n${paragraph('build', 60)}\n`;

describe('a scan with fitted token factors (#625)', () => {
  it('scales the figures given for an agent, and leaves the figures of a file or a finding alone', async () => {
    const root = repo({ 'CLAUDE.md': CLAUDE_MD, 'AGENTS.md': AGENTS_MD });
    const report = await scan({ repoPath: root });
    const file = (rel: string) => report.filesScanned.find((f) => f.path === path.join(root, rel))!;
    const claudeBase = file('CLAUDE.md').estimatedTokens;
    const codexBase = file('AGENTS.md').estimatedTokens;

    // A file's own estimate stays characters ÷ 4: more than one agent may load it.
    expect(claudeBase).toBe(Math.round(CLAUDE_MD.length / 4));
    expect(codexBase).toBe(Math.round(AGENTS_MD.length / 4));
    expect(codexBase).toBeGreaterThan(claudeBase);

    // Each agent's context carries its own factor.
    const contexts = Object.fromEntries(report.metrics!.agentContexts!.map((c) => [c.agent, c.estimatedTokens]));
    expect(contexts['Claude Code']).toBe(Math.round(claudeBase * 1.5));
    expect(contexts['Codex']).toBe(Math.round(codexBase * 0.5));

    // The effective-context view is per agent, so its files and totals are scaled too.
    const view = (id: string) => report.effectiveContext!.agents.find((a) => a.agent === id)!;
    expect(report.effectiveContext!.tokenFactorVersion).toBe('test-1');
    expect(view('claude-code').tokensPerTurn).toBe(Math.round(claudeBase * 1.5));
    expect(view('claude-code').contexts[0]!.files).toEqual([{ path: 'CLAUDE.md', estimatedTokens: Math.round(claudeBase * 1.5) }]);
    expect(view('codex').tokensPerTurn).toBe(Math.round(codexBase * 0.5));

    // The headline is the largest context after scaling: Claude Code's, though its file is smaller.
    expect(Math.round(claudeBase * 1.5)).toBeGreaterThan(Math.round(codexBase * 0.5));
    expect(report.metrics!.largestContextAgent).toBe('Claude Code');
    expect(report.metrics!.estimatedInstructionTokens).toBe(Math.round(claudeBase * 1.5));
    expect(report.metrics!.largestInstructionFiles).toEqual([{ path: path.join(root, 'CLAUDE.md'), estimatedTokens: Math.round(claudeBase * 1.5) }]);

    // Flagged sections are a part of the headline context, scaled like it.
    const claudeFile = report.filesScanned.filter((f) => f.path === path.join(root, 'CLAUDE.md'));
    const baseAddressable = computeAddressableTokens(report.issues, claudeFile);
    expect(baseAddressable).toBeGreaterThan(0);
    expect(report.metrics!.estimatedAddressableTokens).toBe(Math.round(baseAddressable * 1.5));
    // A finding's own estimate is not scaled.
    const flagged = report.issues.filter((i) => i.estimatedTokens !== undefined && i.filePaths.every((p) => p.endsWith('CLAUDE.md')));
    expect(flagged.length).toBeGreaterThan(0);
    for (const issue of flagged) expect(issue.estimatedTokens!).toBeLessThanOrEqual(claudeBase);

    // The cost is priced from the scaled contexts.
    const cost = Object.fromEntries(report.estimatedCost!.contexts.map((c) => [c.agent, c.estimatedTokens]));
    expect(cost['Claude Code']).toBe(contexts['Claude Code']);
    expect(cost['Codex']).toBe(contexts['Codex']);
  });

  it('states the factor version, each factor and its accuracy in the report', async () => {
    const root = repo({ 'CLAUDE.md': CLAUDE_MD, 'AGENTS.md': AGENTS_MD });
    const report = await scan({ repoPath: root });
    const estimator = report.metrics!.tokenEstimator!;
    expect(estimator.factorVersion).toBe('test-1');
    expect(estimator.factors).toEqual(
      expect.arrayContaining([
        { agent: 'Claude Code', factor: 1.5, fitted: true, ci95: { low: 1.4, high: 1.6 }, iqr: { low: 1.3, high: 1.7 }, samples: 30, groups: 6 },
        { agent: 'Codex', factor: 0.5, fitted: true, ci95: { low: 0.4, high: 0.6 }, iqr: { low: 0.25, high: 0.8 }, samples: 34, groups: 7 },
      ]),
    );
    const md = generateMarkdownReport(report);
    expect(md).toContain('**Token estimate:** estimator `chars/4`, factor version `test-1`. ');
    expect(md).toContain('Claude Code: factor 1.5 (95% interval 1.4 to 1.6), fitted on 30 measurements from 6 repositories;');
    expect(md).toContain('tokens are counted as characters ÷ 4 times a per-agent factor (factor version test-1)');
  });

  it('says on the total-size finding that its token figure is characters ÷ 4 with no factor', async () => {
    // Codex's context is the larger by characters; Claude Code's is the larger once the factors are applied.
    const filler = (chars: number) => `# Notes\n\n${'Keep the build green and the modules small. '.repeat(Math.ceil(chars / 43))}`.slice(0, chars - 1) + '\n';
    const root = repo({ 'CLAUDE.md': filler(31_000), 'AGENTS.md': filler(32_500) });
    const report = await scan({ repoPath: root });

    // The headline is Claude Code's scaled context.
    expect(report.metrics!.largestContextAgent).toBe('Claude Code');
    expect(report.metrics!.estimatedInstructionTokens).toBe(Math.round((31_000 / 4) * 1.5));

    // The size check compares characters, so it is about Codex's context, and its token figure is not the headline's.
    const total = report.issues.find((i) => i.id === 'context-bloat-total')!;
    expect(total.summary).toContain('Total is 32,500 chars, above warning threshold (30,000).');
    expect(total.summary).toContain('the largest of the per-agent contexts by characters;');
    expect(total.evidence).toHaveLength(1);
    expect(total.evidence[0]).toMatch(/^32,500 characters across 1 file Codex /);
    expect(total.evidence[0]).toMatch(/, about 8,125 tokens \(characters ÷ 4, with no per-agent factor\): the largest per-agent context by characters$/);
  });
});
