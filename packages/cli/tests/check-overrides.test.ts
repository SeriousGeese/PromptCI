/**
 * #460: the `checks` config key end to end through the CLI: loading and
 * rejecting it, `--fail-on` seeing overridden severities, the report files, and
 * `promptci doctor --checks`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULE_REGISTRY, resolveChecks } from '@promptci/core';
import { loadConfig } from '../src/config.js';
import { runScan } from '../src/commands/scan.js';
import { runScore } from '../src/commands/score.js';
import { formatDoctorChecks, runDoctorChecks } from '../src/commands/doctor-checks.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

let tmpDir: string;
let stdout: string;
let stderr: string;

/** A private copy of a fixture, so a scan's report files never land in examples/. */
async function copyFixture(name: string): Promise<string> {
  const dest = path.join(tmpDir, name);
  await fs.cp(path.join(EXAMPLES, name), dest, { recursive: true });
  return dest;
}

async function writeConfig(dir: string, config: unknown): Promise<void> {
  await fs.mkdir(path.join(dir, '.promptci'), { recursive: true });
  await fs.writeFile(path.join(dir, '.promptci', 'config.json'), JSON.stringify(config), 'utf-8');
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort();
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-check-overrides-'));
  stdout = '';
  stderr = '';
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
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('loadConfig: checks', () => {
  it('loads "off" and severity settings keyed by registry id', async () => {
    const checks = { vague: 'off', 'dead-ref': { severity: 'high' }, 'missing-context': { severity: 'info' } };
    await writeConfig(tmpDir, { checks });
    expect((await loadConfig(tmpDir)).checks).toEqual(checks);
  });

  it('leaves checks unset when the key is absent', async () => {
    await writeConfig(tmpDir, { actionPinning: true });
    expect('checks' in (await loadConfig(tmpDir))).toBe(false);
  });

  it.each([
    ['a typo in a check id', { 'dead-refs': 'off' }, '.promptci/config.json: checks has an unknown check id "dead-refs" (did you mean "dead-ref"?)'],
    ['a finding id', { 'dead-ref-482cc449fd44': 'off' }, 'unknown check id "dead-ref-482cc449fd44": that is a finding id, and its check id is "dead-ref"'],
    ['a bad setting', { vague: true }, '.promptci/config.json: checks["vague"] must be "off", { "severity"'],
    ['a bad severity', { vague: { severity: 'low' } }, '.promptci/config.json: checks["vague"].severity must be one of: info, warning, high, critical'],
    ['a non-object', [], '.promptci/config.json: checks must be an object keyed by check id'],
  ])('rejects %s with an error naming it', async (_label, checks, message) => {
    await writeConfig(tmpDir, { checks });
    await expect(loadConfig(tmpDir)).rejects.toThrow(message);
  });

  it('the fixture configs load', async () => {
    expect((await loadConfig(path.join(EXAMPLES, 'fixture-check-overrides'))).checks).toEqual({
      'missing-context': 'off',
      vague: 'off',
      'dead-ref': { severity: 'high' },
      'security-pack': { severity: 'warning' },
    });
    expect(await loadConfig(path.join(EXAMPLES, 'fixture-check-overrides-clean'))).toEqual({});
  });
});

describe('promptci scan with checks', () => {
  it('fails with the error naming a mistyped check id, before scanning', async () => {
    const repo = await copyFixture('fixture-check-overrides-clean');
    await writeConfig(repo, { checks: { vauge: 'off' } });
    await expect(runScan({ scanPath: repo })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain('Error: .promptci/config.json: checks has an unknown check id "vauge" (did you mean "vague"?)');
    expect(await listFiles(path.join(repo, '.promptci'))).toEqual([path.join(repo, '.promptci', 'config.json')]);
  });

  it('--fail-on sees the overridden severity', async () => {
    // Without overrides nothing is at `high`, so the gate passes.
    const clean = await copyFixture('fixture-check-overrides-clean');
    await expect(runScan({ scanPath: clean, failOn: 'high' })).resolves.toBeUndefined();

    // The override raises dead-ref to high: the same repository now fails the same gate.
    const repo = await copyFixture('fixture-check-overrides');
    await expect(runScan({ scanPath: repo, failOn: 'high' })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain('1 issue(s) at or above the "high" threshold');
  });

  it('--fail-on does not see a check that is off', async () => {
    const repo = await copyFixture('fixture-check-overrides-clean');
    // The dead reference is reported only when its opt-in check is asked for (and, as a
    // cross-reference hint, listed): then it trips the gate.
    await expect(runScan({ scanPath: repo, failOn: 'warning', crossReferenceHints: true })).resolves.toBeUndefined();
    await writeConfig(repo, { checks: { 'dead-ref': { severity: 'warning' } } });
    await expect(runScan({ scanPath: repo, failOn: 'warning', crossReferenceHints: true })).rejects.toThrow('process.exit(1)');
    await writeConfig(repo, { checks: { 'dead-ref': 'off' } });
    await expect(runScan({ scanPath: repo, failOn: 'warning', crossReferenceHints: true })).resolves.toBeUndefined();
  });

  it('lowering a severity lets a gate pass', async () => {
    const repo = await copyFixture('fixture-check-overrides-clean');
    await writeConfig(repo, { checks: { 'dead-ref': { severity: 'info' } } });
    await expect(runScan({ scanPath: repo, failOn: 'warning' })).resolves.toBeUndefined();
  });

  it('writes the setup to the JSON, Markdown and SARIF reports', async () => {
    const repo = await copyFixture('fixture-check-overrides');
    await runScan({ scanPath: repo, format: 'sarif', cliVersion: '0.0.0' });
    const json = JSON.parse(await fs.readFile(path.join(repo, '.promptci', 'report.json'), 'utf-8'));
    expect(json.checks).toEqual({
      detectedAgents: ['claude-code', 'codex'],
      applicable: expect.any(Number),
      disabled: ['missing-context', 'vague'],
      overridden: [
        { id: 'dead-ref', severity: 'high', defaultSeverity: 'warning' },
        { id: 'security-pack', severity: 'warning', defaultSeverity: 'varies' },
      ],
    });
    expect(json.issues.some((i: { id: string }) => /^(missing-context|vague)-/.test(i.id))).toBe(false);
    const md = await fs.readFile(path.join(repo, '.promptci', 'latest.md'), 'utf-8');
    expect(md).toContain('## Check configuration');
    expect(md).toContain('- `vague`: off');
    const sarif = JSON.parse(await fs.readFile(path.join(repo, '.promptci', 'report.sarif'), 'utf-8'));
    expect(sarif.runs[0].properties.checks).toEqual(json.checks);
  });

  it('the clean twin lists nothing disabled or overridden, and its Markdown has no section', async () => {
    const repo = await copyFixture('fixture-check-overrides-clean');
    await runScan({ scanPath: repo });
    const json = JSON.parse(await fs.readFile(path.join(repo, '.promptci', 'report.json'), 'utf-8'));
    expect(json.checks).toMatchObject({ disabled: [], overridden: [] });
    expect(await fs.readFile(path.join(repo, '.promptci', 'latest.md'), 'utf-8')).not.toContain('Check configuration');
  });

  it('score agrees with scan about an overridden repository', async () => {
    const repo = await copyFixture('fixture-check-overrides');
    await runScan({ scanPath: repo, json: true });
    const scanned = JSON.parse(stdout).healthScore as number;
    stdout = '';
    await runScore({ scanPath: repo });
    expect(stdout).toContain(`${scanned}/100`);
  });
});

describe('promptci doctor --checks', () => {
  it('prints the detected agents, the checks that apply and the overrides in effect', async () => {
    const repo = await copyFixture('fixture-check-overrides');
    await runDoctorChecks({ scanPath: repo });
    expect(stdout).toContain('Detected agents: Claude Code, Codex');
    expect(stdout).toMatch(/Checks that apply: \d+ of \d+/);
    expect(stdout).toMatch(/Overrides in effect \(\.promptci\/config\.json\):\n {2}missing-context +off\n {2}vague +off\n {2}dead-ref +severity high \(default: warning\)\n {2}security-pack +severity warning \(default: varies by finding\)\n/);
    // A grouped id says what it covers, where it is listed.
    expect(stdout).toContain('one id for 7 checks, configured together:');
    expect(stdout).toContain('one id for 4 checks, configured together:');
    expect(stdout).toMatch(/\n {2}action-pin +off by default/);
    expect(stdout).toMatch(/Not applicable here, the agent was not detected \(\d+\):/);
  });

  it('agrees with the scan report on the applicable count', async () => {
    const repo = await copyFixture('fixture-check-overrides');
    await runScan({ scanPath: repo, json: true });
    const applicable = JSON.parse(stdout).checks.applicable as number;
    stdout = '';
    await runDoctorChecks({ scanPath: repo });
    expect(stdout).toContain(`Checks that apply: ${applicable} of ${RULE_REGISTRY.length}`);
    expect(stdout).toContain(`Checks that apply (${applicable}):`);
  });

  it('writes nothing', async () => {
    const repo = await copyFixture('fixture-check-overrides');
    const before = await listFiles(repo);
    await runDoctorChecks({ scanPath: repo });
    expect(await listFiles(repo)).toEqual(before);
  });

  it('says so when nothing is overridden', async () => {
    const repo = await copyFixture('fixture-check-overrides-clean');
    await runDoctorChecks({ scanPath: repo });
    expect(stdout).toContain('Overrides in effect (.promptci/config.json):\n  none\n');
  });

  it('shows the older keys as what they do', async () => {
    const repo = await copyFixture('fixture-check-overrides-clean');
    await writeConfig(repo, { actionPinning: true, vagueGuidanceSeverity: 'warning' });
    await runDoctorChecks({ scanPath: repo });
    expect(stdout).toMatch(/\n {2}vague +severity warning, scored \(from vagueGuidanceSeverity\)\n/);
    expect(stdout).toMatch(/\n {2}action-pin +on \(from actionPinning: true\)\n/);
    expect(stdout).toMatch(/\n {2}vague +warning \(default: info\), scored: /);
  });

  it('fails on a bad config with the error naming the key', async () => {
    const repo = await copyFixture('fixture-check-overrides-clean');
    await writeConfig(repo, { checks: { nope: 'off' } });
    await expect(runDoctorChecks({ scanPath: repo })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain('checks has an unknown check id "nope"');
  });

  it('lists every registry entry exactly once', () => {
    const resolved = resolveChecks({ agents: ['claude-code'], checks: { vague: 'off' } });
    const text = formatDoctorChecks(resolved, ['claude-code'], { checks: { vague: 'off' } });
    for (const rule of RULE_REGISTRY) {
      const rows = text.split('\n').filter((line) => line.startsWith(`  ${rule.id} `) || line === `  ${rule.id}`);
      // Once in its section, plus once under "Overrides in effect" for the one that is off.
      expect(rows.length, rule.id).toBe(rule.id === 'vague' ? 2 : 1);
    }
  });
});
