import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectSubagents } from '../src/subagents-detector.js';
import { detectSkills } from '../src/skills-detector.js';
import { detectHooksSettings } from '../src/hooks-settings-detector.js';
import { detectMcpConfig } from '../src/mcp-config-detector.js';
import type { PromptCiIssue } from '../src/types.js';
import { buildRepoContext } from '../src/repo-context.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '../../..');
const CLEAN = path.join(REPO_ROOT, 'examples/fixture-ai-config-vendor-docs');
const HINTS = path.join(REPO_ROOT, 'examples/fixture-ai-config-vendor-docs-hints');

/** The context a scan builds, so each check judges the files the scan read (#520). Writes nothing. */
async function all(root: string): Promise<PromptCiIssue[]> {
  const c = await buildRepoContext({ repoPath: root });
  return [...detectSubagents(c), ...detectSkills(c), ...detectHooksSettings(c), ...detectMcpConfig(c)];
}

describe('ai-config vendor-docs fixtures (issues #176, #177, #191-#196)', () => {
  it('stays clean on configuration the Claude Code docs describe as valid', async () => {
    // fable model, Agent(...)/Task(...)/Skill/LSP/... tools, nested hooks/mcpServers/experimental/metadata,
    // an unknown skill key, an exec-form hook with a braced placeholder, and typed http MCP entries.
    expect((await all(CLEAN)).map((i) => `${i.id} ${i.title}`)).toEqual([]);
  });

  it('still reports what remains a finding or a hint', async () => {
    const titles = (await all(HINTS)).map((i) => i.title).sort();
    expect(titles).toEqual([
      'MCP server has a url but no type',
      'MCP server has neither a command nor a url',
      'Exec-form hook uses an unbraced $CLAUDE_PROJECT_DIR',
      'Hook uses an unquoted $CLAUDE_PROJECT_DIR path',
      'Skill `description` is too short to trigger reliably',
      'Skill `name` does not match its directory',
      'Skill is missing YAML frontmatter',
      'Subagent grants tools that may not exist',
      'Subagent references an unrecognized model',
    ].sort());
  });

  it('reports the skill hints at info severity and unscored', async () => {
    const skills = (await all(HINTS)).filter((i) => i.id.startsWith('ai-config-skill-'));
    expect(skills.length).toBe(3);
    for (const issue of skills) {
      expect(issue.severity).toBe('info');
      expect(issue.tags).toContain('unscored');
    }
  });
});
