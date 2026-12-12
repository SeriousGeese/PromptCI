/**
 * #520: the Copilot instructions check judges the files the scan read, not a second read from
 * disk by path. What that changes, and what it must not:
 *
 *  - a `.instructions.md` name that is a link (or, on a checkout without link support, a link
 *    stub) to a file outside the scan patterns is judged as the text Copilot reads under it;
 *  - a name that is a link to a file the scan already holds is not judged a second time;
 *  - a link stub that dangles or leaves the repository is still not judged;
 *  - an excluded or oversized file is still not judged;
 *  - a file under a directory the scan ignores everywhere (`bin`, `obj`, `Library`, `Temp`) is
 *    no longer judged, as no other check reads it.
 *
 * Stubs are plain files indexed as mode 120000, so the tests need no privilege to create a link.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectCopilotInstructions } from '../src/copilot-instructions-detector.js';
import { buildRepoContext } from '../src/repo-context.js';
import { MAX_FILE_SIZE } from '../src/scanner.js';
import { canSymlink, makeTempRepo, trySymlink, writeFile } from './ai-config-helpers.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A git repository with the given plain files; `links` are written as stubs and indexed as mode 120000. */
function repoWith(files: Record<string, string>, links: Record<string, string> = {}): string {
  const repo = makeTempRepo('promptci-copilot-520-');
  tempDirs.push(repo);
  git(repo, 'init', '-q');
  git(repo, 'config', 'core.symlinks', 'false');
  for (const [rel, content] of Object.entries(files)) {
    writeFile(repo, rel, content);
    git(repo, 'add', '--', rel);
  }
  for (const [rel, target] of Object.entries(links)) {
    writeFile(repo, rel, target);
    const blob = git(repo, 'hash-object', '-w', '--', rel);
    git(repo, 'update-index', '--add', '--cacheinfo', `120000,${blob},${rel}`);
  }
  return repo;
}

const DEAD = ['---', 'applyTo: "src/**/*.py"', '---', 'Use type hints.'].join('\n');
const LINK = '.github/instructions/py.instructions.md';

async function findings(repo: string, policy: { exclude?: string[] } = {}) {
  const issues = detectCopilotInstructions(await buildRepoContext({ repoPath: repo, ...policy }));
  return issues.map((i) => ({
    title: i.title,
    files: i.filePaths.map((f) => path.relative(repo, f).split(path.sep).join('/')),
    recommendation: i.recommendation,
  }));
}

describe('Copilot instructions are judged from the scan (#520)', () => {
  it('judges a link stub to a file outside the scan patterns as the text it links to', async () => {
    const repo = repoWith({ 'docs/rules/py.md': DEAD }, { [LINK]: '../../docs/rules/py.md' });
    const out = await findings(repo);
    expect(out.map((f) => [f.title, f.files])).toEqual([['Copilot instructions applyTo glob matches no files', [LINK]]]);
    // The fix belongs in the file that holds the text, and the finding says which.
    expect(out[0]!.recommendation).toContain('the text lives in `docs/rules/py.md`');
  });

  it.skipIf(!canSymlink)('judges a symlink to a file outside the scan patterns the same way', async () => {
    const repo = makeTempRepo('promptci-copilot-520-');
    tempDirs.push(repo);
    writeFile(repo, 'docs/rules/py.md', DEAD);
    expect(trySymlink('../../docs/rules/py.md', path.join(repo, LINK))).toBe(true);
    const out = await findings(repo);
    expect(out.map((f) => [f.title, f.files])).toEqual([['Copilot instructions applyTo glob matches no files', [LINK]]]);
    expect(out[0]!.recommendation).toContain('the text lives in `docs/rules/py.md`');
  });

  it('judges a text once when a second name is a link stub to a scanned instructions file', async () => {
    const repo = repoWith(
      { '.github/instructions/a.instructions.md': DEAD },
      { '.github/instructions/b.instructions.md': 'a.instructions.md' },
    );
    const out = await findings(repo);
    expect(out.map((f) => f.files)).toEqual([['.github/instructions/a.instructions.md']]);
    expect(out[0]!.recommendation).not.toContain('is a link');
  });

  it('does not judge a dangling link stub: its one line is a path, not instructions', async () => {
    const repo = repoWith({ 'docs/rules/other.md': DEAD }, { [LINK]: '../../docs/rules/missing.md' });
    const context = await buildRepoContext({ repoPath: repo });
    // The scan keeps the stub as a file (the read layer leaves a link it cannot resolve as it was).
    expect(context.files.some((f) => f.relativePath === LINK && f.content === '../../docs/rules/missing.md')).toBe(true);
    expect(detectCopilotInstructions(context)).toEqual([]);
  });

  it('does not judge a link stub whose target leaves the repository', async () => {
    const repo = repoWith({ 'README.md': '# Project\n' }, { [LINK]: '../../../elsewhere/py.md' });
    expect(await findings(repo)).toEqual([]);
  });

  it('leaves a one-line file git tracks as a regular file alone (near miss): it is its own text', async () => {
    const repo = repoWith({ 'docs/rules/py.md': DEAD, [LINK]: '../../docs/rules/py.md' });
    expect((await findings(repo)).map((f) => f.title)).toEqual(['Copilot instructions file is missing frontmatter']);
  });

  it('does not judge an excluded file', async () => {
    const repo = repoWith({ [LINK]: DEAD });
    expect(await findings(repo)).toHaveLength(1);
    expect(await findings(repo, { exclude: ['.github/instructions/**'] })).toEqual([]);
  });

  it('does not judge a file over the scan size cap', async () => {
    const repo = repoWith({ [LINK]: `${DEAD}\n${'x'.repeat(MAX_FILE_SIZE)}` });
    expect(await findings(repo)).toEqual([]);
  });

  it('does not judge a file under a directory the scan ignores everywhere', async () => {
    const repo = repoWith({ '.github/instructions/bin/py.instructions.md': DEAD });
    expect(await findings(repo)).toEqual([]);
  });

  it('still reports a linked prompt file whose frontmatter is not closed, and names where the text lives', async () => {
    const repo = repoWith(
      { 'docs/prompts/ship.md': ['---', 'description: ship', 'Ship it.'].join('\n') },
      { '.github/prompts/ship.prompt.md': '../../docs/prompts/ship.md' },
    );
    const out = await findings(repo);
    expect(out.map((f) => [f.title, f.files])).toEqual([
      ['Copilot prompt file frontmatter is not closed', ['.github/prompts/ship.prompt.md']],
    ]);
    expect(out[0]!.recommendation).toContain('the text lives in `docs/prompts/ship.md`');
  });

  it('gives a file that holds its own text the recommendation it had', async () => {
    const repo = repoWith({ [LINK]: DEAD });
    expect((await findings(repo))[0]!.recommendation).toBe(
      'Update the glob to match real paths, or remove the file if the code it targeted is gone.',
    );
  });
});
