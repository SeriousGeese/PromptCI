/**
 * #493: an inline `promptci-ignore` can carry `until=YYYY-MM-DD`, judged against
 * the scan date the caller passes (`asOf`) with the same 90-day limit as a
 * `checks` deferral (#491). Hiding a finding of a security check takes one:
 * without it the finding is reported (since 0.6.0) and every scan says so.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  UNDATED_SECURITY_IGNORE_CUTOVER,
  applySuppressions,
  blankFileFindingSuppressions,
  buildValidationIssues,
  ignoreNotes,
  parseSuppressions,
  resolveSuppressions,
} from '../src/suppression.js';
import { MAX_DEFERRAL_DAYS, daysUntil } from '../src/check-overrides.js';
import { scan } from '../src/scan.js';
import { generateJsonReport, generateMarkdownReport } from '../src/report.js';
import type { InstructionFile, IssueCategory, PromptCiIssue, ScanReport } from '../src/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(HERE, '../../../examples');
const FIXTURE = path.join(EXAMPLES, 'fixture-ignore-until');
const CLEAN = path.join(EXAMPLES, 'fixture-ignore-until-clean');

const FILE = '/repo/AGENTS.md';
// Ids the rule registry maps to a security check and to one that is not.
const SECRET = 'inline-secret-0123456789ab';
const VAGUE = 'vague-0123456789ab';
// The fixture's findings: both hidden-text checks are security checks.
const OVERRIDE = 'instruction-hidden-text-instruction-override';
const CONCEAL = 'instruction-hidden-text-conceal-from-user';

function makeFile(content: string, filePath = FILE): InstructionFile {
  const lines = content.split('\n');
  return {
    path: filePath,
    relativePath: path.basename(filePath),
    fileType: 'agents',
    content,
    sections: [{ id: 's', filePath, startLine: 1, endLine: lines.length, text: content, normalizedText: content.toLowerCase() }],
    lineCount: lines.length,
    charCount: content.length,
    estimatedTokens: 1,
  } as InstructionFile;
}

function issue(id: string, category: IssueCategory, line = 3): PromptCiIssue {
  return {
    id,
    severity: 'high',
    category,
    title: 't',
    summary: 's',
    filePaths: [FILE],
    locations: [{ filePath: FILE, startLine: line }],
    evidence: [],
    recommendation: 'r',
    confidence: 1,
  };
}

/** One annotation on line 1 of a three-line file, with the given comment body after the category. */
const annotated = (category: string, body: string) => parseSuppressions([makeFile(`<!-- promptci-ignore: ${category} ${body} -->\n\ntext`)]);
const securityIgnore = (until?: string) => annotated('security', `${until === undefined ? '' : `until=${until} `}reason: Rotating the key.`);

describe('parsing until=', () => {
  it('reads the date before the reason, on its own line, and after the reason', () => {
    expect(annotated('security', 'until=2027-01-31 reason: Rotating the key.')[0]).toMatchObject({
      valid: true,
      until: '2027-01-31',
      reason: 'Rotating the key.',
    });
    expect(annotated('security', '\n     reason: Rotating the key.\n     until=2027-01-31')[0]).toMatchObject({
      valid: true,
      until: '2027-01-31',
      reason: 'Rotating the key.',
    });
    expect(annotated('security', 'reason: Rotating the key. until=2027-01-31')[0]).toMatchObject({ valid: true, until: '2027-01-31' });
  });

  it('leaves an annotation with no until as it was', () => {
    const [annotation] = annotated('security', 'reason: Rotating the key.');
    expect(annotation).toMatchObject({ valid: true, reason: 'Rotating the key.' });
    expect(annotation).not.toHaveProperty('until');
  });

  it('does not take a word that merely ends in "until=" or the word "until" in a reason', () => {
    expect(annotated('security', 'reason: Kept until the audit.')[0]).not.toHaveProperty('until');
    expect(annotated('security', 'reason: See wait_until=2027-01-31 in the runbook.')[0]).not.toHaveProperty('until');
  });

  it('reads it on a range annotation', () => {
    const [annotation] = parseSuppressions([
      makeFile('<!-- promptci-ignore-start: security until=2027-01-31\n     reason: Drill text. -->\ntext\n<!-- promptci-ignore-end -->'),
    ]);
    expect(annotation).toMatchObject({ valid: true, until: '2027-01-31', startLine: 1, endLine: 4 });
  });

  it('reads it on an exact-finding annotation, and the line is still blanked for the detectors', () => {
    const line = `<!-- promptci-ignore: finding/${SECRET} until=2027-01-31 reason: Rotating the key. -->`;
    const file = makeFile(`${line}\n\ntext`);
    expect(parseSuppressions([file])[0]).toMatchObject({ valid: true, findingId: SECRET, until: '2027-01-31', reason: 'Rotating the key.' });
    expect(blankFileFindingSuppressions(file)).toBe(`${' '.repeat(line.length)}\n\ntext`);
  });

  it.each(['2027-02-30', '2027-2-3', 'tomorrow', '', '2027-01-31T00:00:00Z', '31-01-2027'])(
    'a malformed date (%j) makes the annotation invalid: it hides nothing and is reported',
    (bad) => {
      const annotations = securityIgnore(bad);
      expect(annotations[0]).toMatchObject({ valid: false });
      expect(annotations[0]).not.toHaveProperty('until');
      const [finding] = buildValidationIssues(annotations);
      expect(finding).toMatchObject({ severity: 'warning', category: 'structure', title: 'Invalid promptci-ignore annotation' });
      expect(finding!.summary).toBe(
        `promptci-ignore has until="${bad}", which is not a calendar date written YYYY-MM-DD (UTC). The annotation hides nothing until the date is corrected.`,
      );
      expect(finding!.recommendation).toContain('until=YYYY-MM-DD');
      // With or without a scan date, and for a finding that is not a security one too.
      for (const asOf of [undefined, '2027-01-15']) {
        const result = resolveSuppressions([issue(SECRET, 'security'), issue(VAGUE, 'security')], annotations, { asOf });
        expect(result.suppressed).toEqual([]);
        expect(result.active.map((i) => i.id)).toEqual([SECRET, VAGUE]);
        expect(result.ignores).toBeUndefined();
      }
    },
  );

  it('a malformed date on an exact-finding annotation is reported the same way', () => {
    const annotations = parseSuppressions([makeFile(`<!-- promptci-ignore: finding/${SECRET} until=2027-13-01 reason: Rotating the key. -->\n\ntext`)]);
    expect(annotations[0]).toMatchObject({ valid: false });
    expect(annotations[0]).not.toHaveProperty('findingId');
    expect(buildValidationIssues(annotations)[0]!.summary).toContain('until="2027-13-01"');
    expect(resolveSuppressions([issue(SECRET, 'security')], annotations, { asOf: '2027-01-15' }).suppressed).toEqual([]);
  });

  it('an annotation with no reason is still reported for the reason, whatever its date', () => {
    const [finding] = buildValidationIssues(annotated('security', 'until=2027-01-31'));
    expect(finding!.summary).toContain('missing a required "reason:" field');
  });
});

describe('a security finding under a dated ignore', () => {
  const secret = [issue(SECRET, 'security')];

  it('is hidden while the date holds, the last day included', () => {
    for (const asOf of ['2027-01-15', '2027-01-31']) {
      const result = resolveSuppressions(secret, securityIgnore('2027-01-31'), { asOf });
      expect(result.suppressed).toEqual(secret);
      expect(result.active).toEqual([]);
      expect(result.ignores).toEqual({
        asOf,
        dated: [{ file: 'AGENTS.md', line: 1, until: '2027-01-31', daysLeft: daysUntil('2027-01-31', asOf), findings: [SECRET] }],
      });
    }
  });

  it('is reported again the day after: the ignore has lapsed', () => {
    const result = resolveSuppressions(secret, securityIgnore('2027-01-31'), { asOf: '2027-02-01' });
    expect(result.active).toEqual(secret);
    expect(result.suppressed).toEqual([]);
    expect(result.ignores).toEqual({
      asOf: '2027-02-01',
      notApplied: [{ file: 'AGENTS.md', line: 1, until: '2027-01-31', why: 'lapsed', findings: [SECRET] }],
    });
    expect(ignoreNotes(result.ignores)).toEqual(['promptci-ignore at AGENTS.md:1 lapsed on 2027-01-31: 1 finding it covered is reported']);
  });

  it(`is hidden with a date exactly ${MAX_DEFERRAL_DAYS} days ahead, and not with one a day further`, () => {
    // 2027-01-15 + 90 days = 2027-04-15.
    expect(daysUntil('2027-04-15', '2027-01-15')).toBe(MAX_DEFERRAL_DAYS);
    expect(resolveSuppressions(secret, securityIgnore('2027-04-15'), { asOf: '2027-01-15' }).suppressed).toEqual(secret);

    const result = resolveSuppressions(secret, securityIgnore('2027-04-16'), { asOf: '2027-01-15' });
    expect(result.active).toEqual(secret);
    expect(result.ignores).toEqual({
      asOf: '2027-01-15',
      notApplied: [{ file: 'AGENTS.md', line: 1, until: '2027-04-16', why: 'too-far', daysAhead: 91, findings: [SECRET] }],
    });
    expect(ignoreNotes(result.ignores)).toEqual([
      'promptci-ignore at AGENTS.md:1 has until=2027-04-16, 91 days after the scan date 2027-01-15: an ignore can run at most 90 days, so 1 finding it covered is reported',
    ]);
  });

  it('is not hidden when the caller gives no scan date, and the report says so instead of the scan failing', () => {
    const result = resolveSuppressions(secret, securityIgnore('2027-01-31'));
    expect(result.active).toEqual(secret);
    expect(result.ignores).toEqual({ notApplied: [{ file: 'AGENTS.md', line: 1, until: '2027-01-31', why: 'no-scan-date', findings: [SECRET] }] });
    expect(ignoreNotes(result.ignores)).toEqual([
      'promptci-ignore at AGENTS.md:1 has until=2027-01-31, and the scan was given no scan date (asOf) to judge it against, so 1 finding it covered is reported',
    ]);
    expect(applySuppressions(secret, securityIgnore('2027-01-31')).active).toEqual(secret);
    expect(applySuppressions(secret, securityIgnore('2027-01-31'), '2027-01-15').suppressed).toEqual(secret);
  });

  it('says so when the days are running out', () => {
    const note = (asOf: string) => ignoreNotes(resolveSuppressions(secret, securityIgnore('2027-01-31'), { asOf }).ignores);
    expect(note('2027-01-16')).toEqual([]);
    expect(note('2027-01-17')).toEqual(['promptci-ignore at AGENTS.md:1 ends on 2027-01-31 (14 days left)']);
    expect(note('2027-01-31')).toEqual(['promptci-ignore at AGENTS.md:1 ends on 2027-01-31 (ends today)']);
  });

  it('rejects a malformed scan date', () => {
    expect(() => resolveSuppressions(secret, securityIgnore('2027-01-31'), { asOf: '2027-1-15' })).toThrow(
      'asOf must be a calendar date written YYYY-MM-DD (UTC), not "2027-1-15"',
    );
  });

  it('a lapsed ignore that covers nothing is still listed, so it can be removed', () => {
    const result = resolveSuppressions([], securityIgnore('2027-01-31'), { asOf: '2027-02-01' });
    expect(result.ignores?.notApplied).toEqual([{ file: 'AGENTS.md', line: 1, until: '2027-01-31', why: 'lapsed', findings: [] }]);
    expect(ignoreNotes(result.ignores)).toEqual(['promptci-ignore at AGENTS.md:1 lapsed on 2027-01-31: it hides nothing']);
  });
});

describe('a security finding under an ignore with no until', () => {
  const secret = [issue(SECRET, 'security')];

  it('is reported, and the ignore is listed with a note that names the fix and the cutover', () => {
    for (const asOf of [undefined, '2027-01-15']) {
      const result = resolveSuppressions(secret, securityIgnore(), { asOf });
      expect(result.active).toEqual(secret);
      expect(result.suppressed).toEqual([]);
      expect(result.ignores).toEqual({ undatedSecurity: [{ file: 'AGENTS.md', line: 1, findings: [SECRET] }] });
      expect(UNDATED_SECURITY_IGNORE_CUTOVER).toBe('0.6.0');
      expect(ignoreNotes(result.ignores)).toEqual([
        'promptci-ignore at AGENTS.md:1 has no end date, so 1 security finding it covers is reported: to hide it, add until=YYYY-MM-DD, ' +
          'at most 90 days ahead (required since 0.6.0)',
      ]);
    }
  });

  it('goes by the check, not the category the annotation names: `all` and an exact finding id need a date too', () => {
    const all = resolveSuppressions(secret, annotated('all', 'reason: Generated file.'));
    expect(all.active).toEqual(secret);
    expect(all.ignores?.undatedSecurity).toHaveLength(1);
    const exact = parseSuppressions([makeFile(`<!-- promptci-ignore: finding/${SECRET} reason: Rotating the key. -->\n\ntext`)]);
    expect(resolveSuppressions(secret, exact).active).toEqual(secret);
    expect(resolveSuppressions(secret, exact).ignores?.undatedSecurity).toEqual([{ file: 'AGENTS.md', line: 1, findings: [SECRET] }]);
    expect(applySuppressions(secret, exact, '2027-01-15')).toEqual({ active: secret, suppressed: [] });
  });

  it('an undated `all` still hides the other findings in its scope', () => {
    const vague = issue(VAGUE, 'vague_guidance');
    const result = resolveSuppressions([...secret, vague], annotated('all', 'reason: Generated file.'));
    expect(result.active).toEqual(secret);
    expect(result.suppressed).toEqual([vague]);
    expect(result.ignores).toEqual({ undatedSecurity: [{ file: 'AGENTS.md', line: 1, findings: [SECRET] }] });
  });

  it('lists every undated ignore that covers the finding, and says "are" for more than one finding', () => {
    const other = issue('inline-secret-ba9876543210', 'security');
    const two = parseSuppressions([
      makeFile('<!-- promptci-ignore: all reason: Generated file. -->\n<!-- promptci-ignore: security reason: Rotating the key. -->\ntext'),
    ]);
    const result = resolveSuppressions([...secret, other], two);
    expect(result.ignores?.undatedSecurity).toEqual([
      { file: 'AGENTS.md', line: 1, findings: [SECRET, other.id] },
      { file: 'AGENTS.md', line: 2, findings: [SECRET, other.id] },
    ]);
    expect(ignoreNotes(result.ignores)[0]).toContain('so 2 security findings it covers are reported: to hide them, add until=');
  });

  it('is hidden, with no note, when an ignore with a date that holds covers it too', () => {
    const both = parseSuppressions([
      makeFile('<!-- promptci-ignore: all reason: Generated file. -->\n<!-- promptci-ignore: security until=2027-01-31 reason: Rotating the key. -->\ntext'),
    ]);
    const result = resolveSuppressions(secret, both, { asOf: '2027-01-15' });
    expect(result.suppressed).toEqual(secret);
    expect(result.ignores).toEqual({
      asOf: '2027-01-15',
      dated: [{ file: 'AGENTS.md', line: 2, until: '2027-01-31', daysLeft: 16, findings: [SECRET] }],
    });
    // Once that date has lapsed nothing hides it, and both are listed.
    const later = resolveSuppressions(secret, both, { asOf: '2027-02-01' });
    expect(later.active).toEqual(secret);
    expect(later.ignores?.undatedSecurity).toEqual([{ file: 'AGENTS.md', line: 1, findings: [SECRET] }]);
    expect(later.ignores?.notApplied).toEqual([{ file: 'AGENTS.md', line: 2, until: '2027-01-31', why: 'lapsed', findings: [SECRET] }]);
  });
});

describe('a finding that is not a security one', () => {
  const vague = [issue(VAGUE, 'vague_guidance')];
  const ignore = (until?: string) => annotated('vague_guidance', `${until === undefined ? '' : `until=${until} `}reason: Under review.`);

  it('is hidden by an ignore with no until, with nothing to report: unchanged', () => {
    const result = resolveSuppressions(vague, ignore(), { asOf: '2027-01-15' });
    expect(result).toEqual({ active: [], suppressed: vague });
    expect(ignoreNotes(result.ignores)).toEqual([]);
  });

  it('honours until the same way: held, lapsed, too far ahead, no scan date', () => {
    expect(resolveSuppressions(vague, ignore('2027-01-31'), { asOf: '2027-01-15' })).toEqual({
      active: [],
      suppressed: vague,
      ignores: { asOf: '2027-01-15', dated: [{ file: 'AGENTS.md', line: 1, until: '2027-01-31', daysLeft: 16, findings: [VAGUE] }] },
    });
    expect(resolveSuppressions(vague, ignore('2027-01-31'), { asOf: '2027-02-01' }).active).toEqual(vague);
    expect(resolveSuppressions(vague, ignore('2027-06-01'), { asOf: '2027-01-15' }).ignores?.notApplied?.[0]).toMatchObject({ why: 'too-far', daysAhead: 137 });
    expect(resolveSuppressions(vague, ignore('2027-01-31')).ignores?.notApplied?.[0]).toMatchObject({ why: 'no-scan-date' });
  });
});

describe('allows', () => {
  it('keeps an annotation from hiding, or being credited with, a finding it is not allowed to cover', () => {
    const result = resolveSuppressions([issue(SECRET, 'security')], securityIgnore('2027-01-31'), { asOf: '2027-01-15', allows: () => false });
    expect(result.active.map((i) => i.id)).toEqual([SECRET]);
    expect(result.ignores?.dated).toEqual([{ file: 'AGENTS.md', line: 1, until: '2027-01-31', daysLeft: 16, findings: [] }]);
  });
});

describe('scan: examples/fixture-ignore-until', () => {
  // AGENTS.md: L14 `security until=2027-03-01`, L21 `security` with no until,
  // L28 `vague_guidance until=2027-03-01`.
  const ids = (issues: PromptCiIssue[] | undefined) => (issues ?? []).map((i) => i.id);
  const withPrefix = (list: string[], prefix: string) => list.filter((id) => id.startsWith(prefix));
  const idOf = (report: ScanReport, prefix: string) =>
    [...ids(report.issues), ...ids(report.suppressedIssues)].find((id) => id.startsWith(prefix))!;

  it('while the dates hold: the dated ignores hide their findings, and the undated security one does not', async () => {
    const report = await scan({ repoPath: FIXTURE, asOf: '2027-01-15' });
    const override = idOf(report, OVERRIDE);
    const conceal = idOf(report, CONCEAL);
    const vague = idOf(report, 'vague-');
    expect(ids(report.suppressedIssues).sort()).toEqual([override, vague].sort());
    expect(withPrefix(ids(report.issues), 'instruction-hidden-text')).toEqual([conceal]);
    expect(ids(report.issues)).not.toContain(vague);
    expect(report.ignores).toEqual({
      asOf: '2027-01-15',
      dated: [
        { file: 'AGENTS.md', line: 14, until: '2027-03-01', daysLeft: 45, findings: [override] },
        { file: 'AGENTS.md', line: 28, until: '2027-03-01', daysLeft: 45, findings: [vague] },
      ],
      undatedSecurity: [{ file: 'AGENTS.md', line: 21, findings: [conceal] }],
    });
    expect(ignoreNotes(report.ignores)).toEqual([
      'promptci-ignore at AGENTS.md:21 has no end date, so 1 security finding it covers is reported: to hide it, add until=YYYY-MM-DD, ' +
        'at most 90 days ahead (required since 0.6.0)',
    ]);
  });

  it('after until: the dated ignores hide nothing, and the findings are reported and scored', async () => {
    const held = await scan({ repoPath: FIXTURE, asOf: '2027-03-01' });
    const report = await scan({ repoPath: FIXTURE, asOf: '2027-03-02' });
    const override = idOf(report, OVERRIDE);
    const vague = idOf(report, 'vague-');
    expect(ids(held.issues)).not.toContain(override);
    expect(ids(report.issues)).toContain(override);
    expect(ids(report.issues)).toContain(vague);
    expect(report.issues.find((i) => i.id === override)!.severity).toBe('high');
    expect(report.healthScore).toBeLessThan(held.healthScore);
    expect(ids(report.suppressedIssues)).toEqual([]);
    expect(ids(report.issues)).toContain(idOf(report, CONCEAL));
    expect(report.ignores?.notApplied).toEqual([
      { file: 'AGENTS.md', line: 14, until: '2027-03-01', why: 'lapsed', findings: [override] },
      { file: 'AGENTS.md', line: 28, until: '2027-03-01', why: 'lapsed', findings: [vague] },
    ]);
    expect(report.ignores?.dated).toBeUndefined();
    expect(report.ignores?.undatedSecurity).toHaveLength(1);
  });

  it('more than 90 days before until: the dated ignores hide nothing, and the report says why', async () => {
    const report = await scan({ repoPath: FIXTURE, asOf: '2026-11-01' });
    expect(ids(report.issues)).toContain(idOf(report, OVERRIDE));
    expect(report.ignores?.notApplied?.map(({ why, daysAhead }) => ({ why, daysAhead }))).toEqual([
      { why: 'too-far', daysAhead: 120 },
      { why: 'too-far', daysAhead: 120 },
    ]);
    expect(ignoreNotes(report.ignores)[0]).toBe(
      'promptci-ignore at AGENTS.md:14 has until=2027-03-01, 120 days after the scan date 2026-11-01: an ignore can run at most 90 days, so 1 finding it covered is reported',
    );
  });

  it('with no scan date the scan does not fail: the dated ignores hide nothing', async () => {
    const report = await scan({ repoPath: FIXTURE });
    expect(ids(report.issues)).toContain(idOf(report, OVERRIDE));
    expect(report.ignores?.asOf).toBeUndefined();
    expect(report.ignores?.notApplied?.map((entry) => entry.why)).toEqual(['no-scan-date', 'no-scan-date']);
    expect(report.ignores?.undatedSecurity).toHaveLength(1);
  });

  it('the same files and the same scan date give the same report', async () => {
    const strip = (report: ScanReport) => ({ ...report, generatedAt: '' });
    const first = await scan({ repoPath: FIXTURE, asOf: '2027-02-20' });
    const second = await scan({ repoPath: FIXTURE, asOf: '2027-02-20' });
    expect(strip(second)).toEqual(strip(first));
  });

  it('report.json carries the block, and the Markdown report has a section with the notes', async () => {
    const report = await scan({ repoPath: FIXTURE, asOf: '2027-02-20' });
    expect(JSON.parse(generateJsonReport(report)).ignores).toEqual(report.ignores);
    const markdown = generateMarkdownReport(report);
    expect(markdown).toContain('## Ignore end dates');
    expect(markdown).toContain('(2027-02-20 for this scan)');
    expect(markdown).toContain('> **Note:** promptci-ignore at AGENTS.md:14 ends on 2027-03-01 (9 days left).');
    expect(markdown).toContain('> **Note:** promptci-ignore at AGENTS.md:21 has no end date, so 1 security finding it covers is reported');
    expect(markdown).toContain(`- \`AGENTS.md\` L14: until 2027-03-01 (9 days left), hides \`${idOf(report, OVERRIDE)}\``);
    expect(markdown).toContain(`- \`AGENTS.md\` L21: no end date, does not hide \`${idOf(report, CONCEAL)}\``);

    const lapsed = generateMarkdownReport(await scan({ repoPath: FIXTURE, asOf: '2027-03-02' }));
    expect(lapsed).toContain('> **Note:** promptci-ignore at AGENTS.md:14 lapsed on 2027-03-01: 1 finding it covered is reported.');
    expect(lapsed).toContain('`AGENTS.md` L14: until 2027-03-01, not applied (lapsed); would hide');
  });
});

describe('scan: examples/fixture-ignore-until-clean stays clean', () => {
  it('an undated ignore on a finding that is not a security one reports nothing new, on any date or none', async () => {
    const strip = (report: ScanReport) => ({ ...report, generatedAt: '' });
    const undated = await scan({ repoPath: CLEAN });
    expect(undated.ignores).toBeUndefined();
    expect(undated.suppressedIssues).toHaveLength(1);
    expect(undated.suppressedIssues![0]!.category).toBe('vague_guidance');
    expect(undated.issues.filter((i) => i.category === 'security' || i.category === 'structure')).toEqual([]);
    expect(ignoreNotes(undated.ignores)).toEqual([]);
    expect(generateMarkdownReport(undated)).not.toContain('Ignore end dates');
    expect(JSON.parse(generateJsonReport(undated))).not.toHaveProperty('ignores');
    for (const asOf of ['2026-01-01', '2027-03-02', '2031-07-04']) {
      expect(strip(await scan({ repoPath: CLEAN, asOf }))).toEqual(strip(undated));
    }
  });
});
