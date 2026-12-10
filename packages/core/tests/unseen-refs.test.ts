/**
 * #387: dead-reference shapes found on an unseen benchmark set. Each shape that
 * is now silent is paired with a near miss that must still be reported.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { denyListLines, recognisedNameListEntries, sentencePathSpans } from '../src/reference-context.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../examples/fixture-unseen-refs',
);

const noFence = (lines: string[]): boolean[] => lines.map(() => false);

describe('reference-context helpers (#387)', () => {
  it('reads only code-span list items under a deny-list heading, up to the next heading of its level', () => {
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
    ];
    expect([...denyListLines(lines, noFence(lines))]).toEqual([2, 6]);
  });

  it('reads a bare list of four or more instruction-file names as names, not files', () => {
    const bare = ['- `.rules`', '- `AGENT.md`', '- `CLAUDE.md`', '- `GEMINI.md`', '- `AGENTS.md`', '- `docs/x.md`'];
    expect([...recognisedNameListEntries(bare, noFence(bare))]).toEqual([
      '1:.rules', '2:AGENT.md', '3:CLAUDE.md', '4:GEMINI.md', '5:AGENTS.md',
    ]);
    // Near misses: three names, and items that describe this repository's files.
    const three = ['- `AGENT.md`', '- `CLAUDE.md`', '- `GEMINI.md`'];
    expect(recognisedNameListEntries(three, noFence(three)).size).toBe(0);
    const described = ['- `AGENTS.md` is canonical', '- `AGENT.md` imports it', '- `CLAUDE.md` imports it', '- `GEMINI.md` mirrors it'];
    expect(recognisedNameListEntries(described, noFence(described)).size).toBe(0);
  });

  it('returns the path spans of the sentence a name sits in, across wrapped lines', () => {
    const content = 'Read the docs in `node_modules/k/docs/` (start with\n`a.md` there). Then edit `b.md` in `src/x/`.\n';
    const offsets = [0, content.indexOf('\n') + 1, content.length];
    const spans = sentencePathSpans(content, offsets, [false, false, false]);
    expect(spans(content.indexOf('`a.md`'), 2)).toEqual(['node_modules/k/docs/']);
    expect(spans(content.indexOf('`b.md`'), 2)).toEqual(['src/x/']);
  });
});

describe('fixture-unseen-refs', () => {
  it('reports only the genuinely broken references', async () => {
    const report = await scan({ repoPath: FIXTURE });
    const deadRefs = report.issues
      .filter((i) => i.id.startsWith('dead-ref-'))
      .map((i) => `${i.locations?.[0]?.startLine}: ${i.evidence.join(' | ')}`)
      .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    expect(deadRefs).toEqual([
      // A target that spells out directories, or a link outside a Markdown sample, is still checked.
      '24: Reference: [...](docs/sample-guide.md)',
      '25: Reference: [...](./ops/sample-runbook.md)',
      '29: Reference: [...](./text-fence-notes.md)',
      '32: Reference: [...](./panel-page.md)',
      // An item under the deny-list heading that opens with words is an instruction.
      '38: Reference: `scripts/regen-pages.sh`',
      // "A manual edit is overwritten" in a body sentence is not a deny-list heading.
      '54: Reference: `.release-manifest.json`',
      '55: Reference: `CHANGES.md`',
      // A described list of the repository's own instruction files is checked.
      '60: Reference: `AGENT.md`',
      '62: Reference: `CLAUDE.md`',
      // A name in the next sentence, or beside a committed directory.
      '73: Reference: `kit-notes.md`',
      '74: Reference: `tools-notes.md`',
      // Not in the declared package; only in a nested package; in both declared packages.
      '82: Reference: `lib/old_cache.py`',
      '83: Reference: `lib/plugin_only.py`',
      '84: Reference: `lib/shared_util.py`',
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
    const report = await scan({ repoPath: repo });
    return report.issues.filter((i) => i.id.startsWith('dead-ref-')).map((i) => i.evidence[0]!).sort();
  };
  const files = {
    'AGENTS.md': '# Agents\n\n- The helper is `lib/helper.py`.\n- The old one is `lib/gone.py`.\n',
    'src/acme/lib/helper.py': '"""Helper."""\n',
  };
  const both = ['Reference: `lib/gone.py`', 'Reference: `lib/helper.py`'];

  it('reads poetry `packages` with `from`', async () => {
    const pyproject = '[tool.poetry]\nname = "acme"\npackages = [{ include = "acme", from = "src" }]\n';
    expect(await deadRefs({ ...files, 'pyproject.toml': pyproject })).toEqual(['Reference: `lib/gone.py`']);
  });

  it('reads setuptools `packages.find` `where`', async () => {
    const pyproject = '[project]\nname = "acme"\n\n[tool.setuptools.packages.find]\nwhere = ["src"]\n';
    expect(await deadRefs({ ...files, 'pyproject.toml': pyproject })).toEqual(['Reference: `lib/gone.py`']);
  });

  it('reads setuptools `package-dir`', async () => {
    const pyproject = '[project]\nname = "acme"\n\n[tool.setuptools]\npackage-dir = {"" = "src"}\n';
    expect(await deadRefs({ ...files, 'pyproject.toml': pyproject })).toEqual(['Reference: `lib/gone.py`']);
  });

  it('resolves nothing without a declaration, or when two packages under the declared root have the path', async () => {
    expect(await deadRefs({ ...files, 'pyproject.toml': '[project]\nname = "acme"\n' })).toEqual(both);
    const where = '[project]\nname = "acme"\n\n[tool.setuptools.packages.find]\nwhere = ["src"]\n';
    expect(await deadRefs({ ...files, 'pyproject.toml': where, 'src/other/lib/helper.py': '"""Twin."""\n' })).toEqual(both);
  });
});
