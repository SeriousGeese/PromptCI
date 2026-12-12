import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import { detectSkills } from '../src/skills-detector.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';
import { skillCtx } from './skills-context.js';

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function repo(): string {
  const dir = makeTempRepo();
  cleanups.push(dir);
  return dir;
}

describe('detectSkills', () => {
  it('is silent when there are no skills', () => {
    expect(detectSkills(skillCtx(repo()))).toEqual([]);
  });

  it('accepts a well-formed skill with a bundled reference that exists', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/pdf/SKILL.md',
      ['---', 'name: pdf', 'description: Fill and read PDF forms when asked', '---', 'See [helper](scripts/fill.py).'].join('\n'));
    writeFile(dir, '.claude/skills/pdf/scripts/fill.py', 'print("hi")');
    expect(detectSkills(skillCtx(dir))).toEqual([]);
  });

  it('flags a skill with no frontmatter', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/pdf/SKILL.md', '# Just a body, no frontmatter');
    const issues = detectSkills(skillCtx(dir));
    expect(issues.some((i) => i.title.includes('missing YAML frontmatter'))).toBe(true);
    expect(issues.every((i) => i.category === 'ai_config')).toBe(true);
  });

  it('flags missing name and description', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/pdf/SKILL.md', ['---', 'foo: bar', '---', 'body'].join('\n'));
    const issues = detectSkills(skillCtx(dir));
    expect(issues.some((i) => i.title.includes('missing `name`'))).toBe(true);
    expect(issues.some((i) => i.title.includes('missing `description`'))).toBe(true);
  });

  it('flags a name that does not match the directory', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/pdf/SKILL.md',
      ['---', 'name: not-pdf', 'description: Do PDF things when the user asks', '---', 'body'].join('\n'));
    const issues = detectSkills(skillCtx(dir));
    expect(issues.some((i) => i.title.includes('does not match its directory'))).toBe(true);
  });

  it('flags a description that is too short', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/pdf/SKILL.md',
      ['---', 'name: pdf', 'description: pdf', '---', 'body'].join('\n'));
    const issues = detectSkills(skillCtx(dir));
    expect(issues.some((i) => i.title.includes('too short'))).toBe(true);
  });

  it('flags a dead bundled file reference', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/pdf/SKILL.md',
      ['---', 'name: pdf', 'description: Fill and read PDF forms when asked', '---', 'Run `scripts/missing.py` first.'].join('\n'));
    const issues = detectSkills(skillCtx(dir));
    const dead = issues.find((i) => i.title.includes('bundled file'));
    expect(dead).toBeDefined();
    expect(dead!.evidence.join(' ')).toContain('scripts/missing.py');
  });

  it('does not flag URLs or plain prose as file references', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/pdf/SKILL.md',
      ['---', 'name: pdf', 'description: Fill and read PDF forms when asked', '---', 'See [docs](https://example.com/a.html) and the pipeline.'].join('\n'));
    const issues = detectSkills(skillCtx(dir));
    expect(issues.some((i) => i.title.includes('bundled file'))).toBe(false);
  });

  it('flags two skills sharing the same trigger description', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/a/SKILL.md',
      ['---', 'name: a', 'description: Convert spreadsheets to reports on request', '---', 'body'].join('\n'));
    writeFile(dir, '.claude/skills/b/SKILL.md',
      ['---', 'name: b', 'description: Convert spreadsheets to reports on request', '---', 'body'].join('\n'));
    const issues = detectSkills(skillCtx(dir));
    const overlap = issues.find((i) => i.title.includes('share the same trigger'));
    expect(overlap).toBeDefined();
    expect(overlap!.filePaths.length).toBe(2);
  });

  it('emits one finding with one id for two anchored refs to the same missing file', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/pdf/SKILL.md',
      ['---', 'name: pdf', 'description: Fill and read PDF forms when asked', '---',
        'See [a](docs/x.md#one) and [b](docs/x.md#two).'].join('\n'));
    const issues = detectSkills(skillCtx(dir)).filter((i) => i.title.includes('bundled file'));
    expect(issues.length).toBe(1);
    expect(new Set(issues.map((i) => i.id)).size).toBe(issues.length);
  });

  it('produces deterministic output across runs', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/pdf/SKILL.md', '# no frontmatter');
    const a = detectSkills(skillCtx(dir));
    const b = detectSkills(skillCtx(dir));
    expect(a).toEqual(b);
  });

  it('reports the portability hints at info severity and unscored, never as defects', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/nofm/SKILL.md', '# Just a body');
    writeFile(dir, '.claude/skills/noname/SKILL.md', ['---', 'foo: bar', '---', 'body'].join('\n'));
    writeFile(dir, '.claude/skills/pdf/SKILL.md',
      ['---', 'name: not-pdf', 'description: pdf', '---', 'body'].join('\n'));
    const issues = detectSkills(skillCtx(dir));
    expect(issues.length).toBeGreaterThanOrEqual(5);
    for (const i of issues) {
      expect(i.severity).toBe('info');
      expect(i.tags).toContain('unscored');
    }
    const byTitle = (t: string) => issues.find((i) => i.title.includes(t))!;
    expect(byTitle('missing `name`').summary).toContain('directory name');
    expect(byTitle('missing `description`').summary).toContain('first non-empty line');
    expect(byTitle('missing `description`').recommendation).toContain('1,536');
    expect(byTitle('does not match its directory').summary).toContain('Claude Code accepts this');
  });

  it('accepts a skill with no name (defaults to the directory) and no description (falls back to the body)', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/deploy/SKILL.md', ['---', 'disable-model-invocation: true', '---', 'Deploy the app to staging.'].join('\n'));
    const issues = detectSkills(skillCtx(dir));
    expect(issues.every((i) => i.severity === 'info')).toBe(true);
  });

  it('does not report documented nested maps (hooks, metadata) or unknown keys', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/pdf/SKILL.md', [
      '---',
      'name: pdf',
      'description: Fill and read PDF forms when asked',
      'some-future-field: true',
      'metadata:',
      '  author: example-org',
      '  version: "1.0"',
      'hooks:',
      '  PreToolUse:',
      '    - matcher: "Bash"',
      '      hooks:',
      '        - type: command',
      '          command: "./scripts/check.sh"',
      '---',
      'body',
    ].join('\n'));
    expect(detectSkills(skillCtx(dir))).toEqual([]);
  });

  it('still reports an unclosed frontmatter block at high severity', () => {
    const dir = repo();
    writeFile(dir, '.claude/skills/pdf/SKILL.md', ['---', 'name: pdf', 'description: Fill and read PDF forms when asked', 'body'].join('\n'));
    const issues = detectSkills(skillCtx(dir));
    expect(issues.some((i) => i.severity === 'high' && i.title.includes('not closed'))).toBe(true);
  });
});
