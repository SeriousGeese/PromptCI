/**
 * #464: the `dataTables` config key end to end through the CLI: loading and
 * rejecting it, and a scan whose findings come from the added entries.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXTENSIBLE_DATA_TABLES } from '@promptci/core';
import type { ScanReport } from '@promptci/core';
import { loadConfig } from '../src/config.js';
import { runScan } from '../src/commands/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const SOURCE = 'from .promptci/config.json dataTables.';

let tmpDir: string;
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

async function readReport(dir: string): Promise<ScanReport> {
  return JSON.parse(await fs.readFile(path.join(dir, '.promptci', 'report.json'), 'utf-8')) as ScanReport;
}

function userEvidence(report: ScanReport): string[] {
  return report.issues.flatMap((issue) => issue.evidence.filter((line) => line.includes(SOURCE)));
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-data-tables-'));
  stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(console, 'log').mockImplementation(() => {});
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

describe('loadConfig: dataTables', () => {
  it('loads the fixture config: one entry for each table that takes entries', async () => {
    const config = await loadConfig(path.join(EXAMPLES, 'fixture-data-tables'));
    expect(Object.keys(config.dataTables ?? {}).sort()).toEqual([...EXTENSIBLE_DATA_TABLES]);
    expect(await loadConfig(path.join(EXAMPLES, 'fixture-data-tables-clean'))).toEqual(config);
  });

  it('leaves dataTables unset when the key is absent', async () => {
    await writeConfig(tmpDir, { actionPinning: true });
    expect('dataTables' in (await loadConfig(tmpDir))).toBe(false);
  });

  it.each([
    [
      'an unknown table',
      { 'vague-phrase': [] },
      '.promptci/config.json: dataTables has an unknown table "vague-phrase" (did you mean "vague-phrases"?)',
    ],
    [
      'a table that does not take entries',
      { 'placeholder-passwords': ['hunter2'] },
      '.promptci/config.json: dataTables: the table "placeholder-passwords" does not take added entries',
    ],
    [
      'a malformed entry',
      { 'deprecated-packages': [{ name: 'left-pad', status: 'is unmaintained', replacement: 'padStart', distinctive: true }] },
      '.promptci/config.json: dataTables["deprecated-packages"][0]: missing command',
    ],
    [
      'a built-in key',
      { 'vague-phrases': [{ phrase: 'best practices', signal: 'soft' }] },
      '.promptci/config.json: dataTables["vague-phrases"][0]: "best practices" is already a built-in entry (entries can be added, not changed)',
    ],
    [
      'a pattern that does not compile',
      { 'destructive-commands': [{ name: 'acme wipe', pattern: 'acme (wipe', flags: 'i' }] },
      '.promptci/config.json: dataTables["destructive-commands"][0]: pattern does not compile with flags "i"',
    ],
    ['a non-object', [], '.promptci/config.json: dataTables must be an object keyed by table name'],
  ])('rejects %s with an error naming it', async (_label, dataTables, message) => {
    await writeConfig(tmpDir, { dataTables });
    await expect(loadConfig(tmpDir)).rejects.toThrow(message);
  });
});

describe('promptci scan with dataTables', () => {
  it('fails with the error naming a malformed entry, before scanning', async () => {
    const repo = await copyFixture('fixture-data-tables-clean');
    await writeConfig(repo, { dataTables: { 'vague-phrases': [{ phrase: 'keep it tidy' }] } });
    await expect(runScan({ crossReferenceHints: true, scanPath: repo })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain('Error: .promptci/config.json: dataTables["vague-phrases"][0]: missing signal');
    await expect(fs.access(path.join(repo, '.promptci', 'report.json'))).rejects.toThrow();
  });

  it('fixture-data-tables: the added entries produce findings that name the config key', async () => {
    const repo = await copyFixture('fixture-data-tables');
    await runScan({ crossReferenceHints: true, scanPath: repo });
    const report = await readReport(repo);
    expect(userEvidence(report).map((line) => line.slice(line.indexOf(SOURCE) + SOURCE.length)).sort()).toEqual([...EXTENSIBLE_DATA_TABLES]);
    const markdown = await fs.readFile(path.join(repo, '.promptci', 'latest.md'), 'utf-8');
    expect(markdown).toContain('"keep it tidy" is from .promptci/config.json dataTables.vague-phrases');

    // The same repository without the key reports none of them.
    await writeConfig(repo, {});
    await runScan({ crossReferenceHints: true, scanPath: repo });
    expect(userEvidence(await readReport(repo))).toEqual([]);
  });

  it('--fail-on sees a finding from an added entry', async () => {
    const repo = await copyFixture('fixture-data-tables');
    await expect(runScan({ crossReferenceHints: true, scanPath: repo, failOn: 'high' })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain('1 issue(s) at or above the "high" threshold');
    await writeConfig(repo, {});
    await expect(runScan({ crossReferenceHints: true, scanPath: repo, failOn: 'high' })).resolves.toBeUndefined();
  });

  it('fixture-data-tables-clean: the same entries report nothing', async () => {
    const repo = await copyFixture('fixture-data-tables-clean');
    await runScan({ crossReferenceHints: true, scanPath: repo });
    const withEntries = await readReport(repo);
    expect(userEvidence(withEntries)).toEqual([]);
    await writeConfig(repo, {});
    await runScan({ crossReferenceHints: true, scanPath: repo });
    expect((await readReport(repo)).issues).toEqual(withEntries.issues);
  });
});
