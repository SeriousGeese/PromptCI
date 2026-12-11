/**
 * #398: dead-reference findings read git history for the exact missing path.
 * Renamed to a path that exists now: the finding names it and carries the edit.
 * Removed: it says in which commit. Never in history, a shallow clone, a scan
 * root inside some other repository, or no git: the finding is unchanged.
 *
 * Git history cannot be committed as a fixture under examples/ (a nested `.git`
 * is not tracked), so every case builds its repository in a temp directory.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { readPathHistory, runGit, type GitRunner } from '../src/git-history.js';
import { applyLineEditsToText } from '../src/line-edits.js';
import type { PromptCiIssue } from '../src/types.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Fixed identity and dates, so commit ids and the dates in findings are stable.
let tick = 0;
function git(repo: string, ...args: string[]): string {
  const date = `2024-01-${String(10 + (tick++ % 18)).padStart(2, '0')}T12:00:00Z`;
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  }).trim();
}

function newRepo(files: Record<string, string>): string {
  const repo = makeTempRepo('promptci-history-');
  tempDirs.push(repo);
  git(repo, 'init', '-q');
  commit(repo, files, 'initial');
  return repo;
}

function commit(repo: string, files: Record<string, string>, message: string): void {
  for (const [rel, content] of Object.entries(files)) writeFile(repo, rel, content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
}

const head = (repo: string): string => git(repo, 'rev-parse', 'HEAD').slice(0, 12);

async function deadRefs(repo: string, gitHistory = true): Promise<PromptCiIssue[]> {
  const report = await scan({ repoPath: repo, gitHistory });
  return report.issues.filter((i) => i.title.startsWith('Broken '));
}

const GUIDE = '# Guide\n\nUse this guide when you change the build.\n\nIt explains every step of the release in plain words.\n';

describe('dead references and git history (#398)', () => {
  it('a renamed file names its new path and carries the edit', async () => {
    const repo = newRepo({
      'AGENTS.md': '# Agents\n\nRead [the guide](docs/build-guide.md) before a release.\n\nAlso see `docs/build-guide.md` for details.\n',
      'docs/build-guide.md': GUIDE,
    });
    git(repo, 'mv', 'docs/build-guide.md', 'docs/release-guide.md');
    git(repo, 'commit', '-q', '-m', 'rename guide');
    const sha = head(repo);

    const [issue, ...rest] = await deadRefs(repo);
    expect(rest).toEqual([]);
    expect(issue!.summary).toContain(`"docs/build-guide.md" moved to "docs/release-guide.md" in commit ${sha}`);
    expect(issue!.summary).toContain('"docs/release-guide.md" exists now');
    expect(issue!.tags).toContain('unscored');
    expect(issue!.severity).toBe('warning');
    expect(issue!.autoApplySafe).toBe(true);
    expect(issue!.fixRecipe).toContain('where git history shows the file moved');
    const agents = path.join(repo, 'AGENTS.md');
    const fixed = applyLineEditsToText(fs.readFileSync(agents, 'utf8'), issue!.fixEdits!.filter((e) => e.filePath === agents));
    expect(fixed).toBe('# Agents\n\nRead [the guide](./docs/release-guide.md) before a release.\n\nAlso see `docs/release-guide.md` for details.\n');

    // Same id, severity and confidence as without history: only text and edits change.
    const [plain] = await deadRefs(repo, false);
    expect(plain!.id).toBe(issue!.id);
    expect(plain!.confidence).toBe(issue!.confidence);
    expect(plain!.summary).not.toContain('Git history');
  });

  it('a move with edits is still a rename in a full clone', async () => {
    const repo = newRepo({ 'AGENTS.md': '# Agents\n\nSee `docs/build-guide.md`.\n', 'docs/build-guide.md': GUIDE });
    git(repo, 'mv', 'docs/build-guide.md', 'docs/release-guide.md');
    writeFile(repo, 'docs/release-guide.md', `${GUIDE}\nOne more line.\n`);
    git(repo, 'commit', '-q', '-am', 'rename and edit');
    const [issue] = await deadRefs(repo);
    expect(issue!.summary).toContain('moved to "docs/release-guide.md"');
  });

  it('follows a chain of renames to the name that exists now', async () => {
    const repo = newRepo({ 'CLAUDE.md': '# Claude\n\nFollow `notes/first.md` for every change.\n', 'notes/first.md': GUIDE });
    git(repo, 'mv', 'notes/first.md', 'notes/second.md');
    git(repo, 'commit', '-q', '-m', 'first rename');
    fs.mkdirSync(path.join(repo, 'guides'));
    git(repo, 'mv', 'notes/second.md', 'guides/third.md');
    git(repo, 'commit', '-q', '-m', 'second rename');

    const [issue] = await deadRefs(repo);
    expect(issue!.summary).toContain('"notes/first.md" moved to "notes/second.md"');
    expect(issue!.summary).toContain('then "notes/second.md" moved to "guides/third.md"');
    expect(issue!.fixEdits).toEqual([{ filePath: path.join(repo, 'CLAUDE.md'), line: 3, find: 'notes/first.md', replace: 'guides/third.md' }]);
  });

  it('a removed file says in which commit, with no edit', async () => {
    const repo = newRepo({ 'AGENTS.md': '# Agents\n\nRead [the guide](docs/old-guide.md) first.\n', 'docs/old-guide.md': GUIDE });
    git(repo, 'rm', '-q', 'docs/old-guide.md');
    git(repo, 'commit', '-q', '-m', 'drop guide');
    const sha = head(repo);

    const [issue] = await deadRefs(repo);
    expect(issue!.summary).toMatch(new RegExp(`"docs/old-guide\\.md" was removed in commit ${sha} \\(\\d{4}-\\d{2}-\\d{2}\\)\\.`));
    expect(issue!.summary).not.toContain('partial clone'); // a full clone detects edited moves
    expect(issue!.fixEdits).toBeUndefined();
    expect(issue!.autoApplySafe).toBeUndefined();
  });

  it('the history answer replaces the basename guess (exact path, not name)', async () => {
    // A same-named file elsewhere would be the basename guess; history says the referenced one was removed.
    const repo = newRepo({ 'AGENTS.md': '# Agents\n\nRead [setup](docs/setup.md) first.\n', 'docs/setup.md': GUIDE });
    git(repo, 'rm', '-q', 'docs/setup.md');
    git(repo, 'commit', '-q', '-m', 'drop setup');
    commit(repo, { 'tools/setup.md': `${GUIDE}\nA different document about tools.\n` }, 'unrelated setup');

    const [issue] = await deadRefs(repo);
    expect(issue!.summary).toContain('"docs/setup.md" was removed in commit');
    expect(issue!.summary).not.toContain('may be what was meant');
    expect(issue!.fixEdits).toBeUndefined();
  });

  it('a path that never existed reads exactly as without history', async () => {
    const repo = newRepo({ 'AGENTS.md': '# Agents\n\nRead [the plan](docs/never-written.md) first.\n', 'docs/other.md': GUIDE });
    commit(repo, { 'docs/another.md': GUIDE }, 'more');
    expect(await deadRefs(repo)).toEqual(await deadRefs(repo, false));
    expect((await deadRefs(repo)).length).toBe(1);
  });

  it('a shallow clone reads exactly as without history', async () => {
    const origin = newRepo({ 'AGENTS.md': '# Agents\n\nRead [the guide](docs/build-guide.md) first.\n', 'docs/build-guide.md': GUIDE });
    git(origin, 'mv', 'docs/build-guide.md', 'docs/release-guide.md');
    git(origin, 'commit', '-q', '-m', 'rename');
    const clone = makeTempRepo('promptci-history-shallow-');
    tempDirs.push(clone);
    // `--depth` is ignored for a plain local path: use a file:// URL.
    git(path.dirname(clone), 'clone', '-q', '--depth', '1', pathToFileURL(origin).href, clone);
    expect(git(clone, 'rev-parse', '--is-shallow-repository')).toBe('true');

    const issues = await deadRefs(clone);
    expect(issues.length).toBe(1);
    expect(issues).toEqual(await deadRefs(clone, false));
    expect(readPathHistory(clone)).toBeUndefined();
  });

  it('without git, history is skipped and the finding is unchanged', async () => {
    const repo = newRepo({ 'AGENTS.md': '# Agents\n\nRead [the guide](docs/build-guide.md) first.\n', 'docs/build-guide.md': GUIDE });
    git(repo, 'mv', 'docs/build-guide.md', 'docs/release-guide.md');
    git(repo, 'commit', '-q', '-m', 'rename');
    const missing: GitRunner = () => undefined;
    expect(readPathHistory(repo, missing)).toBeUndefined();

    // And a real PATH without git: the default runner fails quietly.
    const savedPath = process.env.PATH;
    process.env.PATH = '';
    try {
      expect(runGit(['--version'], repo)).toBeUndefined();
      expect(await deadRefs(repo)).toEqual(await deadRefs(repo, false));
    } finally {
      process.env.PATH = savedPath;
    }
  });

  it('a scan root below the top of the work tree does not read that repository history', async () => {
    const repo = newRepo({ 'pkg/AGENTS.md': '# Agents\n\nRead [the guide](docs/build-guide.md) first.\n', 'pkg/docs/build-guide.md': GUIDE });
    git(repo, 'mv', 'pkg/docs/build-guide.md', 'pkg/docs/release-guide.md');
    git(repo, 'commit', '-q', '-m', 'rename');
    const pkg = path.join(repo, 'pkg');
    expect(readPathHistory(pkg)).toBeUndefined();
    expect(await deadRefs(pkg)).toEqual(await deadRefs(pkg, false));
  });

  it('a directory reference is left as it was', async () => {
    const repo = newRepo({ 'AGENTS.md': '# Agents\n\nKeep handlers in `src/handlers/` only.\n', 'src/handlers/a.ts': 'export const a = 1;\n', 'src/main.ts': 'export {};\n' });
    git(repo, 'mv', 'src/handlers', 'src/routes');
    git(repo, 'commit', '-q', '-m', 'rename dir');
    expect(await deadRefs(repo)).toEqual(await deadRefs(repo, false));
  });

  it('notes the commit limit when history was cut off and found nothing', () => {
    const repo = newRepo({ 'docs/a.md': GUIDE });
    git(repo, 'rm', '-q', 'docs/a.md');
    git(repo, 'commit', '-q', '-m', 'drop a');
    commit(repo, { 'docs/b.md': GUIDE }, 'add b');
    commit(repo, { 'docs/c.md': GUIDE }, 'add c');
    const exists = () => false;
    const full = readPathHistory(repo)!;
    expect(full.capped).toBe(false);
    expect(full.fate('docs/a.md', exists)?.kind).toBe('deleted');
    const cut = readPathHistory(repo, runGit, 2)!;
    expect(cut.capped).toBe(true);
    expect(cut.fate('docs/a.md', exists)).toBeUndefined();
  });

  it('a partial clone compares object ids only, and never fetches', () => {
    const calls: string[][] = [];
    const runner: GitRunner = (args) => {
      calls.push([...args]);
      if (args[0] === 'rev-parse') return 'true\nfalse\n\n';
      if (args[0] === 'config') return 'remote.origin.promisor true\n';
      return '';
    };
    expect(readPathHistory('/repo', runner)?.exactRenamesOnly).toBe(true);
    const log = calls.find((c) => c.includes('log'))!;
    expect(log).toContain('-M100%');
    expect(log).not.toContain('-M');
    expect(log).toContain('--max-count=10001');
  });

  it('reads renames and deletions from git log output', () => {
    const sha = (n: number) => String(n).repeat(40);
    const out =
      `\x01${sha(1)} 2024-03-03\0\nR100\0b.md\0c.md\0M\0x.md\0` +
      `\x01${sha(2)} 2024-03-02\0\nA\0b.md\0D\0gone.md\0` +
      `\x01${sha(3)} 2024-03-01\0\nR087\0a.md\0b.md\0`;
    const runner: GitRunner = (args) => (args[0] === 'rev-parse' ? 'true\nfalse\n\n' : args[0] === 'config' ? undefined : out);
    const history = readPathHistory('/repo', runner)!;
    expect(history.exactRenamesOnly).toBe(false);
    const exists = (rel: string) => rel === 'c.md';
    expect(history.fate('a.md', exists)).toEqual({
      kind: 'renamed',
      to: 'c.md',
      steps: [
        { from: 'a.md', to: 'b.md', commit: sha(3).slice(0, 12), date: '2024-03-01' },
        { from: 'b.md', to: 'c.md', commit: sha(1).slice(0, 12), date: '2024-03-03' },
      ],
    });
    expect(history.fate('gone.md', exists)).toEqual({ kind: 'deleted', path: 'gone.md', commit: sha(2).slice(0, 12), date: '2024-03-02', steps: [] });
    expect(history.fate('x.md', exists)).toBeUndefined();
    expect(history.fate('A.md', exists)).toBeUndefined(); // exact case
  });
});
