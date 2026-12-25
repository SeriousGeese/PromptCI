/**
 * #410: link stubs are resolved at the read layer. A committed symlink checked
 * out without link support (Windows, `core.symlinks = false`) is a small file
 * holding its target; every read of instruction text, discovered or not, gets
 * the linked file's text, as a checkout with link support does. Each case is a
 * stub shape found on a real repository so far; stubs are plain files indexed
 * as mode 120000, so the tests run without the privilege to create a link.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { calibrateTokens } from '../src/token-calibration.js';
import { buildRepoContext } from '../src/repo-context.js';
import { RepoTree } from '../src/repo-tree.js';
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
  const repo = makeTempRepo('promptci-read-layer-');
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

const RULES =
  '# Rules\n\nRun `pnpm test` and confirm it passes before you say a change is done.\n' +
  'If a command fails, report the failure; never claim success.\n';

describe('RepoTree.readText reads a link stub as the file it links to', () => {
  it('returns the linked file, while the stub still exists as a file', () => {
    const repo = repoWith({ 'AGENTS.md': RULES }, { 'CLAUDE.md': 'AGENTS.md' });
    const tree = new RepoTree(repo);
    expect(tree.readText('CLAUDE.md')).toEqual({ state: 'found', content: RULES });
    expect(tree.isFile('CLAUDE.md')).toBe(true);
  });

  it('reads a one-line file git tracks as a regular file as itself (near miss)', () => {
    const repo = repoWith({ 'AGENTS.md': RULES, 'CLAUDE.md': 'AGENTS.md' });
    expect(new RepoTree(repo).readText('CLAUDE.md')).toEqual({ state: 'found', content: 'AGENTS.md' });
  });

  it('does not follow a stub out of the repository', () => {
    const repo = repoWith({ 'AGENTS.md': RULES }, { 'CLAUDE.md': '../outside.md' });
    expect(new RepoTree(repo).readText('CLAUDE.md').state).toBe('outside');
  });
});

describe('#379: nested CLAUDE.md stubs (pydantic-ai) are their AGENTS.md', () => {
  it('scans each stub as an alias and reports no guidance gap for its text', async () => {
    const repo = repoWith(
      { 'AGENTS.md': RULES, 'pkg/AGENTS.md': `# Package\n\n${RULES}` },
      { 'CLAUDE.md': 'AGENTS.md', 'pkg/CLAUDE.md': 'AGENTS.md' },
    );
    const report = await scan({ repoPath: repo });
    const claude = report.filesScanned.filter((f) => f.relativePath?.endsWith('CLAUDE.md'));
    expect(claude.map((f) => [f.relativePath, f.aliasOf])).toEqual([
      ['CLAUDE.md', 'AGENTS.md'],
      ['pkg/CLAUDE.md', 'pkg/AGENTS.md'],
    ]);
    expect(report.issues.filter((i) => /^per-file-behavior/.test(i.id))).toEqual([]);
  });
});

describe('#394: the loader check reads a linked CLAUDE.md through its target (fastmcp)', () => {
  it('does not report a nested AGENTS.md the linked root file names', async () => {
    const repo = repoWith(
      { 'AGENTS.md': '# Service\n\nRead `ts/AGENTS.md` before changing anything under `ts/`.\n', 'ts/AGENTS.md': '# TS\n\nBuild with tsc.\n' },
      { 'CLAUDE.md': 'AGENTS.md' },
    );
    const report = await scan({ repoPath: repo });
    expect(report.issues.filter((i) => /^loader-claude-agents-md-not-read-/.test(i.id))).toEqual([]);
  });
});

describe('#403: an import target that is itself a link stub is read through it', () => {
  it('counts the linked file, not the stub, in the importing context', async () => {
    const shared = `# Shared\n\n${'- keep handlers beside their module.\n'.repeat(40)}`;
    const repo = repoWith(
      { 'CLAUDE.md': '# Project\n\n@.ai/rules.txt\n', 'handbook/shared.txt': shared },
      { '.ai/rules.txt': '../handbook/shared.txt' },
    );
    const context = await buildRepoContext({ repoPath: repo });
    const claude = context.loadModel!.contexts.find((c) => c.agent === 'claude-code')!;
    expect(claude.external?.map((f) => [f.relativePath, f.content])).toEqual([['.ai/rules.txt', shared]]);
  });

  it('does not read an import stub that leaves the repository', async () => {
    const repo = repoWith({ 'CLAUDE.md': '# Project\n\n@.ai/rules.txt\n' }, { '.ai/rules.txt': '../../elsewhere.txt' });
    const context = await buildRepoContext({ repoPath: repo });
    expect(context.loadModel!.contexts.find((c) => c.agent === 'claude-code')!.external).toBeUndefined();
  });

  it('sizes the context by the linked file, so the stub\'s few bytes are not what the totals count', async () => {
    const shared = `# Shared\n\n${'- keep handlers beside their module.\n'.repeat(40)}`;
    const main = '# Project\n\n@.ai/rules.txt\n';
    const repo = repoWith({ 'CLAUDE.md': main, 'handbook/shared.txt': shared }, { '.ai/rules.txt': '../handbook/shared.txt' });
    const context = await buildRepoContext({ repoPath: repo });
    const claude = context.loadModel!.contexts.find((c) => c.agent === 'claude-code')!;
    expect(claude.chars).toBe(main.length + shared.length);
    // #625: the headline is that context with Claude Code's token factor.
    expect(context.metrics.estimatedInstructionTokens).toBe(calibrateTokens(claude.tokens, 'claude-code'));
    expect(claude.tokens).toBeGreaterThan(Math.round(shared.length / 4) - 1);
  });

  it('does not read an import stub that is part of a loop of stubs', async () => {
    const repo = repoWith({ 'CLAUDE.md': '# Project\n\n@.ai/a.txt\n' }, { '.ai/a.txt': 'b.txt', '.ai/b.txt': 'a.txt' });
    const context = await buildRepoContext({ repoPath: repo });
    expect(context.loadModel!.contexts.find((c) => c.agent === 'claude-code')!.external).toBeUndefined();
  });

  it('reads a chain of stubs through to the file at its end', async () => {
    const repo = repoWith(
      { 'CLAUDE.md': '# Project\n\n@.ai/a.txt\n', 'handbook/shared.txt': RULES },
      { '.ai/a.txt': 'b.txt', '.ai/b.txt': '../handbook/shared.txt' },
    );
    const context = await buildRepoContext({ repoPath: repo });
    const claude = context.loadModel!.contexts.find((c) => c.agent === 'claude-code')!;
    expect(claude.external?.map((f) => [f.relativePath, f.content])).toEqual([['.ai/a.txt', RULES]]);
  });
});

describe('a stub whose target the scan did not discover reads like the link', () => {
  it('scans the stub under its own name with the linked file\'s text', async () => {
    const repo = repoWith({ 'docs/agents/claude.txt': RULES }, { 'CLAUDE.md': 'docs/agents/claude.txt' });
    const report = await scan({ repoPath: repo });
    const claude = report.filesScanned.find((f) => f.relativePath === 'CLAUDE.md');
    expect(claude?.content).toBe(RULES);
    expect(claude?.aliasOf).toBeUndefined();
  });

  it('leaves a dangling stub as it was rather than drop a file on the index alone', async () => {
    const repo = repoWith({ 'AGENTS.md': RULES }, { 'CLAUDE.md': 'missing.md' });
    const report = await scan({ repoPath: repo });
    expect(report.filesScanned.find((f) => f.relativePath === 'CLAUDE.md')?.content).toBe('missing.md');
  });

  it('gives an alias through a re-read stub the final text (CLAUDE.md -> AGENTS.md -> undiscovered file)', async () => {
    const repo = repoWith({ 'docs/r.txt': RULES }, { 'AGENTS.md': 'docs/r.txt', 'CLAUDE.md': 'AGENTS.md' });
    const context = await buildRepoContext({ repoPath: repo });
    const byRel = new Map([...context.files, ...(context.aliasFiles ?? [])].map((f) => [f.relativePath, f]));
    expect(byRel.get('AGENTS.md')?.content).toBe(RULES);
    expect(byRel.get('CLAUDE.md')?.aliasOf).toBe('AGENTS.md');
    expect(byRel.get('CLAUDE.md')?.content).toBe(RULES);
    // Both names carry the file their text comes from, for relative references (#411).
    expect(byRel.get('AGENTS.md')?.realRelativePath).toBe('docs/r.txt');
    expect(byRel.get('CLAUDE.md')?.realRelativePath).toBe('docs/r.txt');
  });

  it('scans two stubs to one undiscovered file once, the second as an alias, with no duplicate finding', async () => {
    const repo = repoWith({ 'docs/r.txt': RULES }, { 'CLAUDE.md': 'docs/r.txt', 'GEMINI.md': 'docs/r.txt' });
    const report = await scan({ repoPath: repo });
    const byRel = new Map(report.filesScanned.map((f) => [f.relativePath, f]));
    expect(byRel.get('CLAUDE.md')?.aliasOf).toBeUndefined();
    expect(byRel.get('GEMINI.md')?.aliasOf).toBe('CLAUDE.md');
    expect(report.issues.filter((i) => /^duplicate-/.test(i.id))).toEqual([]);
  });

  it('leaves a stub to a directory, and a cycle of stubs, as they were', async () => {
    const dir = repoWith({ 'AGENTS.md': RULES, 'docs/a.txt': 'a\n' }, { 'CLAUDE.md': 'docs' });
    expect((await scan({ repoPath: dir })).filesScanned.find((f) => f.relativePath === 'CLAUDE.md')?.content).toBe('docs');
    const cycle = repoWith({}, { 'CLAUDE.md': 'GEMINI.md', 'GEMINI.md': 'CLAUDE.md' });
    const files = (await scan({ repoPath: cycle })).filesScanned.map((f) => [f.relativePath, f.content]);
    expect(files).toEqual([['CLAUDE.md', 'GEMINI.md'], ['GEMINI.md', 'CLAUDE.md']]);
  });

  it('does not read a binary target through a stub', async () => {
    const repo = repoWith({ 'AGENTS.md': RULES, 'bin/blob.dat': `${'é'.repeat(400)}\u0000tail` }, { 'CLAUDE.md': 'bin/blob.dat' });
    const report = await scan({ repoPath: repo });
    expect(report.filesScanned.find((f) => f.relativePath === 'CLAUDE.md')?.content).toBe('bin/blob.dat');
  });

  it('keeps a one-line CLAUDE.md git tracks as a regular file (near miss)', async () => {
    const repo = repoWith({ 'CLAUDE.md': 'docs/agents/claude.txt', 'docs/agents/claude.txt': RULES });
    const report = await scan({ repoPath: repo });
    expect(report.filesScanned.find((f) => f.relativePath === 'CLAUDE.md')?.content).toBe('docs/agents/claude.txt');
  });
});
