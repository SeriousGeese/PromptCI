/**
 * #437: manifest-package-manager-mismatch decides the package manager per package from the
 * repository map (lockfile and `packageManager` field per workspace root, nested workspaces kept
 * apart) and ties each command to the package it runs in before calling it a mismatch. A global
 * install never counts: it does not touch the project's lockfile. The finding is an unscored hint
 * until it measures about 80% right on holdout sets.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scan } from '../src/index.js';
import { UNSCORED_TAG } from '../src/health-score.js';
import { buildRepoContext } from '../src/repo-context.js';
import type { RepoContext } from '../src/repo-context.js';
import { packageManagerHits, placedPackageManagerHits } from '../src/package-manager-hits.js';
import { buildRepoMap, declaredPackageManager, packageManagerRoot } from '../src/repo-map.js';
import { RepoTree } from '../src/repo-tree.js';
import type { InstructionFile } from '../src/types.js';

const fixture = (name: string): string => path.resolve(__dirname, '../../../examples', name);

const fileAt = (root: string, rel: string, content: string): InstructionFile => ({
  path: path.join(root, rel),
  relativePath: rel,
  fileType: 'agents_md',
  content,
  sections: [],
  lineCount: content.split('\n').length,
  charCount: content.length,
  estimatedTokens: Math.round(content.length / 4),
});

describe('global installs (#437)', () => {
  const hits = (content: string) =>
    packageManagerHits(fileAt('/r', 'AGENTS.md', content), content, 'pnpm').map((h) => h.text);

  it('never counts a global install, whatever it installs', () => {
    expect(hits('npm i -g corepack && pnpm install')).toEqual([]);
    expect(hits('npm install --global cline')).toEqual([]);
    expect(hits('npm add -g windows-build-tools')).toEqual([]);
    expect(hits('bun add -g some-cli')).toEqual([]);
    expect(hits('npm install --global=true typescript')).toEqual([]);
  });

  it('still counts a project install, and a command after a global install on the line', () => {
    expect(hits('npm install')).toEqual(['npm install']);
    expect(hits('npm i -D left-pad')).toEqual(['npm i']);
    expect(hits('npm i -g corepack && npm run build')).toEqual(['npm run']);
    // A flag of a later command is not this one's.
    expect(hits('npm install && pnpm add -g x')).toEqual(['npm install']);
  });
});

describe('the repository map decides the package manager per directory (#437)', () => {
  let root: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-437-map-'));
    const write = (rel: string, text: string): void => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    write('package.json', JSON.stringify({ name: 'root', packageManager: 'pnpm@9.0.0' }));
    write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
    write('apps/desktop/package.json', JSON.stringify({ name: 'desktop' }));
    write('apps/desktop/yarn.lock', '\n');
    write('apps/mixed/package-lock.json', '{}');
    write('apps/mixed/yarn.lock', '\n');
    write('apps/fielded/package.json', JSON.stringify({ packageManager: 'bun@1.1.0' }));
    write('apps/fielded/yarn.lock', '\n');
    write('apps/other/package.json', JSON.stringify({ packageManager: 'deno@2' }));
    write('apps/desktop/src/index.ts', '');
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('reads lockfiles and the packageManager field, the field winning', () => {
    const map = buildRepoMap(new RepoTree(root));
    expect(declaredPackageManager(map.dirs.get('.')!)).toBe('pnpm');
    expect(declaredPackageManager(map.dirs.get('apps/desktop')!)).toBe('yarn');
    expect(declaredPackageManager(map.dirs.get('apps/mixed')!)).toBe('unknown');
    expect(declaredPackageManager(map.dirs.get('apps/fielded')!)).toBe('bun');
    expect(declaredPackageManager(map.dirs.get('apps/other')!)).toBe('unknown');
  });

  it('keeps a nested workspace apart: the nearest directory that declares a manager decides', () => {
    const map = buildRepoMap(new RepoTree(root));
    expect(packageManagerRoot(map, 'apps/desktop/src')).toEqual({ dir: 'apps/desktop', manager: 'yarn' });
    expect(packageManagerRoot(map, 'apps')).toEqual({ dir: '.', manager: 'pnpm' });
    expect(packageManagerRoot(map, '.')).toEqual({ dir: '.', manager: 'pnpm' });
  });
});

describe('a command is tied to the package it runs in (#437)', () => {
  let context: RepoContext;
  beforeAll(async () => {
    context = await buildRepoContext({ repoPath: fixture('fixture-pm-nested-workspace-clean') });
  });
  const counted = (content: string, rel = 'AGENTS.md'): string[] => {
    const file = fileAt(context.repoRoot, rel, content);
    return placedPackageManagerHits(context, 'pnpm')(file, content).map((h) => h.text);
  };

  it('counts a command at the root of the pnpm workspace', () => {
    expect(counted('Run `npm install`.')).toEqual(['npm install']);
    expect(counted('```sh\nyarn add left-pad\n```')).toEqual(['yarn add']);
    // A workspace member is installed by the root's manager.
    expect(counted('```sh\ncd packages/ui\nnpm install\n```')).toEqual(['npm install']);
  });

  it('does not count a command its line, block or procedure places in the yarn workspace', () => {
    expect(counted('`cd apps/desktop && yarn add electron-store`')).toEqual([]);
    expect(counted('`cd apps/desktop && npm install`')).toEqual([]);
    expect(counted('`yarn add left-pad --cwd apps/desktop`')).toEqual([]);
    expect(counted('```sh\ncd apps/desktop\nyarn install\n```')).toEqual([]);
    expect(counted('1. Go to `apps/desktop`: `cd apps/desktop`.\n2. Run `yarn install`.')).toEqual([]);
  });

  it('does not count a command whose framing names the package its manager installs', () => {
    expect(counted('To add a dependency to the desktop app, run `yarn add x` in `apps/desktop`.')).toEqual([]);
    // The text names the directory, but its manager is not this one: the command runs at the root.
    expect(counted('To build the desktop app in `apps/desktop`, run `npm install`.')).toEqual(['npm install']);
  });

  it('lets text that says the command runs at the root win over a named directory', () => {
    const text = 'The desktop app lives in `apps/desktop`.\nRun `yarn install` at the repository root.';
    expect(counted(text)).toEqual(['yarn install']);
    // Without the root phrase, the named directory places it.
    expect(counted('The desktop app lives in `apps/desktop`.\nRun `yarn install`.')).toEqual([]);
  });

  it('does not count a command in an instruction file that sits in the nested workspace', () => {
    expect(counted('Run `yarn install`, then `yarn run start`.', 'apps/desktop/AGENTS.md')).toEqual([]);
    expect(counted('Run `npm install`.', 'apps/desktop/AGENTS.md')).toEqual([]);
  });

  it('does not count a command placed somewhere that cannot be known', () => {
    expect(counted('`cd $APP_DIR && npm install`')).toEqual([]);
    expect(counted('```sh\ncd "$(git rev-parse --show-toplevel)/x"\nnpm install\n```')).toEqual([]);
  });
});

describe('an independent package with no lockfile (#437)', () => {
  let root: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-437-indep-'));
    const write = (rel: string, text: string): void => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    write('package.json', JSON.stringify({ name: 'root', private: true, packageManager: 'pnpm@9.0.0' }));
    write('pnpm-workspace.yaml', 'packages:\n  - "packages/*"\n');
    write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
    write('packages/a/package.json', JSON.stringify({ name: 'a', private: true }));
    write('site/package.json', JSON.stringify({ name: 'site', private: true }));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('has no known manager when the root workspace does not include it', async () => {
    const context = await buildRepoContext({ repoPath: root });
    const counted = (content: string): string[] =>
      placedPackageManagerHits(context, 'pnpm')(fileAt(root, 'AGENTS.md', content), content).map((h) => h.text);
    expect(counted('`cd site && npm install`')).toEqual([]);
    expect(counted('`cd packages/a && npm install`')).toEqual(['npm install']);
  });
});

describe('fixtures (#437)', () => {
  it('fixture-pm-nested-workspace: npm at the root of a pnpm monorepo is an unscored hint', async () => {
    const issues = (await scan({ repoPath: fixture('fixture-pm-nested-workspace') })).issues.filter(
      (i) => i.id === 'manifest-package-manager-mismatch',
    );
    expect(issues.map((i) => i.title)).toEqual(['Possible package manager mismatch: instructions use alternatives to pnpm']);
    expect(issues[0]!.tags).toContain(UNSCORED_TAG);
    // The nested yarn workspace's own AGENTS.md is not part of it.
    expect(issues[0]!.filePaths.map((p) => path.relative(fixture('fixture-pm-nested-workspace'), p))).toEqual(['AGENTS.md']);
  });

  it('fixture-pm-nested-workspace-clean: yarn in the nested yarn workspace and a global npm install are not', async () => {
    const context = await buildRepoContext({ repoPath: fixture('fixture-pm-nested-workspace-clean') });
    // The text does mention other managers; every mention is placed in the yarn workspace or is global.
    const raw = context.files.flatMap((f) => packageManagerHits(f, f.content, 'pnpm'));
    expect(raw.length).toBeGreaterThan(0);
    const issues = (await scan({ repoPath: fixture('fixture-pm-nested-workspace-clean') })).issues;
    expect(issues.filter((i) => i.id === 'manifest-package-manager-mismatch')).toEqual([]);
  });
});
