/**
 * #493 through the CLI: every scan is given a scan date (`PROMPTCI_AS_OF`, or
 * today's UTC date), so an inline `promptci-ignore` with `until=` is judged
 * without any `checks` configuration, and the summary says what the end dates did.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { AS_OF_ENV } from '../src/lib/as-of.js';
import { runScan } from '../src/commands/scan.js';
import { explainCheck } from '../src/commands/explain.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const OVERRIDE = 'instruction-hidden-text-instruction-override';
const UNDATED_NOTE =
  '  Note: promptci-ignore at AGENTS.md:21 has no end date, so 1 security finding it covers is reported: to hide it, add until=YYYY-MM-DD, ' +
  'at most 90 days ahead (required since 0.6.0)';

/** Give the fixture's undated security ignore an end date, as its note asks. */
async function dateTheUndatedIgnore(repo: string): Promise<void> {
  const file = path.join(repo, 'AGENTS.md');
  const text = await fs.readFile(file, 'utf-8');
  const dated = text.replace('promptci-ignore: security\n', 'promptci-ignore: security until=2027-03-01\n');
  expect(dated).not.toBe(text);
  await fs.writeFile(file, dated, 'utf-8');
}

let tmpDir: string;
let stdout: string;
let savedAsOf: string | undefined;

async function copyFixture(name: string): Promise<string> {
  const dest = path.join(tmpDir, name);
  await fs.cp(path.join(EXAMPLES, name), dest, { recursive: true });
  return dest;
}

const readJson = async (file: string) => JSON.parse(await fs.readFile(file, 'utf-8'));
const reportOf = (repo: string) => readJson(path.join(repo, '.promptci', 'report.json'));
const idsOf = (issues: Array<{ id: string }> | undefined) => (issues ?? []).map((issue) => issue.id);

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-ignore-until-'));
  stdout = '';
  savedAsOf = process.env[AS_OF_ENV];
  delete process.env[AS_OF_ENV];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation((...args) => {
    stdout += args.join(' ') + '\n';
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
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

describe('promptci scan with dated inline ignores', () => {
  it('an undated security ignore hides nothing: the finding is reported, the gate fails and the summary names the fix', async () => {
    process.env[AS_OF_ENV] = '2027-01-15';
    const repo = await copyFixture('fixture-ignore-until');
    // No config file: the scan date does not depend on a deferral being configured.
    expect(await loadConfig(repo)).toEqual({});
    await expect(runScan({ scanPath: repo, failOn: 'warning' })).rejects.toThrow('process.exit(1)');
    expect(stdout).toContain('  Suppressed: 2 (see report for details)');
    expect(stdout).toContain(UNDATED_NOTE);
    expect(stdout.match(/ {2}Note: /g)).toHaveLength(1);
    const report = await reportOf(repo);
    expect(report.ignores).toMatchObject({ asOf: '2027-01-15', dated: [{ line: 14, daysLeft: 45 }, { line: 28, daysLeft: 45 }], undatedSecurity: [{ line: 21 }] });
    // No deferral is configured, so the checks block records no scan date.
    expect(report.checks).not.toHaveProperty('asOf');
  });

  it('with an end date on every security ignore the gate passes while the dates hold', async () => {
    process.env[AS_OF_ENV] = '2027-01-15';
    const repo = await copyFixture('fixture-ignore-until');
    await dateTheUndatedIgnore(repo);
    await expect(runScan({ scanPath: repo, failOn: 'warning' })).resolves.toBeUndefined();
    expect(stdout).toContain('  Suppressed: 3 (see report for details)');
    expect(stdout).not.toContain('Note: ');
  });

  it('in the last 14 days the summary says how many days remain', async () => {
    process.env[AS_OF_ENV] = '2027-02-23';
    const repo = await copyFixture('fixture-ignore-until');
    await dateTheUndatedIgnore(repo);
    await runScan({ scanPath: repo, failOn: 'warning' });
    expect(stdout).toContain('  Note: promptci-ignore at AGENTS.md:14 ends on 2027-03-01 (6 days left)');
  });

  it('after until the security finding is reported, the gate fails and the summary notes the lapse', async () => {
    process.env[AS_OF_ENV] = '2027-03-02';
    const repo = await copyFixture('fixture-ignore-until');
    await expect(runScan({ scanPath: repo, failOn: 'warning' })).rejects.toThrow('process.exit(1)');
    expect(stdout).toContain('  Note: promptci-ignore at AGENTS.md:14 lapsed on 2027-03-01: 1 finding it covered is reported');
    expect(stdout).toContain(UNDATED_NOTE);
    const report = await reportOf(repo);
    expect(idsOf(report.issues).filter((id) => id.startsWith(OVERRIDE))).toHaveLength(1);
    const md = await fs.readFile(path.join(repo, '.promptci', 'latest.md'), 'utf-8');
    expect(md).toContain('## Ignore end dates');
    expect(md).toContain('> **Note:** promptci-ignore at AGENTS.md:14 lapsed on 2027-03-01');
  });

  it('a date more than 90 days ahead hides nothing, and the summary says why', async () => {
    process.env[AS_OF_ENV] = '2026-11-01';
    const repo = await copyFixture('fixture-ignore-until');
    await expect(runScan({ scanPath: repo, failOn: 'warning' })).rejects.toThrow('process.exit(1)');
    expect(stdout).toContain(
      '  Note: promptci-ignore at AGENTS.md:14 has until=2027-03-01, 120 days after the scan date 2026-11-01: an ignore can run at most 90 days, so 1 finding it covered is reported',
    );
  });

  it("uses today's UTC date when PROMPTCI_AS_OF is not set", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-28T23:30:00-05:00') }); // 2027-03-01 in UTC
    const repo = await copyFixture('fixture-ignore-until');
    await runScan({ scanPath: repo });
    vi.useRealTimers();
    expect((await reportOf(repo)).ignores).toMatchObject({ asOf: '2027-03-01', dated: [{ daysLeft: 0 }, { daysLeft: 0 }] });
    expect(stdout).toContain('  Note: promptci-ignore at AGENTS.md:14 ends on 2027-03-01 (ends today)');
  });

  it('a malformed date is an invalid annotation: the finding is reported with the reason', async () => {
    const repo = await copyFixture('fixture-ignore-until');
    const file = path.join(repo, 'AGENTS.md');
    await fs.writeFile(file, (await fs.readFile(file, 'utf-8')).replace('security until=2027-03-01', 'security until=2027-02-30'), 'utf-8');
    process.env[AS_OF_ENV] = '2027-01-15';
    await expect(runScan({ scanPath: repo, failOn: 'high' })).rejects.toThrow('process.exit(1)');
    const report = await reportOf(repo);
    expect(idsOf(report.issues).filter((id) => id.startsWith(OVERRIDE))).toHaveLength(1);
    const invalid = report.issues.filter((issue: { id: string }) => issue.id.startsWith('suppression-invalid-'));
    expect(invalid).toHaveLength(1);
    expect(invalid[0].summary).toContain('until="2027-02-30", which is not a calendar date written YYYY-MM-DD (UTC)');
  });

  it('the same files and the same PROMPTCI_AS_OF give the same report on different days', async () => {
    process.env[AS_OF_ENV] = '2027-01-15';
    const outputs: string[] = [];
    for (const now of ['2026-12-12T09:00:00Z', '2030-05-05T09:00:00Z']) {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
      const repo = await copyFixture('fixture-ignore-until');
      await runScan({ scanPath: repo });
      vi.useRealTimers();
      outputs.push(JSON.stringify({ ...(await reportOf(repo)), generatedAt: '' }));
      await fs.rm(repo, { recursive: true, force: true });
    }
    expect(outputs[1]).toBe(outputs[0]);
  });

  it('a repository with no dated ignore gives the same report whatever the day', async () => {
    const outputs: string[] = [];
    for (const now of ['2026-12-12T09:00:00Z', '2030-05-05T09:00:00Z']) {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
      const repo = await copyFixture('fixture-ignore-until-clean');
      stdout = '';
      await runScan({ scanPath: repo, failOn: 'warning' });
      vi.useRealTimers();
      expect(stdout).not.toContain('Note:');
      const report = await reportOf(repo);
      expect(report).not.toHaveProperty('ignores');
      outputs.push(JSON.stringify({ ...report, generatedAt: '' }));
      await fs.rm(repo, { recursive: true, force: true });
    }
    expect(outputs[1]).toBe(outputs[0]);
  });

  it('rejects a malformed PROMPTCI_AS_OF', async () => {
    process.env[AS_OF_ENV] = 'tomorrow';
    const repo = await copyFixture('fixture-ignore-until-clean');
    await expect(runScan({ scanPath: repo })).rejects.toThrow('PROMPTCI_AS_OF must be a calendar date written YYYY-MM-DD (UTC), not "tomorrow"');
  });
});

describe('promptci explain', () => {
  it('shows until= in the inline ignore of a security check, and not of any other', () => {
    const security = explainCheck('inline-secret');
    expect(security.configuration.inlineSuppression).toBe(
      '<!-- promptci-ignore: finding/<finding-id> until=YYYY-MM-DD reason: Explain why this finding does not apply. -->',
    );
    expect(security.configuration.securityNote).toContain('An inline ignore needs until=YYYY-MM-DD');
    expect(explainCheck('vague').configuration.inlineSuppression).toBe(
      '<!-- promptci-ignore: finding/<finding-id> reason: Explain why this finding does not apply. -->',
    );
  });
});
