// The #508 guard itself: it has to see ignored report output, and it has to leave a developer's
// existing leftovers alone.

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { examplesStatus, failureMessage, newEntries } from './examples-cleanliness-guard.mjs';

let repo;

function write(relativePath, content = 'x\n') {
  const file = path.join(repo, relativePath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-examples-guard-'));
  execFileSync('git', ['init', '--quiet'], { cwd: repo });
  // The same rules as this repository's .gitignore.
  write('.gitignore', '**/.promptci/*\n!**/.promptci/config.json\n');
  write('examples/fixture-a/AGENTS.md');
  write('examples/fixture-a/.promptci/config.json', '{}\n');
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync(
    'git',
    ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixtures'],
    { cwd: repo },
  );
});

afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('examples/ cleanliness guard (#508)', () => {
  it('reports nothing for a clean checkout', () => {
    expect(examplesStatus(repo)).toEqual([]);
  });

  it('sees ignored report output, untracked files and edits to a fixture', () => {
    const before = examplesStatus(repo);
    write('examples/fixture-a/.promptci/report.json');
    write('examples/fixture-a/.promptci/history/2026-01-01.md');
    write('examples/fixture-b/AGENTS.md');
    write('examples/fixture-a/AGENTS.md', 'changed\n');
    expect(newEntries(before, examplesStatus(repo))).toEqual([
      ' M examples/fixture-a/AGENTS.md',
      '!! examples/fixture-a/.promptci/history/2026-01-01.md',
      '!! examples/fixture-a/.promptci/report.json',
      '?? examples/fixture-b/AGENTS.md',
    ]);
  });

  it('ignores what was already there before the run, and changes outside examples/', () => {
    write('examples/fixture-a/.promptci/latest.md');
    const before = examplesStatus(repo);
    expect(before).toEqual(['!! examples/fixture-a/.promptci/latest.md']);
    write('.promptci/report.json');
    write('notes.txt');
    expect(newEntries(before, examplesStatus(repo))).toEqual([]);
  });

  it('names each new path in the failure message', () => {
    const message = failureMessage(['!! examples/fixture-a/.promptci/report.json']);
    expect(message).toContain('  !! examples/fixture-a/.promptci/report.json');
    expect(message).toContain('--output');
  });
});
