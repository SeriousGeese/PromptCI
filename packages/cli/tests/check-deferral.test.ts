/**
 * #491 through the CLI: the scan date (`PROMPTCI_AS_OF`, or today's UTC date),
 * config errors naming the key, the gate and the summary while a deferral holds
 * and after it lapses, and `promptci doctor --checks`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { AS_OF_ENV, resolveAsOf } from '../src/lib/as-of.js';
import { runScan } from '../src/commands/scan.js';
import { runDoctorChecks } from '../src/commands/doctor-checks.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const BYPASS = 'agent-permissions-claude-bypass-mode';
const LABEL = '.promptci/config.json: checks';

let tmpDir: string;
let stdout: string;
let stderr: string;
let savedAsOf: string | undefined;

async function copyFixture(name: string): Promise<string> {
  const dest = path.join(tmpDir, name);
  await fs.cp(path.join(EXAMPLES, name), dest, { recursive: true });
  return dest;
}

async function writeConfig(dir: string, config: unknown): Promise<void> {
  await fs.mkdir(path.join(dir, '.promptci'), { recursive: true });
  await fs.writeFile(path.join(dir, '.promptci', 'config.json'), JSON.stringify(config), 'utf-8');
}

const readJson = async (file: string) => JSON.parse(await fs.readFile(file, 'utf-8'));

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-check-deferral-'));
  stdout = '';
  stderr = '';
  savedAsOf = process.env[AS_OF_ENV];
  delete process.env[AS_OF_ENV];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation((...args) => {
    stdout += args.join(' ') + '\n';
  });
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    stderr += args.join(' ') + '\n';
  });
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (savedAsOf === undefined) delete process.env[AS_OF_ENV];
  else process.env[AS_OF_ENV] = savedAsOf;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('resolveAsOf', () => {
  it("is today's date in UTC, whatever the local time zone", () => {
    expect(resolveAsOf({}, () => new Date('2027-01-15T23:59:59.999Z'))).toBe('2027-01-15');
    expect(resolveAsOf({}, () => new Date('2027-01-16T00:00:00+02:00'))).toBe('2027-01-15');
    expect(resolveAsOf({ [AS_OF_ENV]: '' }, () => new Date('2027-01-15T12:00:00Z'))).toBe('2027-01-15');
  });

  it('is PROMPTCI_AS_OF when that is set, and the clock is not read', () => {
    const now = vi.fn(() => new Date());
    expect(resolveAsOf({ [AS_OF_ENV]: '2026-07-04' }, now)).toBe('2026-07-04');
    expect(now).not.toHaveBeenCalled();
  });

  it.each(['yesterday', '2027-1-5', '2027-02-30', '2027-01-15T00:00:00Z'])('rejects PROMPTCI_AS_OF=%s', (value) => {
    expect(() => resolveAsOf({ [AS_OF_ENV]: value })).toThrow(`PROMPTCI_AS_OF must be a calendar date written YYYY-MM-DD (UTC), not "${value}"`);
  });
});

describe('loadConfig: checks with a deferral', () => {
  it('loads the fixture config and records the scan date', async () => {
    process.env[AS_OF_ENV] = '2027-01-15';
    const config = await loadConfig(path.join(EXAMPLES, 'fixture-security-defer'));
    expect(config.asOf).toBe('2027-01-15');
    expect(config.checks).toEqual({ [BYPASS]: { defer: { until: '2027-03-01', reason: expect.stringContaining('sandbox image') } } });
  });

  it("uses today's UTC date when PROMPTCI_AS_OF is not set", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-10T08:00:00Z') });
    expect((await loadConfig(path.join(EXAMPLES, 'fixture-security-defer'))).asOf).toBe('2027-02-10');
  });

  it('does not set a scan date, or read the clock, when nothing is deferred', async () => {
    process.env[AS_OF_ENV] = 'not-a-date';
    await writeConfig(tmpDir, { checks: { vague: 'off' } });
    expect('asOf' in (await loadConfig(tmpDir))).toBe(false);
    expect('asOf' in (await loadConfig(path.join(EXAMPLES, 'fixture-security-defer-clean')))).toBe(false);
  });

  it('a lapsed deferral is not a config error', async () => {
    process.env[AS_OF_ENV] = '2026-12-12';
    const config = await loadConfig(path.join(EXAMPLES, 'fixture-security-defer-lapsed'));
    expect(config.checks![BYPASS]).toMatchObject({ defer: { until: '2026-06-30' } });
  });

  it.each([
    ['"off" on a security check', { 'inline-secret': 'off' }, `${LABEL}["inline-secret"] cannot be "off": "inline-secret" is a security check. To set it aside for a limited time, defer it: { "defer": { "until": "YYYY-MM-DD", "reason": "..." } }`],
    ['a lowered severity on a security check', { 'inline-secret': { severity: 'info' } }, `${LABEL}["inline-secret"].severity "info" is lower than the default "high"`],
    ['until more than 90 days after the scan date', { [BYPASS]: { defer: { until: '2027-04-16', reason: 'r' } } }, `${LABEL}["${BYPASS}"].defer.until "2027-04-16" is 91 days after the scan date 2027-01-15: a deferral can run at most 90 days.`],
    ['a malformed date', { [BYPASS]: { defer: { until: '01/03/2027', reason: 'r' } } }, `${LABEL}["${BYPASS}"].defer.until must be a calendar date written YYYY-MM-DD (UTC)`],
    ['a missing reason', { [BYPASS]: { defer: { until: '2027-03-01' } } }, `${LABEL}["${BYPASS}"].defer.reason is required`],
    ['a blank reason', { vague: { defer: { until: '2027-03-01', reason: '   ' } } }, `${LABEL}["vague"].defer.reason is required`],
    ['days in place of a date', { vague: { defer: { days: 30, reason: 'r' } } }, `${LABEL}["vague"].defer has no "days" key`],
  ])('rejects %s with an error naming the key', async (_label, checks, message) => {
    process.env[AS_OF_ENV] = '2027-01-15';
    await writeConfig(tmpDir, { checks });
    await expect(loadConfig(tmpDir)).rejects.toThrow(message);
  });

  it('rejects a malformed PROMPTCI_AS_OF when a check is deferred', async () => {
    process.env[AS_OF_ENV] = 'tomorrow';
    await expect(loadConfig(path.join(EXAMPLES, 'fixture-security-defer'))).rejects.toThrow('PROMPTCI_AS_OF must be a calendar date');
  });
});

describe('promptci scan with a deferral', () => {
  it('fails before scanning when a security check is "off", with the error naming the key', async () => {
    const repo = await copyFixture('fixture-security-defer-clean');
    await writeConfig(repo, { checks: { [BYPASS]: 'off' } });
    await expect(runScan({ scanPath: repo })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain(`Error: ${LABEL}["${BYPASS}"] cannot be "off": "${BYPASS}" is a security check.`);
    expect(stderr).toContain('defer it: { "defer": { "until": "YYYY-MM-DD", "reason": "..." } }');
  });

  it('while the deferral holds the gate passes and the finding is listed as deferred', async () => {
    // The clean twin fails the same gate on the same finding.
    const clean = await copyFixture('fixture-security-defer-clean');
    await expect(runScan({ scanPath: clean, failOn: 'warning' })).rejects.toThrow('process.exit(1)');
    const cleanScore = (await readJson(path.join(clean, '.promptci', 'report.json'))).healthScore as number;

    process.env[AS_OF_ENV] = '2027-01-15';
    stdout = '';
    const repo = await copyFixture('fixture-security-defer');
    await expect(runScan({ scanPath: repo, failOn: 'warning' })).resolves.toBeUndefined();
    expect(stdout).toContain('  Deferred: 1 finding from 1 check, not scored or gated on (see report for details)');
    expect(stdout).not.toContain('Note:');

    const report = await readJson(path.join(repo, '.promptci', 'report.json'));
    expect(report.healthScore).toBeGreaterThan(cleanScore);
    expect(report.checks).toMatchObject({
      asOf: '2027-01-15',
      deferred: [{ id: BYPASS, until: '2027-03-01', daysLeft: 45, findings: [{ severity: 'warning', filePaths: [path.join('.claude', 'settings.json')] }] }],
    });
    const md = await fs.readFile(path.join(repo, '.promptci', 'latest.md'), 'utf-8');
    expect(md).toContain('## Deferred checks (1 finding set aside)');
    expect(md).toContain(`- \`${BYPASS}\`: deferred until 2027-03-01 (45 days left). Reason: `);
  });

  it('in the last 14 days the summary says how many days remain', async () => {
    process.env[AS_OF_ENV] = '2027-02-23';
    const repo = await copyFixture('fixture-security-defer');
    await runScan({ scanPath: repo, failOn: 'warning' });
    expect(stdout).toContain(`  Note: deferral of ${BYPASS} ends on 2027-03-01 (6 days left)`);
  });

  it('after until the same config reports the finding, fails the gate and notes the lapse', async () => {
    process.env[AS_OF_ENV] = '2027-03-02';
    const repo = await copyFixture('fixture-security-defer');
    await expect(runScan({ scanPath: repo, failOn: 'warning' })).rejects.toThrow('process.exit(1)');
    expect(stdout).toContain(`  Note: deferral of ${BYPASS} lapsed on 2027-03-01: its findings are reported and gated on again`);
    expect(stdout).not.toContain('Deferred:');
    const report = await readJson(path.join(repo, '.promptci', 'report.json'));
    expect(report.issues.filter((i: { id: string }) => i.id.startsWith(BYPASS)).map((i: { severity: string }) => i.severity)).toEqual(['warning']);
    expect(report.checks.lapsed).toEqual([{ id: BYPASS, until: '2027-03-01', reason: expect.any(String) }]);
    const md = await fs.readFile(path.join(repo, '.promptci', 'latest.md'), 'utf-8');
    expect(md).toContain(`> **Note:** deferral of ${BYPASS} lapsed on 2027-03-01`);
  });

  it('the lapsed fixture fails the gate on any later date', async () => {
    process.env[AS_OF_ENV] = '2026-12-12';
    const repo = await copyFixture('fixture-security-defer-lapsed');
    await expect(runScan({ scanPath: repo, failOn: 'warning' })).rejects.toThrow('process.exit(1)');
    expect(stdout).toContain(`  Note: deferral of ${BYPASS} lapsed on 2026-06-30`);
  });

  it('the same files and the same PROMPTCI_AS_OF give the same report on different days', async () => {
    process.env[AS_OF_ENV] = '2027-01-15';
    const outputs: string[] = [];
    for (const now of ['2026-12-12T09:00:00Z', '2030-05-05T09:00:00Z']) {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
      const repo = await copyFixture('fixture-security-defer');
      await runScan({ scanPath: repo });
      vi.useRealTimers();
      const report = await readJson(path.join(repo, '.promptci', 'report.json'));
      outputs.push(JSON.stringify({ ...report, generatedAt: '' }));
      await fs.rm(repo, { recursive: true, force: true });
    }
    expect(outputs[1]).toBe(outputs[0]);
    expect(JSON.parse(outputs[0]!).checks.deferred).toHaveLength(1);
  });
});

describe('promptci doctor --checks with a deferral', () => {
  it('shows the deferral with its end date and the days left', async () => {
    process.env[AS_OF_ENV] = '2027-01-15';
    const repo = await copyFixture('fixture-security-defer');
    await runDoctorChecks({ scanPath: repo });
    expect(stdout).toContain('Scan date for deferrals: 2027-01-15 (UTC; set PROMPTCI_AS_OF to use another)');
    expect(stdout).toMatch(
      new RegExp(`Overrides in effect \\(\\.promptci/config\\.json\\):\\n {2}${BYPASS} +deferred until 2027-03-01 \\(45 days left\\): The sandbox image`),
    );
    // The check still applies: it found something, which is what was set aside.
    expect(stdout).toMatch(new RegExp(`\\n {2}${BYPASS} +warning, scored: `));
    expect(stdout).toContain('A security check cannot be "off" or lowered. Any check can be deferred for at most 90 days');
  });

  it('counts down to the last day', async () => {
    const repo = await copyFixture('fixture-security-defer');
    process.env[AS_OF_ENV] = '2027-02-28';
    await runDoctorChecks({ scanPath: repo });
    expect(stdout).toContain('deferred until 2027-03-01 (1 day left): ');
    stdout = '';
    process.env[AS_OF_ENV] = '2027-03-01';
    await runDoctorChecks({ scanPath: repo });
    expect(stdout).toContain('deferred until 2027-03-01 (ends today): ');
  });

  it('says when a deferral has lapsed', async () => {
    process.env[AS_OF_ENV] = '2026-12-12';
    const repo = await copyFixture('fixture-security-defer-lapsed');
    await runDoctorChecks({ scanPath: repo });
    expect(stdout).toMatch(new RegExp(`\\n {2}${BYPASS} +deferral lapsed on 2026-06-30, findings are reported again \\(was: `));
  });

  it('shows no scan date and no deferral when none is configured', async () => {
    const repo = await copyFixture('fixture-security-defer-clean');
    await runDoctorChecks({ scanPath: repo });
    expect(stdout).not.toContain('Scan date for deferrals');
    expect(stdout).not.toContain('deferred until');
  });

  it('fails on a deferral too far ahead with the error naming the key', async () => {
    process.env[AS_OF_ENV] = '2026-11-01';
    const repo = await copyFixture('fixture-security-defer');
    await expect(runDoctorChecks({ scanPath: repo })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain(`${LABEL}["${BYPASS}"].defer.until "2027-03-01" is 120 days after the scan date 2026-11-01`);
  });
});
