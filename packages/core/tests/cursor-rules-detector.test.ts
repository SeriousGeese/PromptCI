import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { detectCursorRules } from '../src/cursor-rules-detector.js';
import { buildRepoContext } from '../src/repo-context.js';
import { scan } from '../src/scan.js';
import { MAX_FILE_SIZE } from '../src/scanner.js';
import type { RepoContext } from '../src/repo-context.js';
import { makeTempRepo, writeFile, trySymlink, canSymlink } from './ai-config-helpers.js';

/** The context a scan builds: the detector judges the rule files the scan read (#520). */
function ctx(repoRoot: string, policy: { include?: string[]; exclude?: string[] } = {}): Promise<RepoContext> {
  return buildRepoContext({ repoPath: repoRoot, ...policy });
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

describe('detectCursorRules', () => {
  it('is silent with no rules', async () => {
    expect(detectCursorRules(await ctx(repo()))).toEqual([]);
  });

  it('accepts a rule whose glob matches files', async () => {
    const dir = repo();
    writeFile(dir, 'src/index.ts', 'export {};');
    writeFile(dir, '.cursor/rules/ts.mdc',
      ['---', 'description: TypeScript conventions', 'globs: src/**/*.ts', 'alwaysApply: false', '---', 'Use strict mode.'].join('\n'));
    expect(detectCursorRules(await ctx(dir))).toEqual([]);
  });

  it('flags a glob that matches zero files', async () => {
    const dir = repo();
    writeFile(dir, '.cursor/rules/py.mdc',
      ['---', 'description: Python rules', 'globs: src/**/*.py', '---', 'body'].join('\n'));
    const issues = detectCursorRules(await ctx(dir));
    const dead = issues.find((i) => i.title.includes('glob matches no files'));
    expect(dead).toBeDefined();
    expect(dead!.evidence.join(' ')).toContain('src/**/*.py');
  });

  it('flags a slashless glob that only matches nested files (root-level only per Cursor docs)', async () => {
    const dir = repo();
    writeFile(dir, 'src/nested/app.tsx', 'export {};');
    writeFile(dir, '.cursor/rules/tsx.mdc',
      ['---', 'description: TSX rules', 'globs: *.tsx', '---', 'body'].join('\n'));
    const issues = detectCursorRules(await ctx(dir));
    expect(issues.some((i) => i.title.includes('glob matches no files'))).toBe(true);
  });

  it('accepts a slashless glob that matches a root-level file, and **/ for any depth', async () => {
    const dir = repo();
    writeFile(dir, 'root.tsx', 'export {};');
    writeFile(dir, 'src/nested/app.ts', 'export {};');
    writeFile(dir, '.cursor/rules/a.mdc', ['---', 'description: a', 'globs: *.tsx', '---', 'b'].join('\n'));
    writeFile(dir, '.cursor/rules/b.mdc', ['---', 'description: b', 'globs: **/*.ts', '---', 'b'].join('\n'));
    expect(detectCursorRules(await ctx(dir))).toEqual([]);
  });

  it('does not flag a valid brace-expansion glob in an inline sequence', async () => {
    const dir = repo();
    writeFile(dir, 'src/a.ts', 'export {};');
    writeFile(dir, '.cursor/rules/tsx.mdc',
      ['---', 'description: TS rules', 'globs: ["**/*.{ts,tsx}"]', '---', 'body'].join('\n'));
    const issues = detectCursorRules(await ctx(dir));
    expect(issues.some((i) => i.title.includes('glob matches no files'))).toBe(false);
  });

  it('flags missing frontmatter', async () => {
    const dir = repo();
    writeFile(dir, '.cursor/rules/x.mdc', 'just a body');
    const issues = detectCursorRules(await ctx(dir));
    expect(issues.some((i) => i.title.includes('missing frontmatter'))).toBe(true);
  });

  it('flags an unterminated frontmatter block', async () => {
    const dir = repo();
    writeFile(dir, '.cursor/rules/x.mdc', ['---', 'description: x', 'body with no close'].join('\n'));
    const issues = detectCursorRules(await ctx(dir));
    expect(issues.some((i) => i.title.includes('not closed'))).toBe(true);
  });

  it('reports a rule with no trigger as manual-only info, not as never activating', async () => {
    const dir = repo();
    writeFile(dir, '.cursor/rules/x.mdc', ['---', 'foo: bar', '---', 'body'].join('\n'));
    const issues = detectCursorRules(await ctx(dir));
    const manual = issues.find((i) => i.title.includes('manual-only'));
    expect(manual).toBeDefined();
    expect(manual!.severity).toBe('info');
    expect(manual!.summary).toContain('@-mention');
  });

  it('does not flag a glob targeting a source directory named build/', async () => {
    const dir = repo();
    writeFile(dir, 'build/rules.py', 'x = 1');
    writeFile(dir, '.cursor/rules/bazel.mdc',
      ['---', 'description: Build rules', 'globs: build/**/*.py', '---', 'body'].join('\n'));
    const issues = detectCursorRules(await ctx(dir));
    expect(issues.some((i) => i.title.includes('glob matches no files'))).toBe(false);
  });

  it('handles an unquoted brace-expansion glob without shredding it', async () => {
    const dir = repo();
    writeFile(dir, 'app.tsx', 'export {};');
    writeFile(dir, '.cursor/rules/ts.mdc',
      ['---', 'description: TS rules', 'globs: *.{ts,tsx}', '---', 'body'].join('\n'));
    const issues = detectCursorRules(await ctx(dir));
    expect(issues.some((i) => i.title.includes('glob matches no files'))).toBe(false);
  });

  it('does not run the glob check for alwaysApply rules', async () => {
    const dir = repo();
    writeFile(dir, '.cursor/rules/always.mdc',
      ['---', 'description: global', 'alwaysApply: true', '---', 'body'].join('\n'));
    expect(detectCursorRules(await ctx(dir))).toEqual([]);
  });
});

describe('detectCursorRules judges the rule files the scan read (#520)', () => {
  const DEAD = ['---', 'description: Python rules', 'globs: src/**/*.py', '---', 'body'].join('\n');
  const git = (dir: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  /** A git repository with `files`; `links` are written as link stubs and indexed as mode 120000. */
  function gitRepo(files: Record<string, string>, links: Record<string, string> = {}): string {
    const dir = repo();
    git(dir, 'init', '-q');
    git(dir, 'config', 'core.symlinks', 'false');
    for (const [rel, content] of Object.entries(files)) {
      writeFile(dir, rel, content);
      git(dir, 'add', '--', rel);
    }
    for (const [rel, target] of Object.entries(links)) {
      writeFile(dir, rel, target);
      const blob = git(dir, 'hash-object', '-w', '--', rel);
      git(dir, 'update-index', '--add', '--cacheinfo', `120000,${blob},${rel}`);
    }
    return dir;
  }
  const paths = (dir: string, issues: Array<{ filePaths: string[] }>): string[] =>
    issues.flatMap((i) => i.filePaths.map((p) => path.relative(dir, p).replace(/\\/g, '/')));

  it('reports in scanner paths with ids that hash the repository-relative path', async () => {
    const a = repo();
    const b = repo();
    for (const dir of [a, b]) writeFile(dir, '.cursor/rules/py.mdc', DEAD);
    const [inA, inB] = [detectCursorRules(await ctx(a)), detectCursorRules(await ctx(b))];
    expect(inA.map((i) => i.id)).toEqual(inB.map((i) => i.id));
    expect(inA).toHaveLength(1);
    expect(inA[0]!.filePaths).toEqual([path.resolve(a, '.cursor/rules/py.mdc')]);
    expect(inA[0]!.locations[0]).toMatchObject({ filePath: path.resolve(a, '.cursor/rules/py.mdc'), startLine: 3 });
  });

  it('does not judge an excluded rule', async () => {
    const dir = repo();
    writeFile(dir, '.cursor/rules/py.mdc', DEAD);
    writeFile(dir, '.cursor/rules/legacy/old.mdc', DEAD);
    expect(paths(dir, detectCursorRules(await ctx(dir, { exclude: ['.cursor/rules/legacy/**'] })))).toEqual(['.cursor/rules/py.mdc']);
  });

  it('does not judge a rule over the scan size cap', async () => {
    const dir = repo();
    writeFile(dir, '.cursor/rules/huge.mdc', 'x'.repeat(MAX_FILE_SIZE + 1));
    writeFile(dir, '.cursor/rules/small.mdc', 'just a body');
    expect(paths(dir, detectCursorRules(await ctx(dir)))).toEqual(['.cursor/rules/small.mdc']);
  });

  it('does not judge a rule in a directory the scan ignores (changed in #520)', async () => {
    const dir = repo();
    writeFile(dir, '.cursor/rules/obj/generated.mdc', 'just a body');
    writeFile(dir, '.cursor/rules/x.mdc', 'just a body');
    expect(paths(dir, detectCursorRules(await ctx(dir)))).toEqual(['.cursor/rules/x.mdc']);
  });

  it('judges only .mdc files under the root .cursor/rules', async () => {
    const dir = repo();
    writeFile(dir, '.cursor/rules/notes.md', 'just a body');
    writeFile(dir, '.roo/rules/x.mdc', 'just a body');
    writeFile(dir, 'packages/a/.cursor/rules/x.mdc', 'just a body');
    expect(detectCursorRules(await ctx(dir))).toEqual([]);
  });

  it('judges a link stub on the rule it links to, under its own name (changed in #520)', async () => {
    const dir = gitRepo({ 'shared/python.mdc': DEAD }, { '.cursor/rules/python.mdc': '../../shared/python.mdc' });
    const issues = detectCursorRules(await ctx(dir));
    expect(issues.map((i) => i.title)).toEqual(['Cursor rule glob matches no files']);
    expect(paths(dir, issues)).toEqual(['.cursor/rules/python.mdc']);
    // The stub's own text (a path, no frontmatter) is never what gets judged.
    expect(issues.some((i) => i.title.includes('missing frontmatter'))).toBe(false);
  });

  it('judges a one-line rule git tracks as a regular file as itself (near miss)', async () => {
    const dir = gitRepo({ 'shared/python.mdc': DEAD, '.cursor/rules/python.mdc': '../../shared/python.mdc' });
    expect(detectCursorRules(await ctx(dir)).map((i) => i.title)).toEqual(['Cursor rule is missing frontmatter']);
  });

  it('judges a stub to another scanned rule file under the Cursor name, once', async () => {
    // `.roo/rules/**/*.mdc` is scanned too, so the stub folds into an alias of it.
    const dir = gitRepo(
      { '.roo/rules/python.mdc': DEAD },
      { '.cursor/rules/python.mdc': '../../.roo/rules/python.mdc', '.cursor/rules/python-again.mdc': '../../.roo/rules/python.mdc' },
    );
    const issues = detectCursorRules(await ctx(dir));
    expect(paths(dir, issues)).toEqual(['.cursor/rules/python-again.mdc']);
    // A whole scan reports it once too, and the same way twice.
    const cursorFindings = async () => (await scan({ repoPath: dir })).issues.filter((i) => i.id.startsWith('ai-config-cursor-'));
    const reported = await cursorFindings();
    expect(reported.map((i) => i.id)).toEqual(issues.map((i) => i.id));
    expect(await cursorFindings()).toEqual(reported);
  });

  it('judges a rule and a stub to it once, on the rule', async () => {
    const dir = gitRepo({ '.cursor/rules/python.mdc': DEAD }, { '.cursor/rules/py.mdc': 'python.mdc' });
    expect(paths(dir, detectCursorRules(await ctx(dir)))).toEqual(['.cursor/rules/python.mdc']);
  });

  it.runIf(canSymlink)('judges a symlinked rule exactly as its link stub', async () => {
    const dir = repo();
    writeFile(dir, 'shared/python.mdc', DEAD);
    expect(trySymlink('../../shared/python.mdc', path.join(dir, '.cursor/rules/python.mdc'))).toBe(true);
    const stub = gitRepo({ 'shared/python.mdc': DEAD }, { '.cursor/rules/python.mdc': '../../shared/python.mdc' });
    const [linked, stubbed] = [detectCursorRules(await ctx(dir)), detectCursorRules(await ctx(stub))];
    expect(paths(dir, linked)).toEqual(['.cursor/rules/python.mdc']);
    expect(linked.map((i) => i.id)).toEqual(stubbed.map((i) => i.id));
  });
});
