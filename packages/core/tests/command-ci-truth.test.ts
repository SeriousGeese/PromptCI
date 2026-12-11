/**
 * #399: command checks read the CI workflows as ground truth. A command CI runs in
 * the same directory is never reported; a missing script, make target or just recipe
 * in a manifest that exists is tagged as a manifest miss; a command CI performs with
 * another package manager is a CI contradiction. Each kind carries its own tag.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { buildRepoContext } from '../src/repo-context.js';
import type { RepoContext } from '../src/repo-context.js';
import { ciRuns } from '../src/ci-alignment.js';
import { COMMAND_TIER_TAGS, detectCommandValidity } from '../src/command-validity.js';
import { UNSCORED_TAG } from '../src/health-score.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const TRIGGER = path.join(EXAMPLES, 'fixture-cmd-ci-truth');
const CLEAN = path.join(EXAMPLES, 'fixture-cmd-ci-truth-clean');

function commandFindings(issues: Array<{ category: string; title: string; tags?: string[] }>): string[] {
  return issues
    .filter((i) => i.category === 'command_validity')
    .map((i) => `${i.title} [${(i.tags ?? []).join(',')}]`)
    .sort();
}

describe('fixture-cmd-ci-truth (#399)', () => {
  it('reports each kind of command finding with its tier tag, all unscored', async () => {
    const report = await scan({ repoPath: TRIGGER });
    expect(commandFindings(report.issues)).toEqual([
      // CI runs `pnpm test` at the root and package.json names pnpm.
      `Command may not match CI: \`npm test\` [${UNSCORED_TAG},${COMMAND_TIER_TAGS.ciContradiction}]`,
      // CI runs docs:build in site/, not at the root: not verified, so still a hint.
      `Command may need a working directory: \`pnpm run docs:build\` [${UNSCORED_TAG},${COMMAND_TIER_TAGS.hint}]`,
      // Only quoted inside an echo message in CI: not a command CI runs.
      `Possible reference to missing command or file: \`pnpm run typecheck\` [${UNSCORED_TAG},${COMMAND_TIER_TAGS.manifest}]`,
      `Possible reference to missing command or file: \`just deploy\` [${UNSCORED_TAG},${COMMAND_TIER_TAGS.manifest}]`,
    ].sort());
  });
});

describe('fixture-cmd-ci-truth-clean (#399)', () => {
  it('reports no command finding', async () => {
    const report = await scan({ repoPath: CLEAN });
    expect(commandFindings(report.issues)).toEqual([]);
  });

  it('leaves a CI-verified command to no other check either', async () => {
    const report = await scan({ repoPath: CLEAN });
    expect(report.issues.filter((i) => /missing-script/.test(i.id)).map((i) => i.id)).toEqual([]);
  });

  it('is clean because of CI: without the workflows, the commands CI runs are reported', async () => {
    const context = await buildRepoContext({ repoPath: CLEAN });
    const blind: RepoContext = { ...context, workflows: { files: [], commands: [], sources: [] } };
    const titles = detectCommandValidity(blind).map((i) => i.title).sort();
    expect(titles).toEqual([
      'Possible reference to missing command or file: `pnpm gen`',
      'Possible reference to missing command or file: `pnpm run gen`',
      'Possible reference to missing command or file: `pnpm run docs:build`',
    ].sort());
  });
});

// ── ciRuns: what CI runs, and where ───────────────────────────────────────────

function contextWith(workflow: string): RepoContext {
  const commands: RepoContext['workflows']['commands'] = [];
  const lines = workflow.split('\n');
  lines.forEach((line, i) => {
    const m = /^(\s*)(?:-\s*)?run:\s*(.*)$/.exec(line);
    if (!m) return;
    const rest = m[2]!.trim();
    if (rest && !/^[|>]/.test(rest)) {
      commands.push({ filePath: '.github/workflows/ci.yml', command: rest, line: i + 1 });
      return;
    }
    const block: string[] = [];
    for (let j = i + 1; j < lines.length && (lines[j]!.trim() === '' || /^\s*/.exec(lines[j]!)![0].length > m[1]!.length); j++) {
      if (lines[j]!.trim()) block.push(lines[j]!.trim());
    }
    commands.push({ filePath: '.github/workflows/ci.yml', command: block.join('\n'), line: i + 1 });
  });
  return {
    workflows: { files: ['.github/workflows/ci.yml'], commands, sources: [{ filePath: '.github/workflows/ci.yml', content: workflow }] },
  } as unknown as RepoContext;
}

// The workflow reader also takes `defaults: run:` for a script (its keys, with no directory): left out here.
const where = (context: RepoContext) =>
  ciRuns(context).filter((r) => !/^[\w-]+:\s/.test(r.segment)).map((r) => `${r.cwd ?? '?'}: ${r.segment}`);

describe('ciRuns (#399)', () => {
  it('reads the step, job and workflow working-directory, in that order', () => {
    const workflow = [
      'on: [pull_request]',
      'defaults:',
      '  run:',
      '    working-directory: top',
      'jobs:',
      '  a:',
      '    steps:',
      '      - run: pnpm one',
      '      - name: own',
      '        working-directory: ./step/dir',
      '        run: pnpm two',
      '  b:',
      '    defaults:',
      '      run:',
      '        working-directory: job',
      '    steps:',
      '    - run: pnpm three',
      '    - uses: some/action@v1',
      '      with:',
      '        working-directory: not-the-step',
      '    - run: pnpm four',
    ].join('\n');
    expect(where(contextWith(workflow))).toEqual(['top: pnpm one', 'step/dir: pnpm two', 'job: pnpm three', 'job: pnpm four']);
  });

  it('follows cd through a script, and treats a computed directory as unknown, never as the root', () => {
    const workflow = [
      'on: [push]',
      'jobs:',
      '  a:',
      '    steps:',
      '      - run: |',
      '          cd packages/web && pnpm build',
      '          FOO=1 pnpm test',
      '          cd "$GITHUB_WORKSPACE"',
      '          pnpm lint',
      '          cd $DIR; pnpm x',
      '      - working-directory: ${{ matrix.dir }}',
      '        run: pnpm y',
    ].join('\n');
    expect(where(contextWith(workflow))).toEqual([
      'packages/web: pnpm build',
      'packages/web: pnpm test',
      '.: pnpm lint',
      '?: pnpm x',
      '?: pnpm y',
    ]);
  });

  it('does not split a command out of a quoted message', () => {
    const workflow = [
      'on: [push]',
      'jobs:',
      '  a:',
      '    steps:',
      '      - run: pnpm build && { git diff --quiet || (echo "regenerate with `cd pkg && pnpm gen`; then commit"; exit 1); }',
    ].join('\n');
    expect(where(contextWith(workflow))).toEqual([
      '.: pnpm build',
      '.: git diff --quiet',
      '.: echo "regenerate with `cd pkg && pnpm gen`; then commit"',
      '.: exit 1',
    ]);
  });

  it('restores the directory after a subshell, and does not split inside $( )', () => {
    const workflow = [
      'on: [push]',
      'jobs:',
      '  a:',
      '    steps:',
      '      - run: (cd app && pnpm test) && pnpm lint',
      '      - run: V=$(cd app && pwd); pnpm build',
    ].join('\n');
    expect(where(contextWith(workflow))).toEqual(['app: pnpm test', '.: pnpm lint', '.: pnpm build']);
  });

  it('leaves a workflow it has no text for without a directory', () => {
    const context = contextWith('on: [push]\njobs:\n  a:\n    steps:\n      - run: pnpm z');
    context.workflows.sources = [];
    expect(where(context)).toEqual(['?: pnpm z']);
  });
});

// ── Near misses on a repository built for the test ───────────────────────────

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-399-'));
  made.push(root);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return root;
}

async function titles(files: Record<string, string>): Promise<string[]> {
  const context = await buildRepoContext({ repoPath: repo(files) });
  return detectCommandValidity(context).map((i) => `${i.title} [${(i.tags ?? []).slice(1).join(',')}]`);
}

const PNPM_CI = 'on: [pull_request]\njobs:\n  t:\n    steps:\n      - run: pnpm test\n';

describe('CI contradiction near misses (#399)', () => {
  it('needs the lockfile to agree with CI', async () => {
    const base = { '.github/workflows/ci.yml': PNPM_CI, 'AGENTS.md': 'Run `npm test` first.\n' };
    expect(await titles({ ...base, 'package.json': '{"scripts":{"test":"x"}}', 'pnpm-lock.yaml': '' })).toEqual([
      `Command may not match CI: \`npm test\` [${COMMAND_TIER_TAGS.ciContradiction}]`,
    ]);
    // An npm lockfile: CI and the lockfile disagree, so the instruction is not the odd one out.
    expect(await titles({ ...base, 'package.json': '{"scripts":{"test":"x"}}', 'package-lock.json': '{}' })).toEqual([]);
    // No lockfile and no packageManager field: nothing confirms CI's choice.
    expect(await titles({ ...base, 'package.json': '{"scripts":{"test":"x"}}' })).toEqual([]);
  });

  it('compares the same directory, and says nothing when CI also uses the instruction\'s manager', async () => {
    const lock = { 'package.json': '{"scripts":{"test":"x"}}', 'pnpm-lock.yaml': '', 'web/package.json': '{"scripts":{"test":"x"}}' };
    expect(await titles({ ...lock, '.github/workflows/ci.yml': PNPM_CI, 'AGENTS.md': '`cd web && npm test`\n' })).toEqual([]);
    const both = `${PNPM_CI}      - run: npm test\n`;
    expect(await titles({ ...lock, '.github/workflows/ci.yml': both, 'AGENTS.md': 'Run `npm test` first.\n' })).toEqual([]);
  });

  it('needs the instruction to run the task script itself, and CI too', async () => {
    const lock = { 'package.json': '{"scripts":{"test":"x","test:e2e":"y"}}', 'pnpm-lock.yaml': '' };
    // `test:e2e` is a test task, but not the `test` script CI runs.
    expect(await titles({ ...lock, '.github/workflows/ci.yml': PNPM_CI, 'AGENTS.md': 'Run `npm run test:e2e`.\n' })).toEqual([]);
    // CI only runs a variant: nothing says how CI would run `test` itself.
    const variant = 'on: [pull_request]\njobs:\n  t:\n    steps:\n      - run: pnpm test:e2e\n';
    expect(await titles({ ...lock, '.github/workflows/ci.yml': variant, 'AGENTS.md': 'Run `npm test`.\n' })).toEqual([]);
  });

  it('is never reported for a command CI runs, in any workflow', async () => {
    const files = {
      'package.json': '{"scripts":{"test":"x"}}',
      'pnpm-lock.yaml': '',
      '.github/workflows/ci.yml': PNPM_CI,
      '.github/workflows/nightly.yml': 'on:\n  schedule:\n    - cron: "0 0 * * *"\njobs:\n  n:\n    steps:\n      - run: npm test\n',
      'AGENTS.md': 'Run `npm test`.\n',
    };
    expect(await titles(files)).toEqual([]);
  });

  it('lets a gating run in an unknown directory with the instruction\'s manager veto it', async () => {
    const matrix = `${PNPM_CI}      - working-directory: \${{ matrix.dir }}\n        run: npm test\n`;
    const files = { 'package.json': '{"scripts":{"test":"x"}}', 'pnpm-lock.yaml': '', '.github/workflows/ci.yml': matrix, 'AGENTS.md': 'Run `npm test`.\n' };
    expect(await titles(files)).toEqual([]);
  });

  it('reads the lockfile of a nested instruction file\'s own project', async () => {
    const files = {
      'package.json': '{"scripts":{"test":"x"}}',
      'pnpm-lock.yaml': '',
      '.github/workflows/ci.yml': PNPM_CI,
      'tools/package-lock.json': '{}',
      'tools/AGENTS.md': 'Run `npm test`.\n',
    };
    expect(await titles(files)).toEqual([]);
  });

  it('reports one finding per file and manager', async () => {
    const files = {
      'package.json': '{"scripts":{"test":"x","lint":"y"}}',
      'pnpm-lock.yaml': '',
      '.github/workflows/ci.yml': `${PNPM_CI}      - run: pnpm lint\n`,
      'AGENTS.md': 'Run `yarn test`, then `yarn lint`.\n',
    };
    expect(await titles(files)).toEqual([`Command may not match CI: \`yarn test\` [${COMMAND_TIER_TAGS.ciContradiction}]`]);
  });

  it('stands down when the scored package-manager mismatch already reports that manager in the file', async () => {
    const files = {
      'package.json': '{"scripts":{"test":"x","lint":"y"}}',
      'pnpm-lock.yaml': '',
      '.github/workflows/ci.yml': `${PNPM_CI}      - run: pnpm lint\n`,
      'AGENTS.md': 'Run `npm test`, then `npm run lint`.\n',
    };
    const root = repo(files);
    const report = await scan({ repoPath: root });
    // The scored finding names this file for npm ...
    const mismatch = report.issues.find((i) => i.id === 'manifest-package-manager-mismatch');
    expect(mismatch?.filePaths.map((p) => path.basename(p))).toEqual(['AGENTS.md']);
    // ... so the CI contradiction says nothing about the same npm-for-pnpm mismatch.
    expect(report.issues.filter((i) => (i.tags ?? []).includes(COMMAND_TIER_TAGS.ciContradiction))).toEqual([]);
    // Another file with only `npm test`, which the scored check does not count, keeps its finding.
    const other = repo({ ...files, 'AGENTS.md': 'Run `npm test`.\n' });
    const otherReport = await scan({ repoPath: other });
    expect(otherReport.issues.some((i) => i.id === 'manifest-package-manager-mismatch')).toBe(false);
    expect(otherReport.issues.filter((i) => (i.tags ?? []).includes(COMMAND_TIER_TAGS.ciContradiction)).map((i) => i.title)).toEqual([
      'Command may not match CI: `npm test`',
    ]);
  });
});

describe('CI verification keys (#399)', () => {
  it('keeps the arguments of a package manager\'s own commands, so another workspace is not verified', async () => {
    const files = {
      'package.json': '{"private":true,"workspaces":["packages/*"],"scripts":{"build":"x"}}',
      'yarn.lock': '',
      'packages/a/package.json': '{"name":"a","scripts":{"build":"x"}}',
      '.github/workflows/ci.yml': 'on: [pull_request]\njobs:\n  t:\n    steps:\n      - run: yarn workspace a build\n',
      'AGENTS.md': '```sh\nyarn workspace a build\nyarn workspace b build\n```\n',
    };
    expect(await titles(files)).toEqual([`Possible reference to missing command or file: \`yarn workspace b\` [${COMMAND_TIER_TAGS.manifest}]`]);
  });
});

describe('just recipes (#399)', () => {
  it('reads the nearest justfile, and does not judge one that takes recipes from elsewhere', async () => {
    const doc = '```sh\njust ship\n```\n';
    expect(await titles({ justfile: 'build:\n    echo\n', 'AGENTS.md': doc })).toEqual([
      `Possible reference to missing command or file: \`just ship\` [${COMMAND_TIER_TAGS.manifest}]`,
    ]);
    expect(await titles({ justfile: 'import "more.just"\nbuild:\n    echo\n', 'AGENTS.md': doc })).toEqual([]);
    expect(await titles({ justfile: 'mod release\nbuild:\n    echo\n', 'AGENTS.md': doc })).toEqual([]);
    expect(await titles({ justfile: 'set fallback\nbuild:\n    echo\n', 'AGENTS.md': doc })).toEqual([]);
    // No justfile at all: no manifest, no finding.
    expect(await titles({ 'AGENTS.md': doc })).toEqual([]);
    // `cd tools`: just reads tools/justfile, the nearest one.
    expect(await titles({ justfile: 'ship:\n    echo\n', 'tools/Justfile': 'gen:\n    echo\n', 'AGENTS.md': '`cd tools && just ship`\n' })).toEqual([
      `Possible reference to missing command or file: \`just ship\` [${COMMAND_TIER_TAGS.manifest}]`,
    ]);
  });

  it('accepts a recipe from any justfile between a nested instruction file and the root', async () => {
    expect(await titles({ justfile: 'ship:\n    echo\n', 'tools/justfile': 'gen:\n    echo\n', 'tools/AGENTS.md': '`just ship`\n' })).toEqual([]);
  });

  it('reads recipes with parameters, quiet recipes and attributes on the same line', async () => {
    const justfile = [
      '[private]',
      'hidden:',
      '    echo',
      '[no-cd] [linux] inline:',
      '    echo',
      '@quiet:',
      '    echo',
      "serve port='8080' *flags='':",
      '    echo',
      'version := "1"',
      'export TOKEN := "x"',
    ].join('\n');
    const doc = '```sh\njust hidden\njust inline\njust quiet\njust serve 9000\njust version\n```\n';
    expect(await titles({ justfile, 'AGENTS.md': doc })).toEqual([
      // A variable is not a recipe.
      `Possible reference to missing command or file: \`just version\` [${COMMAND_TIER_TAGS.manifest}]`,
    ]);
  });

  it('is never read in prose', async () => {
    expect(await titles({ justfile: 'build:\n    echo\n', 'AGENTS.md': 'You can just run it, or just ship it.\n' })).toEqual([]);
  });
});
