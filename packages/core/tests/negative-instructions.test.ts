import { describe, it, expect } from 'vitest';
import { detectNegativeInstructionOverload } from '../src/negative-instructions.js';
import { computeHealthScore } from '../src/health-score.js';
import type { FileType, InstructionFile } from '../src/types.js';

function makeFile(
  content: string,
  fileType: FileType = 'claude',
  path = '/repo/CLAUDE.md',
): InstructionFile {
  return {
    path,
    fileType,
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

// 6 negatives + 4 positives = 60% negative (> 40%, >= 8 directives).
const NEGATIVE_HEAVY = [
  '# Rules',
  '- Never commit secrets to the repository.',
  '- Do not push directly to main.',
  '- Avoid using global mutable state.',
  "- Don't skip the test suite.",
  '- You must not delete migration files.',
  '- Refrain from editing generated code.',
  '- Always run the linter before committing.',
  '- Use const or let for variables.',
  '- Prefer composition over inheritance.',
  '- Keep functions small and focused.',
].join('\n');

// 2 negatives + 8 positives = 20% negative (<= 40%).
const POSITIVE_HEAVY = [
  '# Rules',
  '- Use const or let for variables.',
  '- Prefer composition over inheritance.',
  '- Keep functions small and focused.',
  '- Always run the linter before committing.',
  '- Write tests for new behavior.',
  '- Follow the existing code style.',
  '- Document public functions clearly.',
  '- Verify the build passes locally.',
  '- Never commit secrets to the repository.',
  '- Avoid premature optimization in hot paths.',
].join('\n');

describe('detectNegativeInstructionOverload', () => {
  it('flags a file whose directives are mostly prohibitions', () => {
    const issues = detectNegativeInstructionOverload([makeFile(NEGATIVE_HEAVY)]);
    expect(issues).toHaveLength(1);
    const issue = issues[0]!;
    expect(issue.severity).toBe('info');
    expect(issue.category).toBe('agent_practices');
    expect(issue.id).toMatch(/^negative-overload-/);
    // Evidence quotes offending instruction text, not regex source.
    expect(issue.evidence.join(' ')).toContain('Never commit secrets');
    expect(issue.recommendation.toLowerCase()).toContain('positive');
  });

  it('is an unscored information hint that states the behaviour-eval evidence (pcic-55dy)', () => {
    const issue = detectNegativeInstructionOverload([makeFile(NEGATIVE_HEAVY)])[0]!;
    expect(issue.tags).toEqual(['unscored', 'no-change-needed']);
    expect(issue.summary).toContain('Claude Code followed a rule phrased as a prohibition as often as the same rule phrased positively');
    expect(issue.recommendation).toContain('Docs/behaviour-evals.md');
    expect(issue.summary).not.toMatch(/^.*Models tend to follow positive directives more reliably/);
    expect(issue.recommendation).toMatch(/^No change needed on the evidence so far\./);
    // It used to cost points as a scored info finding (0.5 each, so two files to see it after rounding); now none.
    const both = detectNegativeInstructionOverload([makeFile(NEGATIVE_HEAVY), makeFile(NEGATIVE_HEAVY, 'agents', '/repo/AGENTS.md')]);
    expect(both).toHaveLength(2);
    const scoredAsBefore = both.map((i) => ({ ...i, tags: [] }));
    expect(computeHealthScore(both)).toBe(100);
    expect(computeHealthScore(both)).toBeGreaterThan(computeHealthScore(scoredAsBefore));
  });

  it('does not flag a mostly-positive file', () => {
    expect(detectNegativeInstructionOverload([makeFile(POSITIVE_HEAVY)])).toEqual([]);
  });

  it('does not flag when there are too few directives to be meaningful', () => {
    const content = [
      '# Rules',
      '- Never commit secrets.',
      '- Do not push to main.',
      '- Avoid global state.',
      '- Use const here.',
    ].join('\n');
    expect(detectNegativeInstructionOverload([makeFile(content)])).toEqual([]);
  });

  it('does not analyze non-instruction files (e.g. README)', () => {
    expect(
      detectNegativeInstructionOverload([makeFile(NEGATIVE_HEAVY, 'readme', '/repo/README.md')]),
    ).toEqual([]);
  });

  it('ignores prohibitions inside fenced code blocks', () => {
    const content = [
      '# Rules',
      '- Use const or let for variables.',
      '- Prefer composition over inheritance.',
      '- Keep functions small and focused.',
      '- Always run the linter before committing.',
      '- Write tests for new behavior.',
      '- Follow the existing code style.',
      '- Document public functions clearly.',
      '- Verify the build passes locally.',
      '',
      '```bash',
      '# never do this, do not run that, avoid the other thing, refrain from it',
      "echo don't && echo cannot && echo must not",
      '```',
    ].join('\n');
    // All prose directives are positive; the negatives live only in the fence.
    expect(detectNegativeInstructionOverload([makeFile(content)])).toEqual([]);
  });

  describe('counts rule sentences only (#412)', () => {
    const POSITIVES = [
      '- Run the tests before every push.',
      '- Keep handlers small.',
      '- Use the Money type for amounts.',
      '- Write a changelog entry for every change.',
    ];
    const NEGATIVES = [
      '- Never log card numbers.',
      '- Do not call the provider from handlers.',
      '- Avoid retry loops.',
      '- Do not edit generated clients.',
    ];
    const ratioOf = (lines: string[]) =>
      detectNegativeInstructionOverload([makeFile(['# Rules', ...lines].join('\n'))])[0]?.summary.match(/\((\d+) of (\d+)\)/)?.slice(1);

    it('reports a file where prohibitions are more than 40% of the rules', () => {
      expect(ratioOf([...POSITIVES, ...NEGATIVES, '- Never commit secrets.'])).toEqual(['5', '9']);
    });

    it('does not count a description of behaviour as a prohibition', () => {
      const lines = [...POSITIVES, ...POSITIVES.slice(0, 2), ...NEGATIVES.slice(0, 3), 'This module never checks membership.', 'The host cannot require it.'];
      expect(ratioOf(lines)).toBeUndefined();
    });

    it('does not count a negation inside a condition as a prohibition', () => {
      const lines = [...POSITIVES, ...POSITIVES.slice(0, 2), ...NEGATIVES.slice(0, 3), "- If the tests don't pass, ask before merging.", "- When a hook doesn't run, rerun it alone."];
      expect(ratioOf(lines)).toBeUndefined();
    });

    it('reads a rule by its leading verb, so a parenthetical "never" stays positive', () => {
      const lines = [...POSITIVES, ...NEGATIVES.slice(0, 3), '- Use bun (never npm).', '- Use pnpm workspaces (never nested installs).'];
      expect(ratioOf(lines)).toBeUndefined();
    });

    it('does not count table cells or headings', () => {
      const lines = [...POSITIVES, ...POSITIVES.slice(0, 2), ...NEGATIVES.slice(0, 3), '', '## Never do these', '', '| Rule | Never |', '| --- | --- |', '| do not push | never |'];
      expect(ratioOf(lines)).toBeUndefined();
    });
  });
});
