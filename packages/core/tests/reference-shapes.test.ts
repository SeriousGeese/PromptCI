/**
 * Path-reference shapes that are not claims a file exists in the checkout,
 * found by the detector precision audit (Docs/research/detector-precision/),
 * each paired with a near miss that must still be reported.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import {
  hasTemplateSegment,
  imperativeCreationTarget,
  isLinkLabelWithTarget,
  namesUnderTemplatedDir,
} from '../src/reference-context.js';

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../examples/fixture-reference-shapes',
);

describe('reference-context helpers', () => {
  it('reads a code span in a link label as display text only when the link has a target', () => {
    const line = 'See [`a/b.md`](../../a/b.md) and [`c.md`](#c) and `d.md`.';
    expect(isLinkLabelWithTarget(line, line.indexOf('`a/b.md`'))).toBe(true);
    expect(isLinkLabelWithTarget(line, line.indexOf('`c.md`'))).toBe(false);
    expect(isLinkLabelWithTarget(line, line.indexOf('`d.md`'))).toBe(false);
  });

  it('finds an imperative creation step only on a line of its own', () => {
    expect(imperativeCreationTarget('Create `.github/workflows/x.yml`:')).toBe('.github/workflows/x.yml');
    expect(imperativeCreationTarget('2. Add `docs/notes.md`.')).toBe('docs/notes.md');
    expect(imperativeCreationTarget('See `docs/x.md` and create a branch')).toBeUndefined();
    expect(imperativeCreationTarget('Create `a.md` from `b.md`')).toBeUndefined();
  });

  it('treats upper-case template tokens and example directories as templates', () => {
    expect(hasTemplateSegment('changelogs/0.MINOR.x.md')).toBe(true);
    expect(hasTemplateSegment('notes/YYYY-MM-DD.md')).toBe(true);
    expect(hasTemplateSegment('./my_project/pyproject.toml')).toBe(true);
    // A real name: the token is the whole name, or the name has no template token.
    expect(hasTemplateSegment('docs/NAME.md')).toBe(false);
    expect(hasTemplateSegment('CLAUDE.local.md')).toBe(false);
    expect(hasTemplateSegment('builds/1.2.x.md')).toBe(false);
    expect(hasTemplateSegment('my_project.md')).toBe(false);
    // Second-pass review: real names that carry a token, and a real example directory.
    expect(hasTemplateSegment('docs/PATCH-NOTES.md')).toBe(false);
    expect(hasTemplateSegment('docs/VERSION_HISTORY.md')).toBe(false);
    expect(hasTemplateSegment('examples/my-app/src/index.ts')).toBe(false);
  });

  it('lists bare names written after a templated directory', () => {
    expect(namesUnderTemplatedDir('Artifacts in `runs/<run>/`: `report.md`, `out/x.json`, `run.json`.')).toEqual([
      'report.md',
      'run.json',
    ]);
    expect(namesUnderTemplatedDir('Before `runs/<run>/`? no: `a.md` first')).toEqual(['a.md']);
    expect(namesUnderTemplatedDir('`report.md` is written to `runs/`')).toEqual([]);
  });
});

describe('fixture-reference-shapes', () => {
  it('reports only the genuinely broken references', async () => {
    const report = await scan({ repoPath: FIXTURE });
    const deadRefs = report.issues
      .filter((i) => i.title.startsWith('Broken file reference'))
      .map((i) => i.title.replace('Broken file reference: ', ''))
      .sort();
    const skillRefs = report.issues
      .filter((i) => i.title.includes('bundled file'))
      .flatMap((i) => i.evidence.filter((e) => e.startsWith('Reference: ')).map((e) => e.slice('Reference: '.length)))
      .sort();
    expect(deadRefs).toEqual(['1.2.x.md', 'NAME.md', 'PATCH-NOTES.md', 'base.md', 'gone.md', 'missing-guide.md', 'missing.json']);
    expect(skillRefs).toEqual(['reactivity/removed.js', 'scripts/collect.py', 'support/helper.py']);
  });
});
