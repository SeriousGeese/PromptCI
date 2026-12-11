/**
 * #410: an install of a package this repository publishes (`npm install @acme/widget` in a
 * package README, now read through a link stub) is a user's install, not a contributor command,
 * so it is not a package-manager mismatch. A bare install, or one naming another package, still is.
 */
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/index.js';
import { ownPackageNames, packageManagerHits } from '../src/package-manager-hits.js';
import type { RepoContext } from '../src/repo-context.js';
import type { InstructionFile } from '../src/types.js';

const fixture = (name: string): string => path.resolve(__dirname, '../../../examples', name);

const file = (content: string): InstructionFile => ({
  path: '/r/README.md',
  relativePath: 'README.md',
  fileType: 'readme',
  content,
  sections: [],
  lineCount: content.split('\n').length,
  charCount: content.length,
  estimatedTokens: Math.round(content.length / 4),
});

const own = new Set(['@acme/widget', 'acme']);
const hits = (content: string) => packageManagerHits(file(content), content, 'pnpm', own).map((h) => h.text);

describe('package-manager mismatch and the repository\'s own packages (#410)', () => {
  it('skips installs that name only this repository\'s packages, with flags and versions', () => {
    expect(hits('npm install @acme/widget')).toEqual([]);
    expect(hits('npm i -D --save-exact @acme/widget@^2 acme@latest')).toEqual([]);
    expect(hits('`yarn add acme`')).toEqual([]);
    expect(hits('bun add @acme/widget && npm run build')).toEqual(['npm run']);
    expect(hits('Run npm install acme.')).toEqual([]);
    expect(hits('(npm install @acme/widget)')).toEqual([]);
  });

  it('counts an alias, URL or file spec under an own name, and prose after the package', () => {
    expect(hits('npm i acme@npm:other')).toEqual(['npm i']);
    expect(hits('npm i acme@git+https://example.com/x.git')).toEqual(['npm i']);
    expect(hits('npm install acme to get started')).toEqual(['npm install']);
  });

  it('counts an install of a private workspace, which is never published', () => {
    const context = {
      workspaces: [
        { dir: '.', name: 'acme-root', private: true, scripts: {}, dependencies: [] },
        { dir: 'packages/utils', name: '@acme/utils', private: true, scripts: {}, dependencies: [] },
        { dir: 'packages/widget', name: '@acme/widget', scripts: {}, dependencies: [] },
      ],
    } as unknown as RepoContext;
    expect([...ownPackageNames(context)]).toEqual(['@acme/widget']);
  });

  it('counts a bare install, one naming another package, and every non-install verb', () => {
    expect(hits('npm install')).toEqual(['npm install']);
    expect(hits('npm install @acme/widget left-pad')).toEqual(['npm install']);
    expect(hits('yarn add @acme/widget-react')).toEqual(['yarn add']);
    expect(hits('npm exec acme')).toEqual(['npm exec']);
  });

  it('without the repository\'s names, every install counts, as before', () => {
    const content = 'npm install @acme/widget';
    expect(packageManagerHits(file(content), content, 'pnpm').map((h) => h.text)).toEqual(['npm install']);
  });

  it('fixture-own-package-install: a contributor install with npm is reported', async () => {
    const issues = (await scan({ repoPath: fixture('fixture-own-package-install') })).issues;
    expect(issues.filter((i) => i.id === 'manifest-package-manager-mismatch').map((i) => i.title)).toEqual([
      'Possible package manager mismatch: instructions use alternatives to pnpm',
    ]);
  });

  it('fixture-own-package-install-clean: installs of the published package are not', async () => {
    const issues = (await scan({ repoPath: fixture('fixture-own-package-install-clean') })).issues;
    expect(issues.filter((i) => i.id === 'manifest-package-manager-mismatch')).toEqual([]);
  });
});
