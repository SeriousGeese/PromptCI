/**
 * Finding text from the 2026-12-02 scan-page review: which file a per-agent finding is
 * about, titles of findings that suggest no change, and the no-change tag.
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { detectAgentPractices } from '../src/agent-practices.js';
import { NO_CHANGE_TAG, UNSCORED_TAG } from '../src/health-score.js';
import { scan } from '../src/scan.js';
import type { InstructionFile, PromptCiIssue } from '../src/types.js';

function repoFile(relativePath: string, fileType: InstructionFile['fileType'], content: string): InstructionFile {
  return {
    path: `/repo/${relativePath}`,
    relativePath,
    fileType,
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

const AGENTS = repoFile(
  'AGENTS.md',
  'agents',
  'Before saying done, run pnpm test. Report failures honestly. Read a file before editing it. Keep diffs focused and minimal.',
);

describe('per-agent findings name the file they are about', () => {
  it('a slash-command file under .claude/commands/ gets no per-agent finding', () => {
    const command = repoFile('.claude/commands/sentry-triage.md', 'claude', 'Triage the newest Sentry issue and summarise it.');
    const issues = detectAgentPractices([AGENTS, command]);
    // The repository-level practices finding lists every scanned file; no per-file finding names it.
    expect(issues.filter((i) => i.id.startsWith('per-file-') && i.filePaths.includes(command.path))).toEqual([]);
  });

  it('a nested CLAUDE.md is named by its path, not as the root CLAUDE.md', () => {
    const nested = repoFile('apps/web/CLAUDE.md', 'claude', 'Use the shared button component.');
    const [issue] = detectAgentPractices([AGENTS, nested]).filter((i) => i.id.startsWith('per-file-behavior-'));
    expect(issue!.title).toBe('No behavioral guidance in apps/web/CLAUDE.md');
    expect(issue!.summary).toMatch(/^apps\/web\/CLAUDE\.md contains none of the behavioral rules/);
  });

  it('the root CLAUDE.md keeps its usual name', () => {
    const root = repoFile('CLAUDE.md', 'claude', 'Use the shared button component.');
    const [issue] = detectAgentPractices([AGENTS, root]).filter((i) => i.id.startsWith('per-file-behavior-'));
    expect(issue!.title).toBe('No behavioral guidance in CLAUDE.md');
  });
});

describe('per-file guidance gaps', () => {
  const copilot = repoFile('.github/copilot-instructions.md', 'copilot', 'Before saying done, run pnpm test.');
  const issues = detectAgentPractices([AGENTS, copilot]).filter((i) => i.id.startsWith('per-file-behavioral-gap-'));

  it('quotes the practice once (no doubled quotes)', () => {
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) {
      expect(issue.title).not.toContain('""');
      expect(issue.summary).not.toContain('""');
    }
  });

  it('titles a finding that suggests no change as such, and tags it', () => {
    const honesty = issues.find((i) => i.title.includes('report failures honestly'))!;
    expect(honesty.title).toBe('No change suggested: "report failures honestly" is not in .github/copilot-instructions.md');
    expect(honesty.recommendation).toMatch(/^No change suggested:/);
    expect(honesty.tags).toEqual([UNSCORED_TAG, NO_CHANGE_TAG]);
    expect(honesty.fixRecipe).toBeUndefined();
  });

  it('states the eval method once, as a link, not in every finding', () => {
    for (const issue of issues) {
      expect(`${issue.summary} ${issue.recommendation}`).not.toContain('Claude Code 2.1.327');
    }
  });
});

describe(`the "${NO_CHANGE_TAG}" tag`, () => {
  const examplesRoot = path.resolve(__dirname, '../../../examples');
  const fixtures = fs
    .readdirSync(examplesRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(examplesRoot, e.name))
    .sort();

  it('marks exactly the findings whose recommendation is that no change is needed, and none of them offers a fix', async () => {
    const all: PromptCiIssue[] = [];
    for (const repoPath of fixtures) all.push(...(await scan({ repoPath })).issues);
    const tagged = all.filter((i) => i.tags?.includes(NO_CHANGE_TAG));
    expect(tagged.length).toBeGreaterThan(0);
    for (const issue of tagged) {
      expect(issue.fixRecipe, issue.id).toBeUndefined();
      expect(issue.fixEdits, issue.id).toBeUndefined();
      expect(issue.autoApplySafe, issue.id).toBeUndefined();
      // Appended, never first: report.ts reads tags[0] for the supply-chain tag.
      expect(issue.tags![0], issue.id).not.toBe(NO_CHANGE_TAG);
    }
    for (const issue of all.filter((i) => /^No (change|action) (suggested|needed)/.test(i.recommendation))) {
      expect(issue.tags, issue.id).toContain(NO_CHANGE_TAG);
    }
    // Scans every fixture in turn: well past the 5 s default on a loaded runner.
  }, 30_000);
});
