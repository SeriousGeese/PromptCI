import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { PromptCiIssue } from '@promptci/core';
import {
  ANNOTATIONS_PER_LEVEL_PER_STEP,
  SUMMARY_MAX_ROWS,
  annotationRoot,
  codeSpan,
  emitGithubOutput,
  escapeData,
  escapeMarkdown,
  escapeProperty,
  findingsFromBrokenReferences,
  findingsFromIssues,
  formatAnnotation,
  omittedNote,
  planAnnotations,
  renderReviewDiffSummary,
  renderScanSummary,
  sortFindings,
  toAnnotationPath,
  type GithubFinding,
} from '../src/github-output.js';
import { runScan } from '../src/commands/scan.js';
import { runReviewDiff } from '../src/commands/review-diff.js';

/**
 * #468: annotations and the job summary. Finding text and file names are
 * untrusted, so most of this file is about what a hostile finding cannot do.
 */

function finding(over: Partial<GithubFinding> = {}): GithubFinding {
  return { id: 'f1', severity: 'warning', title: 'A title', message: 'A message', ...over };
}

function issue(over: Partial<PromptCiIssue> = {}): PromptCiIssue {
  return {
    id: 'i1',
    severity: 'warning',
    category: 'dead_reference',
    title: 'Broken file reference',
    summary: 'Summary text.',
    filePaths: ['/repo/sub/CLAUDE.md'],
    locations: [{ filePath: '/repo/sub/CLAUDE.md', startLine: 4, endLine: 6 }],
    evidence: [],
    recommendation: 'Fix it.',
    ...over,
  } as PromptCiIssue;
}

/** A workflow command is recognised only at the start of a line. */
function commandLines(text: string): string[] {
  return text.split(/\r?\n|\r/).filter((l) => l.startsWith('::'));
}

describe('workflow-command escaping', () => {
  it('escapes %, CR and LF in message data', () => {
    expect(escapeData('50% done\r\nnext')).toBe('50%25 done%0D%0Anext');
    // % first, so the escapes themselves are not escaped again.
    expect(escapeData('%0A')).toBe('%250A');
  });

  it('additionally escapes : and , in property values', () => {
    expect(escapeProperty('a:b,c%d\ne')).toBe('a%3Ab%2Cc%25d%0Ae');
  });

  it('leaves : and , alone in message data', () => {
    expect(escapeData('a: b, c')).toBe('a: b, c');
  });
});

describe('formatAnnotation', () => {
  it('maps severity to error, warning and notice', () => {
    expect(formatAnnotation(finding({ severity: 'critical' }))).toMatch(/^::error /);
    expect(formatAnnotation(finding({ severity: 'high' }))).toMatch(/^::error /);
    expect(formatAnnotation(finding({ severity: 'warning' }))).toMatch(/^::warning /);
    expect(formatAnnotation(finding({ severity: 'info' }))).toMatch(/^::notice /);
  });

  it('writes file, line, endLine and title as properties', () => {
    expect(formatAnnotation(finding({ file: 'docs/AGENTS.md', line: 3, endLine: 5 }))).toBe(
      '::warning file=docs/AGENTS.md,line=3,endLine=5,title=PromptCI%3A A title::A message',
    );
  });

  it('omits file and line when the finding has none', () => {
    expect(formatAnnotation(finding())).toBe('::warning title=PromptCI%3A A title::A message');
  });

  it('escapes a file name holding property separators and a line break', () => {
    const line = formatAnnotation(finding({ file: 'a,line=1:b\n::error::x.md', line: 2 }));
    expect(line).toBe('::warning file=a%2Cline=1%3Ab%0A%3A%3Aerror%3A%3Ax.md,line=2,title=PromptCI%3A A title::A message');
    expect(line).not.toContain('\n');
  });

  it('keeps a message that tries to start a second command on one line', () => {
    const hostile = 'harmless\n::set-output name=x::y\r\n::stop-commands::tok\r::add-mask::z';
    const line = formatAnnotation(finding({ message: hostile, title: 'T\n::error::injected' }));
    expect(line).not.toMatch(/[\r\n]/);
    expect(commandLines(line)).toEqual([line]);
    expect(line).toBe(
      '::warning title=PromptCI%3A T%0A%3A%3Aerror%3A%3Ainjected::' +
        'harmless%0A::set-output name=x::y%0D%0A::stop-commands::tok%0D::add-mask::z',
    );
  });

  it('cannot end the property list early from the title', () => {
    // An unescaped "::" in a property would end the properties and start the message.
    const line = formatAnnotation(finding({ title: 'x::stop-commands::t', message: 'm' }));
    expect(line.split('::')).toHaveLength(3);
  });
});

describe('annotation paths', () => {
  const root = path.resolve('/repo');

  it('is relative to the workspace root, not the scan path', () => {
    expect(toAnnotationPath(path.resolve('/repo/sub/CLAUDE.md'), path.resolve('/repo/sub'), root)).toBe('sub/CLAUDE.md');
  });

  it('resolves a detector-relative path against the scan path', () => {
    expect(toAnnotationPath('.gitignore', path.resolve('/repo/sub'), root)).toBe('sub/.gitignore');
  });

  it('gives no path for a file outside the workspace', () => {
    expect(toAnnotationPath(path.resolve('/elsewhere/x.md'), path.resolve('/repo/sub'), root)).toBeUndefined();
    expect(toAnnotationPath('../../x.md', path.resolve('/repo/sub'), root)).toBeUndefined();
    expect(toAnnotationPath('', root, root)).toBeUndefined();
  });

  it('uses GITHUB_WORKSPACE when set and the scan path otherwise', () => {
    expect(annotationRoot('/repo/sub', { GITHUB_WORKSPACE: '/repo' })).toBe(path.resolve('/repo'));
    expect(annotationRoot('/repo/sub', {})).toBe('/repo/sub');
    expect(annotationRoot('/repo/sub', { GITHUB_WORKSPACE: '' })).toBe('/repo/sub');
  });

  it('builds a finding from an issue, with line and endLine', () => {
    const [f] = findingsFromIssues([issue()], path.resolve('/repo/sub'), root);
    expect(f).toEqual({
      id: 'i1',
      severity: 'warning',
      title: 'Broken file reference',
      message: 'Summary text.\nFix it.',
      file: 'sub/CLAUDE.md',
      line: 4,
      endLine: 6,
    });
  });

  it('falls back to filePaths and drops lines that are not positive integers', () => {
    const [a] = findingsFromIssues([issue({ locations: [] })], path.resolve('/repo/sub'), root);
    expect(a).toMatchObject({ file: 'sub/CLAUDE.md' });
    expect(a).not.toHaveProperty('line');
    const [b] = findingsFromIssues(
      [issue({ locations: [{ filePath: '/repo/sub/CLAUDE.md', startLine: 0 }] })],
      path.resolve('/repo/sub'),
      root,
    );
    expect(b).not.toHaveProperty('line');
  });

  it('never shows a blocking broken reference as less than an error', () => {
    const [f] = findingsFromBrokenReferences(
      [{ id: 'b1', kind: 'incomplete', severity: 'warning', blocking: true, title: 'T', path: 'AGENTS.md', line: 9, detail: 'D' }],
      root,
      root,
    );
    expect(f).toMatchObject({ severity: 'high', label: 'blocking', file: 'AGENTS.md', line: 9, message: 'D' });
    expect(formatAnnotation(f!)).toMatch(/^::error /);
  });
});

describe('planAnnotations', () => {
  it('names the cap as a constant', () => {
    expect(ANNOTATIONS_PER_LEVEL_PER_STEP).toBe(10);
  });

  it('orders by severity, then file, line, title and id', () => {
    const sorted = sortFindings([
      finding({ id: 'e', severity: 'info' }),
      finding({ id: 'd', severity: 'warning', file: 'b.md', line: 1 }),
      finding({ id: 'c2', severity: 'warning', file: 'a.md', line: 7, title: 'B' }),
      finding({ id: 'c1b', severity: 'warning', file: 'a.md', line: 7, title: 'A' }),
      finding({ id: 'c1a', severity: 'warning', file: 'a.md', line: 7, title: 'A' }),
      finding({ id: 'c0', severity: 'warning', file: 'a.md', line: 2 }),
      finding({ id: 'b', severity: 'high' }),
      finding({ id: 'a', severity: 'critical' }),
    ]);
    expect(sorted.map((f) => f.id)).toEqual(['a', 'b', 'c0', 'c1a', 'c1b', 'c2', 'd', 'e']);
  });

  it('gives the same lines whatever order the findings arrive in', () => {
    const findings = Array.from({ length: 25 }, (_, i) =>
      finding({ id: `w${i}`, file: `f${i % 3}.md`, line: (i * 7) % 11, title: `T${i % 4}` }),
    );
    const reversed = [...findings].reverse();
    expect(planAnnotations(reversed).lines).toEqual(planAnnotations(findings).lines);
  });

  it('caps each level separately and counts what it left out', () => {
    const findings = [
      ...Array.from({ length: 4 }, (_, i) => finding({ id: `h${i}`, severity: 'high', line: i + 1, file: 'a.md' })),
      ...Array.from({ length: 8 }, (_, i) => finding({ id: `c${i}`, severity: 'critical', line: i + 1, file: 'a.md' })),
      ...Array.from({ length: 13 }, (_, i) => finding({ id: `w${i}`, severity: 'warning', line: i + 1, file: 'a.md' })),
      ...Array.from({ length: 3 }, (_, i) => finding({ id: `n${i}`, severity: 'info', line: i + 1, file: 'a.md' })),
    ];
    const plan = planAnnotations(findings);
    const count = (level: string) => plan.lines.filter((l) => l.startsWith(`::${level} `)).length;
    expect(count('error')).toBe(10);
    expect(count('warning')).toBe(10);
    expect(count('notice')).toBe(3);
    expect(plan.annotated).toBe(23);
    expect(plan.omitted).toBe(5);
    expect(plan.omittedByLevel).toEqual({ error: 2, warning: 3, notice: 0 });
    // Critical and high share the error level: all 8 critical are kept, and the 2 dropped are high.
    const errorLines = plan.lines.filter((l) => l.startsWith('::error '));
    expect(errorLines.slice(0, 8).every((l) => /line=[1-8],/.test(l))).toBe(true);
    expect(errorLines.slice(8).map((l) => /line=(\d+)/.exec(l)![1])).toEqual(['1', '2']);
    expect(omittedNote(plan)).toBe(
      '23 of 28 findings are annotated inline. 5 more (2 error, 3 warning) are not: ' +
        'GitHub keeps at most 10 annotations of each level per step.',
    );
  });

  it('has no note when nothing was left out', () => {
    expect(omittedNote(planAnnotations([finding()]))).toBeUndefined();
  });
});

describe('summary Markdown escaping', () => {
  it('escapes pipes, backticks, HTML and Markdown openers', () => {
    expect(escapeMarkdown('a | b `c` <img src=x onerror=1> & [l](u) *b* _i_ ~s~ # h ![i](u) \\')).toBe(
      'a \\| b \\`c\\` &lt;img src=x onerror=1&gt; &amp; \\[l\\](u) \\*b\\* \\_i\\_ \\~s\\~ \\# h \\!\\[i\\](u) \\\\',
    );
  });

  it('folds line breaks into spaces so a cell stays on one row', () => {
    expect(escapeMarkdown('one\r\ntwo\n\n| three | four')).toBe('one two \\| three \\| four');
  });

  it('code-quotes plain text and escapes its pipes', () => {
    expect(codeSpan('docs/a|b.md:3')).toBe('`docs/a\\|b.md:3`');
    expect(codeSpan('<b>.md')).toBe('`<b>.md`');
  });

  it('does not code-quote text that holds a backtick', () => {
    expect(codeSpan('a`b<c>.md\n| x')).toBe('a\\`b&lt;c&gt;.md \\| x');
  });
});

describe('renderScanSummary', () => {
  it('renders the score, the findings table, the top fixes and the cap note', () => {
    const findings = [
      finding({ id: 'a', severity: 'high', title: 'Possible conflict', file: 'AGENTS.md', line: 12 }),
      finding({ id: 'b', severity: 'info', title: 'No file' }),
    ];
    const plan = planAnnotations(Array.from({ length: 12 }, (_, i) => finding({ id: `w${i}` })));
    const md = renderScanSummary({
      healthScore: 72,
      findings,
      topFixes: [{ title: 'Fix the conflict', reason: 'r', suggestedAction: 'Pick one rule.' }],
      plan,
    });
    expect(md).toBe(
      [
        '## PromptCI instruction health',
        '',
        '**Health score: 72/100**',
        '',
        'Findings: 1 high · 1 info',
        '',
        '### Findings',
        '',
        '| Severity | Finding | Location |',
        '| --- | --- | --- |',
        '| high | Possible conflict | `AGENTS.md:12` |',
        '| info | No file |  |',
        '',
        '### Top fixes',
        '',
        '1. **Fix the conflict**: Pick one rule.',
        '',
        '10 of 12 findings are annotated inline. 2 more (2 warning) are not: ' +
          'GitHub keeps at most 10 annotations of each level per step.',
        '',
      ].join('\n'),
    );
  });

  it('says so when there are no findings', () => {
    const md = renderScanSummary({ healthScore: 100, findings: [], topFixes: [] });
    expect(md).toContain('Findings: none');
    expect(md).not.toContain('|');
    expect(md).not.toContain('Top fixes');
  });

  it('lists only new findings when a baseline was loaded', () => {
    const md = renderScanSummary({ healthScore: 90, findings: [finding()], baselinedCount: 7, topFixes: [] });
    expect(md).toContain('New findings: 1 warning');
    expect(md).toContain('7 finding(s) are in the baseline and not listed.');
    expect(md).toContain('### New findings');
  });

  it('stops the table at the row limit and says how many more there are', () => {
    const findings = Array.from({ length: SUMMARY_MAX_ROWS + 4 }, (_, i) => finding({ id: `w${i}`, line: i + 1, file: 'a.md' }));
    const md = renderScanSummary({ healthScore: 10, findings, topFixes: [] });
    expect(md.split('\n').filter((l) => l.startsWith('| warning'))).toHaveLength(SUMMARY_MAX_ROWS);
    expect(md).toContain('4 more are not listed here');
  });

  it('cannot be made to carry HTML, a table break or a link by a finding', () => {
    const md = renderScanSummary({
      healthScore: 50,
      findings: [
        finding({
          title: 'x | y |\n| injected | row |\n<script>alert(1)</script> [click](https://evil.example)',
          file: 'a`b|<img>.md',
          line: 1,
        }),
      ],
      topFixes: [{ title: '</details><h1>big</h1>', reason: '', suggestedAction: '`code` | **bold**\n\n# heading' }],
    });
    expect(md).not.toMatch(/<[a-z/]/i);
    expect(md).not.toContain('[click]');
    const rows = md.split('\n').filter((l) => l.startsWith('|'));
    // Header, separator and exactly one finding row, with no unescaped pipe inside its cells.
    expect(rows).toHaveLength(3);
    expect(rows[2]!.replace(/\\\|/g, '').split('|')).toHaveLength(5);
    expect(md.split('\n').filter((l) => l.startsWith('#'))).toEqual([
      '## PromptCI instruction health',
      '### Findings',
      '### Top fixes',
    ]);
  });
});

describe('renderReviewDiffSummary', () => {
  it('renders the score delta against the base, new findings and broken references', () => {
    const md = renderReviewDiffSummary({
      baseRef: 'origin/main',
      baseScore: 88,
      currentScore: 80,
      newFindings: [finding({ severity: 'high', title: 'Possible conflict', file: 'CLAUDE.md', line: 3 })],
      resolvedCount: 1,
      brokenReferences: [finding({ severity: 'high', label: 'blocking', title: 'Deleted file is still referenced', file: 'AGENTS.md', line: 9 })],
      topFixes: [{ title: 'Fix it', reason: '', suggestedAction: '' }],
    });
    expect(md).toBe(
      [
        '## PromptCI branch review',
        '',
        '**Health score: 88 → 80 (-8)** compared to `origin/main`',
        '',
        'New findings: 1 high · Resolved: 1',
        '',
        '### New findings',
        '',
        '| Severity | Finding | Location |',
        '| --- | --- | --- |',
        '| high | Possible conflict | `CLAUDE.md:3` |',
        '',
        '### References this change breaks',
        '',
        '| Severity | Finding | Location |',
        '| --- | --- | --- |',
        '| blocking | Deleted file is still referenced | `AGENTS.md:9` |',
        '',
        '### Top fixes',
        '',
        '1. **Fix it**',
        '',
      ].join('\n'),
    );
  });

  it('shows a rise with a plus sign and escapes the base ref', () => {
    const md = renderReviewDiffSummary({
      baseRef: 'x`<b>',
      baseScore: 70,
      currentScore: 75,
      newFindings: [],
      resolvedCount: 2,
      brokenReferences: [],
      topFixes: [],
    });
    expect(md).toContain('**Health score: 70 → 75 (+5)** compared to x\\`&lt;b&gt;');
    expect(md).toContain('New findings: none · Resolved: 2');
  });
});

// ---------------------------------------------------------------------------
// Through the commands
// ---------------------------------------------------------------------------

/**
 * Turn on the opt-in `dead-ref` check in `dir`, as a repository does, so the broken links
 * below are reported: one warning each.
 */
async function optInDeadRef(dir: string): Promise<void> {
  await fs.mkdir(path.join(dir, '.promptci'), { recursive: true });
  await fs.writeFile(path.join(dir, '.promptci', 'config.json'), JSON.stringify({ checks: { 'dead-ref': { severity: 'warning' } } }), 'utf-8');
}

/** A CLAUDE.md with `count` broken links: one warning each, more than the cap. */
function manyBrokenLinks(count: number): string {
  const lines = ['# Project', '', '## Files'];
  for (let i = 1; i <= count; i++) lines.push(`- See [doc ${i}](docs/missing-${i}.md) for part ${i}.`);
  return lines.join('\n') + '\n';
}

describe('commands with the GitHub flags', () => {
  let tmpDir: string;
  let summaryFile: string;
  let stdout: string;
  let stderr: string;
  let exitCode: number | undefined;

  beforeEach(async () => {
    tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-gh-test-')));
    summaryFile = path.join(tmpDir, 'step-summary.md');
    stdout = '';
    stderr = '';
    exitCode = undefined;
    vi.spyOn(process, 'exit').mockImplementation((code?: number | string) => {
      exitCode = typeof code === 'number' ? code : 0;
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
    vi.spyOn(console, 'log').mockImplementation((...msg) => {
      stdout += msg.join(' ') + '\n';
    });
    vi.spyOn(console, 'error').mockImplementation((...msg) => {
      stderr += msg.join(' ') + '\n';
    });
    vi.stubEnv('GITHUB_ACTIONS', 'true');
    vi.stubEnv('GITHUB_WORKSPACE', tmpDir);
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function subdirFixture(count: number): Promise<string> {
    const sub = path.join(tmpDir, 'sub');
    await fs.mkdir(sub, { recursive: true });
    await fs.writeFile(path.join(sub, 'CLAUDE.md'), manyBrokenLinks(count), 'utf-8');
    await optInDeadRef(sub);
    return sub;
  }

  async function exists(p: string): Promise<boolean> {
    return fs.access(p).then(() => true, () => false);
  }

  it('scan: annotates the top findings, reports the rest, and uses workspace-relative paths', async () => {
    const sub = await subdirFixture(14);
    await runScan({ crossReferenceHints: true, scanPath: sub, githubAnnotations: true, githubSummary: true });

    const lines = commandLines(stdout);
    const warnings = lines.filter((l) => l.startsWith('::warning '));
    expect(warnings).toHaveLength(ANNOTATIONS_PER_LEVEL_PER_STEP);
    // The scan path is a subdirectory of the workspace: paths carry its prefix.
    expect(warnings.every((l) => l.includes('file=sub/CLAUDE.md,'))).toBe(true);
    expect(stdout).toContain('::warning file=sub/CLAUDE.md,line=4,title=PromptCI%3A Broken file reference%3A missing-1.md::');
    expect(stdout).toMatch(/PromptCI: \d+ of \d+ findings are annotated inline\. \d+ more \(\d+ warning\) are not/);
    expect(commandLines(stderr)).toEqual([]);

    const md = await fs.readFile(summaryFile, 'utf-8');
    expect(md).toContain('## PromptCI instruction health');
    expect(md).toMatch(/\*\*Health score: \d+\/100\*\*/);
    expect(md).toContain('| warning | Broken file reference: missing-14.md | `sub/CLAUDE.md:17` |');
    expect(md).toContain('### Top fixes');
    expect(md).toMatch(/\d+ more \(\d+ warning\) are not: GitHub keeps at most 10 annotations of each level per step\./);
    expect(exitCode).toBeUndefined();
  });

  it('scan: without the flags, inside GitHub Actions, prints no command and writes no summary', async () => {
    // Two identical directories, so neither scan sees the other's .promptci output.
    const plainDir = path.join(tmpDir, 'plain');
    const flagsDir = path.join(tmpDir, 'flags');
    for (const dir of [plainDir, flagsDir]) {
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, 'CLAUDE.md'), manyBrokenLinks(14), 'utf-8');
      await optInDeadRef(dir);
    }

    await runScan({ crossReferenceHints: true, scanPath: plainDir });
    const plain = stdout;
    expect(commandLines(stdout)).toEqual([]);
    expect(commandLines(stderr)).toEqual([]);
    expect(await exists(summaryFile)).toBe(false);

    // With the flags, the only additions are the command lines and the cap note.
    stdout = '';
    await runScan({ crossReferenceHints: true, scanPath: flagsDir, githubAnnotations: true, githubSummary: true });
    const additions = stdout.split('\n').filter((l) => l.startsWith('::') || l.startsWith('PromptCI: '));
    expect(additions.length).toBeGreaterThan(ANNOTATIONS_PER_LEVEL_PER_STEP);
    const rest = stdout
      .split('\n')
      .filter((l) => !additions.includes(l))
      .join('\n');
    expect(rest.replaceAll(flagsDir, plainDir).replaceAll('/flags/', '/plain/')).toBe(plain);
  });

  it('scan --json: stdout stays valid JSON and the commands go to stderr', async () => {
    const sub = await subdirFixture(14);
    await runScan({ crossReferenceHints: true, scanPath: sub, json: true, githubAnnotations: true, githubSummary: true });
    expect(() => JSON.parse(stdout)).not.toThrow();
    expect(commandLines(stdout)).toEqual([]);
    expect(commandLines(stderr).filter((l) => l.startsWith('::warning '))).toHaveLength(10);
    expect(await exists(summaryFile)).toBe(true);
  });

  it('scan --format sarif: stdout stays valid SARIF', async () => {
    const sub = await subdirFixture(2);
    await runScan({ crossReferenceHints: true, scanPath: sub, format: 'sarif', githubAnnotations: true });
    expect((JSON.parse(stdout) as { version: string }).version).toBe('2.1.0');
    expect(commandLines(stderr).length).toBeGreaterThan(0);
  });

  it('scan: the exit code is the same with and without the flags', async () => {
    const sub = await subdirFixture(2);
    await expect(runScan({ crossReferenceHints: true, scanPath: sub, failOn: 'warning' })).rejects.toThrow('process.exit(1)');
    expect(exitCode).toBe(1);
    exitCode = undefined;
    await expect(
      runScan({ crossReferenceHints: true, scanPath: sub, failOn: 'warning', githubAnnotations: true, githubSummary: true }),
    ).rejects.toThrow('process.exit(1)');
    expect(exitCode).toBe(1);
    // The annotations are out before the gate exits.
    expect(commandLines(stdout).length).toBeGreaterThan(0);
    expect(await exists(summaryFile)).toBe(true);
  });

  it('scan: writes the same files with and without the flags', async () => {
    const list = async (dir: string) => (await fs.readdir(dir, { recursive: true })).map(String).sort();
    const a = path.join(tmpDir, 'a');
    const b = path.join(tmpDir, 'b');
    for (const dir of [a, b]) {
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, 'CLAUDE.md'), manyBrokenLinks(3), 'utf-8');
      await optInDeadRef(dir);
    }
    await runScan({ crossReferenceHints: true, scanPath: a });
    await runScan({ crossReferenceHints: true, scanPath: b, githubAnnotations: true, githubSummary: true });
    expect(await list(b)).toEqual(await list(a));
  });

  it('scan --github-summary: does nothing and does not fail when GITHUB_STEP_SUMMARY is unset', async () => {
    vi.stubEnv('GITHUB_STEP_SUMMARY', '');
    const sub = await subdirFixture(2);
    await runScan({ crossReferenceHints: true, scanPath: sub, githubSummary: true });
    expect(exitCode).toBeUndefined();
    expect(await exists(summaryFile)).toBe(false);
    expect(commandLines(stdout)).toEqual([]);
  });

  it('scan --github-summary: appends, keeping what the file already holds', async () => {
    await fs.writeFile(summaryFile, 'earlier step\n', 'utf-8');
    const sub = await subdirFixture(2);
    await runScan({ crossReferenceHints: true, scanPath: sub, githubSummary: true });
    const md = await fs.readFile(summaryFile, 'utf-8');
    expect(md.startsWith('earlier step\n## PromptCI instruction health')).toBe(true);
  });

  it('a summary file that cannot be written is a note, not a failure', async () => {
    await emitGithubOutput({
      annotations: false,
      summary: true,
      stdoutIsReport: false,
      findings: [],
      renderSummary: () => 'x',
      env: { GITHUB_STEP_SUMMARY: path.join(tmpDir, 'no-such-dir', 'summary.md') },
    });
    expect(stderr).toContain('PromptCI: could not write the job summary');
    expect(exitCode).toBeUndefined();
  });

  it('scan with a baseline: annotates only the findings that are not in it', async () => {
    const sub = await subdirFixture(3);
    await runScan({ crossReferenceHints: true, scanPath: sub, baseline: 'baseline.json', updateBaseline: true });
    await fs.appendFile(path.join(sub, 'CLAUDE.md'), '- See [new](docs/brand-new.md).\n', 'utf-8');
    stdout = '';
    await runScan({ crossReferenceHints: true, scanPath: sub, baseline: 'baseline.json', githubAnnotations: true, githubSummary: true });
    // (The second scan also reports the .promptci directory the first one created.)
    const lines = commandLines(stdout);
    expect(lines.filter((l) => l.includes('brand-new.md'))).toHaveLength(1);
    expect(lines.filter((l) => l.includes('missing-'))).toEqual([]);
    const md = await fs.readFile(summaryFile, 'utf-8');
    expect(md).toContain('| warning | Broken file reference: brand-new.md | `sub/CLAUDE.md:7` |');
    expect(md).not.toContain('missing-1.md');
    expect(md).toMatch(/^New findings: /m);
    expect(md).toMatch(/\d+ finding\(s\) are in the baseline and not listed\./);
  });

  describe('review-diff', () => {
    function git(args: string[], cwd: string): string {
      return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
    }

    async function repoWithRegression(): Promise<string> {
      const repo = path.join(tmpDir, 'repo');
      await fs.mkdir(path.join(repo, 'sub'), { recursive: true });
      git(['init', '--initial-branch=main'], repo);
      git(['config', 'user.email', 'test@example.com'], repo);
      git(['config', 'user.name', 'PromptCI Test'], repo);
      git(['config', 'commit.gpgsign', 'false'], repo);
      // The base already has one broken link: it must not be annotated.
      await fs.writeFile(path.join(repo, 'sub', 'CLAUDE.md'), '# Project\n\n## Files\n- See [old](docs/old-missing.md).\n', 'utf-8');
      await optInDeadRef(path.join(repo, 'sub'));
      await optInDeadRef(repo);
      git(['add', '-A'], repo);
      git(['commit', '-m', 'base', '--no-verify'], repo);
      git(['checkout', '-b', 'feature'], repo);
      await fs.appendFile(path.join(repo, 'sub', 'CLAUDE.md'), '- See [new](docs/new-missing.md).\n', 'utf-8');
      git(['add', '-A'], repo);
      git(['commit', '-m', 'head', '--no-verify'], repo);
      vi.stubEnv('GITHUB_WORKSPACE', repo);
      return repo;
    }

    it('annotates new findings only, relative to the workspace, and writes the delta', async () => {
      const repo = await repoWithRegression();
      await runReviewDiff({ crossReferenceHints: true, baseBranch: 'main',
        scanPath: path.join(repo, 'sub'),
        json: false,
        failOnRegression: false,
        githubAnnotations: true,
        githubSummary: true,
      });
      const lines = commandLines(stdout);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^::warning file=sub\/CLAUDE\.md,line=5,title=PromptCI%3A Broken file reference%3A new-missing\.md::/);

      const md = await fs.readFile(summaryFile, 'utf-8');
      expect(md).toContain('## PromptCI branch review');
      expect(md).toMatch(/\*\*Health score: \d+ → \d+ \([+-]\d+\)\*\* compared to `main`/);
      expect(md).toContain('New findings: 1 warning · Resolved: 0');
      expect(md).toContain('| warning | Broken file reference: new-missing.md | `sub/CLAUDE.md:5` |');
      expect(md).not.toContain('old-missing');
      expect(exitCode).toBeUndefined();
    });

    it('--json: stdout stays valid JSON, commands go to stderr, and the gate still exits 1', async () => {
      const repo = await repoWithRegression();
      await expect(
        runReviewDiff({ crossReferenceHints: true, baseBranch: 'main',
          scanPath: path.join(repo, 'sub'),
          json: true,
          failOnRegression: true,
          githubAnnotations: true,
          githubSummary: true,
        }),
      ).rejects.toThrow('process.exit(1)');
      expect(exitCode).toBe(1);
      expect((JSON.parse(stdout) as { newIssuesCount: number }).newIssuesCount).toBe(1);
      expect(commandLines(stderr)).toHaveLength(1);
    });

    it('without the flags prints no command and writes no summary', async () => {
      const repo = await repoWithRegression();
      await runReviewDiff({ crossReferenceHints: true, baseBranch: 'main', scanPath: path.join(repo, 'sub'), json: false, failOnRegression: false });
      expect(commandLines(stdout)).toEqual([]);
      expect(commandLines(stderr)).toEqual([]);
      expect(await exists(summaryFile)).toBe(false);
    });
  });
});
