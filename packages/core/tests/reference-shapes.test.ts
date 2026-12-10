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
  hasTemplateSegment,
  imperativeCreationTarget,
  imperativeRemovalTarget,
  isLinkLabelWithTarget,
  namesUnderTemplatedDir,
  runtimeRootedPaths,
  segmentSuffixes,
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

  it('finds a file a step asks the reader to remove, only right after the verb', () => {
    expect(imperativeRemovalTarget('- **Remove `DRAFT.md` before opening the PR** - then push.')).toBe('DRAFT.md');
    expect(imperativeRemovalTarget('2. Delete the `notes/tmp.md`.')).toBe('notes/tmp.md');
    expect(imperativeRemovalTarget('Do not remove `docs/keep.md`.')).toBeUndefined();
    expect(imperativeRemovalTarget('Remove the entry from `docs/list.md`.')).toBeUndefined();
  });

  it('groups bare names offered as alternatives for one file', () => {
    expect(alternativeFileNames('Read the `a.toml`, `b.toml`, or `.b.toml` file nearest the source.')).toEqual([
      ['a.toml', 'b.toml', '.b.toml'],
    ]);
    expect(alternativeFileNames('Use a `x.toml` or `y.toml` file.')).toEqual([['x.toml', 'y.toml']]);
    // Not a choice of names for one file: no "or", no "file", or a path.
    expect(alternativeFileNames('Read `a.md` or `b.md` first.')).toEqual([]);
    expect(alternativeFileNames('The `a.toml` and `b.toml` file pair.')).toEqual([]);
    expect(alternativeFileNames('The `docs/a.md` or `docs/b.md` file.')).toEqual([]);
    // A long run is a list of something else, not one file's names.
    expect(alternativeFileNames(`${'`a.toml`, '.repeat(10)}or \`b.toml\` file`)).toEqual([]);
  });

  it('reads paths written under a shell variable', () => {
    const paths = runtimeRootedPaths('Unzip into `$out/bundle`, then open `${out}/bundle/diff.json`.');
    expect(paths).toEqual(['bundle', 'bundle/diff.json']);
    const suffixes = segmentSuffixes(paths);
    expect(suffixes.has('bundle/diff.json')).toBe(true);
    expect(suffixes.has('diff.json')).toBe(true);
    expect(suffixes.has('bundle/other.json')).toBe(false);
    expect(suffixes.has('le/diff.json')).toBe(false);
    // Variables that name the checkout, a plugin or skill, or home point at real files.
    expect(
      runtimeRootedPaths('$REPO_ROOT/a.md ${CLAUDE_PLUGIN_ROOT}/b.md $GITHUB_WORKSPACE/c.md $projectDir/d.md $HOME/e.md'),
    ).toEqual([]);
    expect(runtimeRootedPaths('$report_dir/x.json')).toEqual(['x.json']);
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
    expect(deadRefs).toEqual([
      '.legacy.toml',
      '1.2.x.md',
      'NAME.md',
      'PATCH-NOTES.md',
      'base.md',
      'gone.md',
      'keep-me.md',
      'legacy.toml',
      'missing-guide.md',
      'missing-setup.sh',
      'missing.json',
    ]);
    expect(skillRefs).toEqual([
      'reactivity/removed.js',
      'report-bundle/baseline.json',
      'scripts/collect.py',
      'scripts/prepare.py',
      'support/helper.py',
    ]);
  });

  it('reports only the genuinely broken commands', async () => {
    const report = await scan({ repoPath: FIXTURE });
    const commands = report.issues
      .filter((i) => i.id.startsWith('cmd-validity-'))
      .map((i) => `${path.relative(FIXTURE, i.locations?.[0]?.filePath ?? '').replace(/\\/g, '/')}: ${i.title}`)
      .sort();
    expect(commands).toEqual([
      'AGENTS.md: Possible reference to missing command or file: `./scripts/missing-setup.sh`',
      'AGENTS.md: Possible reference to missing command or file: `node tools/missing-watch.js`',
      'packages/widget/AGENTS.md: Command may need a working directory: `npm run lint:assets`',
      'packages/widget/AGENTS.md: Possible reference to missing command or file: `npm run build:assets`',
    ]);
  });
});
