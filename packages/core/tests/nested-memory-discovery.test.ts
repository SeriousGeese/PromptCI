/**
 * #277: agent memory files below the repository root (CLAUDE.md, CLAUDE.local.md,
 * AGENTS.md, AGENTS.override.md, GEMINI.md) are discovered by default, outside
 * fixture, vendored, skill and dot-directory trees.
 *
 * Fixtures: examples/fixture-nested-memory (triggers) and
 * examples/fixture-nested-memory-clean (must stay clean).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { scanFiles } from '../src/scanner.js';
import { selectScanPaths } from '../src/discovery.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

function rel(root: string, p: string): string {
  return path.relative(root, p).split(path.sep).join('/');
}

describe('nested memory discovery (#277)', () => {
  const root = path.join(EXAMPLES, 'fixture-nested-memory');

  it('discovers subdirectory CLAUDE.md, AGENTS.md and GEMINI.md with their agent types', async () => {
    const types = Object.fromEntries((await scanFiles({ repoPath: root })).map((f) => [rel(root, f.path), f.fileType]));
    expect(types['CLAUDE.md']).toBe('claude');
    expect(types['apps/web/CLAUDE.md']).toBe('claude');
    expect(types['apps/api/AGENTS.md']).toBe('agents');
    expect(types['packages/ui/GEMINI.md']).toBe('gemini');
  });

  it('skips memory files under fixture and vendored directories', async () => {
    const paths = (await scanFiles({ repoPath: root })).map((f) => rel(root, f.path));
    expect(paths).not.toContain('test/fixtures/sample/CLAUDE.md');
    expect(paths).not.toContain('vendor/lib/AGENTS.md');
  });

  it('reports a conflict between a subdirectory CLAUDE.md and the project', async () => {
    const report = await scan({ repoPath: root });
    const conflict = report.issues.find(
      (i) => i.category === 'conflict' && i.filePaths.some((p) => rel(root, p) === 'apps/web/CLAUDE.md'),
    );
    expect(conflict).toBeDefined();
  });

  it('an explicit include replaces the nested walk too', async () => {
    const paths = (await scanFiles({ repoPath: root, include: ['CLAUDE.md'] })).map((f) => rel(root, f.path));
    expect(paths).toEqual(['CLAUDE.md']);
  });

  it('exclude applies to the nested walk', async () => {
    const paths = (await scanFiles({ repoPath: root, exclude: ['apps/**'] })).map((f) => rel(root, f.path));
    expect(paths).not.toContain('apps/web/CLAUDE.md');
    expect(paths).toContain('packages/ui/GEMINI.md');
  });
});

describe('nested memory discovery — clean twin (#277)', () => {
  const root = path.join(EXAMPLES, 'fixture-nested-memory-clean');

  it('a subdirectory CLAUDE.md with package notes only is not asked to repeat the root rules', async () => {
    const report = await scan({ repoPath: root });
    const aboutNested = report.issues.filter(
      (i) => i.filePaths.length === 1 && rel(root, i.filePaths[0]!) === 'apps/web/CLAUDE.md',
    );
    expect(aboutNested).toEqual([]);
    expect(report.issues.filter((i) => i.category === 'conflict')).toEqual([]);
  });
});

describe('nested memory discovery — what stays out (#277)', () => {
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-nested-memory-'));
    const write = (p: string) => {
      fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
      fs.writeFileSync(path.join(root, p), '# notes\n');
    };
    write('CLAUDE.md');
    write('services/billing/CLAUDE.local.md');
    write('services/billing/AGENTS.override.md');
    write('skills/release/AGENTS.md');
    write('tools/.cache/AGENTS.md');
    write('__fixtures__/a/CLAUDE.md');
    write('testdata/b/GEMINI.md');
    write('third_party/c/AGENTS.md');
    write('src/cli/templates/AGENTS.md');
    write('template/CLAUDE.md');
    write('node_modules/pkg/CLAUDE.md');
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('finds CLAUDE.local.md and AGENTS.override.md below the root, and nothing under ignored trees', async () => {
    const paths = (await scanFiles({ repoPath: root })).map((f) => rel(root, f.path)).sort();
    expect(paths).toEqual(['CLAUDE.md', 'services/billing/AGENTS.override.md', 'services/billing/CLAUDE.local.md']);
  });

  it('selectScanPaths agrees with the scanner', async () => {
    const all = [
      'CLAUDE.md',
      'services/billing/CLAUDE.local.md',
      'services/billing/AGENTS.override.md',
      'skills/release/AGENTS.md',
      'tools/.cache/AGENTS.md',
      '__fixtures__/a/CLAUDE.md',
      'testdata/b/GEMINI.md',
      'third_party/c/AGENTS.md',
      'src/cli/templates/AGENTS.md',
      'template/CLAUDE.md',
      'node_modules/pkg/CLAUDE.md',
    ];
    const selected = selectScanPaths(all.map((p) => ({ path: p, size: 8 }))).instructionFiles;
    const scanned = (await scanFiles({ repoPath: root })).map((f) => rel(root, f.path)).sort();
    expect(selected).toEqual(scanned);
  });
});
