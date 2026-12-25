/**
 * Per-agent token calibration (#625).
 *
 * The scanner estimates tokens as characters ÷ 4, the same for every agent
 * (`estimateTokens`). The count an agent reports for the same instruction files
 * differs from that: each vendor has its own tokenizer, and an agent wraps the
 * files it loads in text of its own. A factor per agent scales the estimate
 * toward what was measured:
 *
 *   instruction tokens per request = round(characters ÷ 4 × factor)
 *
 * The factors are fixed constants ({@link AGENT_TOKEN_FACTORS}) with a version
 * ({@link TOKEN_FACTOR_VERSION}), so the same input still gives the same report.
 * `scripts/fit-token-factors.mjs` fits them from measured token usage and prints
 * the block to paste below; Docs/token-estimates.md says how.
 *
 * Which figures are scaled: the ones a report gives for a named agent (its
 * always-loaded context, the files of that context in the effective-context
 * view, the flagged sections of that context, and the cost priced from them).
 * A figure for a file or a finding on its own (`InstructionFile.estimatedTokens`,
 * `PromptCiIssue.estimatedTokens`, the reference-doc and on-demand totals) stays
 * the unscaled characters ÷ 4 estimate, because several agents may load the same
 * file. The detectors' size thresholds compare the unscaled estimate too.
 *
 * Plain data and pure functions: no I/O, no clock, no randomness.
 */

import { AGENT_IDS, AGENT_LABELS } from './load-model.js';
import type { AgentContext, AgentId, LoadModel } from './load-model.js';

/** The estimator every token figure starts from: characters ÷ 4. */
export const TOKEN_ESTIMATOR = 'chars/4' as const;

/** One agent's fitted factor, as `scripts/fit-token-factors.mjs` prints it. */
export type FittedTokenFactor = {
  /** Measured instruction tokens per request ÷ the characters ÷ 4 estimate. */
  factor: number;
  /** The 95% bootstrap interval of `factor`. */
  ci95: readonly [low: number, high: number];
  /**
   * The middle half: the 25th and 75th percentile of measured ÷ estimated. With
   * `groups`, across the repositories, of each repository's median; without,
   * across the measurements.
   */
  iqr: readonly [low: number, high: number];
  /** How many measurements the factor was fitted on. */
  samples: number;
  /**
   * How many repositories the measurements came from, when the fit grouped them
   * by repository. At least {@link MIN_TOKEN_FACTOR_GROUPS}: many measurements
   * from two repositories are the evidence of two repositories.
   */
  groups?: number;
};

/** The fewest repositories a factor fitted on grouped measurements may rest on. */
export const MIN_TOKEN_FACTOR_GROUPS = 5;

/** The {@link TOKEN_FACTOR_VERSION} of a table with no fitted factor in it. */
export const UNFITTED_TOKEN_FACTOR_VERSION = '0';

/**
 * The version of {@link AGENT_TOKEN_FACTORS}. Change it whenever a factor
 * changes: a report states it, so two reports with different token figures for
 * the same files can be told apart. `'0'` means no factor has been fitted, and
 * every agent's figure is the unscaled characters ÷ 4 estimate.
 */
// Fitted by scripts/fit-token-factors.mjs: median across groups of each group's median of measured ÷ predicted, 10000 bootstrap resamples, seed 625.
export const TOKEN_FACTOR_VERSION: string = '2026-12-25';

/**
 * Fitted factors by agent. An agent that is not listed has no fitted factor and
 * uses 1 (characters ÷ 4 as is).
 *
 * Version 2026-12-25: fitted on 60 public repositories with a root AGENTS.md,
 * 2026-12-25, Claude Code 2.1.337 / Codex 0.174.0. A measurement is the
 * instruction tokens an agent counted for a session at the repository root,
 * against the characters ÷ 4 estimate of that context. Docs/token-estimates.md
 * describes the measurements.
 */
export const AGENT_TOKEN_FACTORS: Readonly<Partial<Record<AgentId, FittedTokenFactor>>> = {
  'claude-code': { factor: 1.575, ci95: [1.533, 1.646], iqr: [1.503, 1.759], samples: 178, groups: 60 },
  codex: { factor: 0.959, ci95: [0.943, 0.99], iqr: [0.92, 1.019], samples: 120, groups: 60 },
};

/** A factor table and its version: the bundled one unless a caller (a test) passes its own. */
export type TokenFactorTable = {
  version: string;
  factors: Readonly<Partial<Record<AgentId, FittedTokenFactor>>>;
};

export const TOKEN_FACTOR_TABLE: TokenFactorTable = { version: TOKEN_FACTOR_VERSION, factors: AGENT_TOKEN_FACTORS };

/** The factor for an agent: its fitted one, or 1 for an agent without one and for no agent. */
export function agentTokenFactor(agent: AgentId | undefined, table: TokenFactorTable = TOKEN_FACTOR_TABLE): number {
  return (agent !== undefined ? table.factors[agent]?.factor : undefined) ?? 1;
}

/**
 * A characters ÷ 4 estimate scaled by the agent's factor, rounded to a whole
 * token. With no fitted factor the estimate is returned untouched.
 */
export function calibrateTokens(baseTokens: number, agent: AgentId | undefined, table: TokenFactorTable = TOKEN_FACTOR_TABLE): number {
  const factor = agentTokenFactor(agent, table);
  return factor === 1 ? baseTokens : Math.round(baseTokens * factor);
}

/**
 * The context a report's headline describes: the largest per-agent always-loaded
 * context, by scaled size. The first one wins a tie, as in `largestContext`, and
 * with no fitted factor the two agree.
 */
export function headlineContext(model: LoadModel, table: TokenFactorTable = TOKEN_FACTOR_TABLE): AgentContext | undefined {
  let best: AgentContext | undefined;
  let bestSize = 0;
  for (const ctx of model.contexts) {
    const size = ctx.chars * agentTokenFactor(ctx.agent, table);
    if (!best || size > bestSize) {
      best = ctx;
      bestSize = size;
    }
  }
  return best;
}

/** One agent's line in {@link TokenEstimatorInfo}. */
export type AgentTokenFactorInfo = {
  /** The agent's label ("Claude Code"), as in `ScanMetrics.agentContexts`. */
  agent: string;
  /** What this agent's characters ÷ 4 estimates are multiplied by; 1 when `fitted` is false. */
  factor: number;
  /** True when the factor was fitted to measured usage. */
  fitted: boolean;
  /** Fitted factors only: the 95% bootstrap interval of the factor. */
  ci95?: { low: number; high: number };
  /**
   * Fitted factors only: the 25th and 75th percentile of measured ÷ estimated.
   * With `groups`, across the repositories, of each repository's median; without,
   * across the measurements.
   */
  iqr?: { low: number; high: number };
  /** Fitted factors only: how many measurements the factor was fitted on. */
  samples?: number;
  /** Fitted factors only, when the measurements were grouped by repository: how many repositories they came from. */
  groups?: number;
};

/**
 * #625: how a report's token figures were estimated, and how far to trust them.
 */
export type TokenEstimatorInfo = {
  /** The base estimator: characters ÷ 4. */
  name: typeof TOKEN_ESTIMATOR;
  /** The version of the per-agent factor table; `"0"` means no factor has been fitted. */
  factorVersion: string;
  /**
   * The factor of each agent with an instruction file of its own in the scan,
   * in the order of `ScanMetrics.agentContexts`. Absent when there is none.
   */
  factors?: AgentTokenFactorInfo[];
  /** A plain-language note on how accurate the figures are. */
  accuracy: string;
};

/** A factor or a ratio as a report shows it: at most 3 decimals, no trailing zeros. */
function fmtFactor(n: number): string {
  return String(Number(n.toFixed(3)));
}

function joinLabels(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

function accuracyNote(agents: readonly AgentId[], table: TokenFactorTable): string {
  const fitted = agents.filter((a) => table.factors[a] !== undefined);
  if (fitted.length === 0) {
    return (
      'Token counts are estimates: characters ÷ 4, the same for every agent. ' +
      'The estimate has not been fitted to measured token usage, so the count an agent reports can differ noticeably.'
    );
  }
  const parts = [
    `Token counts are estimates: characters ÷ 4, times a per-agent factor fitted to the token usage agents reported in our benchmark runs (factor version ${table.version}).`,
  ];
  for (const agent of fitted) {
    const f = table.factors[agent]!;
    const measurements = `${f.samples} ${f.samples === 1 ? 'measurement' : 'measurements'}`;
    parts.push(
      `${AGENT_LABELS[agent]}: factor ${fmtFactor(f.factor)} (95% interval ${fmtFactor(f.ci95[0])} to ${fmtFactor(f.ci95[1])}), ` +
        (f.groups === undefined
          ? `fitted on ${measurements}; in the middle half of them the measured count was `
          : `fitted on ${measurements} from ${f.groups} ${f.groups === 1 ? 'repository' : 'repositories'}; ` +
            'for the middle half of those repositories the typical measured count was ') +
        `${fmtFactor(f.iqr[0])} to ${fmtFactor(f.iqr[1])} times the characters ÷ 4 estimate.`,
    );
  }
  const unfitted = agents.filter((a) => table.factors[a] === undefined);
  if (unfitted.length > 0) {
    parts.push(`${joinLabels(unfitted.map((a) => AGENT_LABELS[a]))}: no fitted factor, so characters ÷ 4 is used as is and the real count can differ noticeably.`);
  }
  return parts.join(' ');
}

/**
 * The estimator a report states: its name, the factor version, the factor of
 * each agent given (in the order given) and the accuracy note.
 */
export function tokenEstimatorInfo(agents: readonly AgentId[], table: TokenFactorTable = TOKEN_FACTOR_TABLE): TokenEstimatorInfo {
  const ordered = [...new Set(agents)];
  const factors: AgentTokenFactorInfo[] = ordered.map((agent) => {
    const f = table.factors[agent];
    return f
      ? {
          agent: AGENT_LABELS[agent],
          factor: f.factor,
          fitted: true,
          ci95: { low: f.ci95[0], high: f.ci95[1] },
          iqr: { low: f.iqr[0], high: f.iqr[1] },
          samples: f.samples,
          ...(f.groups !== undefined ? { groups: f.groups } : {}),
        }
      : { agent: AGENT_LABELS[agent], factor: 1, fitted: false };
  });
  return {
    name: TOKEN_ESTIMATOR,
    factorVersion: table.version,
    ...(factors.length > 0 ? { factors } : {}),
    accuracy: accuracyNote(ordered, table),
  };
}

/**
 * The estimator in one line, for a summary: `characters ÷ 4, factor version 0
 * (not fitted to measured token usage, so an agent's own count can differ
 * noticeably)`, or the fitted factors by agent.
 */
export function describeTokenEstimator(info: TokenEstimatorInfo): string {
  const fitted = (info.factors ?? []).filter((f) => f.fitted);
  if (fitted.length === 0) {
    return `characters ÷ 4, factor version ${info.factorVersion} (not fitted to measured token usage, so an agent's own count can differ noticeably)`;
  }
  return (
    `characters ÷ 4 times a per-agent factor, factor version ${info.factorVersion} ` +
    `(${fitted.map((f) => `${f.agent} ×${fmtFactor(f.factor)}`).join(', ')}, fitted to measured token usage)`
  );
}

/** What the headline figure counts, and what it leaves out; the same sentence in every report. */
export const PER_REQUEST_NOTE =
  'These are instruction tokens per request: what an agent sends with every request, however long the conversation. ' +
  'The conversation itself is not counted, so in a long conversation they are a smaller share of each request.';

/**
 * Problems with a factor table, one message each; empty when it is sound. The
 * tests run this over the bundled table, so a bad paste fails the build.
 */
export function tokenFactorTableProblems(table: TokenFactorTable = TOKEN_FACTOR_TABLE): string[] {
  const problems: string[] = [];
  const entries = Object.entries(table.factors) as Array<[string, FittedTokenFactor]>;
  if (!/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(table.version)) problems.push(`version ${JSON.stringify(table.version)} is not a plain version string`);
  if (entries.length === 0 && table.version !== UNFITTED_TOKEN_FACTOR_VERSION) {
    problems.push(`version ${table.version} has no fitted factor: an empty table is version ${UNFITTED_TOKEN_FACTOR_VERSION}`);
  }
  if (entries.length > 0 && table.version === UNFITTED_TOKEN_FACTOR_VERSION) {
    problems.push(`version ${UNFITTED_TOKEN_FACTOR_VERSION} means no fitted factor, but the table has ${entries.length}: give it a new version`);
  }
  const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
  for (const [agent, f] of entries) {
    if (!(AGENT_IDS as readonly string[]).includes(agent)) {
      problems.push(`${agent} is not an agent id`);
      continue;
    }
    if (!positive(f.factor)) problems.push(`${agent}: factor must be a positive number`);
    for (const [name, range] of [['ci95', f.ci95], ['iqr', f.iqr]] as const) {
      if (!Array.isArray(range) || range.length !== 2 || !positive(range[0]) || !positive(range[1]) || range[0] > range[1]) {
        problems.push(`${agent}: ${name} must be two positive numbers, low then high`);
      }
    }
    if (positive(f.factor) && Array.isArray(f.ci95) && positive(f.ci95[0]) && positive(f.ci95[1]) && (f.factor < f.ci95[0] || f.factor > f.ci95[1])) {
      problems.push(`${agent}: factor ${f.factor} is outside its 95% interval`);
    }
    if (!Number.isInteger(f.samples) || f.samples < 1) problems.push(`${agent}: samples must be a positive whole number`);
    if (f.groups !== undefined && (!Number.isInteger(f.groups) || f.groups < MIN_TOKEN_FACTOR_GROUPS || f.groups > f.samples)) {
      problems.push(`${agent}: groups must be a whole number from ${MIN_TOKEN_FACTOR_GROUPS} to its samples (${f.samples})`);
    }
  }
  return problems;
}
