/**
 * #411: the repository map — one walk, every manifest-bearing directory, the
 * scripts of every package.json, and an honest "incomplete" when the walk did
 * not see everything.
 */

import * as fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { RepoTree } from '../src/repo-tree.js';
import * as path from 'node:path';
import { buildRepoMap, dirsWith, npmScripts, packageRootOf, repoMapOf } from '../src/repo-map.js';
import { makeTempRepo, trySymlink, writeFile } from './ai-config-helpers.js';

const tempRepos: string[] = [];
afterEach(() => {
  for (const dir of tempRepos.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function repoWith(files: Record<string, string>): string {
  const repo = makeTempRepo('promptci-repomap-');
  tempRepos.push(repo);
  for (const [rel, content] of Object.entries(files)) writeFile(repo, rel, content);
  return repo;
}

const pkg = (scripts: Record<string, string>, name = 'x'): string => JSON.stringify({ name, scripts });

describe('repoMapOf', () => {
  it('records every manifest directory, nested and dot directories included, and reads package.json scripts', () => {
    const repo = repoWith({
      'package.json': pkg({ build: 'tsc' }, 'root'),
      'ui-v2/package.json': pkg({ dev: 'vite', codegen: 'x' }, 'ui'),
      'products/desktop/pnpm-workspace.yaml': 'packages:\n  - "apps/*"\n',
      'products/desktop/apps/shell/package.json': pkg({ start: 'electron .' }, 'shell'),
      'crates/core/Cargo.toml': '[package]\nname = "core"\n',
      'py/pyproject.toml': '[project]\nname = "py"\n',
      '.github/actions/release/package.json': pkg({ release: 'x' }),
      'tools/Makefile': 'build:\n\techo\n',
      'README.md': '# readme\n',
    });
    const map = repoMapOf(new RepoTree(repo));
    expect(map.incomplete).toBe(false);
    expect(map.foreign).toBe(false);
    expect([...map.dirs.keys()].sort()).toEqual([
      '.', '.github/actions/release', 'crates/core', 'products/desktop', 'products/desktop/apps/shell', 'py', 'tools', 'ui-v2',
    ]);
    expect(map.dirs.get('products/desktop')!.files).toEqual(['pnpm-workspace.yaml']);
    expect(map.dirs.get('tools')!.files).toEqual(['Makefile']);
    const scripts = npmScripts(map);
    expect(scripts.get('ui-v2')).toEqual({ dev: 'vite', codegen: 'x' });
    expect(scripts.get('products/desktop/apps/shell')).toEqual({ start: 'electron .' });
    expect(dirsWith(map, ['Cargo.toml', 'pyproject.toml']).sort()).toEqual(['crates/core', 'py']);
  });

  it('never enters version control or dependency and cache trees', () => {
    const repo = repoWith({
      'package.json': pkg({}),
      'node_modules/dep/package.json': pkg({ x: 'x' }),
      'packages/a/node_modules/dep/package.json': pkg({ x: 'x' }),
      '.git/hooks/package.json': pkg({ x: 'x' }),
      '.venv/lib/site/pyproject.toml': '[project]\n',
      'ios/Pods/Dep/package.json': '{ not json',
    });
    const map = repoMapOf(new RepoTree(repo));
    expect([...map.dirs.keys()]).toEqual(['.']);
    // A corrupt vendored manifest in a skipped tree does not make the map incomplete.
    expect(map.incomplete).toBe(false);
  });

  it('says it is incomplete when the walk stops at its directory or depth bound', () => {
    const repo = repoWith({ 'package.json': pkg({}), 'a/b/c/package.json': pkg({ x: 'x' }), 'd/keep.txt': '' });
    const tree = new RepoTree(repo);
    expect(buildRepoMap(tree, { maxDirs: 2, maxDepth: 32 }).incomplete).toBe(true);
    const shallow = buildRepoMap(tree, { maxDirs: 100, maxDepth: 2 });
    expect(shallow.incomplete).toBe(true);
    expect(shallow.dirs.has('a/b/c')).toBe(false);
    expect(buildRepoMap(tree, { maxDirs: 100, maxDepth: 32 }).incomplete).toBe(false);
  });

  it('records a symlinked manifest apart: its scripts are read, but it does not make a package root', () => {
    const repo = repoWith({ 'package.json': pkg({}), 'shared/package.json': pkg({ dev: 'x' }), 'shared/pyproject.toml': '[project]\n' });
    const linkedPkg = trySymlink(path.join(repo, 'shared', 'package.json'), path.join(repo, 'web', 'package.json'));
    const linkedPy = trySymlink(path.join(repo, 'shared', 'pyproject.toml'), path.join(repo, 'web', 'pyproject.toml'));
    if (!linkedPkg || !linkedPy) return; // no symlink permission on this machine
    const map = repoMapOf(new RepoTree(repo));
    expect(map.dirs.get('web')!.files).toEqual([]);
    expect(map.dirs.get('web')!.linked).toEqual(['package.json', 'pyproject.toml']);
    expect(npmScripts(map).get('web')).toEqual({ dev: 'x' });
    expect(dirsWith(map, ['pyproject.toml'])).toEqual(['shared']);
    expect(packageRootOf(map, 'web/src')).toBe('.');
  });

  it('keeps an unreadable state apart from absence: a corrupt manifest leaves the map incomplete', () => {
    const repo = repoWith({ 'package.json': pkg({}), 'web/package.json': '[1, 2]', 'api/package.json': '{ not json' });
    const map = repoMapOf(new RepoTree(repo));
    expect(map.incomplete).toBe(true);
    expect(map.dirs.get('web')!.npm).toBe('corrupt');
    expect(map.dirs.get('api')!.npm).toBe('corrupt');
    expect(npmScripts(map).has('web')).toBe(false);
  });

  it('lists a manifest a caller inventory names without its bytes as unfetched, not absent', () => {
    const repo = repoWith({ 'package.json': pkg({}) });
    const tree = new RepoTree(repo, { knownPaths: ['package.json', 'site/package.json'], knownPathsComplete: true });
    const map = repoMapOf(tree);
    expect(map.unfetched).toEqual(['site']);
    expect(map.dirs.get('site')!.npm).toBe('unfetched');
  });

  it('marks another JS manifest format, or a deno.json with tasks, as foreign', () => {
    expect(repoMapOf(new RepoTree(repoWith({ 'package.json': pkg({}), 'rush.json': '{}' }))).foreign).toBe(true);
    expect(repoMapOf(new RepoTree(repoWith({ 'deno.json': '{ "tasks": { "dev": "x" } }' }))).foreign).toBe(true);
    expect(repoMapOf(new RepoTree(repoWith({ 'deno.json': '{ "imports": {} }' }))).foreign).toBe(false);
  });

  it('is built once per tree', () => {
    const tree = new RepoTree(repoWith({ 'package.json': pkg({}) }));
    expect(repoMapOf(tree)).toBe(repoMapOf(tree));
  });
});

describe('packageRootOf', () => {
  it('is the nearest directory at or above that holds a package manifest, else the root', () => {
    const repo = repoWith({
      'package.json': pkg({}),
      'packages/ai/package.json': pkg({}),
      'packages/ai/src/x.ts': '',
      'providers/es/pyproject.toml': '[project]\n',
      'tools/Makefile': 'x:\n',
    });
    const map = repoMapOf(new RepoTree(repo));
    expect(packageRootOf(map, 'packages/ai/src')).toBe('packages/ai');
    expect(packageRootOf(map, 'packages/ai')).toBe('packages/ai');
    expect(packageRootOf(map, 'providers/es/docs')).toBe('providers/es');
    // A Makefile is a build entry point, not a package root.
    expect(packageRootOf(map, 'tools')).toBe('.');
    expect(packageRootOf(map, 'docs')).toBe('.');
    expect(packageRootOf(map, '.')).toBe('.');
  });
});
