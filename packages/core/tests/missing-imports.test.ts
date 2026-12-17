/**
 * #609: an `@` import in CLAUDE.md or GEMINI.md whose target does not exist is
 * reported by default (`missing-import-<hash>`), separately from the opt-in
 * `dead-ref` check, and once when `dead-ref` is on as well.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scan } from '../src/scan.js';
import { buildRepoContext } from '../src/repo-context.js';
import { detectMissingImports } from '../src/missing-imports.js';
import { blankCodeSpans, importMentions, liveImportLines } from '../src/mirror-import.js';
import { RepoTree } from '../src/repo-tree.js';
import { findRule } from '../src/rule-registry.js';
import type { PromptCiIssue } from '../src/types.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

/** Directories whose listing fails with EACCES, as an unreadable directory would. */
const unreadableDirs = new Set<string>();
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const readdirSync = ((...args: Parameters<typeof actual.readdirSync>) => {
    if (typeof args[0] === 'string' && unreadableDirs.has(path.resolve(args[0]))) {
      throw Object.assign(new Error(`EACCES: permission denied, scandir '${args[0]}'`), { code: 'EACCES' });
    }
    return actual.readdirSync(...args);
  }) as typeof actual.readdirSync;
  const wrapped = { ...actual, readdirSync };
  return { ...wrapped, default: wrapped };
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => path.resolve(__dirname, '../../../examples', name);

const tempDirs: string[] = [];
afterEach(() => {
  unreadableDirs.clear();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function repoWith(files: Record<string, string>): string {
  const repo = makeTempRepo('promptci-missing-import-');
  tempDirs.push(repo);
  for (const [rel, content] of Object.entries(files)) writeFile(repo, rel, content);
  return repo;
}

const isMissingImport = (i: PromptCiIssue) => i.id.startsWith('missing-import-');

async function missingImports(repo: string, checks = {}): Promise<PromptCiIssue[]> {
  return (await scan({ repoPath: repo, checks })).issues.filter(isMissingImport);
}

/** `file:line -> target` for each finding, repository-relative. */
function where(repo: string, issues: PromptCiIssue[]): string[] {
  return issues
    .map((i) => {
      const loc = i.locations![0]!;
      const target = i.evidence.find((e) => e.startsWith('Resolved from'))!.split(': ').pop();
      return `${path.relative(repo, loc.filePath).split(path.sep).join('/')}:${loc.startLine} -> ${target}`;
    })
    .sort();
}

describe('importMentions: what each tool reads as an import', () => {
  const targets = (text: string, tool: 'claude-code' | 'gemini-cli' = 'claude-code') =>
    importMentions(text, tool).map((m) => m.readings[0]);

  it('Claude Code: on a line of its own, inline in a sentence and in a list item', () => {
    expect(targets('@docs/a.md\n\nSee @docs/b.md for the rules.\n- git workflow @docs/c.md\n')).toEqual(['docs/a.md', 'docs/b.md', 'docs/c.md']);
  });

  it('a path ends at the first space; a backslash before a space escapes it', () => {
    expect(targets('Load @Design\\ Docs/api.md now')).toEqual(['Design Docs/api.md']);
    expect(targets('Load @Design Docs/api.md now')).toEqual(['Design']);
  });

  it('punctuation after a path gives a second reading, not a different path', () => {
    expect(importMentions('Read @docs/a.md.', 'claude-code')[0]!.readings).toEqual(['docs/a.md', 'docs/a.md.']);
    expect(importMentions('Read @docs/a.md.)', 'claude-code')[0]!.readings).toEqual(['docs/a.md', 'docs/a.md.)']);
  });

  it('skips code spans, fences, HTML comments, indented code and a line with an unclosed code span', () => {
    const text = [
      'Write `@docs/a.md` to mention it.',
      '```',
      '@docs/b.md',
      '```',
      '<!-- @docs/c.md -->',
      '    @docs/d.md',
      'An unclosed ` span @docs/e.md',
      'After a span `x` @docs/f.md is read.',
    ].join('\n');
    expect(targets(text)).toEqual(['docs/f.md']);
  });

  it('reads no `@` after other text, no quoted path, no second `@` and no backslash path', () => {
    expect(targets('mail dev@example.com (@docs/a.md) **@docs/b.md** @"docs/c.md" @a@b.md @docs\\d.md')).toEqual([]);
  });

  it('Gemini CLI: lines of imports only, several to a line, never inside a sentence', () => {
    expect(targets('@./a.md\n@./b.md @./c.md\nSee @./d.md here.\n', 'gemini-cli')).toEqual(['./a.md', './b.md', './c.md']);
  });

  it('leaves what liveImportLines returns to its other callers unchanged', () => {
    const text = '@AGENTS.md\nSee @docs/b.md here.\n- @docs/c.md\n';
    expect(liveImportLines(text)).toEqual([{ line: 1, target: 'AGENTS.md' }]);
  });

  it('blankCodeSpans keeps the length and closes a run only with one of the same length', () => {
    expect(blankCodeSpans('a `b` c')).toBe('a     c');
    expect(blankCodeSpans('a ``b ` c`` d')).toBe('a           d');
    expect(blankCodeSpans('a ``b` c')).toBeUndefined();
  });
});

describe('fixtures', () => {
  it('fixture-missing-import: own line, inline, Gemini line, and a missing import inside an imported file', async () => {
    const repo = fixture('fixture-missing-import');
    const issues = await missingImports(repo);
    expect(where(repo, issues)).toEqual([
      'CLAUDE.md:5 -> docs/missing-rules.md',
      'CLAUDE.md:7 -> docs/style-guide.md',
      'GEMINI.md:3 -> docs/gemini-rules.md',
      'docs/api.md:5 -> docs/error-format.md',
    ]);
    for (const issue of issues) {
      expect(issue.id).toMatch(/^missing-import-[0-9a-f]{12}$/);
      expect(issue.severity).toBe('warning');
      expect(issue.category).toBe('structure');
      expect(issue.tags).toContain('unscored');
      expect(findRule(issue.id)?.id).toBe('missing-import');
    }
    const nested = issues.find((i) => i.title.includes('error-format'))!;
    expect(nested.evidence).toContain('Read through: CLAUDE.md -> docs/api.md');
    expect(nested.summary).toContain('possibly missing');
  });

  it('fixture-missing-import-clean: packages, handles, home and absolute paths, personal and ignored files, code, depth and a cycle stay silent', async () => {
    expect(await missingImports(fixture('fixture-missing-import-clean'))).toEqual([]);
    expect(await missingImports(fixture('fixture-missing-import-clean'), DEAD_REF_CHECKS)).toEqual([]);
  });

  it('a default scan reports no dead-ref finding for the same imports', async () => {
    const report = await scan({ repoPath: fixture('fixture-missing-import') });
    expect(report.issues.filter((i) => i.id.startsWith('dead-ref-'))).toEqual([]);
  });
});

describe('with dead-ref on as well', () => {
  it('one missing import is one finding: dead-ref keeps what it reports, missing-import adds the rest', async () => {
    const repo = fixture('fixture-missing-import');
    const report = await scan({ repoPath: repo, checks: DEAD_REF_CHECKS });
    const deadRefs = report.issues.filter((i) => i.id.startsWith('dead-ref-'));
    expect(deadRefs.map((i) => i.title).sort()).toEqual([
      'Broken file reference: gemini-rules.md',
      'Broken file reference: missing-rules.md',
      'Broken file reference: style-guide.md',
    ]);
    // docs/api.md is not a scanned instruction file, so only this check reads it.
    expect(where(repo, report.issues.filter(isMissingImport))).toEqual(['docs/api.md:5 -> docs/error-format.md']);
  });

  it("dead-ref's findings are exactly what they were with missing-import off", async () => {
    const repo = fixture('fixture-missing-import');
    const on = await scan({ repoPath: repo, checks: DEAD_REF_CHECKS });
    const off = await scan({ repoPath: repo, checks: { ...DEAD_REF_CHECKS, 'missing-import': 'off' } });
    const deadRefs = (issues: PromptCiIssue[]) => issues.filter((i) => i.id.startsWith('dead-ref-'));
    expect(deadRefs(on.issues)).toEqual(deadRefs(off.issues));
    expect(off.issues.filter(isMissingImport)).toEqual([]);
  });

  it('an inline import dead-ref finds from the repository root is still missing from the importing directory', async () => {
    // Claude Code reads `@docs/a.md` in sub/CLAUDE.md from sub/, not from the root where dead-ref also looks.
    const repo = repoWith({ 'sub/CLAUDE.md': '# Sub\n\nSee @docs/a.md for the rules.\n', 'docs/a.md': '# A\n' });
    const report = await scan({ repoPath: repo, checks: DEAD_REF_CHECKS });
    expect(report.issues.filter((i) => i.id.startsWith('dead-ref-'))).toEqual([]);
    expect(where(repo, report.issues.filter(isMissingImport))).toEqual(['sub/CLAUDE.md:3 -> sub/docs/a.md']);
  });
});

describe('imports of imports', () => {
  /** CLAUDE.md -> c1 -> c2 -> ... -> c<n>, where the last file imports `@./gone.md`. */
  const chain = (n: number): Record<string, string> => {
    const files: Record<string, string> = { 'CLAUDE.md': '# Root\n\n@docs/c1.md\n' };
    for (let i = 1; i < n; i++) files[`docs/c${i}.md`] = `# C${i}\n\n@./c${i + 1}.md\n`;
    files[`docs/c${n}.md`] = `# C${n}\n\n@./gone.md\n`;
    return files;
  };

  it('Claude Code: reports a missing target three hops down (the fourth hop), not one a hop further', async () => {
    const three = repoWith(chain(3));
    expect(where(three, await missingImports(three))).toEqual(['docs/c3.md:3 -> docs/gone.md']);
    const four = repoWith(chain(4));
    expect(await missingImports(four)).toEqual([]);
  });

  it('Gemini CLI: the same boundary (the shallower reading of "5 levels")', async () => {
    const files = (n: number) => {
      const c = chain(n);
      return { ...c, 'GEMINI.md': c['CLAUDE.md']!, 'CLAUDE.md': undefined } as Record<string, string | undefined>;
    };
    const build = (n: number) => repoWith(Object.fromEntries(Object.entries(files(n)).filter(([, v]) => v !== undefined)) as Record<string, string>);
    const three = build(3);
    expect(where(three, await missingImports(three))).toEqual(['docs/c3.md:3 -> docs/gone.md']);
    expect(await missingImports(build(4))).toEqual([]);
  });

  it('a cycle ends, and its missing import is reported once', async () => {
    const repo = repoWith({
      'CLAUDE.md': '# Root\n\n@docs/a.md\n',
      'docs/a.md': '# A\n\n@./b.md\n',
      'docs/b.md': '# B\n\n@./a.md\n@../CLAUDE.md\n@./gone.md\n',
    });
    expect(where(repo, await missingImports(repo))).toEqual(['docs/b.md:5 -> docs/gone.md']);
  });

  it('does not read an imported file that is not Markdown', async () => {
    const repo = repoWith({ 'CLAUDE.md': '@package.json\n', 'package.json': '{ "x": "@./gone.md" }\n' });
    expect(await missingImports(repo)).toEqual([]);
  });
});

describe('what the scan could not see', () => {
  it('a gitignored target is silent, and so is a CLAUDE.local.md-style personal file with no ignore rule', async () => {
    const repo = repoWith({ 'CLAUDE.md': '@private/notes.md\n@CLAUDE.local.md\n@docs/team.local.md\n', '.gitignore': 'private/\n' });
    expect(await missingImports(repo)).toEqual([]);
  });

  it('a target under a directory it could not list is not reported, and the scan says so', async () => {
    const repo = repoWith({ 'CLAUDE.md': '# Root\n\n@private/rules.md\n@docs/gone.md\n', 'private/rules.md': '# R\n', 'docs/x.md': '' });
    unreadableDirs.add(path.resolve(repo, 'private'));
    const issues = await missingImports(repo);
    expect(where(repo, issues.filter((i) => !i.title.startsWith('Missing-import check incomplete')))).toEqual(['CLAUDE.md:4 -> docs/gone.md']);
    const notice = issues.find((i) => i.title.startsWith('Missing-import check incomplete'))!;
    expect(notice.severity).toBe('warning');
    expect(notice.evidence).toEqual(expect.arrayContaining(['Could not read: private/ (EACCES)', 'Not checked: @private/rules.md']));
  });

  it('a scan that has file names but not contents does not follow an import it cannot read', async () => {
    // The scan root holds only CLAUDE.md; the inventory names the rest of the repository.
    const repo = repoWith({ 'CLAUDE.md': '# Root\n\n@docs/a.md\n@docs/gone.md\n' });
    const report = await scan({ repoPath: repo, knownPaths: ['CLAUDE.md', 'docs/a.md'], knownPathsComplete: true });
    expect(where(repo, report.issues.filter(isMissingImport))).toEqual(['CLAUDE.md:4 -> docs/gone.md']);
  });

  it('a target the inventory names resolves, even with nothing on disk', async () => {
    const repo = repoWith({ 'CLAUDE.md': '@docs/a.md\n' });
    const context = await buildRepoContext({ repoPath: repo });
    const tree = new RepoTree(repo, { knownPaths: ['CLAUDE.md', 'docs/a.md'], knownPathsComplete: true });
    expect(detectMissingImports(context.files, repo, tree)).toEqual([]);
  });

  it('a target reached through a link the tree resolves is not missing', async (testCtx) => {
    const repo = repoWith({ 'CLAUDE.md': '@shared/rules.md\n', 'real/rules.md': '# R\n' });
    try {
      fs.symlinkSync(path.join(repo, 'real'), path.join(repo, 'shared'), 'junction');
    } catch {
      testCtx.skip();
    }
    expect(await missingImports(repo)).toEqual([]);
  });
});

describe('a CLAUDE.md that is a link to AGENTS.md', () => {
  it('reads AGENTS.md as Claude Code does, and reports at AGENTS.md, the file that names the import', async (testCtx) => {
    const repo = repoWith({ 'AGENTS.md': '# Agents\n\n@docs/gone.md\n' });
    expect(await missingImports(repo)).toEqual([]);
    try {
      fs.symlinkSync('AGENTS.md', path.join(repo, 'CLAUDE.md'), 'file');
    } catch {
      testCtx.skip();
    }
    expect(where(repo, await missingImports(repo))).toEqual(['AGENTS.md:3 -> docs/gone.md']);
  });

  it('the same through the alias the scan records, where the platform cannot make the link', async () => {
    const repo = repoWith({ 'AGENTS.md': '# Agents\n\nSee @docs/gone.md first.\n', 'docs/x.md': '' });
    const context = await buildRepoContext({ repoPath: repo });
    const agents = context.files.find((f) => path.basename(f.path) === 'AGENTS.md')!;
    const alias = { ...agents, path: path.join(repo, 'CLAUDE.md'), relativePath: 'CLAUDE.md', aliasOf: 'AGENTS.md' };
    const issues = detectMissingImports(context.files, repo, context.tree, { aliasFiles: [alias] });
    expect(where(repo, issues)).toEqual(['AGENTS.md:3 -> docs/gone.md']);
    expect(issues[0]!.evidence).toContain('Read through: CLAUDE.md -> AGENTS.md');
  });
});

describe('hostile input', () => {
  it('reads a long line of backticks and @ signs in linear time', () => {
    const shapes = [
      '`'.repeat(1) + ' ``'.repeat(40_000),
      ' @'.repeat(60_000),
      '@' + 'a\\ '.repeat(40_000),
      Array.from({ length: 30_000 }, (_, i) => '`'.repeat((i % 50) + 1)).join(' @x.md '),
    ];
    for (const shape of shapes) {
      const started = performance.now();
      importMentions(shape, 'claude-code');
      importMentions(shape, 'gemini-cli');
      expect(performance.now() - started).toBeLessThan(2000);
    }
  });
});

describe('review of #609: source paths, package paths, cost, letter case and punctuation', () => {
  const SRC_TREE = {
    'package.json': '{"name":"x"}',
    'app/page.tsx': 'x',
    'lib/db.ts': 'x',
    'types/index.ts': 'x',
    'scripts/build.sh': 'x',
    'config/app.json': '{}',
  };

  it('an inline source or config path is never checked, even when its first directory exists', async () => {
    for (const line of [
      'Path alias @app/utils.ts resolves via tsconfig paths',
      'Types: @types/node/index.d.ts and @types/react/index.d.ts',
      'Use @lib/auth.ts for sessions',
      'Run @scripts/deploy.sh to ship',
      'Config in @config/prod.json',
    ]) {
      const repo = repoWith({ ...SRC_TREE, 'CLAUDE.md': `# P\n\n${line}\n` });
      expect(await missingImports(repo), line).toEqual([]);
    }
  });

  it('on a line of its own a source path is checked, but not one read as @scope/pkg/file', async () => {
    const repo = repoWith({ ...SRC_TREE, 'CLAUDE.md': '# P\n\n@types/node/index.d.ts\n\n@lib/auth.ts\n\n@scripts/deploy.sh\n' });
    expect(where(repo, await missingImports(repo))).toEqual(['CLAUDE.md:5 -> lib/auth.ts', 'CLAUDE.md:7 -> scripts/deploy.sh']);
  });

  it('a path inside a package is silent; a missing docs/ file is still reported', async () => {
    const repo = repoWith({
      'package.json': JSON.stringify({ name: 'x', dependencies: { '@acme/widget': '^1.0.0' } }),
      'packages/ui/package.json': JSON.stringify({ name: '@x/ui' }),
      'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
      'CLAUDE.md': [
        '# P',
        '',
        'See @acme/widget/CHANGELOG.md for the release notes.',
        'The @octokit/rest/README.md file explains it.',
        'Read @node_modules/x/README.md first.',
        'Read @x/ui/guide.md for the components.',
        '',
        '@acme/widget/docs/usage.md',
        '',
        'See @docs/missing.md for the rules.',
        '',
      ].join('\n'),
    });
    expect(where(repo, await missingImports(repo))).toEqual(['CLAUDE.md:10 -> docs/missing.md']);
  });

  it('a standard package file under a directory that is here is still checked', async () => {
    const repo = repoWith({ 'tools/x.md': '', 'CLAUDE.md': '# P\n\nSee @tools/README.md for the tools.\n' });
    expect(where(repo, await missingImports(repo))).toEqual(['CLAUDE.md:3 -> tools/README.md']);
  });

  it('a target that exists with other letter case is reported, and the finding says how it is spelled', async () => {
    const repo = repoWith({ 'docs/guide.md': '# G\n', 'CLAUDE.md': '# P\n\n@docs/Guide.md\n' });
    const issues = await missingImports(repo);
    expect(where(repo, issues)).toEqual(['CLAUDE.md:3 -> docs/Guide.md']);
    expect(issues[0]!.summary).toContain('It exists as docs/guide.md; on a case-sensitive file system it is not found.');
    expect(issues[0]!.recommendation).toContain('it exists as docs/guide.md');
    expect(issues[0]!.evidence).toContain('Exists with other letter case: docs/guide.md');
  });

  it('the title gives the path the tool reads, without trailing punctuation', async () => {
    const repo = repoWith({ 'docs/x.md': '', 'CLAUDE.md': '# P\n\nSee @docs/missing.md.\n' });
    const issues = await missingImports(repo);
    expect(issues.map((i) => i.title)).toEqual(['Import target may not exist: @docs/missing.md']);
  });

  it('many CLAUDE.md files sharing one import graph cost one walk of it', async () => {
    // 150 starting files, each importing all 40 files of layer 0; each layer imports all of the
    // next; layer 2 (three hops down) names 10 missing files each.
    const W = 40;
    const files: Record<string, string> = {};
    for (let l = 0; l < 3; l++) {
      for (let i = 0; i < W; i++) {
        const lines = l < 2 ? Array.from({ length: W }, (_, j) => `@l${l + 1}_${j}.md`) : Array.from({ length: 10 }, (_, j) => `@gone${i}_${j}.md`);
        files[`shared/l${l}_${i}.md`] = lines.join('\n') + '\n';
      }
    }
    for (let r = 0; r < 150; r++) files[`pkg${r}/CLAUDE.md`] = Array.from({ length: W }, (_, j) => `@../shared/l0_${j}.md`).join('\n') + '\n';
    const repo = repoWith(files);
    const context = await buildRepoContext({ repoPath: repo });
    const started = performance.now();
    const issues = detectMissingImports(context.files, context.repoRoot, context.tree);
    expect(performance.now() - started).toBeLessThan(3000);
    expect(issues).toHaveLength(W * 10);
  }, 60_000);
});
