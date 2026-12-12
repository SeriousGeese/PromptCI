import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { commitHookFilesPattern } from '../src/commit-hook-files.js';
import {
  AI_CONFIG_EXACT_FILES,
  AI_CONFIG_MARKDOWN_GLOBS,
  DEFAULT_INSTRUCTION_PATTERNS,
  NESTED_MEMORY_PATTERNS,
  SKILL_GLOBS,
  selectScanPaths,
} from '../src/discovery.js';

/**
 * #470: the commit hook's file filter is derived from the scanner's discovery
 * lists. These tests hold it to what a scan reads, by asking `selectScanPaths`
 * (the path-only model of a scan's reads) about a corpus of paths and requiring
 * the filter to accept every one it picks.
 */

const pattern = commitHookFilesPattern();
const re = new RegExp(pattern);

/** One concrete path a glob matches: `**` as two directories, `*` as a name, the first brace alternative. */
function sampleOf(glob: string): string {
  return glob
    .replace(/\{([^,}]+)[^}]*\}/g, '$1')
    .replace(/\*\*\//g, 'one/two/')
    .replace(/\*\*/g, 'one/two/file.md')
    .replace(/\*/g, 'name');
}

const DISCOVERY_GLOBS = [
  ...DEFAULT_INSTRUCTION_PATTERNS,
  ...NESTED_MEMORY_PATTERNS,
  ...SKILL_GLOBS,
  ...AI_CONFIG_EXACT_FILES,
  ...AI_CONFIG_MARKDOWN_GLOBS,
].filter((g) => !g.startsWith('!'));

/** Paths a scan reads beyond the glob lists: skill bundles, context files, the procedural cases. */
const EXTRA_READ_PATHS = [
  '.roorules-code',
  '.roorules-my_mode-2',
  '.claude/skills/deploy/SKILL.md',
  '.claude/skills/deploy/scripts/run.sh',
  '.claude/skills/deploy/node_modules/left-pad/package.json',
  '.agents/skills/review/SKILL.md',
  '.agents/skills/review/checklist.txt',
  'skills/lint/SKILL.md',
  'skills/lint/tool.py',
  'plugins/acme/skills/ship/SKILL.md',
  'plugins/acme/skills/ship/bin/ship',
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.mcp.json',
  '.promptci/config.json',
  '.promptci/custom-rules.json',
  '.gitignore',
  'packages/app/.gitignore',
  'pnpm-workspace.yaml',
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'Cargo.toml',
  'App.csproj',
  'Makefile',
  'services/api/Makefile',
  'tools/GNUmakefile',
  'tools/sub/makefile',
  'packages/app/package.json',
  'tsconfig.json',
  'jsconfig.json',
  'deno.json',
  'deno.jsonc',
  'packages/app/tsconfig.json',
  'packages/app/deno.jsonc',
  'packages/app/CLAUDE.md',
  'packages/app/CLAUDE.local.md',
  'services/api/AGENTS.md',
  'services/api/AGENTS.override.md',
  'docs/guides/GEMINI.md',
];

const NOT_READ_PATHS = [
  'src/index.ts',
  'packages/app/src/main.rs',
  'docs/guide.md',
  'Docs/architecture.md',
  'packages/app/README.md',
  'CHANGELOG.md',
  'LICENSE',
  '.github/workflows/ci.yml',
  'action.yml',
  'packages/app/App.csproj',
  'packages/app/requirements.txt',
  'pnpm-lock.yaml',
  'package-lock.json',
  'my-package.json',
  'CLAUDE.md.bak',
  'notes/CLAUDE.md.txt',
  '.roorules-',
  'skills/README.md',
  'ai.md',
];

describe('commitHookFilesPattern', () => {
  it('accepts every path a scan reads as an instruction file, agent config or manifest', () => {
    const corpus = [...new Set([...DISCOVERY_GLOBS.map(sampleOf), ...EXTRA_READ_PATHS, ...NOT_READ_PATHS])];
    const picked = selectScanPaths(corpus);
    const read = [
      ...picked.instructionFiles,
      ...picked.skillFiles,
      ...picked.aiConfigFiles,
      ...picked.contextFiles,
    ];
    // The corpus is only a check if the scan model really picks it up.
    expect(read.length).toBeGreaterThan(DISCOVERY_GLOBS.length);
    for (const p of EXTRA_READ_PATHS) expect(read, p).toContain(p);

    expect(read.filter((p) => !re.test(p))).toEqual([]);
  });

  it('accepts a sample of every discovery glob, so a new one cannot be left out', () => {
    expect(DISCOVERY_GLOBS.map(sampleOf).filter((p) => !re.test(p))).toEqual([]);
  });

  it('leaves source, lockfiles, workflows and lookalike names alone', () => {
    expect(NOT_READ_PATHS.filter((p) => re.test(p))).toEqual([]);
    // Nothing a scan reads is in that list either: the two lists do not overlap.
    const picked = selectScanPaths(NOT_READ_PATHS);
    expect([...picked.instructionFiles, ...picked.skillFiles, ...picked.aiConfigFiles, ...picked.contextFiles]).toEqual(
      [],
    );
  });

  it('is anchored, and uses only syntax Python `re` and POSIX ERE share', () => {
    expect(pattern.startsWith('^(')).toBe(true);
    expect(pattern.endsWith(')$')).toBe(true);
    // No lookaround or non-capturing groups, no class escapes, no lazy quantifiers, no braces, no quotes.
    expect(pattern).not.toMatch(/\(\?|\\[dDwWsSbB]|[*+?]\?|[{}'"`\s]/);
    // The only escape is a literal dot.
    expect(pattern.match(/\\./g)!.every((e) => e === '\\.')).toBe(true);
  });

  it('means the same to grep -E as to the JavaScript engine', () => {
    const paths = [...EXTRA_READ_PATHS, ...NOT_READ_PATHS, ...DISCOVERY_GLOBS.map(sampleOf)];
    const grep = spawnSync('grep', ['-E', pattern], { input: paths.join('\n') + '\n', encoding: 'utf8' });
    if (grep.error) return; // no grep on this machine (Windows without Git Bash): nothing to compare with
    expect(grep.stdout.split('\n').filter(Boolean)).toEqual(paths.filter((p) => re.test(p)));
  });

  it('is deterministic', () => {
    expect(commitHookFilesPattern()).toBe(pattern);
  });
});
