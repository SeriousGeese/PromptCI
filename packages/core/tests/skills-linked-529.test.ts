/**
 * #529: a SKILL.md that is a link (or a link stub on a checkout without link support) is judged
 * by the skills check when the scan read it, under the link's name. One text is judged once: a
 * link to a skill that is itself judged adds nothing, and two links to one file are one skill.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { detectSkills } from '../src/skills-detector.js';
import { canSymlink, ctx, makeTempRepo, trySymlink, writeFile } from './ai-config-helpers.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRIGGER = path.resolve(HERE, '../../../examples/fixture-skill-linked');
const CLEAN = path.resolve(HERE, '../../../examples/fixture-skill-linked-clean');

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function repo(): string {
  const dir = makeTempRepo('promptci-skills-529-');
  tempDirs.push(dir);
  return dir;
}

const front = (name: string): string => `---\nname: ${name}\ndescription: Fill in and merge PDF forms when asked.\n---\n\n# PDF\n`;
const NO_FRONTMATTER = '# PDF\n\nFill in the form.\n';
const LINK = '.claude/skills/pdf/SKILL.md';

/** `path | title` for each finding, with repo-relative paths. */
function findings(root: string, issues: ReturnType<typeof detectSkills>): string[] {
  const rel = (p: string): string => path.relative(root, p).split(path.sep).join('/');
  return issues.map((i) => `${i.filePaths.map(rel).join(',')} | ${i.title}`).sort();
}

/** The link as a checkout without link support holds it: a small file with the target, mode 120000 in the index. */
function stubRepo(files: Record<string, string>, links: Record<string, string>): string {
  const dir = repo();
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('config', 'core.symlinks', 'false');
  for (const [rel, content] of Object.entries(files)) {
    writeFile(dir, rel, content);
    git('add', '--', rel);
  }
  for (const [rel, target] of Object.entries(links)) {
    writeFile(dir, rel, target);
    const blob = git('hash-object', '-w', '--', rel);
    git('update-index', '--add', '--cacheinfo', `120000,${blob},${rel}`);
  }
  return dir;
}

describe('fixture-skill-linked and its clean twin (#529)', () => {
  const skillFindings = async (root: string) => (await scan({ checks: DEAD_REF_CHECKS, repoPath: root })).issues.filter((i) => i.id.startsWith('ai-config-skill-'));

  it('reports the missing script once, under the link name, as an unscored hint', async () => {
    const found = await skillFindings(TRIGGER);
    expect(findings(TRIGGER, found)).toEqual(['.claude/skills/triage/SKILL.md | Skill references a bundled file that does not exist']);
    expect(found[0]!.tags).toContain('unscored');
    expect(found[0]!.evidence).toContain('Reference: scripts/collect.sh');
  });

  it('reports nothing when the script sits beside the file the link points at', async () => {
    expect(await skillFindings(CLEAN)).toEqual([]);
  });
});

describe('a linked SKILL.md is judged under the link name (#529)', () => {
  it('a link stub to a file outside the skill locations', async () => {
    const dir = stubRepo({ 'shared/pdf.md': NO_FRONTMATTER }, { [LINK]: '../../../shared/pdf.md' });
    expect(findings(dir, detectSkills(await ctx(dir)))).toEqual([`${LINK} | Skill is missing YAML frontmatter`]);
  });

  it.skipIf(!canSymlink)('a real link to a file outside the skill locations', async () => {
    const dir = repo();
    writeFile(dir, 'shared/pdf.md', NO_FRONTMATTER);
    expect(trySymlink('../../../shared/pdf.md', path.join(dir, LINK))).toBe(true);
    expect(findings(dir, detectSkills(await ctx(dir)))).toEqual([`${LINK} | Skill is missing YAML frontmatter`]);
  });

  it('a link to a well-formed skill text reports nothing', async () => {
    const dir = stubRepo({ 'shared/pdf.md': front('pdf') }, { [LINK]: '../../../shared/pdf.md' });
    expect(detectSkills(await ctx(dir))).toEqual([]);
  });

  it('the name is compared with the directory of the link, where an agent finds the skill', async () => {
    const dir = stubRepo({ 'shared/forms.md': front('forms') }, { [LINK]: '../../../shared/forms.md' });
    expect(findings(dir, detectSkills(await ctx(dir)))).toEqual([`${LINK} | Skill \`name\` does not match its directory`]);
  });

  it('an excluded link is not judged', async () => {
    const dir = stubRepo({ 'shared/pdf.md': NO_FRONTMATTER }, { [LINK]: '../../../shared/pdf.md' });
    expect(detectSkills(await ctx(dir, { exclude: ['.claude/skills/pdf/**'] }))).toEqual([]);
  });

  it('a link whose target is missing is not judged', async () => {
    const dir = stubRepo({}, { [LINK]: '../../../shared/gone.md' });
    expect(detectSkills(await ctx(dir))).toEqual([]);
  });
});

describe('one text is judged once (#529)', () => {
  it('a link to a skill that is itself judged adds nothing', async () => {
    const dir = stubRepo(
      { '.claude/skills/real/SKILL.md': NO_FRONTMATTER },
      { '.claude/skills/twin/SKILL.md': '../real/SKILL.md' },
    );
    expect(findings(dir, detectSkills(await ctx(dir)))).toEqual(['.claude/skills/real/SKILL.md | Skill is missing YAML frontmatter']);
  });

  it.skipIf(!canSymlink)('a real link to a judged skill adds nothing', async () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/real/SKILL.md', NO_FRONTMATTER);
    expect(trySymlink('../real/SKILL.md', path.join(dir, '.claude/skills/twin/SKILL.md'))).toBe(true);
    expect(findings(dir, detectSkills(await ctx(dir)))).toEqual(['.claude/skills/real/SKILL.md | Skill is missing YAML frontmatter']);
  });

  it('a link to a skill in another skill location adds nothing', async () => {
    const dir = stubRepo(
      { '.agents/skills/pdf/SKILL.md': NO_FRONTMATTER },
      { [LINK]: '../../../.agents/skills/pdf/SKILL.md' },
    );
    expect(findings(dir, detectSkills(await ctx(dir)))).toEqual(['.agents/skills/pdf/SKILL.md | Skill is missing YAML frontmatter']);
  });

  it('two links to one file are judged once, under the first name in path order', async () => {
    const dir = stubRepo(
      { 'shared/pdf.md': NO_FRONTMATTER },
      { '.claude/skills/b/SKILL.md': '../../../shared/pdf.md', '.claude/skills/a/SKILL.md': '../../../shared/pdf.md' },
    );
    expect(findings(dir, detectSkills(await ctx(dir)))).toEqual(['.claude/skills/a/SKILL.md | Skill is missing YAML frontmatter']);
  });
});

describe('paths in a linked skill (#529)', () => {
  const body = (name: string): string => `${front(name)}\nRun \`scripts/run.py\`.\n`;
  const dead = (issues: ReturnType<typeof detectSkills>) => issues.filter((i) => i.title.includes('bundled file'));

  it('a path that resolves beside the link is not reported', async () => {
    const dir = stubRepo({ 'shared/pdf.md': body('pdf'), '.claude/skills/pdf/scripts/run.py': 'print(1)\n' }, { [LINK]: '../../../shared/pdf.md' });
    expect(dead(detectSkills(await ctx(dir)))).toEqual([]);
  });

  it('a path that resolves beside the file the link points at is not reported', async () => {
    const dir = stubRepo({ 'shared/pdf.md': body('pdf'), 'shared/scripts/run.py': 'print(1)\n' }, { [LINK]: '../../../shared/pdf.md' });
    expect(dead(detectSkills(await ctx(dir)))).toEqual([]);
  });

  it('a path that resolves from neither place is reported under the link name', async () => {
    const dir = stubRepo({ 'shared/pdf.md': body('pdf') }, { [LINK]: '../../../shared/pdf.md' });
    expect(findings(dir, dead(detectSkills(await ctx(dir))))).toEqual([`${LINK} | Skill references a bundled file that does not exist`]);
  });
});
