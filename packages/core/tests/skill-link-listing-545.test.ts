/**
 * #545: a skill an agent reaches by a link is counted in that agent's skill listing, under the
 * link's name, also when the link adds no finding (its target is already a judged skill). One
 * text counts once per agent. Only the agents documented to follow a linked skill folder count
 * a link's name: Claude Code and Codex.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { calibrateTokens } from '../src/token-calibration.js';
import type { AgentId } from '../src/load-model.js';
import { buildLoadModel, listingChars } from '../src/load-model.js';
import type { InstructionFile } from '../src/types.js';
import { canSymlink, makeTempRepo, trySymlink, writeFile } from './ai-config-helpers.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRIGGER = path.resolve(HERE, '../../../examples/fixture-skill-link-listing');
const CLEAN = path.resolve(HERE, '../../../examples/fixture-skill-link-listing-clean');

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function repo(): string {
  const dir = makeTempRepo('promptci-listing-545-');
  tempDirs.push(dir);
  return dir;
}

const DESC = 'Cut a release. Use when the maintainer asks to publish a new version of the package.';
const ENTRY = Math.round(DESC.length / 4);
const skill = (description = DESC): string => `---\nname: release\ndescription: ${description}\n---\n\n# Release\n\nTag the version.\n`;
const MEMORY = '# Notes\n\n- Run `pnpm test` before you say a change is done.\n';

/** The links as a checkout without link support holds them: a small file with the target, mode 120000 in the index. */
function stubRepo(files: Record<string, string>, links: Record<string, string>): string {
  const dir = repo();
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('config', 'core.symlinks', 'false');
  for (const [rel, content] of Object.entries(files)) {
    writeFile(dir, rel, content);
    git('add', '--', rel);
  }
  for (const [rel, target] of Object.entries(links)) {
    writeFile(dir, rel, target);
    const blob = git('hash-object', '-w', '--', rel);
    git('update-index', '--add', '--cacheinfo', `120000,${blob},${rel}`);
  }
  return dir;
}

/** The same repository with real links. */
function linkRepo(files: Record<string, string>, links: Record<string, string>): string {
  const dir = repo();
  for (const [rel, content] of Object.entries(files)) writeFile(dir, rel, content);
  for (const [rel, target] of Object.entries(links)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    expect(trySymlink(target, path.join(dir, rel))).toBe(true);
  }
  return dir;
}

const CHECKOUTS: Array<[string, typeof stubRepo, boolean]> = [
  ['link stubs', stubRepo, true],
  ['real links', linkRepo, canSymlink],
];

/**
 * #625: what a report shows for characters ÷ 4 listing tokens keyed `agent cwd`: each agent's token
 * factor applied. The expectations below stay in characters ÷ 4, so a refit does not move them.
 */
const shown = (base: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(base).map(([key, tokens]) => [key, calibrateTokens(tokens, key.split(' ')[0] as AgentId)]));

/** `agent cwd` -> listing tokens, for every context that lists something. */
async function listings(root: string): Promise<Record<string, number>> {
  const report = await scan({ repoPath: root });
  const out: Record<string, number> = {};
  for (const agent of report.effectiveContext?.agents ?? []) {
    for (const ctx of agent.contexts) if (ctx.listingTokens) out[`${agent.agent} ${ctx.cwd || '.'}`] = ctx.listingTokens;
  }
  return out;
}

describe('fixture-skill-link-listing and its clean twin (#545)', () => {
  it.skipIf(!canSymlink)('counts the linked skill in Claude Code\'s listing, and adds no finding', async () => {
    const report = await scan({ repoPath: TRIGGER });
    expect(await listings(TRIGGER)).toEqual(shown({ 'claude-code .': ENTRY }));
    expect(report.issues.filter((i) => i.id.startsWith('ai-config-skill-') || i.id.startsWith('skill-supply-chain-'))).toEqual([]);
  });

  it.skipIf(!canSymlink)('counts two names of one skill once, and no link name for Gemini CLI', async () => {
    expect(await listings(CLEAN)).toEqual(shown({ 'claude-code .': ENTRY }));
  });
});

describe.each(CHECKOUTS)('linked skills in the listing, %s (#545)', (_name, make, runs) => {
  it.skipIf(!runs)('a linked directory to a judged skill counts for Claude Code', async () => {
    const root = make(
      { 'CLAUDE.md': MEMORY, 'AGENTS.md': MEMORY, '.agents/skills/release/SKILL.md': skill() },
      { '.claude/skills/release': '../../.agents/skills/release' },
    );
    expect(await listings(root)).toEqual(shown({ 'claude-code .': ENTRY, 'codex .': ENTRY }));
  });

  it.skipIf(!runs)('a linked SKILL.md to a judged skill counts for Claude Code', async () => {
    const root = make(
      { 'CLAUDE.md': MEMORY, '.agents/skills/release/SKILL.md': skill() },
      { '.claude/skills/release/SKILL.md': '../../../.agents/skills/release/SKILL.md' },
    );
    expect(await listings(root)).toEqual(shown({ 'claude-code .': ENTRY }));
  });

  it.skipIf(!runs)('a link under .agents/skills counts for Codex, not for Gemini CLI', async () => {
    const root = make(
      { 'CLAUDE.md': MEMORY, 'AGENTS.md': MEMORY, 'GEMINI.md': MEMORY, '.claude/skills/release/SKILL.md': skill() },
      { '.agents/skills/release': '../../.claude/skills/release' },
    );
    expect(await listings(root)).toEqual(shown({ 'claude-code .': ENTRY, 'codex .': ENTRY }));
  });

  it.skipIf(!runs)('a linked skills folder lists each skill under it for Codex', async () => {
    const root = make(
      { 'AGENTS.md': MEMORY, 'skills/release/SKILL.md': skill(), 'skills/notes/SKILL.md': skill('Write the release notes.') },
      { '.agents/skills': '../skills' },
    );
    expect(await listings(root)).toEqual(shown({ 'codex .': ENTRY + Math.round('Write the release notes.'.length / 4) }));
  });

  it.skipIf(!runs)('two links to one skill count once', async () => {
    const root = make(
      { 'CLAUDE.md': MEMORY, 'team/release/SKILL.md': skill() },
      { '.claude/skills/release': '../../team/release', '.claude/skills/ship': '../../team/release' },
    );
    expect(await listings(root)).toEqual(shown({ 'claude-code .': ENTRY }));
  });

  it.skipIf(!runs)('a real skill and a link to it count once', async () => {
    const root = make(
      { 'CLAUDE.md': MEMORY, '.claude/skills/release/SKILL.md': skill() },
      { '.claude/skills/ship': 'release' },
    );
    expect(await listings(root)).toEqual(shown({ 'claude-code .': ENTRY }));
  });

  it.skipIf(!runs)('a link to a skill that opts out of model invocation counts nothing', async () => {
    const root = make(
      { 'CLAUDE.md': MEMORY, '.agents/skills/release/SKILL.md': skill().replace('---\n\n', 'disable-model-invocation: true\n---\n\n') },
      { '.claude/skills/release': '../../.agents/skills/release' },
    );
    expect(await listings(root)).toEqual({});
  });

  it.skipIf(!runs)('an excluded link counts nothing', async () => {
    const root = make(
      { 'CLAUDE.md': MEMORY, '.agents/skills/release/SKILL.md': skill() },
      { '.claude/skills/release': '../../.agents/skills/release' },
    );
    const report = await scan({ repoPath: root, exclude: ['.claude/skills/**'] });
    expect(report.effectiveContext?.agents.flatMap((a) => a.contexts).some((c) => c.listingTokens)).toBe(false);
  });
});

describe('buildLoadModel: listed entries that are link names (#545)', () => {
  const file = (relativePath: string, content: string, extra: Partial<InstructionFile> = {}): InstructionFile => ({
    path: `/r/${relativePath}`, relativePath, fileType: 'skill', content, sections: [],
    lineCount: content.split('\n').length, charCount: content.length, estimatedTokens: Math.round(content.length / 4), ...extra,
  });
  const memory = file('CLAUDE.md', MEMORY, { fileType: 'claude' });
  const gemini = file('GEMINI.md', MEMORY, { fileType: 'gemini' });
  const listedOf = (files: InstructionFile[], listed: InstructionFile[]): Record<string, number> =>
    Object.fromEntries(buildLoadModel(files, [], { listed }).contexts.filter((c) => c.listingChars).map((c) => [c.agent ?? '', c.listingChars!]));

  it('counts one text once per agent, and each real file on its own', () => {
    const real = file('.claude/skills/release/SKILL.md', skill());
    const other = file('.claude/skills/notes/SKILL.md', skill());
    const link = file('.claude/skills/ship/SKILL.md', skill(), { realRelativePath: '.claude/skills/release/SKILL.md' });
    expect(listedOf([memory], [real, link])).toEqual({ 'claude-code': listingChars(real) });
    expect(listedOf([memory], [real, other])).toEqual({ 'claude-code': 2 * listingChars(real) });
  });

  it('leaves a link name out of Gemini CLI\'s listing', () => {
    const link = file('.gemini/skills/release/SKILL.md', skill(), { realRelativePath: '.claude/skills/release/SKILL.md' });
    const real = file('.gemini/skills/notes/SKILL.md', skill());
    expect(listedOf([gemini], [link])).toEqual({});
    expect(listedOf([gemini], [real])).toEqual({ 'gemini-cli': DESC.length });
  });
});
