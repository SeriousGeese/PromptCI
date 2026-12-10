/**
 * #387: dead-reference shapes found on an unseen benchmark set. Each shape that
 * is now silent is paired with a near miss that must still be reported.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { denyListLines, recognisedNameListEntries, sentencePathSpans } from '../src/reference-context.js';

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../examples/fixture-unseen-refs',
);

const noFence = (lines: string[]): boolean[] => lines.map(() => false);

describe('reference-context helpers (#387)', () => {
  it('reads only list items under a deny-list heading, up to the next heading of its level', () => {
    const lines = [
      '## Out-of-Scope (Do Not Modify)',
      '- `A.md`',
      'Prose naming `B.md`.',
      '### Detail',
      '- `C.md`',
      '## Next',
      '- `D.md`',
      '## Notes',
      '- Do not modify `E.md`.',
    ];
    expect([...denyListLines(lines, noFence(lines))]).toEqual([2, 5]);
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
      // "A manual edit is overwritten" in a body sentence is not a deny-list heading.
      '53: Reference: `.release-manifest.json`',
      '54: Reference: `CHANGES.md`',
      // A described list of the repository's own instruction files is checked.
      '59: Reference: `AGENT.md`',
      '61: Reference: `CLAUDE.md`',
      // A name in the next sentence, or beside a committed directory.
      '72: Reference: `kit-notes.md`',
      '73: Reference: `tools-notes.md`',
      // Not in the declared package; only in a nested package; in both declared packages.
      '81: Reference: `lib/old_cache.py`',
      '82: Reference: `lib/plugin_only.py`',
      '83: Reference: `lib/shared_util.py`',
    ]);
  });
});
