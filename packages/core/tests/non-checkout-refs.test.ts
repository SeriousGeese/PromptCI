/**
 * #436: paths the text says are not part of this checkout (output, another
 * repository's or an installed package's files, paths inside an archive or a
 * run-time folder, config locations a tool reads) are not broken references.
 * Each shape is paired with a near miss that must still be reported.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { notInCheckoutReader, notInCheckoutReason } from '../src/non-checkout-paths.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRIGGER = path.resolve(HERE, '../../../examples/fixture-non-checkout-refs');
const CLEAN = path.resolve(HERE, '../../../examples/fixture-non-checkout-refs-clean');

type Issue = { id: string; evidence?: string[] };
const deadRefs = (issues: Issue[]): string[] =>
  issues
    .filter((i) => i.id.startsWith('dead-ref-') || i.id.startsWith('ai-config-skill-dead-ref-'))
    .flatMap((i) => (i.evidence ?? []).filter((e) => e.startsWith('Reference: ')))
    .map((e) => e.slice('Reference: '.length).replace(/`/g, ''))
    .sort();

const nothingExists = (): boolean => false;

describe('notInCheckoutReader (#436)', () => {
  it('reads a possessive owner as another repository, but not the project or the checkout itself', () => {
    const text = "Check ty's `docs/a.md` and\n`docs/b.md`. Edit the project's `docs/c.md` and ruff's `docs/d.md`, not the sibling's `docs/e.md`.\n";
    const read = notInCheckoutReader(text, 'ruff');
    expect(read(1, 'docs/a.md')?.reason).toBe('other-repository');
    expect(read(2, 'docs/b.md')?.reason).toBe('other-repository');
    expect(read(2, 'docs/c.md')).toBeUndefined();
    expect(read(2, 'docs/d.md')).toBeUndefined();
    expect(read(2, 'docs/e.md')).toBeUndefined();
  });

  it('reads output verbs with a destination, but keeps a list whose other paths exist', () => {
    const text = [
      'The release tool writes `.release-manifest.json`, so a manual edit is overwritten.',
      'The recorder writes the request body, but not the headers, to `codex/requests.jsonl`.',
      'Release-please writes versions to `src/_version.py`, `.manifest.json`, and `CHANGELOG.md`.',
      'The script reads a config and then opens `docs/x.md`.',
      'See `out/report.json`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    // No destination: a tool may write a committed file, so it is still a reference.
    expect(read(1, '.release-manifest.json')).toBeUndefined();
    expect(notInCheckoutReason(read, 2, 'codex/requests.jsonl', nothingExists)).toBe('output');
    const changelogExists = (p: string): boolean => p === 'CHANGELOG.md';
    expect(notInCheckoutReason(read, 3, '.manifest.json', changelogExists)).toBeUndefined();
    expect(notInCheckoutReason(read, 3, '.manifest.json', nothingExists)).toBe('output');
    expect(read(4, 'docs/x.md')).toBeUndefined();
    expect(read(5, 'out/report.json')).toBeUndefined();
  });

  it('reads generated, gitignored and archive-internal paths', () => {
    const text = [
      'Packages include a generated `RELEASE_NOTES.md` file.',
      '(`sqlite/index.ts` and `postgres/index.ts` are gitignored build artifacts)',
      'It reads `META-INF/MANIFEST.MF` out of each ZIP.',
      '`docs/guide.md` is the guide.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(read(1, 'RELEASE_NOTES.md')?.reason).toBe('output');
    expect(read(2, 'sqlite/index.ts')?.reason).toBe('output');
    expect(read(2, 'postgres/index.ts')?.reason).toBe('output');
    expect(read(3, 'META-INF/MANIFEST.MF')?.reason).toBe('archive-internal');
    expect(read(4, 'docs/guide.md')).toBeUndefined();
  });

  it('reads a GitHub link to another repository or an installed copy only for a first directory the checkout lacks', () => {
    const text = [
      'Write the [docs](https://github.com/acme/other-docs). Add a row to `python/index.md`.',
      '',
      'File an [issue](https://github.com/acme/other-docs/issues/1) and edit `python/index.md`.',
      '',
      'Diff against `fancylib/core.py`. Locate the installed source.',
      '',
      'Edit `src/thing.py`, see [this repo](https://github.com/acme/self).',
    ].join('\n');
    const read = notInCheckoutReader(text, 'self');
    expect(notInCheckoutReason(read, 1, 'python/index.md', nothingExists)).toBe('other-repository');
    const pythonDir = (p: string, asDir: boolean): boolean => asDir && p === 'python';
    expect(notInCheckoutReason(read, 1, 'python/index.md', pythonDir)).toBeUndefined();
    expect(read(3, 'python/index.md')).toBeUndefined();
    expect(notInCheckoutReason(read, 5, 'fancylib/core.py', nothingExists)).toBe('installed-package');
    expect(read(7, 'src/thing.py')).toBeUndefined();
  });

  it('reads run-time folders and project config twins of home paths', () => {
    const text = [
      'Results go to `<runDir>/judge/summary.txt`; `judge/map.json` maps them back.',
      'Put helpers in `$BH_AGENT_WORKSPACE/helpers.py`.',
      'Use `agent-workspace/helpers.py` and `other/helpers.py`.',
      '- Global: `~/.tool/hooks/TaskStart`',
      '- Workspace: `.tool/hooks/TaskStart`',
      '- Workspace: `.tool/hooks/TaskEnd`',
      'Files under `<package>/src/` are sources; see `src/x.ts`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(notInCheckoutReason(read, 1, 'judge/map.json', nothingExists)).toBe('run-directory');
    expect(notInCheckoutReason(read, 1, 'judge/map.json', (p, asDir) => asDir && p === 'judge')).toBeUndefined();
    expect(notInCheckoutReason(read, 3, 'agent-workspace/helpers.py', nothingExists)).toBe('run-directory');
    expect(read(3, 'other/helpers.py')).toBeUndefined();
    expect(read(5, '.tool/hooks/TaskStart')?.reason).toBe('config-location');
    expect(read(6, '.tool/hooks/TaskEnd')).toBeUndefined();
    // `<package>` is not a run-time placeholder.
    expect(read(7, 'src/x.ts')).toBeUndefined();
  });
});

describe('fixture-non-checkout-refs and its clean twin (#436)', () => {
  it('still reports references the text says are here', async () => {
    const refs = deadRefs((await scan({ repoPath: TRIGGER })).issues as Issue[]);
    expect(refs).toEqual(
      expect.arrayContaining([
        'docs/missing-guide.md',
        '.release-manifest.json',
        'docs/platforms.md',
        '.tool/hooks.json',
        'scripts/run_report.py',
        'scripts/foo.py',
      ]),
    );
  });

  it('reports nothing for output, other-repository, installed, archive, run-time and config-location paths', async () => {
    expect(deadRefs((await scan({ repoPath: CLEAN })).issues as Issue[])).toEqual([]);
  });
});
