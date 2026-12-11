/**
 * #270, part 2: the remaining detectors that asked "is X in the agent's context?"
 * of every scanned file now ask it of the files one agent loads: custom rules
 * without `files:`, canonical-owner authority and duplication, vague guidance and
 * agent practices on task prompts, the destructive-command check on a command, and
 * the large-table hint on a scoped rule.
 */

import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scan } from '../src/scan.js';
import { UNSCORED_TAG } from '../src/health-score.js';
import { formatFileFindingSuppression } from '../src/suppression.js';
import { agentsVerb } from '../src/load-model.js';
import type { PromptCiIssue } from '../src/types.js';

const roots: string[] = [];
function tmpRepo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-270b-'));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return root;
}
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

const customRules = (rules: unknown[]) => JSON.stringify({ rules }, null, 2);
const custom = (issues: PromptCiIssue[], id: string) => issues.find((i) => i.id === `custom:${id}`);

describe('#270 custom rules without files: are judged per agent', () => {
  const rule = { id: 'license', type: 'absentPattern', pattern: 'SPDX-License-Identifier', message: 'Name the license', severity: 'warning' };
  const section = { id: 'setup', type: 'requiredSection', heading: 'Setup', message: 'Add a Setup section', severity: 'warning' };

  it('reports a pattern only GEMINI.md has as missing for Claude Code', async () => {
    const root = tmpRepo({
      '.promptci/custom-rules.json': customRules([rule]),
      'CLAUDE.md': '# Project\n\nKeep handlers small.\n',
      'GEMINI.md': '# Gemini\n\nSPDX-License-Identifier: MIT\n',
    });
    const issue = custom((await scan({ repoPath: root })).issues, 'license');
    expect(issue?.summary).toMatch(/missing from the instruction files Claude Code loads, though the files Gemini CLI loads have it/);
    expect(issue?.filePaths.map((p) => path.basename(p))).toEqual(['CLAUDE.md']);
  });

  it('reports a section only a command has', async () => {
    const root = tmpRepo({
      '.promptci/custom-rules.json': customRules([section]),
      'CLAUDE.md': '# Project\n\nKeep handlers small.\n',
      '.claude/commands/setup.md': '# Setup\n\nRun pnpm install.\n',
    });
    const issue = custom((await scan({ repoPath: root })).issues, 'setup');
    expect(issue?.summary).toMatch(/only a command, prompt or other file no agent loads on its own has it/);
  });

  it('stays silent when every agent has it, and keeps the old finding when nobody does', async () => {
    const both = tmpRepo({
      '.promptci/custom-rules.json': customRules([rule]),
      'CLAUDE.md': '@AGENTS.md\n',
      'AGENTS.md': '# Agents\n\nSPDX-License-Identifier: MIT\n',
    });
    expect(custom((await scan({ repoPath: both })).issues, 'license')).toBeUndefined();
    const none = tmpRepo({ '.promptci/custom-rules.json': customRules([rule]), 'CLAUDE.md': '# Project\n' });
    expect(custom((await scan({ repoPath: none })).issues, 'license')?.summary).toMatch(/absent from all checked instruction files/);
  });

  it('checks only the named files when the rule has files:', async () => {
    const root = tmpRepo({
      '.promptci/custom-rules.json': customRules([{ ...rule, files: ['GEMINI.md'] }]),
      'CLAUDE.md': '# Project\n',
      'GEMINI.md': '# Gemini\n\nSPDX-License-Identifier: MIT\n',
    });
    expect(custom((await scan({ repoPath: root })).issues, 'license')).toBeUndefined();
  });
});

describe('#270 canonical-owner across tools', () => {
  it('demotes two tools each claiming to be canonical when no agent loads both', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\nThis file is the canonical source of truth for agents.\n',
      'GEMINI.md': '# Gemini\n\nThis file is the canonical source of truth for agents.\n',
    });
    const issue = (await scan({ repoPath: root })).issues.find((i) => i.title.startsWith('Ambiguous authority'));
    expect(issue?.severity).toBe('info');
    expect(issue?.tags).toContain(UNSCORED_TAG);
    expect(issue?.summary).toMatch(/No single agent loads two of them together/);
  });

  it('keeps the warning when no agent file was scanned, since the fallback model cannot show the files apart', async () => {
    const claim = '# Rules\n\nThis file is the canonical source of truth for agents.\n';
    const root = tmpRepo({ 'rules/a.md': claim, 'docs/b.md': claim.replace('Rules', 'Docs') });
    const report = await scan({ repoPath: root, include: ['rules/a.md', 'docs/b.md'] });
    const issue = report.issues.find((i) => i.title.startsWith('Ambiguous authority'));
    expect(issue?.severity).toBe('warning');
    expect(issue?.tags ?? []).not.toContain(UNSCORED_TAG);
  });

  it('keeps the warning when one agent loads both claims', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '@AGENTS.md\n\nThis file is the canonical source of truth for agents.\n',
      'AGENTS.md': '# Agents\n\nThis file is the canonical source of truth for agents.\n',
    });
    const issue = (await scan({ repoPath: root })).issues.find((i) => i.title.startsWith('Ambiguous authority'));
    expect(issue?.severity).toBe('warning');
  });
});

describe('#270 common agent practices are judged per agent', () => {
  const practices =
    '## Working rules\n\nRun pnpm test before you say a change is done.\n' +
    'Report the failure if a check fails.\n' +
    'Ask before guessing at an approach.\nRead the file before editing it.\n' +
    'Make a minimal change.\nPreserve existing behaviour you were not asked to change.\n' +
    'Plan first for multi-file work.\n';

  it('does not let GEMINI.md state the practices for Claude Code', async () => {
    const root = tmpRepo({ 'CLAUDE.md': '# Project\n\nKeep handlers small.\n', 'GEMINI.md': `# Gemini\n\n${practices}` });
    const issue = (await scan({ repoPath: root })).issues.find((i) => i.title === 'Some common agent-practice guidance was not found');
    expect(issue?.summary).toMatch(/No instruction found for 7 of the 7/);
    expect(issue?.summary).toMatch(/verification loop is missing for Claude Code; report failures honestly is missing for Claude Code/);
  });

  it('lists what each agent lacks when their files state different practices', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\nRun pnpm test before you say a change is done.\n',
      'GEMINI.md': '# Gemini\n\nReport the failure if a check fails.\n',
    });
    const issue = (await scan({ repoPath: root })).issues.find((i) => i.title === 'Some common agent-practice guidance was not found');
    expect(issue?.summary).toMatch(/\(verification loop, report failures honestly,/);
    expect(issue?.summary).toMatch(/verification loop is missing for Gemini CLI; report failures honestly is missing for Claude Code\./);
    expect(issue?.evidence[0]).toBe('Searched 2 instruction file(s).');
  });

  it('stays silent when the one agent has every practice', async () => {
    const root = tmpRepo({ 'CLAUDE.md': `# Project\n\n${practices}` });
    const issue = (await scan({ repoPath: root })).issues.find((i) => i.title === 'Some common agent-practice guidance was not found');
    expect(issue).toBeUndefined();
  });
});

describe('#270 wording names agents with the right verb', () => {
  it('uses the plural verb for the persona-file agents label', () => {
    expect(agentsVerb(['claude-code'], 'loads', 'load')).toBe('loads');
    expect(agentsVerb(['persona'], 'loads', 'load')).toBe('load');
    expect(agentsVerb(['claude-code', 'codex'], 'loads', 'load')).toBe('load');
  });
});

describe('#270 suppression annotations and the load model', () => {
  it('keeps a conflict co-loaded when the importing file carries a file-finding suppression', async () => {
    const marker = formatFileFindingSuppression('negative-overload-000000000000', 'Kept on purpose.');
    const root = tmpRepo({
      'CLAUDE.md': `${marker}\n\n@AGENTS.md\n\n## Git\n\nNever push directly to main.\n`,
      'AGENTS.md': '# Agents\n\n## Git\n\nAlways push directly to main.\n',
    });
    const conflicts = (await scan({ repoPath: root })).issues.filter((i) => i.category === 'conflict');
    // #412: a directive conflict is a warning hint at most; drift between files no agent co-loads is info.
    expect(conflicts.some((c) => c.severity === 'warning')).toBe(true);
  });
});

describe('#270 task prompts are not standing rules', () => {
  it('does not judge an output style or a command as vague guidance', async () => {
    const vague = '# Terse\n\n## Style\n\nBe careful and use good judgment where appropriate.\nTry to keep things clean as needed.\n';
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\nRun `pnpm test` before you say a change is done.\n',
      '.claude/output-styles/terse.md': vague,
      '.claude/commands/tidy.md': vague,
    });
    const report = await scan({ repoPath: root });
    const onTaskPrompts = report.issues.filter(
      (i) =>
        (i.category === 'vague_guidance' || /behavioral guidance/i.test(i.title)) &&
        i.filePaths.some((p) => /output-styles|commands/.test(p)),
    );
    expect(onTaskPrompts).toEqual([]);
  });

  it('treats a destructive command in a command file as unscored info', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\nRun `pnpm test` before you say a change is done.\n',
      '.claude/commands/reset.md': '# Reset\n\nRun `rm -rf node_modules dist` and reinstall.\n',
    });
    const issue = (await scan({ repoPath: root })).issues.find((i) => i.title.startsWith('Destructive command'));
    expect(issue).toBeDefined();
    expect(issue!.severity).toBe('info');
    expect(issue!.tags).toContain(UNSCORED_TAG);
  });

  it('keeps the destructive-command warning in an always-loaded file', async () => {
    const root = tmpRepo({ 'CLAUDE.md': '# Project\n\nRun `rm -rf node_modules dist` and reinstall.\n' });
    const issue = (await scan({ repoPath: root })).issues.find((i) => i.title.startsWith('Destructive command'));
    expect(issue?.severity).toBe('warning');
  });
});

describe('#270 large-table hint on a scoped rule', () => {
  it('does not call a scoped rule table always loaded', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => `| key${i} | value ${i} |`).join('\n');
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\nKeep handlers small.\n',
      '.claude/rules/api.md': `---\npaths:\n  - "src/api/**"\n---\n# API\n\n| key | value |\n|---|---|\n${rows}\n`,
    });
    const issue = (await scan({ repoPath: root })).issues.find((i) => i.title === 'Large table in instruction file');
    expect(issue?.summary).toMatch(/Whenever its rule applies/);
  });
});
