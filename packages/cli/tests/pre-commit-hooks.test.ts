import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commitHookFilesPattern } from '@promptci/core';
import { HOOK_COMMAND, renderHookSnippet } from '../src/commands/pre-commit.js';

/**
 * `.pre-commit-hooks.yaml` (#470) is what the pre-commit framework reads from
 * this repository. Like action.yml (see action-yml.test.ts) it installs a
 * PINNED @promptci/cli, and the pin's failure mode is the same drift: a release
 * that bumps the package but not the hook ships a hook stuck on the old CLI.
 *
 * Its `files:` filter is a second thing that can drift, from the scanner's own
 * idea of which files it reads. Both are held in place here, and so are the
 * documented snippets, which are what users copy.
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const hooksYaml = fs.readFileSync(path.join(repoRoot, '.pre-commit-hooks.yaml'), 'utf-8');
const cliReference = fs.readFileSync(path.join(repoRoot, 'Docs', 'cli-reference.md'), 'utf-8');
const { version } = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'packages', 'cli', 'package.json'), 'utf-8'),
) as { version: string };

/** The value of a top-level key of the one hook, quotes removed. The file is flat, so a line match is enough. */
function hookValue(key: string): string {
  const match = new RegExp(`^  ${key}: (.*)$`, 'm').exec(hooksYaml);
  expect(match, `.pre-commit-hooks.yaml should set ${key}`).not.toBeNull();
  return match![1]!.replace(/^'(.*)'$/, '$1');
}

describe('.pre-commit-hooks.yaml', () => {
  it('declares one hook, with the id the documented snippet uses', () => {
    expect(hooksYaml.match(/^- id: /gm)).toHaveLength(1);
    expect(hooksYaml).toContain('- id: promptci\n');
  });

  it('pins the CLI it installs to the CLI package version', () => {
    expect(hookValue('language')).toBe('node');
    expect(hookValue('additional_dependencies')).toBe(`['@promptci/cli@${version}']`);
  });

  it('runs review-diff on the working tree and fails on a regression', () => {
    const args = hookValue('args').replace(/^\[|\]$/g, '').split(/,\s*/).join(' ');
    expect(`${hookValue('entry').replace(/^promptci /, '')} ${args}`).toBe(HOOK_COMMAND);
    // review-diff looks at the repository, not at a list of files.
    expect(hookValue('pass_filenames')).toBe('false');
  });

  it('runs only for the files the scanner reads: `files:` is the derived pattern', () => {
    expect(hookValue('files')).toBe(commitHookFilesPattern());
  });

  it('is LF-only, so the pattern reads the same on every checkout', () => {
    expect(hooksYaml).not.toContain('\r');
  });
});

describe('documented commit hook snippets', () => {
  it('README shows the pre-commit framework snippet at the current version', () => {
    const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf-8');
    expect(readme).toContain(renderHookSnippet('pre-commit', version).snippet);
  });

  it.each(['pre-commit', 'husky', 'lefthook', 'git-hooks'] as const)(
    'Docs/cli-reference.md shows the %s snippet exactly as `init --pre-commit` prints it',
    (manager) => {
      expect(cliReference).toContain(renderHookSnippet(manager, version).snippet);
    },
  );
});
