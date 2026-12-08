/**
 * Estimated API-equivalent cost of the always-loaded instruction context (#349).
 *
 * PromptCI already estimates the tokens each agent loads on every turn
 * (`ScanMetrics.agentContexts`) and the tokens a cleanup could remove
 * (`estimatedAddressableTokens`). This module prices those figures from a
 * bundled, hand-maintained price snapshot, or from rates the repository sets in
 * `.promptci/config.json`.
 *
 * Deterministic like the rest of the scan: the snapshot changes only between
 * releases, there is no network lookup, and nothing here reads the clock (the
 * staleness guard lives in a test, which may). Cost is informational: nothing
 * gates on it, and it recommends no model.
 */

import { AGENT_LABELS } from './load-model.js';
import type { AgentId } from './load-model.js';
import { resolveTargetModel } from './model-budgets.js';
import type { ScanMetrics } from './types.js';

/**
 * Review-by date for {@link MODEL_PRICES}. A test asserts the current date is
 * before this; when it fails, re-read every vendor page below, update the
 * prices and `readOn` dates, and push this date forward in the same change.
 * Prices move faster than context windows, so this is kept ~3 months out from
 * the last refresh (model-budgets keeps ~6).
 *
 * Last refreshed: 2026-12-08.
 */
export const MODEL_PRICING_REVIEW_BY = '2027-03-08';

/** The date every price in {@link MODEL_PRICES} was read from its vendor page. */
export const PRICE_SNAPSHOT_DATE = '2026-12-08';

const ANTHROPIC_PRICING = 'https://platform.claude.com/docs/en/about-claude/pricing';
const OPENAI_PRICING = 'https://developers.openai.com/api/docs/pricing';
const OPENAI_CACHING = 'https://developers.openai.com/api/docs/guides/prompt-caching';
const GOOGLE_PRICING = 'https://aistudio.google.com/docs/pricing';
const GOOGLE_CACHING = 'https://aistudio.google.com/docs/caching';

export type ModelPrice = {
  /** The vendor's own name for the model, as its pricing page prints it. */
  name: string;
  vendor: 'Anthropic' | 'OpenAI' | 'Google';
  /** USD per million uncached input tokens. */
  inputPerMTok: number;
  /** USD per million input tokens read from the prompt cache. */
  cacheReadPerMTok: number;
  /** USD per million input tokens written to the prompt cache (the shortest-lived cache). */
  cacheWritePerMTok: number;
  /** The official vendor page the input and cache-read prices come from. */
  source: string;
  /** The page the cache-write price comes from, when it is not {@link source}. */
  cacheWriteSource?: string;
  /** The date the prices were read (YYYY-MM-DD). */
  readOn: string;
  /** A condition the prices hold under, such as a prompt-size tier. */
  note?: string;
};

/**
 * USD list prices per million tokens, copied from each vendor's official pricing
 * page on {@link PRICE_SNAPSHOT_DATE}. Never a guessed number: a model whose price
 * could not be confirmed on its vendor's page is left out (gemini-2.5-pro and
 * gemini-2.5-flash, for example, are no longer listed by Google).
 *
 * Cache writes: Anthropic's column is the 5-minute cache write; OpenAI's GPT-6.x
 * column is the 30-minute write. For GPT-5.5 and earlier, OpenAI's caching guide
 * says there is "No additional cache-write charge", and for Gemini implicit
 * caching Google's says "You pay no storage fees and no cache-write surcharges",
 * so those writes cost the uncached input price and cite the caching page. That
 * covers implicit caching only: Gemini's explicit context caching also bills an
 * hourly storage price per million cached tokens, which a per-load figure leaves out.
 *
 * Keys are PromptCI model ids: the vendor's API id where the page lists one, and
 * otherwise the `targetModel` id model-budgets already uses for that model.
 */
export const MODEL_PRICES = {
  // Anthropic (5-minute cache write)
  'claude-fable-5-2': { name: 'Claude Fable 5.2', vendor: 'Anthropic', inputPerMTok: 8, cacheReadPerMTok: 0.2, cacheWritePerMTok: 10, source: ANTHROPIC_PRICING, readOn: '2026-12-08' },
  'claude-fable-5': { name: 'Claude Fable 5', vendor: 'Anthropic', inputPerMTok: 10, cacheReadPerMTok: 1, cacheWritePerMTok: 12.5, source: ANTHROPIC_PRICING, readOn: '2026-12-08' },
  'claude-opus-5-5': { name: 'Claude Opus 5.5', vendor: 'Anthropic', inputPerMTok: 4, cacheReadPerMTok: 0.2, cacheWritePerMTok: 5, source: ANTHROPIC_PRICING, readOn: '2026-12-08' },
  'claude-opus-5': { name: 'Claude Opus 5', vendor: 'Anthropic', inputPerMTok: 5, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25, source: ANTHROPIC_PRICING, readOn: '2026-12-08' },
  'claude-opus-4-8': { name: 'Claude Opus 4.8', vendor: 'Anthropic', inputPerMTok: 5, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25, source: ANTHROPIC_PRICING, readOn: '2026-12-08' },
  'claude-sonnet-5-5': { name: 'Claude Sonnet 5.5', vendor: 'Anthropic', inputPerMTok: 2, cacheReadPerMTok: 0.1, cacheWritePerMTok: 2.5, source: ANTHROPIC_PRICING, readOn: '2026-12-08' },
  'claude-sonnet-5': { name: 'Claude Sonnet 5', vendor: 'Anthropic', inputPerMTok: 2, cacheReadPerMTok: 0.2, cacheWritePerMTok: 2.5, source: ANTHROPIC_PRICING, readOn: '2026-12-08' },
  'claude-sonnet-4-6': { name: 'Claude Sonnet 4.6', vendor: 'Anthropic', inputPerMTok: 3, cacheReadPerMTok: 0.3, cacheWritePerMTok: 3.75, source: ANTHROPIC_PRICING, readOn: '2026-12-08' },
  'claude-haiku-5-5': { name: 'Claude Haiku 5.5', vendor: 'Anthropic', inputPerMTok: 0.1, cacheReadPerMTok: 0.01, cacheWritePerMTok: 0.125, source: ANTHROPIC_PRICING, readOn: '2026-12-08', note: 'price for prompts up to 100,000 tokens' },
  'claude-haiku-4-5': { name: 'Claude Haiku 4.5', vendor: 'Anthropic', inputPerMTok: 1, cacheReadPerMTok: 0.1, cacheWritePerMTok: 1.25, source: ANTHROPIC_PRICING, readOn: '2026-12-08' },
  // OpenAI (GPT-6.x: 30-minute cache write; GPT-5.x: no cache-write charge)
  'gpt-6.2-astra': { name: 'gpt-6.2-astra', vendor: 'OpenAI', inputPerMTok: 8, cacheReadPerMTok: 0.4, cacheWritePerMTok: 10, source: OPENAI_PRICING, readOn: '2026-12-08', note: 'short-context price, up to 272K input tokens' },
  'gpt-6.2-sol': { name: 'gpt-6.2-sol', vendor: 'OpenAI', inputPerMTok: 2, cacheReadPerMTok: 0.1, cacheWritePerMTok: 2.5, source: OPENAI_PRICING, readOn: '2026-12-08', note: 'short-context price, up to 272K input tokens' },
  'gpt-5': { name: 'gpt-5', vendor: 'OpenAI', inputPerMTok: 1.25, cacheReadPerMTok: 0.125, cacheWritePerMTok: 1.25, source: OPENAI_PRICING, cacheWriteSource: OPENAI_CACHING, readOn: '2026-12-08' },
  'gpt-5-mini': { name: 'gpt-5-mini', vendor: 'OpenAI', inputPerMTok: 0.25, cacheReadPerMTok: 0.025, cacheWritePerMTok: 0.25, source: OPENAI_PRICING, cacheWriteSource: OPENAI_CACHING, readOn: '2026-12-08' },
  // Google (implicit caching: no cache-write surcharge)
  'gemini-3.1-pro-preview': { name: 'gemini-3.1-pro-preview', vendor: 'Google', inputPerMTok: 2, cacheReadPerMTok: 0.2, cacheWritePerMTok: 2, source: GOOGLE_PRICING, cacheWriteSource: GOOGLE_CACHING, readOn: '2026-12-08', note: 'price for prompts up to 200k tokens; the cache write is implicit caching, and explicit context caching adds an hourly storage charge' },
} as const satisfies Record<string, ModelPrice>;

export type PricedModel = keyof typeof MODEL_PRICES;

/** Every model id the bundled snapshot prices. */
export const PRICED_MODELS = Object.keys(MODEL_PRICES) as PricedModel[];

/**
 * The model each agent's context is priced at when nothing is configured: one
 * documented default per vendor. Agents not listed here (Copilot, Cursor and the
 * other multi-model tools) have no default and are priced only when
 * `pricing.defaultModel`, `--model` or a priced `targetModel` names a model.
 *
 * - Claude Code: a current Claude Sonnet.
 * - Codex: a current GPT model, the one the Codex models page's configuration
 *   example selects (https://learn.chatgpt.com/docs/models).
 * - Gemini CLI: a current Gemini Pro, the only Pro model on Google's pricing page.
 *
 * Keep this table and the one in Docs/cli-reference.md in step.
 */
export const AGENT_DEFAULT_MODELS: Readonly<Partial<Record<AgentId, PricedModel>>> = {
  'claude-code': 'claude-sonnet-5-5',
  codex: 'gpt-6.2-sol',
  'gemini-cli': 'gemini-3.1-pro-preview',
};

/** A repository's own rates for one model, USD per million tokens. */
export type ConfiguredModelPrice = {
  inputPerMTok: number;
  cacheReadPerMTok: number;
  cacheWritePerMTok?: number;
};

/** The `pricing` block of `.promptci/config.json`, plus the CLI's one-off overrides. */
export type PricingInput = {
  /** Only USD is supported. */
  currency?: 'USD';
  /** Price every agent's context at this model. Overrides `targetModel` and the agent defaults. */
  defaultModel?: string;
  /** The repository's own rates, keyed by model id. Override the snapshot for that model. */
  models?: Record<string, ConfiguredModelPrice>;
  /** When set, the report adds a monthly figure: per-session cost times this. */
  sessionsPerMonth?: number;
};

export type CostFigures = {
  /** The context sent uncached, at the input price. */
  uncached: number;
  /** The context read from the prompt cache, at the cache-read price. */
  cacheRead: number;
};

export type AgentCostEstimate = {
  agent: string;
  cwd?: string;
  estimatedTokens: number;
  model: string;
  /** Why this model: the --model flag, pricing.defaultModel, targetModel, or the agent's default. */
  modelSource: 'cli' | 'pricing.defaultModel' | 'targetModel' | 'agent-default';
  /** Where the rates come from: the bundled snapshot, or `pricing.models` in the config. */
  priceSource: 'snapshot' | 'config';
  inputPerMTok: number;
  cacheReadPerMTok: number;
  cacheWritePerMTok?: number;
  /** Snapshot prices only: the vendor page and the date it was read. */
  priceUrl?: string;
  cacheWritePriceUrl?: string;
  pricesAsOf?: string;
  priceNote?: string;
  /** One load of the context. */
  perSession: CostFigures & { cacheWrite?: number };
  /** Present when `sessionsPerMonth` is set. */
  perMonth?: CostFigures;
  /**
   * The headline agent only: what removing the flagged text
   * (`estimatedAddressableTokens`) would save.
   */
  addressable?: { estimatedTokens: number; perSession: CostFigures; perMonth?: CostFigures };
};

export type CostEstimate = {
  label: 'API-equivalent cost';
  currency: 'USD';
  /** Always true: tokens are a chars/4 estimate and costs are rounded to 2 significant figures. */
  estimate: true;
  tokenEstimator: 'chars/4';
  sessionsPerMonth?: number;
  contexts: AgentCostEstimate[];
  /** Agents whose context could not be priced, and why. */
  unpriced?: Array<{ agent: string; reason: string }>;
  /** Set when `targetModel` names a model the snapshot does not price. */
  notes?: string[];
};

/**
 * Round to 2 significant figures, halves up, deterministic for the same input.
 * Scales to two integer digits first and trims float noise there, so a decimal
 * half such as 0.0155 (stored as 0.01549999…) rounds to 0.016 as it reads.
 */
export function roundSig2(n: number): number {
  if (n === 0 || !Number.isFinite(n)) return n;
  const exp = Math.floor(Math.log10(Math.abs(n))) - 1;
  const scaled = Number((n / 10 ** exp).toPrecision(12));
  return Number((Math.round(scaled) * 10 ** exp).toPrecision(2));
}

/** USD for `tokens` at `perMTok` dollars per million tokens, rounded to 2 significant figures. */
function price(tokens: number, perMTok: number): number {
  return roundSig2((tokens * perMTok) / 1_000_000);
}

function own(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** The configured-rates key matching `model` (case-insensitive), if any. */
function configuredKey(models: Record<string, ConfiguredModelPrice> | undefined, model: string): string | undefined {
  if (!models) return undefined;
  const want = model.trim().toLowerCase();
  return Object.keys(models).find((k) => k.trim().toLowerCase() === want);
}

/** The snapshot id matching `model` (case-insensitive), if the snapshot prices it. */
export function resolvePricedModel(model: string): PricedModel | undefined {
  const key = model.trim().toLowerCase();
  return own(MODEL_PRICES, key) ? (key as PricedModel) : undefined;
}

/** True when `model` can be priced: the snapshot or the configured rates know it. */
export function isPriceableModel(model: string, models?: Record<string, ConfiguredModelPrice>): boolean {
  return resolvePricedModel(model) !== undefined || configuredKey(models, model) !== undefined;
}

type Rates = Pick<AgentCostEstimate, 'model' | 'priceSource' | 'inputPerMTok' | 'cacheReadPerMTok' | 'cacheWritePerMTok' | 'priceUrl' | 'cacheWritePriceUrl' | 'pricesAsOf' | 'priceNote'>;

/** Configured rates win over the snapshot for the same model. */
function ratesFor(model: string, models: Record<string, ConfiguredModelPrice> | undefined): Rates | undefined {
  const key = configuredKey(models, model);
  if (key !== undefined) {
    const r = models![key]!;
    return {
      model: key,
      priceSource: 'config',
      inputPerMTok: r.inputPerMTok,
      cacheReadPerMTok: r.cacheReadPerMTok,
      ...(r.cacheWritePerMTok !== undefined ? { cacheWritePerMTok: r.cacheWritePerMTok } : {}),
    };
  }
  const id = resolvePricedModel(model);
  if (id === undefined) return undefined;
  const p: ModelPrice = MODEL_PRICES[id];
  return {
    model: id,
    priceSource: 'snapshot',
    inputPerMTok: p.inputPerMTok,
    cacheReadPerMTok: p.cacheReadPerMTok,
    cacheWritePerMTok: p.cacheWritePerMTok,
    priceUrl: p.source,
    ...(p.cacheWriteSource ? { cacheWritePriceUrl: p.cacheWriteSource } : {}),
    pricesAsOf: p.readOn,
    ...(p.note ? { priceNote: p.note } : {}),
  };
}

const AGENT_BY_LABEL = new Map<string, AgentId>(
  (Object.entries(AGENT_LABELS) as Array<[AgentId, string]>).map(([id, label]) => [label, id]),
);

export type EstimateCostOptions = {
  pricing?: PricingInput;
  /** The `--model` flag: overrides `pricing.defaultModel` for one run. */
  model?: string;
  /** The `targetModel` config key / `--target-model` flag, already used for budgets. */
  targetModel?: string;
};

/**
 * Price each agent's always-loaded context. Model choice, first match wins:
 * `--model`, `pricing.defaultModel`, a `targetModel` the snapshot or config
 * prices, then {@link AGENT_DEFAULT_MODELS}. Rates for that model come from
 * `pricing.models` when it lists the model, else from {@link MODEL_PRICES}.
 *
 * Returns undefined when there is nothing to price (no metrics, or no agent
 * context and no configured model).
 */
export function estimateCost(metrics: ScanMetrics | undefined, options: EstimateCostOptions = {}): CostEstimate | undefined {
  if (!metrics) return undefined;
  const models = options.pricing?.models;
  const sessions = options.pricing?.sessionsPerMonth;
  const notes: string[] = [];

  let forced: { model: string; source: AgentCostEstimate['modelSource'] } | undefined;
  if (options.model !== undefined) forced = { model: options.model, source: 'cli' };
  else if (options.pricing?.defaultModel !== undefined) forced = { model: options.pricing.defaultModel, source: 'pricing.defaultModel' };
  else if (options.targetModel !== undefined) {
    const target = resolveTargetModel(options.targetModel) ?? options.targetModel.trim().toLowerCase();
    if (isPriceableModel(target, models)) forced = { model: target, source: 'targetModel' };
    else notes.push(`targetModel ${target} has no bundled price, so each agent's default model is used; set pricing.models to price it.`);
  }

  type Ctx = { agent: string; cwd?: string; estimatedTokens: number };
  const ctxs: Ctx[] = metrics.agentContexts
    ?? (forced ? [{ agent: metrics.largestContextAgent ?? 'Always-loaded context', estimatedTokens: metrics.estimatedInstructionTokens }] : []);

  const contexts: AgentCostEstimate[] = [];
  const unpriced: Array<{ agent: string; reason: string }> = [];
  for (const ctx of ctxs) {
    const agentId = AGENT_BY_LABEL.get(ctx.agent);
    const choice = forced
      ?? (agentId && AGENT_DEFAULT_MODELS[agentId] ? { model: AGENT_DEFAULT_MODELS[agentId]!, source: 'agent-default' as const } : undefined);
    if (!choice) {
      unpriced.push({ agent: ctx.agent, reason: 'no default model for this agent; set pricing.defaultModel or pass --model' });
      continue;
    }
    const rates = ratesFor(choice.model, models);
    if (!rates) {
      unpriced.push({ agent: ctx.agent, reason: `no price for model ${choice.model}; set pricing.models` });
      continue;
    }
    const tokens = ctx.estimatedTokens;
    const perSession = {
      uncached: price(tokens, rates.inputPerMTok),
      cacheRead: price(tokens, rates.cacheReadPerMTok),
      ...(rates.cacheWritePerMTok !== undefined ? { cacheWrite: price(tokens, rates.cacheWritePerMTok) } : {}),
    };
    const monthly = (t: number): CostFigures | undefined =>
      sessions === undefined
        ? undefined
        : { uncached: price(t * sessions, rates.inputPerMTok), cacheRead: price(t * sessions, rates.cacheReadPerMTok) };
    const estimate: AgentCostEstimate = {
      agent: ctx.agent,
      ...(ctx.cwd !== undefined ? { cwd: ctx.cwd } : {}),
      estimatedTokens: tokens,
      modelSource: choice.source,
      ...rates,
      perSession,
    };
    const perMonth = monthly(tokens);
    if (perMonth) estimate.perMonth = perMonth;
    const isHeadline = ctx.agent === metrics.largestContextAgent && ctx.cwd === metrics.largestContextCwd;
    const addressable = metrics.estimatedAddressableTokens;
    if (addressable !== undefined && (isHeadline || metrics.agentContexts === undefined)) {
      const addMonth = monthly(addressable);
      estimate.addressable = {
        estimatedTokens: addressable,
        perSession: { uncached: price(addressable, rates.inputPerMTok), cacheRead: price(addressable, rates.cacheReadPerMTok) },
        ...(addMonth ? { perMonth: addMonth } : {}),
      };
    }
    contexts.push(estimate);
  }

  if (contexts.length === 0 && unpriced.length === 0) return undefined;
  return {
    label: 'API-equivalent cost',
    currency: 'USD',
    estimate: true,
    tokenEstimator: 'chars/4',
    ...(sessions !== undefined ? { sessionsPerMonth: sessions } : {}),
    contexts,
    ...(unpriced.length > 0 ? { unpriced } : {}),
    ...(notes.length > 0 ? { notes } : {}),
  };
}
