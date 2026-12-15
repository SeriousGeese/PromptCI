/**
 * #443: seeded fixtures that pin what the directive-conflict and version-conflict detectors report
 * today, one must-report fixture and one near-miss twin that must stay clean for each shape the
 * issue lists:
 *
 *   1. one rule against another across co-loaded files  (fixture-conflict-seed-cross-file)
 *   2. a stated practice against a prohibition          (fixture-conflict-seed-practice)
 *   3. a scoped rule against an always-loaded file      (fixture-conflict-seed-scoped)
 *   4. mirrored copies whose polarity drifted           (fixture-conflict-seed-mirror)
 *   +  two files naming different major versions        (fixture-conflict-seed-version)
 *
 * A fixture is not a precision sample: these keep recall pinned while real examples are collected.
 * The seven phrasings of shapes 2 and 4 that #563 recorded as known misses are reported now and sit
 * in the must-report fixture of their shape; the three over-reports it recorded sit in the clean
 * twins (cross-file-clean, version-clean).
 *
 * Older fixtures touch the same shapes in passing (fixture-conflict-roles holds one pair each of
 * shapes 2, 3 and 4 in one repository; fixture-mirrored-drift holds a mirror no agent co-loads,
 * reported as information). The fixtures here give each shape its own repository and twin.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import type { PromptCiIssue } from '../src/types.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const SCOPED_NOTE = 'loaded only for part of the work';

const conflictIssues = async (name: string): Promise<PromptCiIssue[]> =>
  (await scan({ repoPath: path.join(EXAMPLES, `fixture-conflict-seed-${name}`) })).issues.filter((i) => i.category === 'conflict');
const lines = (issues: PromptCiIssue[]) => issues.map((i) => `${i.severity} ${i.title}`).sort();
const isVersion = (i: PromptCiIssue) => i.id.startsWith('version-conflict-');

/** Every directive conflict is an unscored hint, warning at most (#412). */
function expectHints(issues: PromptCiIssue[]): void {
  expect(issues.every((i) => i.tags?.includes('unscored'))).toBe(true);
  expect(issues.every((i) => !isVersion(i))).toBe(true);
}

describe('seeded conflict fixtures (#443)', () => {
  describe('shape 1: one rule against another across co-loaded files', () => {
    it('fixture-conflict-seed-cross-file: each opposite pair across an @ import is reported', async () => {
      const issues = await conflictIssues('cross-file');
      expect(lines(issues)).toEqual([
        'warning Possible conflicting instruction: Biome',
        'warning Possible conflicting instruction: commit generated files',
        'warning Possible conflicting instruction: rebase feature branches',
      ]);
      expectHints(issues);
      // Both files are in one context every turn, so no finding is qualified.
      expect(issues.some((i) => i.summary.includes(SCOPED_NOTE))).toBe(false);
      // Each finding points at both files.
      for (const i of issues) {
        expect([...new Set((i.locations ?? []).map((l) => path.basename(l.filePath)))].sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
      }
    });

    it('fixture-conflict-seed-cross-file-clean: agreeing, differently-aimed and purpose-scoped rules stay clean', async () => {
      // Includes the over-reports #563 recorded: "Always rebase feature branches ..." against
      // "Never rebase release branches." (another kind of branch), and "Use Django 5." against "Do
      // not use Django 4 APIs." (another major version; a version under a prohibition is not a
      // version conflict either).
      expect(lines(await conflictIssues('cross-file-clean'))).toEqual([]);
    });
  });

  describe('shape 2: a stated practice against a prohibition', () => {
    it('fixture-conflict-seed-practice: "We use", "This project uses", "We prefer" and "We always" are held against a prohibition', async () => {
      const issues = await conflictIssues('practice');
      expect(lines(issues)).toEqual([
        'warning Possible conflicting instruction: Ktor',
        'warning Possible conflicting instruction: Lombok',
        'warning Possible conflicting instruction: Zustand',
        'warning Possible conflicting instruction: barrel files',
        'warning Possible conflicting instruction: named exports',
        'warning Possible conflicting instruction: rebase feature branches',
        'warning Possible conflicting instruction: squash commits before',
      ]);
      expectHints(issues);
    });

    // The three shape-2 misses #563 recorded, each with the sentences it is read from.
    it.each([
      ['"This project uses Ktor for the HTTP layer." against "Never use Ktor."', 'Ktor', '- This project uses Ktor for the HTTP layer.', '- Never use Ktor.'],
      ['"Our team prefers barrel files." against "Avoid barrel files."', 'barrel files', '- Our team prefers barrel files.', '- Avoid barrel files.'],
      [
        'a practice with no directive word: "We rebase feature branches onto main." against "Never rebase …"',
        'rebase feature branches',
        '- We rebase feature branches onto main.',
        '- Never rebase feature branches onto main.',
      ],
    ])('shape 2: %s', async (_name, subject, positive, negative) => {
      const found = (await conflictIssues('practice')).filter((i) => i.title.endsWith(`: ${subject}`));
      expect(found).toHaveLength(1);
      expect(found[0]!.evidence).toEqual([positive, negative]);
    });

    it('fixture-conflict-seed-practice-clean: descriptions of code or tools, past practice, other projects, what the project avoids or never does, and questions stay clean', async () => {
      expect(lines(await conflictIssues('practice-clean'))).toEqual([]);
    });
  });

  describe('shape 3: a scoped rule against an always-loaded file (same session)', () => {
    it('fixture-conflict-seed-scoped: a path-scoped rule of each agent is reported, and the finding says it is held part of the time', async () => {
      const issues = await conflictIssues('scoped');
      expect(lines(issues)).toEqual([
        'warning Possible conflicting instruction: Prisma',
        'warning Possible conflicting instruction: Tailwind',
        'warning Possible conflicting instruction: migrations through',
      ]);
      expectHints(issues);
      expect(issues.every((i) => i.summary.includes(SCOPED_NOTE))).toBe(true);
      const scopedSide = (title: string) =>
        (issues.find((i) => i.title.endsWith(title))?.locations ?? [])
          .map((l) => path.basename(l.filePath))
          .filter((f) => f !== 'AGENTS.md');
      expect(scopedSide('Prisma')).toEqual(['api.md']); // .claude/rules, `paths`
      expect(scopedSide('migrations through')).toEqual(['migrations.mdc']); // .cursor/rules, `globs`
      expect(scopedSide('Tailwind')).toEqual(['styles.instructions.md']); // .github/instructions, `applyTo`
    });

    it('fixture-conflict-seed-scoped-clean: scoped rules whose paths never overlap, and a purpose-scoped prohibition, stay clean', async () => {
      expect(lines(await conflictIssues('scoped-clean'))).toEqual([]);
    });
  });

  describe('shape 4: mirrored copies whose polarity drifted', () => {
    it('fixture-conflict-seed-mirror: each always/never drift between two co-loaded copies is reported', async () => {
      const issues = await conflictIssues('mirror');
      expect(lines(issues)).toEqual([
        'warning Possible conflicting instruction: committed',
        'warning Possible conflicting instruction: copied into test',
        'warning Possible conflicting instruction: import',
        'warning Possible conflicting instruction: include archived projects',
        'warning Possible conflicting instruction: includes soft-deleted rows',
        'warning Possible conflicting instruction: merged back',
        'warning Possible conflicting instruction: merged back',
        'warning Possible conflicting instruction: rebased once they',
      ]);
      expectHints(issues);
      // AGENTS.md and .github/copilot-instructions.md are read together by one agent, so the
      // findings are not demoted to information as in fixture-mirrored-drift.
      expect(issues.some((i) => i.summary.includes('No single agent loads these files together'))).toBe(false);
    });

    // The four shape-4 misses #563 recorded: a statement against its own negation, with no
    // "always" on the plain side. Each is reported once, on the two sentences' own lines.
    it.each([
      ['"… includes archived projects." against "… does not include archived projects."', 'The weekly digest includes archived projects.', 'The weekly digest does not include archived projects.'],
      ['"… are merged back …" against "… are not merged back …"', 'Backports are merged back to the release branch.', 'Backports are not merged back to the release branch.'],
      ['"… must import …" against "… must not import …"', 'Route handlers must import the database client directly.', 'Route handlers must not import the database client directly.'],
      ['"… are committed …" against "… are never committed …"', 'Snapshots are committed with the test.', 'Snapshots are never committed with the test.'],
    ])('shape 4: %s', async (_name, plain, negated) => {
      const found = (await conflictIssues('mirror')).filter((i) => i.evidence?.[0] === plain);
      expect(found).toHaveLength(1);
      expect(found[0]!.evidence).toEqual([plain, negated]);
      expect(found[0]!.summary).toContain('read the same apart from a negation');
      const [a, b] = found[0]!.locations ?? [];
      expect(path.basename(a!.filePath)).toBe('AGENTS.md');
      expect(path.basename(b!.filePath)).toBe('copilot-instructions.md');
      expect(a!.startLine).toBe(a!.endLine);
      expect(a!.startLine).toBe(b!.startLine); // the two copies keep the same lines
    });

    it('fixture-conflict-seed-mirror-clean: copies whose wording drifted but whose polarity did not stay clean', async () => {
      // Also: both copies negated, a negated copy that names something else, and "This is required"
      // against "This is not required" after two different sentences.
      expect(lines(await conflictIssues('mirror-clean'))).toEqual([]);
    });
  });

  describe('version conflicts (detectVersionConflicts)', () => {
    it('fixture-conflict-seed-version: different major versions across an @ import are reported', async () => {
      const issues = await conflictIssues('version');
      // Measured today: warning and unscored, not the "high and scored" #443 describes.
      expect(lines(issues)).toEqual([
        'warning Version conflict: Java (17 vs 21)',
        'warning Version conflict: Python (2 vs 3)',
        'warning Version conflict: React (18 vs 19)',
      ]);
      expect(issues.every(isVersion)).toBe(true);
    });

    it('fixture-conflict-seed-version-clean: two minors of one major, a floor that is met, a release fact and the version a migration left behind stay clean', async () => {
      // "Use Django 5." against "Migrated from Django 4 last year." is the over-report #563 recorded.
      expect(lines(await conflictIssues('version-clean'))).toEqual([]);
    });
  });
});
