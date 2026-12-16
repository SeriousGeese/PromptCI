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
  alternativeFileNames,
  hasDotTwin,
  hasTemplateSegment,
  imperativeCreationTarget,
  imperativeRemovalTarget,
  isLinkLabelWithTarget,
  namesUnderTemplatedDir,
  runtimeRootedPaths,
} from '../src/reference-context.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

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

  it('finds a file a step asks the reader to remove, only right after the verb', () => {
    expect(imperativeRemovalTarget('- **Remove `DRAFT.md` before opening the PR** - then push.')).toBe('DRAFT.md');
    expect(imperativeRemovalTarget('2. Delete the `notes/tmp.md`.')).toBe('notes/tmp.md');
    expect(imperativeRemovalTarget('Do not remove `docs/keep.md`.')).toBeUndefined();
    expect(imperativeRemovalTarget('Remove the entry from `docs/list.md`.')).toBeUndefined();
    // Second-pass review: the instruction must end at the span or go on with a time or condition.
    expect(imperativeRemovalTarget('1. Remove `f.md` from the index, it must exist.')).toBeUndefined();
    expect(imperativeRemovalTarget('- Remove `a.md` and read `b.md`.')).toBeUndefined();
    expect(imperativeRemovalTarget('Delete `c.md`, then see `d.md`.')).toBe('c.md');
    expect(imperativeRemovalTarget('Remove `g.md` after copying it.')).toBe('g.md');
  });

  it('groups bare names offered as alternatives for one file', () => {
    expect(alternativeFileNames('Read the `a.toml`, `b.toml`, or `.b.toml` file nearest the source.')).toEqual([
      ['a.toml', 'b.toml', '.b.toml'],
    ]);
    expect(alternativeFileNames('Use a `x.toml` or `y.toml` file.')).toEqual([['x.toml', 'y.toml']]);
    // Second-pass review: mixed extensions, or a path anywhere in the list, is no group.
    expect(alternativeFileNames('Read `package.json` or `needs-this.md` file.')).toEqual([]);
    expect(alternativeFileNames('Edit `src/ok.ts`, `gone.ts`, or `package.json` file.')).toEqual([]);
    expect(alternativeFileNames('Edit `src/ok.ts`, `gone.ts`, or `other.ts` file.')).toEqual([]);
    // Only a name whose hidden-file twin is listed is judged against the others.
    expect(hasDotTwin('.b.toml', ['a.toml', 'b.toml', '.b.toml'])).toBe(true);
    expect(hasDotTwin('b.toml', ['a.toml', 'b.toml', '.b.toml'])).toBe(true);
    expect(hasDotTwin('missing-real.md', ['README.md', 'CONTRIBUTING.md', 'missing-real.md'])).toBe(false);
    // Not a choice of names for one file: no "or", no "file", or a path.
    expect(alternativeFileNames('Read `a.md` or `b.md` first.')).toEqual([]);
    expect(alternativeFileNames('The `a.toml` and `b.toml` file pair.')).toEqual([]);
    expect(alternativeFileNames('The `docs/a.md` or `docs/b.md` file.')).toEqual([]);
    // A long run is a list of something else, not one file's names.
    expect(alternativeFileNames(`${'`a.toml`, '.repeat(10)}or \`b.toml\` file`)).toEqual([]);
  });

  it('reads paths only under a run-time directory the text creates', () => {
    const made = 'out="$(mktemp -d)"\nUnzip into `$out/bundle`, then open `${out}/bundle/diff.json`.';
    expect(runtimeRootedPaths(made)).toEqual(['bundle', 'bundle/diff.json']);
    expect(runtimeRootedPaths('mkdir -p "$stage"\ncp x "$stage/a/b.json"')).toEqual(['a/b.json']);
    // Second-pass review: a variable nothing creates may be the checkout.
    expect(runtimeRootedPaths('Read `$APP_DIR/src/gone.ts`.')).toEqual([]);
    expect(runtimeRootedPaths('out=$(mktemp -d)\n$other/x.json')).toEqual([]);
    // Variables that name the checkout, a plugin or skill, or home point at real files, created or not.
    expect(runtimeRootedPaths('REPO_ROOT=$(mktemp -d)\n$REPO_ROOT/a.md')).toEqual([]);
  });
});

describe('fixture-reference-shapes', () => {
  it('reports only the genuinely broken references', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: FIXTURE });
    const deadRefs = report.issues
      .filter((i) => i.title.startsWith('Broken file reference'))
      .map((i) => i.title.replace('Broken file reference: ', ''))
      .sort();
    const skillRefs = report.issues
      .filter((i) => i.title.includes('bundled file'))
      .flatMap((i) => i.evidence.filter((e) => e.startsWith('Reference: ')).map((e) => e.slice('Reference: '.length)))
      .sort();
    expect(deadRefs).toEqual([
      '.legacy.toml',
      '1.2.x.md',
      'GUIDE.md',
      'NAME.md',
      'PATCH-NOTES.md',
      'base.md',
      'gone.md',
      'keep-me.md',
      'legacy.toml',
      'listed.md',
      'missing-guide.md',
      'missing-real.md',
      'missing-setup.sh',
      'missing.json',
      'ok.ts',
    ]);
    expect(skillRefs).toEqual([
      'reactivity/removed.js',
      'report-bundle/baseline.json',
      'scripts/collect.py',
      'scripts/prepare.py',
      'src/gone.ts',
      'support/helper.py',
    ]);
  });

  it('reports only the genuinely broken commands', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: FIXTURE });
    const commands = report.issues
      .filter((i) => i.id.startsWith('cmd-validity-'))
      .map((i) => `${path.relative(FIXTURE, i.locations?.[0]?.filePath ?? '').replace(/\\/g, '/')}: ${i.title}`)
      .sort();
    expect(commands).toEqual([
      'AGENTS.md: Possible reference to missing command or file: `./scripts/missing-setup.sh`',
      'AGENTS.md: Possible reference to missing command or file: `node tasks/jobs/missing-job.js`',
      'AGENTS.md: Possible reference to missing command or file: `node tools/missing-tool.js`',
      'AGENTS.md: Possible reference to missing command or file: `node tools/missing-watch.js`',
      'packages/widget/AGENTS.md: Command may need a working directory: `npm run lint:assets`',
      'packages/widget/AGENTS.md: Possible reference to missing command or file: `npm run build:assets`',
    ]);
  });
});
