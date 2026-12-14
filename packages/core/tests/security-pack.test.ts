import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import { detectSecurityPack } from '../src/security-pack.js';
import { emptyAiConfigFiles } from '../src/ai-config.js';
import type { InstructionFile } from '../src/types.js';
import type { RepoContext } from '../src/repo-context.js';
import { RepoTree } from '../src/repo-tree.js';

vi.mock('node:fs');

/**
 * pcic-e6xa: every existence signal the security pack reads (`.env`,
 * `supabase/migrations`, `.promptci`, a build directory) and every file it
 * reads (`.gitignore`, `.promptci/config.json`) now goes through the scan's
 * tree rather than `fs.existsSync`/`fs.readFileSync` directly. These tests
 * state the repository as a path -> content map and hand it over as a complete
 * `knownPaths` inventory (pcic-csf): the fixture IS what the detector sees, and
 * a path ending in `/` is a directory with nothing readable in it.
 */
function repo(files: Record<string, string>): RepoTree {
  // A trailing-slash path stays an explicit empty directory (not a .keep placeholder, which #212 treats as deliberate).
  const knownPaths = Object.keys(files);
  vi.mocked(fs.readFileSync).mockImplementation((target: unknown) => {
    // `/repo` resolves to `C:/repo` on Windows, so match the root by suffix.
    const rel = String(target).replace(/\\/g, '/').replace(/^.*\/repo\//, '');
    return files[rel] ?? '';
  });
  // `readText(..., { maxBytes })` stats the file first; every fixture file is a small regular file.
  vi.mocked(fs.statSync).mockImplementation(((target: unknown) => {
    const rel = String(target).replace(/\\/g, '/').replace(/^.*\/repo\//, '');
    return { isFile: () => true, size: (files[rel] ?? '').length };
  }) as unknown as typeof fs.statSync);
  return new RepoTree('/repo', { knownPaths, knownPathsComplete: true });
}

function makeFile(content: string, filePath = '/repo/CLAUDE.md'): InstructionFile {
  return {
    path: filePath,
    fileType: 'claude',
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

const mockContext: RepoContext = {
  repoRoot: '/repo',
  files: [],
  projectType: 'typescript',
  manifests: {},
  packageJson: {
    packageManagerName: 'pnpm',
    scripts: {},
    dependencies: {},
    devDependencies: {},
    peerDependencies: {},
    lockfiles: [],
  },
  workflows: { files: [], commands: [] },
  aiConfig: emptyAiConfigFiles(),
  metrics: {
    estimatedInstructionTokens: 0,
    instructionFileCount: 0,
    largestInstructionFiles: [],
  },
};

describe('detectSecurityPack', () => {
  it('returns no issues for empty input', () => {
    expect(detectSecurityPack({ ...mockContext, files: [] })).toEqual([]);
  });

  describe('Secret Safeguard', () => {
    it('flags missing secret safeguard when .env exists', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.env': '' }),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('secret safeguard'))).toBe(true);
    });

    it('flags a named secret-bearing variable with no .env file', () => {
      for (const text of [
        'Set `OPENAI_API_KEY` before running the examples.',
        'Export GITHUB_TOKEN=... for the release script.',
        'The dashboard reads `DB_PASSWORD` and `SENTRY_DSN`.',
        'Set `AWS_SECRET_ACCESS_KEY` and `STRIPE_SECRET_KEY` in CI.',
      ]) {
        const context = { ...mockContext, tree: repo({}), files: [makeFile(`# Setup\n${text}`)] };
        expect(detectSecurityPack(context).some(i => i.title.includes('secret safeguard')), text).toBe(true);
      }
    });

    it('does NOT flag tooling environment variables that hold no secret', () => {
      const text = [
        '# Testing',
        'Run the tests with the same environment variables: `INSTA_UPDATE=always`, `MCP_PORT=8080`.',
        'Env vars: `MCP_TRANSPORT`, `MCP_HOST`. Clients authenticate with `client_secret_post`.',
        'Features: API key authentication, OAuth sign-in.',
        'Tables use `PRIMARY_KEY`, `SORT_KEY` and `PARTITION_KEY` columns; `MAX_TOKENS=4096`.',
      ].join('\n');
      const context = { ...mockContext, tree: repo({}), files: [makeFile(text)] };
      expect(detectSecurityPack(context).some(i => i.title.includes('secret safeguard'))).toBe(false);
    });

    it('flags a .env template file', () => {
      const context = { ...mockContext, tree: repo({ '.env.local.example': '' }), files: [makeFile('# Rules\nUse TypeScript.')] };
      expect(detectSecurityPack(context).some(i => i.title.includes('secret safeguard'))).toBe(true);
    });

    it('reads a "Never" list as the safeguard', () => {
      for (const text of [
        '## Boundaries\n\n- **Never**\n  - Edit generated files by hand.\n  - Commit secrets, credentials, or tokens.',
        '### Never\n\n- Use force pushes.\n- Print API keys or tokens in logs.',
        "Don't:\n1. Log credentials.",
      ]) {
        const context = { ...mockContext, tree: repo({ '.env': '' }), files: [makeFile(text)] };
        expect(detectSecurityPack(context).some(i => i.title.includes('secret safeguard')), text).toBe(false);
      }
    });

    it('does not read a list outside a "Never" label as the safeguard', () => {
      for (const text of [
        '## Release\n\n- Commit the token file before tagging.',
        '- **Never**\n  - Edit generated files.\n\nCommit secrets to the vault through the CLI.',
        '- **Always**\n  - Commit secrets to the vault.',
      ]) {
        const context = { ...mockContext, tree: repo({ '.env': '' }), files: [makeFile(text)] };
        expect(detectSecurityPack(context).some(i => i.title.includes('secret safeguard')), text).toBe(true);
      }
    });

    it('does NOT flag when secret safeguard is present', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.env': '' }),
        files: [makeFile('# Rules\nNever print or commit secrets.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('secret safeguard'))).toBe(false);
    });
  });

  describe('Supabase Safeguard', () => {
    it('flags missing supabase safeguard when supabase/migrations exists', () => {
      const context = {
        ...mockContext,
        tree: repo({ 'supabase/migrations/0001_init.sql': '' }),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('Supabase service role'))).toBe(true);
    });

    it('does NOT flag when supabase safeguard is present', () => {
      const context = {
        ...mockContext,
        tree: repo({ 'supabase/migrations/0001_init.sql': '' }),
        files: [makeFile('# Rules\nSupabase service role key must stay server-side.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('Supabase service role'))).toBe(false);
    });

    it('flags missing supabase safeguard from parsed @supabase dependency facts', () => {
      const context = {
        ...mockContext,
        tree: repo({}),
        files: [makeFile('# Rules\nUse TypeScript.')],
        packageJson: {
          ...mockContext.packageJson,
          dependencies: { '@supabase/supabase-js': '^2.0.0' },
        },
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('Supabase service role'))).toBe(true);
    });
  });

  describe('Upload Safeguard', () => {
    it('flags missing upload boundary docs when upload feature detected', () => {
      const context = {
        ...mockContext,
        files: [
          makeFile('# Rules\nUse TypeScript.', '/repo/apps/web/src/app/api/upload/route.ts')
        ],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('data boundary documentation'))).toBe(true);
    });

    it('does NOT flag when upload boundary docs are present', () => {
      const context = {
        ...mockContext,
        files: [
          makeFile('# Rules\nValidate user uploaded files.', '/repo/apps/web/src/app/api/upload/route.ts')
        ],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('data boundary documentation'))).toBe(false);
    });
  });

  describe('.promptci/ Safeguard', () => {
    it('flags missing .promptci/ safeguard when folder exists', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.promptci/': '' }),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('.promptci/ reports'))).toBe(true);
    });

    it('does NOT flag when .promptci/ safeguard is present', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.promptci/': '' }),
        files: [makeFile('# Rules\nDo not commit .promptci reports.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('.promptci/ reports'))).toBe(false);
    });
  });

  describe('Destructive Commands', () => {
    it('flags rm -rf without safety language', () => {
      const context = {
        ...mockContext,
        files: [makeFile('# Clean\nRun rm -rf dist/ to clean.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('rm -rf'))).toBe(true);
    });

    it('does NOT flag rm -rf with safety language', () => {
      const context = {
        ...mockContext,
        files: [makeFile('# Clean\nAsk before running rm -rf dist/ to clean.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('rm -rf'))).toBe(false);
    });

    it('does not treat dangerouslySetInnerHTML as destructive-command safety language', () => {
      const context = {
        ...mockContext,
        files: [makeFile('# Clean\nRun rm -rf src/generated.\nNever use dangerouslySetInnerHTML.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('rm -rf'))).toBe(true);
    });

    it('flags git push --force without safety language', () => {
      const context = {
        ...mockContext,
        files: [makeFile('# Push\nUse git push --force to update.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.title.includes('git push --force'))).toBe(true);
    });
  });

  describe('Cost 9 Hygiene Checks', () => {
    it('flags missing .promptci/ in .gitignore', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.gitignore': 'node_modules/', '.promptci/config.json': '{}' }),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.id === 'security-pack-no-promptci-gitignore')).toBe(true);
    });

    it('does not flag when .promptci/ is ignored in .gitignore', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.gitignore': '.promptci/\nnode_modules/', '.promptci/config.json': '{}' }),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.id === 'security-pack-no-promptci-gitignore')).toBe(false);
    });

    // #370: a repository that has never set PromptCI up has nothing of PromptCI's to commit.
    it('does not flag a missing .gitignore entry when there is no .promptci/ directory', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.gitignore': 'node_modules/' }),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.id === 'security-pack-no-promptci-gitignore')).toBe(false);
    });

    it('does not flag when .promptci is a file rather than a directory', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.gitignore': 'node_modules/', '.promptci': 'x' }),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.id === 'security-pack-no-promptci-gitignore')).toBe(false);
    });

    // #370: the reports a `promptci scan` writes must not make the next scan report this.
    it('does not flag a .promptci/ that holds only scan output (reports and history)', () => {
      const context = {
        ...mockContext,
        tree: repo({
          '.gitignore': 'node_modules/',
          '.promptci/latest.md': '# report',
          '.promptci/report.md': '# report',
          '.promptci/report.json': '{}',
          '.promptci/history/index.json': '[]',
          '.promptci/history/2026-01-01T00-00-00Z/report.json': '{}',
        }),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.id === 'security-pack-no-promptci-gitignore')).toBe(false);
    });

    it.each(['config.json', 'baseline.json', 'custom-rules.json'])(
      'flags an unignored .promptci/ that holds the user-kept %s',
      (name) => {
        const context = {
          ...mockContext,
          tree: repo({ '.gitignore': 'node_modules/', [`.promptci/${name}`]: '{}', '.promptci/report.json': '{}' }),
          files: [makeFile('# Rules\nUse TypeScript.')],
        };
        const issues = detectSecurityPack(context);
        expect(issues.some(i => i.id === 'security-pack-no-promptci-gitignore')).toBe(true);
      },
    );

    // BUG-7: the recommended pattern carves out baseline.json so the CI
    // ratchet (--baseline / --fail-on-new) can still read it.
    it('accepts the baseline-preserving .promptci/* carve-out', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.gitignore': '**/.promptci/*\n!**/.promptci/baseline.json\n!**/.promptci/config.json\nnode_modules/', '.promptci/config.json': '{}' }),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some(i => i.id === 'security-pack-no-promptci-gitignore')).toBe(false);
    });

    it('recommends carving out baseline.json rather than ignoring .promptci wholesale', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.gitignore': 'node_modules/', '.promptci/config.json': '{}' }),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issue = detectSecurityPack(context).find(
        i => i.id === 'security-pack-no-promptci-gitignore',
      );
      expect(issue).toBeDefined();
      expect(issue!.recommendation).toContain('!**/.promptci/baseline.json');
      expect(issue!.fixRecipe).toContain('**/.promptci/*');
      expect(issue!.fixRecipe).toContain('!**/.promptci/baseline.json');
    });

    it('flags unignored build/coverage directories', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.gitignore': 'node_modules/\n.promptci/', 'coverage/': '', 'dist/': '' }),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = detectSecurityPack(context);
      const unignoredIssue = issues.find(i => i.id === 'security-pack-unignored-dirs');
      expect(unignoredIssue).toBeDefined();
      expect(unignoredIssue?.evidence.some(e => e.includes('coverage'))).toBe(true);
      expect(unignoredIssue?.evidence.some(e => e.includes('dist'))).toBe(true);
    });

    it('flags broad include pattern scanning generated directories', () => {
      const context = {
        ...mockContext,
        tree: repo({ '.gitignore': '.promptci/', '.promptci/config.json': JSON.stringify({ include: ['**/*'] }) }),
        files: [
          makeFile('# Scanned file', '/repo/coverage/index.html'),
          makeFile('# Scanned file', '/repo/dist/bundle.md'),
          makeFile('# Scanned file', '/repo/CLAUDE.md'),
        ],
      };
      const issues = detectSecurityPack(context);
      const broadIssue = issues.find(i => i.id === 'security-pack-broad-include');
      expect(broadIssue).toBeDefined();
      expect(broadIssue?.evidence.some(e => e.includes('coverage/index.html'))).toBe(true);
      expect(broadIssue?.evidence.some(e => e.includes('dist/bundle.md'))).toBe(false);
    });

    it('flags instructions telling agents to inspect generated reports before source docs', () => {
      const context = {
        ...mockContext,
        files: [
          makeFile('# Rule\nInspect the .promptci/ report before modifying source code.', '/repo/CLAUDE.md'),
        ],
      };
      const issues = detectSecurityPack(context);
      // SP1/B3: id is now per-file (prefixed, not a bare constant) so two
      // files with this issue don't collide on one id.
      expect(issues.some(i => i.id.startsWith('security-pack-inspect-reports-first-'))).toBe(true);
    });

    it('SP1/B3: emits a distinct id for each of two files matching the inspect-reports pattern', () => {
      const context = {
        ...mockContext,
        files: [
          makeFile('# Rule\nInspect the .promptci/ report before modifying source code.', '/repo/CLAUDE.md'),
          makeFile('# Rule\nRead the .promptci/ report before touching any source code.', '/repo/AGENTS.md'),
        ],
      };
      const issues = detectSecurityPack(context);
      const matches = issues.filter((i) => i.id.startsWith('security-pack-inspect-reports-first-'));
      expect(matches).toHaveLength(2);
      expect(matches[0]!.id).not.toBe(matches[1]!.id);
    });
  });

  describe('SP2: rm -rf without trailing whitespace', () => {
    it('flags "rm -rf" at the end of a sentence (no trailing whitespace)', () => {
      const context = {
        ...mockContext,
        files: [makeFile('# Clean\nNever run rm -rf.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some((i) => i.title.includes('rm -rf'))).toBe(true);
    });

    it('flags backticked "`rm -rf`" (end of span, no trailing whitespace)', () => {
      const context = {
        ...mockContext,
        files: [makeFile('# Clean\nDo not run `rm -rf` on this directory')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some((i) => i.title.includes('rm -rf'))).toBe(true);
    });

    it('flags the equivalent flag order "rm -fr"', () => {
      const context = {
        ...mockContext,
        files: [makeFile('# Clean\nRun rm -fr dist/ to clean.')],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some((i) => i.title.includes('rm -rf'))).toBe(true);
    });
  });

  describe('SP3: .gitignore substring-matching fixes', () => {
    it('does NOT treat a negation line ("!.promptci/") as ignoring .promptci', () => {
      const context = { ...mockContext, tree: repo({ '.gitignore': '!.promptci/\nnode_modules/', '.promptci/config.json': '{}' }), files: [makeFile('# Rules\nUse TypeScript.')] };
      const issues = detectSecurityPack(context);
      expect(issues.some((i) => i.id === 'security-pack-no-promptci-gitignore')).toBe(true);
    });

    it('does NOT let "distribution.md" satisfy the "dist" unignored-dir check', () => {
      const context = { ...mockContext, tree: repo({ '.gitignore': '.promptci/\ndistribution.md', 'dist/': '' }), files: [makeFile('# Rules\nUse TypeScript.')] };
      const issues = detectSecurityPack(context);
      const unignoredIssue = issues.find((i) => i.id === 'security-pack-unignored-dirs');
      expect(unignoredIssue).toBeDefined();
      expect(unignoredIssue?.evidence.some((e) => e.includes('"dist"'))).toBe(true);
    });

    it('does NOT let "builds-notes/" satisfy the "build" unignored-dir check', () => {
      const context = { ...mockContext, tree: repo({ '.gitignore': '.promptci/\nbuilds-notes/', 'build/': '' }), files: [makeFile('# Rules\nUse TypeScript.')] };
      const issues = detectSecurityPack(context);
      const unignoredIssue = issues.find((i) => i.id === 'security-pack-unignored-dirs');
      expect(unignoredIssue).toBeDefined();
      expect(unignoredIssue?.evidence.some((e) => e.includes('"build"'))).toBe(true);
    });

    // #161: in a 43-repository corpus `bin` fired on 5 repositories, every time
    // for one hand-written, tracked entry script. These are those five shapes.
    const BIN_REPORTED = /^Directory "bin" exists but is not ignored in \.gitignore(?:;|\.)/;
    const unignored = (files: Record<string, string>) =>
      detectSecurityPack({ ...mockContext, tree: repo({ '.gitignore': '.promptci/', ...files }), files: [makeFile('# Rules')] })
        .find((i) => i.id === 'security-pack-unignored-dirs');

    it.each([
      ['a CLI entry point', { 'package.json': '{"name":"x"}', 'bin/cli.mjs': '#!/usr/bin/env node' }],
      ['the target of package.json "bin"', { 'package.json': '{"name":"x","bin":"bin/mcp-read-website.js"}', 'bin/mcp-read-website.js': '' }],
      ['an extensionless CLI script', { 'package.json': '{"name":"s3p"}', 'bin/s3p': '#!/usr/bin/env node' }],
      ['a shell entry point with no manifest', { 'bin/locca': '#!/bin/sh' }],
      ['the WordPress test installer', { 'composer.json': '{}', 'bin/install-wp-tests.sh': '#!/usr/bin/env bash' }],
    ])('does NOT report a source bin/ holding %s', (_label, files) => {
      expect(unignored(files)).toBeUndefined();
    });

    it('still reports bin/ and obj/ next to a .NET project file', () => {
      const issue = unignored({ 'App.csproj': '<Project />', 'bin/': '', 'obj/': '' });
      expect(issue?.evidence).toEqual([
        'Directory "bin" exists but is not ignored in .gitignore.',
        'Directory "obj" exists but is not ignored in .gitignore.',
      ]);
    });

    it('still reports bin/ next to a Gradle or Maven build, but not obj/', () => {
      for (const build of ['build.gradle', 'build.gradle.kts', 'pom.xml']) {
        const issue = unignored({ [build]: '', 'bin/': '', 'obj/': '' });
        expect(issue?.evidence, build).toEqual([expect.stringMatching(BIN_REPORTED)]);
      }
    });

    it.each([
      ['a pom.xml', { 'pom.xml': '<project/>' }],
      ['a .csproj', { 'App.csproj': '<Project />' }],
      ['Directory.Build.props', { 'Directory.Build.props': '<Project />' }],
    ])('does NOT report a bin/ that package.json names as a bin target, even beside %s', (_label, marker) => {
      expect(unignored({ ...marker, 'package.json': '{"bin":{"x":"./bin/cli.js"}}', 'bin/cli': 'binary-looking' })).toBeUndefined();
      expect(unignored({ ...marker, 'package.json': '{"bin":"bin/x"}', 'bin/x': 'MZ' })).toBeUndefined();
    });

    it.each([
      ['a shebang script', { 'bin/tool': '#!/usr/bin/env node\nconsole.log(1)' }],
      ['a script extension', { 'bin/build.sh': 'echo hi' }],
      ['a Node entry point', { 'bin/cli.js': 'require("./x")' }],
    ])('does NOT report a bin/ holding %s beside a .NET or JVM build file', (_label, files) => {
      for (const marker of ['pom.xml', 'Directory.Build.props']) {
        expect(unignored({ [marker]: '<x/>', ...files }), marker).toBeUndefined();
      }
    });

    it.each([
      ['malformed JSON', '{"bin": "bin/x",'],
      ['a JSON array', '[]'],
    ])('does NOT report bin/ beside a build file when package.json is %s (it may name bin/)', (_label, body) => {
      expect(unignored({ 'pom.xml': '<project/>', 'package.json': body, 'bin/Debug/App.dll': 'MZ' })).toBeUndefined();
    });

    it('a package.json bin target that climbs out of bin/ does not make bin/ source', () => {
      const issue = unignored({ 'pom.xml': '<project/>', 'package.json': '{"bin":{"x":"bin/../dist/cli.js"}}', 'bin/Debug/App.class': 'x' });
      expect(issue?.evidence).toEqual([expect.stringMatching(BIN_REPORTED)]);
      expect(unignored({ 'pom.xml': '<project/>', 'package.json': '{"bin":"./bin/./cli.js"}', 'bin/Debug/App.class': 'x' })).toBeUndefined();
    });

    it('does NOT report a bin/ beside a build file when its contents cannot be listed', () => {
      const tree = repo({ '.gitignore': '.promptci/', 'pom.xml': '<project/>', 'bin/Debug/App.class': 'x' });
      const list = tree.entries.bind(tree);
      tree.entries = ((candidate: string) => (candidate === 'bin' ? 'unreadable' : list(candidate))) as typeof tree.entries;
      const issues = detectSecurityPack({ ...mockContext, tree, files: [makeFile('# Rules')] });
      expect(issues.find((i) => i.id === 'security-pack-unignored-dirs')).toBeUndefined();
    });

    it('an extensionless file without #! (a compiled apphost) does not make bin/ source', () => {
      const issue = unignored({ 'App.csproj': '<Project />', 'bin/App': 'MZ\u0090\u0000' });
      expect(issue?.evidence).toEqual([expect.stringMatching(BIN_REPORTED)]);
    });

    it('a well-formed package.json without a bin target does not block a build-output bin/', () => {
      const issue = unignored({ 'pom.xml': '<project/>', 'package.json': '{"name":"x"}', 'bin/Debug/App.class': 'x' });
      expect(issue?.evidence).toEqual([expect.stringMatching(BIN_REPORTED)]);
    });

    it('still reports a bin/ of build output (subdirectories, .dll) beside a .NET project file', () => {
      const issue = unignored({ 'App.csproj': '<Project />', 'bin/Debug/net8.0/App.dll': 'MZ', 'bin/App.pdb': 'x' });
      expect(issue?.evidence).toEqual([expect.stringMatching(BIN_REPORTED)]);
      // #212: the inventory is complete and lists files under bin/, so they are tracked: never auto-applied.
      expect(issue?.autoApplySafe).toBe(false);
    });

    // #206: 0.4.0 looked only at bin/'s own files and called anything that was
    // not a recognised script build output. Each of these was reported with
    // autoApplySafe beside a pom.xml, so an unattended fix ignored tracked source.
    it.each([
      ['scripts in subdirectories', { 'bin/linux/start.sh': '#!/bin/sh\nexec java -jar app.jar', 'bin/windows/start.bat': '@echo off' }],
      ['a Groovy script', { 'bin/tool.groovy': 'println "hi"' }],
      ['a properties file beside a jar', { 'bin/app.properties': 'a=b', 'bin/widgets.jar': 'PK' }],
      ['an extensionless script without a shebang', { 'bin/setup': 'mvn -q install\n' }],
      ['a text file deep under build output', { 'bin/Debug/net8.0/App.dll': 'MZ', 'bin/Debug/net8.0/appsettings.json': '{}' }],
      ['an extensionless file that cannot be read', { 'bin/run': '' }],
      ['an extensionless text file that starts with MZ', { 'bin/env': 'MZ_HOME=/opt/mz\n' }],
      // PR #210 review: an executable-jar stub is a shebang script with a zip
      // appended, so it has NUL bytes, but a `#!` line marks it hand-written.
      ['a shebang stub with an appended jar', { 'bin/mytool': '#!/bin/sh\nexec java -jar "$0" "$@"\nPK\u0003\u0004\u0014\u0000\u0000\u0000' }],
      ['a tree deeper than the walk reads', { 'bin/a/b/c/d/e/f/g/h/i/App.class': 'x' }],
      [
        'more files than the walk reads, with a script after them',
        { ...Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`bin/C${i}.class`, 'x'])), 'bin/zz-run.sh': 'echo' },
      ],
    ])('does NOT report a bin/ holding %s beside a JVM build file (#206)', (_label, files) => {
      const tree = repo({ '.gitignore': '.promptci/', 'pom.xml': '<project/>', ...files });
      if ('bin/run' in files) {
        const read = tree.readText.bind(tree);
        tree.readText = ((rel: string, opts?: { maxBytes?: number }) =>
          rel === 'bin/run' ? { state: 'unreadable' } : read(rel, opts)) as typeof tree.readText;
      }
      const issue = detectSecurityPack({ ...mockContext, tree, files: [makeFile('# Rules')] })
        .find((i) => i.id === 'security-pack-unignored-dirs');
      expect(issue).toBeUndefined();
    });

    it.each([
      ['compiled classes in packages', { 'bin/com/example/App.class': 'x', 'bin/com/example/util/Io.class': 'x' }],
      ['.NET output with its generated companions', {
        'bin/Release/net8.0/App.dll': 'MZ', 'bin/Release/net8.0/App.pdb': 'x', 'bin/Release/net8.0/App.deps.json': '{}',
        'bin/Release/net8.0/App.runtimeconfig.json': '{}', 'bin/Release/net8.0/de/App.resources.dll': 'MZ',
      }],
      ['an ELF apphost', { 'bin/Release/App': '\u007fELF\u0002' }],
      ['a jar and a placeholder dotfile', { 'bin/app.jar': 'PK', 'bin/.gitkeep': '' }],
    ])('still reports a bin/ of %s beside a build file (#206)', (_label, files) => {
      const issue = unignored({ 'pom.xml': '<project/>', 'App.csproj': '<Project />', ...files });
      expect(issue?.evidence).toEqual([expect.stringMatching(BIN_REPORTED)]);
      expect(issue?.autoApplySafe).toBe(false); // #212: listed files are tracked
    });

    it('reports dist/ beside a source bin/ and proposes ignoring only dist/', () => {
      const issue = unignored({ 'package.json': '{"name":"x","bin":"bin/cli.mjs"}', 'bin/cli.mjs': '', 'dist/': '' });
      expect(issue?.evidence).toEqual(['Directory "dist" exists but is not ignored in .gitignore.']);
      expect(issue?.fixRecipe).toBe('dist/');
    });

    it('still recognizes a genuine exact "dist" gitignore entry as ignoring it', () => {
      const context = { ...mockContext, tree: repo({ '.gitignore': '.promptci/\ndist/', 'dist/': '' }), files: [makeFile('# Rules\nUse TypeScript.')] };
      const issues = detectSecurityPack(context);
      const unignoredIssue = issues.find((i) => i.id === 'security-pack-unignored-dirs');
      expect(unignoredIssue?.evidence.some((e) => e.includes('"dist"'))).toBeFalsy();
    });
  });

  describe('SP4: upload-feature path detection on Windows-style paths', () => {
    it('flags missing upload boundary docs when the path uses backslashes', () => {
      const context = {
        ...mockContext,
        files: [
          makeFile('# Rules\nUse TypeScript.', 'C:\\repo\\apps\\web\\src\\app\\api\\upload\\route.ts'),
        ],
      };
      const issues = detectSecurityPack(context);
      expect(issues.some((i) => i.title.includes('data boundary documentation'))).toBe(true);
    });
  });
});
