// #625: the fitting script, on made-up measurements only. The measurements behind the bundled factors are not in the repository.

import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_IDS } from '../packages/core/src/load-model.ts';
import { tokenFactorTableProblems } from '../packages/core/src/token-calibration.ts';
import { fitAgent, fitFactors, mulberry32, parseArgs, parseMeasurements, quantile, renderConstants, run } from './fit-token-factors.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fit-token-factors.mjs');

/** Made-up rows: `count` per agent, measured = predicted × ratio, the ratio cycling through `ratios`. */
function synthetic(agent, count, ratios, group) {
  return Array.from({ length: count }, (_, i) => {
    const predicted = 1000 + 100 * i;
    return { agent, predicted, measured: predicted * ratios[i % ratios.length], ...(group ? { group: group(i) } : {}) };
  });
}
const csv = (rows) =>
  ['agent,predicted_tokens,measured_tokens' + (rows[0].group ? ',group' : ''), ...rows.map((r) => [r.agent, r.predicted, r.measured, ...(r.group ? [r.group] : [])].join(','))].join('\n') + '\n';

const temp = [];
afterEach(() => {
  for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function file(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-fit-token-factors-'));
  temp.push(dir);
  const p = path.join(dir, 'measurements.csv');
  fs.writeFileSync(p, text);
  return p;
}

describe('parseMeasurements', () => {
  it('reads the three columns in any order, and skips other columns, blank lines and comments', () => {
    const text = '\uFEFF# made up\r\nrepo, measured_tokens ,agent,"predicted_tokens"\r\n\r\nacme,1500,claude-code,1000\r\nacme, 300.5 ,codex,"400"\r\n';
    expect(parseMeasurements(text)).toEqual([
      { agent: 'claude-code', predicted: 1000, measured: 1500, line: 4 },
      { agent: 'codex', predicted: 400, measured: 300.5, line: 5 },
    ]);
  });

  it('reads an optional group column', () => {
    expect(parseMeasurements('agent,predicted_tokens,measured_tokens,group\ncodex,10,20,repo-a\n')[0].group).toBe('repo-a');
  });

  it('refuses a file it cannot read in full, naming the line', () => {
    const bad = (text) => {
      try {
        parseMeasurements(text);
      } catch (err) {
        return err.message;
      }
      return 'no error';
    };
    expect(bad('')).toBe('the file has no header line');
    expect(bad('agent,predicted_tokens\n')).toBe('line 1: the header has no measured_tokens column');
    expect(bad('agent,agent,predicted_tokens,measured_tokens\n')).toBe('line 1: the header names agent twice');
    expect(bad('agent,predicted_tokens,measured_tokens\n')).toBe('the file has no measurement rows');
    expect(bad('agent,predicted_tokens,measured_tokens\ncodex,10\n')).toBe('line 2: 2 cells, the header has 3');
    expect(bad('agent,predicted_tokens,measured_tokens\nClaude Code,10,20\n')).toBe('line 2: agent "Claude Code" is not an agent id');
    expect(bad('agent,predicted_tokens,measured_tokens\ncodex,0,20\n')).toBe('line 2: predicted_tokens "0" is not a positive number');
    expect(bad('agent,predicted_tokens,measured_tokens\ncodex,10,-5\n')).toBe('line 2: measured_tokens "-5" is not a positive number');
    expect(bad('agent,predicted_tokens,measured_tokens\ncodex,10,1e3\n')).toBe('line 2: measured_tokens "1e3" is not a positive number');
    expect(bad('agent,predicted_tokens,measured_tokens,group\ncodex,10,20,\n')).toBe('line 2: group is empty');
  });
});

describe('quantile and mulberry32', () => {
  it('interpolates between neighbours', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4, 5], 0.25)).toBe(2);
    expect(quantile([7], 0.975)).toBe(7);
  });

  it('gives the same numbers for the same seed, between 0 and 1', () => {
    const a = mulberry32(625);
    const b = mulberry32(625);
    const first = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(first);
    expect(first.every((n) => n >= 0 && n < 1)).toBe(true);
    expect(mulberry32(626)()).not.toBe(first[0]);
  });
});

describe('fitFactors', () => {
  it('recovers a ratio every row shares, with an interval that is that one number', () => {
    const [fit] = fitFactors(synthetic('claude-code', 12, [1.5]), { resamples: 200 });
    expect(fit).toEqual({ agent: 'claude-code', samples: 12, factor: 1.5, ci95: [1.5, 1.5], iqr: [1.5, 1.5], fitted: true });
  });

  it('fits the median by default and the ratio of sums on request', () => {
    // Ratios 1, 1, 1, 4: the median is 1; the totals lean toward the large row.
    const rows = synthetic('codex', 12, [1, 1, 1, 4]);
    const [median] = fitFactors(rows, { resamples: 500 });
    const [sums] = fitFactors(rows, { resamples: 500, statistic: 'ratio-of-sums' });
    expect(median.factor).toBe(1);
    expect(median.iqr).toEqual([1, 1.75]);
    expect(sums.factor).toBeGreaterThan(1.7);
    expect(sums.factor).toBeLessThan(1.9);
    for (const fit of [median, sums]) {
      expect(fit.ci95[0]).toBeLessThanOrEqual(fit.factor);
      expect(fit.ci95[1]).toBeGreaterThanOrEqual(fit.factor);
    }
    expect(sums.ci95[1]).toBeGreaterThan(sums.ci95[0]);
  });

  it('prints the same fit for the same rows and seed, and a different interval for another seed', () => {
    const rows = [...synthetic('claude-code', 30, [1.4, 1.5, 1.6, 1.7]), ...synthetic('codex', 30, [0.4, 0.7, 0.9, 1.1])];
    const once = fitFactors(rows, { resamples: 1000, statistic: 'ratio-of-sums' });
    expect(fitFactors(rows, { resamples: 1000, statistic: 'ratio-of-sums' })).toEqual(once);
    expect(fitFactors(rows, { resamples: 1000, statistic: 'ratio-of-sums', seed: 1 })).not.toEqual(once);
    // An agent's interval does not depend on which other agents are in the file.
    expect(fitFactors(rows.filter((r) => r.agent === 'codex'), { resamples: 1000, statistic: 'ratio-of-sums' })).toEqual([once[1]]);
    expect(once.map((f) => f.agent)).toEqual(['claude-code', 'codex']);
  });

  it('gives no factor to an agent with too few measurements', () => {
    const fits = fitFactors([...synthetic('claude-code', 10, [1.5]), ...synthetic('cursor', 9, [1.1])], { resamples: 100 });
    expect(fits.map((f) => [f.agent, f.fitted])).toEqual([['claude-code', true], ['cursor', false]]);
    expect(fitFactors(synthetic('cursor', 9, [1.1]), { resamples: 100, minSamples: 9 })[0].fitted).toBe(true);
  });

  it('resamples whole groups when the rows name one', () => {
    // Two repositories with different ratios: as independent rows the interval of the median is
    // narrow, as two groups a resample is often one repository alone.
    const group = (i) => (i < 10 ? 'repo-a' : 'repo-b');
    const grouped = synthetic('codex', 20, [1], group).map((r, i) => (i < 10 ? r : { ...r, measured: r.predicted * 2 }));
    const fit = fitAgent('codex', grouped, { resamples: 500 });
    expect(fit.groups).toBe(2);
    expect(fit.ci95).toEqual([1, 2]);
    // One group is not enough to resample.
    expect(fitFactors(synthetic('codex', 20, [1], () => 'repo-a'), { resamples: 50 })[0].fitted).toBe(false);
  });

  it('gives no factor to grouped rows from fewer than 5 groups, however many rows there are', () => {
    // 29 rows from one repository and 1 from another: 30 measurements, but the evidence of 2 repositories.
    const lopsided = synthetic('claude-code', 30, [1.5], (i) => (i < 29 ? 'repo-a' : 'repo-b'));
    const [fit] = fitFactors(lopsided, { resamples: 200 });
    expect(fit).toMatchObject({ samples: 30, groups: 2, factor: 1.5, fitted: false, reason: 'fewer than 5 groups' });
    expect(run(csv(lopsided), { factorVersion: '2099-01', resamples: 200 })).toContain('No agent has enough measurements for a factor: nothing to paste.');

    const five = synthetic('claude-code', 30, [1.5], (i) => `repo-${i % 5}`);
    expect(fitFactors(five, { resamples: 200 })[0]).toMatchObject({ groups: 5, fitted: true });
    expect(fitFactors(five, { resamples: 200 })[0]).not.toHaveProperty('reason');
    expect(fitFactors(five, { resamples: 200, minGroups: 6 })[0]).toMatchObject({ fitted: false, reason: 'fewer than 6 groups' });
    // Too few rows is named first.
    expect(fitFactors(five.slice(0, 4), { resamples: 200 })[0]).toMatchObject({ groups: 4, fitted: false, reason: 'fewer than 10 measurements' });
    // Rows without a group column are not held to a group count.
    expect(fitFactors(synthetic('claude-code', 30, [1.5]), { resamples: 200 })[0]).toMatchObject({ fitted: true });
  });

  it("takes the middle half across groups, from each group's median", () => {
    // repo-a has 20 rows at ratio 1; four more repositories have one row each, at 2, 3, 4 and 5.
    const rows = [
      ...synthetic('codex', 20, [1], () => 'repo-a'),
      ...[2, 3, 4, 5].map((ratio, i) => ({ agent: 'codex', predicted: 1000, measured: 1000 * ratio, group: `repo-${'bcde'[i]}` })),
    ];
    // The medians by repository are 1, 2, 3, 4 and 5.
    expect(fitAgent('codex', rows, { resamples: 200 }).iqr).toEqual([2, 4]);
    // By rows the middle half is repo-a alone: 20 of the 24 rows are its.
    expect(fitAgent('codex', rows.map(({ group, ...row }) => row), { resamples: 200 }).iqr).toEqual([1, 1]);
  });

  it("fits a grouped factor as the median of each group's median, so a group with many rows weighs as one", () => {
    // The same rows: repo-a has 20 of the 24, at ratio 1; the other repositories are at 2, 3, 4 and 5.
    const rows = [
      ...synthetic('codex', 20, [1], () => 'repo-a'),
      ...[2, 3, 4, 5].map((ratio, i) => ({ agent: 'codex', predicted: 1000, measured: 1000 * ratio, group: `repo-${'bcde'[i]}` })),
    ];
    const [grouped] = fitFactors(rows, { resamples: 2000 });
    // The median of the rows is 1, repo-a's ratio. The median of the repositories' medians is 3.
    expect(grouped).toMatchObject({ samples: 24, groups: 5, factor: 3, fitted: true });
    expect(fitFactors(rows.map(({ group, ...row }) => row), { resamples: 200 })[0].factor).toBe(1);
    // The interval is of that same statistic over resampled groups: it holds the factor, and it is
    // not the single point a row median of 24 rows, 20 of them alike, would nearly always give.
    expect(grouped.ci95[0]).toBeLessThanOrEqual(3);
    expect(grouped.ci95[1]).toBeGreaterThanOrEqual(3);
    expect(grouped.ci95[1]).toBeGreaterThan(grouped.ci95[0]);
    // Several near-identical rows per repository (one per model tier, say) change nothing.
    const tiers = rows.filter((row) => row.group !== 'repo-a').flatMap((row) => [row, row, row]);
    const [tripled] = fitFactors([...rows.filter((row) => row.group === 'repo-a'), ...tiers], { resamples: 2000 });
    expect(tripled).toMatchObject({ samples: 32, groups: 5, factor: 3, ci95: grouped.ci95, iqr: grouped.iqr });
    // The ratio of sums is a total by definition: it stays pooled over the rows.
    const [sums] = fitFactors(rows, { resamples: 200, statistic: 'ratio-of-sums' });
    expect(sums.factor).toBeLessThan(1.3);
  });

  it('names the grouped statistic in the block it prints', () => {
    const fits = fitFactors(synthetic('claude-code', 30, [1.4, 1.5, 1.6], (i) => `repo-${i % 6}`), { resamples: 300 });
    expect(renderConstants(fits, '2099-01', { resamples: 300 })).toContain(
      "// Fitted by scripts/fit-token-factors.mjs: median across groups of each group's median of measured ÷ predicted, 300 bootstrap resamples, seed 625.\n",
    );
  });

  it('refuses options it cannot use', () => {
    const rows = synthetic('codex', 12, [1]);
    expect(() => fitFactors(rows, { statistic: 'mean' })).toThrow('unknown statistic mean: one of median, ratio-of-sums');
    expect(() => fitFactors(rows, { resamples: 0 })).toThrow('resamples must be a positive whole number');
    expect(() => fitFactors(rows, { seed: -1 })).toThrow('seed must be a whole number, 0 or above');
    expect(() => fitFactors(rows, { minGroups: 0 })).toThrow('minGroups must be a positive whole number');
  });
});

describe('renderConstants', () => {
  it('prints a block that is a sound factor table for the agents PromptCI knows', () => {
    const fits = fitFactors([...synthetic('claude-code', 30, [1.4, 1.5, 1.6]), ...synthetic('codex', 30, [0.5, 0.7, 0.9]), ...synthetic('cursor', 3, [1])], { resamples: 500 });
    const block = renderConstants(fits, '2099-01', { resamples: 500 });
    expect(block).toContain('// Fitted by scripts/fit-token-factors.mjs: median of measured ÷ predicted, 500 bootstrap resamples, seed 625.\n');
    expect(block).toContain("export const TOKEN_FACTOR_VERSION: string = '2099-01';\n");
    expect(block).toContain('export const AGENT_TOKEN_FACTORS: Readonly<Partial<Record<AgentId, FittedTokenFactor>>> = {\n');
    // Too few measurements: reported in the table, left out of the constants.
    expect(block).not.toContain('cursor');

    // Read the object literal back and check it the way the test of the bundled table does.
    const literal = block.slice(block.indexOf('= {') + 2, block.lastIndexOf('}') + 1);
    const factors = new Function(`return (${literal});`)();
    expect(Object.keys(factors)).toEqual(['claude-code', 'codex']);
    for (const agent of Object.keys(factors)) expect(AGENT_IDS).toContain(agent);
    expect(factors['claude-code']).toEqual({ factor: 1.5, ci95: fits[0].ci95, iqr: fits[0].iqr, samples: 30 });
    expect(tokenFactorTableProblems({ version: '2099-01', factors })).toEqual([]);
  });

  it('prints the group count of a grouped fit, and the table check holds a pasted block to 5 groups', () => {
    const read = (block) => new Function(`return (${block.slice(block.indexOf('= {') + 2, block.lastIndexOf('}') + 1)});`)();
    const fits = fitFactors(synthetic('claude-code', 30, [1.4, 1.5, 1.6], (i) => `repo-${i % 6}`), { resamples: 300 });
    const block = renderConstants(fits, '2099-01', { resamples: 300 });
    expect(block).toContain('samples: 30, groups: 6 },\n');
    expect(read(block)['claude-code']).toEqual({ factor: fits[0].factor, ci95: fits[0].ci95, iqr: fits[0].iqr, samples: 30, groups: 6 });
    expect(tokenFactorTableProblems({ version: '2099-01', factors: read(block) })).toEqual([]);

    // A fit run with a lower --min-groups prints a block the table check refuses.
    const lopsided = fitFactors(synthetic('claude-code', 30, [1.5], (i) => (i < 29 ? 'repo-a' : 'repo-b')), { resamples: 100, minGroups: 2 });
    expect(lopsided[0].fitted).toBe(true);
    expect(tokenFactorTableProblems({ version: '2099-01', factors: read(renderConstants(lopsided, '2099-01')) })).toEqual([
      'claude-code: groups must be a whole number from 5 to its samples (30)',
    ]);
  });
});

describe('the command', () => {
  it('needs a file and a usable version', () => {
    expect(() => parseArgs([])).toThrow('name the measurements CSV');
    expect(() => parseArgs(['m.csv'])).toThrow('--factor-version is required');
    expect(() => parseArgs(['m.csv', '--factor-version', '0'])).toThrow('not usable');
    expect(() => parseArgs(['m.csv', '--factor-version', 'two words'])).toThrow('not usable');
    expect(() => parseArgs(['m.csv', '--factor-version', '1', '--resamples', 'many'])).toThrow('--resamples needs a whole number, got many');
    expect(() => parseArgs(['m.csv', '--factor-version', '1', '--verbose'])).toThrow('unknown option --verbose');
    expect(parseArgs(['m.csv', '--factor-version', '2099-01', '--statistic', 'ratio-of-sums', '--seed', '7', '--min-samples', '5', '--min-groups', '8', '--json'])).toEqual({
      file: 'm.csv', factorVersion: '2099-01', statistic: 'ratio-of-sums', seed: 7, minSamples: 5, minGroups: 8, json: true,
    });
  });

  it('prints the table and the block, the same on every run', () => {
    const p = file(csv([...synthetic('claude-code', 30, [1.4, 1.5, 1.6]), ...synthetic('cursor', 3, [1])]));
    const args = [SCRIPT, p, '--factor-version', '2099-01', '--resamples', '500'];
    const out = execFileSync(process.execPath, args, { encoding: 'utf8' });
    expect(out).toBe(run(fs.readFileSync(p, 'utf8'), parseArgs(args.slice(1))));
    expect(execFileSync(process.execPath, args, { encoding: 'utf8' })).toBe(out);
    expect(out).toMatch(/^agent +samples +factor +95% interval +middle half +in constants\n/);
    expect(out).toMatch(/\ncursor +3 +1 +1 to 1 +1 to 1 +no: fewer than 10 measurements\n/);
    expect(out).toContain('Paste over TOKEN_FACTOR_VERSION and AGENT_TOKEN_FACTORS in packages/core/src/token-calibration.ts:');
    expect(out).toContain("  'claude-code': { factor: 1.5, ");
  });

  it('prints JSON on request, and says so when nothing can be fitted', () => {
    const p = file(csv(synthetic('cursor', 3, [1])));
    const json = JSON.parse(execFileSync(process.execPath, [SCRIPT, p, '--factor-version', '2099-01', '--resamples', '50', '--json'], { encoding: 'utf8' }));
    expect(json).toEqual({
      factorVersion: '2099-01', statistic: 'median', resamples: 50, seed: 625, minSamples: 10, minGroups: 5,
      agents: [{ agent: 'cursor', samples: 3, factor: 1, ci95: [1, 1], iqr: [1, 1], fitted: false, reason: 'fewer than 10 measurements' }],
    });
    const text = execFileSync(process.execPath, [SCRIPT, p, '--factor-version', '2099-01', '--resamples', '50'], { encoding: 'utf8' });
    expect(text).toContain('No agent has enough measurements for a factor: nothing to paste.');
  });

  it('says in the table when a grouped agent has too few groups', () => {
    const p = file(csv(synthetic('codex', 30, [1.5], (i) => (i < 29 ? 'repo-a' : 'repo-b'))));
    const out = execFileSync(process.execPath, [SCRIPT, p, '--factor-version', '2099-01', '--resamples', '50'], { encoding: 'utf8' });
    expect(out).toMatch(/\ncodex +30 in 2 groups +1\.5 +1\.5 to 1\.5 +1\.5 to 1\.5 +no: fewer than 5 groups\n/);
    expect(out).not.toContain('AGENT_TOKEN_FACTORS');
  });

  it('exits 2 on a bad command line and 1 on a file it cannot read', () => {
    const usage = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
    expect(usage.status).toBe(2);
    expect(usage.stderr).toContain('fit-token-factors: name the measurements CSV');
    expect(usage.stdout).toBe('');
    const p = file('agent,predicted_tokens,measured_tokens\ncodex,10,zero\n');
    const bad = spawnSync(process.execPath, [SCRIPT, p, '--factor-version', '2099-01'], { encoding: 'utf8' });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('line 2: measured_tokens "zero" is not a positive number');
    expect(bad.stdout).toBe('');
  });
});
