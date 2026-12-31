/**
 * `AGENTS.md` committed as a symlink to another instruction file (`AGENTS.md -> CLAUDE.md`), in the
 * repository root and in a nested directory. Codex reads the file by the link's name, so everything
 * that asks the load model what Codex loads has to say so: the per-agent contexts, the token
 * estimates, the directive inventory, the directive diff, and `context optimize` with its
 * self-check. A link that points out of the scanned directory is never read.
 *
 * Fixtures (real links in git; a one-line stub file on a checkout without link support, which the
 * scan reads as the link it stands for):
 *  - examples/fixture-agents-link: `AGENTS.md -> CLAUDE.md` twice.
 *  - examples/fixture-agents-link-readme: `AGENTS.md -> README.md`.
 *  - examples/fixture-agents-link-outside-clean: `AGENTS.md -> ../fixture-agents-link/CLAUDE.md`.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { scanFiles, scanFilesWithAliases } from '../src/scanner.js';
import { buildRepoContext, loadModelOf } from '../src/repo-context.js';
import { optimizeContext } from '../src/context-optimizer.js';
import { checkDirectivesKept, diffDirectivesForChanges, readDirectiveInventory } from '../src/directive-check.js';
import { calibrateTokens } from '../src/token-calibration.js';
import { fileIdPath } from '../src/finding-id.js';
import type { FileChange } from '../src/fix-engine.js';
import { canSymlink, makeTempRepo, trySymlink, writeFile } from './ai-config-helpers.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const LINKED = path.join(EXAMPLES, 'fixture-agents-link');
const LINKED_README = path.join(EXAMPLES, 'fixture-agents-link-readme');
const OUTSIDE = path.join(EXAMPLES, 'fixture-agents-link-outside-clean');

const ROOT = 'CLAUDE.md';
const NESTED = 'services/api/CLAUDE.md';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const rel = (root: string, abs: string): string => path.relative(root, abs).replace(/\\/g, '/');

describe('AGENTS.md -> CLAUDE.md: what Codex loads', () => {
  it('scans each text once and keeps the link names', async () => {
    const { files, aliases } = await scanFilesWithAliases({ repoPath: LINKED });
    expect(files.map(fileIdPath)).toEqual([ROOT, NESTED]);
    expect(aliases.map((a) => [fileIdPath(a), a.aliasOf, a.fileType])).toEqual([
      ['AGENTS.md', ROOT, 'agents'],
      ['services/api/AGENTS.md', NESTED, 'agents'],
    ]);
  });

  it('gives Codex the linked file in the root and the chain of both in the nested directory', async () => {
    const model = loadModelOf(await buildRepoContext({ repoPath: LINKED, gitHistory: false }));
    expect(model.agents).toEqual(['claude-code', 'codex']);
    const codex = model.contexts.filter((c) => c.agent === 'codex');
    expect(codex.map((c) => [c.cwd, c.files.map(fileIdPath)])).toEqual([
      ['', [ROOT]],
      ['services/api', [ROOT, NESTED]],
    ]);
    // Codex reaches each file by the link's name, as one AGENTS.md of its chain.
    expect(codex[1]!.spans!.map((s) => [s.reason, s.loadedAs])).toEqual([
      ['agents-chain', 'AGENTS.md'],
      ['agents-chain', 'services/api/AGENTS.md'],
    ]);
    // The same text is Claude Code's memory, under its own name.
    const claude = model.contexts.filter((c) => c.agent === 'claude-code');
    expect(claude.map((c) => [c.cwd, c.files.map(fileIdPath)])).toEqual(codex.map((c) => [c.cwd, c.files.map(fileIdPath)]));
    expect(claude[1]!.spans!.map((s) => [s.reason, s.loadedAs])).toEqual([['memory', undefined], ['memory', undefined]]);
  });

  it('counts the linked files in Codex\'s token estimate', async () => {
    const report = await scan({ repoPath: LINKED });
    const lengths = [ROOT, NESTED].map((file) => fs.readFileSync(path.join(LINKED, file), 'utf8').length);
    // Both agents read the same two files. The model rounds characters ÷ 4 for each of Claude
    // Code's files and once for Codex's chain; the agent's factor is applied to that.
    const claude = lengths.reduce((sum, chars) => sum + Math.round(chars / 4), 0);
    const codex = Math.round(lengths.reduce((sum, chars) => sum + chars, 0) / 4);
    expect(report.metrics!.agentContexts).toEqual([
      { agent: 'Claude Code', cwd: 'services/api', fileCount: 2, estimatedTokens: calibrateTokens(claude, 'claude-code') },
      { agent: 'Codex', cwd: 'services/api', fileCount: 2, estimatedTokens: calibrateTokens(codex, 'codex') },
    ]);
    // Each text is one file of the scan, whatever the number of names it has.
    expect(report.metrics!.instructionFileCount).toBe(2);
  });

  it('lists every directive of the root file as always loaded for Codex', async () => {
    const inventory = await readDirectiveInventory({ repoPath: LINKED });
    expect(inventory.agents).toEqual(['claude-code', 'codex']);
    expect(inventory.incomplete).toEqual([]);
    const root = inventory.directives.filter((d) => d.file === ROOT);
    expect(root.length).toBeGreaterThanOrEqual(5);
    for (const d of root) {
      expect(d.reach.map((r) => [r.agent, r.reach])).toEqual([['claude-code', 'always'], ['codex', 'always']]);
    }
    // The nested file loads only in its directory, for both agents alike.
    const nested = inventory.directives.filter((d) => d.file === NESTED);
    expect(nested.length).toBeGreaterThanOrEqual(2);
    for (const d of nested) expect(d.reach[1]!.reach).toBe(d.reach[0]!.reach);
  });

  it('reports a rule removed from the real file as lost for Codex too', async () => {
    const abs = path.join(LINKED, ROOT);
    const original = fs.readFileSync(abs, 'utf8');
    const rule = '- Never commit a file under `dist/`.\n';
    expect(original).toContain(rule);
    const change: FileChange = { filePath: abs, originalContent: original, newContent: original.replace(rule, '') };

    const diff = await diffDirectivesForChanges({ repoPath: LINKED }, [change]);
    expect(diff.agents).toEqual(['claude-code', 'codex']);
    expect(diff.summary.lost).toBe(1);
    const lost = diff.directives.find((d) => d.status === 'lost')!;
    expect(lost.before.text).toBe('Never commit a file under `dist/`.');
    expect(lost.agents).toEqual([
      { agent: 'claude-code', before: 'always', after: 'not_loaded', status: 'lost' },
      { agent: 'codex', before: 'always', after: 'not_loaded', status: 'lost' },
    ]);

    const check = await checkDirectivesKept({ repoPath: LINKED }, [change]);
    expect(check.lost).toHaveLength(1);
    expect(check.lost[0]!.agents.map((a) => a.agent)).toEqual(['claude-code', 'codex']);
  });

  it('context optimize rewrites the real file once, and its self-check passes for both agents', async () => {
    const { files, aliases } = await scanFilesWithAliases({ repoPath: LINKED });
    const { changes, sizes, sections } = await optimizeContext(files, { repoRoot: LINKED, aliases });
    expect(sizes.map((s) => rel(LINKED, s.filePath))).toEqual([ROOT]);
    expect(sections.map((s) => [rel(LINKED, s.filePath), s.heading, s.outcome, s.keptDirectives])).toEqual([
      [ROOT, 'Release process', 'split', 2],
    ]);
    // The link itself is never written to: only the file it names, and the new document.
    expect(changes.map((c) => rel(LINKED, c.filePath)).sort()).toEqual(['CLAUDE.md', 'Docs/release-process.md']);

    const check = await checkDirectivesKept({ repoPath: LINKED }, changes);
    expect(check).toEqual({ lost: [], moved: [], incomplete: [] });
  });
});

describe.skipIf(!canSymlink)('context optimize reads the load model with the link names', () => {
  const section = (heading: string, rule: string): string =>
    [
      `## ${heading}`,
      '',
      rule,
      '',
      ...Array.from({ length: 14 }, (_, i) =>
        `Step ${i + 1} of the ${heading.toLowerCase()} copies one batch of records to the archive and then waits for the nightly check to confirm the count before the next batch starts.\n`),
    ].join('\n');

  it('leaves alone an AGENTS.md that Codex does not read, because a linked AGENTS.override.md stands in for it', async () => {
    const repo = makeTempRepo('promptci-agents-link-');
    tempDirs.push(repo);
    writeFile(repo, 'CLAUDE.md', `# Guide\n\n${section('Archive run', 'Always stop the importer before an archive run.')}`);
    writeFile(repo, 'AGENTS.md', `# Old guide\n\n${section('Restore run', 'Never restore into the live database.')}`);
    expect(trySymlink('CLAUDE.md', path.join(repo, 'AGENTS.override.md'))).toBe(true);

    const { files, aliases } = await scanFilesWithAliases({ repoPath: repo });
    expect(aliases.map((a) => [fileIdPath(a), a.aliasOf])).toEqual([['AGENTS.override.md', 'CLAUDE.md']]);
    // Codex reads AGENTS.override.md in place of the AGENTS.md beside it, and Claude Code reads
    // CLAUDE.md: no agent loads AGENTS.md, so moving text out of it saves no agent anything.
    const model = loadModelOf(await buildRepoContext({ repoPath: repo, gitHistory: false }));
    expect(model.contexts.map((c) => [c.agent, c.files.map(fileIdPath)])).toEqual([
      ['claude-code', ['CLAUDE.md']],
      ['codex', ['CLAUDE.md']],
    ]);

    const linked = await optimizeContext(files, { repoRoot: repo, aliases });
    expect(linked.sizes.map((s) => rel(repo, s.filePath))).toEqual(['CLAUDE.md']);

    // Without the link names the model takes AGENTS.md for Codex's file. `scanFiles` returns no
    // link names, so a caller that has only its result gets this answer.
    const bare = await optimizeContext(await scanFiles({ repoPath: repo }), { repoRoot: repo });
    expect(bare.sizes.map((s) => rel(repo, s.filePath)).sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
  });
});

describe('the same links on a checkout without link support (git index mode 120000)', () => {
  const git = (repo: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  /** A git repository with `files`; each of `links` is a one-line file that the index records as a link. */
  function stubRepo(files: Record<string, string>, links: Record<string, string>): string {
    const repo = makeTempRepo('promptci-agents-link-');
    tempDirs.push(repo);
    git(repo, 'init', '-q');
    git(repo, 'config', 'core.symlinks', 'false');
    for (const [file, content] of Object.entries(files)) {
      writeFile(repo, file, content);
      git(repo, 'add', '--', file);
    }
    for (const [file, target] of Object.entries(links)) {
      writeFile(repo, file, target);
      const blob = git(repo, 'hash-object', '-w', '--', file);
      git(repo, 'update-index', '--add', '--cacheinfo', `120000,${blob},${file}`);
    }
    return repo;
  }

  const read = (file: string): string => fs.readFileSync(path.join(LINKED, file), 'utf8');

  it('gives Codex the file the stub names, in the root and in the nested directory', async () => {
    const repo = stubRepo(
      { [ROOT]: read(ROOT), [NESTED]: read(NESTED) },
      { 'AGENTS.md': 'CLAUDE.md', 'services/api/AGENTS.md': 'CLAUDE.md' },
    );
    const model = loadModelOf(await buildRepoContext({ repoPath: repo, gitHistory: false }));
    expect(model.contexts.filter((c) => c.agent === 'codex').map((c) => [c.cwd, c.files.map(fileIdPath)])).toEqual([
      ['', [ROOT]],
      ['services/api', [ROOT, NESTED]],
    ]);
    const inventory = await readDirectiveInventory({ repoPath: repo });
    expect(inventory.agents).toEqual(['claude-code', 'codex']);
  });

  it('never reads a file outside the repository that a stub names', async () => {
    const outer = makeTempRepo('promptci-agents-link-');
    tempDirs.push(outer);
    writeFile(outer, 'outside.md', '# Outside\n\n- Never read this rule: it is outside the repository.\n');
    const repo = path.join(outer, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'config', 'core.symlinks', 'false');
    writeFile(repo, 'AGENTS.md', '../outside.md');
    const blob = git(repo, 'hash-object', '-w', '--', 'AGENTS.md');
    git(repo, 'update-index', '--add', '--cacheinfo', `120000,${blob},AGENTS.md`);

    const report = await scan({ repoPath: repo });
    expect(JSON.stringify(report)).not.toContain('Never read this rule');
    expect(JSON.stringify(await readDirectiveInventory({ repoPath: repo }))).not.toContain('Never read this rule');
    // The stub stays the 13-character file it is: nothing more is in any agent's context.
    const model = loadModelOf(await buildRepoContext({ repoPath: repo, gitHistory: false }));
    expect(model.contexts.every((c) => c.chars <= '../outside.md'.length)).toBe(true);
  });
});

describe('AGENTS.md -> README.md', () => {
  it('loads the README for Codex and says a link loads it, not an @ import', async () => {
    const report = await scan({ repoPath: LINKED_README });
    expect(report.metrics!.agentContexts!.map((c) => c.agent)).toEqual(['Claude Code', 'Codex']);
    const finding = report.issues.find((i) => i.title === 'README dominates scanned instruction context')!;
    expect(finding).toBeDefined();
    expect(finding.summary).toContain('because `AGENTS.md` is a link to it');
    expect(finding.summary).not.toContain('@ import');
    expect(finding.recommendation).toContain('`AGENTS.md`');
    expect(finding.recommendation).not.toContain('@README.md');
  });

  it('context optimize leaves the README alone, linked or not', async () => {
    const { files, aliases } = await scanFilesWithAliases({ repoPath: LINKED_README });
    expect(aliases.map((a) => [fileIdPath(a), a.aliasOf])).toEqual([['AGENTS.md', 'README.md']]);
    const { changes, sections } = await optimizeContext(files, { repoRoot: LINKED_README, aliases });
    expect(changes).toEqual([]);
    expect(sections).toEqual([]);
  });

  it('keeps the wording of a README that an @ import loads', async () => {
    const repo = makeTempRepo('promptci-agents-link-');
    tempDirs.push(repo);
    writeFile(repo, 'CLAUDE.md', '@README.md\n');
    writeFile(repo, 'README.md', fs.readFileSync(path.join(LINKED_README, 'README.md'), 'utf8'));
    const report = await scan({ repoPath: repo });
    const finding = report.issues.find((i) => i.title === 'README dominates scanned instruction context')!;
    expect(finding.summary).toContain('because an @ import loads it');
    expect(finding.recommendation).toContain('dropping the `@README.md` import');
  });
});

describe('AGENTS.md that links out of the repository (must stay clean)', () => {
  // A sentence of the file the link points at, outside the scanned directory.
  const OUTSIDE_TEXT = 'Never publish from a branch other than';
  // On a checkout without link support the link is a one-line file that holds the target's path.
  // The scan keeps such a file as it is when the target leaves the repository (readUnfoldedStubs),
  // so there the name is a file of 32 characters. The file outside is read in neither case.
  const isLink = fs.lstatSync(path.join(OUTSIDE, 'AGENTS.md')).isSymbolicLink();

  it('points at a file that exists, outside the scanned directory', () => {
    const target = path.resolve(OUTSIDE, '../fixture-agents-link/CLAUDE.md');
    expect(fs.readFileSync(target, 'utf8')).toContain(OUTSIDE_TEXT);
    expect(path.relative(OUTSIDE, target).startsWith('..')).toBe(true);
  });

  it.skipIf(!isLink)('scans no file and no link name for it', async () => {
    const { files, aliases } = await scanFilesWithAliases({ repoPath: OUTSIDE });
    expect(files.map(fileIdPath)).toEqual(['README.md']);
    expect(aliases).toEqual([]);
  });

  it.skipIf(!isLink)('gives no agent a context, and Codex no tokens', async () => {
    const context = await buildRepoContext({ repoPath: OUTSIDE, gitHistory: false });
    const model = loadModelOf(context);
    expect(model.agents).toEqual([]);
    expect(model.fallback).toBe(true);
    expect(model.contexts.flatMap((c) => c.files)).toEqual([]);

    const report = await scan({ repoPath: OUTSIDE });
    expect(report.metrics!.agentContexts).toBeUndefined();
    expect(report.metrics!.estimatedInstructionTokens).toBe(0);
    expect(report.issues.some((i) => i.title === 'README dominates scanned instruction context')).toBe(false);
    // Nothing of the file outside is in the report.
    expect(JSON.stringify(report)).not.toContain(OUTSIDE_TEXT);
  });

  it('reads no directive from the file outside, and context optimize proposes nothing', async () => {
    const inventory = await readDirectiveInventory({ repoPath: OUTSIDE });
    expect(JSON.stringify(inventory)).not.toContain(OUTSIDE_TEXT);
    expect(inventory.directives.map((d) => d.file).filter((f) => f !== 'README.md')).toEqual([]);
    expect(JSON.stringify(await scan({ repoPath: OUTSIDE }))).not.toContain(OUTSIDE_TEXT);

    const { files, aliases } = await scanFilesWithAliases({ repoPath: OUTSIDE });
    const { changes, sections } = await optimizeContext(files, { repoRoot: OUTSIDE, aliases });
    expect(changes).toEqual([]);
    expect(sections).toEqual([]);
  });
});
