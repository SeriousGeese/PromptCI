/**
 * #560: three security-pack misreads, each held by `fixture-security-misreads`
 * (still reported) and `fixture-security-misreads-clean` (quiet).
 *
 * - `destructive-command`: an `rm -rf` that names build-output directories only
 *   (`npm run clean  # rm -rf dist`) is a clean step.
 * - `security-pack-unignored-dirs`: a `build/` holding compiled-language source
 *   only (`build/registry_url.rs`) is hand-written, not output.
 * - `security-pack-inspect-reports-first`: "Every read reports what it revealed"
 *   has "read" as a noun; it is not an instruction to read reports first.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const FIRES = path.join(EXAMPLES, 'fixture-security-misreads');
const CLEAN = path.join(EXAMPLES, 'fixture-security-misreads-clean');

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-misreads-'));
  temps.push(root);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return root;
}

function listFiles(root: string, rel = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(root, child));
    else out.push(child);
  }
  return out;
}

const KINDS = ['destructive-command-', 'security-pack-unignored-dirs', 'security-pack-inspect-reports-first-'] as const;

async function kinds(root: string, options: { complete?: boolean; knownPaths?: string[]; knownPathsComplete?: boolean } = {}): Promise<string[]> {
  const inventory = options.complete
    ? { knownPaths: listFiles(root), knownPathsComplete: true }
    : options.knownPaths
      ? { knownPaths: options.knownPaths, knownPathsComplete: options.knownPathsComplete ?? false }
      : {};
  const report = await scan({ repoPath: root, ...inventory });
  return KINDS.filter((kind) => report.issues.some((issue) => issue.id.startsWith(kind)));
}

const agents = (body: string) => ({ 'AGENTS.md': `# Rules\n\n${body}\n` });

describe('the fixtures (#560)', () => {
  it('fixture-security-misreads reports all three', async () => {
    expect(await kinds(FIRES)).toEqual([...KINDS]);
    expect(await kinds(FIRES, { complete: true })).toEqual([...KINDS]);
  });

  it('fixture-security-misreads-clean reports none of them', async () => {
    expect(await kinds(CLEAN)).toEqual([]);
    expect(await kinds(CLEAN, { complete: true })).toEqual([]);
  });
});

describe('rm -rf of build output (#560)', () => {
  it.each([
    'npm run clean  # rm -rf dist',
    'Clean with `rm -rf dist build`.',
    '`rm -rf node_modules/.cache ./target packages/*/dist/`',
    '"clean": "rm -rf dist",',
    'rm -fr build && npm run build',
    '| `rm -rf target` | start over |',
    'Run rm -rf node_modules.',
    "rm -rf 'dist' \"build\"",
  ])('quiet: %s', async (line) => {
    expect(await kinds(repo(agents(line)))).toEqual([]);
  });

  it.each([
    'Never run rm -rf.',
    'Do not run `rm -rf` on this directory',
    'rm -rf dist src',
    'rm -rf dist/../src',
    'rm -rf /build',
    'rm -rf ~/dist',
    'rm -rf $OUT/dist',
    'rm -rf "$BUILD_DIR"',
    'rm -rf .',
    'rm -rf *',
    'rm -rf distribution',
    'rm -rf --no-preserve-root dist',
    'Run rm -rf dist/ to clean.',
    'rm -rf dist\nrm -rf data',
    `rm -rf dist ${'x'.repeat(500)}`,
  ])('still reported: %s', async (line) => {
    expect(await kinds(repo(agents(line)))).toEqual(['destructive-command-']);
  });

  it('a command a config adds is not judged by its arguments', async () => {
    const root = repo(agents('`purge dist`'));
    const report = await scan({ repoPath: root, dataTables: { 'destructive-commands': [{ name: 'purge', pattern: '\\bpurge\\b', flags: 'i' }] } });
    expect(report.issues.filter((issue) => issue.id.startsWith('destructive-command-'))).toHaveLength(1);
  });
});

describe('a directory of compiled-language source only (#560)', () => {
  const RULES = agents('Run `cargo test`.');

  it.each([
    ['one Rust module', { 'build/registry_url.rs': 'pub fn url() {}\n' }],
    ['nested modules and a placeholder', { 'build/gen/a.rs': '', 'build/gen/deep/b.rs': '', 'build/.gitkeep': '' }],
    ['C sources and headers in dist/', { 'dist/shim.c': '', 'dist/shim.h': '' }],
    ['Go and Java', { 'build/tool.go': 'package main\n', 'tmp/Probe.java': 'class Probe {}\n' }],
  ])('quiet: %s', async (_label, files) => {
    const root = repo({ ...RULES, ...files });
    expect(await kinds(root)).toEqual([]);
    expect(await kinds(root, { complete: true })).toEqual([]);
  });

  it.each([
    ['a bundle beside the source', { 'build/registry_url.rs': '', 'build/bundle.js': '1;' }],
    ['JavaScript only', { 'dist/index.js': '1;' }],
    ['Python copied by setuptools', { 'build/lib/pkg/__init__.py': '' }],
    ['an object file one level down', { 'build/a.rs': '', 'build/obj/a.o': 'x' }],
    ['a non-placeholder dotfile', { 'build/a.rs': '', 'build/.env': 'X=1' }],
    ['an extensionless file', { 'build/a.rs': '', 'build/Makefile': 'all:\n' }],
  ])('still reported: %s', async (_label, files) => {
    const root = repo({ ...RULES, ...files });
    expect(await kinds(root)).toEqual(['security-pack-unignored-dirs']);
    expect(await kinds(root, { complete: true })).toEqual(['security-pack-unignored-dirs']);
  });

  it('still reported when the caller says its inventory is incomplete', async () => {
    const root = repo({ ...RULES, 'build/registry_url.rs': '' });
    expect(await kinds(root, { knownPaths: ['AGENTS.md', 'build/registry_url.rs'], knownPathsComplete: false })).toEqual([
      'security-pack-unignored-dirs',
    ]);
  });
});

describe('"read" as a noun is not an instruction to read reports first (#560)', () => {
  it.each([
    'Every read reports what it revealed as subresource IDs, recorded before the source is returned.',
    'Each read reports its rows before the source code changes.',
    'A read reports its cost before the docs are served.',
    'Read the report before you touch the subresources.',
    'A thread reports its state before the code runs.',
  ])('quiet: %s', async (line) => {
    expect(await kinds(repo(agents(line)))).toEqual([]);
  });

  it.each([
    'Read the coverage report before you open the source files.',
    'Please read the latest report before you look at the source code.',
    'Always read every report before changing code.',
    'Inspect the generated report before reading the docs.',
    'Every read reports its rows. Read the report before the source.',
  ])('still reported: %s', async (line) => {
    expect(await kinds(repo(agents(line)))).toEqual(['security-pack-inspect-reports-first-']);
  });
});
