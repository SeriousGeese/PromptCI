import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectHooksSettings } from '../src/hooks-settings-detector.js';
import { detectRuleActivation } from '../src/rule-activation-detector.js';
import { UNSCORED_TAG } from '../src/health-score.js';
import type { InstructionFile, PromptCiIssue } from '../src/types.js';
import { canSymlink, ctx, makeTempRepo, trySymlink, writeFile } from './ai-config-helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const example = (name: string): string => path.resolve(here, '../../../examples', name);

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function repo(): string {
  const dir = makeTempRepo('promptci-names-');
  cleanups.push(dir);
  return dir;
}

/** `ai-config-hook-unknown-event-<hash>` -> `hook-unknown-event`. */
const kind = (issue: PromptCiIssue): string => issue.id.replace(/^ai-config-/, '').replace(/-[0-9a-f]{12}$/, '');

async function settings(value: unknown): Promise<PromptCiIssue[]> {
  const dir = repo();
  writeFile(dir, '.claude/settings.json', JSON.stringify(value, null, 2));
  return detectHooksSettings(await ctx(dir));
}
const permission = async (list: string, rule: string): Promise<string[]> =>
  (await settings({ permissions: { [list]: [rule] } })).map(kind);
const hook = async (event: string, group: Record<string, unknown>): Promise<string[]> =>
  (await settings({ hooks: { [event]: [{ hooks: [{ type: 'command', command: 'npm test' }], ...group }] } })).map(kind);

async function rule(frontmatter: string[], files: string[] = ['src/server/routes.ts'], rel = '.claude/rules/api.md'): Promise<PromptCiIssue[]> {
  const dir = repo();
  for (const file of files) writeFile(dir, file, 'x\n');
  writeFile(dir, rel, ['---', ...frontmatter, '---', '', '# API', '', '- Validate every request body.', ''].join('\n'));
  return detectRuleActivation(await ctx(dir));
}

describe('Claude Code permission rules', () => {
  it.each([
    ['allow', 'Bash(npm run test *'],
    ['allow', 'Bash(npm run lint) --fix'],
    ['deny', 'mcp__github__create_issue(repo:acme/api)'],
    ['ask', '(npm test)'],
    ['ask', 'Bash)'],
    ['allow', ''],
    ['allow', '*'],
    ['allow', 'B*'],
    ['allow', 'mcp__*'],
  ])('reports the %s rule %j as one Claude Code may skip', async (list, text) => {
    expect(await permission(list, text)).toEqual(['permission-malformed']);
  });

  it.each([
    ['allow', 'Bash'],
    ['allow', 'Bash(*)'],
    ['allow', 'Edit(./Finance (2024)/**)'],
    ['allow', 'Bash(echo "a)" b)'],
    ['allow', 'mcp__puppeteer__*'],
    ['allow', 'mcp__github'],
    ['deny', '*'],
    ['deny', 'mcp__*'],
    ['deny', 'Agent(model:opus)'],
    ['deny', 'TaskOutput'],
    ['allow', 'Cd(~/code/**)'],
    ['deny', 'some_custom_tool'],
  ])('accepts the %s rule %j', async (list, text) => {
    expect(await permission(list, text)).toEqual([]);
  });

  it('names the tool an unknown one was probably meant to be, on its own line, unscored', async () => {
    const [issue, ...rest] = await settings({ permissions: { allow: ['Bash(npm test)'], deny: ['Shell(rm -rf *)'] } });
    expect(rest).toEqual([]);
    expect(kind(issue!)).toBe('permission-unknown-tool');
    expect(issue!.recommendation).toContain('`Bash`');
    expect(issue!.locations?.[0]?.startLine).toBe(7);
    expect(issue!.tags).toContain(UNSCORED_TAG);
    expect(await permission('allow', 'npm test')).toEqual(['permission-unknown-tool']);
    expect(await permission('allow', 'bash(npm test)')).toEqual(['permission-unknown-tool']);
  });

  it('ignores a settings file whose permissions have another shape', async () => {
    for (const permissions of [null, [], 'x', { allow: 'Bash' }, { allow: [1, null] }]) expect(await settings({ permissions })).toEqual([]);
  });
});

describe('Claude Code hook entries', () => {
  it.each([
    ['PreToolUsage', 'PreToolUse'],
    ['preToolUse', 'PreToolUse'],
    ['post_tool_use', 'PostToolUse'],
    ['SessionStrat', 'SessionStart'],
  ])('reports the unknown event %s and names %s', async (event, meant) => {
    const issues = await settings({ hooks: { [event]: [{ hooks: [{ type: 'command', command: 'npm test' }] }] } });
    expect(issues.map(kind)).toEqual(['hook-unknown-event']);
    expect(issues[0]!.recommendation).toContain(`\`${meant}\``);
  });

  it('reports a handler type that is not documented, or missing', async () => {
    expect(await hook('Stop', { hooks: [{ type: 'shell', command: 'npm test' }] })).toEqual(['hook-unknown-type']);
    expect(await hook('Stop', { hooks: [{ command: 'npm test' }] })).toEqual(['hook-unknown-type']);
    for (const type of ['command', 'http', 'mcp_tool', 'prompt', 'agent']) expect(await hook('Stop', { hooks: [{ type }] })).toEqual([]);
  });

  it('reports a matcher that names no tool, only where the matcher is a tool name and an exact one', async () => {
    expect(await hook('PreToolUse', { matcher: 'Shell' })).toEqual(['hook-unknown-matcher']);
    expect(await hook('PostToolUse', { matcher: 'Edit|write' })).toEqual(['hook-unknown-matcher']);
    for (const matcher of ['Bash', 'Edit|Write', 'Edit, Write', '*', '', 'Shell.*', '^Shell$', 'mcp__memory__.*', 'my_tool']) {
      expect(await hook('PreToolUse', { matcher }), matcher).toEqual([]);
    }
    expect(await hook('SessionStart', { matcher: 'startup' })).toEqual([]);
    expect(await hook('SubagentStop', { matcher: 'reviewer' })).toEqual([]);
  });
});

describe('Claude Code rule files', () => {
  it('reports a rule none of whose patterns match a file, once', async () => {
    const issues = await rule(['paths:', '  - "src/api/**/*.ts"', '  - "lib/**"']);
    expect(issues.map(kind)).toEqual(['claude-rule-dead-glob']);
    expect(issues[0]!.tags).toContain(UNSCORED_TAG);
    expect(issues[0]!.locations?.[0]?.startLine).toBe(2);
    expect((await rule(['paths: "/*.ts"'])).map(kind)).toEqual(['claude-rule-dead-glob']);
  });

  it.each([
    [['paths:', '  - "src/api/**"', '  - "src/server/**"']],
    [['paths: "src/**/*.{ts,tsx}, lib/**"']],
    [['paths: "*.ts"']],
    [['paths: "routes.ts"']],
    [['paths: src/server']],
    [['paths: src/server/']],
    [['paths: ["dist/**"]']],
    [['paths: ["!src/**"]']],
    [['paths: ["<package>/**"]']],
    [['paths:']],
    [['description: API rules']],
  ])('is quiet on %j', async (frontmatter) => {
    expect(await rule(frontmatter)).toEqual([]);
  });

  it('is quiet when the files a pattern is for are ignored by git', async () => {
    const dir = repo();
    writeFile(dir, '.gitignore', 'generated/\n*.log\n');
    writeFile(dir, '.claude/rules/a.md', '---\npaths: "generated/**/*.ts"\n---\n\n# A\n\n- Do not edit.\n');
    writeFile(dir, '.claude/rules/b.md', '---\npaths: "**/*.log"\n---\n\n# B\n\n- Read the tail first.\n');
    expect(detectRuleActivation(await ctx(dir))).toEqual([]);
  });

  it('reads patterns from the directory that holds the .claude folder', async () => {
    const dir = repo();
    writeFile(dir, 'packages/web/src/page.ts', 'x\n');
    const context = await ctx(dir);
    // Discovery does not list a nested rules directory by default; a config `include` can.
    const nested = (paths: string) => detectRuleActivation({
      ...context,
      files: [{
        path: path.join(dir, 'packages/web/.claude/rules/page.md'), relativePath: 'packages/web/.claude/rules/page.md',
        fileType: 'claude', content: `---\npaths: "${paths}"\n---\n\n# Page\n`,
      } as InstructionFile],
    }).map(kind);
    expect(nested('src/*.ts')).toEqual([]);
    expect(nested('packages/web/src/*.ts')).toEqual(['claude-rule-dead-glob']);
  });

  it.each(['../shared/**', './../shared/*.ts', 'src/../../shared/*.ts', '.**/./shared/*.ts', 'src\\\\..\\\\..\\\\shared'])(
    'looks for nothing outside the scan root (%s)', async (pattern) => {
      expect(await rule([`paths: "${pattern}"`])).toEqual([]);
    });

  it('reports an unclosed bracket and still tests the other patterns', async () => {
    expect((await rule(['paths:', '  - "docs/[draft/**"'])).map(kind)).toEqual(['claude-rule-invalid-glob']);
    expect((await rule(['paths:', '  - "src/[server/**"', '  - "src/server/**"'])).map(kind)).toEqual(['claude-rule-invalid-glob']);
    expect(await rule(['paths:', "  - 'src/\\[id/**'"], ['src/[id/page.ts'])).toEqual([]);
    expect(await rule(['paths: "src/[rs]erver/**"'])).toEqual([]);
  });

  it.each(['path', 'globs', 'applyTo', 'Paths'])('reports a rule scoped with `%s` and no `paths`', async (key) => {
    expect((await rule([`${key}: "src/**"`])).map(kind)).toEqual(['claude-rule-unknown-field']);
    expect(await rule([`${key}: "src/**"`, 'paths: "src/**"'])).toEqual([]);
  });

  it('reports a quote that is never closed instead of what the broken value would match', async () => {
    for (const lines of [['paths:', '  - "src/server/**'], ['paths: "src/server/**'], ["paths: ['src/server/**]"]]) {
      expect((await rule(lines)).map(kind), lines.join('\n')).toEqual(['claude-rule-fm-error']);
    }
  });

  it.skipIf(!canSymlink)('leaves a rule that is a link to another tool\'s file alone', async () => {
    const dir = repo();
    writeFile(dir, 'shared/api.md', '---\nglobs: "src/**"\n---\n\n# API\n\n- Validate every request body.\n');
    trySymlink(path.join(dir, 'shared/api.md'), path.join(dir, '.claude/rules/api.md'));
    expect(detectRuleActivation(await ctx(dir))).toEqual([]);
  });
});

describe('fixtures', () => {
  it('fixture-claude-config-names: every broken entry is reported once', async () => {
    const context = await ctx(example('fixture-claude-config-names'));
    expect([...detectHooksSettings(context), ...detectRuleActivation(context)].map(kind).sort()).toEqual([
      'claude-rule-dead-glob', 'claude-rule-fm-error', 'claude-rule-invalid-glob', 'claude-rule-unknown-field',
      'hook-unknown-event', 'hook-unknown-matcher', 'hook-unknown-type',
      'permission-malformed', 'permission-malformed', 'permission-malformed', 'permission-malformed', 'permission-unknown-tool',
    ]);
  });

  it('fixture-claude-config-names-clean: nothing is reported', async () => {
    const context = await ctx(example('fixture-claude-config-names-clean'));
    expect([...detectHooksSettings(context), ...detectRuleActivation(context)]).toEqual([]);
  });
});
