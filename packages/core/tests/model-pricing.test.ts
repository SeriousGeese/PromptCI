import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  AGENT_DEFAULT_MODELS,
  MODEL_PRICES,
  MODEL_PRICING_REVIEW_BY,
  PRICE_SNAPSHOT_DATE,
  PRICED_MODELS,
  estimateCost,
  generateJsonReport,
  generateMarkdownReport,
  isPriceableModel,
  roundSig2,
  scan,
} from '../src/index.js';
import type { CostEstimate, ModelPrice, ScanMetrics } from '../src/index.js';

const OFFICIAL_PRICING_HOSTS = ['platform.claude.com', 'developers.openai.com', 'aistudio.google.com'];

function metrics(overrides: Partial<ScanMetrics> = {}): ScanMetrics {
  return {
    estimatedInstructionTokens: 6_200,
    instructionFileCount: 2,
    largestInstructionFiles: [],
    largestContextAgent: 'Claude Code',
    agentContexts: [
      { agent: 'Claude Code', fileCount: 2, estimatedTokens: 6_200 },
      { agent: 'Codex', fileCount: 1, estimatedTokens: 4_000 },
    ],
    estimatedAddressableTokens: 2_500,
    ...overrides,
  };
}

describe('model-pricing: snapshot table', () => {
  it('every entry cites an official vendor pricing page and the snapshot date', () => {
    for (const id of PRICED_MODELS) {
      const p: ModelPrice = MODEL_PRICES[id];
      for (const url of [p.source, p.cacheWriteSource].filter((u): u is string => u !== undefined)) {
        const host = new URL(url).hostname;
        expect(url.startsWith('https://')).toBe(true);
        expect(OFFICIAL_PRICING_HOSTS).toContain(host);
      }
      expect(p.readOn).toBe(PRICE_SNAPSHOT_DATE);
      for (const rate of [p.inputPerMTok, p.cacheReadPerMTok, p.cacheWritePerMTok]) {
        expect(Number.isFinite(rate)).toBe(true);
        expect(rate).toBeGreaterThan(0);
      }
      // A cache read is a discount, never dearer than uncached input.
      expect(p.cacheReadPerMTok).toBeLessThan(p.inputPerMTok);
      expect(p.cacheWritePerMTok).toBeGreaterThanOrEqual(p.inputPerMTok);
    }
  });

  it('each agent default is a priced model, one per vendor', () => {
    expect(AGENT_DEFAULT_MODELS).toEqual({
      'claude-code': 'claude-sonnet-5-5',
      codex: 'gpt-6.2-sol',
      'gemini-cli': 'gemini-3.1-pro-preview',
    });
    for (const model of Object.values(AGENT_DEFAULT_MODELS)) expect(PRICED_MODELS).toContain(model);
  });

  it('leaves out models whose price could not be confirmed', () => {
    expect(isPriceableModel('gemini-2.5-pro')).toBe(false);
    expect(isPriceableModel('gemini-2.5-flash')).toBe(false);
  });
});

describe('model-pricing: staleness guard', () => {
  // When this fails, re-read every vendor pricing page cited in MODEL_PRICES,
  // update the prices, readOn and PRICE_SNAPSHOT_DATE, and push
  // MODEL_PRICING_REVIEW_BY forward in the same change.
  it('the price snapshot has not aged past its review-by date', () => {
    const reviewBy = new Date(`${MODEL_PRICING_REVIEW_BY}T00:00:00Z`);
    expect(Number.isNaN(reviewBy.getTime())).toBe(false);
    expect(Date.now()).toBeLessThan(reviewBy.getTime());
    expect(new Date(`${PRICE_SNAPSHOT_DATE}T00:00:00Z`).getTime()).toBeLessThan(reviewBy.getTime());
  });
});

describe('model-pricing: roundSig2', () => {
  it('rounds to 2 significant figures', () => {
    expect(roundSig2(0.012399)).toBe(0.012);
    expect(roundSig2(0.0186)).toBe(0.019);
    expect(roundSig2(6_249)).toBe(6_200);
    expect(roundSig2(0)).toBe(0);
    // Decimal halves round up even when the double sits just below them.
    expect(roundSig2((6_200 * 2.5) / 1_000_000)).toBe(0.016);
    expect(roundSig2(0.000155)).toBe(0.00016);
    expect(roundSig2(99.5)).toBe(100);
    expect(roundSig2(1.2e-9)).toBe(1.2e-9);
  });
});

describe('model-pricing: estimateCost', () => {
  it('prices each agent at its default model, uncached and with cache reads', () => {
    const cost = estimateCost(metrics())!;
    expect(cost.label).toBe('API-equivalent cost');
    expect(cost.estimate).toBe(true);
    const [claude, codex] = cost.contexts;
    expect(claude).toMatchObject({
      agent: 'Claude Code',
      model: 'claude-sonnet-5-5',
      modelSource: 'agent-default',
      priceSource: 'snapshot',
      pricesAsOf: PRICE_SNAPSHOT_DATE,
      // 6,200 tokens at $2 / $0.10 / $2.50 per million.
      perSession: { uncached: 0.012, cacheRead: 0.00062, cacheWrite: 0.016 },
    });
    expect(codex).toMatchObject({ agent: 'Codex', model: 'gpt-6.2-sol', modelSource: 'agent-default' });
    expect(claude!.perMonth).toBeUndefined();
  });

  it('puts the addressable savings on the headline agent only', () => {
    const [claude, codex] = estimateCost(metrics())!.contexts;
    // 2,500 tokens at $2 / $0.10 per million.
    expect(claude!.addressable).toEqual({ estimatedTokens: 2_500, perSession: { uncached: 0.005, cacheRead: 0.00025 } });
    expect(codex!.addressable).toBeUndefined();
  });

  it('adds a monthly figure only when sessionsPerMonth is set', () => {
    const cost = estimateCost(metrics(), { pricing: { sessionsPerMonth: 2_000 } })!;
    expect(cost.sessionsPerMonth).toBe(2_000);
    // 6,200 x 2,000 = 12.4M tokens: $24.8 uncached, $1.24 cache read.
    expect(cost.contexts[0]!.perMonth).toEqual({ uncached: 25, cacheRead: 1.2 });
    expect(cost.contexts[0]!.addressable!.perMonth).toEqual({ uncached: 10, cacheRead: 0.5 });
  });

  it('a priced targetModel prices every agent', () => {
    const cost = estimateCost(metrics(), { targetModel: 'claude-opus-5' })!;
    expect(cost.contexts.map((c) => [c.model, c.modelSource])).toEqual([
      ['claude-opus-5', 'targetModel'],
      ['claude-opus-5', 'targetModel'],
    ]);
  });

  it('a targetModel family alias resolves like the budgets do', () => {
    const cost = estimateCost(metrics(), { targetModel: 'GPT' })!;
    expect(cost.contexts[0]!.model).toBe('gpt-5');
  });

  it('an unpriced targetModel falls back to the agent defaults and says so', () => {
    const cost = estimateCost(metrics(), { targetModel: 'gemini-2.5-pro' })!;
    expect(cost.contexts.map((c) => c.modelSource)).toEqual(['agent-default', 'agent-default']);
    expect(cost.notes?.[0]).toContain('targetModel gemini-2.5-pro has no bundled price');
  });

  it('pricing.defaultModel beats targetModel, and --model beats both', () => {
    const byDefault = estimateCost(metrics(), { targetModel: 'claude-opus-5', pricing: { defaultModel: 'gpt-5' } })!;
    expect(byDefault.contexts[0]).toMatchObject({ model: 'gpt-5', modelSource: 'pricing.defaultModel' });
    const byCli = estimateCost(metrics(), {
      targetModel: 'claude-opus-5',
      pricing: { defaultModel: 'gpt-5' },
      model: 'claude-haiku-4-5',
    })!;
    expect(byCli.contexts[0]).toMatchObject({ model: 'claude-haiku-4-5', modelSource: 'cli' });
  });

  it('configured rates override the snapshot and name their source', () => {
    const cost = estimateCost(metrics(), {
      pricing: { models: { 'claude-sonnet-5-5': { inputPerMTok: 1, cacheReadPerMTok: 0.05 } } },
    })!;
    const claude = cost.contexts[0]!;
    expect(claude).toMatchObject({ priceSource: 'config', inputPerMTok: 1, perSession: { uncached: 0.0062, cacheRead: 0.00031 } });
    expect(claude.priceUrl).toBeUndefined();
    expect(claude.perSession.cacheWrite).toBeUndefined();
    // The model the config does not list keeps its snapshot price.
    expect(cost.contexts[1]!.priceSource).toBe('snapshot');
  });

  it('a configured model the snapshot does not know can be the default', () => {
    const cost = estimateCost(metrics(), {
      pricing: { defaultModel: 'my-model', models: { 'my-model': { inputPerMTok: 3, cacheReadPerMTok: 0.3, cacheWritePerMTok: 3.75 } } },
    })!;
    expect(cost.contexts[0]).toMatchObject({ model: 'my-model', priceSource: 'config', perSession: { uncached: 0.019 } });
  });

  it('an agent with no default model is listed as unpriced', () => {
    const cost = estimateCost(metrics({
      largestContextAgent: 'Cursor',
      agentContexts: [{ agent: 'Cursor', fileCount: 1, estimatedTokens: 900 }],
    }))!;
    expect(cost.contexts).toEqual([]);
    expect(cost.unpriced).toEqual([
      { agent: 'Cursor', reason: 'no default model for this agent; set pricing.defaultModel or pass --model' },
    ]);
  });

  it('returns nothing to price for a repository with no agent context and no configured model', () => {
    expect(estimateCost(metrics({ largestContextAgent: undefined, agentContexts: undefined }))).toBeUndefined();
    expect(estimateCost(undefined)).toBeUndefined();
  });

  it('is deterministic for the same input', () => {
    const opts = { pricing: { sessionsPerMonth: 1_234 } };
    expect(JSON.stringify(estimateCost(metrics(), opts))).toBe(JSON.stringify(estimateCost(metrics(), opts)));
  });
});

describe('model-pricing: scan and report', () => {
  async function scanWith(files: Record<string, string>, input: Partial<Parameters<typeof scan>[0]> = {}) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-cost-test-'));
    try {
      for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(dir, name), content, 'utf-8');
      return await scan({ repoPath: dir, ...input });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  const CLAUDE_MD = '# Project\n\nRun `npm test` before every commit.\n'.repeat(40);

  it('a scan prices the Claude Code context at the Claude default and writes it to the JSON report', async () => {
    const report = await scanWith({ 'CLAUDE.md': CLAUDE_MD });
    expect(report.estimatedCost?.contexts[0]).toMatchObject({ agent: 'Claude Code', model: 'claude-sonnet-5-5' });
    const json = JSON.parse(generateJsonReport(report)) as { estimatedCost?: { label: string; contexts: unknown[] } };
    expect(json.estimatedCost?.label).toBe('API-equivalent cost');
    expect(json.estimatedCost?.contexts).toHaveLength(1);
  });

  it('the Markdown section labels the figures, the flat-plan caveat and the price source', async () => {
    const report = await scanWith({ 'CLAUDE.md': CLAUDE_MD });
    const md = generateMarkdownReport(report);
    expect(md).toContain('## Estimated cost (API-equivalent)');
    expect(md).toContain('flat-rate subscription pay no per-token cost');
    expect(md).toContain('All figures are estimates');
    expect(md).toMatch(/\| Claude Code \| `claude-sonnet-5-5` \(agent default\) \| ~[\d,]+ \| ~\$0\.\d+ \| ~\$0\.\d+ \|/);
    expect(md).toContain(`list price as of ${PRICE_SNAPSHOT_DATE}, <https://platform.claude.com/docs/en/about-claude/pricing>`);
    // No monthly column without sessionsPerMonth.
    expect(md).not.toContain('Per month');
    // Never written in exponent form.
    expect(md).not.toMatch(/\$\d(\.\d+)?e-/);
  });

  it('a monthly column and configured-rates source appear when configured', async () => {
    const report = await scanWith({ 'CLAUDE.md': CLAUDE_MD }, {
      pricing: { sessionsPerMonth: 2_000, models: { 'claude-sonnet-5-5': { inputPerMTok: 1, cacheReadPerMTok: 0.1 } } },
    });
    const md = generateMarkdownReport(report);
    expect(md).toContain('Per month (2,000 sessions), uncached / cache read');
    expect(md).toContain('Source: your configured rates (`pricing.models` in .promptci/config.json)');
  });

  it('the cost section never changes the health score', async () => {
    const plain = await scanWith({ 'CLAUDE.md': CLAUDE_MD });
    const priced = await scanWith({ 'CLAUDE.md': CLAUDE_MD }, { pricing: { sessionsPerMonth: 1_000_000 } });
    expect(priced.healthScore).toBe(plain.healthScore);
    expect(priced.issues.length).toBe(plain.issues.length);
  });

  it('a repository with no instruction file gets no cost section', async () => {
    const report = await scanWith({ 'README.md': '# Hello\n' });
    expect(report.estimatedCost).toBeUndefined();
    expect(generateMarkdownReport(report)).not.toContain('Estimated cost');
  });

describe('model-pricing: report display (#354 review nits)', () => {
  function reportWith(cost: CostEstimate): string {
    return generateMarkdownReport({
      schemaVersion: '0.1',
      generatedAt: '2026-12-08T00:00:00.000Z',
      repoPath: '/repo',
      projectType: 'unknown',
      healthScore: 100,
      filesScanned: [],
      issues: [],
      topFixes: [],
      estimatedCost: cost,
    });
  }

  function costWith(sessionsPerMonth?: number, tokens = 500_000): CostEstimate {
    return estimateCost(
      { ...metrics(), agentContexts: [{ agent: 'Claude Code', fileCount: 1, estimatedTokens: tokens }], estimatedInstructionTokens: tokens },
      sessionsPerMonth === undefined ? {} : { pricing: { sessionsPerMonth } },
    )!;
  }

  it('states the warm-cache assumption and the first cache write', () => {
    // 500,000 tokens at the $2.50 cache-write price = $1.25, shown as ~$1.3.
    const md = reportWith(costWith());
    expect(md).toContain('the cache-read column assumes every load hits a warm prompt cache');
    expect(md).toContain('The load that first writes the cache costs ~$1.3 for Claude Code instead');
  });

  it('shows every cost with exactly 2 significant figures', () => {
    // 500,000 tokens: $1 uncached at $2/M, $0.05 cache read at $0.10/M.
    const md = reportWith(costWith());
    expect(md).toContain('| ~$1.0 | ~$0.050 |');
    expect(md).not.toMatch(/~\$1 /);
  });

  it('pluralizes the monthly column header', () => {
    expect(reportWith(costWith(1))).toContain('Per month (1 session), uncached / cache read');
    expect(reportWith(costWith(2))).toContain('Per month (2 sessions), uncached / cache read');
  });

  it('the Gemini price note says the cache write is implicit caching only', () => {
    const note = (MODEL_PRICES['gemini-3.1-pro-preview'] as ModelPrice).note!;
    expect(note).toContain('implicit caching');
    expect(note).toContain('explicit context caching adds an hourly storage charge');
  });
});
});
