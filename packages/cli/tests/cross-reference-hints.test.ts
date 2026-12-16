/**
 * Cross-reference hints through the CLI: `promptci scan` sets them aside by
 * default and reports their count, and `--cross-reference-hints` or the
 * `crossReferenceHints` config key lists them.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { runScan } from '../src/commands/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const FIXTURE = 'fixture-evidence-policy-imported';
// The fixture also has a broken file reference: `dead-ref` is an opt-in check, so it is in neither list.
const HINTS = ['cmd-validity', 'manifest-node-version-mismatch', 'stale'];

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

type Json = { issues: { id: string }[]; hiddenHints?: { id: string; filePaths: string[] }[] };
async function readReport(dir: string): Promise<Json> {
  return JSON.parse(await fs.readFile(path.join(dir, '.promptci', 'report.json'), 'utf-8')) as Json;
}
const checksOf = (issues: { id: string }[]) => issues.map((i) => i.id.replace(/[-:][^-:]*$/, '').replace(/:.*$/, '')).sort();

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-xref-hints-'));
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

describe('promptci scan and cross-reference hints', () => {
  it('sets them aside by default: counted in the summary and the Markdown report, listed in the JSON report', async () => {
    const repo = await copyFixture(FIXTURE);
    await runScan({ scanPath: repo });
    const report = await readReport(repo);
    expect(checksOf(report.issues)).toEqual(['agent-practice']);
    expect(checksOf(report.hiddenHints ?? [])).toEqual(HINTS);
    // Paths in the JSON report are relative to the repository, like those of `issues`.
    expect(report.hiddenHints!.every((i) => i.filePaths.every((p) => !path.isAbsolute(p)))).toBe(true);
    expect(stdout).toContain('Hidden: 3 cross-reference hints (--cross-reference-hints lists them)');
    const markdown = await fs.readFile(path.join(repo, '.promptci', 'latest.md'), 'utf-8');
    expect(markdown).toContain('## Hidden hints (3)');
    expect(markdown).not.toContain('Broken file reference');
  });

  it('a hidden hint does not trip --fail-on', async () => {
    const repo = await copyFixture(FIXTURE);
    await runScan({ scanPath: repo, failOn: 'warning' });
    await expect(runScan({ scanPath: repo, failOn: 'warning', crossReferenceHints: true })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain('at or above the "warning" threshold');
  });

  it('--cross-reference-hints lists them', async () => {
    const repo = await copyFixture(FIXTURE);
    await runScan({ scanPath: repo, crossReferenceHints: true });
    const report = await readReport(repo);
    expect(checksOf(report.issues)).toEqual(['agent-practice', ...HINTS]);
    expect(report.hiddenHints).toBeUndefined();
    expect(stdout).not.toContain('Hidden:');
    expect(stdout).not.toContain('Broken file reference');
    expect(await fs.readFile(path.join(repo, '.promptci', 'latest.md'), 'utf-8')).not.toContain('## Hidden hints');
  });

  it('the crossReferenceHints config key lists them, and the flag is not needed', async () => {
    const repo = await copyFixture(FIXTURE);
    await writeConfig(repo, { crossReferenceHints: true });
    await runScan({ scanPath: repo });
    const report = await readReport(repo);
    expect(checksOf(report.issues)).toEqual(expect.arrayContaining(HINTS));
    expect(report.hiddenHints).toBeUndefined();
  });

  it('the opt-in dead-ref check, asked for with a severity, is listed and not set aside', async () => {
    const repo = await copyFixture(FIXTURE);
    await writeConfig(repo, { checks: { 'dead-ref': { severity: 'warning' } } });
    await runScan({ scanPath: repo });
    const report = await readReport(repo);
    // (The config file also brings the `.promptci/`-not-ignored findings.)
    expect(checksOf(report.issues)).toEqual(['agent-practice', 'dead-ref', 'security-pack', 'security-pack-no-promptci']);
    expect(checksOf(report.hiddenHints ?? [])).toEqual(HINTS);
  });

  it('a repository with none prints no Hidden line', async () => {
    const repo = await copyFixture('fixture-clean');
    await runScan({ scanPath: repo });
    expect((await readReport(repo)).hiddenHints).toBeUndefined();
    expect(stdout).not.toContain('Hidden:');
  });

  it('--update-baseline records hidden hints, so listing them later reports none as new', async () => {
    const repo = await copyFixture(FIXTURE);
    await runScan({ scanPath: repo, baseline: 'baseline.json', updateBaseline: true });
    await runScan({ scanPath: repo, baseline: 'baseline.json', failOnNew: 'warning' });
    await runScan({ scanPath: repo, baseline: 'baseline.json', failOnNew: 'warning', crossReferenceHints: true });
    expect(stderr).not.toContain('NEW issue');
  });

  it('writes no hidden hint to SARIF or the GitHub annotations', async () => {
    const repo = await copyFixture(FIXTURE);
    await runScan({ scanPath: repo, format: 'sarif', githubAnnotations: true });
    expect(stdout).not.toContain('Broken file reference');
    expect(stdout).not.toContain('manifest-node-version-mismatch');
  });

  it('rejects a crossReferenceHints that is not true or false', async () => {
    await writeConfig(tmpDir, { crossReferenceHints: 'yes' });
    await expect(loadConfig(tmpDir)).rejects.toThrow('config.crossReferenceHints must be true or false');
  });
});
