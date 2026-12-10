/**
 * #371: the conflict detectors paired a prohibition scoped to one purpose ("don't use X to
 * benchmark Y") with ordinary uses of X, reported each such pair twice (once per matching pair
 * definition, at high and again at warning), and read "Python 1" from a heading ending in
 * "to Python" followed by a numbered list item. The near misses here must still be reported.
 */

import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { detectConflicts, detectVersionConflicts } from '../src/conflicts.js';
import { scan } from '../src/scan.js';
import type { InstructionFile, InstructionSection } from '../src/types.js';

function file(filePath: string, text: string, imports: string[] = []): InstructionFile {
  const content = `${imports.map((t) => `@${t}\n`).join('')}${text}`;
  const section: InstructionSection = {
    id: `${filePath}:1`,
    filePath,
    heading: 'Rules',
    startLine: 1,
    endLine: text.split('\n').length,
    text,
    normalizedText: text.toLowerCase().trim(),
  };
  return {
    path: filePath,
    fileType: filePath.endsWith('CLAUDE.md') ? 'claude' : 'agents',
    content,
    sections: [section],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

const pair = (a: string, b: string) => [file('/repo/CLAUDE.md', a, ['AGENTS.md']), file('/repo/AGENTS.md', b)];
const conflicts = (a: string, b: string) => detectConflicts(pair(a, b)).filter((i) => i.category === 'conflict');
const versions = (a: string, b: string) => detectVersionConflicts(pair(a, b));
const fixture = (name: string) => path.resolve(__dirname, '../../../examples', name);
const conflictTitles = async (name: string) =>
  (await scan({ repoPath: fixture(name) })).issues.filter((i) => i.category === 'conflict').map((i) => `${i.severity} ${i.title}`);

describe('directive conflicts (#371)', () => {
  it('does not pair a purpose-scoped prohibition with an ordinary use', () => {
    expect(conflicts('- Use Larkspur formatter in pre-commit hooks.', "- Don't use Larkspur formatter to rewrite generated files.")).toEqual([]);
    expect(conflicts('Explain how to use Larkspur formatter.', 'Never use Larkspur formatter to rewrite generated files.')).toEqual([]);
  });

  it('still reports a prohibition for the same purpose the other rule uses it for, at high', () => {
    for (const [a, b] of [
      ['Use pnpm to install dependencies.', "Don't use pnpm to install dependencies."],
      ['Always use pnpm to install dependencies.', 'Never use pnpm to install dependencies.'],
    ] as const) {
      const issues = conflicts(a, b);
      expect(issues.map((i) => i.severity), `${a} / ${b}`).toEqual(['high']);
    }
  });

  it('still reports a prohibition whose purpose the positive phrases another way, at high', () => {
    for (const positive of [
      'Use npm for installing deps.',
      'Use npm in order to install deps.',
      'Use npm when installing deps.',
      'Use npm so as to install deps.',
      'Use npm, to install deps.',
      'Use npm (to install deps).',
      'Use npm to install deps.',
    ]) {
      expect(conflicts(positive, 'Never use npm to install deps.').map((i) => i.severity), positive).toEqual(['high']);
    }
  });

  it('compares a purpose past its simple inflections, not its synonyms', () => {
    expect(conflicts('Use pnpm to install deps.', 'Never use pnpm to installing deps.').map((i) => i.severity)).toEqual(['high']);
    expect(conflicts('Use pnpm to installs deps.', 'Never use pnpm to installed deps.').map((i) => i.severity)).toEqual(['high']);
    expect(conflicts('Use pnpm to run tests.', 'Never use pnpm to execute tests.')).toEqual([]);
  });

  it('does not pair prohibitions and uses for different purposes', () => {
    expect(conflicts('Use Larkspur formatter to lint templates.', "Don't use Larkspur formatter to rewrite generated files.")).toEqual([]);
  });

  it('keeps "always use X" against a purpose-scoped "never use X" at warning, as it does for "for Y"', () => {
    // "always" covers the purpose the prohibition rules out; a bare "use X" does not.
    expect(conflicts('Always use pnpm.', 'Never use pnpm to install.').map((i) => i.severity)).toEqual(['warning']);
    expect(conflicts('Always use pnpm.', 'Never use pnpm for installing.').map((i) => i.severity)).toEqual(['warning']);
    expect(conflicts('Use pnpm.', 'Never use pnpm to install.')).toEqual([]);
    expect(conflicts('Use pnpm.', 'Never use pnpm for installing.')).toEqual([]);
  });

  it('still reports an absolute prohibition against a use, once and at high', () => {
    const issues = conflicts('- Use Larkspur formatter on every changed file.', "- Don't use Larkspur formatter.");
    expect(issues.map((i) => `${i.severity} ${i.title}`)).toEqual(['high Possible conflicting instruction: Larkspur formatter']);
  });

  it('keeps "to" after a verb other than use absolute: a destination, not a purpose', () => {
    const issues = conflicts('Always push directly to main.', 'Never push directly to main.');
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('high');
  });

  it('reports a pair matched by several pair definitions once', () => {
    // "always" is in two pair definitions and the subject has two words, so the cross-pair pass
    // used to report the same two sentences again at warning.
    const issues = conflicts('Always rebase feature branches.', 'Never rebase feature branches.');
    expect(issues).toHaveLength(1);
    expect(issues[0]!.severity).toBe('high');
  });
});

describe('version conflicts (#371)', () => {
  it('does not read a numbered list item under a heading as the version of the name ending it', () => {
    const bindings = 'Python 3.12 is supported.\n\n### Exposing a new type to Python\n\n1. Add the binding.\n2. Register it.';
    expect(versions(bindings, '- Python 3.12 on every host.')).toEqual([]);
    expect(versions('### Calling into Python\n1. Add the binding.', '- Python 3.12 on every host.')).toEqual([]);
    expect(versions('Bindings for Python\n\n1 more step is needed.', '- Python 3.12 on every host.')).toEqual([]);
  });

  it('still reports two different Python versions, on one line or across a hard wrap', () => {
    expect(versions('Maintenance scripts target Python 2.7.', '- Python 3.12 on every host.').map((i) => i.title)).toEqual([
      'Version conflict: Python (2 vs 3)',
    ]);
    expect(versions('Maintenance scripts target Python 2.7.', 'The workers require Python\n3.12 on every host.').map((i) => i.title)).toEqual([
      'Version conflict: Python (2 vs 3)',
    ]);
  });

  it('compares major versions only, so Python 3.10 and 3.12 do not conflict (unchanged)', () => {
    expect(versions('Target Python 3.10.', 'Target Python 3.12.')).toEqual([]);
  });
});

describe('conflict scope fixtures (#371)', () => {
  it('fixture-conflict-scope: the near misses are reported, each once', async () => {
    expect((await conflictTitles('fixture-conflict-scope')).sort()).toEqual([
      'high Possible conflicting instruction: Larkspur formatter',
      'high Version conflict: Python (2 vs 3)',
    ]);
  });

  it('fixture-conflict-scope-clean: no conflict', async () => {
    expect(await conflictTitles('fixture-conflict-scope-clean')).toEqual([]);
  });

  it('fixture-mirrored-drift: the drifted rule is reported once, not again by a second pair', async () => {
    const titles = await conflictTitles('fixture-mirrored-drift');
    expect(titles).toEqual(['info Possible conflicting instruction: edited after merge']);
  });
});
