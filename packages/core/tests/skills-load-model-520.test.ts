/**
 * #520: the skills detector judges the SKILL.md text the scan read, not a second read from disk.
 * Which files it judges came through unchanged (`aiConfig.skills`: every skill location, the
 * scan's `exclude`, the size cap), so these cases pin that the move changed no finding. Since
 * #529 a linked SKILL.md the scan read is judged too: skills-linked-529.test.ts.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { detectSkills } from '../src/skills-detector.js';
import { MAX_FILE_SIZE } from '../src/discovery.js';
import { canSymlink, ctx, makeTempRepo, trySymlink, writeFile } from './ai-config-helpers.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function repo(): string {
  const dir = makeTempRepo('promptci-skills-520-');
  tempDirs.push(dir);
  return dir;
}

const GOOD = '---\nname: pdf\ndescription: Fill in and merge PDF forms when asked.\n---\n\n# PDF\n';
const NO_FRONTMATTER = '# PDF\n\nFill in the form.\n';
const SKILL = '.claude/skills/pdf/SKILL.md';

/** Repo-relative paths of the files the skills detector reported on. */
function judged(root: string, issues: ReturnType<typeof detectSkills>): string[] {
  return [...new Set(issues.flatMap((i) => i.filePaths).map((p) => path.relative(root, p).split(path.sep).join('/')))].sort();
}

describe('the skills detector judges the text the scan read (#520)', () => {
  it('does not read SKILL.md from disk again', async () => {
    const dir = repo();
    writeFile(dir, SKILL, GOOD);
    const context = await ctx(dir);
    expect(detectSkills(context)).toEqual([]);
    // The file changes after the scan read it: the findings are still those of the scanned text.
    writeFile(dir, SKILL, NO_FRONTMATTER);
    expect(detectSkills(context)).toEqual([]);
  });

  it('reports on the scanned text when the disk says otherwise', async () => {
    const dir = repo();
    writeFile(dir, SKILL, NO_FRONTMATTER);
    const context = await ctx(dir);
    writeFile(dir, SKILL, GOOD);
    expect(detectSkills(context).map((i) => i.title)).toEqual(['Skill is missing YAML frontmatter']);
  });

  it('judges no skill in a hand-built context that carries no scanned files', async () => {
    const dir = repo();
    writeFile(dir, SKILL, NO_FRONTMATTER);
    const scanned = await ctx(dir);
    const context = { ...scanned, files: [], onDemandFiles: [], aliasFiles: [] };
    expect(context.aiConfig.skills).toEqual([SKILL]);
    expect(detectSkills(context)).toEqual([]);
  });

  it('gets every skill location from a real scan', async () => {
    const dir = repo();
    const locations = [
      SKILL,
      '.claude/templates/pdf/SKILL.md', // scanned as a `.claude/` document, so it is in `files`
      '.agents/skills/pdf/SKILL.md',
      'skills/pdf/SKILL.md',
      'plugins/tools/skills/pdf/SKILL.md',
    ];
    for (const rel of locations) writeFile(dir, rel, NO_FRONTMATTER);
    const context = await ctx(dir);
    expect(context.files.map((f) => f.relativePath)).toContain('.claude/templates/pdf/SKILL.md');
    expect(judged(dir, detectSkills(context))).toEqual([...locations].sort());
  });
});

describe('which skills are judged is unchanged (#520)', () => {
  it('an excluded skill is not judged', async () => {
    const dir = repo();
    writeFile(dir, SKILL, NO_FRONTMATTER);
    writeFile(dir, '.claude/skills/kept/SKILL.md', NO_FRONTMATTER);
    const context = await ctx(dir, { exclude: ['.claude/skills/pdf/**'] });
    expect(judged(dir, detectSkills(context))).toEqual(['.claude/skills/kept/SKILL.md']);
  });

  it('a SKILL.md over the scan size cap is not judged', async () => {
    const dir = repo();
    writeFile(dir, SKILL, NO_FRONTMATTER + 'x'.repeat(MAX_FILE_SIZE));
    writeFile(dir, 'skills/big/SKILL.md', NO_FRONTMATTER + 'x'.repeat(MAX_FILE_SIZE));
    const context = await ctx(dir);
    expect(context.onDemandFiles).toEqual([]);
    expect(detectSkills(context)).toEqual([]);
  });

  it('a link stub named SKILL.md is judged as its target, never as stub text (#529)', async () => {
    const dir = repo();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q');
    git('config', 'core.symlinks', 'false');
    writeFile(dir, 'docs/pdf-skill.md', NO_FRONTMATTER);
    git('add', '--', 'docs/pdf-skill.md');
    // A committed link checked out without link support: a small file holding the target.
    writeFile(dir, SKILL, '../../../docs/pdf-skill.md');
    const blob = git('hash-object', '-w', '--', SKILL);
    git('update-index', '--add', '--cacheinfo', `120000,${blob},${SKILL}`);
    const context = await ctx(dir);
    // Discovery leaves a stub out of the skill list, as it leaves out a link.
    expect(context.aiConfig.skills).toEqual([]);
    const issues = detectSkills(context);
    expect(judged(dir, issues)).toEqual([SKILL]);
    expect(issues.map((i) => `${i.title} | ${i.evidence[0]}`)).toEqual(['Skill is missing YAML frontmatter | First line: # PDF']);
  });

  it.skipIf(!canSymlink)('a symlinked SKILL.md is judged under its own name (#529)', async () => {
    const dir = repo();
    writeFile(dir, 'docs/pdf-skill.md', NO_FRONTMATTER);
    expect(trySymlink('../../../docs/pdf-skill.md', path.join(dir, SKILL))).toBe(true);
    const context = await ctx(dir);
    expect(context.aiConfig.skills).toEqual([]);
    const issues = detectSkills(context);
    expect(judged(dir, issues)).toEqual([SKILL]);
    expect(issues.map((i) => i.title)).toEqual(['Skill is missing YAML frontmatter']);
  });

  it('a full scan reports the same skill findings as the detector on its context', async () => {
    const dir = repo();
    writeFile(dir, SKILL, '---\nname: pdf\ndescription: Fill in and merge PDF forms when asked.\n---\n\nRun `scripts/gone.py`.\n');
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: dir });
    const ids = report.issues.filter((i) => i.id.startsWith('ai-config-skill-')).map((i) => i.id);
    const context = await ctx(dir);
    expect(ids).toEqual(detectSkills(context).map((i) => i.id));
    expect(ids).toHaveLength(1);
  });
});
