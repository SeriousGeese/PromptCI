/**
 * #438: what the repository map carries beside npm scripts: workspace
 * membership of other ecosystems, targets that are not npm scripts, and where
 * CI jobs run. Same cache, same bounds, and "not read" is never "absent".
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RepoTree } from '../src/repo-tree.js';
import { buildRepoMap, hasTarget, repoMapOf, targetsIn, workspaceMembership } from '../src/repo-map.js';
import type { Workspace } from '../src/repo-map.js';
import { ciRuns } from '../src/ci-alignment.js';
import { extractWorkflowCommands } from '../src/repo-context.js';
import type { RepoContext } from '../src/repo-context.js';
import { makeTempRepo, trySymlink, writeFile } from './ai-config-helpers.js';

const tempRepos: string[] = [];
afterEach(() => {
  for (const dir of tempRepos.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function repoWith(files: Record<string, string>): string {
  const repo = makeTempRepo('promptci-repomap-sections-');
  tempRepos.push(repo);
  for (const [rel, content] of Object.entries(files)) writeFile(repo, rel, content);
  return repo;
}

const mapOf = (files: Record<string, string>) => repoMapOf(new RepoTree(repoWith(files)));
const crate = (name: string): string => `[package]\nname = "${name}"\n`;
const workspaceAt = (workspaces: readonly Workspace[], kind: string, root: string): Workspace | undefined =>
  workspaces.find((w) => w.kind === kind && w.root === root);

describe('workspaces: cargo', () => {
  const files = {
    'Cargo.toml': '[workspace]\nmembers = ["crates/*", "tools/xtask"]\nexclude = ["crates/experimental", "vendored"]\n',
    'crates/core/Cargo.toml': crate('core'),
    'crates/cli/Cargo.toml': crate('cli'),
    'crates/experimental/Cargo.toml': crate('experimental'),
    'crates/not-a-crate/README.md': '',
    'tools/xtask/Cargo.toml': crate('xtask'),
    'vendored/dep/Cargo.toml': crate('dep'),
    'fuzz/Cargo.toml': `${crate('fuzz')}\n[workspace]\nmembers = ["."]\n`,
    'fuzz/targets/Cargo.toml': crate('targets'),
    'bench/Cargo.toml': crate('bench'),
  };

  it('expands member globs against the crates the walk saw, and takes exclusions out', () => {
    const map = mapOf(files);
    expect(workspaceAt(map.workspaces, 'cargo', '.')).toEqual({
      kind: 'cargo',
      root: '.',
      file: 'Cargo.toml',
      state: 'read',
      members: ['crates/cli', 'crates/core', 'tools/xtask'],
      exclude: ['crates/experimental', 'vendored'],
      complete: true,
    });
  });

  it('tells a member, an excluded crate and a nested independent workspace apart', () => {
    const map = mapOf(files);
    expect(workspaceMembership(map, 'crates/core', 'cargo')).toMatchObject({ role: 'member', workspace: { root: '.' } });
    expect(workspaceMembership(map, 'crates/experimental', 'cargo')).toMatchObject({ role: 'excluded', workspace: { root: '.' } });
    expect(workspaceMembership(map, 'vendored/dep', 'cargo').role).toBe('excluded');
    // Its own [workspace]: a root of its own, though it sits under the top workspace.
    expect(workspaceMembership(map, 'fuzz', 'cargo')).toMatchObject({ role: 'root', workspace: { root: 'fuzz', members: ['fuzz'] } });
    expect(workspaceMembership(map, '.', 'cargo')).toMatchObject({ role: 'root', workspace: { root: '.' } });
    // Neither listed nor excluded: cargo may still take it as a path dependency, which is not read.
    expect(workspaceMembership(map, 'bench', 'cargo').role).toBe('unknown');
  });

  it('is independent only when no workspace encloses the crate and the walk saw everything', () => {
    const lone = mapOf({ 'engine/Cargo.toml': crate('engine'), 'web/package.json': '{}' });
    expect(lone.workspaces).toEqual([]);
    expect(workspaceMembership(lone, 'engine', 'cargo').role).toBe('independent');
    const partial = buildRepoMap(new RepoTree(repoWith({ 'engine/Cargo.toml': crate('engine'), 'a/b/c/d/x.txt': '' })), { maxDepth: 2 });
    expect(partial.incomplete).toBe(true);
    expect(workspaceMembership(partial, 'engine', 'cargo').role).toBe('unknown');
  });

  it('keeps a manifest that is not TOML, or a member list it cannot read, as unknown', () => {
    const corrupt = mapOf({ 'Cargo.toml': '[workspace\nmembers = [', 'crates/a/Cargo.toml': crate('a') });
    expect(workspaceAt(corrupt.workspaces, 'cargo', '.')).toMatchObject({ state: 'corrupt', members: [], complete: false });
    expect(workspaceMembership(corrupt, '.', 'cargo').role).toBe('unknown');
    expect(workspaceMembership(corrupt, 'crates/a', 'cargo').role).toBe('unknown');
    // The existing meaning of `incomplete` is untouched: only a package.json changes it.
    expect(corrupt.incomplete).toBe(false);

    const odd = mapOf({ 'Cargo.toml': '[workspace]\nmembers = "crates/*"\n', 'crates/a/Cargo.toml': crate('a') });
    expect(workspaceAt(odd.workspaces, 'cargo', '.')).toMatchObject({ state: 'read', members: [], complete: false });
  });

  it('does not follow a member out of the repository, and does not expand a hostile glob', () => {
    const map = mapOf({
      'Cargo.toml': `[workspace]\nmembers = ["../sibling", "/abs", "ok", "${'*a'.repeat(40)}", "../*"]\n`,
      'ok/Cargo.toml': crate('ok'),
    });
    expect(workspaceAt(map.workspaces, 'cargo', '.')).toMatchObject({ members: ['ok'], complete: false });
  });

  it('marks glob members not complete when the walk did not see the whole tree', () => {
    const repo = repoWith({ 'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n', 'crates/a/Cargo.toml': crate('a'), 'x/y/z/w/f.txt': '' });
    const partial = buildRepoMap(new RepoTree(repo), { maxDepth: 3 });
    expect(workspaceAt(partial.workspaces, 'cargo', '.')).toMatchObject({ members: ['crates/a'], complete: false });
    expect(workspaceAt(buildRepoMap(new RepoTree(repo)).workspaces, 'cargo', '.')!.complete).toBe(true);
  });
});

describe('workspaces: uv and poetry', () => {
  it('reads a uv workspace: globs against pyproject directories, exclusions, and a nested one', () => {
    const map = mapOf({
      'pyproject.toml': '[project]\nname = "root"\n\n[tool.uv.workspace]\nmembers = ["packages/*", "apps/api"]\nexclude = ["packages/legacy*"]\n',
      'packages/core/pyproject.toml': '[project]\nname = "core"\n',
      'packages/legacy-v1/pyproject.toml': '[project]\nname = "legacy"\n',
      'packages/.hidden/pyproject.toml': '[project]\nname = "hidden"\n',
      'packages/notes/README.md': '',
      'apps/api/pyproject.toml': '[project]\nname = "api"\n',
      'labs/pyproject.toml': '[project]\nname = "labs"\n\n[tool.uv.workspace]\nmembers = ["exp"]\n',
      'labs/exp/pyproject.toml': '[project]\nname = "exp"\n',
      'scripts/pyproject.toml': '[project]\nname = "scripts"\n',
    });
    expect(workspaceAt(map.workspaces, 'uv', '.')).toMatchObject({
      members: ['apps/api', 'packages/core'],
      exclude: ['packages/legacy-v1'],
      complete: true,
    });
    expect(workspaceMembership(map, 'packages/core', 'uv').role).toBe('member');
    expect(workspaceMembership(map, 'packages/legacy-v1', 'uv').role).toBe('excluded');
    expect(workspaceMembership(map, 'labs', 'uv')).toMatchObject({ role: 'root', workspace: { root: 'labs' } });
    expect(workspaceMembership(map, 'labs/exp', 'uv')).toMatchObject({ role: 'member', workspace: { root: 'labs' } });
    expect(workspaceMembership(map, 'scripts', 'uv').role).toBe('independent');
    expect(map.workspaces.some((w) => w.kind === 'poetry')).toBe(false);
  });

  it('reads poetry path dependencies, groups included, as the projects a poetry monorepo wires together', () => {
    const map = mapOf({
      'service/pyproject.toml': [
        '[tool.poetry]',
        'name = "service"',
        '[tool.poetry.dependencies]',
        'python = "^3.12"',
        'requests = "^2"',
        'shared = { path = "../libs/shared", develop = true }',
        'wheel = { path = "../dist/thing-1.0-py3-none-any.whl" }',
        '[tool.poetry.group.dev.dependencies]',
        'testkit = [{ path = "../libs/testkit" }]',
      ].join('\n'),
      'libs/shared/pyproject.toml': '[tool.poetry]\nname = "shared"\n',
      'libs/testkit/pyproject.toml': '[tool.poetry]\nname = "testkit"\n',
    });
    expect(workspaceAt(map.workspaces, 'poetry', 'service')).toMatchObject({ members: ['libs/shared', 'libs/testkit'], complete: true });
    expect(map.workspaces.filter((w) => w.kind === 'poetry')).toHaveLength(1);
  });

  it('gives an unparsable pyproject.toml one unknown entry per kind it could declare', () => {
    const map = mapOf({ 'pyproject.toml': '[tool.uv.workspace\n', 'pkg/pyproject.toml': '[project]\nname = "pkg"\n' });
    expect(map.workspaces.map((w) => [w.kind, w.state])).toEqual([['uv', 'corrupt'], ['poetry', 'corrupt']]);
    expect(workspaceMembership(map, 'pkg', 'uv').role).toBe('unknown');
  });
});

describe('workspaces: go.work, gradle and maven', () => {
  it('reads go.work use lines; a module it does not list is independent', () => {
    const map = mapOf({
      'go.work': 'go 1.22\n\nuse (\n\t./cli\n\t./lib\n)\nuse ../outside\n',
      'cli/go.mod': 'module example.com/cli\n',
      'lib/go.mod': 'module example.com/lib\n',
      'tools/go.mod': 'module example.com/tools\n',
    });
    expect(workspaceAt(map.workspaces, 'go', '.')).toMatchObject({ file: 'go.work', members: ['cli', 'lib'], complete: false });
    expect(workspaceMembership(map, 'cli', 'go').role).toBe('member');
    // A `use` out of the repository left the list not complete, so an unlisted module is not known to be outside it.
    expect(workspaceMembership(map, 'tools', 'go').role).toBe('unknown');

    const whole = mapOf({ 'go.work': 'use ./cli\n', 'cli/go.mod': 'module x\n', 'tools/go.mod': 'module y\n' });
    expect(workspaceMembership(whole, 'tools', 'go').role).toBe('independent');
    expect(mapOf({ 'go.work': 'use (\n./a\n' }).workspaces).toMatchObject([{ kind: 'go', state: 'corrupt' }]);
  });

  it('reads gradle settings includes; a build with its own settings file is its own root', () => {
    const map = mapOf({
      'settings.gradle.kts': 'rootProject.name = "demo"\ninclude(":app", ":lib:core")\nincludeBuild("build-logic")\n',
      'app/build.gradle.kts': '',
      'build-logic/settings.gradle': "include ':conventions'\n",
      'samples/standalone/build.gradle': '',
    });
    expect(workspaceAt(map.workspaces, 'gradle', '.')).toMatchObject({ file: 'settings.gradle.kts', members: ['app', 'lib/core'], complete: true });
    expect(workspaceMembership(map, 'lib/core', 'gradle').role).toBe('member');
    expect(workspaceMembership(map, 'build-logic', 'gradle')).toMatchObject({ role: 'root', workspace: { members: ['build-logic/conventions'] } });
    expect(workspaceMembership(map, 'samples/standalone', 'gradle').role).toBe('independent');
    // Gradle reads settings.gradle before settings.gradle.kts when both exist.
    const both = mapOf({ 'settings.gradle': "include ':a'\n", 'settings.gradle.kts': 'include(":b")\n' });
    expect(both.workspaces).toMatchObject([{ file: 'settings.gradle', members: ['a'] }]);
  });

  it('reads maven modules, nested aggregators included; a pom without modules declares nothing', () => {
    const pom = (modules: string[]): string =>
      `<project><modules>${modules.map((m) => `<module>${m}</module>`).join('')}</modules></project>`;
    const map = mapOf({
      'pom.xml': pom(['core', 'services']),
      'core/pom.xml': '<project><artifactId>core</artifactId></project>',
      'services/pom.xml': pom(['api']),
      'services/api/pom.xml': '<project/>',
      'examples/demo/pom.xml': '<project><artifactId>demo</artifactId></project>',
      'broken/pom.xml': 'not xml at all',
    });
    expect(map.workspaces.map((w) => [w.root, w.state, w.members])).toEqual([
      ['.', 'read', ['core', 'services']],
      ['broken', 'corrupt', []],
      ['services', 'read', ['services/api']],
    ]);
    expect(workspaceMembership(map, 'core', 'maven').role).toBe('member');
    expect(workspaceMembership(map, 'services', 'maven')).toMatchObject({ role: 'member', workspace: { root: '.' } });
    expect(workspaceMembership(map, 'services/api', 'maven')).toMatchObject({ role: 'member', workspace: { root: 'services' } });
    expect(workspaceMembership(map, 'examples/demo', 'maven').role).toBe('independent');
    expect(workspaceMembership(map, 'broken', 'maven').role).toBe('unknown');
  });
});

describe('targets', () => {
  it('reads Makefile and justfile targets per directory', () => {
    const map = mapOf({
      'Makefile': '.PHONY: build test\nbuild:\n\tgo build\ntest: build\n\tgo test\nbuild-%:\n\techo $*\n',
      'tools/justfile': 'alias l := lint\nlint:\n  ruff check\nfmt *args:\n  ruff format {{args}}\n',
      'docs/GNUmakefile': 'html:\n\tsphinx\n',
      'docs/Makefile': 'ignored:\n\ttrue\n',
    });
    expect(targetsIn(map, '.')).toEqual([{ kind: 'make', file: 'Makefile', state: 'read', names: ['build', 'test'], patterns: ['build-%'], complete: true }]);
    expect(targetsIn(map, 'tools', 'just')).toMatchObject([{ file: 'tools/justfile', names: ['fmt', 'l', 'lint'], complete: true }]);
    // make reads GNUmakefile first: the Makefile beside it is not the one that runs.
    expect(targetsIn(map, 'docs')).toMatchObject([{ file: 'docs/GNUmakefile', names: ['html'] }]);
    expect(hasTarget(map, '.', 'make', 'test')).toBe('defined');
    expect(hasTarget(map, '.', 'make', 'build-arm')).toBe('defined');
    expect(hasTarget(map, '.', 'make', 'deploy')).toBe('absent');
    expect(hasTarget(map, 'tools', 'make', 'lint')).toBe('absent');
    expect(hasTarget(map, 'tools', 'just', 'lint')).toBe('defined');
  });

  it('never calls a target absent when the file can define more than it lists', () => {
    const map = mapOf({
      'Makefile': 'include common.mk\nbuild:\n\ttrue\n',
      'api/justfile': "import 'shared.just'\nrun:\n  x\n",
    });
    expect(targetsIn(map, '.')).toMatchObject([{ names: ['build'], complete: false }]);
    expect(hasTarget(map, '.', 'make', 'build')).toBe('defined');
    expect(hasTarget(map, '.', 'make', 'deploy')).toBe('unknown');
    expect(hasTarget(map, 'api', 'just', 'deploy')).toBe('unknown');
  });

  it('reads pyproject scripts from [project.scripts] and [tool.poetry.scripts]', () => {
    const map = mapOf({
      'pyproject.toml': '[project]\nname = "x"\n\n[project.scripts]\nserve = "x.cli:serve"\n"x-admin" = "x.admin:main"\n',
      'legacy/pyproject.toml': '[tool.poetry]\nname = "legacy"\n\n[tool.poetry.scripts]\nmigrate = "legacy.db:migrate"\n',
      'lib/pyproject.toml': '[project]\nname = "lib"\n',
      'dyn/pyproject.toml': '[project]\nname = "dyn"\ndynamic = ["version", "scripts"]\n',
      'bad/pyproject.toml': '[project.scripts\nserve = ',
    });
    expect(targetsIn(map, '.')).toEqual([
      { kind: 'pyproject-script', file: 'pyproject.toml', state: 'read', names: ['serve', 'x-admin'], patterns: [], complete: true },
    ]);
    expect(targetsIn(map, 'legacy')).toMatchObject([{ names: ['migrate'] }]);
    // No scripts table: nothing declared, and that is known.
    expect(targetsIn(map, 'lib')).toEqual([]);
    expect(hasTarget(map, 'lib', 'pyproject-script', 'serve')).toBe('absent');
    // Scripts the build backend fills in, and a file that is not TOML: unknown, never absent.
    expect(hasTarget(map, 'dyn', 'pyproject-script', 'serve')).toBe('unknown');
    expect(targetsIn(map, 'bad')).toMatchObject([{ state: 'corrupt', names: [], complete: false }]);
    expect(hasTarget(map, 'bad', 'pyproject-script', 'serve')).toBe('unknown');
  });

  it('reads Cargo aliases for the directory that holds .cargo', () => {
    const map = mapOf({
      '.cargo/config.toml': '[alias]\nxtask = "run --package xtask --"\nci = ["clippy", "--all-targets"]\n\n[build]\ntarget-dir = "out"\n',
      'Cargo.toml': '[workspace]\nmembers = []\n',
      'sub/.cargo/config': '[alias]\nlegacy = "check"\n',
      'plain/.cargo/config.toml': '[build]\njobs = 2\n',
      'other/config.toml': '[alias]\nnot-cargo = "x"\n',
    });
    expect(targetsIn(map, '.')).toEqual([
      { kind: 'cargo-alias', file: '.cargo/config.toml', state: 'read', names: ['ci', 'xtask'], patterns: [], complete: true },
    ]);
    expect(targetsIn(map, 'sub')).toMatchObject([{ file: 'sub/.cargo/config', names: ['legacy'] }]);
    expect(targetsIn(map, 'plain')).toEqual([]);
    expect(targetsIn(map, 'other')).toEqual([]);
    expect(hasTarget(map, '.', 'cargo-alias', 'xtask')).toBe('defined');
    expect(hasTarget(map, '.', 'cargo-alias', 'deploy')).toBe('absent');
  });

  it('orders the sets of one directory by kind, whatever order the walk met them in', () => {
    const map = mapOf({
      '.cargo/config.toml': '[alias]\nb = "build"\n',
      'pyproject.toml': '[project.scripts]\ncli = "x:main"\n',
      'justfile': 'j:\n  x\n',
      'makefile': 'm:\n\tx\n',
    });
    expect(targetsIn(map, '.').map((s) => s.kind)).toEqual(['make', 'just', 'pyproject-script', 'cargo-alias']);
  });

  it('does not read target files from skipped trees', () => {
    const map = mapOf({ 'Makefile': 'a:\n', 'node_modules/dep/Makefile': 'b:\n', '.venv/lib/pyproject.toml': '[project.scripts]\nx = "y"\n' });
    expect([...map.targets.keys()]).toEqual(['.']);
  });

  it('reads a linked Makefile inside the repository, and not one that leaves it', () => {
    const repo = repoWith({ 'build/Makefile': 'shared:\n\ttrue\n' });
    const outside = makeTempRepo('promptci-repomap-outside-');
    tempRepos.push(outside);
    writeFile(outside, 'Makefile', 'secret:\n\ttrue\n');
    const inside = trySymlink(path.join(repo, 'build', 'Makefile'), path.join(repo, 'Makefile'));
    fs.mkdirSync(path.join(repo, 'ext'));
    const out = trySymlink(path.join(outside, 'Makefile'), path.join(repo, 'ext', 'Makefile'));
    if (!inside || !out) return; // no symlink permission on this machine
    const map = repoMapOf(new RepoTree(repo));
    expect(targetsIn(map, '.')).toMatchObject([{ state: 'read', names: ['shared'] }]);
    expect(targetsIn(map, 'ext')).toMatchObject([{ state: 'unreadable', names: [], complete: false }]);
    expect(hasTarget(map, 'ext', 'make', 'secret')).toBe('unknown');
  });
});

describe('ci', () => {
  const workflow = [
    'on: [pull_request]',
    'jobs:',
    '  web:',
    '    defaults:',
    '      run:',
    '        working-directory: apps/web',
    '    steps:',
    '      - run: pnpm test',
    '      - run: pnpm lint',
    '        working-directory: tools',
    '  api:',
    '    steps:',
    '      - run: cd services/api && go test ./...',
  ].join('\n');

  it('carries every job and run step of each workflow with its working directory', () => {
    const map = mapOf({ '.github/workflows/ci.yml': workflow, '.github/workflows/notes.md': 'x', '.github/workflows/release.yaml': 'on: push\njobs: {}\n' });
    expect([...map.ci.keys()]).toEqual(['.github/workflows/ci.yml', '.github/workflows/release.yaml']);
    const ci = map.ci.get('.github/workflows/ci.yml')!;
    expect(ci).toEqual({
      state: 'read',
      runs: new Map([[8, 'apps/web'], [9, 'tools'], [13, '.']]),
      jobs: [{ id: 'web', line: 3, dir: 'apps/web' }, { id: 'api', line: 11, dir: '.' }],
    });
    expect(mapOf({ 'package.json': '{}' }).ci.size).toBe(0);
  });

  it('feeds ci-alignment: the same runs from the map as from the workflow text alone', () => {
    const file = '.github/workflows/ci.yml';
    const repo = repoWith({ [file]: workflow });
    const tree = new RepoTree(repo);
    const workflows = { files: [file], commands: extractWorkflowCommands(file, workflow), sources: [{ filePath: file, content: workflow }] };
    const fromMap = ciRuns({ repoRoot: repo, tree, workflows } as unknown as RepoContext);
    // The workflow reader also takes the keys under `defaults: run:` for a script; it has no directory.
    expect(fromMap.map((r) => `${r.cwd}: ${r.segment}`)).toEqual([
      'null: working-directory: apps/web', 'apps/web: pnpm test', 'tools: pnpm lint', 'services/api: go test ./...',
    ]);
    // A context with no checkout behind it reads the same text the same way.
    expect(ciRuns({ workflows } as unknown as RepoContext)).toEqual(fromMap);
    // A workflow the scan holds no text for (excluded, oversized) stays unknown, though the map can read the file.
    const excluded = ciRuns({ repoRoot: repo, tree, workflows: { ...workflows, sources: [] } } as unknown as RepoContext);
    expect(excluded.map((r) => r.cwd)).toEqual([null, null, null, null]);
  });
});

describe('bounds and laziness', () => {
  it('reads none of these files until a check asks, then once', () => {
    const repo = repoWith({
      'package.json': '{}',
      'Makefile': 'a:\n',
      'Cargo.toml': '[workspace]\nmembers = []\n',
      '.github/workflows/ci.yml': 'on: push\njobs:\n  a:\n    steps:\n      - run: x\n',
    });
    const tree = new RepoTree(repo);
    const reads: string[] = [];
    const readText = tree.readText.bind(tree);
    vi.spyOn(tree, 'readText').mockImplementation((candidate, options) => {
      reads.push(path.basename(candidate));
      return readText(candidate, options);
    });
    const map = repoMapOf(tree);
    expect(reads).toEqual(['package.json']);
    expect(map.targets.size).toBe(1);
    expect(reads).toEqual(['package.json', 'Makefile']);
    expect(map.workspaces).toBe(map.workspaces);
    expect(map.targets).toBe(map.targets);
    expect(map.ci).toBe(map.ci);
    expect(reads).toEqual(['package.json', 'Makefile', 'Cargo.toml', 'ci.yml']);
    expect(repoMapOf(tree)).toBe(map);
  });

  it('marks files past the read bound as bounded, in walk order', () => {
    const repo = repoWith({
      'Makefile': 'root:\n',
      'a/Makefile': 'a:\n',
      'b/Makefile': 'b:\n',
      'a/Cargo.toml': '[workspace]\nmembers = []\n',
      'b/Cargo.toml': '[workspace]\nmembers = []\n',
      '.github/workflows/a.yml': 'on: push\n',
      '.github/workflows/b.yml': 'on: push\n',
    });
    const map = buildRepoMap(new RepoTree(repo), { maxReads: 1 });
    expect([...map.targets].map(([dir, sets]) => [dir, sets[0]!.state])).toEqual([['.', 'read'], ['a', 'bounded'], ['b', 'bounded']]);
    expect(hasTarget(map, 'a', 'make', 'a')).toBe('unknown');
    expect(map.workspaces.map((w) => [w.root, w.state])).toEqual([['a', 'read'], ['b', 'bounded']]);
    expect(workspaceMembership(map, 'b', 'cargo').role).toBe('unknown');
    expect([...map.ci.values()].map((w) => w.state)).toEqual(['read', 'bounded']);
    // Each section has its own bound: asking for one never changes another.
    const again = buildRepoMap(new RepoTree(repo), { maxReads: 1 });
    expect(again.ci.get('.github/workflows/a.yml')!.state).toBe('read');
    expect(again.targets.get('.')![0]!.state).toBe('read');
  });

  it('cuts a long list of names at the bound and says the list is not complete', () => {
    const repo = repoWith({
      'Makefile': 'd:\nc:\nb:\na:\n',
      'go.work': 'use (\n./m3\n./m1\n./m2\n)\n',
    });
    const map = buildRepoMap(new RepoTree(repo), { maxNames: 2 });
    expect(targetsIn(map, '.')).toMatchObject([{ names: ['a', 'b'], complete: false }]);
    expect(hasTarget(map, '.', 'make', 'd')).toBe('unknown');
    expect(map.workspaces).toMatchObject([{ members: ['m1', 'm2'], complete: false }]);
  });

  it('does not read a file over the size bound, and says so', () => {
    const map = mapOf({ 'Makefile': `big:\n${'# padding\n'.repeat(60_000)}`, 'pom.xml': `<project>${' '.repeat(600_000)}</project>` });
    expect(targetsIn(map, '.')).toMatchObject([{ state: 'bounded', complete: false }]);
    expect(map.workspaces).toMatchObject([{ kind: 'maven', state: 'bounded', complete: false }]);
  });

  it('lists a file a caller inventory names without its bytes as unfetched, not absent', () => {
    const repo = repoWith({ 'README.md': '' });
    const tree = new RepoTree(repo, {
      knownPaths: ['README.md', 'Makefile', 'crates/a/Cargo.toml', '.github/workflows/ci.yml'],
      knownPathsComplete: true,
    });
    const map = repoMapOf(tree);
    expect(targetsIn(map, '.')).toMatchObject([{ kind: 'make', state: 'unfetched', complete: false }]);
    expect(map.workspaces).toMatchObject([{ kind: 'cargo', root: 'crates/a', state: 'unfetched' }]);
    expect(map.ci.get('.github/workflows/ci.yml')).toEqual({ state: 'unfetched' });
  });

  it('gives the same map for the same tree, every time', () => {
    const files = {
      'Cargo.toml': '[workspace]\nmembers = ["z", "a", "m/*"]\n',
      'm/two/Cargo.toml': crate('two'),
      'm/one/Cargo.toml': crate('one'),
      'justfile': 'z:\n  x\na:\n  x\n',
      '.github/workflows/b.yml': 'on: push\n',
      '.github/workflows/a.yml': 'on: push\n',
    };
    const snapshot = (repo: string) => {
      const map = repoMapOf(new RepoTree(repo));
      return JSON.stringify([map.workspaces, [...map.targets], [...map.ci.keys()]]);
    };
    const first = snapshot(repoWith(files));
    expect(snapshot(repoWith(Object.fromEntries(Object.entries(files).reverse())))).toBe(first);
    expect(JSON.parse(first)[0][0].members).toEqual(['a', 'm/one', 'm/two', 'z']);
  });
});
