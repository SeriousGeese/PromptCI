/**
 * Finding text from the 2026-12-02 scan-page review: which file a per-agent finding is
 * about, titles of findings that suggest no change, and the no-change tag.
 */

import { beforeAll, describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { detectAgentPractices } from '../src/agent-practices.js';
import { NO_CHANGE_TAG, UNSCORED_TAG } from '../src/health-score.js';
import { scan } from '../src/scan.js';
import { generateMarkdownReport } from '../src/report.js';
import type { InstructionFile, PromptCiIssue, ScanReport } from '../src/types.js';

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

  it('a slash-command file is never cited as the file that has the guidance', () => {
    const claude = repoFile('CLAUDE.md', 'claude', 'Use the shared button component.');
    const release = repoFile('.claude/commands/release.md', 'claude', 'Before saying done, run pnpm test. Report failures honestly.');
    const issues = detectAgentPractices([claude, release]).filter((i) => i.id.startsWith('per-file-'));
    // The only file with guidance is a slash command, so no per-file finding has a source.
    expect(issues).toEqual([]);
    // With a real rules file present, that file is cited, not the command.
    const withAgents = detectAgentPractices([release, claude, AGENTS]).filter((i) => i.id.startsWith('per-file-'));
    expect(withAgents.length).toBeGreaterThan(0);
    for (const issue of withAgents) {
      expect(`${issue.summary} ${issue.evidence.join(' ')}`).not.toContain('release.md');
      expect(issue.filePaths).not.toContain(release.path);
    }
  });

  it('a nested CLAUDE.md is named by its path, not as the root CLAUDE.md', () => {
    const nested = repoFile('apps/web/CLAUDE.md', 'claude', 'Use the shared button component.');
    const [issue] = detectAgentPractices([AGENTS, nested]).filter((i) => i.id.startsWith('per-file-behavior-'));
    expect(issue!.title).toBe('No behavioral guidance in apps/web/CLAUDE.md');
    expect(issue!.summary).toMatch(/^apps\/web\/CLAUDE\.md contains none of the behavioral rules/);
    expect(issue!.evidence).toEqual([
      'No behavioral patterns found in apps/web/CLAUDE.md.',
      'Some behavioral guidance appears in AGENTS.md.',
    ]);
  });

  it('the root CLAUDE.md keeps its usual name', () => {
    const root = repoFile('CLAUDE.md', 'claude', 'Use the shared button component.');
    const [issue] = detectAgentPractices([AGENTS, root]).filter((i) => i.id.startsWith('per-file-behavior-'));
    expect(issue!.title).toBe('No behavioral guidance in CLAUDE.md');
  });
});

describe('per-file guidance gaps', () => {
  const copilot = repoFile('.github/copilot-instructions.md', 'copilot', 'Before saying done, run pnpm test.');
  // #410: the rules sit in a file Copilot does not read (it reads AGENTS.md), so its own set lacks them.
  const cursor = repoFile('.cursorrules', 'cursor', AGENTS.content);
  const issues = detectAgentPractices([cursor, copilot]).filter((i) => i.id.startsWith('per-file-behavioral-gap-'));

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

describe('every fixture', () => {
  const examplesRoot = path.resolve(__dirname, '../../../examples');
  const fixtures = fs
    .readdirSync(examplesRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(examplesRoot, e.name))
    .sort();
  const reports: ScanReport[] = [];
  // Scans every fixture in turn: well past the 5 s default on a loaded runner.
  beforeAll(async () => {
    for (const repoPath of fixtures) reports.push(await scan({ repoPath }));
  }, 60_000);

  it(`tags with "${NO_CHANGE_TAG}" exactly the findings whose recommendation is that no change is needed, and none of them offers a fix`, () => {
    const all: PromptCiIssue[] = reports.flatMap((r) => r.issues);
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
  });

  it('prints under "Suggested text to add" only text to paste: no shell command, no instruction to the reader', () => {
    // A shell command (a line that starts with one, a redirect), or a sentence telling the
    // reader what to edit. Rules addressed to the agent ("Read a file before editing it.") are
    // the text to paste and are allowed.
    const command = /^\s*(?:\$\s*)?(?:echo|git|npm|pnpm|yarn|npx|rm|mv|cp|cat|sed|printf)\s|>>\s*\S/m;
    const readerInstruction =
      /^(?:Remove|Delete|Replace|Update|Modify|Extract|Edit|Rename|Re-point|Rewrite|Move|Refine|Review|Consider|Keep the|Add (?:a|an|the)\b)/m;
    const blocks: string[] = [];
    for (const report of reports) {
      const md = generateMarkdownReport(report);
      for (const match of md.matchAll(/\*\*Suggested text to add:\*\*\n```markdown\n([\s\S]*?)\n```/g)) blocks.push(match[1]!);
    }
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block, block).not.toMatch(command);
      expect(block, block).not.toMatch(readerInstruction);
    }
  });
});
