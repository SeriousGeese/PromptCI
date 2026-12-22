import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan } from '../src/scan.js';
import { isReleaseFact } from '../src/version-mention.js';
import { packageManagerHits } from '../src/package-manager-hits.js';
import type { InstructionFile } from '../src/types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const example = (name: string): string => path.resolve(here, '../../../examples', name);
const manifestIds = async (name: string): Promise<string[]> =>
  (await scan({ repoPath: example(name) })).issues.map((i) => i.id).filter((id) => /^(?:manifest-|version-conflict)/.test(id)).sort();

describe('a version, a package manager or a test tool that is only mentioned', () => {
  const releaseFact = (text: string): boolean => isReleaseFact(text, text.search(/Laravel|Node/));

  it.each([
    '- Since Laravel 11, Laravel has a streamlined file structure.',
    '- Since Laravel 12.x: middleware is registered elsewhere.',
    'This works since Node 18.',
    'Registered in `bootstrap/app.php` since Laravel 11',
    '`node --test` is stable since Node 20 and needs no flag.',
  ])('reads %j as a fact about a release', (text) => {
    expect(releaseFact(text)).toBe(true);
  });

  it.each([
    'Since Node 18 is our runtime, newer globals are missing.',
    'Since we run Node 18, newer globals are missing.',
    'Use Laravel 11, not 10.',
  ])('still reads a version in use from %j', (text) => {
    expect(releaseFact(text)).toBe(false);
  });

  const hits = (content: string): string[] =>
    packageManagerHits({ path: '/r/CLAUDE.md', content } as InstructionFile, content, 'pnpm').map((h) => h.text);

  it('leaves out the commands RTK lists for itself, not the ones written for the repository', () => {
    const block = '<!-- rtk-instructions v2 -->\nrtk npm install   # Compact\nnpm install\n<!-- /rtk-instructions -->\n';
    expect(hits(block)).toEqual(['npm install']);
    expect(hits(`${block}\nThen \`rtk npm run build\`.`)).toEqual(['npm install', 'npm run']);
    expect(hits('rtk npm run <script>    # Compact npm script output')).toEqual([]);
    expect(hits('npm run <script>')).toEqual(['npm run']);
    // A block that is never closed hides nothing.
    expect(hits('<!-- rtk-instructions v2 -->\nrtk npm install')).toEqual(['npm install']);
  });

  it('fixture-manifest-mentions: the ones that state what the project uses are reported', async () => {
    expect(await manifestIds('fixture-manifest-mentions')).toEqual([
      'manifest-js-tooling-mismatch:vitest', 'manifest-node-version-mismatch:CLAUDE.md:18', 'manifest-package-manager-mismatch',
    ]);
  });

  it('fixture-manifest-mentions-clean: a release fact, the RTK list and a tool installed in a package stay quiet', async () => {
    expect(await manifestIds('fixture-manifest-mentions-clean')).toEqual([]);
  });
});
