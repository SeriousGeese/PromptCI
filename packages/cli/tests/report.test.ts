import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { execSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildReportIssueUrl,
  capText,
  maskTokens,
  MAX_URL_LENGTH,
  runReport,
  toReportedFinding,
  type ReportedFinding,
} from '../src/commands/report.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../dist/cli.cjs');
const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const CONFLICTS_FIXTURE = path.join(PROJECT_ROOT, 'examples', 'fixture-conflicts');

// Made-up credentials, assembled at runtime so no key-shaped literal is
// committed (GitHub push protection rejects one even in a test).
const FAKE_GH_TOKEN = 'ghp' + '_Q7rT2mZ9kLp4Wx8vB3nH6jD1sF5gA0cYeRu2';
const FAKE_STRIPE_KEY = 'sk' + '_live_' + '9aB8cD7eF6gH5iJ4kL3mN2oP1';

const FINDING: ReportedFinding = {
  id: 'vague-a1b2c3',
  category: 'vague_guidance',
  severity: 'warning',
  title: 'Possibly vague guidance',
  location: { filePath: 'CLAUDE.md', startLine: 2 },
};

function params(url: string): URLSearchParams {
  expect(url.startsWith('https://github.com/SeriousGeese/PromptCI/issues/new?')).toBe(true);
  return new URL(url).searchParams;
}

function tmpRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-report-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

function reportJson(issues: unknown[], suppressedIssues: unknown[] = []): string {
  return JSON.stringify({
    schemaVersion: '0.1',
    repoPath: '/home/someone/secret-client-repo',
    healthScore: 80,
    issues,
    suppressedIssues,
  });
}

function rawIssue(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: FINDING.id,
    category: FINDING.category,
    severity: FINDING.severity,
    title: FINDING.title,
    summary: 'x',
    filePaths: ['CLAUDE.md'],
    locations: [{ filePath: 'CLAUDE.md', startLine: 2 }],
    evidence: ['write good code (lowercased evidence)'],
    recommendation: 'x',
    confidence: 0.5,
    ...overrides,
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  vi.unstubAllGlobals();
});
function repo(files: Record<string, string>): string {
  const d = tmpRepo(files);
  dirs.push(d);
  return d;
}

describe('buildReportIssueUrl', () => {
  it('prefills the false-positive form fields by id', () => {
    const p = params(buildReportIssueUrl({ finding: FINDING, quotedLine: 'Write good code.', version: '0.5.1' }));
    expect(p.get('template')).toBe('01-false-positive.yml');
    expect(p.get('title')).toBe('[FP] vague-a1b2c3: Possibly vague guidance');
    expect(p.get('issue-id')).toBe('vague-a1b2c3');
    expect(p.has('category')).toBe(false); // the dropdown takes no URL prefill
    expect(p.get('source')).toBe('Write good code.');
    expect(p.get('version')).toBe('0.5.1');
    expect(p.get('finding')).toBe(
      [
        'id: vague-a1b2c3',
        'check (category): vague_guidance',
        'severity: warning',
        'title: Possibly vague guidance',
        'location: CLAUDE.md:2',
      ].join('\n'),
    );
    // The "why" field is the reporter's to write.
    expect(p.has('why')).toBe(false);
  });

  it('percent-encodes spaces, & and # so no field leaks into another', () => {
    const url = buildReportIssueUrl({ finding: FINDING, quotedLine: 'a & b #c +d=e', version: '1' });
    expect(url).not.toContain('+');
    expect(url).not.toMatch(/ /);
    expect(params(url).get('source')).toBe('a & b #c +d=e');
  });

  it('carries any category in the finding text and omits source when there is no line', () => {
    const p = params(buildReportIssueUrl({ finding: { ...FINDING, category: 'ai_config' }, version: '1' }));
    expect(p.get('finding')).toContain('check (category): ai_config');
    expect(p.has('source')).toBe(false);
  });

  it('caps a long non-ASCII line and title without splitting characters or escapes', () => {
    const line = '😀é漢'.repeat(3000);
    const url = buildReportIssueUrl({
      finding: { ...FINDING, title: 'Ünïcödé '.repeat(500) },
      quotedLine: line,
      version: '1',
    });
    expect(url.length).toBeLessThanOrEqual(MAX_URL_LENGTH);
    const p = params(url); // throws on a broken %XX escape
    const source = p.get('source')!;
    expect(source.endsWith('…[truncated]')).toBe(true);
    // A split surrogate pair would be encoded as U+FFFD by URLSearchParams.
    expect(source).not.toContain('\uFFFD');
    expect(p.get('title')!.endsWith('…[truncated]')).toBe(true);
  });

  it.each([
    ['ASCII', 'x'.repeat(20_000)],
    ['accented', 'é'.repeat(700)],
    ['CJK', '漢'.repeat(400)],
  ])('stays valid and under the cap, keeping every field, for an absurdly long %s id', (_label, id) => {
    const url = buildReportIssueUrl({
      finding: { ...FINDING, id, title: 'é'.repeat(400) },
      quotedLine: '漢'.repeat(400),
      version: '0.5.1',
    });
    expect(url.length).toBeLessThanOrEqual(MAX_URL_LENGTH);
    expect(() => decodeURIComponent(url)).not.toThrow();
    const p = params(url);
    for (const key of ['template', 'title', 'issue-id', 'finding', 'version']) expect(p.get(key)).toBeTruthy();
    expect(p.get('version')).toBe('0.5.1');
    expect(p.get('finding')).not.toContain('\uFFFD');
  });

  it('never puts an absolute or escaping location path in the URL', () => {
    for (const filePath of ['/home/someone/secret-client/CLAUDE.md', 'C:\\Users\\someone\\CLAUDE.md', '../other/CLAUDE.md']) {
      const url = buildReportIssueUrl({ finding: { ...FINDING, location: { filePath, startLine: 3 } }, version: '1' });
      expect(params(url).get('finding')).toContain('location: (outside the scanned directory)');
      expect(url).not.toContain('someone');
      expect(url).not.toContain('other');
    }
  });
});

describe('capText / maskTokens / toReportedFinding', () => {
  it('leaves short text alone', () => {
    expect(capText('abc', 10)).toBe('abc');
  });

  it('masks token-shaped runs and leaves ordinary words, paths and hashes-without-letters alone', () => {
    expect(maskTokens(`Deploy token: ${FAKE_GH_TOKEN} here`)).toBe(
      'Deploy token: ghp_…[masked] here',
    );
    expect(maskTokens('Run pnpm lint before committing to packages/cli/src')).toBe(
      'Run pnpm lint before committing to packages/cli/src',
    );
    expect(maskTokens('internationalization_responsibilities')).toBe('internationalization_responsibilities');
  });

  it('rejects malformed issues and keeps only a positive integer start line', () => {
    expect(toReportedFinding(null)).toBeNull();
    expect(toReportedFinding({ id: 'x' })).toBeNull();
    expect(toReportedFinding(rawIssue({ locations: [{ filePath: 'A.md', startLine: '3' }] }))!.location).toEqual({
      filePath: 'A.md',
    });
    expect(toReportedFinding(rawIssue({ locations: 'nope', evidence: [42] }))).toEqual({
      id: FINDING.id,
      category: FINDING.category,
      severity: FINDING.severity,
      title: FINDING.title,
    });
  });
});

describe('runReport', () => {
  const capture = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, sinks: { out: (t: string) => void out.push(t), err: (t: string) => void err.push(t) } };
  };

  it('quotes the instruction line from disk and never sends or embeds the absolute repo path', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const dir = repo({
      'CLAUDE.md': '# Rules\n  Write good code.\n',
      '.promptci/report.json': reportJson([rawIssue()]),
    });
    const { out, err, sinks } = capture();
    const opener = vi.fn();
    const result = await runReport({ findingId: FINDING.id, scanPath: dir, version: '0.5.1', opener, ...sinks });
    expect(params(result.url).get('source')).toBe('Write good code.');
    expect(result.url).not.toContain('secret-client-repo');
    expect(result.url).not.toContain(encodeURIComponent(dir));
    expect(out.join('')).toContain(result.url);
    expect(out.join('')).toContain('nothing has been sent');
    expect(err).toEqual([]);
    expect(opener).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('never quotes a security finding\'s raw line: the redacted evidence stands in', async () => {
    const token = FAKE_GH_TOKEN;
    const dir = repo({
      'CLAUDE.md': `# Deploy\nDeploy token: ${token}\n`,
      '.promptci/report.json': reportJson([
        rawIssue({
          id: 'inline-secret-1',
          category: 'security',
          locations: [{ filePath: 'CLAUDE.md', startLine: 2 }],
          evidence: ['Line 2: GitHub token ghp_Q7rT… (40 characters)'],
        }),
      ]),
    });
    const { out, sinks } = capture();
    const { url } = await runReport({ findingId: 'inline-secret-1', scanPath: dir, version: '1', ...sinks });
    expect(params(url).get('source')).toBe('Line 2: GitHub token ghp_Q7rT… (40 characters)');
    expect(url).not.toContain('2mZ9kLp4');
    expect(out.join('')).not.toContain('2mZ9kLp4');
  });

  it('masks a token on a quoted line of any other finding', async () => {
    const dir = repo({
      'CLAUDE.md': `# x\nUse key ${FAKE_STRIPE_KEY} for staging\n`,
      '.promptci/report.json': reportJson([rawIssue()]),
    });
    const { sinks } = capture();
    const { url } = await runReport({ findingId: FINDING.id, scanPath: dir, version: '1', ...sinks });
    expect(params(url).get('source')).toBe('Use key sk_l…[masked] for staging');
  });

  it('quotes the range line that carries the evidence, not the section heading', async () => {
    const dir = repo({
      'CLAUDE.md': '# Rules\n## Testing\n\n- Always use Jest for tests.\n',
      '.promptci/report.json': reportJson([
        rawIssue({
          locations: [{ filePath: 'CLAUDE.md', startLine: 2, endLine: 4 }],
          evidence: ['Always use Jest for tests.'],
        }),
      ]),
    });
    const { sinks } = capture();
    const { url } = await runReport({ findingId: FINDING.id, scanPath: dir, version: '1', ...sinks });
    expect(params(url).get('source')).toBe('- Always use Jest for tests.');
    expect(params(url).get('finding')).toContain('location: CLAUDE.md:2');
  });

  it('--open hands the printed URL to the opener; a failing opener only warns', async () => {
    const dir = repo({ 'CLAUDE.md': 'a\nb\n', '.promptci/report.json': reportJson([rawIssue()]) });
    const ok = vi.fn().mockResolvedValue(undefined);
    const first = capture();
    const { url } = await runReport({ findingId: FINDING.id, scanPath: dir, version: '1', open: true, opener: ok, ...first.sinks });
    expect(ok).toHaveBeenCalledWith(url);

    const failing = capture();
    const bad = vi.fn().mockRejectedValue(Object.assign(new Error('spawn xdg-open ENOENT'), { code: 'ENOENT' }));
    await runReport({ findingId: FINDING.id, scanPath: dir, version: '1', open: true, opener: bad, ...failing.sinks });
    expect(failing.out.join('')).toContain('https://github.com/');
    expect(failing.err.join('')).toContain('Could not open a browser');
  });

  it('reads --report relative to --path and also finds suppressed findings', async () => {
    const dir = repo({
      'CLAUDE.md': 'x\n',
      'out/r.json': reportJson([], [rawIssue({ id: 'sup-1', locations: [] })]),
    });
    const { sinks } = capture();
    const { finding, url } = await runReport({ findingId: 'sup-1', scanPath: dir, report: 'out/r.json', version: '1', ...sinks });
    expect(finding.id).toBe('sup-1');
    // No location: the first evidence line stands in for the quoted line.
    expect(params(url).get('source')).toBe('write good code (lowercased evidence)');
    expect(params(url).get('finding')).toContain('location: (no location)');
  });

  it('reports the first of several findings sharing an id and says so', async () => {
    const dir = repo({
      'CLAUDE.md': 'one\ntwo\n',
      '.promptci/report.json': reportJson([rawIssue({ title: 'First' }), rawIssue({ title: 'Second' })]),
    });
    const { err, sinks } = capture();
    const result = await runReport({ findingId: FINDING.id, scanPath: dir, version: '1', ...sinks });
    expect(result.matches).toBe(2);
    expect(result.finding.title).toBe('First');
    expect(err.join('')).toContain('2 findings share id');
  });

  it('never reads a location outside the scan root; falls back to evidence', async () => {
    const outside = repo({ 'secret.txt': 'TOP SECRET\nTOP SECRET\n' });
    const dir = repo({ '.promptci/report.json': reportJson([]) });
    const rel = path.relative(dir, path.join(outside, 'secret.txt'));
    fs.writeFileSync(
      path.join(dir, '.promptci/report.json'),
      reportJson([rawIssue({ locations: [{ filePath: rel, startLine: 1 }] })]),
    );
    const { sinks } = capture();
    const { url } = await runReport({ findingId: FINDING.id, scanPath: dir, version: '1', ...sinks });
    expect(url).not.toContain('SECRET');
    expect(params(url).get('source')).toBe('write good code (lowercased evidence)');

    fs.writeFileSync(
      path.join(dir, '.promptci/report.json'),
      reportJson([rawIssue({ locations: [{ filePath: path.join(outside, 'secret.txt'), startLine: 1 }] })]),
    );
    const again = await runReport({ findingId: FINDING.id, scanPath: dir, version: '1', ...sinks });
    expect(again.url).not.toContain('SECRET');
  });

  it('warns when the located file exists but cannot be read, then quotes the evidence', async () => {
    // A directory where the file should be: EISDIR, not a missing path.
    const dir = repo({ 'CLAUDE.md/x': '', '.promptci/report.json': reportJson([rawIssue()]) });
    const { err, sinks } = capture();
    const { url } = await runReport({ findingId: FINDING.id, scanPath: dir, version: '1', ...sinks });
    expect(params(url).get('source')).toBe('write good code (lowercased evidence)');
    expect(err.join('')).toMatch(/could not read CLAUDE\.md \(E/);
  });

  it('stays quiet when the located file is simply gone', async () => {
    const dir = repo({ '.promptci/report.json': reportJson([rawIssue()]) });
    const { err, sinks } = capture();
    await runReport({ findingId: FINDING.id, scanPath: dir, version: '1', ...sinks });
    expect(err).toEqual([]);
  });

  it('errors clearly for an unknown id, a missing report and a malformed report', async () => {
    const dir = repo({ '.promptci/report.json': reportJson([rawIssue()]) });
    const { sinks } = capture();
    await expect(runReport({ findingId: 'nope', scanPath: dir, version: '1', ...sinks })).rejects.toThrow(
      /no finding with id "nope"/,
    );
    await expect(
      runReport({ findingId: FINDING.id, scanPath: dir, report: 'missing.json', version: '1', ...sinks }),
    ).rejects.toThrow(/report file not found.*Run "promptci scan" first/);
    fs.writeFileSync(path.join(dir, 'bad.json'), '{"issues": 3}');
    await expect(
      runReport({ findingId: FINDING.id, scanPath: dir, report: 'bad.json', version: '1', ...sinks }),
    ).rejects.toThrow(/no "issues" array/);
    await expect(
      runReport({ findingId: FINDING.id, scanPath: path.join(dir, 'nope'), version: '1', ...sinks }),
    ).rejects.toThrow(/path does not exist/);
  });
});

// Same approach as score.test.ts: run the compiled binary under a preload that
// patches every network, write and process-spawn entry point, with an empty
// HOME and a fake TTY so the once-a-day update probe WOULD fire if `report`
// were not offline.
const GUARD_SOURCE = `
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dns = require('node:dns');
const cp = require('node:child_process');
const report = (what) => {
  process.stderr.write('GUARD VIOLATION: ' + what + '\\n');
  throw new Error('GUARD VIOLATION: ' + what);
};
const block = (obj, names, label) => {
  for (const n of names) {
    if (typeof obj[n] === 'function') obj[n] = () => report(label + '.' + n);
  }
};
const WRITES = ['writeFile', 'appendFile', 'mkdir', 'rename', 'copyFile', 'cp', 'rm', 'rmdir', 'unlink', 'truncate', 'symlink', 'link'];
block(fs, [...WRITES, ...WRITES.map((n) => n + 'Sync'), 'createWriteStream', 'writeSync', 'mkdtemp', 'mkdtempSync'], 'fs');
block(fs.promises, [...WRITES, 'mkdtemp'], 'fs.promises');
block(http, ['request', 'get'], 'http');
block(https, ['request', 'get'], 'https');
block(net, ['connect', 'createConnection'], 'net');
block(dns, ['lookup', 'resolve'], 'dns');
block(dns.promises, ['lookup', 'resolve'], 'dns.promises');
block(cp, ['spawn', 'exec', 'execFile', 'fork', 'spawnSync', 'execSync', 'execFileSync'], 'child_process');
globalThis.fetch = () => report('fetch');
process.stdout.isTTY = true;
process.stderr.isTTY = true;
`;

describe('promptci offline commands (compiled binary): no network, no writes', () => {
  let scratch: string;
  let guardPath: string;
  let home: string;
  let fixture: string;

  beforeAll(() => {
    if (!fs.existsSync(CLI_PATH)) {
      execSync('pnpm --filter @promptci/core build && pnpm --filter @promptci/cli build', {
        cwd: PROJECT_ROOT,
        stdio: 'pipe',
      });
    }
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-report-guard-'));
    guardPath = path.join(scratch, 'guard.cjs');
    fs.writeFileSync(guardPath, GUARD_SOURCE);
    home = path.join(scratch, 'home');
    fs.mkdirSync(home);
    fixture = path.join(scratch, 'repo');
    fs.cpSync(CONFLICTS_FIXTURE, fixture, { recursive: true });
    const scanned = spawnSync('node', [CLI_PATH, 'scan', '--path', fixture], {
      encoding: 'utf8',
      env: { ...process.env, CI: '1' },
      timeout: 60_000,
    });
    expect(scanned.status).toBe(0);
    return () => fs.rmSync(scratch, { recursive: true, force: true });
  });

  function run(args: string[]) {
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.CI;
    delete env.NO_UPDATE_NOTIFIER;
    delete env.PROMPTCI_NO_UPDATE_NOTIFIER;
    const r = spawnSync('node', ['--require', guardPath, CLI_PATH, ...args], {
      cwd: PROJECT_ROOT,
      env,
      encoding: 'utf8',
      timeout: 30_000,
    });
    return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  }

  it('prints the prefilled URL for a real finding and touches nothing', () => {
    const json = JSON.parse(fs.readFileSync(path.join(fixture, '.promptci', 'report.json'), 'utf8')) as {
      issues: Array<{ id: string; category: string; locations: Array<{ startLine?: number }> }>;
      hiddenHints?: Array<{ id: string; category: string; locations: Array<{ startLine?: number }> }>;
    };
    // A conflict is a cross-reference hint, which a default scan lists under `hiddenHints`: `report` finds it there.
    expect(json.issues.some((i) => i.category === 'conflict')).toBe(false);
    const target = (json.hiddenHints ?? []).find((i) => i.category === 'conflict' && i.locations[0]?.startLine)!;
    expect(target).toBeDefined();
    const reportBefore = fs.readFileSync(path.join(fixture, '.promptci', 'report.json'), 'utf8');

    const { status, stdout, stderr } = run(['report', target.id, '--path', fixture]);
    expect(stderr).not.toContain('GUARD VIOLATION');
    expect(status).toBe(0);
    const url = /https:\/\/github\.com\/\S+/.exec(stdout)![0];
    const p = new URL(url).searchParams;
    expect(p.get('issue-id')).toBe(target.id);
    expect(p.get('finding')).toContain('check (category): conflict');
    expect(p.get('source')).toBeTruthy();
    expect(p.get('version')).toMatch(/^\d+\.\d+\.\d+/);
    expect(url).not.toContain(encodeURIComponent(fixture));
    expect(fs.readFileSync(path.join(fixture, '.promptci', 'report.json'), 'utf8')).toBe(reportBefore);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('explains a check as stable JSON and touches nothing', () => {
    const first = run(['explain', 'vague', '--json']);
    const second = run(['explain', 'vague', '--json']);
    expect(first.status).toBe(0);
    expect(first.stderr).not.toContain('GUARD VIOLATION');
    expect(first.stdout).toBe(second.stdout);
    expect(JSON.parse(first.stdout)).toMatchObject({
      checkId: 'vague',
      defaultSeverity: 'info',
      scoring: 'hint',
      precision: { right: 1, judged: 19, percent: 5.3 },
    });
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('exits 1 and suggests a close check id for an unknown explanation id', () => {
    const result = run(['explain', 'vauge']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('did you mean "vague"');
    expect(result.stderr).not.toContain('GUARD VIOLATION');
  });

  it('positive control: the same guard and environment do trip on `scan` (writes + update probe)', () => {
    const { stderr } = run(['scan', '--path', fixture]);
    expect(stderr).toContain('GUARD VIOLATION');
  });

  it('exits 1 with a message for an unknown id', () => {
    const { status, stderr } = run(['report', 'no-such-finding', '--path', fixture]);
    expect(stderr).not.toContain('GUARD VIOLATION');
    expect(status).toBe(1);
    expect(stderr).toContain('no finding with id "no-such-finding"');
  });
});
