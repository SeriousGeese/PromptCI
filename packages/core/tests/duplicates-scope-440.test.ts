/**
 * #440: a similar section in two instruction files written for separate directories is not a
 * duplicate when each copy names its own directory: one template, filled in per directory. A
 * rule pasted into two directories, the same text in both, and a section that names the other
 * file's directory are still reported.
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

const ROOT = '# Monorepo\n\n## Commands\n\n- Install dependencies with `pnpm install`.\n- Run every test with `pnpm test`.\n';

/** Sections only one package has, so the shared section is a small part of each file. */
const OWN: Record<string, [string, string]> = {
  alpha: [
    [
      '## Layout',
      '',
      '- Handlers live in the handlers folder, one file per route, named after the route.',
      '- Storage code is the only code that opens a transaction.',
      '- Anything shared with another package goes through a port, never a deep import.',
    ].join('\n'),
    [
      '## Tests',
      '',
      '- Unit tests sit beside the code they cover and use the in-memory store.',
      '- Contract tests run against the recorded provider responses.',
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

/** The template section, filled in for the directory `dir` (and, optionally, more text). */
const commands = (dir: string, extra = '') =>
  [
    `- Build from the repository root with \`pnpm --filter ./${dir} build\`.`,
    `- Run the unit tests from the repository root with \`pnpm --filter ./${dir} test\`.`,
    `- Run the contract tests with \`pnpm --filter ./${dir} test:contract\` before review.`,
    `- Keep helpers private to \`${dir}\` unless another package already needs them.`,
    ...(extra ? [extra] : []),
  ].join('\n');

const packageFile = (name: 'alpha' | 'beta', section: string) =>
  [`# ${name}`, '', OWN[name]![0], '', '## Commands', '', section, '', OWN[name]![1], ''].join('\n');

const BOTH = ['packages/alpha/AGENTS.md', 'packages/beta/AGENTS.md'];

describe('#440 fixtures', () => {
  it('reports a rule list pasted into two sibling files, though no context loads both', async () => {
    expect(await duplicates(REPORTED)).toEqual([
      { severity: 'warning', files: ['services/billing/AGENTS.md', 'services/invoicing/AGENTS.md'] },
    ]);
  });

  it('does not report a commands section each sibling file fills in with its own directory', async () => {
    expect(await duplicates(CLEAN)).toEqual([]);
  });

  it('near miss: the clean fixture is reported once one directory is inside the other', async () => {
    const dir = repo({}, CLEAN);
    fs.mkdirSync(path.join(dir, 'services/billing/invoicing'));
    fs.renameSync(path.join(dir, 'services/invoicing/AGENTS.md'), path.join(dir, 'services/billing/invoicing/AGENTS.md'));
    expect(await duplicates(dir)).toEqual([
      { severity: 'warning', files: ['services/billing/AGENTS.md', 'services/billing/invoicing/AGENTS.md'] },
    ]);
  });
});

describe('#440 which similar sections between separately scoped files are kept', () => {
  const template = (a: string, b: string) => ({
    'AGENTS.md': ROOT,
    'packages/alpha/AGENTS.md': packageFile('alpha', a),
    'packages/beta/AGENTS.md': packageFile('beta', b),
  });

  it('drops a section each file fills in with its own directory', async () => {
    expect(await duplicates(repo(template(commands('packages/alpha'), commands('packages/beta'))))).toEqual([]);
  });

  it('drops it when the path named is a file inside the directory, or a directory above it the other is not under', async () => {
    const inside = commands('packages/alpha/src');
    const above = commands('apps/web');
    const dir = repo({
      'AGENTS.md': ROOT,
      'packages/alpha/AGENTS.md': packageFile('alpha', inside),
      'apps/web/server/AGENTS.md': packageFile('beta', above),
    });
    expect(await duplicates(dir)).toEqual([]);
  });

  it('keeps a section that names no directory', async () => {
    const dir = repo(template(commands('.'), commands('.').replace('before review', 'before every review')));
    expect(await duplicates(dir)).toEqual([{ severity: 'warning', files: BOTH }]);
  });

  // Since the second round of #440 a section is also left out when the two share no line and no
  // sentence, so the cases below that fill a path into every line carry one line both files have.
  const SHARED = '- Never commit a generated file: change its source and run the generator.';

  it('keeps a section only one of the two files fills in', async () => {
    const dir = repo(template(commands('packages/alpha', SHARED), commands('.', SHARED)));
    expect(await duplicates(dir)).toEqual([{ severity: 'warning', files: BOTH }]);
  });

  it('keeps a section that also names the other file\'s directory', async () => {
    const dir = repo(
      template(
        commands('packages/alpha', '- Make the same change in `packages/beta` when you change a helper.\n' + SHARED),
        commands('packages/beta', '- Make the same change in `packages/alpha` when you change a helper.\n' + SHARED),
      ),
    );
    expect(await duplicates(dir)).toEqual([{ severity: 'warning', files: BOTH }]);
  });

  it('does not take a path relative to the file for the directory', async () => {
    // `../alpha` is where the other file is, seen from here: it is no statement of this file's scope.
    const relative = (other: string) => commands('.', `- The sibling package is at \`../${other}/src\`; read its rules before a shared change.`);
    const dir = repo(template(relative('beta'), relative('alpha')));
    expect(await duplicates(dir)).toEqual([{ severity: 'warning', files: BOTH }]);
  });

  it('does not take a directory both files are under for either one', async () => {
    const shared = commands('packages');
    const dir = repo(template(shared, shared.replace('before review', 'before every review')));
    expect(await duplicates(dir)).toEqual([{ severity: 'warning', files: BOTH }]);
  });

  it('keeps the template between two tools\' files for the same directory', async () => {
    // CLAUDE.md does not import AGENTS.md, so Claude Code reads one and Codex the other.
    const dir = repo({
      'AGENTS.md': ROOT,
      'packages/alpha/AGENTS.md': packageFile('alpha', commands('packages/alpha')),
      'packages/alpha/CLAUDE.md': packageFile('beta', commands('packages/alpha', '- Ask before adding a dependency.')),
    });
    expect(await duplicates(dir)).toEqual([
      { severity: 'warning', files: ['packages/alpha/AGENTS.md', 'packages/alpha/CLAUDE.md'] },
    ]);
  });

  it('keeps a third file\'s copy: only the filled-in pair is left out', async () => {
    // alpha and gamma share the wording with no directory named; beta is filled in for itself.
    const plain = commands('.');
    const dir = repo({
      ...template(plain, commands('packages/beta')),
      'packages/gamma/AGENTS.md': packageFile('beta', plain.replace('before review', 'before every review')).replace('# beta', '# gamma'),
    });
    const found = await duplicates(dir);
    expect(found).toContainEqual({ severity: 'warning', files: ['packages/alpha/AGENTS.md', 'packages/beta/AGENTS.md', 'packages/gamma/AGENTS.md'] });
  });

  it('still reports whole-file copies in sibling directories as mirrors', async () => {
    const whole = (dir: string) =>
      ['# Package', '', '## Commands', '', commands(dir), '', '## Review', '', commands(dir).replace(/pnpm/g, 'npm'), ''].join('\n');
    const dir = repo({
      'AGENTS.md': ROOT,
      'packages/alpha/AGENTS.md': whole('packages/alpha'),
      'packages/beta/AGENTS.md': whole('packages/beta'),
    });
    const report = await scan({ repoPath: dir });
    const found = report.issues.filter((i) => i.category === 'duplicate');
    expect(found.map((i) => i.title)).toEqual(['Possible mirrored instruction files: packages/alpha/AGENTS.md, packages/beta/AGENTS.md']);
  });

  it('gives the same report twice', async () => {
    const first = await scan({ repoPath: CLEAN });
    const second = await scan({ repoPath: CLEAN });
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

  it('gives both directories for files in sibling directories, whichever tool reads them', () => {
    const apart = { dirA: 'packages/alpha', dirB: 'packages/beta' };
    expect(scopedApart(model, alpha, beta)).toEqual(apart);
    expect(scopedApart(model, beta, alpha)).toEqual({ dirA: 'packages/beta', dirB: 'packages/alpha' });
    expect(scopedApart(model, alpha, betaClaude)).toEqual(apart);
    expect(scopedApart(model, alpha, betaCursor)).toEqual(apart);
    expect(scopedApart(model, 'packages/alpha/AGENTS.md', 'packages/beta/AGENTS.md')).toEqual(apart);
  });

  it('is undefined for a directory and one above it, and for one directory', () => {
    expect(scopedApart(model, root, alpha)).toBeUndefined();
    expect(scopedApart(model, beta, betaClaude)).toBeUndefined();
    expect(scopedApart(model, beta, betaCursor)).toBeUndefined();
    expect(scopedApart(model, alpha, alpha)).toBeUndefined();
  });

  it('is undefined for files a directory does not scope, and for files the scan did not read', () => {
    expect(scopedApart(model, readme, beta)).toBeUndefined();
    expect(scopedApart(model, command, beta)).toBeUndefined();
    expect(scopedApart(model, 'packages/gamma/AGENTS.md', beta)).toBeUndefined();
  });
});
