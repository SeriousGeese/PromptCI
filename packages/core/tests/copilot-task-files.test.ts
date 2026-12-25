/**
 * #278: Copilot prompt files (`.github/prompts/**\/*.prompt.md`), chat modes
 * (`.github/chatmodes/*.chatmode.md`) and custom agents
 * (`.github/agents/*.agent.md`) are discovered as on-demand 'command' files.
 *
 * Fixtures: examples/fixture-copilot-task-files (triggers) and
 * examples/fixture-copilot-task-files-clean (must stay clean).
 */
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { calibrateTokens } from '../src/token-calibration.js';
import { isCopilotTaskFile, scanFiles } from '../src/scanner.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

function rel(root: string, p: string): string {
  return path.relative(root, p).split(path.sep).join('/');
}

describe('Copilot task files (#278)', () => {
  const root = path.join(EXAMPLES, 'fixture-copilot-task-files');

  it('discovers prompt, chat mode and agent files as on-demand command files', async () => {
    const types = Object.fromEntries((await scanFiles({ repoPath: root })).map((f) => [rel(root, f.path), f.fileType]));
    expect(types['.github/prompts/release/ship.prompt.md']).toBe('command');
    expect(types['.github/chatmodes/plan.chatmode.md']).toBe('command');
    expect(types['.github/agents/reviewer.agent.md']).toBe('command');
  });

  it('runs the reference and command checks over their bodies', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const about = (p: string) => report.issues.filter((i) => i.filePaths.some((f) => rel(root, f) === p));
    const ship = about('.github/prompts/release/ship.prompt.md');
    expect(ship.some((i) => i.category === 'structure' && /release-checklist\.md/.test(i.title))).toBe(true);
    expect(ship.some((i) => i.category === 'command_validity' && /release:publish/.test(i.title))).toBe(true);
  });

  it('reports a frontmatter block that is never closed, and nothing about nested handoffs', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const config = report.issues.filter((i) => i.category === 'ai_config');
    expect(config.map((i) => [i.title, rel(root, i.filePaths[0]!)])).toEqual([
      ['Copilot chat mode file frontmatter is not closed', '.github/chatmodes/plan.chatmode.md'],
    ]);
  });

  it('keeps them out of the always-loaded token total', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const agents = report.filesScanned.find((f) => rel(root, f.path) === 'AGENTS.md')!;
    // #625: the headline is Claude Code's context, AGENTS.md alone, with Claude Code's token factor.
    expect(report.metrics?.largestContextAgent).toBe('Claude Code');
    expect(report.metrics?.estimatedInstructionTokens).toBe(calibrateTokens(agents.estimatedTokens, 'claude-code'));
  });
});

describe('Copilot task files — clean twin (#278)', () => {
  const root = path.join(EXAMPLES, 'fixture-copilot-task-files-clean');

  it('well-formed prompt, chat mode and agent files produce no findings of their own', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const own = report.issues.filter((i) => i.filePaths.length === 1 && rel(root, i.filePaths[0]!).startsWith('.github/'));
    expect(own).toEqual([]);
  });
});

describe('isCopilotTaskFile (#278)', () => {
  it.each([
    ['/.github/prompts/a.prompt.md', true],
    ['/.github/prompts/team/a.prompt.md', true],
    ['/.github/chatmodes/a.chatmode.md', true],
    ['/.github/agents/a.agent.md', true],
    ['/.github/prompts/a.md', false],
    ['/.github/chatmodes/team/a.chatmode.md', false],
    ['/.github/agents/a.md', false],
    ['/apps/.github/prompts/a.prompt.md', false],
  ])('%s -> %s', (p, expected) => {
    expect(isCopilotTaskFile(p)).toBe(expected);
  });
});
