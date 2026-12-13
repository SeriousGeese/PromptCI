import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { detectSubagents } from '../src/subagents-detector.js';
import { buildRepoContext } from '../src/repo-context.js';
import type { RepoContext } from '../src/repo-context.js';
import { makeTempRepo, trySymlink, writeFile } from './ai-config-helpers.js';

/** The context a scan builds: the detector judges the scanned agent files (#520). */
function ctx(repoPath: string, policy: { include?: string[]; exclude?: string[] } = {}): Promise<RepoContext> {
  return buildRepoContext({ repoPath, ...policy });
}

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function repo(): string {
  const dir = makeTempRepo();
  cleanups.push(dir);
  return dir;
}

function agent(name: string, front: string[], body: string): string {
  return ['---', ...front, '---', body].join('\n');
}

describe('detectSubagents', () => {
  it('is silent with no agents', async () => {
    expect(detectSubagents(await ctx(repo()))).toEqual([]);
  });

  it('accepts a well-formed agent', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/reviewer.md',
      agent('reviewer', ['name: reviewer', 'description: Reviews diffs for bugs', 'model: opus', 'tools: Read, Grep, Bash'],
        'You are a careful code reviewer. Do the review thoroughly and report findings.'));
    expect(detectSubagents(await ctx(dir))).toEqual([]);
  });

  it('flags missing name/description', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/x.md', agent('x', ['foo: bar'], 'body body body body body'));
    const issues = detectSubagents(await ctx(dir));
    expect(issues.some((i) => i.title.includes('missing `name`'))).toBe(true);
    expect(issues.some((i) => i.title.includes('missing `description`'))).toBe(true);
  });

  it('flags an unrecognized model but accepts claude-* ids', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/a.md',
      agent('a', ['name: a', 'description: does a thing', 'model: gpt-5'], 'body text here for the agent'));
    writeFile(dir, '.claude/agents/b.md',
      agent('b', ['name: b', 'description: does b thing', 'model: claude-opus-4-8'], 'different body text for agent b'));
    const issues = detectSubagents(await ctx(dir));
    const model = issues.filter((i) => i.title.includes('unrecognized model'));
    expect(model.length).toBe(1);
    expect(model[0]!.evidence.join(' ')).toContain('gpt-5');
  });

  it('flags unknown tool names at info severity but accepts mcp__ tools', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/a.md',
      agent('a', ['name: a', 'description: does a thing', 'tools: Read, Bananas, mcp__foo__bar'], 'body text here for the agent'));
    const issues = detectSubagents(await ctx(dir));
    const t = issues.find((i) => i.title.includes('tools that may not exist'));
    expect(t).toBeDefined();
    expect(t!.severity).toBe('info');
    // The "Unrecognized:" line lists only the offending tools — mcp__ tools pass.
    const unrecognized = t!.evidence.find((e) => e.startsWith('Unrecognized:'))!;
    expect(unrecognized).toContain('Bananas');
    expect(unrecognized).not.toContain('mcp__foo__bar');
  });

  it('flags two agents with near-identical system prompts', async () => {
    const dir = repo();
    const sharedBody = [
      'You are a specialized agent.',
      'Always read files before editing them.',
      'Report your findings clearly and concisely.',
      'Never fabricate results.',
      'Prefer small, focused changes.',
      'Ask before doing anything destructive.',
    ].join('\n');
    writeFile(dir, '.claude/agents/one.md', agent('one', ['name: one', 'description: agent one'], sharedBody));
    writeFile(dir, '.claude/agents/two.md', agent('two', ['name: two', 'description: agent two'], sharedBody));
    const issues = detectSubagents(await ctx(dir));
    const dup = issues.find((i) => i.title.includes('near-identical system prompts'));
    expect(dup).toBeDefined();
    expect(dup!.filePaths.length).toBe(2);
  });

  it('does not flag distinct agents as duplicates', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/one.md',
      agent('one', ['name: one', 'description: agent one'], 'Completely unique instructions about databases and migrations only.'));
    writeFile(dir, '.claude/agents/two.md',
      agent('two', ['name: two', 'description: agent two'], 'Totally different guidance about frontend styling and accessibility work.'));
    const issues = detectSubagents(await ctx(dir));
    expect(issues.some((i) => i.title.includes('near-identical'))).toBe(false);
  });

  it('accepts every model value the subagents docs list, --model values, [1m] suffixes and provider ids', async () => {
    const dir = repo();
    const models = [
      'sonnet', 'opus', 'haiku', 'fable', 'inherit', 'Fable', 'claude-opus-5-5', 'default', 'opusplan',
      'opus[1m]', 'claude-sonnet-5[1m]', 'us.anthropic.claude-sonnet-4-5-v1:0', 'anthropic.claude-3-haiku',
      'arn:aws:bedrock:us-east-1:123456789012:inference-profile/x', 'claude-sonnet-4@20250514',
    ];
    models.forEach((model, n) => {
      writeFile(dir, `.claude/agents/m${n}.md`,
        agent('m', [`name: m${n}`, 'description: does a thing', `model: '${model}'`], `unique body for ${model}`));
    });
    expect(detectSubagents(await ctx(dir)).filter((i) => i.title.includes('unrecognized model'))).toEqual([]);
  });

  it('reports a value that is still unknown at info severity', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/g.md', agent('g', ['name: g', 'description: does a thing', 'model: gpt-5[1m]'], 'unique body'));
    const flagged = detectSubagents(await ctx(dir)).filter((i) => i.title.includes('unrecognized model'));
    expect(flagged.length).toBe(1);
    expect(flagged[0]!.severity).toBe('info');
  });

  it('accepts current, parenthesised and legacy tool names', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/a.md',
      agent('a', [
        'name: a',
        'description: does a thing',
        'tools: Agent(worker, researcher), Task(reviewer), Skill, LSP, PowerShell, Monitor, ToolSearch, TaskStop, SendMessage, Bash(git *), LS, MultiEdit, mcp__github__*, *',
      ], 'body text here for the agent'));
    expect(detectSubagents(await ctx(dir)).filter((i) => i.title.includes('tools that may not exist'))).toEqual([]);
  });

  it('still flags a name that is not a tool even when parenthesised', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/a.md',
      agent('a', ['name: a', 'description: does a thing', 'tools: Read, Bananas(x)'], 'body text here for the agent'));
    const t = detectSubagents(await ctx(dir)).find((i) => i.title.includes('tools that may not exist'));
    expect(t?.evidence.join(' ')).toContain('Bananas(x)');
  });

  it('does not report documented nested maps (hooks, mcpServers, experimental)', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/a.md', [
      '---',
      'name: a',
      'description: does a thing',
      'hooks:',
      '  PreToolUse:',
      '    - matcher: "Bash"',
      '      hooks:',
      '        - type: command',
      '          command: "./scripts/validate.sh"',
      'mcpServers:',
      '  - slack',
      '  - playwright:',
      '      type: stdio',
      '      command: npx',
      'experimental:',
      '  cacheTtl: 1h',
      '---',
      'body text here for the agent',
    ].join('\n'));
    expect(detectSubagents(await ctx(dir))).toEqual([]);
  });

  it('still reports a duplicate frontmatter key', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/a.md', agent('a', ['name: a', 'name: b', 'description: does a thing'], 'body text here for the agent'));
    expect(detectSubagents(await ctx(dir)).some((i) => i.title.includes('structural problem') || i.summary.includes('Duplicate'))).toBe(true);
  });
});

/** #520: the check judges the agent files the scan read, not a listing of its own. */
describe('detectSubagents judges the scanned agent files (#520)', () => {
  const GOOD = agent('reviewer', ['name: reviewer', 'description: Reviews diffs for bugs'], 'You review diffs and report what you find.');
  const NO_NAME = agent('x', ['description: Reviews diffs for bugs'], 'You review diffs and report what you find.');
  const titles = (issues: Array<{ title: string }>) => issues.map((i) => i.title);
  const rel = (dir: string, issues: Array<{ filePaths: string[] }>) =>
    issues.flatMap((i) => i.filePaths).map((p) => path.relative(dir, p).split(path.sep).join('/'));

  function git(dir: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }
  /** Writes `rel` as the small file a checkout without link support leaves, indexed as mode 120000. */
  function linkStub(dir: string, relPath: string, target: string): void {
    writeFile(dir, relPath, target);
    const blob = git(dir, 'hash-object', '-w', '--', relPath);
    git(dir, 'update-index', '--add', '--cacheinfo', `120000,${blob},${relPath}`);
  }
  function gitRepo(): string {
    const dir = repo();
    git(dir, 'init', '-q');
    git(dir, 'config', 'core.symlinks', 'false');
    return dir;
  }

  it('keeps the same finding id for a plain agent file', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/x.md', NO_NAME);
    const issues = detectSubagents(await ctx(dir));
    // sha1('.claude/agents/x.md'), first 12 hex digits: the id the by-path read produced.
    expect(issues.map((i) => i.id)).toEqual(['ai-config-agent-missing-name-2253f2bb7733']);
    expect(issues[0]!.filePaths).toEqual([path.resolve(dir, '.claude/agents/x.md')]);
  });

  it('judges a link stub as the file it links to, under the link\'s name', async () => {
    const dir = gitRepo();
    writeFile(dir, 'shared/agents/reviewer.md', NO_NAME);
    linkStub(dir, '.claude/agents/reviewer.md', '../../shared/agents/reviewer.md');
    const issues = detectSubagents(await ctx(dir));
    // The stub's own text (a path) has no frontmatter; the linked definition has one, without `name`.
    expect(titles(issues)).toEqual(['Subagent frontmatter is missing `name`']);
    expect(rel(dir, issues)).toEqual(['.claude/agents/reviewer.md']);
  });

  it('judges a symlinked agent file as the file it links to', async () => {
    const dir = repo();
    writeFile(dir, 'shared/agents/reviewer.md', NO_NAME);
    if (!trySymlink('../../shared/agents/reviewer.md', path.join(dir, '.claude/agents/reviewer.md'))) return;
    const issues = detectSubagents(await ctx(dir));
    expect(titles(issues)).toEqual(['Subagent frontmatter is missing `name`']);
    expect(rel(dir, issues)).toEqual(['.claude/agents/reviewer.md']);
  });

  it('judges a second name for an agent file once, and never as a copy of itself', async () => {
    const dir = gitRepo();
    const body = Array.from({ length: 8 }, (_, i) => `Instruction number ${i} for the reviewing agent.`).join('\n');
    writeFile(dir, '.claude/agents/one.md', agent('one', ['description: agent one'], body));
    linkStub(dir, '.claude/agents/two.md', 'one.md');
    const issues = detectSubagents(await ctx(dir));
    expect(titles(issues)).toEqual(['Subagent frontmatter is missing `name`']);
    expect(rel(dir, issues)).toEqual(['.claude/agents/one.md']);
  });

  it('judges no excluded or oversized agent file', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/x.md', NO_NAME);
    writeFile(dir, '.claude/agents/huge.md', NO_NAME + '\n' + 'x'.repeat(1024 * 1024 + 1));
    expect(rel(dir, detectSubagents(await ctx(dir)))).toEqual(['.claude/agents/x.md']);
    expect(detectSubagents(await ctx(dir, { exclude: ['.claude/agents/**'] }))).toEqual([]);
  });

  it('judges no file under a directory the scan ignores', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/bin/x.md', NO_NAME);
    writeFile(dir, '.claude/agents/team/x.md', NO_NAME);
    expect(rel(dir, detectSubagents(await ctx(dir)))).toEqual(['.claude/agents/team/x.md']);
  });

  it('judges a package\'s own agents when `include` brings them into the scan, and Markdown only', async () => {
    const dir = repo();
    writeFile(dir, '.claude/agents/reviewer.md', GOOD);
    writeFile(dir, 'packages/api/.claude/agents/x.md', NO_NAME);
    writeFile(dir, 'packages/api/.claude/agents/notes.txt', 'not an agent definition');
    expect(detectSubagents(await ctx(dir))).toEqual([]);
    const issues = detectSubagents(await ctx(dir, { include: ['**/.claude/agents/*'] }));
    expect(rel(dir, issues)).toEqual(['packages/api/.claude/agents/x.md']);
  });
});
