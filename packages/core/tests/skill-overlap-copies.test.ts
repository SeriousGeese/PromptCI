/**
 * ai-config-skill-overlap: two skills an agent must choose between share a description. Copies of
 * one skill (same name, same text) kept in each tool's own skill folder leave no choice, and a
 * description in Chinese or Japanese is compared on its own letters, not on its ASCII fragments.
 */
import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scan } from '../src/scan.js';

const fixture = (name: string) => path.resolve(__dirname, '../../../examples', name);
const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

function repo(from: string, files: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-overlap-'));
  temps.push(dir);
  fs.cpSync(from, dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

async function overlaps(dir: string): Promise<string[][]> {
  const report = await scan({ repoPath: dir });
  return report.issues
    .filter((i) => i.id.startsWith('ai-config-skill-overlap-'))
    .map((i) => i.filePaths.map((f) => path.relative(dir, f).split(path.sep).join('/')).sort());
}

const CLEAN = 'fixture-skill-overlap-copies-clean';
const read = (rel: string) => fs.readFileSync(path.join(fixture(CLEAN), rel), 'utf8');

describe('ai-config-skill-overlap and copies of one skill', () => {
  it('reports two different skills with one description', async () => {
    expect(await overlaps(fixture('fixture-skill-overlap-copies'))).toEqual([
      ['.claude/skills/release/SKILL.md', '.claude/skills/ship/SKILL.md'],
    ]);
  });

  it('does not report per-tool copies of one skill, or two Chinese descriptions that differ', async () => {
    expect(await overlaps(fixture(CLEAN))).toEqual([]);
  });

  it('reports the copies once one of them has drifted', async () => {
    const drifted = read('.codex/skills/release/SKILL.md').replace('publish the notes.', 'publish the notes and the changelog.');
    const dir = repo(fixture(CLEAN), { '.codex/skills/release/SKILL.md': drifted });
    expect(await overlaps(dir)).toEqual([
      ['.agents/skills/release/SKILL.md', '.claude/skills/release/SKILL.md', '.codex/skills/release/SKILL.md'],
    ]);
  });

  it('treats a CRLF copy as the same skill', async () => {
    const dir = repo(fixture(CLEAN), { '.codex/skills/release/SKILL.md': read('.codex/skills/release/SKILL.md').replace(/\n/g, '\r\n') });
    expect(await overlaps(dir)).toEqual([]);
  });

  it('still reports two Chinese descriptions that are the same', async () => {
    const same = read('.claude/skills/doc-arch/SKILL.md').replace('name: doc-arch', 'name: doc-final').replace('写入初稿。', '写入终稿。');
    const dir = repo(fixture(CLEAN), { '.claude/skills/doc-final/SKILL.md': same });
    expect(await overlaps(dir)).toEqual([['.claude/skills/doc-arch/SKILL.md', '.claude/skills/doc-final/SKILL.md']]);
  });
});
