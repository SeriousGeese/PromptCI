import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  detectHookManagers,
  findRepoRoot,
  renderHookSnippet,
  renderPreCommitGuide,
  runInitPreCommit,
} from '../src/commands/pre-commit.js';

/**
 * #470: `init --pre-commit` detects the hook manager from local files, prints
 * the snippet for it and writes nothing.
 */

const VERSION = '9.8.7';

async function write(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, 'utf-8');
  }
}

/** Every file and directory under `root`, with a content hash and mtime: any write shows up. */
async function snapshot(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string): Promise<void> => {
    for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      const stat = await fs.lstat(full);
      if (entry.isDirectory()) {
        out[`${rel}/`] = 'dir';
        await walk(full);
      } else {
        const hash = createHash('sha256').update(await fs.readFile(full)).digest('hex');
        out[rel] = `${hash} ${stat.mtimeMs} ${stat.mode}`;
      }
    }
  };
  await walk(root);
  return out;
}

describe('init --pre-commit', () => {
  let root: string;
  let printed: string;

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-pre-commit-test-')));
    await fs.mkdir(path.join(root, '.git', 'hooks'), { recursive: true });
    printed = '';
    vi.spyOn(console, 'log').mockImplementation((...msg) => {
      printed += msg.join(' ') + '\n';
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  const managers = async (): Promise<string[]> => (await detectHookManagers(root)).map((d) => d.manager);

  describe('detection', () => {
    it('finds nothing in a repository with no hook manager', async () => {
      // Sample hooks are what `git init` leaves behind; they are not hooks.
      await write(root, { '.git/hooks/pre-commit.sample': '#!/bin/sh\n', 'package.json': '{"devDependencies":{}}' });
      expect(await detectHookManagers(root)).toEqual([]);
    });

    it('finds the pre-commit framework by its config file', async () => {
      await write(root, { '.pre-commit-config.yaml': 'repos: []\n' });
      expect(await detectHookManagers(root)).toEqual([{ manager: 'pre-commit', evidence: '.pre-commit-config.yaml' }]);
    });

    it('finds Husky by its directory', async () => {
      await write(root, { '.husky/pre-commit': 'npm test\n' });
      expect(await detectHookManagers(root)).toEqual([{ manager: 'husky', evidence: '.husky/' }]);
    });

    it('finds Husky by a package.json dependency when the directory is not there yet', async () => {
      await write(root, { 'package.json': JSON.stringify({ devDependencies: { husky: '^9.0.0' } }) });
      expect(await detectHookManagers(root)).toEqual([{ manager: 'husky', evidence: 'package.json' }]);
    });

    it('does not read Husky into a package.json that only mentions the word', async () => {
      await write(root, { 'package.json': JSON.stringify({ description: 'not husky', devDependencies: { eslint: '1' } }) });
      expect(await managers()).toEqual([]);
      await write(root, { 'package.json': '{ not json' });
      expect(await managers()).toEqual([]);
    });

    it.each(['lefthook.yml', '.lefthook.yaml', 'lefthook.toml', '.config/lefthook.json'])(
      'finds Lefthook by %s',
      async (name) => {
        await write(root, { [name]: '' });
        expect(await detectHookManagers(root)).toEqual([{ manager: 'lefthook', evidence: name }]);
      },
    );

    it('finds a hand-written git hook in .git/hooks', async () => {
      await write(root, { '.git/hooks/pre-commit': '#!/bin/sh\nnpm test\n' });
      expect(await detectHookManagers(root)).toEqual([{ manager: 'git-hooks', evidence: '.git/hooks/pre-commit' }]);
    });

    it('finds a committed hooks directory (.githooks)', async () => {
      await write(root, { '.githooks/pre-commit': '#!/bin/sh\nnpm test\n' });
      expect(await detectHookManagers(root)).toEqual([{ manager: 'git-hooks', evidence: '.githooks/pre-commit' }]);
    });

    it("does not count a manager's own shim in .git/hooks as a plain git hook", async () => {
      await write(root, {
        '.pre-commit-config.yaml': 'repos: []\n',
        '.git/hooks/pre-commit': '#!/usr/bin/env bash\n# File generated by pre-commit: https://pre-commit.com\n',
      });
      expect(await managers()).toEqual(['pre-commit']);
      await write(root, { '.git/hooks/pre-commit': '#!/bin/sh\ncall_lefthook run "pre-commit" "$@"\n' });
      expect(await managers()).toEqual(['pre-commit']);
    });

    it('reports several managers, in a fixed order', async () => {
      await write(root, {
        'lefthook.yml': '',
        '.git/hooks/pre-commit': '#!/bin/sh\nnpm test\n',
        '.husky/pre-commit': 'npm test\n',
        '.pre-commit-config.yaml': 'repos: []\n',
      });
      expect(await managers()).toEqual(['pre-commit', 'husky', 'lefthook', 'git-hooks']);
    });

    it('reads the hooks of the main repository from a linked worktree', async () => {
      const git = (args: string[], cwd: string): string =>
        execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
      await fs.rm(path.join(root, '.git'), { recursive: true, force: true });
      const main = path.join(root, 'main');
      const linked = path.join(root, 'linked');
      await fs.mkdir(main);
      git(['init', '--initial-branch=main'], main);
      git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '--allow-empty', '-m', 'init', '--no-verify'], main);
      git(['worktree', 'add', '-b', 'other', linked], main);

      expect(await detectHookManagers(linked)).toEqual([]);
      await write(main, { '.git/hooks/pre-commit': '#!/bin/sh\nnpm test\n' });
      expect(await detectHookManagers(linked)).toEqual([{ manager: 'git-hooks', evidence: '.git/hooks/pre-commit' }]);
    });

    it('looks at the repository root when --path names a subdirectory', async () => {
      await write(root, { '.pre-commit-config.yaml': 'repos: []\n', 'packages/app/index.js': '' });
      expect(await findRepoRoot(path.join(root, 'packages', 'app'))).toBe(root);
    });

    it('uses the directory itself when it is not in a repository', async () => {
      await fs.rm(path.join(root, '.git'), { recursive: true, force: true });
      const inner = path.join(root, 'plain');
      await fs.mkdir(inner);
      // Only meaningful when the temp directory is not itself inside a checkout.
      if ((await findRepoRoot(root)) !== root) return;
      expect(await findRepoRoot(inner)).toBe(inner);
    });
  });

  describe('snippets', () => {
    const run = `npx --yes @promptci/cli@${VERSION} review-diff --working-tree --fail-on-regression --only-if-staged`;

    it('pre-commit framework: the repository, the release tag and the hook id', () => {
      expect(renderHookSnippet('pre-commit', VERSION).snippet).toBe(
        [
          '  - repo: https://github.com/SeriousGeese/PromptCI',
          `    rev: v${VERSION}`,
          '    hooks:',
          '      - id: promptci',
        ].join('\n'),
      );
    });

    it('pre-commit framework: no --only-if-staged, the hook filters by `files:` itself', () => {
      expect(renderHookSnippet('pre-commit', VERSION).snippet).not.toContain('only-if-staged');
    });

    it('Husky: one pinned line for .husky/pre-commit', () => {
      const s = renderHookSnippet('husky', VERSION);
      expect(s.target).toContain('.husky/pre-commit');
      expect(s.snippet).toBe(run);
    });

    it('no snippet embeds the file filter expression', () => {
      for (const manager of ['pre-commit', 'husky', 'lefthook', 'git-hooks'] as const) {
        const { snippet } = renderHookSnippet(manager, VERSION);
        expect(snippet).not.toContain('grep');
        expect(snippet.split('\n').every((line) => line.length < 120)).toBe(true);
      }
    });

    it('Lefthook: the same run as a pre-commit command', () => {
      const s = renderHookSnippet('lefthook', VERSION, 'lefthook.yml');
      expect(s.target).toBe('Add to lefthook.yml');
      expect(s.snippet).toBe(
        ['pre-commit:', '  commands:', '    promptci:', `      run: ${run}`].join('\n'),
      );
      expect(renderHookSnippet('lefthook', VERSION, 'lefthook.toml').target).toContain('shown as YAML');
    });

    it('plain git hook: a complete script, and a reminder to make it executable', () => {
      const s = renderHookSnippet('git-hooks', VERSION, '.githooks/pre-commit');
      expect(s.snippet).toBe(['#!/bin/sh', run].join('\n'));
      expect(s.after).toBe('Make it executable: chmod +x .githooks/pre-commit');
    });

    it('prints the snippet of the one manager detected, and no other', () => {
      const guide = renderPreCommitGuide([{ manager: 'husky', evidence: '.husky/' }], VERSION);
      expect(guide).toContain('Detected one hook manager (.husky/).');
      expect(guide).toContain('Husky: Add to .husky/pre-commit');
      expect(guide).not.toContain('- id: promptci');
      expect(guide).not.toContain('#!/bin/sh');
      expect(guide).toContain('Nothing was written');
    });

    it('prints one snippet per manager when several are detected', () => {
      const guide = renderPreCommitGuide(
        [
          { manager: 'pre-commit', evidence: '.pre-commit-config.yaml' },
          { manager: 'lefthook', evidence: 'lefthook.yml' },
        ],
        VERSION,
      );
      expect(guide).toContain('Detected 2 hook managers (.pre-commit-config.yaml, lefthook.yml). Add the check to one of them.');
      expect(guide).toContain('- id: promptci');
      expect(guide).toContain('pre-commit:\n  commands:');
      expect(guide).not.toContain('Husky');
    });

    it('falls back to a plain git hook, and points at the docs, when none is detected', () => {
      const guide = renderPreCommitGuide([], VERSION);
      expect(guide).toContain('No hook manager detected');
      expect(guide).toContain('Plain git hook: Add to .git/hooks/pre-commit');
      expect(guide).toContain('Docs/cli-reference.md#pre-commit-hooks');
    });
  });

  describe('runInitPreCommit', () => {
    it.each([
      ['no manager', {}],
      ['the pre-commit framework', { '.pre-commit-config.yaml': 'repos: []\n' }],
      ['Husky', { '.husky/pre-commit': 'npm test\n' }],
      ['Lefthook', { 'lefthook.yml': 'pre-commit:\n  commands: {}\n' }],
      ['a plain git hook', { '.git/hooks/pre-commit': '#!/bin/sh\nnpm test\n' }],
      [
        'several managers',
        { '.pre-commit-config.yaml': 'repos: []\n', '.husky/pre-commit': 'npm test\n', 'lefthook.yml': '' },
      ],
    ] as [string, Record<string, string>][])('prints and writes nothing with %s', async (_name, files) => {
      await write(root, { 'AGENTS.md': '# Agents\n', 'package.json': '{"name":"x"}\n', ...files });
      const before = await snapshot(root);

      await runInitPreCommit(root, VERSION);

      expect(await snapshot(root)).toEqual(before);
      // In particular, not the config a plain `init` creates.
      await expect(fs.access(path.join(root, '.promptci'))).rejects.toThrow();
      expect(printed).toContain('review-diff --working-tree --fail-on-regression');
      expect(printed).toContain(VERSION);
    });

    it('detects from a subdirectory of the repository', async () => {
      await write(root, { '.husky/pre-commit': 'npm test\n', 'packages/app/index.js': '' });
      await runInitPreCommit(path.join(root, 'packages', 'app'), VERSION);
      expect(printed).toContain('Husky: Add to .husky/pre-commit');
    });
  });
});
