/**
 * #410: the loader findings ask the load model whether a file is a link (isLinkedName) instead
 * of reading `aliasOf` themselves. A link stub read as its target (#421) is a link too, so a
 * migration offers no move of it: moving the stub would move the link, not the text.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { isLinkedName, textSource } from '../src/load-model.js';
import type { InstructionFile } from '../src/types.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A git repository with the given plain files; `links` are written as stubs and indexed as mode 120000. */
function repoWith(files: Record<string, string>, links: Record<string, string> = {}): string {
  const repo = makeTempRepo('promptci-loader-links-');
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

const RULES = '# Rules\n\nRun `pnpm test` before you say a change is done.\n';

const file = (extra: Partial<InstructionFile>): InstructionFile => ({
  path: '/r/CLAUDE.md',
  relativePath: 'CLAUDE.md',
  fileType: 'claude',
  content: '',
  sections: [],
  lineCount: 0,
  charCount: 0,
  estimatedTokens: 0,
  ...extra,
});

describe('link provenance from the load model (#410)', () => {
  it('names the file whose text a link carries, and its own path otherwise', () => {
    expect(textSource(file({}))).toBe('CLAUDE.md');
    expect(isLinkedName(file({}))).toBe(false);
    expect(textSource(file({ aliasOf: 'AGENTS.md' }))).toBe('AGENTS.md');
    expect(textSource(file({ realRelativePath: 'docs/rules.md' }))).toBe('docs/rules.md');
    expect(isLinkedName(file({ realRelativePath: 'docs/rules.md' }))).toBe(true);
  });

  it('offers no move of a .cursorrules that is a link stub to an undiscovered file', async () => {
    const repo = repoWith({ 'docs/cursor-rules.txt': RULES, 'package.json': '{"name":"x"}' }, { '.cursorrules': 'docs/cursor-rules.txt' });
    const [finding] = (await scan({ repoPath: repo })).issues.filter((i) => i.id.startsWith('migrate-cursorrules-to-mdc'));
    expect(finding).toBeDefined();
    expect(finding!.fileMigrations ?? []).toEqual([]);
  });

  it('offers no rename of a .cursor/rules .md rule that is a link stub', async () => {
    const repo = repoWith(
      { 'docs/style.txt': RULES, 'package.json': '{"name":"x"}', '.cursor/rules/plain.md': RULES },
      { '.cursor/rules/style.md': '../../docs/style.txt' },
    );
    const findings = (await scan({ repoPath: repo })).issues.filter((i) => i.id.startsWith('loader-cursor-md-rule-ignored'));
    expect(findings.map((f) => [f.locations[0]?.filePath.replace(/\\/g, '/').split('/').pop(), (f.fileMigrations ?? []).length])).toEqual([
      ['plain.md', 1],
      ['style.md', 0],
    ]);
  });

  it('still offers the move of a plain .cursorrules (near miss)', async () => {
    const repo = repoWith({ '.cursorrules': RULES, 'package.json': '{"name":"x"}' });
    const [finding] = (await scan({ repoPath: repo })).issues.filter((i) => i.id.startsWith('migrate-cursorrules-to-mdc'));
    expect(finding!.fileMigrations?.map((m) => m.op)).toEqual(['move']);
  });
});
