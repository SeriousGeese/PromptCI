/**
 * A SKILL.md body over the Agent Skills specification's recommended size is an
 * unscored hint; the same skill with its detail in linked files is not.
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan } from '../src/scan.js';
import { detectSkills, SKILL_BODY_MAX_LINES, SKILL_BODY_MAX_TOKENS } from '../src/skills-detector.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';
import { skillCtx } from './skills-context.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRIGGER = path.resolve(HERE, '../../../examples/fixture-skill-large-body');
const CLEAN = path.resolve(HERE, '../../../examples/fixture-skill-large-body-clean');
const large = <T extends { id: string }>(issues: T[]): T[] => issues.filter((i) => i.id.startsWith('ai-config-skill-large-body-'));

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function skillRepo(body: string, rel = '.claude/skills/demo/SKILL.md'): string {
  const dir = makeTempRepo();
  cleanups.push(dir);
  writeFile(dir, rel, `---\nname: demo\ndescription: Demo skill. Use when testing the size hint.\n---\n${body}`);
  return dir;
}

describe('fixture-skill-large-body and its clean twin', () => {
  it('reports the oversized skill once, as an unscored info hint', async () => {
    const found = large((await scan({ repoPath: TRIGGER })).issues);
    expect(found).toHaveLength(1);
    expect(found[0]!.severity).toBe('info');
    expect(found[0]!.tags).toContain('unscored');
    expect(found[0]!.locations?.[0]?.filePath.replace(/\\/g, '/')).toMatch(/\.claude\/skills\/release-notes\/SKILL\.md$/);
  });

  it('reports nothing when the detail lives in linked files', async () => {
    expect(large((await scan({ repoPath: CLEAN })).issues)).toEqual([]);
  });
});

describe('skill body size thresholds', () => {
  it('fires on tokens alone: few lines, long text', () => {
    const dir = skillRepo('x'.repeat((SKILL_BODY_MAX_TOKENS + 1) * 4 + 4));
    expect(large(detectSkills(skillCtx(dir)))).toHaveLength(1);
  });

  it('fires on lines alone: many short lines', () => {
    const dir = skillRepo('- a\n'.repeat(SKILL_BODY_MAX_LINES + 1));
    expect(large(detectSkills(skillCtx(dir)))).toHaveLength(1);
  });

  it('gives a CRLF checkout the same verdict as an LF one', () => {
    // 500 lines whose LF text sits at the token limit: the carriage returns must not tip it over.
    const line = 'x'.repeat((SKILL_BODY_MAX_TOKENS * 4) / SKILL_BODY_MAX_LINES - 1);
    const lf = `${line}\n`.repeat(SKILL_BODY_MAX_LINES);
    expect(large(detectSkills(skillCtx(skillRepo(lf))))).toEqual([]);
    const crlf = makeTempRepo();
    cleanups.push(crlf);
    const head = '---\r\nname: demo\r\ndescription: Demo skill. Use when testing the size hint.\r\n---\r\n';
    writeFile(crlf, '.claude/skills/demo/SKILL.md', head + lf.replace(/\n/g, '\r\n'));
    expect(large(detectSkills(skillCtx(crlf)))).toEqual([]);
  });

  it('stays quiet at exactly the recommended line count, and does not count the frontmatter', () => {
    const dir = skillRepo('- a\n'.repeat(SKILL_BODY_MAX_LINES));
    expect(large(detectSkills(skillCtx(dir)))).toEqual([]);
  });

  it('covers a skill in another tool directory', () => {
    const dir = skillRepo('- a\n'.repeat(SKILL_BODY_MAX_LINES + 1), '.gemini/skills/demo/SKILL.md');
    expect(large(detectSkills(skillCtx(dir)))).toHaveLength(1);
  });
});
