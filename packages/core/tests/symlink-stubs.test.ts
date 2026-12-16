/**
 * #379: a committed symlink checked out without symlink support (Windows with
 * `core.symlinks = false`) is a small file holding its target. These tests make
 * such stubs with plain files plus a git index entry of mode 120000, so they run
 * on every platform without the privilege to create a real link.
 *
 * examples/fixture-symlink-stubs-clean commits real links (a stub on such a
 * Windows checkout, a link elsewhere): nothing there may be reported.
 * examples/fixture-symlink-stubs holds the near misses that must still be.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { parseSections } from '../src/scanner.js';
import { RepoTree } from '../src/repo-tree.js';
import { discoverAiConfigFiles } from '../src/ai-config.js';
import { detectAgentPractices } from '../src/agent-practices.js';
import { linkStubTarget } from '../src/git-symlinks.js';
import { buildLoadModel } from '../src/load-model.js';
import { detectEffectiveContext } from '../src/effective-context.js';
import type { FileType, InstructionFile } from '../src/types.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const CHECKED = /^(?:per-file-behavior|per-file-behavioral-gap|dead-ref|ai-config-skill-no-frontmatter|loader-claude-agents-md-not-read)-/;

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** A git repository with the given plain files; `links` are written as stubs and indexed as mode 120000. */
function repoWith(files: Record<string, string>, links: Record<string, string> = {}): string {
  const repo = makeTempRepo('promptci-link-stubs-');
  tempDirs.push(repo);
  git(repo, 'init', '-q');
  git(repo, 'config', 'core.symlinks', 'false');
  for (const [rel, content] of Object.entries(files)) {
    writeFile(repo, rel, content);
    git(repo, 'add', '--', rel);
  }
  for (const [rel, target] of Object.entries(links)) {
    writeFile(repo, rel, target);
    const blob = git(repo, 'hash-object', '-w', '--', rel);
    git(repo, 'update-index', '--add', '--cacheinfo', `120000,${blob},${rel}`);
  }
  return repo;
}

function synthetic(rel: string, content: string, fileType: FileType, aliasOf?: string): InstructionFile {
  const p = `/repo/${rel}`;
  return {
    path: p,
    relativePath: rel,
    fileType,
    content,
    sections: parseSections(content, p, rel),
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
    ...(aliasOf !== undefined ? { aliasOf } : {}),
  };
}

describe('examples/fixture-symlink-stubs-clean', () => {
  it('reports nothing through a linked file or directory', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: path.join(EXAMPLES, 'fixture-symlink-stubs-clean') });
    expect(report.issues.filter((i) => CHECKED.test(i.id)).map((i) => i.title)).toEqual([]);
  });
});

describe('examples/fixture-symlink-stubs', () => {
  it('still reports each near miss', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: path.join(EXAMPLES, 'fixture-symlink-stubs') });
    const titles = report.issues.filter((i) => CHECKED.test(i.id)).map((i) => `${i.title} | ${i.evidence[0]}`);
    expect(titles).toEqual(expect.arrayContaining([
      // A real skill without frontmatter, and a one-line file git tracks as a regular file.
      'Skill is missing YAML frontmatter | First line: # Release notes',
      'Skill is missing YAML frontmatter | First line: ../../../.agents/skills/tidy/SKILL.md',
      // A path through a regular file, and a path to nothing.
      'Broken file reference: SKILL.md | Reference: `skills/plain/SKILL.md`',
      'Broken file reference: SKILL.md | Reference: `skills/gone/SKILL.md`',
      // #394: the linked CLAUDE.md is a memory file, and the AGENTS.md it links to names only itself.
      'Claude Code may not read this AGENTS.md | pkg/AGENTS.md is not loaded by Claude Code; Claude memory files: CLAUDE.md',
    ]));
    // #410: the linked CLAUDE.md is the AGENTS.md Codex reads in the same directory, so a rule a
    // repository-wide file states and it lacks is the repository's gap, not this file's.
    expect(titles.filter((t) => t.includes('in CLAUDE.md |'))).toEqual([]);
    expect(titles).toHaveLength(5);
  });
});

describe('RepoTree follows a link stub like the link', () => {
  const files = { '.agents/skills/tidy/SKILL.md': '# Tidy\n' };

  it('resolves a path through a stub that git records as a symlink', () => {
    const repo = repoWith(files, { 'plugin/skills/tidy': '../../.agents/skills/tidy' });
    const tree = new RepoTree(repo);
    expect(tree.isFile('plugin/skills/tidy/SKILL.md')).toBe(true);
    expect(tree.readText('plugin/skills/tidy/SKILL.md')).toEqual({ state: 'found', content: '# Tidy\n' });
  });

  it('does not follow the same text in a file git tracks as a regular file', () => {
    const repo = repoWith({ ...files, 'plugin/skills/tidy': '../../.agents/skills/tidy' });
    expect(new RepoTree(repo).isFile('plugin/skills/tidy/SKILL.md')).toBe(false);
  });

  it('does not follow a stub out of the repository', () => {
    const repo = repoWith(files, { 'plugin/skills/tidy': '../../../outside' });
    expect(new RepoTree(repo).lookup('plugin/skills/tidy/SKILL.md')).toEqual({ state: 'outside' });
  });

  it('does not follow it without a git repository', () => {
    const repo = makeTempRepo('promptci-link-stubs-');
    tempDirs.push(repo);
    writeFile(repo, '.agents/skills/tidy/SKILL.md', '# Tidy\n');
    writeFile(repo, 'plugin/skills/tidy', '../../.agents/skills/tidy');
    expect(new RepoTree(repo).isFile('plugin/skills/tidy/SKILL.md')).toBe(false);
  });
});

describe('agent config discovery skips a link stub, as it skips the link', () => {
  it('lists the real skill and a regular one-line file, not the stub', () => {
    const repo = repoWith(
      { '.agents/skills/tidy/SKILL.md': '---\nname: tidy\n---\n', '.claude/skills/pointer/SKILL.md': '../../../.agents/skills/tidy/SKILL.md' },
      { '.claude/skills/tidy/SKILL.md': '../../../.agents/skills/tidy/SKILL.md' },
    );
    expect(discoverAiConfigFiles(repo).skills).toEqual(['.agents/skills/tidy/SKILL.md', '.claude/skills/pointer/SKILL.md']);
  });
});

describe('linkStubTarget', () => {
  it.each([
    ['AGENTS.md', 'AGENTS.md'],
    ['\uFEFF../AGENTS.md\n', '../AGENTS.md'],
    ['two words', undefined],
    ['a\nb', undefined],
    ['/etc/passwd', undefined],
    ['C:/x', undefined],
    ['dir\\file', undefined],
    ['', undefined],
  ])('%j -> %j', (content, expected) => {
    expect(linkStubTarget(content)).toBe(expected);
  });
});

describe('per-file behavior checks and symlinked memory files', () => {
  const GUIDANCE = 'Before finishing, run the test suite.\n';
  const NOTES = '# Notes\n\nPages are plain Markdown.\n';
  const ids = (files: InstructionFile[], aliases: InstructionFile[] = []) =>
    detectAgentPractices(files, aliases).filter((i) => CHECKED.test(i.id)).map((i) => `${i.title} | ${i.evidence[1] ?? ''}`);

  it('treats a nested CLAUDE.md as inheriting a symlinked root CLAUDE.md', () => {
    const files = [synthetic('AGENTS.md', GUIDANCE, 'agents'), synthetic('docs/AGENTS.md', NOTES, 'agents')];
    const aliases = [synthetic('CLAUDE.md', GUIDANCE, 'claude', 'AGENTS.md'), synthetic('docs/CLAUDE.md', NOTES, 'claude', 'docs/AGENTS.md')];
    expect(ids(files, aliases)).toEqual([]);
  });

  it('still reports the nested CLAUDE.md when no root CLAUDE.md exists (near miss)', () => {
    const files = [synthetic('AGENTS.md', GUIDANCE, 'agents'), synthetic('docs/AGENTS.md', NOTES, 'agents')];
    const aliases = [synthetic('docs/CLAUDE.md', NOTES, 'claude', 'docs/AGENTS.md')];
    expect(ids(files, aliases)).toEqual(['No behavioral guidance in docs/CLAUDE.md | Some behavioral guidance appears in AGENTS.md.']);
  });

  // Repositories without links keep main's behaviour (second-pass review of #383).
  it('still measures a root CLAUDE.md against a subdirectory AGENTS.md with the rules', () => {
    const files = [synthetic('CLAUDE.md', NOTES, 'claude'), synthetic('pkg/AGENTS.md', GUIDANCE, 'agents')];
    expect(ids(files)).toEqual(['No behavioral guidance in CLAUDE.md | Some behavioral guidance appears in pkg/AGENTS.md.']);
  });

  it('still takes a README as the source of a rule a root CLAUDE.md lacks', () => {
    const unsure = 'If in doubt, ask before editing.\n';
    const files = [synthetic('CLAUDE.md', GUIDANCE, 'claude'), synthetic('README.md', unsure, 'readme')];
    expect(ids(files)).toEqual(['No change suggested: "ask when unsure" is not in CLAUDE.md | Guidance defined in README.md.']);
  });
});

describe('#394: a symlinked CLAUDE.md is a Claude memory file for the AGENTS.md loader check', () => {
  const LOADER = /^loader-claude-agents-md-not-read-/;
  const ROOT_NAMES_PKG = '# Service\n\nRead `pkg/AGENTS.md` before changing anything under `pkg/`.\n';
  const ROOT_NAMES_ITSELF = '# Service\n\nKeep this AGENTS.md current when the layout changes.\n';
  const PKG = '# Package\n\nThe package builds on its own.\n';
  const loaderFindings = (files: InstructionFile[], aliases: InstructionFile[]) =>
    detectEffectiveContext(buildLoadModel(files, aliases)).filter((i) => LOADER.test(i.id)).map((i) => i.evidence[0]);

  it('reads a stub git records as mode 120000 through the file it links to', async () => {
    const repo = repoWith({ 'AGENTS.md': ROOT_NAMES_PKG, 'pkg/AGENTS.md': PKG }, { 'CLAUDE.md': 'AGENTS.md' });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: repo });
    expect(report.issues.filter((i) => LOADER.test(i.id))).toEqual([]);
  });

  it('still reports a nested AGENTS.md the linked file does not name (near miss)', async () => {
    const repo = repoWith({ 'AGENTS.md': ROOT_NAMES_ITSELF, 'pkg/AGENTS.md': PKG }, { 'CLAUDE.md': 'AGENTS.md' });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: repo });
    expect(report.issues.filter((i) => LOADER.test(i.id)).map((i) => i.evidence[0])).toEqual([
      'pkg/AGENTS.md is not loaded by Claude Code; Claude memory files: CLAUDE.md',
    ]);
  });

  it('treats a link the same with no git index at all (a real symlink is an alias too)', () => {
    const files = [synthetic('AGENTS.md', ROOT_NAMES_PKG, 'agents'), synthetic('pkg/AGENTS.md', PKG, 'agents')];
    expect(loaderFindings(files, [synthetic('CLAUDE.md', ROOT_NAMES_PKG, 'claude', 'AGENTS.md')])).toEqual([]);
    const itself = [synthetic('AGENTS.md', ROOT_NAMES_ITSELF, 'agents'), synthetic('pkg/AGENTS.md', PKG, 'agents')];
    expect(loaderFindings(itself, [synthetic('CLAUDE.md', ROOT_NAMES_ITSELF, 'claude', 'AGENTS.md')])).toEqual([
      'pkg/AGENTS.md is not loaded by Claude Code; Claude memory files: CLAUDE.md',
    ]);
  });

  it('needs the whole path, read from the file the link points to', () => {
    const pkg = synthetic('pkg/AGENTS.md', PKG, 'agents');
    const withRoot = (text: string) =>
      loaderFindings([synthetic('AGENTS.md', text, 'agents'), pkg], [synthetic('CLAUDE.md', text, 'claude', 'AGENTS.md')]);
    expect(withRoot('Read ./pkg/AGENTS.md first.\n')).toEqual([]);
    // Another file whose path ends the same way does not name it.
    expect(withRoot('Read `other-pkg/AGENTS.md` first.\n')).toHaveLength(1);
    expect(withRoot('Read `docs/pkg/AGENTS.md` first.\n')).toHaveLength(1);
    // A link in a subdirectory: its text is the root file's, so `pkg/AGENTS.md` means the root one,
    // not tools/pkg/AGENTS.md.
    const nested = synthetic('tools/pkg/AGENTS.md', PKG, 'agents');
    const root = synthetic('AGENTS.md', ROOT_NAMES_PKG, 'agents');
    const link = synthetic('tools/CLAUDE.md', ROOT_NAMES_PKG, 'claude', 'AGENTS.md');
    expect(loaderFindings([root, nested], [link])).toEqual([
      'tools/pkg/AGENTS.md is not loaded by Claude Code; Claude memory files: tools/CLAUDE.md',
    ]);
  });

  it('keeps the rule for a real CLAUDE.md: naming AGENTS.md at all keeps it silent', () => {
    const files = [
      synthetic('CLAUDE.md', 'See AGENTS.md for the shared rules.\n', 'claude'),
      synthetic('AGENTS.md', ROOT_NAMES_ITSELF, 'agents'),
      synthetic('pkg/AGENTS.md', PKG, 'agents'),
    ];
    expect(loaderFindings(files, [])).toEqual([]);
  });
});

describe('a file is a link stub only when an index read in full says so', () => {
  const SKILLS = { '.agents/skills/tidy/SKILL.md': '---\nname: tidy\n---\n', '.claude/skills/todo/SKILL.md': 'TODO' };
  const STUB = { '.claude/skills/tidy/SKILL.md': '../../../.agents/skills/tidy/SKILL.md' };

  it('reads a version 4 index git wrote', () => {
    const repo = repoWith(SKILLS, STUB);
    git(repo, 'update-index', '--index-version', '4');
    expect(discoverAiConfigFiles(repo).skills).toEqual(['.agents/skills/tidy/SKILL.md', '.claude/skills/todo/SKILL.md']);
  });

  it.each([
    ['a version 4 index', (repo: string) => git(repo, 'update-index', '--index-version', '4')],
    ['a split index', (repo: string) => git(repo, 'update-index', '--split-index')],
    ['no index', (repo: string) => fs.rmSync(path.join(repo, '.git', 'index'))],
  ])('keeps a one-line real SKILL.md with core.symlinks = false and %s', (_label, alter) => {
    const repo = repoWith(SKILLS);
    alter(repo);
    expect(discoverAiConfigFiles(repo).skills).toEqual(['.agents/skills/tidy/SKILL.md', '.claude/skills/todo/SKILL.md']);
  });

  it('treats a stub as a plain file when the index is split (unread), rather than guess', () => {
    const repo = repoWith(SKILLS, STUB);
    git(repo, 'update-index', '--split-index');
    expect(discoverAiConfigFiles(repo).skills).toContain('.claude/skills/tidy/SKILL.md');
  });
});
