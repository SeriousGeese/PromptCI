/**
 * #410: the per-file behaviour checks judge a tool's file on what its agent
 * reads with it (agentLoadSet), not on the file alone. A rule the agent gets
 * from another file of its load set is not missing; a gap in text another
 * agent holds identically is the repository's, reported by the repository-level
 * practices finding; and a file with no rules of its own whose set has some is
 * settled by its set, with no per-rule gaps of the companion's text.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { HINT_CHECKS } from './hint-opt-in.js';
import type { ScanReport } from '../src/types.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(__dirname, '../../../examples');

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function git(repo: string, ...args: string[]): void {
  execFileSync('git', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A git repository with the given plain files; `links` are written as stubs and indexed as mode 120000. */
function repoWith(files: Record<string, string>, links: Record<string, string> = {}): string {
  const repo = makeTempRepo('promptci-practices-410-');
  tempDirs.push(repo);
  git(repo, 'init', '-q');
  git(repo, 'config', 'core.symlinks', 'false');
  for (const [rel, content] of Object.entries(files)) {
    writeFile(repo, rel, content);
    git(repo, 'add', '--', rel);
  }
  for (const [rel, target] of Object.entries(links)) {
    writeFile(repo, rel, target);
    const blob = execFileSync('git', ['hash-object', '-w', '--', rel], { cwd: repo, encoding: 'utf8' }).trim();
    git(repo, 'update-index', '--add', '--cacheinfo', `120000,${blob},${rel}`);
  }
  return repo;
}

function copyFixture(name: string): string {
  const dir = makeTempRepo(`promptci-${name}-`);
  tempDirs.push(dir);
  fs.cpSync(path.join(EXAMPLES, name), dir, { recursive: true });
  return dir;
}

const perFile = (report: ScanReport) =>
  report.issues.filter((i) => i.id.startsWith('per-file-')).map((i) => [i.id.replace(/-[0-9a-f]{12}$/, ''), i.title]);

/** Verification and honesty, but no code-preservation rule. */
const AGENTS =
  '# Agents\n\nRun `pnpm test` and confirm it passes before you say a change is done.\n' +
  'If a command fails, report the failure; never claim success.\n';
const CONTRIBUTING = '# Contributing\n\nPreserve existing code: only change what the task needs.\n';

describe('#410: a CLAUDE.md that is AGENTS.md is not judged apart from it', () => {
  it('reports no per-file gap for a CLAUDE.md link stub when another file has a rule AGENTS.md lacks (openai-agents-python)', async () => {
    const repo = repoWith({ 'AGENTS.md': AGENTS, 'CONTRIBUTING.md': CONTRIBUTING }, { 'CLAUDE.md': 'AGENTS.md' });
    expect(perFile(await scan({ checks: HINT_CHECKS, repoPath: repo }))).toEqual([]);
  });

  it('reports no per-file gap for a CLAUDE.md copied word for word from AGENTS.md (elysia)', async () => {
    const repo = repoWith({ 'AGENTS.md': AGENTS, 'CLAUDE.md': AGENTS, 'CONTRIBUTING.md': CONTRIBUTING });
    expect(perFile(await scan({ checks: HINT_CHECKS, repoPath: repo }))).toEqual([]);
  });

  it('still reports the gap on a root CLAUDE.md with its own text', async () => {
    const repo = repoWith({ 'AGENTS.md': `${AGENTS}${CONTRIBUTING}`, 'CLAUDE.md': AGENTS });
    expect(perFile(await scan({ checks: HINT_CHECKS, repoPath: repo }))).toEqual([
      ['per-file-behavioral-gap', 'Missing critical guidance "code preservation" in CLAUDE.md'],
    ]);
  });
});

describe('#410: copies between tool files are not shared AGENTS.md text', () => {
  it('still reports a GEMINI.md copied word for word from a CLAUDE.md when only CONTRIBUTING.md has rules', async () => {
    const plain = '# Notes\n\nUse React function components.\n';
    const repo = repoWith({ 'CLAUDE.md': plain, 'GEMINI.md': plain, 'CONTRIBUTING.md': `${AGENTS}${CONTRIBUTING}` });
    const titles = perFile(await scan({ checks: HINT_CHECKS, repoPath: repo })).map(([, title]) => title);
    expect(titles).toEqual(expect.arrayContaining(['No behavioral guidance in CLAUDE.md', 'No behavioral guidance in GEMINI.md']));
  });
});

describe('#410: a file is judged with the files its agent reads with it', () => {
  it('reports a nested CLAUDE.md with no guidance when Claude reads nothing else there (must still report)', async () => {
    const report = await scan({ checks: HINT_CHECKS, repoPath: copyFixture('fixture-per-file-load-set') });
    expect(perFile(report)).toEqual([['per-file-behavior', 'No behavioral guidance in packages/web/CLAUDE.md']]);
    // The fingerprint keeps the 0.4.17 wording, so a baseline written then still matches.
    expect(report.issues.find((i) => i.id.startsWith('per-file-behavior-'))!.fingerprintBasis).toEqual({
      title: 'No behavioral guidance in CLAUDE.md',
      evidence: ['No behavioral patterns found in CLAUDE.md.', 'Some behavioral guidance appears in AGENTS.md.'],
    });
  });

  it('stays clean when the root CLAUDE.md imports AGENTS.md and Copilot reads AGENTS.md (must stay clean)', async () => {
    expect(perFile(await scan({ checks: HINT_CHECKS, repoPath: copyFixture('fixture-per-file-load-set-clean') }))).toEqual([]);
  });

  it('still reports a rule neither copilot-instructions.md nor the AGENTS.md Copilot reads with it states', async () => {
    const repo = repoWith({
      'AGENTS.md': AGENTS,
      '.github/copilot-instructions.md': '# Copilot\n\nRun `pnpm test` before you say a change is done.\n',
      'CONTRIBUTING.md': CONTRIBUTING,
    });
    expect(perFile(await scan({ checks: HINT_CHECKS, repoPath: repo }))).toContainEqual([
      'per-file-behavioral-gap',
      'Missing critical guidance "code preservation" in .github/copilot-instructions.md',
    ]);
  });

  it('reports no rule gap on a Copilot file with no rules of its own: the gap is in the AGENTS.md it reads', async () => {
    const repo = repoWith({
      'AGENTS.md': AGENTS,
      '.github/copilot-instructions.md': '# Copilot\n\nUse React function components.\n',
      'CONTRIBUTING.md': CONTRIBUTING,
    });
    expect(perFile(await scan({ checks: HINT_CHECKS, repoPath: repo }))).toEqual([]);
  });

  it('reports a rule the root CLAUDE.md lacks once, on the root, not again on each nested CLAUDE.md', async () => {
    const repo = repoWith({
      'AGENTS.md': `${AGENTS}${CONTRIBUTING}`,
      'CLAUDE.md': AGENTS,
      'packages/a/CLAUDE.md': '# A\n\nUse React function components.\n',
      'packages/b/CLAUDE.md': '# B\n\nRun `pnpm test` in this package before you say a change is done.\n',
    });
    expect(perFile(await scan({ checks: HINT_CHECKS, repoPath: repo }))).toEqual([
      ['per-file-behavioral-gap', 'Missing critical guidance "code preservation" in CLAUDE.md'],
    ]);
  });
});
