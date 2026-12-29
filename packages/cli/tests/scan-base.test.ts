/**
 * `promptci scan --base <ref>` and `--base-dir <dir>` (#624): the comparison `promptci diff`
 * prints goes into the scan, where a rule it reports as lost is a scored finding.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { PromptCiIssue, ScanReportJson } from '@promptci/core';
import { runContextOptimize } from '../src/commands/context.js';
import { runFix } from '../src/commands/fix.js';
import { runScan, type ScanOptions } from '../src/commands/scan.js';
import { baseDirLabel } from '../src/lib/directive-base.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const fixture = (name: string): string => path.join(EXAMPLES, `fixture-${name}`);

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
}

let tmpDir: string;
let stdout: string;
let stderr: string;

beforeEach(async () => {
  // realpath: macOS /var is a link, and git reports the real path.
  tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-scan-base-test-')));
  stdout = '';
  stderr = '';
  vi.spyOn(process, 'exit').mockImplementation((code?: number | string | null) => {
    throw new Error(`process.exit(${code})`);
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += typeof chunk === 'string' ? chunk : chunk.toString();
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr += typeof chunk === 'string' ? chunk : chunk.toString();
    return true;
  });
  vi.spyOn(console, 'error').mockImplementation((...m) => {
    stderr += `${m.join(' ')}\n`;
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

/** The JSON report of a scan. Its files go under the test's own directory, never into the scanned one. */
async function scanJson(options: ScanOptions): Promise<ScanReportJson> {
  stdout = '';
  await runScan({ ...options, json: true, output: path.join(tmpDir, 'reports', 'out.md') });
  return JSON.parse(stdout) as ScanReportJson;
}

const lostOf = (report: ScanReportJson): PromptCiIssue[] => report.issues.filter((issue) => issue.id.startsWith('lost-directive-'));

describe('promptci scan --base-dir', () => {
  it('scores a deleted rule that no base would otherwise show', async () => {
    const alone = await scanJson({ scanPath: fixture('score-deleted-rules') });
    const compared = await scanJson({ scanPath: fixture('score-deleted-rules'), baseDir: fixture('score-deleted-rules-base') });

    expect(alone.healthScore).toBe(100);
    expect(lostOf(alone)).toEqual([]);
    expect(alone.directiveComparison).toBeUndefined();

    expect(compared.healthScore).toBe(85);
    expect(lostOf(compared).map((issue) => [issue.severity, issue.filePaths])).toEqual([
      ['warning', ['AGENTS.md']],
      ['warning', ['AGENTS.md']],
      ['warning', ['AGENTS.md']],
    ]);
    expect(compared.directiveComparison).toEqual({ base: '../fixture-score-deleted-rules-base', lost: 3, scored: 3, weakened: 0, moved: 0, reworded: 0, unchanged: 4 });
  });

  it.each(['directive-diff-moved', 'directive-diff-reworded'])('stays clean on %s', async (name) => {
    const alone = await scanJson({ scanPath: fixture(name) });
    const compared = await scanJson({ scanPath: fixture(name), baseDir: fixture('directive-diff-base') });
    expect(lostOf(compared)).toEqual([]);
    expect(compared.healthScore).toBe(alone.healthScore);
    expect(compared.issues).toEqual(alone.issues);
  });

  it('counts in the summary only the lost rules that are scored', async () => {
    const head = path.join(tmpDir, 'head');
    await fs.cp(fixture('score-deleted-rules'), head, { recursive: true });
    const baseDir = fixture('score-deleted-rules-base');
    const [first] = lostOf(await scanJson({ scanPath: head, baseDir }));
    await fs.appendFile(path.join(head, 'AGENTS.md'), `\n<!-- promptci-ignore: finding/${first!.id} reason: Branch protection enforces this now. -->\n`);

    stdout = '';
    await runScan({ scanPath: head, baseDir, output: path.join(tmpDir, 'out.md') });
    expect(stdout).toContain(': 3 possible lost rules (2 scored; 1 not: suppressed, off, deferred or a repeat); not scored: 0 weakened, 0 moved, 0 reworded (promptci diff lists them)');
    expect(stdout).not.toContain('3 possible lost rules (scored)');

    await fs.mkdir(path.join(head, '.promptci'));
    await fs.writeFile(path.join(head, '.promptci', 'config.json'), JSON.stringify({ checks: { 'lost-directive': 'off' } }));
    stdout = '';
    await runScan({ scanPath: head, baseDir, output: path.join(tmpDir, 'out.md') });
    expect(stdout).toContain(': 3 possible lost rules (none scored: suppressed, off, deferred or a repeat); not scored:');
  });

  // Permission bits do not stop root, and Windows has no mode to take away.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says the comparison is incomplete when a base file cannot be read', async () => {
    const baseDir = path.join(tmpDir, 'base');
    await fs.cp(fixture('score-deleted-rules-base'), baseDir, { recursive: true });
    await fs.chmod(path.join(baseDir, 'AGENTS.md'), 0o000);
    try {
      await runScan({ scanPath: fixture('score-deleted-rules'), baseDir, output: path.join(tmpDir, 'out.md') });
    } finally {
      await fs.chmod(path.join(baseDir, 'AGENTS.md'), 0o644);
    }
    expect(stdout).toContain('0 possible lost rules');
    expect(stdout).toContain(
      '  Note: the comparison with the base is incomplete: Base: 1 instruction file could not be read (permission denied), so its rules are not in the comparison: AGENTS.md',
    );
  });

  it('names a base directory by its path from the scanned one, and by no path when there is none without the machine in it', () => {
    expect(baseDirLabel('/work/repo', '/work/before')).toBe('../before');
    expect(baseDirLabel('/work/repo', '/work/repo')).toBe('.');
    expect(baseDirLabel('C:\\work\\repo', 'C:\\work\\before', path.win32)).toBe('../before');
    // Another drive, or a network share: path.relative gives the absolute path back.
    expect(baseDirLabel('C:\\work\\repo', 'D:\\Users\\someone\\before', path.win32)).toBe('the --base-dir directory');
    expect(baseDirLabel('C:\\work\\repo', '\\\\fileserver\\share\\before', path.win32)).toBe('the --base-dir directory');
  });

  it('says in the summary what the comparison found', async () => {
    await runScan({ scanPath: fixture('directive-diff-lost'), baseDir: fixture('directive-diff-base'), output: path.join(tmpDir, 'out.md') });
    expect(stdout).toContain(
      `  Compared with ../fixture-directive-diff-base: 1 possible lost rule (scored); not scored: 0 weakened, 0 moved, 0 reworded (promptci diff lists them)`,
    );
    const markdown = await fs.readFile(path.join(tmpDir, 'out.md'), 'utf-8');
    expect(markdown).toContain('not how well agents follow them.');
    expect(markdown).toContain('1 possible lost rule, each a finding that lowers the score unless it is suppressed with a reason.');
    expect(markdown).toContain('Possible lost rule: "Never commit secrets or `.env` files."');
  });

  it('prints no comparison line, and the same score, without a base', async () => {
    await runScan({ scanPath: fixture('directive-diff-lost'), output: path.join(tmpDir, 'out.md') });
    expect(stdout).not.toContain('Compared with');
    expect(stdout).toContain('Health score: 99/100');
    expect(await fs.readFile(path.join(tmpDir, 'out.md'), 'utf-8')).toContain('This scan had no base to compare with');
  });

  it('a lost rule is a warning: it fails --fail-on warning and --fail-on-new warning, never --fail-on high', async () => {
    const options = { scanPath: fixture('directive-diff-lost'), baseDir: fixture('directive-diff-base'), output: path.join(tmpDir, 'out.md') };
    await expect(runScan({ ...options, failOn: 'high' })).resolves.toBeUndefined();
    await expect(runScan({ ...options, failOn: 'warning' })).rejects.toThrow('process.exit(1)');
    // A baseline written without the base does not hold the lost rule, so it is new.
    const baseline = path.join(tmpDir, 'baseline.json');
    await runScan({ scanPath: fixture('directive-diff-lost'), output: path.join(tmpDir, 'out.md'), baseline, updateBaseline: true });
    await expect(runScan({ ...options, baseline, failOnNew: 'warning' })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain('1 NEW issue(s) at or above "warning" threshold');
  });

  it('reads both sides with the configuration of the base, so a change cannot hide a deleted rule', async () => {
    const base = path.join(tmpDir, 'base');
    const head = path.join(tmpDir, 'head');
    await fs.mkdir(path.join(head, '.promptci'), { recursive: true });
    await fs.mkdir(base);
    await fs.writeFile(path.join(base, 'AGENTS.md'), '# Agents\n\n## Rules\n\n- Never commit secrets.\n');
    await fs.writeFile(path.join(head, 'AGENTS.md'), '# Agents\n');
    await fs.writeFile(path.join(head, '.promptci', 'config.json'), JSON.stringify({ exclude: ['AGENTS.md'] }));

    const report = await scanJson({ scanPath: head, baseDir: base });
    expect(lostOf(report).map((issue) => issue.title)).toEqual(['Possible lost rule: "Never commit secrets."']);
    expect(stderr).toContain("Note: the .promptci/config.json here selects files differently from the base's.");
    expect(stderr).toContain('Note: this configuration leaves out AGENTS.md, which holds 1 base directive(s).');
  });

  it('fails for a base directory that does not exist, and for both kinds of base at once', async () => {
    await expect(runScan({ scanPath: tmpDir, baseDir: path.join(tmpDir, 'missing') })).rejects.toThrow('process.exit(1)');
    await expect(runScan({ scanPath: tmpDir, base: 'main', baseDir: tmpDir })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain('Error: give the base side with one of --base <ref> or --base-dir <dir>, not both.');
  });
});

describe('promptci scan --base', () => {
  beforeEach(async () => {
    git(['init', '-q', '-b', 'main'], tmpDir);
    git(['config', 'user.email', 'test@example.com'], tmpDir);
    git(['config', 'user.name', 'Test'], tmpDir);
    git(['config', 'commit.gpgsign', 'false'], tmpDir);
    await fs.cp(fixture('score-deleted-rules-base'), tmpDir, { recursive: true });
    await fs.writeFile(path.join(tmpDir, '.gitignore'), 'reports/\n');
    git(['add', '-A'], tmpDir);
    git(['commit', '-q', '-m', 'base'], tmpDir);
  });

  it('compares the directory as it is with the revision, and leaves no worktree behind', async () => {
    await fs.copyFile(path.join(fixture('score-deleted-rules'), 'AGENTS.md'), path.join(tmpDir, 'AGENTS.md'));
    const commit = git(['rev-parse', 'main'], tmpDir);

    const report = await scanJson({ scanPath: tmpDir, base: 'main' });
    expect(report.healthScore).toBe(85);
    expect(lostOf(report)).toHaveLength(3);
    expect(report.directiveComparison).toMatchObject({ base: `main (${commit.slice(0, 8)})`, lost: 3 });
    expect(git(['worktree', 'list'], tmpDir).split('\n')).toHaveLength(1);
  });

  it('finds nothing lost when the directory is the revision', async () => {
    const report = await scanJson({ scanPath: tmpDir, base: 'main' });
    expect(lostOf(report)).toEqual([]);
    expect(report.healthScore).toBe(97);
    expect(report.directiveComparison).toMatchObject({ lost: 0, unchanged: 7 });
  });

  it('fails for a ref that does not exist, or one that reads as an option', async () => {
    await expect(runScan({ scanPath: tmpDir, base: 'no-such-branch' })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain('Error: Could not resolve base ref "no-such-branch".');
    await expect(runScan({ scanPath: tmpDir, base: '--output=/tmp/x' })).rejects.toThrow('process.exit(1)');
    expect(stderr).toContain('starts with "-"');
  });
});

describe('the output of promptci fix and context optimize --write, scored against its own input', () => {
  const write = async (rel: string, text: string): Promise<void> => {
    await fs.mkdir(path.dirname(path.join(tmpDir, 'repo', rel)), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'repo', rel), text, 'utf-8');
  };

  /** Copy the repository as it is, run `change` on it, and scan the result with and without the copy as its base. */
  async function scoredAgainstInput(change: (repo: string) => Promise<void>): Promise<{ alone: ScanReportJson; compared: ScanReportJson; repo: string; input: string }> {
    const repo = path.join(tmpDir, 'repo');
    const input = path.join(tmpDir, 'input');
    await fs.cp(repo, input, { recursive: true });
    await change(repo);
    const alone = await scanJson({ scanPath: repo });
    const compared = await scanJson({ scanPath: repo, baseDir: input });
    return { alone, compared, repo, input };
  }

  it('fix: a package manager swap and a version bump lose no rule and cost no points', async () => {
    await write('.gitignore', '**/.promptci/*\n!**/.promptci/config.json\nnode_modules/\n');
    await write('package.json', JSON.stringify({ name: 'x', packageManager: 'pnpm@9.15.9', scripts: { build: 'tsc', test: 'vitest' }, engines: { node: '>=22' } }));
    await write('pnpm-lock.yaml', '');
    const before = '# Agents\n\nRequires Node.js 18+.\n\n## Commands\n\n```bash\nnpm install\nnpm run build\n```\n\n## Rules\n\n- Always run `npm run test` before you push.\n';
    await write('AGENTS.md', before);

    const { alone, compared, repo } = await scoredAgainstInput((dir) => runFix({ scanPath: dir, interactive: false }));

    // The fix did change the instruction file.
    expect(await fs.readFile(path.join(repo, 'AGENTS.md'), 'utf-8')).not.toBe(before);
    expect(lostOf(compared)).toEqual([]);
    expect(compared.directiveComparison).toMatchObject({ lost: 0 });
    expect(compared.healthScore).toBe(alone.healthScore);
  });

  it('context optimize --write: moved rules are not lost and cost no points', async () => {
    await fs.cp(fixture('optimize-directives'), path.join(tmpDir, 'repo'), { recursive: true });
    const before = await fs.readFile(path.join(tmpDir, 'repo', 'AGENTS.md'), 'utf-8');

    const { alone, compared, repo } = await scoredAgainstInput((dir) => runContextOptimize({ scanPath: dir, write: true }));

    // The optimizer did change the instruction file.
    expect(await fs.readFile(path.join(repo, 'AGENTS.md'), 'utf-8')).not.toBe(before);
    expect(lostOf(compared)).toEqual([]);
    expect(compared.directiveComparison).toMatchObject({ lost: 0 });
    expect(compared.healthScore).toBe(alone.healthScore);
  });
});
