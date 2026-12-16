/**
 * #387: dead-reference shapes found on an unseen benchmark set. Each shape that
 * is now silent is paired with a near miss that must still be reported.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { denyListEntries, recognisedNameListEntries, sentencePathSpans } from '../src/reference-context.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../examples/fixture-unseen-refs',
);

const noFence = (lines: string[]): boolean[] => lines.map(() => false);

describe('reference-context helpers (#387)', () => {
  it('reads only the opening code spans of list items under a deny-list heading, up to the next heading', () => {
    const lines = [
      '## Out-of-Scope (Do Not Modify)',
      '- `A.md`',
      '- Regenerate with `gen.sh`.',
      'Prose naming `B.md`.',
      '### Detail',
      '- `C.md`',
      '## Next',
      '- `D.md`',
      '## Notes',
      '- Do not modify `E.md`.',
      'Never Touch',
      '-----------',
      '- `F.md`, `G.md`, or the others; see `H.md`',
      'Commands',
      '--------',
      '- `I.md`',
    ];
    expect([...denyListEntries(lines, noFence(lines))]).toEqual(['2:A.md', '13:F.md', '13:G.md']);
  });

  it('reads a bare list of five or more instruction-file names as names, not files', () => {
    const bare = ['- `.rules`', '- `AGENT.md`', '- `CLAUDE.md`', '- `GEMINI.md`', '- `AGENTS.md`', '- `docs/x.md`'];
    expect([...recognisedNameListEntries(bare, noFence(bare))]).toEqual([
      '1:.rules', '2:AGENT.md', '3:CLAUDE.md', '4:GEMINI.md', '5:AGENTS.md',
    ]);
    // Near misses: four names, a change of indent, and items that describe this repository's files.
    const four = ['- `AGENT.md`', '- `CLAUDE.md`', '- `GEMINI.md`', '- `AGENTS.md`'];
    expect(recognisedNameListEntries(four, noFence(four)).size).toBe(0);
    const nested = ['- `.rules`', '- `AGENT.md`', '- `CLAUDE.md`', '  - `GEMINI.md`', '  - `AGENTS.md`'];
    expect(recognisedNameListEntries(nested, noFence(nested)).size).toBe(0);
    const described = [
      '- `.rules` is unused', '- `AGENTS.md` is canonical', '- `AGENT.md` imports it',
      '- `CLAUDE.md` imports it', '- `GEMINI.md` mirrors it',
    ];
    expect(recognisedNameListEntries(described, noFence(described)).size).toBe(0);
  });

  it('returns the directory spans before a name in its clause, across wrapped lines', () => {
    const content = 'Read the docs in `node_modules/k/docs/` (start with\n`a.md` there). Then edit `b.md` in `src/x/`.\n';
    const offsets = [0, content.indexOf('\n') + 1, content.length];
    const spans = sentencePathSpans(content, offsets, [false, false, false]);
    expect(spans(content.indexOf('`a.md`'), 2)).toEqual(['node_modules/k/docs/']);
    // After the name, in another sentence or clause, or a single segment: not a location.
    expect(spans(content.indexOf('`b.md`'), 2)).toEqual([]);
    const more = 'Never edit `gen/out/`; change `c.md`. The build writes `dist/`, then `d.md`.\n';
    const spans2 = sentencePathSpans(more, [0, more.length], [false, false]);
    expect(spans2(more.indexOf('`c.md`'), 1)).toEqual([]);
    expect(spans2(more.indexOf('`d.md`'), 1)).toEqual([]);
  });

  it('reads a heading of thousands of spaces in linear time', () => {
    const lines = [`# a${' '.repeat(20000)}x`, `## Do not modify${' '.repeat(20000)}`, '- `A.md`'];
    const started = performance.now();
    expect([...denyListEntries(lines, noFence(lines))]).toEqual(['3:A.md']);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('fixture-unseen-refs', () => {
  it('reports only the genuinely broken references', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: FIXTURE });
    const deadRefs = report.issues
      .filter((i) => i.id.startsWith('dead-ref-'))
      .map((i) => `${i.locations?.[0]?.startLine}: ${i.evidence.join(' | ')}`)
      .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    expect(deadRefs).toEqual([
      // docs/AGENTS.md: a prose `../` link is checked; the bare code-span one after it is not.
      '5: Reference: [...](../parent-notes.md)',
      // A target that spells out directories, a link outside a Markdown sample,
      // or one inside a longer code span, is still checked.
      '24: Reference: [...](docs/sample-guide.md)',
      '25: Reference: [...](./ops/sample-runbook.md)',
      '29: Reference: [...](./text-fence-notes.md)',
      '32: Reference: [...](./panel-page.md)',
      '33: Reference: [...](./span-notes.md)',
      // Under the deny-list heading: an item that opens with words, and a span
      // after the item's opening names.
      '39: Reference: `scripts/regen-pages.sh`',
      '40: Reference: `scripts/make-history.sh`',
      // "A manual edit is overwritten" in a body sentence is not a deny-list heading.
      '56: Reference: `.release-manifest.json`',
      '57: Reference: `CHANGES.md`',
      // A described list of the repository's own instruction files is checked.
      '62: Reference: `AGENT.md`',
      '64: Reference: `CLAUDE.md`',
      // A name in the next sentence or clause, beside a committed directory, or
      // before the directory.
      '75: Reference: `kit-notes.md`',
      '76: Reference: `tools-notes.md`',
      '77: Reference: `gen-config.md`',
      '78: Reference: `gen-changes.md`',
      // Not in the declared package; only in a nested package; in both declared packages.
      '86: Reference: `lib/old_cache.py`',
      '87: Reference: `lib/plugin_only.py`',
      '88: Reference: `lib/shared_util.py`',
    ]);
  });
});

describe('declared import packages (#387)', () => {
  const repos: string[] = [];
  afterEach(() => {
    for (const repo of repos.splice(0)) fs.rmSync(repo, { recursive: true, force: true });
  });
  const deadRefs = async (files: Record<string, string>): Promise<string[]> => {
    const repo = makeTempRepo('promptci-unseen-refs-');
    repos.push(repo);
    for (const [rel, content] of Object.entries(files)) writeFile(repo, rel, content);
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: repo });
    return report.issues.filter((i) => i.id.startsWith('dead-ref-')).map((i) => i.evidence[0]!).sort();
  };
  const files = {
    'AGENTS.md': '# Agents\n\n- The helper is `lib/helper.py`.\n- The old one is `lib/gone.py`.\n',
    'src/acme/__init__.py': '',
    'src/acme/lib/helper.py': '"""Helper."""\n',
  };
  const both = ['Reference: `lib/gone.py`', 'Reference: `lib/helper.py`'];
  const where = '[project]\nname = "acme"\n\n[tool.setuptools.packages.find]\nwhere = ["src"]\n';

  it('reads poetry `packages` with `from`', async () => {
    const pyproject = '[tool.poetry]\nname = "acme"\npackages = [{ include = "acme", from = "src" }]\n';
    expect(await deadRefs({ ...files, 'pyproject.toml': pyproject })).toEqual(['Reference: `lib/gone.py`']);
  });

  it('reads setuptools `packages.find` `where`', async () => {
    expect(await deadRefs({ ...files, 'pyproject.toml': where })).toEqual(['Reference: `lib/gone.py`']);
  });

  it('reads setuptools `package-dir`', async () => {
    const pyproject = '[project]\nname = "acme"\n\n[tool.setuptools]\npackage-dir = {"" = "src"}\n';
    expect(await deadRefs({ ...files, 'pyproject.toml': pyproject })).toEqual(['Reference: `lib/gone.py`']);
  });

  it('ignores a path quoted in a comment', async () => {
    const pyproject = '[tool.hatch.build.targets.wheel]\npackages = [\n  "src/other", # was "src/acme"\n]\n';
    expect(await deadRefs({ ...files, 'pyproject.toml': pyproject })).toEqual(both);
  });

  it('resolves nothing without a declaration, below a non-package directory, or when two packages have the path', async () => {
    expect(await deadRefs({ ...files, 'pyproject.toml': '[project]\nname = "acme"\n' })).toEqual(both);
    const noInit = { 'AGENTS.md': files['AGENTS.md'], 'src/acme/lib/helper.py': files['src/acme/lib/helper.py'] };
    expect(await deadRefs({ ...noInit, 'pyproject.toml': where })).toEqual(both);
    const twin = { 'src/other/__init__.py': '', 'src/other/lib/helper.py': '"""Twin."""\n' };
    expect(await deadRefs({ ...files, ...twin, 'pyproject.toml': where })).toEqual(both);
  });
});
