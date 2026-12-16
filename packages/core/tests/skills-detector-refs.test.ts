/**
 * pcic-0r0: skill file references resolve beside the skill OR from the repo
 * root, leading-slash references mean repo root, and the structural skill
 * checks cover every skill location (.claude/, .agents/skills/, plugins).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { detectSkills, extractFileRefs } from '../src/skills-detector.js';
import { createGitIgnoreChecker } from '../src/gitignore.js';
import { RepoTree } from '../src/repo-tree.js';
import { scan } from '../src/scan.js';
import { makeTempRepo, writeFile, ctx } from './ai-config-helpers.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../examples/fixture-path-references',
);

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function repo(): string {
  const dir = makeTempRepo('promptci-skillrefs-');
  cleanups.push(dir);
  return dir;
}

const FRONTMATTER = ['---', 'name: demo', 'description: Demonstrates skill reference resolution rules', '---'];

function skill(dir: string, body: string[], rel = '.claude/skills/demo/SKILL.md'): void {
  writeFile(dir, rel, [...FRONTMATTER, ...body].join('\n'));
}

async function deadRefs(dir: string): Promise<string[]> {
  return detectSkills(await ctx(dir))
    .filter((i) => i.title.includes('bundled file'))
    .flatMap((i) => i.evidence.filter((e) => e.startsWith('Reference: ')).map((e) => e.slice('Reference: '.length)))
    .sort();
}

describe('skill references resolve from the skill directory or the repo root', () => {
  it.each(['.claude/skills/demo/SKILL.md', '.agents/skills/demo/SKILL.md'])(
    'does not flag repo-root-relative paths (%s)',
    async (rel) => {
      const dir = repo();
      writeFile(dir, 'Docs/contract.md', '# contract');
      writeFile(dir, '.github/workflows/ci.yml', 'name: ci');
      writeFile(dir, 'src/app/page.tsx', 'export default function Page() { return null; }');
      skill(dir, ['See `Docs/contract.md`, `.github/workflows/ci.yml` and [page](src/app/page.tsx).'], rel);
      expect(await deadRefs(dir)).toEqual([]);
    },
  );

  it('still resolves bundled files beside the skill', async () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/demo/scripts/run.py', 'print(1)');
    skill(dir, ['Run `scripts/run.py` first.']);
    expect(await deadRefs(dir)).toEqual([]);
  });

  it('flags a reference that resolves from neither place, and says so', async () => {
    const dir = repo();
    skill(dir, ['Read `Docs/gone.md`.']);
    const finding = detectSkills(await ctx(dir)).find((i) => i.title.includes('bundled file'));
    expect(finding).toBeDefined();
    expect(finding!.summary).toContain('skill directory or the repository root');
    expect(finding!.evidence.join(' ')).toContain('.claude/skills/demo/Docs/gone.md');
    expect(finding!.evidence.join(' ')).toContain('Docs/gone.md');
  });

  it('does not treat .claude/ as a plugin root', async () => {
    const dir = repo();
    writeFile(dir, '.claude/scripts/deploy.sh', '#!/bin/sh');
    skill(dir, ['Run `scripts/deploy.sh`.']);
    expect(await deadRefs(dir)).toEqual(['scripts/deploy.sh']);
  });

  it('resolves a plugin skill against its plugin root too', async () => {
    const dir = repo();
    writeFile(dir, 'plugins/p/scripts/tool.sh', '#!/bin/sh');
    skill(dir, ['Run `scripts/tool.sh`.'], 'plugins/p/skills/demo/SKILL.md');
    expect(await deadRefs(dir)).toEqual([]);
  });
});

describe('leading-slash references are repo-root-relative', () => {
  it('does not flag an existing /Docs/x.md', async () => {
    const dir = repo();
    writeFile(dir, 'Docs/contract.md', '# contract');
    skill(dir, ['Read `/Docs/contract.md` and [ci](/Docs/contract.md).']);
    expect(await deadRefs(dir)).toEqual([]);
  });

  it('flags /Docs/gone.md when Docs/ exists but the file does not', async () => {
    const dir = repo();
    writeFile(dir, 'Docs/contract.md', '# contract');
    skill(dir, ['Read `/Docs/gone.md`.']);
    const finding = detectSkills(await ctx(dir)).find((i) => i.title.includes('bundled file'));
    expect(finding).toBeDefined();
    expect(finding!.summary).toContain('from the repository root');
    expect(await deadRefs(dir)).toEqual(['/Docs/gone.md']);
  });

  it('ignores a leading-slash path under a well-known OS root (system path)', async () => {
    const dir = repo();
    skill(dir, [
      'Logs go to `/var/log/app/output.log`; the binary is `/usr/local/bin/tool.sh`.',
      'Config: `/etc/app/app.conf.yaml`, `/Users/me/x.json`, `/home/me/y.json`, `/tmp/z.json`.',
    ]);
    expect(await deadRefs(dir)).toEqual([]);
  });

  it('checks a leading-slash path even when its top directory no longer exists (renamed/deleted)', async () => {
    const dir = repo();
    writeFile(dir, 'Docs/contract.md', '# contract');
    skill(dir, ['See `/docs-old/guide.md`.']);
    expect(await deadRefs(dir)).toEqual(['/docs-old/guide.md']);
  });

  it('extractFileRefs keeps leading-slash paths and still drops URLs and protocol-relative links', () => {
    const refs = extractFileRefs('`/Docs/a.md` [b](//cdn.example.com/x.js) [c](https://e.com/y.md) `C:\\x\\y.md`');
    expect(refs.map((r) => r.ref)).toEqual(['/Docs/a.md']);
  });
});

describe('paths that are not part of a checkout are not dead references', () => {
  it('skips home-directory, .git and prohibition references', async () => {
    const dir = repo();
    skill(dir, [
      'Token in `~/.tool/token.json` or `$HOME/.tool/config.yaml`.',
      'Cache in `.git/tool/cache.json`.',
      'Never commit `state/local.json`; do not stage `out/report.html`.',
    ]);
    expect(await deadRefs(dir)).toEqual([]);
  });

  it.each([
    'Do not edit generated files; run `scripts/regen.py` instead.',
    "Don't forget to update `docs/CHANGELOG.md`.",
    'Never skip `scripts/validate.sh` before merging.',
    'Avoid the old flow; follow `Docs/new-flow.md`.',
    'You should not commit early; read `docs/policy.md` first.',
    'Run `scripts/regen.py`.',
  ])('still checks a ref on a line that merely contains a prohibition: %s', async (body) => {
    const dir = repo();
    skill(dir, [body]);
    expect(await deadRefs(dir)).toHaveLength(1);
  });

  it.each([
    'Never commit `out/report.html`.',
    "Don't stage `out/report.html` or `out/other.html`.",
    'You must not check in `out/report.html`.',
    'Never ever push `out/report.html`',
    'Do not accidentally add the local `out/report.html` file.',
  ])('skips a file the line forbids committing: %s', async (body) => {
    const dir = repo();
    skill(dir, [body]);
    expect(await deadRefs(dir)).toEqual([]);
  });

  it('skips a path under a shell variable, the issue repro (#345)', async () => {
    const dir = repo();
    skill(dir, ['Set `RUN=$(mktemp -d)` first, then tail the log at `$RUN/session.log`.'], '.agents/skills/demo/SKILL.md');
    expect(await deadRefs(dir)).toEqual([]);
  });

  it.each([
    '`$RUN/session.log`',
    '`$OUT_DIR/report.json`',
    '`$1/input.txt`',
    '`$(pwd)/build.log`',
    '`$env:TEMP/run.log`',
    '`%TEMP%/run.log`',
    '`~alice/notes/todo.md`',
    '[the log]($RUN/session.md)',
  ])('skips a path that starts with a run-time expansion: %s (#345)', async (ref) => {
    const dir = repo();
    skill(dir, [`Then read ${ref}.`]);
    expect(await deadRefs(dir)).toEqual([]);
  });

  it('still flags literal misses beside a run-time path, including a `$` that does not lead (#345)', async () => {
    const dir = repo();
    skill(dir, ['Tail `$RUN/session.log`, run `scripts/run.sh` and read `docs/$weird.md`.']);
    expect(await deadRefs(dir)).toEqual(['docs/$weird.md', 'scripts/run.sh']);
  });

  it('skips files the repository ignores (root and nested .gitignore)', async () => {
    const dir = repo();
    writeFile(dir, '.gitignore', '*.db\n/data/\n');
    writeFile(dir, '.beads/.gitignore', 'issues.jsonl\n');
    writeFile(dir, 'data/.keep', '');
    skill(dir, ['Reads `.beads/issues.jsonl`, `var/app.db` and `/data/app.sqlite`, plus `docs/gone.md`.']);
    expect(await deadRefs(dir)).toEqual(['docs/gone.md']);
  });
});

describe('a missing frontmatter block is a portability hint', () => {
  it('is info severity and names Codex and the spec rather than claiming the skill will not load', async () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/demo/SKILL.md', '# no frontmatter');
    const finding = detectSkills(await ctx(dir)).find((i) => i.title.includes('missing YAML frontmatter'));
    expect(finding).toBeDefined();
    expect(finding!.severity).toBe('info');
    expect(finding!.tags).toContain('unscored');
    expect(finding!.summary).toContain('Codex');
    expect(finding!.summary).not.toContain('will not load');
  });
});

describe('structural skill checks cover every skill location', () => {
  it('audits .agents/skills and plugin skills, not just .claude/', async () => {
    const dir = repo();
    writeFile(dir, '.agents/skills/a/SKILL.md', '# no frontmatter');
    writeFile(dir, 'skills/b/SKILL.md', '---\nname: other\ndescription: Mismatched name and directory\n---\nbody');
    writeFile(dir, 'plugins/p/skills/c/SKILL.md', '---\nname: c\n---\nbody');
    const titles = detectSkills(await ctx(dir)).map((i) => i.title).sort();
    expect(titles).toEqual([
      'Skill `name` does not match its directory',
      'Skill frontmatter is missing `description`',
      'Skill is missing YAML frontmatter',
    ]);
  });
});

describe('createGitIgnoreChecker', () => {
  function checker(files: Record<string, string>): (p: string) => boolean {
    const dir = repo();
    for (const [rel, content] of Object.entries(files)) writeFile(dir, rel, content);
    // pcic-e6xa: the checker reads its `.gitignore` files through the scan's tree.
    return createGitIgnoreChecker(new RepoTree(dir));
  }

  // [.gitignore content, path, what git does]. Escapes, braces and extglobs are
  // literal in gitignore; a leading `!` after a backslash is NOT a negation.
  it.each<[string, string, boolean]>([
    ['\\!important.txt', 'docs/gone.md', false],
    ['\\!important.txt', '!important.txt', true],
    ['\\#file.md', '#file.md', true],
    ['#notacomment', 'x.md', false],
    ['{docs,src}', 'docs/gone.md', false],
    ['{docs,src}', '{docs,src}/x.md', true],
    ['+(a|b).md', 'a.md', false],
    ['+(a|b).md', '+(a|b).md', true],
    ['!(x).md', 'y.md', false],
    ['@(docs)', 'docs/gone.md', false],
    ['foo/**', 'foo/bar.md', true],
    ['foo/**', 'foo', false],
    ['**/baz.md', 'a/b/baz.md', true],
    ['**/baz.md', 'baz.md', true],
    ['a/**/b', 'a/b', true],
    ['a/**/b', 'a/x/y/b', true],
    ['doc/**/*.pdf', 'doc/a/b/x.pdf', true],
    ['[Dd]ebug/', 'src/Debug/x.cs', true],
    ['[!a]x.md', 'bx.md', true],
    ['[!a]x.md', 'ax.md', false],
    ['?.md', 'a.md', true],
    ['?.md', 'ab.md', false],
    ['*.log', 'logs.log/keep.md', true],
    ['foo\\ ', 'foo /x.md', true],
    ['/*\n!/docs', 'docs/gone.md', false],
    ['*.md\n!docs/*.md', 'docs/gone.md', false],
    ['*', 'docs/gone.md', true],
    ['[', 'x.md', false], // malformed class is skipped, not thrown on
  ])('git semantics: rules %j, path %s -> ignored=%s', (rules, p, expected) => {
    expect(checker({ '.gitignore': rules })(p)).toBe(expected);
  });

  it('lets a nested !negation re-include a file ignored by the root', () => {
    const ignored = checker({ '.gitignore': '*.md\n', 'sub/.gitignore': '!keep.md\n' });
    expect(ignored('sub/keep.md')).toBe(false);
    expect(ignored('sub/other.md')).toBe(true);
  });

  it('matches basename globs at any depth, anchored paths, and directory rules', () => {
    const ignored = checker({ '.gitignore': '*.log\n/build\nnode_modules/\ndocs/*.tmp\n# comment\n' });
    expect(ignored('a/b/c.log')).toBe(true);
    expect(ignored('build/out.js')).toBe(true);
    expect(ignored('src/build/out.js')).toBe(false); // anchored to the root
    expect(ignored('pkg/node_modules/x/y.js')).toBe(true);
    expect(ignored('docs/scratch.tmp')).toBe(true);
    expect(ignored('docs/nested/scratch.tmp')).toBe(false);
    expect(ignored('src/index.ts')).toBe(false);
  });

  it('honors negation and does not re-include under an ignored directory', () => {
    const ignored = checker({ '.gitignore': '*.env\n!keep.env\nvendor/\n!vendor/lib.js\n' });
    expect(ignored('a.env')).toBe(true);
    expect(ignored('keep.env')).toBe(false);
    expect(ignored('vendor/lib.js')).toBe(true);
  });

  it('applies a nested .gitignore only below its own directory', () => {
    const ignored = checker({ 'sub/.gitignore': 'secret.txt\n' });
    expect(ignored('sub/secret.txt')).toBe(true);
    expect(ignored('sub/deep/secret.txt')).toBe(true);
    expect(ignored('secret.txt')).toBe(false);
  });

  it('treats a repo with no .gitignore as ignoring nothing', () => {
    expect(checker({})('anything/at/all.txt')).toBe(false);
  });
});

describe('fixture-path-references', () => {
  it('reports only the genuinely broken references: one in CLAUDE.md, one in a skill', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: FIXTURE, projectType: 'typescript' });
    const broken = report.issues.filter((i) => i.category === 'structure' && i.title.startsWith('Broken file reference'));
    expect(broken.map((i) => i.title)).toEqual(['Broken file reference: missing-guide.md']);

    const skillRefs = report.issues.filter((i) => i.title.includes('bundled file'));
    expect(skillRefs).toHaveLength(1);
    expect(skillRefs[0]!.evidence.join(' ')).toContain('references/gone.md');
  });
});
