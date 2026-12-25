/**
 * #625: per-agent token factors. This file pins the bundled table and checks the
 * pure helpers; token-calibration-fitted.test.ts runs a scan with a fitted table.
 */

import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_TOKEN_FACTORS,
  PER_REQUEST_NOTE,
  TOKEN_ESTIMATOR,
  TOKEN_FACTOR_TABLE,
  TOKEN_FACTOR_VERSION,
  UNFITTED_TOKEN_FACTOR_VERSION,
  agentTokenFactor,
  calibrateTokens,
  describeTokenEstimator,
  headlineContext,
  tokenEstimatorInfo,
  tokenFactorTableProblems,
} from '../src/token-calibration.js';
import type { TokenFactorTable } from '../src/token-calibration.js';
import { AGENT_IDS, largestContext } from '../src/load-model.js';
import type { AgentContext, LoadModel } from '../src/load-model.js';
import { scan } from '../src/scan.js';
import { analyzeContext } from '../src/context-analysis.js';
import { generateJsonReport, generateMarkdownReport } from '../src/report.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

const FITTED: TokenFactorTable = {
  version: 'test-1',
  factors: {
    // Fitted on grouped measurements (a repository each); Codex's were not grouped.
    'claude-code': { factor: 1.5, ci95: [1.4, 1.6], iqr: [1.3, 1.7], samples: 30, groups: 6 },
    codex: { factor: 0.5, ci95: [0.4, 0.6], iqr: [0.25, 0.8], samples: 1 },
  },
};

/** The table before any fit: version 0, every factor 1. */
const UNFITTED: TokenFactorTable = { version: '0', factors: {} };

function ctx(agent: AgentContext['agent'], chars: number): AgentContext {
  return { ...(agent ? { agent } : {}), cwd: '', files: [], chars, tokens: Math.round(chars / 4) };
}
const model = (...contexts: AgentContext[]) => ({ contexts }) as unknown as LoadModel;

describe('the bundled token factor table (#625)', () => {
  // The pin: a change to a factor or to the version shows up here, in review.
  it('is version 2026-12-25, with a fitted factor for Claude Code and for Codex and for no other agent', () => {
    expect(TOKEN_ESTIMATOR).toBe('chars/4');
    expect(UNFITTED_TOKEN_FACTOR_VERSION).toBe('0');
    expect(TOKEN_FACTOR_VERSION).toBe('2026-12-25');
    expect(AGENT_TOKEN_FACTORS).toEqual({
      'claude-code': { factor: 1.575, ci95: [1.533, 1.646], iqr: [1.503, 1.759], samples: 178, groups: 60 },
      codex: { factor: 0.959, ci95: [0.943, 0.99], iqr: [0.92, 1.019], samples: 120, groups: 60 },
    });
    expect(TOKEN_FACTOR_TABLE).toEqual({ version: '2026-12-25', factors: AGENT_TOKEN_FACTORS });
    for (const agent of AGENT_IDS) {
      expect(agentTokenFactor(agent)).toBe(agent === 'claude-code' ? 1.575 : agent === 'codex' ? 0.959 : 1);
    }
    expect(agentTokenFactor(undefined)).toBe(1);
  });

  it('is sound', () => {
    expect(tokenFactorTableProblems()).toEqual([]);
  });

  it('scales a Claude Code and a Codex estimate, and leaves every other estimate untouched', () => {
    expect(calibrateTokens(1000, 'claude-code')).toBe(1575);
    expect(calibrateTokens(1000, 'codex')).toBe(959);
    expect(calibrateTokens(1942, 'claude-code')).toBe(3059);
    for (const tokens of [0, 1, 7, 1234, 6200.25]) {
      for (const agent of AGENT_IDS.filter((a) => a !== 'claude-code' && a !== 'codex')) expect(calibrateTokens(tokens, agent)).toBe(tokens);
      expect(calibrateTokens(tokens, undefined)).toBe(tokens);
    }
  });
});

describe('calibrateTokens and agentTokenFactor', () => {
  it('scale by the fitted factor and round to a whole token', () => {
    expect(agentTokenFactor('claude-code', FITTED)).toBe(1.5);
    expect(calibrateTokens(1001, 'claude-code', FITTED)).toBe(1502);
    expect(calibrateTokens(1001, 'codex', FITTED)).toBe(501);
    expect(calibrateTokens(0, 'codex', FITTED)).toBe(0);
  });

  it('use 1 for an agent without a fitted factor and for no agent', () => {
    expect(agentTokenFactor('cursor', FITTED)).toBe(1);
    expect(calibrateTokens(1001, 'cursor', FITTED)).toBe(1001);
    expect(calibrateTokens(1001, undefined, FITTED)).toBe(1001);
  });
});

describe('headlineContext', () => {
  it('agrees with largestContext when no factor is fitted, ties included', () => {
    const a = ctx('codex', 4000);
    const b = ctx('claude-code', 4000);
    const c = ctx('cursor', 3000);
    for (const m of [model(a, b, c), model(c, b, a), model(), model(ctx(undefined, 10))]) {
      expect(headlineContext(m, UNFITTED)).toBe(largestContext(m));
    }
  });

  it('with the bundled factors, puts Claude Code ahead of a Codex context of the same size', () => {
    const codex = ctx('codex', 4000);
    const claude = ctx('claude-code', 4000);
    expect(largestContext(model(codex, claude))).toBe(codex);
    expect(headlineContext(model(codex, claude))).toBe(claude);
    // Agents without a fitted factor still compare by characters.
    const cursor = ctx('cursor', 6400); // 1600 tokens, above Claude Code's 1000 × 1.575
    expect(headlineContext(model(codex, claude, cursor))).toBe(cursor);
  });

  it('picks the largest context by scaled size', () => {
    const codex = ctx('codex', 4000); // 1000 × 0.5 = 500
    const claude = ctx('claude-code', 2000); // 500 × 1.5 = 750
    expect(largestContext(model(codex, claude))).toBe(codex);
    expect(headlineContext(model(codex, claude), FITTED)).toBe(claude);
  });
});

describe('tokenEstimatorInfo', () => {
  it('says the estimate is not fitted when no factor is', () => {
    const info = tokenEstimatorInfo(['claude-code', 'codex'], UNFITTED);
    expect(info).toEqual({
      name: 'chars/4',
      factorVersion: '0',
      factors: [
        { agent: 'Claude Code', factor: 1, fitted: false },
        { agent: 'Codex', factor: 1, fitted: false },
      ],
      accuracy:
        'Token counts are estimates: characters ÷ 4, the same for every agent. ' +
        'The estimate has not been fitted to measured token usage, so the count an agent reports can differ noticeably.',
    });
    expect(describeTokenEstimator(info)).toBe(
      "characters ÷ 4, factor version 0 (not fitted to measured token usage, so an agent's own count can differ noticeably)",
    );
  });

  // The pin of the public wording: this is the note every report with these agents carries.
  it('states the bundled factors, what they were fitted on and the agents without one', () => {
    const info = tokenEstimatorInfo(['claude-code', 'codex', 'cursor']);
    expect(info.factorVersion).toBe('2026-12-25');
    expect(info.factors).toEqual([
      { agent: 'Claude Code', factor: 1.575, fitted: true, ci95: { low: 1.533, high: 1.646 }, iqr: { low: 1.503, high: 1.759 }, samples: 178, groups: 60 },
      { agent: 'Codex', factor: 0.959, fitted: true, ci95: { low: 0.943, high: 0.99 }, iqr: { low: 0.92, high: 1.019 }, samples: 120, groups: 60 },
      { agent: 'Cursor', factor: 1, fitted: false },
    ]);
    expect(info.accuracy).toBe(
      'Token counts are estimates: characters ÷ 4, times a per-agent factor fitted to the token usage agents reported in our benchmark runs (factor version 2026-12-25). ' +
        'Claude Code: factor 1.575 (95% interval 1.533 to 1.646), fitted on 178 measurements from 60 repositories; for the middle half of those repositories the typical measured count was 1.503 to 1.759 times the characters ÷ 4 estimate. ' +
        'Codex: factor 0.959 (95% interval 0.943 to 0.99), fitted on 120 measurements from 60 repositories; for the middle half of those repositories the typical measured count was 0.92 to 1.019 times the characters ÷ 4 estimate. ' +
        'Cursor: no fitted factor, so characters ÷ 4 is used as is and the real count can differ noticeably.',
    );
    expect(describeTokenEstimator(info)).toBe(
      'characters ÷ 4 times a per-agent factor, factor version 2026-12-25 (Claude Code ×1.575, Codex ×0.959, fitted to measured token usage)',
    );
    // A scan with no agent that has a fitted factor says so plainly.
    expect(describeTokenEstimator(tokenEstimatorInfo(['cursor']))).toBe(
      "characters ÷ 4, factor version 2026-12-25 (not fitted to measured token usage, so an agent's own count can differ noticeably)",
    );
  });

  it('leaves out the factor list when no agent is given', () => {
    expect(tokenEstimatorInfo([])).not.toHaveProperty('factors');
  });

  it('gives each fitted factor with its interval, its spread and how much it was fitted on, in the order given', () => {
    const info = tokenEstimatorInfo(['codex', 'cursor', 'claude-code'], FITTED);
    expect(info.factorVersion).toBe('test-1');
    expect(info.factors).toEqual([
      { agent: 'Codex', factor: 0.5, fitted: true, ci95: { low: 0.4, high: 0.6 }, iqr: { low: 0.25, high: 0.8 }, samples: 1 },
      { agent: 'Cursor', factor: 1, fitted: false },
      { agent: 'Claude Code', factor: 1.5, fitted: true, ci95: { low: 1.4, high: 1.6 }, iqr: { low: 1.3, high: 1.7 }, samples: 30, groups: 6 },
    ]);
    expect(info.accuracy).toBe(
      'Token counts are estimates: characters ÷ 4, times a per-agent factor fitted to the token usage agents reported in our benchmark runs (factor version test-1). ' +
        'Codex: factor 0.5 (95% interval 0.4 to 0.6), fitted on 1 measurement; in the middle half of them the measured count was 0.25 to 0.8 times the characters ÷ 4 estimate. ' +
        'Claude Code: factor 1.5 (95% interval 1.4 to 1.6), fitted on 30 measurements from 6 repositories; for the middle half of those repositories the typical measured count was 1.3 to 1.7 times the characters ÷ 4 estimate. ' +
        'Cursor: no fitted factor, so characters ÷ 4 is used as is and the real count can differ noticeably.',
    );
    expect(describeTokenEstimator(info)).toBe(
      'characters ÷ 4 times a per-agent factor, factor version test-1 (Codex ×0.5, Claude Code ×1.5, fitted to measured token usage)',
    );
  });
});

describe('tokenFactorTableProblems', () => {
  const entry = { factor: 1.5, ci95: [1.4, 1.6], iqr: [1.3, 1.7], samples: 30 } as const;

  it('accepts a fitted table with a version of its own', () => {
    expect(tokenFactorTableProblems(FITTED)).toEqual([]);
  });

  it('ties version 0 to an empty table, both ways', () => {
    expect(tokenFactorTableProblems({ version: '0', factors: { codex: entry } })).toEqual([
      'version 0 means no fitted factor, but the table has 1: give it a new version',
    ]);
    expect(tokenFactorTableProblems({ version: '2027-01', factors: {} })).toEqual([
      'version 2027-01 has no fitted factor: an empty table is version 0',
    ]);
  });

  it('names a bad version, agent, factor, interval and sample count', () => {
    const bad = {
      version: 'two words',
      factors: {
        'not-an-agent': entry,
        codex: { factor: 0, ci95: [1.6, 1.4], iqr: [1.3, 1.7], samples: 0 },
        cursor: { factor: 2, ci95: [1.4, 1.6], iqr: [1.3], samples: 2.5 },
      },
    } as unknown as TokenFactorTable;
    expect(tokenFactorTableProblems(bad)).toEqual([
      'version "two words" is not a plain version string',
      'not-an-agent is not an agent id',
      'codex: factor must be a positive number',
      'codex: ci95 must be two positive numbers, low then high',
      'codex: samples must be a positive whole number',
      'cursor: iqr must be two positive numbers, low then high',
      'cursor: factor 2 is outside its 95% interval',
      'cursor: samples must be a positive whole number',
    ]);
  });

  it('holds a grouped factor to at least 5 groups, and to no more groups than measurements', () => {
    const grouped = (groups: number, samples = 30) => ({ version: 'test-1', factors: { codex: { ...entry, samples, groups } } }) as TokenFactorTable;
    expect(tokenFactorTableProblems(grouped(5))).toEqual([]);
    expect(tokenFactorTableProblems(grouped(30))).toEqual([]);
    // 29 measurements from one repository and 1 from another are the evidence of 2 repositories.
    expect(tokenFactorTableProblems(grouped(2))).toEqual(['codex: groups must be a whole number from 5 to its samples (30)']);
    expect(tokenFactorTableProblems(grouped(31))).toEqual(['codex: groups must be a whole number from 5 to its samples (30)']);
    expect(tokenFactorTableProblems(grouped(5.5))).toEqual(['codex: groups must be a whole number from 5 to its samples (30)']);
    // A factor fitted on rows without a group column has no group count.
    expect(tokenFactorTableProblems({ version: 'test-1', factors: { codex: entry } })).toEqual([]);
  });
});

describe('a scan states its estimator (#625)', () => {
  it('in the metrics, the effective-context view, the JSON report and the Markdown report', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-effective-context') });
    const estimator = report.metrics!.tokenEstimator!;
    expect(estimator.name).toBe('chars/4');
    expect(estimator.factorVersion).toBe('2026-12-25');
    // One line per agent with a context of its own, in the same order.
    expect(estimator.factors!.map((f) => f.agent)).toEqual(report.metrics!.agentContexts!.map((c) => c.agent));
    const factors = Object.fromEntries(estimator.factors!.map((f) => [f.agent, f]));
    expect(factors['Claude Code']).toMatchObject({ factor: 1.575, fitted: true, samples: 178, groups: 60 });
    expect(factors['Codex']).toMatchObject({ factor: 0.959, fitted: true, samples: 120, groups: 60 });
    const others = estimator.factors!.filter((f) => f.agent !== 'Claude Code' && f.agent !== 'Codex');
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((f) => f.factor === 1 && !f.fitted)).toBe(true);
    expect(report.effectiveContext).toMatchObject({ tokenEstimator: 'chars/4', tokenFactorVersion: '2026-12-25' });

    const json = JSON.parse(generateJsonReport(report));
    expect(json.metrics.tokenEstimator).toEqual(estimator);
    expect(json.effectiveContext.tokenFactorVersion).toBe('2026-12-25');

    const md = generateMarkdownReport(report);
    expect(md).toContain('**Estimated instruction tokens per request:** ');
    expect(md).toContain(`**Token estimate:** estimator \`chars/4\`, factor version \`2026-12-25\`. ${estimator.accuracy} ${PER_REQUEST_NOTE}`);
  });

  it("a Claude Code figure carries its factor, a file's own figure does not, and an agent without a factor is the sum of its files", async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-effective-context') });
    const tokensOf = (rel: string) => report.filesScanned.find((f) => f.path.endsWith(`${path.sep}${rel}`))!.estimatedTokens;
    const claude = report.effectiveContext!.agents.find((a) => a.agent === 'claude-code')!;
    // 139 characters: 35 tokens at characters ÷ 4, 55 with Claude Code's factor.
    expect(tokensOf('CLAUDE.md')).toBe(35);
    expect(claude.contexts[0]!.files).toEqual([{ path: 'CLAUDE.md', estimatedTokens: 55 }]);
    expect(claude.tokensPerTurn).toBe(55);
    expect(claude.tokensPerTurn).toBe(claude.contexts[0]!.estimatedTokens);
    expect(report.metrics!.agentContexts!.find((c) => c.agent === 'Claude Code')!.estimatedTokens).toBe(claude.tokensPerTurn);

    const unfitted = report.effectiveContext!.agents.filter((a) => a.agent !== 'claude-code' && a.agent !== 'codex' && a.contexts.length > 0);
    expect(unfitted.length).toBeGreaterThan(0);
    for (const agent of unfitted) {
      for (const context of agent.contexts) {
        expect(context.estimatedTokens).toBe(context.files.reduce((sum, f) => sum + f.estimatedTokens, 0) + (context.listingTokens ?? 0));
        for (const f of context.files) expect(f.estimatedTokens).toBe(tokensOf(f.path.split('/').join(path.sep)));
      }
    }
  });

  it('and so does context analyze', async () => {
    const analysis = await analyzeContext({ repoPath: path.join(EXAMPLES, 'fixture-effective-context') });
    expect(analysis.metrics.tokenEstimator).toMatchObject({ name: 'chars/4', factorVersion: '2026-12-25' });
  });
});
