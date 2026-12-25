/**
 * #548: Claude Code's budget for its whole skill listing. Past it Claude Code keeps every name
 * and drops descriptions, so a Claude Code context counts at most the budget, for real skills,
 * commands and linked skills alike. The budget is the documented fallback for an unknown context
 * window, 8,000 characters. Gemini CLI documents no budget, so its listing still counts in full.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { calibrateTokens } from '../src/token-calibration.js';
import { buildLoadModel, CLAUDE_SKILL_LISTING_MAX_CHARS, listingChars, SKILL_LISTING_MAX_CHARS } from '../src/load-model.js';
import type { InstructionFile } from '../src/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRIGGER = path.resolve(HERE, '../../../examples/fixture-skill-listing-budget');
const CLEAN = path.resolve(HERE, '../../../examples/fixture-skill-listing-budget-clean');

function file(rel: string, content: string, fileType: InstructionFile['fileType']): InstructionFile {
  return {
    path: rel, relativePath: rel, fileType, content,
    lineCount: content.split('\n').length, charCount: content.length, estimatedTokens: Math.round(content.length / 4),
  };
}
const skill = (chars: number): string => `---\nname: s\ndescription: ${'x'.repeat(chars)}\n---\n\nBody.\n`;
const MEMORY = '# Notes\n\n- Run `pnpm test` before you say a change is done.\n';
const sumChars = (files: readonly InstructionFile[]): number => files.reduce((sum, f) => sum + f.charCount, 0);

async function claudeRoot(root: string) {
  const report = await scan({ repoPath: root });
  const ctx = report.effectiveContext?.agents.find((a) => a.agent === 'claude-code')?.contexts.find((c) => c.cwd === '');
  // The characters ÷ 4 estimates of the context's files, before Claude Code's token factor.
  const fileTokens = (ctx?.files ?? []).reduce((sum, f) => sum + report.filesScanned.find((s) => s.path === path.join(root, f.path))!.estimatedTokens, 0);
  return { ctx, fileTokens };
}
/** #625: the view shows Claude Code's token factor applied to a characters ÷ 4 estimate. */
const shown = (base: number): number => calibrateTokens(base, 'claude-code');

describe('fixture-skill-listing-budget and its clean twin (#548)', () => {
  it('counts a listing over the budget as the budget', async () => {
    // Eight descriptions, 9,869 characters in all (the fixture's README).
    const { ctx, fileTokens } = await claudeRoot(TRIGGER);
    expect(ctx?.listingTokens).toBe(shown(CLAUDE_SKILL_LISTING_MAX_CHARS / 4));
    expect(ctx?.estimatedTokens).toBe(shown(fileTokens + CLAUDE_SKILL_LISTING_MAX_CHARS / 4));
  });

  it('counts a listing under the budget in full', async () => {
    const { ctx } = await claudeRoot(CLEAN);
    // Three of the same descriptions, 3,670 characters in all.
    expect(ctx?.listingTokens).toBe(shown(Math.round(3670 / 4)));
  });
});

describe("Claude Code's whole-listing budget in the load model (#548)", () => {
  const memory = file('CLAUDE.md', MEMORY, 'claude');
  const skills = (n: number, chars: number, dir = '.claude/skills'): InstructionFile[] =>
    Array.from({ length: n }, (_, i) => file(`${dir}/s${i}/SKILL.md`, skill(chars), 'skill'));
  const claude = (listed: InstructionFile[], files: InstructionFile[] = [memory], cwd = '') =>
    buildLoadModel(files, [], { listed }).contexts.find((c) => c.agent === 'claude-code' && c.cwd === cwd)!;

  it('the budget is the documented fallback of 8,000 characters', () => {
    expect(CLAUDE_SKILL_LISTING_MAX_CHARS).toBe(8000);
  });

  it('a listing at the budget is counted in full, one character over is capped', () => {
    expect(claude(skills(8, 1000)).listingChars).toBe(8000);
    expect(claude([...skills(8, 1000), file('.claude/skills/extra/SKILL.md', skill(1), 'skill')]).listingChars).toBe(8000);
    expect(claude(skills(7, 1000)).listingChars).toBe(7000);
  });

  it('caps the context size, in characters and tokens', () => {
    const ctx = claude(skills(40, 1000));
    expect(ctx.listingChars).toBe(CLAUDE_SKILL_LISTING_MAX_CHARS);
    expect(ctx.chars).toBe(sumChars(ctx.files) + CLAUDE_SKILL_LISTING_MAX_CHARS);
    expect(ctx.tokens).toBe(memory.estimatedTokens + CLAUDE_SKILL_LISTING_MAX_CHARS / 4);
  });

  it('applies after the cap per entry', () => {
    const long = skills(5, 5000);
    expect(listingChars(long[0]!)).toBe(SKILL_LISTING_MAX_CHARS);
    expect(claude(long).listingChars).toBe(5 * SKILL_LISTING_MAX_CHARS);
    expect(claude(skills(6, 5000)).listingChars).toBe(CLAUDE_SKILL_LISTING_MAX_CHARS);
  });

  it('counts commands under the same budget', () => {
    const commands = Array.from({ length: 6 }, (_, i) => file(`.claude/commands/c${i}.md`, skill(1000), 'command'));
    expect(claude([...skills(6, 1000), ...commands]).listingChars).toBe(CLAUDE_SKILL_LISTING_MAX_CHARS);
  });

  it('is applied per working directory, to the root and the nested listings together', () => {
    const nestedMemory = file('pkg/CLAUDE.md', MEMORY, 'claude');
    const listed = [...skills(5, 1000), ...skills(5, 1000, 'pkg/.claude/skills')];
    const files = [memory, nestedMemory];
    expect(claude(listed, files).listingChars).toBe(5000);
    expect(claude(listed, files, 'pkg').listingChars).toBe(CLAUDE_SKILL_LISTING_MAX_CHARS);
  });

  it('a linked skill counts under the budget like a real one', () => {
    const real = skills(8, 1000, '.agents/skills');
    const links = real.map((f, i) => ({ ...file(`.claude/skills/l${i}/SKILL.md`, f.content, 'skill'), realRelativePath: f.relativePath }));
    expect(claude([...real, ...links, ...skills(1, 1000)]).listingChars).toBe(CLAUDE_SKILL_LISTING_MAX_CHARS);
  });

  it('leaves Gemini CLI, which documents no budget, counted in full', () => {
    const gemini = file('GEMINI.md', MEMORY, 'gemini');
    const model = buildLoadModel([gemini], [], { listed: skills(12, 1000, '.gemini/skills') });
    expect(model.contexts.find((c) => c.agent === 'gemini-cli')!.listingChars).toBe(12000);
  });
});
