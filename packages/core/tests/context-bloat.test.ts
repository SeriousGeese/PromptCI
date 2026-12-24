import { describe, it, expect } from 'vitest';
import { detectContextBloat } from '../src/context-bloat.js';
import { computeHealthScore } from '../src/health-score.js';
import type { InstructionFile, FileType } from '../src/types.js';

function makeFile(path: string, fileType: string, charCount: number, lineCount = 100, prefix = ''): InstructionFile {
  return {
    path,
    fileType: fileType as unknown as FileType,
    content: prefix + 'x'.repeat(Math.max(0, charCount - prefix.length)),
    sections: [],
    lineCount,
    charCount,
    estimatedTokens: Math.round(charCount / 4),
  };
}

describe('detectContextBloat', () => {
  it('returns no issues for small files', () => {
    const files = [makeFile('/repo/CLAUDE.md', 'claude', 500)];
    const issues = detectContextBloat(files);
    expect(issues).toEqual([]);
  });

  it('flags standard files exceeding warning threshold', () => {
    const files = [makeFile('/repo/CLAUDE.md', 'claude', 9000)]; // defaults warn = 8000
    const issues = detectContextBloat(files);
    expect(issues.length).toBe(1);
    expect(issues[0]?.severity).toBe('warning');
    expect(issues[0]?.title).toBe('Instruction file may be too large');
  });

  it('flags standard files exceeding high threshold', () => {
    const files = [makeFile('/repo/CLAUDE.md', 'claude', 21000)]; // defaults high = 20000
    const issues = detectContextBloat(files);
    expect(issues.length).toBe(1);
    expect(issues[0]?.severity).toBe('high');
    expect(issues[0]?.title).toBe('Instruction file is very large');
  });

  it('uses relaxed thresholds for readme files', () => {
    // A README-only file set is 100% README by definition, so the dominance
    // finding always fires here — this case is about the SIZE thresholds.
    // The README is imported so it is loaded, and the per-file size checks apply.
    const claude = { ...makeFile('/repo/CLAUDE.md', 'claude', 100), content: '@README.md\n' };
    const sizeIssues = (files: InstructionFile[]) =>
      detectContextBloat([...files, claude], { totalWarning: 999999, totalHigh: 999999 }).filter(
        (i) => !i.title.includes('dominates'),
      );

    expect(sizeIssues([makeFile('/repo/README.md', 'readme', 9000)])).toEqual([]);

    const warnIssues = sizeIssues([makeFile('/repo/README.md', 'readme', 16000)]); // readme warn = 15000
    expect(warnIssues.length).toBe(1);
    expect(warnIssues[0]?.severity).toBe('warning');

    const highIssues = sizeIssues([makeFile('/repo/README.md', 'readme', 31000)]); // readme high = 30000
    expect(highIssues.length).toBe(1);
    expect(highIssues[0]?.severity).toBe('high');
  });

  it('uses tighter thresholds and Windsurf-specific guidance for .windsurfrules', () => {
    // 6,500 chars is under the generic 8,000 file warning but over Windsurf's
    // ~6,000-char truncation limit — it should still warn, with Windsurf wording.
    const warn = detectContextBloat([makeFile('/repo/.windsurfrules', 'windsurf', 6500)]);
    const sizeWarn = warn.filter((i) => i.category === 'context_bloat');
    expect(sizeWarn).toHaveLength(1);
    expect(sizeWarn[0]?.severity).toBe('warning');
    expect(sizeWarn[0]?.title).toContain('.windsurfrules');
    expect(sizeWarn[0]?.recommendation).toContain('Windsurf');

    // Over the ~12,000-char combined budget → high.
    const high = detectContextBloat([makeFile('/repo/.windsurfrules', 'windsurf', 12500)]);
    const sizeHigh = high.filter((i) => i.category === 'context_bloat');
    expect(sizeHigh).toHaveLength(1);
    expect(sizeHigh[0]?.severity).toBe('high');
    expect(sizeHigh[0]?.title).toContain('.windsurfrules');
  });

  it('does not flag a small .windsurfrules under the Windsurf warning threshold', () => {
    expect(detectContextBloat([makeFile('/repo/.windsurfrules', 'windsurf', 5000)])).toEqual([]);
  });

  it('flags copilot files exceeding line warning threshold', () => {
    const files = [makeFile('/repo/copilot-instructions.md', 'copilot', 1000, 1005)]; // defaults copilot lines warn = 1000
    const issues = detectContextBloat(files);
    expect(issues.some(i => i.title.includes('Copilot'))).toBe(true);
  });

  it("#189: words the Copilot line finding as PromptCI's own size hint, not GitHub guidance", () => {
    const files = [makeFile('/repo/copilot-instructions.md', 'copilot', 1000, 1005)];
    const issue = detectContextBloat(files).find(i => i.title.includes('Copilot'))!;
    expect(issue.severity).toBe('info');
    expect(issue.tags).toEqual(['unscored']);
    const text = `${issue.title} ${issue.summary} ${issue.evidence.join(' ')}`;
    expect(text).not.toMatch(/GitHub (recommends|guidance)|truncated/i);
    expect(text).toContain('PromptCI');
  });

  // #270: CLAUDE.md and AGENTS.md add up only when one agent loads both. Claude Code
  // reads AGENTS.md alongside a CLAUDE.md only when it is imported, so these
  // fixtures import it; before #270 they summed the two files unconditionally.
  it('flags total context warning threshold', () => {
    const files = [
      makeFile('/repo/CLAUDE.md', 'claude', 16000, 100, '@AGENTS.md\n'),
      makeFile('/repo/AGENTS.md', 'agents', 15000),
    ]; // total = 31000 (defaults warn = 30000)
    const issues = detectContextBloat(files);
    expect(issues.some(i => i.id === 'context-bloat-total' && i.severity === 'warning')).toBe(true);
  });

  it('flags total context high threshold', () => {
    const files = [
      makeFile('/repo/CLAUDE.md', 'claude', 31000, 100, '@AGENTS.md\n'),
      makeFile('/repo/AGENTS.md', 'agents', 30000),
    ]; // total = 61000 (defaults high = 60000)
    const issues = detectContextBloat(files);
    expect(issues.some(i => i.id === 'context-bloat-total' && i.severity === 'high')).toBe(true);
  });

  it('respects custom threshold overrides', () => {
    const files = [makeFile('/repo/CLAUDE.md', 'claude', 2500)];
    const issues = detectContextBloat(files, { fileWarning: 2000 });
    expect(issues.length).toBe(1);
    expect(issues[0]?.severity).toBe('warning');
  });
});

// ── BUG-A: explicit `undefined` overrides must not blank out real defaults ───

describe('detectContextBloat — BUG-A undefined-override regression', () => {
  it('still flags a file above the default warning threshold when thresholds carries explicit undefined keys', () => {
    // Mirrors detectors.ts's call site: `{ totalWarning: context.contextBudget, ... }`
    // where context.contextBudget/fileContextBudget are `undefined` when no
    // .promptci config is present — all four keys are PRESENT but undefined,
    // not absent. `{ ...DEFAULTS, ...thresholds }` would silently replace
    // every real default with undefined, disabling every comparison.
    const files = [makeFile('/repo/CLAUDE.md', 'claude', 9000)]; // default file warn = 8000
    const issues = detectContextBloat(files, {
      totalWarning: undefined,
      totalHigh: undefined,
      fileWarning: undefined,
      fileHigh: undefined,
    });
    expect(issues.length).toBe(1);
    expect(issues[0]?.severity).toBe('warning');
    expect(issues[0]?.title).toBe('Instruction file may be too large');
  });

  it('still flags total context above the default threshold with undefined total overrides', () => {
    const files = [
      makeFile('/repo/CLAUDE.md', 'claude', 16000, 100, '@AGENTS.md\n'),
      makeFile('/repo/AGENTS.md', 'agents', 15000),
    ]; // total = 31000, default total warn = 30000 (CLAUDE.md imports AGENTS.md, #270)
    const issues = detectContextBloat(files, {
      totalWarning: undefined,
      totalHigh: undefined,
      fileWarning: undefined,
      fileHigh: undefined,
    });
    expect(issues.some((i) => i.id === 'context-bloat-total' && i.severity === 'warning')).toBe(true);
  });

  it('a defined override still wins over the default even when sibling keys are undefined', () => {
    // Only fileWarning is a real number; the other three keys mirror the
    // detectors.ts "no budget configured" shape (present but undefined).
    const files = [makeFile('/repo/CLAUDE.md', 'claude', 2500)];
    const issues = detectContextBloat(files, {
      fileWarning: 2000,
      fileHigh: undefined,
      totalWarning: undefined,
      totalHigh: undefined,
    });
    expect(issues.length).toBe(1);
    expect(issues[0]?.severity).toBe('warning');
  });
});

// ── Absorbed from the former context-cost detector ──────────────────────────

describe('detectContextBloat — context cost', () => {
  it('tags size findings as cost findings', () => {
    const issues = detectContextBloat([makeFile('/repo/CLAUDE.md', 'claude', 9000)]);
    expect(issues.every((i) => i.tags?.includes('cost'))).toBe(true);
  });

  it('flags a README that dominates the always-loaded context', () => {
    const claude = { ...makeFile('/repo/CLAUDE.md', 'claude', 2000), content: '@README.md\n' + 'x'.repeat(1988) };
    const files = [
      makeFile('/repo/README.md', 'readme', 6000), // ~1500 tokens, 75% of the total
      claude, // imports the README, so it is carried on every turn
    ];
    const issues = detectContextBloat(files);
    const dominance = issues.find((i) => i.title.includes('README dominates'));
    expect(dominance).toBeDefined();
    expect(dominance!.severity).toBe('info');
    expect(dominance!.summary).toContain('75%');
  });

  it('gives an un-imported README or CONTRIBUTING one unscored info note, not a scored size finding (pcic-5rop.111)', () => {
    const claude = makeFile('/repo/CLAUDE.md', 'claude', 500);
    const readme = detectContextBloat([makeFile('/repo/README.md', 'readme', 45000), claude]);
    expect(readme).toHaveLength(1);
    expect(readme[0]).toMatchObject({ severity: 'info', title: 'Reference document is large', tags: ['unscored', 'no-change-needed'] });
    expect(readme[0]?.summary).toContain('only when they open it');
    expect(computeHealthScore(readme)).toBe(100);

    // CONTRIBUTING gets the generic bars (high at 20,000): it would have scored -10.
    const contributing = detectContextBloat([makeFile('/repo/CONTRIBUTING.md', 'unknown', 20000), claude]);
    expect(contributing).toHaveLength(1);
    expect(contributing[0]).toMatchObject({ severity: 'info', tags: ['unscored', 'no-change-needed'] });
    expect(computeHealthScore(contributing)).toBe(100);

    // Under the warning bar: nothing.
    expect(detectContextBloat([makeFile('/repo/CONTRIBUTING.md', 'unknown', 7000), claude])).toEqual([]);
  });

  it('still scores a large README that CLAUDE.md imports', () => {
    const claude = { ...makeFile('/repo/CLAUDE.md', 'claude', 100), content: '@README.md\n' };
    const issues = detectContextBloat([makeFile('/repo/README.md', 'readme', 45000), claude]).filter(
      (i) => i.title === 'Instruction file is very large',
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.severity).toBe('high');
  });

  it('does NOT flag README dominance, or count it in the total, when no CLAUDE.md imports the README', () => {
    const files = [
      makeFile('/repo/README.md', 'readme', 30000),
      makeFile('/repo/CLAUDE.md', 'claude', 2000),
    ];
    const issues = detectContextBloat(files);
    expect(issues.find((i) => i.title.includes('README dominates'))).toBeUndefined();
    expect(issues.find((i) => i.title.includes('Total instruction context'))).toBeUndefined();
  });

  it('does NOT flag README dominance below the absolute token floor', () => {
    // 60% of the context, but the whole context is ~250 tokens — a small repo,
    // not a finding.
    const files = [
      makeFile('/repo/README.md', 'readme', 600),
      makeFile('/repo/CLAUDE.md', 'claude', 400),
    ];
    const issues = detectContextBloat(files);
    expect(issues.some((i) => i.title.includes('README dominates'))).toBe(false);
  });

  it('does NOT flag README dominance below the ratio', () => {
    const files = [
      makeFile('/repo/README.md', 'readme', 5000), // ~1250 tokens, 25% of the total
      makeFile('/repo/CLAUDE.md', 'claude', 15000),
    ];
    const issues = detectContextBloat(files);
    expect(issues.some((i) => i.title.includes('README dominates'))).toBe(false);
  });

  it('states one fact once: a large file no longer produces a char AND a token finding', () => {
    // 12,000 chars is ~3,000 tokens — over the old context-bloat char warning
    // (8,000) and the old context-cost token warning (2,500) at the same time.
    const issues = detectContextBloat([makeFile('/repo/CLAUDE.md', 'claude', 12000)]);
    const perFile = issues.filter((i) => i.filePaths.includes('/repo/CLAUDE.md'));
    expect(perFile).toHaveLength(1);
  });
});

describe('detectContextBloat — text a person reads (2026-12-02 review)', () => {
  it('writes the size as a sentence, not as raw field names', () => {
    const [issue] = detectContextBloat([makeFile('/repo/CLAUDE.md', 'claude', 69409)]);
    expect(issue!.evidence).toEqual(['69,409 characters, about 17,352 tokens']);
    expect(issue!.evidence.join(' ')).not.toMatch(/charCount|estimatedTokens/);
  });

  it('says what to do with a large file, with the size that clears the finding', () => {
    const [high] = detectContextBloat([makeFile('/repo/CLAUDE.md', 'claude', 21000)]);
    expect(high!.recommendation).toContain('separate document it reads on demand');
    expect(high!.recommendation).toContain('shorten the longest sections');
    expect(high!.recommendation).toContain('below 8,000 characters');
    expect(high!.recommendation).not.toMatch(/^Consider (splitting|trimming) this file\.$/);
  });

  // #270: this used four sibling `x/CLAUDE.md` files plus AGENTS.md as "5 always-loaded
  // files". Sibling subdirectory CLAUDE.md files are loaded only when Claude works in
  // that subdirectory, never all at launch, and AGENTS.md is not read beside a
  // CLAUDE.md, so the five files are now ones one Claude Code session does load:
  // CLAUDE.md, the AGENTS.md it imports and three always-on rules.
  it('names the largest files on the total finding and aims at the configured warning threshold', () => {
    const files = [
      makeFile('/repo/CLAUDE.md', 'claude', 7000, 100, '@AGENTS.md\n'),
      makeFile('/repo/AGENTS.md', 'agents', 7900),
      makeFile('/repo/.claude/rules/b.md', 'claude', 7000),
      makeFile('/repo/.claude/rules/c.md', 'claude', 5000),
      makeFile('/repo/.claude/rules/d.md', 'claude', 5000),
    ];
    const total = detectContextBloat(files).find((i) => i.id === 'context-bloat-total');
    expect(total!.severity).toBe('warning');
    expect(total!.evidence).toEqual([
      '31,900 characters across 5 files Claude Code (session at the repository root) loads on every turn, about 7,975 tokens (characters ÷ 4, with no per-agent factor): the largest per-agent context by characters',
    ]);
    // Largest first, ties broken by path.
    expect(total!.recommendation).toContain(
      "Bring Claude Code's always-loaded total under 30,000 characters, starting with the largest files: /repo/AGENTS.md (7,900 characters), /repo/.claude/rules/b.md (7,000 characters), /repo/CLAUDE.md (7,000 characters).",
    );
    const custom = detectContextBloat(files, { totalWarning: 20000, totalHigh: 25000 }).find((i) => i.id === 'context-bloat-total');
    expect(custom!.severity).toBe('high');
    expect(custom!.recommendation).toContain('under 20,000 characters');
    expect(custom!.recommendation).not.toContain('30k');
  });
});
