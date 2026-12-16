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
import { gitEnv, readPathHistory, runGit, type GitRunner } from '../src/git-history.js';
import { applyLineEditsToText } from '../src/line-edits.js';
import { detectDeadReferences, occursOnceStandalone } from '../src/dead-references.js';
import { parseSections } from '../src/scanner.js';
import type { InstructionFile, PromptCiIssue } from '../src/types.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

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
  const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: repo, gitHistory });
  return report.issues.filter((i) => i.title.startsWith('Broken '));
}

const GUIDE = '# Guide\n\nUse this guide when you change the build.\n\nIt explains every step of the release in plain words.\n';
const LONG = Array.from({ length: 10 }, (_, n) => `Line ${n + 1} of a longer document about deployment and review.`).join('\n') + '\n';

// Each case runs a dozen git processes and a scan or two: past the 5 s default on a loaded machine.
describe('dead references and git history (#398)', { timeout: 30_000 }, () => {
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

  it('a rename replaces the basename guess (exact path, not name)', async () => {
    // tools/setup.md is the only file named setup.md: the basename guess. History knows better.
    const repo = newRepo({ 'AGENTS.md': '# Agents\n\nRead [setup](docs/setup.md) first.\n', 'docs/setup.md': GUIDE, 'tools/setup.md': `${LONG}\nTools.\n` });
    git(repo, 'mv', 'docs/setup.md', 'docs/install.md');
    git(repo, 'commit', '-q', '-m', 'rename setup');
    const [plain] = await deadRefs(repo, false);
    expect(plain!.summary).toContain('may be what was meant');

    const [issue] = await deadRefs(repo);
    expect(issue!.summary).toContain('moved to "docs/install.md"');
    expect(issue!.summary).not.toContain('may be what was meant');
    expect(issue!.fixEdits!.map((e) => e.replace)).toEqual(['](./docs/install.md)']);
  });

  it('a removal keeps the basename guess and its edit, and adds the commit', async () => {
    // Removed in one commit, a file of that name added in another: history cannot pair them.
    const repo = newRepo({ 'AGENTS.md': '# Agents\n\nRead [setup](docs/setup.md) first.\n', 'docs/setup.md': GUIDE });
    git(repo, 'rm', '-q', 'docs/setup.md');
    git(repo, 'commit', '-q', '-m', 'drop setup');
    commit(repo, { 'tools/setup.md': `${LONG}\nTools.\n` }, 'add tools setup');
    const [plain] = await deadRefs(repo, false);

    const [issue] = await deadRefs(repo);
    expect(issue!.summary).toContain('"docs/setup.md" was removed in commit');
    expect(issue!.summary).toContain('may be what was meant');
    expect(issue!.fixEdits).toEqual(plain!.fixEdits);
  });

  it('a loosely similar rename is named with its similarity, as text only', async () => {
    const repo = newRepo({ 'AGENTS.md': '# Agents\n\nSee `docs/build-guide.md`.\n', 'docs/build-guide.md': LONG });
    git(repo, 'mv', 'docs/build-guide.md', 'docs/release-guide.md');
    const lines = LONG.split('\n');
    writeFile(repo, 'docs/release-guide.md', [...lines.slice(0, 7), 'Rewritten line one.', 'Rewritten line two.', 'Rewritten line three.', ''].join('\n'));
    git(repo, 'commit', '-q', '-am', 'rename and rewrite');
    const [issue] = await deadRefs(repo);
    expect(issue!.summary).toMatch(/moved to "docs\/release-guide\.md" in commit [0-9a-f]{12} \(\d{4}-\d{2}-\d{2}, \d{2}% similar\)/);
    expect(issue!.fixEdits).toBeUndefined();
  });

  it('occurrences with different histories get no history text', async () => {
    const repo = newRepo({
      'a/AGENTS.md': '# A\n\nRead `notes.md` first.\n',
      'b/AGENTS.md': '# B\n\nRead `notes.md` first.\n',
      'a/notes.md': GUIDE,
      'b/notes.md': `${LONG}\nB.\n`,
    });
    git(repo, 'mv', 'a/notes.md', 'a/guide.md');
    git(repo, 'rm', '-q', 'b/notes.md');
    git(repo, 'commit', '-q', '-m', 'move one, drop the other');
    const issues = await deadRefs(repo);
    expect(issues.length).toBe(1);
    expect(issues).toEqual(await deadRefs(repo, false));
  });

  it('a rename to an ignored path is not suggested', async () => {
    const repo = newRepo({ 'AGENTS.md': '# Agents\n\nSee `docs/build-guide.md`.\n', 'docs/build-guide.md': GUIDE, '.gitignore': 'archive/\n' });
    fs.mkdirSync(path.join(repo, 'archive'));
    git(repo, 'mv', 'docs/build-guide.md', 'archive/build-guide.md');
    git(repo, 'commit', '-q', '-m', 'archive it');
    expect(await deadRefs(repo)).toEqual(await deadRefs(repo, false));
  });

  it('notes the commit limit in a finding when history was cut off and found nothing', () => {
    const repo = newRepo({ 'AGENTS.md': '# Agents\n\nRead [plan](docs/plan.md).\n', 'docs/plan.md': GUIDE });
    git(repo, 'rm', '-q', 'docs/plan.md');
    git(repo, 'commit', '-q', '-m', 'drop plan');
    commit(repo, { 'docs/b.md': GUIDE }, 'add b');
    const content = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
    const file: InstructionFile = {
      path: path.join(repo, 'AGENTS.md'), relativePath: 'AGENTS.md', fileType: 'agents', content,
      sections: parseSections(content, path.join(repo, 'AGENTS.md'), 'AGENTS.md'),
      lineCount: 3, charCount: content.length, estimatedTokens: 10,
    };
    const [cut] = detectDeadReferences([file], repo, undefined, undefined, () => readPathHistory(repo, runGit, 1));
    expect(cut!.evidence).toContain('Git history: only the most recent 1 commits were searched; no rename or removal of this path was found there.');
    expect(cut!.summary).not.toContain('Git history');
    const [full] = detectDeadReferences([file], repo, undefined, undefined, () => readPathHistory(repo));
    expect(full!.summary).toContain('was removed in commit');
    expect(full!.evidence.some((e) => e.startsWith('Git history'))).toBe(false);
  });

  it('a hostile .git/config and .gitattributes run no program', async () => {
    const repo = newRepo({
      'AGENTS.md': '# Agents\n\nSee `docs/build-guide.md`.\n',
      'docs/build-guide.md': GUIDE,
      'docs/other.md': GUIDE,
      '.gitattributes': '*.md diff=evil\n',
    });
    commit(repo, { 'docs/other.md': `${GUIDE}\nChanged.\n` }, 'edit other');
    git(repo, 'mv', 'docs/build-guide.md', 'docs/release-guide.md');
    git(repo, 'commit', '-q', '-m', 'rename');

    // Every configured program appends its tag to a marker file outside the repository.
    const tools = makeTempRepo('promptci-marker-');
    tempDirs.push(tools);
    const marker = path.join(tools, 'marker.txt');
    const script = path.join(tools, 'mark.cjs');
    fs.writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(marker)}, process.argv[2] + '\\n');\n`);
    const fwd = (p: string) => p.split(path.sep).join('/');
    const cmd = (tag: string) => `"${fwd(process.execPath)}" "${fwd(script)}" ${tag}`;
    const hooks = path.join(tools, 'hooks');
    fs.mkdirSync(hooks);
    for (const [key, value] of [
      ['diff.external', cmd('external')],
      ['diff.evil.textconv', cmd('textconv')],
      ['diff.evil.command', cmd('driver')],
      ['core.fsmonitor', cmd('fsmonitor')],
      ['core.pager', cmd('pager')],
      ['pager.log', cmd('pager-log')],
      ['log.showSignature', 'true'],
      ['gpg.program', cmd('gpg')],
      ['core.hooksPath', fwd(hooks)],
    ] as const) {
      git(repo, 'config', key, value);
    }
    const markers = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '');

    // Controls: an unguarded git run on this repository does execute the planted programs
    // (the attribute's diff driver takes precedence over diff.external, so that one runs).
    git(repo, 'diff', 'HEAD~2', 'HEAD~1');
    git(repo, 'show', '--no-ext-diff', 'HEAD~1');
    expect(markers()).toContain('driver');
    expect(markers()).toContain('textconv');
    fs.rmSync(marker);

    // The history read and a whole scan run git several times and run none of them.
    const history = readPathHistory(repo);
    expect(history?.fate('docs/build-guide.md', () => true)?.kind).toBe('renamed');
    const [issue] = await deadRefs(repo);
    expect(issue!.summary).toContain('moved to "docs/release-guide.md"');
    expect(markers()).toBe('');
  });

  it('rewrites a written path only where it stands alone, never as a prefix of a longer name', () => {
    // Prefix of a longer dotted name: not rewritten.
    expect(occursOnceStandalone('Keep a copy at docs/a.md.bak for now.', 'docs/a.md')).toBe(false);
    expect(occursOnceStandalone('Settings live in `config.v1.2`.', 'config.v1')).toBe(false);
    expect(occursOnceStandalone('See docs/a.md-old', 'docs/a.md')).toBe(false);
    expect(occursOnceStandalone('See docs/a.md/x', 'docs/a.md')).toBe(false);
    expect(occursOnceStandalone('See old/docs/a.md', 'docs/a.md')).toBe(false);
    expect(occursOnceStandalone('See docs/a.md and docs/a.md', 'docs/a.md')).toBe(false);
    // A whole path, including one that ends the sentence or the line: rewritten.
    expect(occursOnceStandalone('See docs/a.md.', 'docs/a.md')).toBe(true);
    expect(occursOnceStandalone('See docs/a.md', 'docs/a.md')).toBe(true);
    expect(occursOnceStandalone('Settings live in `config.v1`.', 'config.v1')).toBe(true);
    expect(occursOnceStandalone('See docs/a.md#setup or docs/a.md:12', 'docs/a.md')).toBe(false); // twice
    expect(occursOnceStandalone('See docs/a.md#setup', 'docs/a.md')).toBe(true);
    expect(occursOnceStandalone('(docs/a.md), then', 'docs/a.md')).toBe(true);
  });

  it('runs git with no inherited GIT_* variable and without global or system config', () => {
    const env = gitEnv({ PATH: '/bin', GIT_DIR: '/x', Git_Work_Tree: '/y', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'diff.external', GIT_CONFIG_VALUE_0: 'evil', GIT_EXTERNAL_DIFF: 'evil', GIT_PAGER: 'evil', GIT_SSH_COMMAND: 'evil', GIT_CONFIG_GLOBAL: '/home/u/.gitconfig' });
    expect(env).toEqual({
      PATH: '/bin',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_NO_LAZY_FETCH: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_REPLACE_OBJECTS: '1',
    });
  });

  it('ignores GIT_DIR and friends pointing at another repository', () => {
    const repo = newRepo({ 'docs/a.md': GUIDE });
    git(repo, 'rm', '-q', 'docs/a.md');
    git(repo, 'commit', '-q', '-m', 'drop a');
    const other = newRepo({ 'x.md': GUIDE });
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = path.join(other, '.git');
    try {
      expect(readPathHistory(repo)?.fate('docs/a.md', () => false)?.kind).toBe('deleted');
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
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

  it('a blob-filtered partial clone compares object ids only; another filter is not read', () => {
    const calls: string[][] = [];
    const runnerFor = (filter: string): GitRunner => (args) => {
      calls.push([...args]);
      if (args[0] === 'rev-parse') return 'true\nfalse\n\n';
      if (args[0] === 'config') return `remote.origin.promisor true\nremote.origin.partialclonefilter ${filter}\n`;
      return '';
    };
    expect(readPathHistory('/repo', runnerFor('blob:none'))?.exactRenamesOnly).toBe(true);
    const log = calls.find((c) => c.includes('log'))!;
    expect(log).toContain('-M100%');
    expect(log).not.toContain('-M');
    expect(log).toContain('--max-count=10001');
    calls.length = 0;
    expect(readPathHistory('/repo', runnerFor('tree:0'))).toBeUndefined();
    expect(calls.some((c) => c.includes('log'))).toBe(false);
  });

  it('reads renames and deletions from git log output', () => {
    const sha = (n: number) => String(n).repeat(40);
    const short = (n: number) => sha(n).slice(0, 12);
    const out =
      `\x01${sha(1)} 2024-03-03\0\nR100\0b.md\0c.md\0M\0x.md\0` +
      `\x01${sha(2)} 2024-03-02\0\nA\0b.md\0D\0gone.md\0` +
      `\x01${sha(3)} 2024-03-01\0\nR087\0a.md\0b.md\0` +
      // A path that holds header-like bytes is read as a path, never as a commit.
      `\x01${sha(4)} 2024-02-01\0\nD\0\x01${sha(5)} 2024-02-02\0`;
    const runner: GitRunner = (args) => (args[0] === 'rev-parse' ? 'true\nfalse\n\n' : args[0] === 'config' ? undefined : out);
    const history = readPathHistory('/repo', runner)!;
    expect(history.exactRenamesOnly).toBe(false);
    // b.md exists now, but it was re-created after it moved to c.md: the chain follows the content to c.md.
    const exists = (rel: string) => rel === 'c.md' || rel === 'b.md';
    expect(history.fate('a.md', exists)).toEqual({
      kind: 'renamed',
      to: 'c.md',
      steps: [
        { from: 'a.md', to: 'b.md', commit: short(3), date: '2024-03-01', similarity: 87 },
        { from: 'b.md', to: 'c.md', commit: short(1), date: '2024-03-03', similarity: 100 },
      ],
    });
    expect(history.fate('gone.md', exists)).toEqual({ kind: 'deleted', path: 'gone.md', commit: short(2), date: '2024-03-02', steps: [] });
    expect(history.fate('x.md', exists)).toBeUndefined();
    expect(history.fate('A.md', exists)).toBeUndefined(); // exact case
    expect(history.fate(`\x01${sha(5)} 2024-02-02`, exists)?.kind).toBe('deleted');
    expect(history.fate('a.md', () => false)).toBeUndefined(); // c.md gone without a recorded departure: no claim
  });
});
