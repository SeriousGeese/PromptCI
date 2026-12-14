/**
 * #558: a memory file under a scaffolding template directory (`templates/`, `template/`) is
 * copied into generated projects, so it is not one of the repository's own nested memory files:
 * the Codex AGENTS.md chain and the total do not stack it, and its CLAUDE.md / GEMINI.md shims
 * are not compared.
 *
 * Fixtures: examples/fixture-template-memory (the same files under `packages/template-engine/`,
 * a real package whose name only contains the word: still stacked) and
 * examples/fixture-template-memory-clean (under `packages/cli/templates/`: set aside).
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
const CHAIN_TITLE = "AGENTS.md chain may exceed Codex's default size limit";

function rel(root: string, p: string): string {
  return path.relative(root, p).split(path.sep).join('/');
}

describe('memory files in a package whose name contains "template" (#558)', () => {
  const root = path.join(EXAMPLES, 'fixture-template-memory');

  it('are still stacked onto the chain and the total', async () => {
    const report = await scan({ repoPath: root });
    const chain = report.issues.find((i) => i.title === CHAIN_TITLE);
    expect(chain?.filePaths.map((p) => rel(root, p))).toEqual([
      'AGENTS.md',
      'packages/template-engine/AGENTS.md',
      'packages/template-engine/flow/AGENTS.md',
    ]);
    expect(report.issues.some((i) => i.id === 'context-bloat-total')).toBe(true);
  });

  it('still have their CLAUDE.md and GEMINI.md compared', async () => {
    const report = await scan({ repoPath: root });
    const shims = ['packages/template-engine/CLAUDE.md', 'packages/template-engine/GEMINI.md'];
    const dup = report.issues.find(
      (i) => i.category === 'duplicate' && shims.every((s) => i.filePaths.some((p) => rel(root, p) === s)),
    );
    expect(dup).toBeDefined();
  });
});

describe('memory files under a templates directory — clean twin (#558)', () => {
  const root = path.join(EXAMPLES, 'fixture-template-memory-clean');

  it('are not scanned as the repository\'s own', async () => {
    const paths = (await scanFiles({ repoPath: root })).map((f) => rel(root, f.path));
    expect(paths).toEqual(['AGENTS.md']);
  });

  it('are not stacked onto the chain or the total, and the shims are not compared', async () => {
    const report = await scan({ repoPath: root });
    expect(report.issues.filter((i) => i.category === 'context_bloat')).toEqual([]);
    expect(report.issues.filter((i) => i.filePaths.some((p) => rel(root, p).includes('templates/')))).toEqual([]);
  });

  it('are scanned when include names them', async () => {
    const paths = (await scanFiles({ repoPath: root, include: ['**/AGENTS.md'] })).map((f) => rel(root, f.path)).sort();
    expect(paths).toEqual(['AGENTS.md', 'packages/cli/templates/AGENTS.md', 'packages/cli/templates/flow/AGENTS.md']);
  });
});

describe('which directory names are templates (#558)', () => {
  let root: string;
  const all = [
    'AGENTS.md',
    'templates/AGENTS.md',
    'src/cli/templates/flow/AGENTS.md',
    'template/CLAUDE.md',
    'packages/create/template/GEMINI.md',
    'email-templates/AGENTS.md',
    'packages/template-engine/CLAUDE.md',
    'services/templating/AGENTS.md',
  ];
  const kept = ['AGENTS.md', 'email-templates/AGENTS.md', 'packages/template-engine/CLAUDE.md', 'services/templating/AGENTS.md'];

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-template-memory-'));
    for (const p of all) {
      fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
      fs.writeFileSync(path.join(root, p), '# notes\n');
    }
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('only a directory named exactly templates or template is set aside', async () => {
    const paths = (await scanFiles({ repoPath: root })).map((f) => rel(root, f.path)).sort();
    expect(paths).toEqual(kept);
  });

  it('selectScanPaths agrees with the scanner', () => {
    const selected = selectScanPaths(all.map((p) => ({ path: p, size: 8 }))).instructionFiles;
    expect([...selected].sort()).toEqual(kept);
  });
});
