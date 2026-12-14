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
 * fixture-conflict-seed-missed holds phrasings of shapes 2 and 4 that are NOT reported today; they
 * are documented known misses, not a statement that the detector should stay silent.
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
      expect(lines(await conflictIssues('cross-file-clean'))).toEqual([]);
    });
  });

  describe('shape 2: a stated practice against a prohibition', () => {
    it('fixture-conflict-seed-practice: "We use", "This project uses", "We prefer" and "We always" are held against a prohibition', async () => {
      const issues = await conflictIssues('practice');
      expect(lines(issues)).toEqual([
        'warning Possible conflicting instruction: Lombok',
        'warning Possible conflicting instruction: Zustand',
        'warning Possible conflicting instruction: named exports',
        'warning Possible conflicting instruction: squash commits before',
      ]);
      expectHints(issues);
    });

    it('fixture-conflict-seed-practice-clean: descriptions of code, past practice, other projects and questions stay clean', async () => {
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
        'warning Possible conflicting instruction: copied into test',
        'warning Possible conflicting instruction: includes soft-deleted rows',
        'warning Possible conflicting instruction: merged back',
        'warning Possible conflicting instruction: rebased once they',
      ]);
      expectHints(issues);
      // AGENTS.md and .github/copilot-instructions.md are read together by one agent, so the
      // findings are not demoted to information as in fixture-mirrored-drift.
      expect(issues.some((i) => i.summary.includes('No single agent loads these files together'))).toBe(false);
    });

    it('fixture-conflict-seed-mirror-clean: copies whose wording drifted but whose polarity did not stay clean', async () => {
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

    it('fixture-conflict-seed-version-clean: two minors of one major, a floor that is met and a release fact stay clean', async () => {
      expect(lines(await conflictIssues('version-clean'))).toEqual([]);
    });
  });

  describe('documented known misses', () => {
    // fixture-conflict-seed-missed holds seven contradictions across an @ import. None is reported
    // today. This expectation records the current output; it is not the wanted one. When a
    // detector change starts to report one, move that pair to the must-report fixture of its shape.
    it('fixture-conflict-seed-missed: reports nothing today', async () => {
      expect(lines(await conflictIssues('missed'))).toEqual([]);
    });

    // Shape 2. The "use / do not use" pair reads "use", not "uses", on its positive side.
    it.todo('shape 2: "This project uses Ktor for the HTTP layer." against "Never use Ktor."');
    // Shape 2. "prefers" is not read as the positive side of "prefer / avoid".
    it.todo('shape 2: "Our team prefers default exports." against "Avoid default exports."');
    // Shape 2. A practice stated with no anchor word ("always", "use", "prefer") has no positive side.
    it.todo('shape 2: "We squash commits before merging." against "Never squash commits before merging."');
    // Shape 4. A mirror is compared only between two anchored statements (always / never); a plain
    // statement against its negation has no anchor on the positive side.
    it.todo('shape 4: "The nightly export includes soft-deleted rows." against "…does not include soft-deleted rows."');
    it.todo('shape 4: "Hotfixes are merged back to main." against "Hotfixes are not merged back to main."');
    it.todo('shape 4: "Route handlers must import the database client directly." against "…must not import…"');
    it.todo('shape 4: "Snapshots are committed with the test." against "Snapshots are never committed with the test."');
  });
});
