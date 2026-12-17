/**
 * duplicate: per-tool copies of a rule that the repository's own generator renders from a
 * template in the same repository (templates/rules/x.md -> .claude/rules/x.md and
 * .cursor/rules/x.mdc) are not reported; a hand-kept mirror with no template still is, and so are
 * copies one agent loads together.
 */
import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scan } from '../src/scan.js';
import { ruleStem, withoutFrontMatter } from '../src/template-sources.js';

const fixture = (name: string) => path.resolve(__dirname, '../../../examples', name);
const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

function repo(from: string, files: Record<string, string | null> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-rendered-'));
  temps.push(dir);
  fs.cpSync(from, dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    if (text === null) {
      fs.rmSync(abs, { recursive: true, force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return dir;
}

async function duplicates(dir: string): Promise<string[][]> {
  const report = await scan({ repoPath: dir });
  return report.issues
    .filter((i) => i.category === 'duplicate' && /^duplicate-[0-9a-f]{12}$/.test(i.id))
    .map((i) => i.filePaths.map((f) => path.relative(dir, f).split(path.sep).join('/')).sort());
}

const CLEAN = 'fixture-duplicate-rendered-copies-clean';
const read = (rel: string) => fs.readFileSync(path.join(fixture(CLEAN), rel), 'utf8');
const COPIES = ['.claude/rules/team-workflow.md', '.cursor/rules/team-workflow.mdc'];

describe('duplicate and copies rendered from an in-repo template', () => {
  it('reports a hand-kept per-tool mirror with no template', async () => {
    expect(await duplicates(fixture('fixture-duplicate-rendered-copies'))).toEqual([COPIES]);
  });

  it('does not report copies a template in the repository holds', async () => {
    expect(await duplicates(fixture(CLEAN))).toEqual([]);
  });

  it('still reports the copies once the template says something else', async () => {
    const dir = repo(fixture(CLEAN), {
      'templates/rules/team-workflow.md': '# Release checklist\n\nShip whenever the build is green; there is no review step.\n',
    });
    expect(await duplicates(dir)).toEqual([COPIES]);
  });

  it('accepts a copy that trails its template by one section', async () => {
    const template = read('templates/rules/team-workflow.md').replace(
      'Write commit messages in the imperative mood',
      'Write every commit message in the imperative mood',
    );
    const dir = repo(fixture(CLEAN), { 'templates/rules/team-workflow.md': template });
    expect(await duplicates(dir)).toEqual([]);
  });

  it('does not count a template under node_modules or a dot directory', async () => {
    const template = read('templates/rules/team-workflow.md');
    for (const where of ['node_modules/gen/templates/rules/team-workflow.md', '.gen/templates/rules/team-workflow.md']) {
      const dir = repo(fixture(CLEAN), { templates: null, [where]: template });
      expect(await duplicates(dir), where).toEqual([COPIES]);
    }
  });

  it('still reports rendered copies that one agent loads together', async () => {
    const body = withoutFrontMatter(read('.claude/rules/team-workflow.md'));
    const dir = repo(fixture(CLEAN), {
      '.cursor': null,
      '.claude/rules/team-workflow-copy.md': body,
      'templates/rules/team-workflow-copy.md': body,
    });
    expect(await duplicates(dir)).toEqual([['.claude/rules/team-workflow-copy.md', '.claude/rules/team-workflow.md']]);
  });

  it('matches copies to templates by stem, not by extension', () => {
    expect(ruleStem('.cursor/rules/f2s-task.mdc')).toBe('f2s-task');
    expect(ruleStem('.claude/rules/f2s-task.md')).toBe('f2s-task');
    expect(ruleStem('.github/prompts/commit.prompt.md')).toBe('commit');
    expect(ruleStem('.github/instructions/Go.instructions.md')).toBe('go');
  });

  it('drops only a leading front matter block', () => {
    expect(withoutFrontMatter('---\na: 1\n---\nbody')).toBe('body');
    expect(withoutFrontMatter('\uFEFF---\r\na: 1\r\n---\r\nbody')).toBe('body');
    expect(withoutFrontMatter('text\n---\nmore\n---\n')).toBe('text\n---\nmore\n---\n');
    expect(withoutFrontMatter('---\nnever closed')).toBe('---\nnever closed');
  });
});
