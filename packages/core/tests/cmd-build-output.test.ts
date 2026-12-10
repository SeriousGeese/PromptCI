/**
 * #388: command-validity shapes found on an unseen precision set. Each shape that
 * is now read as placed is paired with a near miss that must still be reported.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { commandContext, lineStructure } from '../src/command-context.js';

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../examples/fixture-cmd-build-output',
);

function contextOf(doc: string, line: number, command: string) {
  return commandContext(lineStructure(doc), line, command, () => false);
}

describe('commandContext: package-folder wording and table lead-ins (#388)', () => {
  it('reads "in the package folder" in the command sentence, un-negated', () => {
    expect(contextOf('Run `pnpm build:watch` in the package folder.', 1, 'pnpm build:watch').inPackageDir).toBe(true);
    expect(contextOf('Run `pnpm x` from within a package directory.', 1, 'pnpm x').inPackageDir).toBe(true);
    // Near misses: negated, or a folder that is not a package's.
    expect(contextOf('Do not run `pnpm x` in the package folder.', 1, 'pnpm x').inPackageDir).toBe(false);
    // The colon in a script name must not split the negation off its sentence.
    expect(contextOf('Never run `pnpm a:b` in the package folder.', 1, 'pnpm a:b').inPackageDir).toBe(false);
    expect(contextOf('Run `pnpm x` in the docs folder.', 1, 'pnpm x').inPackageDir).toBe(false);
    // "The workspace folder" usually means the repository root.
    expect(contextOf('Run `pnpm x` in the workspace folder.', 1, 'pnpm x').inPackageDir).toBe(false);
    // A heading alone does not place the command.
    expect(contextOf('# In the package folder\n\nRun `pnpm x`.', 3, 'pnpm x').inPackageDir).toBe(false);
  });

  it('reads the paragraph above a table as the lead-in of every row', () => {
    const doc = ['Run these from within `packages/a`:', '', '| Command | What |', '| --- | --- |', '| `pnpm x` | x |'].join('\n');
    expect(contextOf(doc, 5, 'pnpm x').text).toContain('Run these from within `packages/a`:');
    // A table straight under a heading has no lead-in paragraph.
    const bare = ['## Commands', '', '| Command | What |', '| --- | --- |', '| `pnpm x` | x |'].join('\n');
    expect(contextOf(bare, 5, 'pnpm x').text).not.toContain('Run these from within `packages/a`:');
    // A `|` in prose is not a table: the paragraph above does not introduce it.
    const prose = ['Run these from within `packages/a`:', '', 'Pipe it: `pnpm x | tee log`.'].join('\n');
    expect(contextOf(prose, 3, 'pnpm x').text).not.toContain('Run these from within `packages/a`:');
  });
});

describe('fixture-cmd-build-output (#388)', () => {
  it('reports only the commands nothing in the file places or builds', async () => {
    const report = await scan({ repoPath: FIXTURE });
    const found = report.issues
      .filter((i) => i.category === 'command_validity')
      .map((i) => `${path.relative(FIXTURE, i.locations?.[0]?.filePath ?? '').replace(/\\/g, '/')}: ${i.title}`)
      .sort();
    expect(found).toEqual([
      // No fenced `cargo build` in this file (only a prose mention): still unaccounted for.
      '.github/copilot-instructions.md: Possible reference to missing command or file: `./target/debug/tool --version`',
      // The file builds the debug profile only; nothing writes target/release.
      'AGENTS.md: Possible reference to missing command or file: `./target/release/tool --version`',
      // The lead-in names packages/other, which does not define the script.
      'AGENTS.md: Command may need a working directory: `pnpm test:unit`',
      // tools/gen defines it, but it is not a workspace package.
      'AGENTS.md: Command may need a working directory: `pnpm gen:docs`',
      // Negated: the sentence says where not to run it.
      'AGENTS.md: Command may need a working directory: `pnpm lint:other`',
    ].sort());
  });
});
