/**
 * #471 (S1): a toolchain pin that disagrees with the instructions or with CI. Unscored `info`
 * hints, silent when nothing disagrees.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/index.js';
import { computeHealthScore, isScored } from '../src/health-score.js';
import { buildRepoContext } from '../src/repo-context.js';
import { ciSetupSteps } from '../src/ci-alignment.js';
import { RepoTree } from '../src/repo-tree.js';
import { buildRepoMap, nearestAtOrAbove } from '../src/repo-map.js';
import { parseToolchainVersion, pythonSpecAllows, readToolchainPins, satisfiesPin } from '../src/manifest-versions.js';
import { toolchainMentions } from '../src/toolchain-pins.js';
import type { PromptCiIssue } from '../src/types.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(__dirname, '../../../examples');

const tempRepos: string[] = [];
afterEach(() => {
  for (const dir of tempRepos.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function repoWith(files: Record<string, string>): string {
  const repo = makeTempRepo('promptci-s1-');
  tempRepos.push(repo);
  for (const [rel, content] of Object.entries(files)) writeFile(repo, rel, content);
  return repo;
}

function fixture(name: string): string {
  const repo = makeTempRepo('promptci-s1-fixture-');
  tempRepos.push(repo);
  fs.cpSync(path.join(EXAMPLES, name), repo, { recursive: true });
  return repo;
}

const isS1 = (i: PromptCiIssue): boolean => i.id.startsWith('manifest-toolchain-pin-');
const s1 = async (repo: string): Promise<PromptCiIssue[]> => (await scan({ repoPath: repo })).issues.filter(isS1);

const workflow = (steps: string, extra = ''): string =>
  `name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n${extra}    steps:\n      - uses: actions/checkout@v4\n${steps}`;

describe('fixtures', () => {
  it('fixture-toolchain-pins: two instruction and two CI hints, info and unscored', async () => {
    const repo = fixture('fixture-toolchain-pins');
    const all = (await scan({ repoPath: repo })).issues;
    const found = all.filter(isS1);
    expect(found.map((i) => i.title).sort()).toEqual([
      'Possible toolchain mismatch: CI sets up Node.js 22, but `.nvmrc` pins `20`',
      'Possible toolchain mismatch: CI sets up pnpm 8, but `package.json` pins `pnpm@9.15.0`',
      'Possible toolchain mismatch: `AGENTS.md` says Node.js 18, but `.nvmrc` pins `20`',
      'Possible toolchain mismatch: `AGENTS.md` says pnpm 8, but `package.json` pins `pnpm@9.15.0`',
    ]);
    expect(found.filter((i) => i.id.startsWith('manifest-toolchain-pin-instruction-'))).toHaveLength(2);
    expect(found.filter((i) => i.id.startsWith('manifest-toolchain-pin-ci-'))).toHaveLength(2);
    for (const issue of found) {
      expect(issue.severity).toBe('info');
      expect(isScored(issue)).toBe(false);
      expect(issue.id).toMatch(/^manifest-toolchain-pin-(?:instruction|ci)-[0-9a-f]{12}$/);
    }
    // No health-score change.
    expect(computeHealthScore(all)).toBe(computeHealthScore(all.filter((i) => !isS1(i))));
    // The rust-toolchain.toml pin is never compared with CI.
    expect(found.some((i) => /rust/i.test(i.title))).toBe(false);
  });

  it('fixture-toolchain-pins: names both sides and every disagreeing CI step', async () => {
    const found = await s1(fixture('fixture-toolchain-pins'));
    const ci = found.find((i) => i.title.includes('CI sets up pnpm 8'))!;
    expect(ci.evidence).toEqual(['package.json:5 pins pnpm@9.15.0', '.github/workflows/ci.yml:9 pnpm/action-setup sets up pnpm 8']);
    expect(ci.recommendation).toContain('`pnpm/action-setup` with `package_json_file`');
    const instruction = found.find((i) => i.title.includes('says pnpm 8'))!;
    expect(instruction.evidence).toEqual(['AGENTS.md:8 says pnpm 8', 'package.json:5 pins pnpm@9.15.0']);
  });

  it('fixture-toolchain-pins-clean: every counter-example stays silent, and the version checks still report once', async () => {
    const repo = fixture('fixture-toolchain-pins-clean');
    const all = (await scan({ repoPath: repo })).issues;
    expect(all.filter(isS1)).toEqual([]);
    expect(all.filter((i) => i.id.startsWith('manifest-node-version-mismatch:'))).toHaveLength(1);
    expect(all.filter((i) => i.title.startsWith('Python version mismatch'))).toHaveLength(1);
  });

  it('fixture-manifest-version-reading gains no S1 finding', async () => {
    expect(await s1(fixture('fixture-manifest-version-reading'))).toEqual([]);
  });
});

describe('pin readers', () => {
  it('reads each pin file', () => {
    const read = (name: string, content: string) =>
      readToolchainPins(name, content).map((p) => [p.tool, p.kind, p.version, p.line]);
    expect(read('.nvmrc', '# comment\nv20.11.1\n')).toEqual([['node', 'exact', [20, 11, 1], 2]]);
    expect(read('.nvmrc', 'lts/*\n')).toEqual([['node', 'exact', null, 1]]);
    expect(read('.python-version', '3.12\n3.11\n')).toEqual([['python', 'exact', [3, 12], 1]]);
    expect(read('.tool-versions', 'nodejs 22.1.0\npython 3.12.4 3.11\nterraform 1.5\n')).toEqual([
      ['node', 'exact', [22, 1, 0], 1],
      ['python', 'exact', [3, 12, 4], 2],
    ]);
    expect(read('mise.toml', '[env]\nnode = "x"\n[tools]\nnode = "20"\npython = ["3.12", "3.11"]\n')).toEqual([
      ['node', 'exact', [20], 4],
      ['python', 'exact', [3, 12], 5],
    ]);
    expect(read('rust-toolchain.toml', '[toolchain]\nchannel = "1.80.0"\n')).toEqual([['rust', 'exact', [1, 80, 0], 2]]);
    expect(read('rust-toolchain', 'stable\n')).toEqual([['rust', 'exact', null, 1]]);
    expect(read('go.mod', 'module x\n\ngo 1.22\n\ntoolchain go1.23.4\n')).toEqual([
      ['go', 'floor', [1, 22], 3],
      ['go', 'exact', [1, 23, 4], 5],
    ]);
    expect(read('package.json', '{\n  "name": "x",\n  "packageManager": "pnpm@10.28.1+sha512.abc"\n}\n')).toEqual([
      ['pnpm', 'exact', [10, 28, 1], 3],
    ]);
    expect(readToolchainPins('package.json', '{ not json')).toEqual([]);
    const range = readToolchainPins('pyproject.toml', '[project]\nname = "x"\nrequires-python = ">=3.10"\n');
    expect(range.map((p) => [p.kind, p.spec, p.line])).toEqual([['range', '>=3.10', 3]]);
  });

  it('never reads Cargo rust-version, the minimum supported Rust', () => {
    expect(readToolchainPins('Cargo.toml', '[package]\nrust-version = "1.70"\n')).toEqual([]);
  });

  it('parses versions and compares them with a pin', () => {
    expect(parseToolchainVersion('go1.26.2')).toEqual([1, 26, 2]);
    expect(parseToolchainVersion('20.x')).toEqual([20]);
    expect(parseToolchainVersion('3.14t')).toEqual([3, 14]);
    expect(parseToolchainVersion('latest')).toBeNull();
    const [node] = readToolchainPins('.nvmrc', '20.11\n');
    expect(satisfiesPin(node!, [20, 5])).toBe(true); // major precision
    expect(satisfiesPin(node!, [22])).toBe(false);
    const [floor] = readToolchainPins('go.mod', 'go 1.22\n');
    expect(satisfiesPin(floor!, [1, 23])).toBe(true);
    expect(satisfiesPin(floor!, [1, 21])).toBe(false);
    expect(pythonSpecAllows('>=3.11,!=3.15.*', [3, 15])).toBe(false);
    expect(pythonSpecAllows('>=3.11.5,<3.15', [3, 11])).toBe(true);
    expect(pythonSpecAllows('>=3.11.5,<3.15', [3, 15])).toBe(false);
    expect(pythonSpecAllows('>3.8', [3, 8])).toBe(false);
  });
});

describe('toolchainMentions', () => {
  const read = (text: string) => toolchainMentions(text).map((m) => [m.tool, m.stated, m.form]);

  it('reads prose and setup commands, with floor and ceiling forms', () => {
    expect(read('Use Node 18.')).toEqual([['node', '18', 'exact']]);
    expect(read('Install pnpm v11 with `npm i -g pnpm@11`.')).toEqual([['pnpm', '11', 'exact']]);
    expect(read('Run `nvm use 20`.')).toEqual([['node', '20', 'exact']]);
    expect(read('Run `uv python install 3.12`.')).toEqual([['python', '3.12', 'exact']]);
    expect(read('Node 20+ is required.')).toEqual([['node', '20', 'floor']]);
    expect(read('Node.js version 20.20.1 (LTS) or higher.')).toEqual([['node', '20.20.1', 'floor']]);
    expect(read('Requires at least Go 1.22.')).toEqual([['go', '1.22', 'floor']]);
    expect(read('Supports at most Python 3.12 today.')).toEqual([['python', '3.12', 'ceiling']]);
  });

  it('does not read negations, release facts, contexts, MSRV lines, ranges or lists', () => {
    expect(read("Don't use pnpm 8.")).toEqual([]);
    expect(read('`structuredClone` was added in Node 17.')).toEqual([]);
    expect(read('On Python 3.11, `rglob()` fails.')).toEqual([]);
    expect(read('MSRV is Rust 1.70.')).toEqual([]);
    expect(read('Use Python 3.10 to 3.14.')).toEqual([]);
    expect(read('Use Node v22.13, v24, or v26.')).toEqual([]);
    expect(read('Each node 2 in the graph.')).toEqual([]);
    expect(read('See python3.12/site-packages.')).toEqual([]);
    expect(read('## Adding a Node\n1. Create it.')).toEqual([]);
  });
});

describe('S1-I', () => {
  it('compares with the nearest pin at or above the instruction file', async () => {
    const repo = repoWith({
      '.nvmrc': '20\n',
      'web/.nvmrc': '22\n',
      'web/package.json': '{ "name": "web" }\n',
      'web/AGENTS.md': '# Web\n\nUse Node 22 here.\n',
      'api/AGENTS.md': '# API\n\nUse Node 22 here.\n',
    });
    const found = await s1(repo);
    expect(found.map((i) => i.title)).toEqual(['Possible toolchain mismatch: `api/AGENTS.md` says Node.js 22, but `.nvmrc` pins `20`']);
  });

  it('a floor statement disagrees only with a pin below it; a go.mod floor only with a statement below it', async () => {
    const repo = repoWith({
      '.nvmrc': '20\n',
      'go.mod': 'module x\n\ngo 1.22\n',
      'AGENTS.md': '# A\n\nNode 18+ works. Node 22+ is required.\n\nGo 1.23 is what we run. Go 1.21 is what we run.\n',
    });
    const titles = (await s1(repo)).map((i) => i.title).sort();
    expect(titles).toEqual([
      'Possible toolchain mismatch: `AGENTS.md` says Go 1.21, but `go.mod` pins `go 1.22`',
      'Possible toolchain mismatch: `AGENTS.md` says Node.js 22+, but `.nvmrc` pins `20`',
    ]);
  });

  it('stays silent when the nearest pin names no comparable version', async () => {
    expect(await s1(repoWith({ '.nvmrc': 'lts/*\n', 'AGENTS.md': '# A\n\nUse Node 18.\n' }))).toEqual([]);
  });
});

describe('S1-C', () => {
  it('scopes a step by its job directories and reports every disagreeing step', async () => {
    const repo = repoWith({
      'package.json': '{ "name": "root" }\n',
      'ui/package.json': '{ "name": "ui", "packageManager": "pnpm@10.28.1" }\n',
      'ui/AGENTS.md': '# UI\n',
      '.github/workflows/a.yml': workflow(
        '      - uses: pnpm/action-setup@v4\n        with:\n          version: 9\n' +
          '      - uses: actions/setup-node@v4\n        with:\n          node-version: 24\n          cache-dependency-path: |\n            ui/pnpm-lock.yaml\n',
      ),
      '.github/workflows/b.yml': workflow(
        '      - uses: pnpm/action-setup@v4\n        with:\n          version: 9\n      - run: pnpm install\n        working-directory: ui\n',
      ),
    });
    const found = await s1(repo);
    expect(found).toHaveLength(1);
    expect(found[0]!.title).toBe('Possible toolchain mismatch: CI sets up pnpm 9, but `ui/package.json` pins `pnpm@10.28.1`');
    expect(found[0]!.evidence.slice(1)).toEqual([
      '.github/workflows/a.yml:8 pnpm/action-setup sets up pnpm 9',
      '.github/workflows/b.yml:8 pnpm/action-setup sets up pnpm 9',
    ]);
  });

  it('a pin some job exercises, a step that reads the pin, or an unresolved version keeps it quiet', async () => {
    const quiet = async (steps: string, extra = '') =>
      s1(repoWith({ '.nvmrc': '20\n', 'AGENTS.md': '# A\n', '.github/workflows/ci.yml': workflow(steps, extra) }));
    expect(await quiet('      - uses: actions/setup-node@v4\n        with:\n          node-version-file: .nvmrc\n')).toEqual([]);
    expect(await quiet('      - uses: actions/setup-node@v4\n        with:\n          node-version: ${{ steps.v.outputs.node }}\n')).toEqual([]);
    expect(await quiet('      - uses: actions/setup-node@v4\n        with:\n          node-version: lts/*\n')).toEqual([]);
    expect(await quiet('      - uses: actions/setup-node@v4\n        with:\n          node-version: [22, 20]\n')).toEqual([]);
    expect(
      await quiet(
        '      - uses: actions/setup-node@v4\n        with:\n          node-version: ${{ env.NODE }}\n',
        '    env:\n      NODE: "20.x"\n',
      ),
    ).toEqual([]);
    // No version at all: whatever the runner has is not an explicit version.
    expect(await quiet('      - uses: actions/setup-node@v4\n')).toEqual([]);
    // And a disagreeing env value does fire.
    expect(
      await quiet(
        '      - uses: actions/setup-node@v4\n        with:\n          node-version: ${{ env.NODE }}\n',
        '    env:\n      NODE: "22"\n',
      ),
    ).toHaveLength(1);
  });

  it('never reports a Rust pin, and compares Python CI with requires-python', async () => {
    const repo = repoWith({
      'rust-toolchain.toml': '[toolchain]\nchannel = "1.80"\n',
      'pyproject.toml': '[project]\nname = "x"\nrequires-python = ">=3.10"\n',
      'AGENTS.md': '# A\n',
      '.github/workflows/ci.yml':
        workflow('      - uses: dtolnay/rust-toolchain@1.75.0\n      - uses: actions/setup-python@v5\n        with:\n          python-version: "3.9"\n', '    container: rust:1.75\n'),
    });
    const found = await s1(repo);
    expect(found.map((i) => i.title)).toEqual(['Possible toolchain mismatch: CI sets up Python 3.9, but `pyproject.toml` requires `>=3.10`']);
  });
});

describe('ciSetupSteps', () => {
  it('resolves matrix lists and include entries, composite input defaults and job directories', async () => {
    const repo = repoWith({
      'AGENTS.md': '# A\n',
      '.github/workflows/ci.yml':
        'name: CI\non: [push]\ndefaults:\n  run:\n    working-directory: app\njobs:\n  test:\n    runs-on: ubuntu-latest\n' +
        '    strategy:\n      matrix:\n        node:\n          - 18\n          - 20\n        include:\n          - node: 22\n            os: x\n' +
        '    steps:\n      - uses: actions/setup-node@v4\n        with:\n          node-version: ${{ matrix.node }}\n      - run: cd web && npm ci\n',
      '.github/actions/setup/action.yml':
        'name: setup\ninputs:\n  python:\n    default: "3.12"\nruns:\n  using: composite\n  steps:\n    - uses: actions/setup-python@v5\n      with:\n        python-version: ${{ inputs.python }}\n',
    });
    const steps = ciSetupSteps(await buildRepoContext({ repoPath: repo })).map((s) => [s.filePath, s.tool, s.values, s.unresolved, s.dirs]);
    expect(steps).toEqual([
      ['.github/workflows/ci.yml', 'node', ['18', '20', '22'], false, ['app', 'app/web']],
      ['.github/actions/setup/action.yml', 'python', ['3.12'], false, ['.']],
    ]);
  });
});

describe('nearestAtOrAbove', () => {
  it('finds the nearest answering directory, and says unknown past a directory the walk did not list', () => {
    const repo = repoWith({ '.nvmrc': '20\n', 'a/.nvmrc': '22\n', 'a/b/c/d/package.json': '{}\n' });
    const tree = new RepoTree(repo);
    const has = (name: string) => (e: { files: readonly string[] }) => (e.files.includes(name) ? e.files : undefined);
    const full = buildRepoMap(tree);
    expect(nearestAtOrAbove(full, 'a/b/c', has('.nvmrc'))).toEqual({ dir: 'a', value: ['.nvmrc'] });
    expect(nearestAtOrAbove(full, 'x/y', has('.nvmrc'))).toEqual({ dir: '.', value: ['.nvmrc'] });
    expect(nearestAtOrAbove(full, 'x', has('go.mod'))).toBeNull();
    const shallow = buildRepoMap(tree, { maxDirs: 100, maxDepth: 2 });
    expect(nearestAtOrAbove(shallow, 'a/b/c/d', has('package.json'))).toBe('unknown');
    expect(nearestAtOrAbove(full, 'a', () => 'unknown')).toBe('unknown');
  });
});
