#!/usr/bin/env node
// Fit the per-agent token factors in packages/core/src/token-calibration.ts (#625).
//
// PromptCI estimates the tokens of an instruction file as characters ÷ 4. This script compares that
// estimate with what an agent reported, and prints, per agent, the factor to multiply the estimate
// by, with a bootstrap 95% interval, as the constants block to paste into token-calibration.ts.
// Docs/token-estimates.md describes the measurements it expects and the steps around it.
//
//   node scripts/fit-token-factors.mjs measurements.csv --factor-version 2027-01
//
// The CSV has a header line and these columns, in any order (other columns are ignored):
//
//   agent             an agent id, as in AGENT_IDS: claude-code, codex, ...
//   predicted_tokens  PromptCI's characters ÷ 4 estimate for the measured context (a positive number)
//   measured_tokens   the instruction tokens the agent reported for it (a positive number)
//   group             optional: the repository the row was measured in. Rows of one repository are
//                     not independent, so with this column the group is the unit: the factor is the
//                     median of each group's median, the bootstrap resamples whole groups, the middle
//                     half is taken across groups, and an agent needs rows from 5 groups.
//
// Options:
//   --factor-version <v>   required: the new TOKEN_FACTOR_VERSION (letters, digits, `.`, `_`, `-`; not 0)
//   --statistic <name>     median (default): the median of measured ÷ predicted over the rows or,
//                          with a group column, the median across groups of each group's median;
//                          ratio-of-sums: total measured ÷ total predicted over all rows
//   --resamples <n>        bootstrap resamples (default 10000)
//   --seed <n>             seed of the bootstrap's random numbers (default 625)
//   --min-samples <n>      an agent with fewer rows gets no factor (default 10)
//   --min-groups <n>       with a group column, an agent with rows from fewer groups gets no factor
//                          (default 5; the table check in token-calibration.ts refuses fewer than 5)
//   --json                 print the fit as JSON, not as the table and the constants block
//
// The random numbers come from a seeded generator, so the same file and options print the same
// output. Nothing here runs in a scan: a scan reads only the pasted constants.

import * as fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const DEFAULTS = Object.freeze({ statistic: 'median', resamples: 10_000, seed: 625, minSamples: 10, minGroups: 5 });
export const STATISTICS = Object.freeze(['median', 'ratio-of-sums']);

/** A small seeded generator (mulberry32): the same seed gives the same numbers on every machine. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A stable 32-bit hash of a string (FNV-1a), so each agent draws from its own stream. */
function hash32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function cells(line) {
  return line.split(',').map((cell) => cell.trim().replace(/^"(.*)"$/, '$1').trim());
}

/**
 * The rows of a measurements CSV: `{ agent, predicted, measured, group?, line }`. Blank lines and
 * lines that start with `#` are skipped. Throws an Error that names the line for anything else it
 * cannot read, so a bad file never yields a factor.
 */
export function parseMeasurements(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  let header;
  const rows = [];
  lines.forEach((raw, index) => {
    const line = index + 1;
    if (raw.trim() === '' || raw.trim().startsWith('#')) return;
    const parts = cells(raw);
    if (!header) {
      header = parts.map((name) => name.toLowerCase());
      for (const column of ['agent', 'predicted_tokens', 'measured_tokens']) {
        if (!header.includes(column)) throw new Error(`line ${line}: the header has no ${column} column`);
        if (header.indexOf(column) !== header.lastIndexOf(column)) throw new Error(`line ${line}: the header names ${column} twice`);
      }
      return;
    }
    if (parts.length !== header.length) throw new Error(`line ${line}: ${parts.length} cells, the header has ${header.length}`);
    const cell = (column) => parts[header.indexOf(column)];
    const agent = cell('agent');
    if (!/^[a-z][a-z0-9-]*$/.test(agent)) throw new Error(`line ${line}: agent ${JSON.stringify(agent)} is not an agent id`);
    const number = (column) => {
      const value = cell(column);
      const n = /^\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
      if (!Number.isFinite(n) || n <= 0) throw new Error(`line ${line}: ${column} ${JSON.stringify(value)} is not a positive number`);
      return n;
    };
    const row = { agent, predicted: number('predicted_tokens'), measured: number('measured_tokens'), line };
    if (header.includes('group')) {
      const group = cell('group');
      if (group === '') throw new Error(`line ${line}: group is empty`);
      row.group = group;
    }
    rows.push(row);
  });
  if (!header) throw new Error('the file has no header line');
  if (rows.length === 0) throw new Error('the file has no measurement rows');
  return rows;
}

/** The q-quantile of ascending numbers, interpolated between neighbours (the usual "type 7"). */
export function quantile(sorted, q) {
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

const ascending = (a, b) => a - b;

const median = (numbers) => quantile([...numbers].sort(ascending), 0.5);

/**
 * The statistic over units (a group of rows each, or a row each when the rows have no group).
 * median: the median of each unit's median ratio, so a group counts once however many rows it has.
 * ratio-of-sums: total measured ÷ total predicted over the units' rows.
 */
function statisticOf(units, statistic) {
  if (statistic === 'ratio-of-sums') {
    let measured = 0;
    let predicted = 0;
    for (const unit of units) {
      measured += unit.measured;
      predicted += unit.predicted;
    }
    return measured / predicted;
  }
  return median(units.map((unit) => unit.median));
}

const round3 = (n) => Number(n.toFixed(3));

/**
 * One agent's fit: the factor, its bootstrap 95% interval (the 2.5th and 97.5th percentile of the
 * statistic over the resamples) and the middle half (the 25th and 75th percentile) of its rows'
 * ratios. With a `group` on the rows the group is the unit of evidence: the median factor is the
 * median of each group's median ratio, a resample draws whole groups, and the middle half is taken
 * across groups, of each group's median ratio. A repository with many rows (one per model, say)
 * then weighs the same as one with a single row.
 */
export function fitAgent(agent, rows, options = {}) {
  const { statistic, resamples, seed } = { ...DEFAULTS, ...options };
  const grouped = rows.every((row) => row.group !== undefined);
  const groups = new Map();
  rows.forEach((row, i) => {
    const key = grouped ? row.group : String(i);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  // Ungrouped, every row is a unit of its own, and a unit's median is that row's ratio.
  const units = [...groups.values()].map((unit) => ({
    median: median(unit.map((row) => row.measured / row.predicted)),
    measured: unit.reduce((sum, row) => sum + row.measured, 0),
    predicted: unit.reduce((sum, row) => sum + row.predicted, 0),
  }));
  const random = mulberry32((seed ^ hash32(agent)) >>> 0);
  const draws = [];
  for (let b = 0; b < resamples; b++) {
    const sample = [];
    for (let i = 0; i < units.length; i++) sample.push(units[Math.floor(random() * units.length)]);
    draws.push(statisticOf(sample, statistic));
  }
  draws.sort(ascending);
  const spread = units.map((unit) => unit.median).sort(ascending);
  return {
    agent,
    samples: rows.length,
    ...(grouped ? { groups: units.length } : {}),
    factor: round3(statisticOf(units, statistic)),
    ci95: [round3(quantile(draws, 0.025)), round3(quantile(draws, 0.975))],
    iqr: [round3(quantile(spread, 0.25)), round3(quantile(spread, 0.75))],
  };
}

/**
 * Every agent's fit, by agent id. `fitted` is false, with the `reason`, for an agent with fewer rows
 * than `minSamples` or, with groups, rows from fewer than `minGroups` groups: it is reported and
 * left out of the constants. Many rows from two repositories are the evidence of two repositories.
 */
export function fitFactors(rows, options = {}) {
  const settings = { ...DEFAULTS, ...options };
  if (!STATISTICS.includes(settings.statistic)) throw new Error(`unknown statistic ${settings.statistic}: one of ${STATISTICS.join(', ')}`);
  for (const name of ['resamples', 'minSamples', 'minGroups']) {
    if (!Number.isInteger(settings[name]) || settings[name] < 1) throw new Error(`${name} must be a positive whole number`);
  }
  if (!Number.isInteger(settings.seed) || settings.seed < 0) throw new Error('seed must be a whole number, 0 or above');
  const byAgent = new Map();
  for (const row of rows) {
    if (!byAgent.has(row.agent)) byAgent.set(row.agent, []);
    byAgent.get(row.agent).push(row);
  }
  const agents = [...byAgent.keys()].sort();
  return agents.map((agent) => {
    const fit = fitAgent(agent, byAgent.get(agent), settings);
    const reason =
      fit.samples < settings.minSamples
        ? `fewer than ${settings.minSamples} measurements`
        : fit.groups !== undefined && fit.groups < settings.minGroups
          ? `fewer than ${settings.minGroups} groups`
          : undefined;
    return { ...fit, fitted: reason === undefined, ...(reason === undefined ? {} : { reason }) };
  });
}

/** The block to paste over TOKEN_FACTOR_VERSION and AGENT_TOKEN_FACTORS in token-calibration.ts. */
export function renderConstants(fits, factorVersion, options = {}) {
  const { statistic, resamples, seed } = { ...DEFAULTS, ...options };
  const grouped = fits.some((f) => f.fitted && f.groups !== undefined);
  const how = statistic === 'median' && grouped ? "median across groups of each group's median" : statistic;
  const lines = [
    `// Fitted by scripts/fit-token-factors.mjs: ${how} of measured ÷ predicted, ${resamples} bootstrap resamples, seed ${seed}.`,
    `export const TOKEN_FACTOR_VERSION: string = '${factorVersion}';`,
    '',
    'export const AGENT_TOKEN_FACTORS: Readonly<Partial<Record<AgentId, FittedTokenFactor>>> = {',
  ];
  for (const fit of fits.filter((f) => f.fitted)) {
    const key = /^[a-z][a-z0-9]*$/.test(fit.agent) ? fit.agent : `'${fit.agent}'`;
    lines.push(`  ${key}: { factor: ${fit.factor}, ci95: [${fit.ci95[0]}, ${fit.ci95[1]}], iqr: [${fit.iqr[0]}, ${fit.iqr[1]}], samples: ${fit.samples}${fit.groups === undefined ? '' : `, groups: ${fit.groups}`} },`);
  }
  lines.push('};');
  return `${lines.join('\n')}\n`;
}

/** The fit as a table for a person to read. */
export function renderTable(fits) {
  const rows = [['agent', 'samples', 'factor', '95% interval', 'middle half', 'in constants']];
  for (const fit of fits) {
    rows.push([
      fit.agent,
      fit.groups === undefined ? String(fit.samples) : `${fit.samples} in ${fit.groups} groups`,
      String(fit.factor),
      `${fit.ci95[0]} to ${fit.ci95[1]}`,
      `${fit.iqr[0]} to ${fit.iqr[1]}`,
      fit.fitted ? 'yes' : `no: ${fit.reason}`,
    ]);
  }
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  return `${rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd()).join('\n')}\n`;
}

const VALUE_OPTIONS = { '--factor-version': 'factorVersion', '--statistic': 'statistic', '--resamples': 'resamples', '--seed': 'seed', '--min-samples': 'minSamples', '--min-groups': 'minGroups' };

/** The command line as `{ file, factorVersion, json, ...fit options }`. Throws on anything it does not know. */
export function parseArgs(argv) {
  const out = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') out.json = true;
    else if (arg in VALUE_OPTIONS) {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      const key = VALUE_OPTIONS[arg];
      if (key === 'factorVersion' || key === 'statistic') out[key] = value;
      else if (/^\d+$/.test(value)) out[key] = Number(value);
      else throw new Error(`${arg} needs a whole number, got ${value}`);
    } else if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
    else if (out.file === undefined) out.file = arg;
    else throw new Error(`unexpected argument ${arg}`);
  }
  if (out.file === undefined) throw new Error('name the measurements CSV');
  if (out.factorVersion === undefined) throw new Error('--factor-version is required');
  if (!/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(out.factorVersion) || out.factorVersion === '0') {
    throw new Error(`--factor-version ${out.factorVersion} is not usable: letters, digits, ".", "_" and "-", and not 0 (0 means no fitted factor)`);
  }
  return out;
}

/** Everything the command prints for one file's text. */
export function run(text, args) {
  const fits = fitFactors(parseMeasurements(text), args);
  if (args.json) {
    const { statistic, resamples, seed, minSamples, minGroups } = { ...DEFAULTS, ...args };
    return `${JSON.stringify({ factorVersion: args.factorVersion, statistic, resamples, seed, minSamples, minGroups, agents: fits }, null, 2)}\n`;
  }
  const fitted = fits.filter((f) => f.fitted).length;
  return (
    `${renderTable(fits)}\n` +
    (fitted === 0
      ? 'No agent has enough measurements for a factor: nothing to paste.\n'
      : `Paste over TOKEN_FACTOR_VERSION and AGENT_TOKEN_FACTORS in packages/core/src/token-calibration.ts:\n\n${renderConstants(fits, args.factorVersion, args)}`)
  );
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`fit-token-factors: ${err.message}`);
    console.error('usage: node scripts/fit-token-factors.mjs <measurements.csv> --factor-version <version> [--statistic median|ratio-of-sums] [--resamples n] [--seed n] [--min-samples n] [--min-groups n] [--json]');
    process.exit(2);
  }
  try {
    process.stdout.write(run(fs.readFileSync(args.file, 'utf8'), args));
  } catch (err) {
    console.error(`fit-token-factors: ${args.file}: ${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
