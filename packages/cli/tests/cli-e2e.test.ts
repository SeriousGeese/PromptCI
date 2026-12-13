/**
 * End-to-end tests that invoke the compiled CLI binary via child_process.
 *
 * These tests exercise the Commander argument-parsing layer that the
 * runScan() unit tests skip. They require packages/cli/dist/cli.cjs to exist.
 * CI's Build step produces it before the test run; locally, if the binary is
 * missing, `beforeAll` builds it once as a bootstrap. It does NOT rebuild when
 * the binary already exists — run `pnpm build` yourself after changing CLI
 * source, so the e2e run doesn't redundantly repeat CI's build every time.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../dist/cli.cjs');
const FIXTURES = path.resolve(__dirname, '../../../examples');
const CONFLICTS_FIXTURE = path.join(FIXTURES, 'fixture-conflicts');
const BASIC_FIXTURE = path.join(FIXTURES, 'fixture-basic');
const HIGH_FIXTURE = path.join(FIXTURES, 'fixture-mirrored-instructions');
const PROJECT_ROOT = path.resolve(__dirname, '../../..');

beforeAll(() => {
  // Build only when the compiled binary is absent. In CI the Build step already
  // produced dist/cli.cjs, so an unconditional rebuild here just duplicated it.
  // (The CLI package is @promptci/cli — the old `--filter promptci` matched
  // nothing, so pnpm exited 0 without building and every test failed on a
  // missing dist/cli.cjs.)
  if (fs.existsSync(CLI_PATH)) return;
  execSync('pnpm --filter @promptci/core build && pnpm --filter @promptci/cli build', {
    cwd: PROJECT_ROOT,
    stdio: 'pipe',
  });
});

// #508: a scan writes its reports into the scanned directory's .promptci/ unless --output says
// otherwise. The fixtures under examples/ are scanned in place here, so every such scan goes
// through scanFixture(), which sends the reports to a temp dir instead. Reports left in a fixture
// are gitignored and change what the next scan of it finds.
let reportDir: string;
beforeAll(() => {
  reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-e2e-reports-'));
  return () => fs.rmSync(reportDir, { recursive: true, force: true });
});

/** The `scan` arguments for a committed fixture, with the report files pointed at a temp dir. */
function scanFixtureArgs(fixture: string, args: string[] = []): string[] {
  return ['scan', '--path', fixture, '--output', path.join(reportDir, 'report'), ...args];
}

function scanFixture(fixture: string, args: string[] = []): { status: number; stdout: string; stderr: string } {
  return cli(scanFixtureArgs(fixture, args));
}

function cli(args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync('node', [CLI_PATH, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    cwd: PROJECT_ROOT,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

// ── fix --import-subset (pcic-5rop.64) ───────────────────────────────────────────

describe('fix --import-subset through the Commander layer', () => {
  it('imports AGENTS.md into a subset CLAUDE.md only with the flag', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-e2e-subset-'));
    try {
      const src = path.join(FIXTURES, 'fixture-mirror-refuse-canonical-extra');
      for (const name of ['AGENTS.md', 'CLAUDE.md']) fs.copyFileSync(path.join(src, name), path.join(dir, name));
      const claude = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf-8');
      const scanned = cli(['scan', '--path', dir, '--json']);
      const report = JSON.parse(scanned.stdout) as { issues: Array<{ id: string; tags?: string[] }> };
      const mirror = report.issues.find((i) => (i.tags ?? []).includes('mirrored-files'));
      expect(mirror).toBeDefined();

      const refused = cli(['fix', '--path', dir, '--issue', mirror!.id, '--no-interactive']);
      expect(refused.stdout).toContain(`To import anyway: promptci fix --issue ${mirror!.id} --import-subset`);
      expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf-8')).toBe(claude);

      const applied = cli(['fix', '--path', dir, '--issue', mirror!.id, '--no-interactive', '--import-subset']);
      expect(applied.status).toBe(0);
      expect(applied.stdout).toContain('Codex sandbox, Cursor background agents');
      expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf-8')).toBe('@AGENTS.md\n');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ── version / help ────────────────────────────────────────────────────────────

describe('CLI meta commands', () => {
  it('--version prints version and exits 0', () => {
    const { status, stdout } = cli(['--version']);
    expect(status).toBe(0);
    expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('--help exits 0 and mentions scan and init', () => {
    const { status, stdout } = cli(['--help']);
    expect(status).toBe(0);
    expect(stdout).toContain('scan');
    expect(stdout).toContain('init');
    expect(stdout).toContain('context');
  });

  it('scan --help exits 0', () => {
    const { status, stdout } = cli(['scan', '--help']);
    expect(status).toBe(0);
    expect(stdout).toContain('--fail-on');
  });

  it('scan --help says where the reports go with --output and --json (#355)', () => {
    const { status, stdout } = cli(['scan', '--help']);
    expect(status).toBe(0);
    const help = stdout.replace(/\s+/g, ' ');
    expect(help).toContain("nothing is written to the scanned repo's .promptci/");
    expect(help).toContain('report files are still written: to .promptci/, or to the --output paths');
    expect(help).toContain('--json-output <file>');
  });

  it('badge --help exits 0 and lists its options', () => {
    const { status, stdout } = cli(['badge', '--help']);
    expect(status).toBe(0);
    expect(stdout).toContain('--report');
    expect(stdout).toContain('--output');
  });

  it('badge exits 1 with an error for a report file that does not exist', () => {
    const { status, stderr } = cli(['badge', '--path', BASIC_FIXTURE, '--report', 'no-such-report.json']);
    expect(status).toBe(1);
    expect(stderr).toContain('report file not found');
  });

  it('context analyze --help exits 0', () => {
    const { status, stdout } = cli(['context', 'analyze', '--help']);
    expect(status).toBe(0);
    expect(stdout).toContain('--json');
  });
});

// ── --fail-on ─────────────────────────────────────────────────────────────────

describe('scan --fail-on (CLI layer)', () => {
  it('exits 1 when --fail-on high and a high issue is present', () => {
    // fixture-mirrored-instructions holds two instruction files with the same text, reported at high.
    // (Conflicts and the other cross-reference checks are hints at warning or below.)
    const { status, stderr } = scanFixture(HIGH_FIXTURE, ['--fail-on', 'high']);
    expect(status).toBe(1);
    expect(stderr).toContain('Failed:');
    expect(stderr).toContain('"high"');
  });

  it('exits 0 when --fail-on critical and no critical issues are present', () => {
    // fixture-conflicts has warning/info but no critical
    const { status } = scanFixture(CONFLICTS_FIXTURE, ['--fail-on', 'critical']);
    expect(status).toBe(0);
  });

  it('exits 1 when --fail-on warning and warning-level issues are present', () => {
    // fixture-conflicts has a warning (duplicate)
    const { status } = scanFixture(CONFLICTS_FIXTURE, ['--fail-on', 'warning']);
    expect(status).toBe(1);
  });

  it('exits 0 when --fail-on high and only info/warning issues exist', () => {
    // fixture-basic produces only one info issue (vague guidance) — no high
    const { status } = scanFixture(BASIC_FIXTURE, ['--fail-on', 'high']);
    expect(status).toBe(0);
  });

  it('exits 1 with error message for invalid --fail-on value', () => {
    const { status, stderr } = scanFixture(BASIC_FIXTURE, ['--fail-on', 'blocker']);
    expect(status).toBe(1);
    expect(stderr).toContain('invalid');
    expect(stderr).toContain("'blocker'");
    expect(stderr).toContain('info, warning, high, critical');
  });
});

// ── fixed-value options are declared with .choices() (#467) ────────────────────
//
// These replace the unit tests of the hand validation that runScan and
// runReviewDiff used to carry: Commander now rejects the value before either
// runs, so the binary is the layer that can show it.

describe('fixed-value options reject anything outside their choices', () => {
  // A directory that is neither a git repository nor a scan target: a command
  // that got as far as doing work would complain about that instead.
  let empty: string;
  beforeAll(() => {
    empty = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-e2e-choices-'));
    return () => fs.rmSync(empty, { recursive: true, force: true });
  });

  const SEVERITIES = 'info, warning, high, critical';
  const INVALID: Array<{ name: string; args: string[]; value: string; allowed: string }> = [
    { name: 'scan --format', args: ['scan', '--format', 'yaml'], value: 'yaml', allowed: 'json, sarif' },
    { name: 'scan --fail-on', args: ['scan', '--fail-on', 'blocker'], value: 'blocker', allowed: SEVERITIES },
    {
      name: 'scan --fail-on-new',
      args: ['scan', '--baseline', '.promptci/baseline.json', '--fail-on-new', 'extreme'],
      value: 'extreme',
      allowed: SEVERITIES,
    },
    { name: 'review-diff --fail-on', args: ['review-diff', '--fail-on', 'blocker'], value: 'blocker', allowed: SEVERITIES },
  ];

  for (const c of INVALID) {
    it(`${c.name}: an invalid value exits 1, lists the allowed values and does no work`, () => {
      const { status, stdout, stderr } = cli([...c.args, '--path', empty]);
      expect(status).toBe(1);
      expect(stderr).toContain(`'${c.value}'`);
      expect(stderr).toContain(`Allowed choices are ${c.allowed}.`);
      expect(stderr.trim().split('\n')).toHaveLength(1);
      expect(stdout).toBe('');
      expect(fs.readdirSync(empty)).toEqual([]);
    });
  }

  it('every allowed value is still accepted', () => {
    for (const severity of ['info', 'warning', 'high', 'critical']) {
      for (const args of [
        scanFixtureArgs(BASIC_FIXTURE, ['--fail-on', severity]),
        scanFixtureArgs(BASIC_FIXTURE, ['--baseline', '.promptci/no-such-baseline.json', '--fail-on-new', severity]),
        ['review-diff', '--path', empty, '--fail-on', severity],
      ]) {
        expect(cli(args).stderr, args.join(' ')).not.toContain('Allowed choices');
      }
    }
    for (const format of ['json', 'sarif']) {
      const { status, stderr } = scanFixture(BASIC_FIXTURE, ['--format', format]);
      expect(stderr).not.toContain('Allowed choices');
      expect(status).toBe(0);
    }
  });

  it('--help lists the choices', () => {
    const scan = cli(['scan', '--help']).stdout.replace(/\s+/g, ' ');
    expect(scan).toContain('(choices: "json", "sarif")');
    expect(scan.split('(choices: "info", "warning", "high", "critical")')).toHaveLength(3);
    expect(cli(['review-diff', '--help']).stdout.replace(/\s+/g, ' ')).toContain(
      '(choices: "info", "warning", "high", "critical")',
    );
  });
});

// ── basic scan behaviour ──────────────────────────────────────────────────────

describe('scan basic CLI behaviour', () => {
  it('--json outputs valid JSON to stdout with correct schema version', () => {
    const { status, stdout } = scanFixture(BASIC_FIXTURE, ['--json']);
    expect(status).toBe(0);
    const parsed = JSON.parse(stdout) as { schemaVersion: string; filesScanned: unknown[] };
    expect(parsed.schemaVersion).toBe('0.1');
    expect(Array.isArray(parsed.filesScanned)).toBe(true);
  });

  it('JSON output uses repo-relative paths for filesScanned', () => {
    const { stdout } = scanFixture(BASIC_FIXTURE, ['--json']);
    const parsed = JSON.parse(stdout) as { repoPath: string; filesScanned: { path: string }[] };
    // repoPath is absolute; filesScanned paths are relative
    expect(path.isAbsolute(parsed.repoPath)).toBe(true);
    for (const f of parsed.filesScanned) {
      expect(path.isAbsolute(f.path)).toBe(false);
    }
  });

  it('exits non-zero when scanning a non-existent path', () => {
    const { status, stderr } = cli(['scan', '--path', '/no/such/dir/xyzzy']);
    expect(status).toBe(1);
    expect(stderr).toContain('Error');
  });
});
