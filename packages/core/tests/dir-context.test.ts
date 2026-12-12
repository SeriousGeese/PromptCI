/**
 * #411: the directory-context reader. A command is placed by an earlier step of the
 * list it is a step of when that step says to change directory, and a file a command
 * runs is looked up in the directories its context points at; a file that only a
 * package elsewhere holds is a working-directory note, not a missing file.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { earlierStepDirectives, lineStructure } from '../src/command-context.js';
import type { StepDirective } from '../src/command-context.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

async function commandFindings(fixture: string): Promise<string[]> {
  const report = await scan({ repoPath: path.join(EXAMPLES, fixture) });
  return report.issues
    .filter((i) => i.category === 'command_validity')
    .map((i) => `${i.locations[0]?.startLine} ${i.severity} ${i.title}`);
}

/** The earlier-step directives for the line of `doc` that contains `marker`. */
function stepsAt(doc: string, marker: string): StepDirective[] {
  const s = lineStructure(doc);
  const line = s.lines.findIndex((l) => l.includes(marker)) + 1;
  return earlierStepDirectives(s, line);
}

const ROOT = '{ "scripts": { "test": "x" } }';
const DOCS = '{ "scripts": { "dev": "x" } }';

async function findingsFor(agents: string): Promise<string[]> {
  const repo = makeTempRepo('promptci-dir-context-');
  try {
    writeFile(repo, 'package.json', ROOT);
    writeFile(repo, 'docs/package.json', DOCS);
    writeFile(repo, 'tools/package.json', '{ "scripts": {} }');
    writeFile(repo, 'tools/run.mjs', '');
    writeFile(repo, 'AGENTS.md', agents);
    const report = await scan({ repoPath: repo });
    return report.issues.filter((i) => i.category === 'command_validity').map((i) => `${i.severity} ${i.title}`);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

describe('fixture-cmd-procedure-dirs (#411)', () => {
  it('still reports what no earlier step or framing places', async () => {
    // #435: line 18 is no longer here: the `cd tools/vsix && …` chained in the step before it
    // leaves the shell in tools/vsix, which defines `watch`.
    expect(await commandFindings('fixture-cmd-procedure-dirs')).toEqual([
      // A bare mention of `docs` in an earlier step is not a directive.
      '12 info Command may need a working directory: `npm run dev`',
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

describe('earlierStepDirectives (#411)', () => {
  it('reads a prose directive and a lone cd span in earlier items of the same list, in order', () => {
    const doc = ['1. Navigate to the `docs` subdirectory.', '2. Run `cd site`', '3. Run `npm run dev`'].join('\n');
    expect(stepsAt(doc, 'npm run dev')).toEqual([{ kind: 'prose', tokens: ['docs'] }, { kind: 'cd', target: 'site' }]);
  });

  it('reads a fenced cd line (with a trailing comment) and popd nested in earlier steps', () => {
    const doc = ['1. Enter the package:', '', '   ```bash', '   cd packages/web  # the app', '   popd', '   ```', '', '2. Run:', '', '   ```bash', '   pnpm dev', '   ```'].join('\n');
    expect(stepsAt(doc, 'pnpm dev')).toEqual([{ kind: 'cd', target: 'packages/web' }, { kind: 'leave' }]);
  });

  it('reads a cd chained to a command in an earlier step: the shell stays there (#435)', () => {
    const doc = ['- Run `cd apps/vscode && bun run test` to run tests.', '- Then run `bun run format:fix`.'].join('\n');
    expect(stepsAt(doc, 'format:fix')).toEqual([{ kind: 'cd', target: 'apps/vscode' }]);
    const fenced = ['1. Build it:', '', '   ```bash', '   cd site && npm run build', '   ```', '', '2. Run `npm run preview`'].join('\n');
    expect(stepsAt(fenced, 'npm run preview')).toEqual([{ kind: 'cd', target: 'site' }]);
  });

  it('ignores a negated directive or span, and a bare mention', () => {
    const doc = [
      "- You don't need to navigate to `apps/api`.",
      '- Do not `cd apps/cli` yet.',
      '- The `apps/docs` folder holds the docs.',
      '- Run `pnpm build`',
    ].join('\n');
    expect(stepsAt(doc, 'pnpm build')).toEqual([]);
  });

  it('reads a line that spells the move as a cd span by the span alone', () => {
    expect(stepsAt('- cd into the extension, `cd apps/vscode`\n- Run `bun run watch`', 'bun run watch')).toEqual([
      { kind: 'cd', target: 'apps/vscode' },
    ]);
  });

  it('reads only what follows the directive', () => {
    expect(stepsAt('1. In `site`, go to `docs`.\n2. Run `npm run dev`', 'npm run dev')).toEqual([{ kind: 'prose', tokens: ['docs'] }]);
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

describe('earlier steps against a repository (#411)', () => {
  const NOTE = 'info Command may need a working directory: `npm run dev`';

  it('places the command in the directory an earlier step enters', async () => {
    expect(await findingsFor('# X\n\n- `cd docs`\n- Run `npm run dev`\n')).toEqual([]);
  });

  it('places the command where a cd chained in an earlier step left the shell (#435)', async () => {
    expect(await findingsFor('# X\n\n- Run `cd docs && npm run dev` to preview.\n- Run `npm run dev` again after a restart.\n')).toEqual([]);
    // Only where that directory defines the script: `tools` has no `dev`.
    expect(await findingsFor('# X\n\n- Run `cd tools && node run.mjs`.\n- Run `npm run dev`\n')).toEqual([NOTE]);
  });

  it('is undone by a later `cd ..`', async () => {
    expect(await findingsFor('# X\n\n- `cd docs`\n- `cd ..`\n- Run `npm run dev`\n')).toEqual([NOTE]);
  });

  it('places nothing after a negated `cd` span', async () => {
    expect(await findingsFor('# X\n\n1. Do not `cd docs` yet.\n2. Run `npm run dev`\n')).toEqual([NOTE]);
  });

  it('lets "from the repository root" win for a file argument too', async () => {
    expect(await findingsFor('# X\n\n- `cd tools`\n- From the repository root, run `node run.mjs`\n')).toEqual([
      'warning Possible reference to missing command or file: `node run.mjs`',
    ]);
  });

  it('keeps the id of the missing-file finding for the working-directory note', async () => {
    const repo = makeTempRepo('promptci-dir-context-id-');
    try {
      writeFile(repo, 'package.json', ROOT);
      writeFile(repo, 'tools/package.json', '{ "scripts": {} }');
      writeFile(repo, 'AGENTS.md', '# X\n\nRun `node run.mjs`.\n');
      const before = (await scan({ repoPath: repo })).issues.find((i) => i.category === 'command_validity');
      writeFile(repo, 'tools/run.mjs', '');
      const after = (await scan({ repoPath: repo })).issues.find((i) => i.category === 'command_validity');
      expect(before?.title).toBe('Possible reference to missing command or file: `node run.mjs`');
      expect(after?.title).toBe('Command may need a working directory: `node run.mjs`');
      expect(after?.id).toBe(before?.id);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
