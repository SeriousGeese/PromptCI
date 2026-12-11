/**
 * #411: the ci-alignment "missing script" check reads commands the way
 * command-validity does, and asks the repository map whether any package.json
 * defines the script. A repository without a root manifest keeps its scripts in
 * a nested package (`ui/package.json`); those are not missing.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

async function missingScripts(fixture: string): Promise<string[]> {
  const report = await scan({ repoPath: path.join(EXAMPLES, fixture) });
  return report.issues.filter((i) => i.title.startsWith('Possible reference to missing script')).map((i) => i.title);
}

describe('fixture-ci-nested-scripts (#411)', () => {
  it('reports a script no package.json in the repository defines', async () => {
    expect(await missingScripts('fixture-ci-nested-scripts')).toEqual([
      'Possible reference to missing script: `deploy-docs` (not in CI or package.json)',
    ]);
  });

  it('stays clean for scripts a nested package defines and for "pnpm commands" in prose', async () => {
    expect(await missingScripts('fixture-ci-nested-scripts-clean')).toEqual([]);
  });
});

describe('when the map is not the whole picture (#411)', () => {
  it('reports nothing: a manifest it could not read may define the script', async () => {
    const repo = makeTempRepo('promptci-ci-nested-');
    try {
      writeFile(repo, '.github/workflows/ci.yml', 'on: [pull_request]\njobs:\n  t:\n    runs-on: x\n    steps:\n      - run: pnpm test\n');
      writeFile(repo, 'AGENTS.md', '# X\n\nPublish with `pnpm run deploy-docs`.\n');
      writeFile(repo, 'web/package.json', '{ "scripts": ');
      const report = await scan({ repoPath: repo });
      expect(report.issues.filter((i) => i.title.startsWith('Possible reference to missing script'))).toEqual([]);
      // Without the unreadable manifest the same text is reported.
      fs.rmSync(path.join(repo, 'web'), { recursive: true });
      const again = await scan({ repoPath: repo });
      expect(again.issues.filter((i) => i.title.startsWith('Possible reference to missing script'))).toHaveLength(1);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
