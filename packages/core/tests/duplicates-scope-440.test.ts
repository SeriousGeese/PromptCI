/**
 * #440: a partial overlap between instruction files written for separate directories, which no
 * agent loads in one context, is not reported as a duplicate. Copies still are: a mirror, a pair
 * of files whose matching sections are most of each, and text that is the same in both.
 */

import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scan } from '../src/scan.js';
import { buildLoadModel, scopedApart } from '../src/load-model.js';
import type { InstructionFile } from '../src/types.js';

const fixture = (name: string) => path.resolve(__dirname, '../../../examples', name);
const REPORTED = fixture('fixture-duplicate-sibling-scope');
const CLEAN = fixture('fixture-duplicate-sibling-scope-clean');

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

/** A throwaway repository: the files of `from` (if given), then `files` written over them. */
function repo(files: Record<string, string>, from?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-440-'));
  temps.push(dir);
  if (from) fs.cpSync(from, dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

async function duplicates(dir: string) {
  const report = await scan({ repoPath: dir });
  return report.issues
    .filter((i) => i.category === 'duplicate')
    .map((i) => ({
      severity: i.severity,
      files: i.filePaths.map((f) => path.relative(dir, f).split(path.sep).join('/')).sort(),
    }));
}

const SHARED_RULES = [
  '- Money is an integer number of minor units. Never use a float for an amount.',
  '- Every write handler takes an idempotency key and stores it before doing any work.',
  '- Retries use the shared backoff helper with jitter; do not write a sleep loop.',
  '- Audit-log entries are append-only. Never update or delete a row in the audit table.',
].join('\n');

/** Sections only one package has, so a shared section is a small part of each file. */
const OWN: Record<string, [string, string]> = {
  alpha: [
    [
      '## Layout',
      '',
      '- Handlers live in `src/handlers`, one file per route, named after the route.',
      '- Storage code lives in `src/store` and is the only code that opens a transaction.',
      '- Anything shared with another package goes through `src/ports`, never a deep import.',
    ].join('\n'),
    [
      '## Tests',
      '',
      '- Unit tests sit beside the code they cover and use the in-memory store.',
      '- Contract tests run against the recorded provider responses in `fixtures`.',
      '- A change to a route needs a contract test before it is reviewed.',
    ].join('\n'),
  ],
  beta: [
    [
      '## Numbering',
      '',
      '- Invoice numbers are gapless per legal entity and assigned inside one transaction.',
      '- An issued invoice is never deleted: a credit note cancels it instead.',
      '- A draft carries no number until the moment it is issued.',
    ].join('\n'),
    [
      '## Rendering',
      '',
      '- PDFs are rendered from the stored snapshot, not from live customer data.',
      '- Each locale has its own template and its own snapshot comparison.',
      '- Tax lines come from the tax module and are never edited by hand in a template.',
    ].join('\n'),
  ],
};

const packageFile = (name: 'alpha' | 'beta', shared: string) =>
  [`# ${name}`, '', OWN[name]![0], '', '## Shared rules', '', shared, '', OWN[name]![1], ''].join('\n');

const ROOT = '# Monorepo\n\n## Commands\n\n- Install dependencies with `pnpm install`.\n- Run every test with `pnpm test`.\n';

describe('#440 fixtures', () => {
  it('reports sibling files that are copies of each other, though no context loads both', async () => {
    expect(await duplicates(REPORTED)).toEqual([
      { severity: 'warning', files: ['services/billing/AGENTS.md', 'services/invoicing/AGENTS.md'] },
    ]);
  });

  it('does not report the pointer paragraph two sibling files open with', async () => {
    expect(await duplicates(CLEAN)).toEqual([]);
  });

  it('near miss: the same two files are reported once one directory is inside the other', async () => {
    const dir = repo({}, CLEAN);
    fs.mkdirSync(path.join(dir, 'services/billing/invoicing'));
    fs.renameSync(path.join(dir, 'services/invoicing/AGENTS.md'), path.join(dir, 'services/billing/invoicing/AGENTS.md'));
    expect(await duplicates(dir)).toEqual([
      { severity: 'warning', files: ['services/billing/AGENTS.md', 'services/billing/invoicing/AGENTS.md'] },
    ]);
  });
});

describe('#440 which overlaps between separately scoped files are kept', () => {
  const reworded = SHARED_RULES.replace('jitter', 'full jitter').replace('audit table', 'audit-log table');

  it('drops a section sibling packages word almost alike', async () => {
    const dir = repo({
      'AGENTS.md': ROOT,
      'packages/alpha/AGENTS.md': packageFile('alpha', SHARED_RULES),
      'packages/beta/AGENTS.md': packageFile('beta', reworded),
    });
    expect(await duplicates(dir)).toEqual([]);
  });

  it('keeps a section that is the same text in both sibling packages', async () => {
    const dir = repo({
      'AGENTS.md': ROOT,
      'packages/alpha/AGENTS.md': packageFile('alpha', SHARED_RULES),
      'packages/beta/AGENTS.md': packageFile('beta', SHARED_RULES),
    });
    expect(await duplicates(dir)).toEqual([{ severity: 'high', files: ['packages/alpha/AGENTS.md', 'packages/beta/AGENTS.md'] }]);
  });

  it('keeps a near-duplicate section between two tools\' files for the same directory', async () => {
    // CLAUDE.md does not import AGENTS.md, so Claude Code reads one and Codex the other.
    const dir = repo({
      'AGENTS.md': packageFile('alpha', SHARED_RULES),
      'CLAUDE.md': packageFile('beta', reworded),
    });
    expect(await duplicates(dir)).toEqual([{ severity: 'warning', files: ['AGENTS.md', 'CLAUDE.md'] }]);
  });

  it('keeps a near-duplicate section between a package file and the root file above it', async () => {
    const dir = repo({
      'AGENTS.md': packageFile('alpha', SHARED_RULES),
      'packages/beta/AGENTS.md': packageFile('beta', reworded),
    });
    expect(await duplicates(dir)).toEqual([{ severity: 'warning', files: ['AGENTS.md', 'packages/beta/AGENTS.md'] }]);
  });

  it('still reports a repeat inside one of the sibling files', async () => {
    const twice = packageFile('alpha', SHARED_RULES) + '\n## Shared rules again\n\n' + SHARED_RULES + '\n';
    const dir = repo({
      'AGENTS.md': ROOT,
      'packages/alpha/AGENTS.md': twice,
      'packages/beta/AGENTS.md': packageFile('beta', reworded),
    });
    const found = await duplicates(dir);
    expect(found).toContainEqual({ severity: 'warning', files: ['packages/alpha/AGENTS.md'] });
    expect(found.flatMap((f) => f.files)).not.toContain('packages/beta/AGENTS.md');
  });

  it('gives the same report twice', async () => {
    const first = await scan({ repoPath: REPORTED });
    const second = await scan({ repoPath: REPORTED });
    expect(second.issues.map((i) => i.id)).toEqual(first.issues.map((i) => i.id));
  });
});

describe('#440 scopedApart', () => {
  const file = (relPath: string, fileType: InstructionFile['fileType']): InstructionFile =>
    ({
      path: `/repo/${relPath}`,
      relativePath: relPath,
      fileType,
      content: '# Rules\n\nRun the tests.\n',
      sections: [],
      lineCount: 3,
      charCount: 24,
      estimatedTokens: 6,
    }) as InstructionFile;

  const root = file('AGENTS.md', 'agents');
  const alpha = file('packages/alpha/AGENTS.md', 'agents');
  const beta = file('packages/beta/AGENTS.md', 'agents');
  const betaClaude = file('packages/beta/CLAUDE.md', 'claude');
  const betaCursor = file('packages/beta/.cursor/rules/style.mdc', 'cursor');
  const readme = file('packages/alpha/README.md', 'readme');
  const command = file('packages/alpha/.claude/commands/ship.md', 'command');
  const model = buildLoadModel([root, alpha, beta, betaClaude, betaCursor, readme, command]);

  it('is true for files in sibling directories, whichever tool reads them', () => {
    expect(scopedApart(model, alpha, beta)).toBe(true);
    expect(scopedApart(model, beta, alpha)).toBe(true);
    expect(scopedApart(model, alpha, betaClaude)).toBe(true);
    expect(scopedApart(model, alpha, betaCursor)).toBe(true);
    expect(scopedApart(model, 'packages/alpha/AGENTS.md', 'packages/beta/AGENTS.md')).toBe(true);
  });

  it('is false for a directory and one above it, and for one directory', () => {
    expect(scopedApart(model, root, alpha)).toBe(false);
    expect(scopedApart(model, beta, betaClaude)).toBe(false);
    expect(scopedApart(model, beta, betaCursor)).toBe(false);
    expect(scopedApart(model, alpha, alpha)).toBe(false);
  });

  it('is false for files a directory does not scope, and for files the scan did not read', () => {
    expect(scopedApart(model, readme, beta)).toBe(false);
    expect(scopedApart(model, command, beta)).toBe(false);
    expect(scopedApart(model, 'packages/gamma/AGENTS.md', beta)).toBe(false);
  });
});
