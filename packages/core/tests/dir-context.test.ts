/**
 * #411: the directory-context reader. A command is placed by an earlier step of the
 * list it is a step of when that step says to change directory, and a file a command
 * runs is looked up in the directories its context points at; a file that only a
 * package elsewhere holds is a working-directory note, not a missing file.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { earlierStepDirs, lineStructure } from '../src/command-context.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

async function commandFindings(fixture: string): Promise<string[]> {
  const report = await scan({ repoPath: path.join(EXAMPLES, fixture) });
  return report.issues
    .filter((i) => i.category === 'command_validity')
    .map((i) => `${i.locations[0]?.startLine} ${i.severity} ${i.title}`);
}

/** The step directories for the line of `doc` that contains `marker`. */
function stepsAt(doc: string, marker: string): string[] {
  const s = lineStructure(doc);
  const line = s.lines.findIndex((l) => l.includes(marker)) + 1;
  return earlierStepDirs(s, line);
}

describe('fixture-cmd-procedure-dirs (#411)', () => {
  it('still reports what no earlier step or framing places', async () => {
    expect(await commandFindings('fixture-cmd-procedure-dirs')).toEqual([
      // A bare mention of `docs` in an earlier step is not a directive.
      '12 info Command may need a working directory: `npm run dev`',
      // A `cd` chained to another command places only that command.
      '18 info Command may need a working directory: `npm run watch`',
      // The file exists, but only in a package directory nothing near it names.
      '22 info Command may need a working directory: `node bundle.mjs`',
      // "From the repository root" wins over the earlier "navigate to" step.
      '27 warning Possible reference to missing command or file: `npm run preview`',
    ]);
  });

  it('stays clean when an earlier step or the heading names the directory', async () => {
    expect(await commandFindings('fixture-cmd-procedure-dirs-clean')).toEqual([]);
  });
});

describe('earlierStepDirs (#411)', () => {
  it('reads a prose directive and a lone cd span in earlier items of the same list', () => {
    const doc = ['1. Navigate to the `docs` subdirectory.', '2. Run `cd site`', '3. Run `npm run dev`'].join('\n');
    expect(stepsAt(doc, 'npm run dev')).toEqual(['site', 'docs']);
  });

  it('reads a fenced cd line nested in an earlier step', () => {
    const doc = ['1. Enter the package:', '', '   ```bash', '   cd packages/web', '   ```', '', '2. Run:', '', '   ```bash', '   pnpm dev', '   ```'].join('\n');
    expect(stepsAt(doc, 'pnpm dev')).toEqual(['packages/web']);
  });

  it('ignores a chained cd, a negated directive and a bare mention', () => {
    const doc = [
      '- Run `cd apps/web && pnpm test`.',
      "- You don't need to navigate to `apps/api`.",
      '- The `apps/docs` folder holds the docs.',
      '- Run `pnpm build`',
    ].join('\n');
    expect(stepsAt(doc, 'pnpm build')).toEqual([]);
  });

  it('stops at a heading and where the list ends', () => {
    const heading = ['1. Navigate to `docs`.', '', '## Next', '', '1. Run `npm run dev`'].join('\n');
    expect(stepsAt(heading, 'npm run dev')).toEqual([]);
    const paragraph = ['- Navigate to `docs`.', '', 'Then, separately:', '', '- Run `npm run dev`'].join('\n');
    expect(stepsAt(paragraph, 'npm run dev')).toEqual([]);
  });

  it('does not read a parent item or its earlier siblings', () => {
    const doc = ['1. Navigate to `docs`.', '2. Local development', '    - Run `npm run dev`'].join('\n');
    expect(stepsAt(doc, 'npm run dev')).toEqual([]);
  });

  it('places nothing for a line outside a list', () => {
    expect(stepsAt('Navigate to `docs`.\n\nRun `npm run dev`.', 'npm run dev')).toEqual([]);
  });
});
