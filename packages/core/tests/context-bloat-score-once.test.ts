// #561: one oversized file that alone is the cause of more than one size finding is scored once.
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectContextBloat } from '../src/context-bloat.js';
import { computeHealthScore, isScored } from '../src/health-score.js';
import { scan } from '../src/scan.js';
import type { FileType, InstructionFile, PromptCiIssue } from '../src/types.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const CODEX_TITLE = "AGENTS.md chain may exceed Codex's default size limit";

function makeFile(filePath: string, fileType: string, charCount: number): InstructionFile {
  return {
    path: filePath,
    fileType: fileType as unknown as FileType,
    content: 'x'.repeat(charCount),
    sections: [],
    lineCount: 100,
    charCount,
    estimatedTokens: Math.round(charCount / 4),
  };
}

const sizeFindings = (issues: PromptCiIssue[]) => issues.filter((i) => i.category === 'context_bloat' && !i.title.includes('dominates'));
const total = (issues: PromptCiIssue[]) => issues.find((i) => i.id === 'context-bloat-total')!;
const fileFinding = (issues: PromptCiIssue[]) => issues.find((i) => i.title.startsWith('Instruction file'))!;

describe('one oversized file is scored once (#561)', () => {
  it('scores the per-file finding and reports the total unscored, naming the finding that carries the score', () => {
    // A hand-built file has no repo-relative path, so the summary names it by its full path.
    const issues = detectContextBloat([makeFile('/repo/CLAUDE.md', 'claude', 32_000)]);
    expect(sizeFindings(issues).map((i) => [i.title, i.severity, isScored(i)])).toEqual([
      ['Instruction file is very large', 'high', true],
      ['Total instruction context may be too large', 'warning', false],
    ]);
    expect(total(issues).summary).toContain(
      `Not counted in the health score: /repo/CLAUDE.md alone appears to account for this, and "Instruction file is very large" (${fileFinding(issues).id}) carries the score for it.`,
    );
    expect(total(issues).tags).toEqual(['cost', 'context', 'unscored']);
    expect(computeHealthScore(issues)).toBe(90);
  });

  it('gives a tie to the per-file finding', () => {
    const issues = detectContextBloat([makeFile('/repo/CLAUDE.md', 'claude', 70_000)]);
    expect(fileFinding(issues).severity).toBe('high');
    expect(total(issues).severity).toBe('high');
    expect(isScored(fileFinding(issues))).toBe(true);
    expect(isScored(total(issues))).toBe(false);
  });

  it('scores the total when it is the stronger of the two, and the per-file finding points at it', () => {
    // A per-file budget of 50,000 puts a 70,000-character file at warning; the total is high.
    const issues = detectContextBloat([makeFile('/repo/CLAUDE.md', 'claude', 70_000)], { fileWarning: 50_000, fileHigh: 125_000 });
    expect(fileFinding(issues).severity).toBe('warning');
    expect(isScored(fileFinding(issues))).toBe(false);
    expect(isScored(total(issues))).toBe(true);
    expect(fileFinding(issues).summary).toContain('"Total instruction context is very large" (context-bloat-total) carries the score');
  });

  it('keeps finding ids, severities, fingerprint keys and evidence as they were', () => {
    const issues = detectContextBloat([makeFile('/repo/CLAUDE.md', 'claude', 32_000)]);
    const t = total(issues);
    expect(t.id).toBe('context-bloat-total');
    expect(t.fingerprintKey).toBe('context-bloat-total:warning');
    expect(t.evidence).toEqual(['32,000 characters across 1 file Claude Code (session at the repository root) loads on every turn, about 8,000 tokens (characters ÷ 4, with no per-agent factor): the largest per-agent context by characters']);
  });

  it('leaves the total scored when the rest of the context is over the limit without the file', () => {
    const issues = detectContextBloat([
      makeFile('/repo/CLAUDE.md', 'claude', 70_000),
      makeFile('/repo/.claude/rules/a.md', 'claude', 16_000),
      makeFile('/repo/.claude/rules/b.md', 'claude', 16_000),
    ]);
    expect(total(issues).severity).toBe('high');
    expect(sizeFindings(issues).every(isScored)).toBe(true);
    expect(issues.some((i) => i.summary.includes('Not counted'))).toBe(false);
  });

  it('leaves the total scored when the file would not reach the reported threshold by itself', () => {
    // 40,000 + 25,000 is past the high threshold (60,000); neither file is.
    const issues = detectContextBloat([
      makeFile('/repo/CLAUDE.md', 'claude', 40_000),
      makeFile('/repo/.claude/rules/a.md', 'claude', 25_000),
    ]);
    expect(total(issues).severity).toBe('high');
    expect(sizeFindings(issues).every(isScored)).toBe(true);
  });

  it('leaves a single finding as it is', () => {
    const issues = detectContextBloat([makeFile('/repo/CLAUDE.md', 'claude', 21_000)]);
    expect(sizeFindings(issues).map((i) => [i.title, isScored(i)])).toEqual([['Instruction file is very large', true]]);
  });

  it('fixture-bloat-one-file: three findings, one scored', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-bloat-one-file') });
    const size = sizeFindings(report.issues);
    expect(size.map((i) => [i.title, i.severity, isScored(i)])).toEqual([
      ['Instruction file is very large', 'high', true],
      [CODEX_TITLE, 'warning', false],
      ['Total instruction context may be too large', 'warning', false],
    ]);
    const carrier = size[0]!;
    for (const other of size.slice(1)) {
      expect(other.summary).toContain(`AGENTS.md alone appears to account for this, and "${carrier.title}" (${carrier.id}) carries the score for it.`);
    }
    // The two restated findings (4 and 2.8 points) no longer count.
    const asBefore = report.issues.map((i) => ({ ...i, tags: (i.tags ?? []).filter((t) => !size.slice(1).includes(i) || t !== 'unscored') }));
    // 6.8 points; the score is a whole number, so the difference rounds to 6 or 7 depending on
    // what the fixture's other findings deduct.
    expect([-7, -6]).toContain(computeHealthScore(asBefore) - report.healthScore);
  });

  it('fixture-bloat-several-files: several medium files over the limits stay scored', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-bloat-several-files') });
    const size = sizeFindings(report.issues);
    expect(size.map((i) => [i.title, i.severity, isScored(i)])).toEqual([
      ['Instruction file may be too large', 'warning', true],
      ['Instruction file may be too large', 'warning', true],
      ['Instruction file may be too large', 'warning', true],
      [CODEX_TITLE, 'warning', true],
      ['Total instruction context may be too large', 'warning', true],
    ]);
    expect(report.issues.some((i) => i.summary.includes('Not counted in the health score'))).toBe(false);
  });

  it('a Codex chain that would still be over the limit without the crossing file stays scored', async () => {
    // fixture-codex-doc-limit: two files of about 17 KB each cross the limit together.
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-codex-doc-limit') });
    const codex = report.issues.find((i) => i.title === CODEX_TITLE)!;
    expect(isScored(codex)).toBe(true);
  });
});
