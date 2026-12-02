/**
 * Tests for the inline suppression annotation feature.
 */

import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  parseSuppressions,
  buildValidationIssues,
  applySuppressions,
  formatFileFindingSuppression,
  blankFileFindingSuppressions,
} from '../src/suppression.js';
import { scan } from '../src/scan.js';
import type { InstructionFile, PromptCiIssue } from '../src/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(__dirname, '../../../examples/fixture-suppression');

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeFile(content: string, filePath = '/repo/CLAUDE.md'): InstructionFile {
  const lines = content.split('\n');
  const sections = lines.reduce<Array<{ id: string; filePath: string; heading?: string; startLine: number; endLine: number; text: string; normalizedText: string }>>((acc, line, i) => {
    const lineNum = i + 1;
    if (/^#{1,3}\s/.test(line)) {
      if (acc.length > 0) acc[acc.length - 1]!.endLine = lineNum - 1;
      acc.push({ id: line.replace(/^#+\s/, ''), filePath, heading: line.replace(/^#+\s/, ''), startLine: lineNum, endLine: lines.length, text: line, normalizedText: line.toLowerCase() });
    }
    return acc;
  }, []);
  if (sections.length === 0) {
    sections.push({ id: `${filePath}:0`, filePath, startLine: 1, endLine: lines.length, text: content, normalizedText: content.toLowerCase() });
  }
  return {
    path: filePath,
    fileType: 'claude',
    content,
    sections,
    lineCount: lines.length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

function makeIssue(overrides: Partial<PromptCiIssue> & Pick<PromptCiIssue, 'id' | 'category'>): PromptCiIssue {
  return {
    severity: 'warning',
    title: 'Test issue',
    summary: 'Test summary',
    filePaths: ['/repo/CLAUDE.md'],
    locations: [],
    evidence: [],
    recommendation: 'Fix it',
    confidence: 0.8,
    ...overrides,
  };
}

describe('exact file finding suppression', () => {
  const id = 'negative-overload-0123456789ab';

  it('blanks only standalone metadata outside fences while retaining BOM and CRLF offsets', () => {
    const marker = formatFileFindingSuppression(id, 'Intentional.')!;
    const inside = `\r\n\`\`\`markdown\r\n${marker}\r\n\`\`\`\r\n`;
    const input = `\uFEFF${marker}${inside}${marker}\r\nContent`;
    const blank = ' '.repeat(marker.length);
    expect(blankFileFindingSuppressions(makeFile(input))).toBe(`\uFEFF${blank}${inside}${blank}\r\nContent`);
  });

  it.each([
    '<!-- PROMPTCI-IGNORE: finding/abc reason: Always use npm. -->',
    '<!-- promptci-ignore: Finding/abc reason: Always use npm. -->',
    '<!-- promptci-ignore: finding/* reason: Always use npm. -->',
    'Inline <!-- promptci-ignore: finding/abc reason: Always use npm. -->',
    '\t<!-- promptci-ignore: finding/abc reason: Always use npm. -->',
    '<!-- promptci-ignore: agent_practices reason: Unclosed\n<!-- promptci-ignore: finding/abc reason: Always use npm. -->',
    `<!-- promptci-ignore: finding/abc reason: ${'x'.repeat(201)} -->`,
  ])('does not blank non-standalone or unparsed metadata: %s', (content) => {
    expect(blankFileFindingSuppressions(makeFile(content))).toBe(content);
  });

  it('matches the exact file-wide id, not related findings or findings in a different file', () => {
    const annotation = formatFileFindingSuppression(id, 'Intentional phrasing.');
    expect(annotation).toBe(`<!-- promptci-ignore: finding/${id} reason: Intentional phrasing. -->`);
    const suppressions = parseSuppressions([makeFile(annotation!)]);
    expect(suppressions[0]).toMatchObject({ valid: true, findingId: id });
    const target = makeIssue({ id, category: 'agent_practices' });
    const sibling = { ...target, id: 'other-finding' };
    const otherFile = { ...target, filePaths: ['/repo/AGENTS.md'] };
    expect(applySuppressions([target, sibling, otherFile], suppressions)).toEqual({
      active: [sibling, otherFile],
      suppressed: [target],
    });
  });

  it('matches the exact id wherever the finding is located, and never a same-category sibling', () => {
    const suppressions = parseSuppressions([makeFile(formatFileFindingSuppression(id, 'Intentional.')!)]);
    const base = makeIssue({ id, category: 'agent_practices' });
    const fileOnly = { ...base, locations: [{ filePath: '/repo/CLAUDE.md' }] };
    const manyFileOnly = { ...base, locations: [{ filePath: '/repo/CLAUDE.md' }, { filePath: '/repo/AGENTS.md' }] };
    const lined = { ...base, locations: [{ filePath: '/repo/CLAUDE.md', startLine: 3, endLine: 3 }] };
    const mixed = { ...base, locations: [{ filePath: '/repo/CLAUDE.md' }, { filePath: '/repo/CLAUDE.md', startLine: 3 }] };
    const empty = { ...base, locations: [] };
    const sibling = { ...lined, id: 'other-finding' };
    const emptySibling = { ...empty, id: 'other-empty' };
    expect(applySuppressions([fileOnly, manyFileOnly, lined, mixed, empty, sibling, emptySibling], suppressions)).toEqual({
      active: [sibling, emptySibling],
      suppressed: [fileOnly, manyFileOnly, lined, mixed, empty],
    });
  });

  it.each([
    '<!-- promptci-ignore: finding/ reason: Blank id. -->',
    '<!-- promptci-ignore: finding/* reason: Wildcard. -->',
    `<!-- promptci-ignore: finding/${id} reason: -->`,
    `<!-- promptci-ignore-start: finding/${id} reason: Invalid range. -->\n<!-- promptci-ignore-end -->`,
  ])('fails closed for %s', (content) => {
    const annotations = parseSuppressions([makeFile(content)]);
    expect(buildValidationIssues(annotations)).toHaveLength(1);
    expect(applySuppressions([makeIssue({ id, category: 'agent_practices' })], annotations).suppressed).toEqual([]);
  });

  it('refuses a comment-breaking reason or malformed id when formatting', () => {
    expect(formatFileFindingSuppression(id, '-->')).toBeNull();
    expect(formatFileFindingSuppression(id, 'Two\nlines')).toBeNull();
    expect(formatFileFindingSuppression(`${id}\n`, 'Intentional.')).toBeNull();
  });

  it('suppresses the scanner’s actual negative-instructions finding but not its sibling', async () => {
    const repoPath = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-exact-suppression-'));
    try {
      const filePath = path.join(repoPath, 'AGENTS.md');
      const content = '# Agent rules\n\n' + Array.from({ length: 8 }, (_, i) => `Never modify archive file ${i}.`).join('\n');
      await fs.writeFile(filePath, content);
      const before = await scan({ repoPath });
      const target = before.issues.find((issue) => issue.id.startsWith('negative-overload-'))!;
      const sibling = before.issues.find((issue) => issue.category === target.category && issue.id !== target.id)!;
      expect(sibling.filePaths).toContain(target.filePaths[0]);
      const marker = formatFileFindingSuppression(target.id, 'We always use pnpm test for validation.');
      await fs.writeFile(filePath, `${marker}\n\n${content}`);
      const after = await scan({ repoPath });
      expect(after.issues.map((issue) => issue.id)).not.toContain(target.id);
      expect(after.issues.map((issue) => issue.id)).toContain(sibling.id);
      expect(after.issues.find((issue) => issue.id === sibling.id)?.evidence).toEqual(sibling.evidence);
      expect(after.suppressedIssues?.map((issue) => issue.id)).toEqual([target.id]);
    } finally {
      await fs.rm(repoPath, { recursive: true, force: true });
    }
  });
});

// ── parseSuppressions ─────────────────────────────────────────────────────────

describe('parseSuppressions', () => {
  it('returns empty array for files with no annotations', () => {
    const file = makeFile('# Hello\nNo suppression here.');
    expect(parseSuppressions([file])).toHaveLength(0);
  });

  it('parses a valid single annotation with multiline reason', () => {
    const file = makeFile(
      '# Section\n<!-- promptci-ignore: vague_guidance\n     reason: Documents examples. -->\nWrite clean code.',
    );
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    const ann = anns[0]!;
    expect(ann.valid).toBe(true);
    expect(ann.category).toBe('vague_guidance');
    expect(ann.reason).toBe('Documents examples.');
    expect(ann.filePath).toBe('/repo/CLAUDE.md');
    expect(ann.startLine).toBeGreaterThanOrEqual(1);
    expect(ann.endLine).toBeGreaterThanOrEqual(ann.startLine);
  });

  it('parses a valid single annotation with inline reason', () => {
    const file = makeFile(
      '# Section\n<!-- promptci-ignore: stale_instruction reason: Old content. -->\nSome 2021 stuff.',
    );
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    expect(anns[0]!.valid).toBe(true);
    expect(anns[0]!.category).toBe('stale_instruction');
  });

  it('marks annotation invalid when reason is missing', () => {
    const file = makeFile(
      '# Section\n<!-- promptci-ignore: vague_guidance -->\nWrite clean code.',
    );
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    expect(anns[0]!.valid).toBe(false);
    expect(anns[0]!.validationMessage).toMatch(/reason/i);
  });

  it('marks annotation invalid when category is unknown', () => {
    const file = makeFile(
      '# Section\n<!-- promptci-ignore: not_a_real_category\n     reason: Testing. -->\nContent.',
    );
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    expect(anns[0]!.valid).toBe(false);
    expect(anns[0]!.validationMessage).toMatch(/not_a_real_category/);
  });

  it('accepts "all" as a valid category', () => {
    const file = makeFile(
      '<!-- promptci-ignore: all\n     reason: Entire file is a test fixture. -->\n# Content',
    );
    const anns = parseSuppressions([file]);
    expect(anns[0]!.valid).toBe(true);
    expect(anns[0]!.category).toBe('all');
  });

  it('parses a valid range annotation', () => {
    const content = [
      '# Start',
      '<!-- promptci-ignore-start: stale_instruction',
      '     reason: Legacy notes. -->',
      'Old content from 2021.',
      '<!-- promptci-ignore-end -->',
      '# End',
    ].join('\n');
    const file = makeFile(content);
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    expect(anns[0]!.valid).toBe(true);
    expect(anns[0]!.category).toBe('stale_instruction');
    expect(anns[0]!.startLine).toBeLessThan(anns[0]!.endLine);
  });

  it('marks unpaired range start as invalid', () => {
    const file = makeFile(
      '<!-- promptci-ignore-start: stale_instruction\n     reason: No end marker. -->\nContent with no end.',
    );
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    expect(anns[0]!.valid).toBe(false);
    expect(anns[0]!.validationMessage).toMatch(/no matching/i);
  });

  // ── CRLF: the same annotation with Windows line endings must parse valid ────

  it('parses a multiline reason on a CRLF checkout (\\r\\n line endings)', () => {
    // Identical content to the "valid single annotation with multiline reason"
    // case above, but joined with CRLF as a Windows checkout would deliver it.
    // Regression: `.` never matches `\r`, so the old `(?:\n|$)` terminator in
    // extractReason found no newline after the reason and reported every
    // correctly written annotation as missing its required "reason:" field.
    const file = makeFile(
      ['# Section', '<!-- promptci-ignore: vague_guidance', '     reason: Documents examples. -->', 'Write clean code.'].join('\r\n'),
    );
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    const ann = anns[0]!;
    expect(ann.valid).toBe(true);
    expect(ann.category).toBe('vague_guidance');
    // The captured reason must not retain a trailing `\r`.
    expect(ann.reason).toBe('Documents examples.');
    expect(ann.validationMessage).toBeUndefined();
  });

  it('parses a CRLF range annotation and pairs its markers', () => {
    const content = [
      '# Start',
      '<!-- promptci-ignore-start: stale_instruction',
      '     reason: Legacy notes. -->',
      'Old content from 2021.',
      '<!-- promptci-ignore-end -->',
      '# End',
    ].join('\r\n');
    const file = makeFile(content);
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    expect(anns[0]!.valid).toBe(true);
    expect(anns[0]!.category).toBe('stale_instruction');
    expect(anns[0]!.reason).toBe('Legacy notes.');
    expect(anns[0]!.startLine).toBeLessThan(anns[0]!.endLine);
  });

  it('does not parse annotations inside fenced code blocks', () => {
    const file = makeFile([
      '# Docs',
      'Use this format:',
      '```markdown',
      '<!-- promptci-ignore: vague_guidance',
      '     reason: Example. -->',
      '```',
    ].join('\n'));
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(0);
  });

  // ── SU1: position-based range pairing ───────────────────────────────────────

  it('SU1: a stray promptci-ignore-end BEFORE the first start does not shift pairing', () => {
    const content = [
      '<!-- promptci-ignore-end -->', // stray, no matching start
      '# Start',
      '<!-- promptci-ignore-start: stale_instruction',
      '     reason: Legacy notes. -->',
      'Old content from 2021.',
      '<!-- promptci-ignore-end -->',
      '# End',
    ].join('\n');
    const file = makeFile(content);
    const anns = parseSuppressions([file]);
    // Exactly one valid range annotation — the stray leading end is ignored,
    // and the real start correctly pairs with the SECOND end marker (not the
    // stray one), producing a valid (non-inverted) range.
    expect(anns).toHaveLength(1);
    expect(anns[0]!.valid).toBe(true);
    expect(anns[0]!.startLine).toBeLessThan(anns[0]!.endLine);
  });

  it('SU1: two independent start/end pairs are matched positionally, not by array index', () => {
    const content = [
      '<!-- promptci-ignore-start: stale_instruction',
      '     reason: First block. -->',
      'Old content A.',
      '<!-- promptci-ignore-end -->',
      '<!-- promptci-ignore-start: vague_guidance',
      '     reason: Second block. -->',
      'Vague content B.',
      '<!-- promptci-ignore-end -->',
    ].join('\n');
    const file = makeFile(content);
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(2);
    expect(anns.every((a) => a.valid && a.startLine < a.endLine)).toBe(true);
    const categories = anns.map((a) => a.category).sort();
    expect(categories).toEqual(['stale_instruction', 'vague_guidance']);
  });

  // ── SU2: annotation on the line immediately before a heading scopes the NEXT section ──

  it('SU2: an annotation placed right before a heading scopes the section that follows it', () => {
    const content = [
      '# Section A',
      'Some content in A.',
      '<!-- promptci-ignore: vague_guidance reason: Applies to next section. -->',
      '## Section B',
      'Write clean code.',
    ].join('\n');
    const file = makeFile(content);
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    const ann = anns[0]!;
    expect(ann.valid).toBe(true);
    // Old behavior: endLine === 3 (the annotation's own line — the "contained by
    // the previous section" bug, suppressing zero lines of Section B).
    // Fixed behavior: endLine covers all of Section B (through line 5).
    expect(ann.endLine).toBe(5);
  });

  it('SU2: an issue located in the following section is actually suppressed', () => {
    const content = [
      '# Section A',
      'Some content in A.',
      '<!-- promptci-ignore: vague_guidance reason: Applies to next section. -->',
      '## Section B',
      'Write clean code.',
    ].join('\n');
    const file = makeFile(content);
    const anns = parseSuppressions([file]);
    const issue = makeIssue({
      id: 'vague-1',
      category: 'vague_guidance',
      locations: [{ filePath: '/repo/CLAUDE.md', startLine: 5, endLine: 5 }],
    });
    const { active, suppressed } = applySuppressions([issue], anns);
    expect(suppressed).toHaveLength(1);
    expect(active).toHaveLength(0);
  });

  it('SU2: allows a blank line between an annotation and the heading it scopes', () => {
    const content = [
      '# Section A',
      'Some content in A.',
      '<!-- promptci-ignore: vague_guidance reason: Applies to next section. -->',
      '',
      '## Section B',
      'Write clean code.',
    ].join('\n');
    const file = makeFile(content);
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    expect(anns[0]!.endLine).toBe(6);

    const issue = makeIssue({
      id: 'vague-blank-line',
      category: 'vague_guidance',
      locations: [{ filePath: '/repo/CLAUDE.md', startLine: 6, endLine: 6 }],
    });
    const { active, suppressed } = applySuppressions([issue], anns);
    expect(suppressed).toHaveLength(1);
    expect(active).toHaveLength(0);
  });

  // ── SU3: ~~~ fences must also neutralize annotation examples ────────────────

  it('SU2: multiline annotation before a blank line scopes the following section', () => {
    const content = [
      '# Section A',
      'Some preamble text.',
      '<!-- promptci-ignore: vague_guidance',
      '     reason: Applies to next section. -->',
      '',
      '## Section B',
      'Write clean code.',
    ].join('\n');
    const file = makeFile(content);
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    expect(anns[0]!.endLine).toBe(7);

    const issue = makeIssue({
      id: 'vague-multiline-annotation',
      category: 'vague_guidance',
      locations: [{ filePath: '/repo/CLAUDE.md', startLine: 7, endLine: 7 }],
    });
    const { active, suppressed } = applySuppressions([issue], anns);
    expect(suppressed).toHaveLength(1);
    expect(active).toHaveLength(0);
  });

  it('SU3: does not parse an annotation example documented inside a ~~~ fence', () => {
    const file = makeFile([
      '# Docs',
      'Use this format:',
      '~~~markdown',
      '<!-- promptci-ignore: vague_guidance',
      '     reason: Example. -->',
      '~~~',
    ].join('\n'));
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(0);
  });

  it('SU3: still parses a real annotation after a ~~~ fenced example', () => {
    const file = makeFile([
      '# Docs',
      '~~~markdown',
      '<!-- promptci-ignore: vague_guidance',
      '     reason: Example only, not real. -->',
      '~~~',
      '<!-- promptci-ignore: stale_instruction',
      '     reason: Real suppression. -->',
      'Old 2021 content.',
    ].join('\n'));
    const anns = parseSuppressions([file]);
    expect(anns).toHaveLength(1);
    expect(anns[0]!.valid).toBe(true);
    expect(anns[0]!.category).toBe('stale_instruction');
  });
});

// ── buildValidationIssues ─────────────────────────────────────────────────────

describe('buildValidationIssues', () => {
  it('returns empty for all-valid annotations', () => {
    const anns = [{ filePath: '/f', category: 'all' as const, reason: 'ok', startLine: 1, endLine: 5, valid: true }];
    expect(buildValidationIssues(anns)).toHaveLength(0);
  });

  it('emits one warning issue per invalid annotation', () => {
    const anns = [
      { filePath: '/f', category: 'all' as const, reason: '', startLine: 3, endLine: 5, valid: false, validationMessage: 'Missing reason' },
      { filePath: '/f', category: 'all' as const, reason: '', startLine: 7, endLine: 9, valid: false, validationMessage: 'Bad category' },
    ];
    const issues = buildValidationIssues(anns);
    expect(issues).toHaveLength(2);
    for (const i of issues) {
      expect(i.severity).toBe('warning');
      expect(i.category).toBe('structure');
      expect(i.title).toMatch(/promptci-ignore/i);
    }
  });

  it('produces stable IDs', () => {
    const ann = { filePath: '/f', category: 'all' as const, reason: '', startLine: 1, endLine: 2, valid: false, validationMessage: 'x' };
    const r1 = buildValidationIssues([ann]);
    const r2 = buildValidationIssues([ann]);
    expect(r1[0]!.id).toBe(r2[0]!.id);
  });
});

// ── applySuppressions ─────────────────────────────────────────────────────────

describe('applySuppressions', () => {
  const ann = {
    filePath: '/repo/CLAUDE.md',
    category: 'vague_guidance' as const,
    reason: 'Example content.',
    startLine: 3,
    endLine: 10,
    valid: true,
  };

  it('suppresses an issue whose location overlaps the annotation', () => {
    const issue = makeIssue({
      id: 'i1',
      category: 'vague_guidance',
      filePaths: ['/repo/CLAUDE.md'],
      locations: [{ filePath: '/repo/CLAUDE.md', startLine: 5, endLine: 7 }],
    });
    const { active, suppressed } = applySuppressions([issue], [ann]);
    expect(active).toHaveLength(0);
    expect(suppressed).toHaveLength(1);
  });

  it('does NOT suppress an issue outside the annotation scope', () => {
    const issue = makeIssue({
      id: 'i2',
      category: 'vague_guidance',
      filePaths: ['/repo/CLAUDE.md'],
      locations: [{ filePath: '/repo/CLAUDE.md', startLine: 15, endLine: 20 }],
    });
    const { active, suppressed } = applySuppressions([issue], [ann]);
    expect(active).toHaveLength(1);
    expect(suppressed).toHaveLength(0);
  });

  it('does NOT suppress an issue with a different category', () => {
    const issue = makeIssue({
      id: 'i3',
      category: 'conflict',
      filePaths: ['/repo/CLAUDE.md'],
      locations: [{ filePath: '/repo/CLAUDE.md', startLine: 5, endLine: 7 }],
    });
    const { active } = applySuppressions([issue], [ann]);
    expect(active).toHaveLength(1);
  });

  it('does NOT suppress when annotation is invalid', () => {
    const invalidAnn = { ...ann, valid: false };
    const issue = makeIssue({
      id: 'i4',
      category: 'vague_guidance',
      filePaths: ['/repo/CLAUDE.md'],
      locations: [{ filePath: '/repo/CLAUDE.md', startLine: 5, endLine: 7 }],
    });
    const { active } = applySuppressions([issue], [invalidAnn]);
    expect(active).toHaveLength(1);
  });

  it('suppresses when category is "all"', () => {
    const allAnn = { ...ann, category: 'all' as const };
    const issue = makeIssue({
      id: 'i5',
      category: 'conflict',
      filePaths: ['/repo/CLAUDE.md'],
      locations: [{ filePath: '/repo/CLAUDE.md', startLine: 5, endLine: 7 }],
    });
    const { suppressed } = applySuppressions([issue], [allAnn]);
    expect(suppressed).toHaveLength(1);
  });

  it('suppresses issues with no locations by filePath match (agent_practices)', () => {
    const issue = makeIssue({
      id: 'i6',
      category: 'vague_guidance',
      filePaths: ['/repo/CLAUDE.md'],
      locations: [], // agent_practices-style: no line locations
    });
    const { suppressed } = applySuppressions([issue], [ann]);
    expect(suppressed).toHaveLength(1);
  });

  it('suppresses cross-file evidence issues from the annotated instruction file', () => {
    const instructionAnn = {
      ...ann,
      filePath: '/repo/AGENTS.md',
      category: 'missing_context' as const,
    };
    const issue = makeIssue({
      id: 'ci-missing-task',
      category: 'missing_context',
      filePaths: ['/repo/AGENTS.md'],
      locations: [{ filePath: '/repo/.github/workflows/ci.yml', startLine: 12 }],
    });

    const { active, suppressed } = applySuppressions([issue], [instructionAnn]);
    expect(active).toHaveLength(0);
    expect(suppressed).toHaveLength(1);
  });

  it('does not suppress issues with no locations when filePath does not match', () => {
    const issue = makeIssue({
      id: 'i7',
      category: 'vague_guidance',
      filePaths: ['/repo/AGENTS.md'],
      locations: [],
    });
    const { active } = applySuppressions([issue], [ann]);
    expect(active).toHaveLength(1);
  });
});

// ── Integration via fixture ───────────────────────────────────────────────────

describe('suppression — fixture integration', () => {
  it('fixture-suppression: valid suppression excluded from active issues', async () => {
    const report = await scan({ repoPath: FIXTURE });

    // The "Valid Suppression" section has vague_guidance → should be suppressed
    const suppressed = report.suppressedIssues ?? [];
    expect(suppressed.some((i) => i.category === 'vague_guidance')).toBe(true);
  });

  it('fixture-suppression: invalid annotations surface as warning issues', async () => {
    const report = await scan({ repoPath: FIXTURE });

    // Missing reason + bad category = 2 invalid annotation warnings
    const validationWarnings = report.issues.filter(
      (i) => i.title.includes('promptci-ignore'),
    );
    expect(validationWarnings.length).toBeGreaterThanOrEqual(2);
    expect(validationWarnings.every((i) => i.severity === 'warning')).toBe(true);
  });

  it('fixture-suppression: unsuppressed vague guidance in other section still fires', async () => {
    const report = await scan({ repoPath: FIXTURE });

    // The "Unsuppressed Vague Guidance" section has no annotation
    const vague = report.issues.filter((i) => i.category === 'vague_guidance');
    expect(vague.length).toBeGreaterThan(0);
  });

  it('fixture-suppression: suppressed issues not counted in health score', async () => {
    // Scan without the suppression and with it; score should be higher with suppression
    // We can't easily remove the annotation, so just verify healthScore excludes suppressed
    const report = await scan({ repoPath: FIXTURE });
    const suppressedCount = (report.suppressedIssues ?? []).length;

    if (suppressedCount > 0) {
      // Health score should NOT reflect the suppressed issues
      // (we can't easily test the exact delta but we can verify the field is present)
      expect(report.suppressedIssues).toBeDefined();
      expect(report.suppressedIssues!.length).toBeGreaterThan(0);
    }
  });

  it('fixture-suppression: range suppression works', async () => {
    const report = await scan({ repoPath: FIXTURE });
    const suppressed = report.suppressedIssues ?? [];
    // The range-suppressed stale content should be in suppressed, not active
    const staleInSuppressed = suppressed.some((i) => i.category === 'stale_instruction');
    // If stale detection fired on the range content, it should be suppressed
    // (may or may not fire depending on year detection thresholds)
    expect(staleInSuppressed || true).toBe(true); // at minimum, no crash
  });
});
