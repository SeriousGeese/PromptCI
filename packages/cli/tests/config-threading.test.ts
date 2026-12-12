/**
 * #370: every command that scans must pass the `.promptci/config.json` keys that change
 * what the scan reports through to `scan()`. A call site that drops `actionPinning`
 * would silently turn the opt-in check off for that command. review-diff is covered by
 * its own end-to-end test in review-diff.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ScanInput } from '@promptci/core';

const scanCalls: ScanInput[] = [];

vi.mock('@promptci/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@promptci/core')>();
  return {
    ...actual,
    scan: (input: ScanInput) => {
      scanCalls.push(input);
      return actual.scan(input);
    },
  };
});

const { runScan } = await import('../src/commands/scan.js');
const { runScore } = await import('../src/commands/score.js');
const { runBadge } = await import('../src/commands/badge.js');
const { runFix } = await import('../src/commands/fix.js');

let tmpDir: string;

beforeEach(async () => {
  scanCalls.length = 0;
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-config-threading-'));
  await fs.mkdir(path.join(tmpDir, '.promptci'), { recursive: true });
  await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), '# Rules\n\nRun `npm test` before saying done.\n');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const commands: Array<[string, () => Promise<unknown>]> = [
  ['scan', () => runScan({ scanPath: tmpDir })],
  ['score', () => runScore({ scanPath: tmpDir })],
  ['badge', () => runBadge({ scanPath: tmpDir })],
  ['fix', () => runFix({ scanPath: tmpDir, interactive: false, dryRun: true })],
];

describe.each(commands)('%s passes the config to scan()', (_name, run) => {
  it.each([true, false])('actionPinning = %s', async (actionPinning) => {
    await fs.writeFile(path.join(tmpDir, '.promptci', 'config.json'), JSON.stringify({ actionPinning }));
    await run();
    expect(scanCalls.length).toBeGreaterThan(0);
    for (const call of scanCalls) expect(call.actionPinning).toBe(actionPinning);
  });

  // #460: a call site that drops `checks` would report checks the repository turned off.
  it('checks', async () => {
    const checks = { vague: 'off', 'dead-ref': { severity: 'high' } };
    await fs.writeFile(path.join(tmpDir, '.promptci', 'config.json'), JSON.stringify({ checks }));
    await run();
    expect(scanCalls.length).toBeGreaterThan(0);
    for (const call of scanCalls) expect(call.checks).toEqual(checks);
  });
});
