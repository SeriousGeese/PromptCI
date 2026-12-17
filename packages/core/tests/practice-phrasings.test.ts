/**
 * #389: plain-language agent practices, exact-case file names and a Security
 * list item, against two fixtures. fixture-practice-phrasings-clean holds the
 * shapes an unseen-set measurement found misread; fixture-practice-phrasings
 * holds the near misses that must still be reported.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { HINT_CHECKS } from './hint-opt-in.js';
import { scanFiles } from '../src/scanner.js';
import { detectAgentPractices, detectMissingPractices, MISSING_PRACTICES_ISSUE_ID } from '../src/agent-practices.js';
import { hasExactCase } from '../src/exact-case.js';
import type { InstructionFile } from '../src/types.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const NO_SECURITY = 'No security or secret-handling rules found';

function file(content: string): InstructionFile {
  return {
    path: '/repo/AGENTS.md',
    relativePath: 'AGENTS.md',
    fileType: 'agents',
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

function notFound(content: string): string[] {
  const issue = detectMissingPractices([file(content)]).find((i) => i.id === MISSING_PRACTICES_ISSUE_ID);
  return (issue?.evidence ?? []).filter((e) => e.startsWith('Not found: ')).map((e) => e.slice('Not found: '.length));
}

describe('examples/fixture-practice-phrasings-clean', () => {
  it('finds every practice, counts the Security item, and does not read tools.md as TOOLS.md', async () => {
    const repoPath = path.join(EXAMPLES, 'fixture-practice-phrasings-clean');
    const report = await scan({ checks: HINT_CHECKS, repoPath });
    expect(report.issues.find((i) => i.id === MISSING_PRACTICES_ISSUE_ID)?.evidence).toBeUndefined();
    expect(report.issues.map((i) => i.title)).not.toContain(NO_SECURITY);
    const scanned = (await scanFiles({ repoPath })).map((f) => f.relativePath);
    expect(scanned).toEqual(['AGENTS.md']);
  });
});

describe('examples/fixture-practice-phrasings', () => {
  it('still reports each near miss, and still reads an upper-case TOOLS.md', async () => {
    const repoPath = path.join(EXAMPLES, 'fixture-practice-phrasings');
    const report = await scan({ checks: HINT_CHECKS, repoPath });
    const practices = report.issues.find((i) => i.id === MISSING_PRACTICES_ISSUE_ID);
    expect(practices?.evidence.filter((e) => e.startsWith('Not found: '))).toEqual([
      'Not found: verification loop',
      'Not found: ask when unsure',
      'Not found: scope control',
    ]);
    expect(report.issues.map((i) => i.title)).toContain(NO_SECURITY);
    const scanned = await scanFiles({ repoPath });
    expect(scanned.map((f) => [f.relativePath, f.fileType])).toEqual([
      ['AGENTS.md', 'agents'],
      ['TOOLS.md', 'persona'],
    ]);
  });
});

describe('#389: plain-language practices', () => {
  it('counts a check run before a hand-off, on one line or as a lead-in and its list', () => {
    for (const content of [
      'Before committing, always run the formatter and linter.',
      '- Before committing, make sure `tools/fmt.sh` is run to format your code',
      'Run these before you open a pull request:\n\n- `make lint`\n- `make check` - the test suite',
      'Before pushing, rerun `just test`.',
      "Run lint and tests before committing; don't run the e2e suite locally.",
    ]) {
      expect(notFound(content), content).not.toContain('verification loop');
    }
  });

  it('still reports a verification loop that only says where tests are, or a hand-off with no check', () => {
    for (const content of [
      'Tests live in `tests/` and run with `make check`.',
      'Before committing, write a commit message that says why.',
      'Run these before you open a pull request:\n\nSome prose.\n\n- `make lint`',
      '```sh\n# run make lint before committing\n```',
      "Don't run the full test suite before committing.",
      'Before committing, run `git pull` and see that tests exist.',
      'Before committing:\n\n- run the app\n- write tests',
    ]) {
      expect(notFound(content), content).toContain('verification loop');
    }
  });

  it('counts plain-language scope control, and not a mere "unrelated" or "small"', () => {
    for (const content of [
      'Keep your changes minimal.',
      'Keep changes minimal and focused; avoid drive-by changes.',
      'Prefer smaller, focused updates over broad rewrites.',
      'One logical change per PR.',
      'Never drop a default as a side effect of an unrelated change.',
      'Do not touch documentation unrelated to the triggering code change.',
    ]) {
      expect(notFound(content), content).not.toContain('scope control');
    }
    for (const content of [
      'Do not worry about unrelated test failures on the nightly job.',
      "Don't worry about unrelated changes in `git status`.",
      'Do not be surprised by unrelated code in the diff.',
      'Unrelated modules live in `legacy/`.',
      'Keep a small helper next to the code it serves.',
    ]) {
      expect(notFound(content), content).toContain('scope control');
    }
  });

  it('counts "when in doubt, ask" but not "when in doubt" with a fallback', () => {
    expect(notFound('When in doubt, ask! The maintainers are helpful.')).not.toContain('ask when unsure');
    expect(notFound('When in doubt, check with a maintainer.')).not.toContain('ask when unsure');
    expect(notFound('When in doubt, use the default timeout.')).toContain('ask when unsure');
    expect(notFound('When in doubt, consult the style guide.')).toContain('ask when unsure');
  });
});

describe('#389: plain-language forms and the per-file checks', () => {
  const typed = (content: string, filePath: string, fileType: InstructionFile['fileType']): InstructionFile => ({
    ...file(content),
    path: filePath,
    relativePath: filePath.replace(/^\/repo\//, ''),
    fileType,
  });

  it('a plain-language form clears "not found" but names no file as the source of a new per-file gap', () => {
    const claude = typed('# Rules\nRun pnpm test before committing.\nWhen in doubt, ask!', '/repo/CLAUDE.md', 'claude');
    const copilot = typed('# Copilot\nRun pnpm test before committing.', '/repo/.github/copilot-instructions.md', 'copilot');
    const issues = detectAgentPractices([claude, copilot]);
    const practices = issues.find((i) => i.id === MISSING_PRACTICES_ISSUE_ID);
    expect(practices?.evidence).not.toContain('Not found: ask when unsure');
    expect(issues.filter((i) => i.title.includes('ask when unsure'))).toEqual([]);
  });

  it('#403: a file whose only rule is plain-language is not reported as having no behavioral guidance', () => {
    const agents = typed('# Rules\nRun pnpm test before committing.', '/repo/AGENTS.md', 'agents');
    const claude = typed('# Claude\nKeep your changes minimal.', '/repo/CLAUDE.md', 'claude');
    // A plain-language form only removes a finding: no per-rule finding takes the coarse one's place.
    expect(detectAgentPractices([agents, claude]).filter((i) => /^per-file-/.test(i.id))).toEqual([]);
  });

  it('#403: a file with a rule in the usual wording still gets its per-rule findings', () => {
    const agents = typed('# Rules\nRun pnpm test before committing.', '/repo/AGENTS.md', 'agents');
    const claude = typed('# Claude\nPrefer focused diffs.\nKeep scope small.', '/repo/CLAUDE.md', 'claude');
    const titles = detectAgentPractices([agents, claude]).map((i) => i.title);
    expect(titles).toContain('Missing critical guidance "verification loop" in CLAUDE.md');
  });

  it('#403: a plain-language form still names no file as the source of a "no behavioral guidance" finding', () => {
    const agents = typed('# Rules\nKeep scope small.\nVerify that the tests pass before committing.', '/repo/AGENTS.md', 'agents');
    const claude = typed('# Claude\nUse British spelling in docs.', '/repo/CLAUDE.md', 'claude');
    expect(detectAgentPractices([agents, claude]).filter((i) => /^per-file-/.test(i.id))).toEqual([]);
  });
});

describe('#403: scope and verification said in other words', () => {
  it('counts the scope itself being kept small, and not a scope that is something else', () => {
    for (const content of [
      'Write code for the most common usecase. Keep scope small.',
      'Keep the scope of each PR narrow.',
      'Stay within the scope of the task.',
      "Don't expand the scope without asking.",
      'Avoid scope creep.',
    ]) {
      expect(notFound(content), content).not.toContain('scope control');
    }
    for (const content of [
      'Keep the scope list minimal when you request an OAuth token.',
      'Variables in block scope are small and short-lived.',
      'Scope creep was the reason for the 2.0 rewrite.',
      'The scope of the task is in the issue.',
    ]) {
      expect(notFound(content), content).toContain('scope control');
    }
  });

  it('counts a result checked, or a check that must pass, before a hand-off', () => {
    for (const content of [
      'Verify that the tests pass before committing.',
      'Regression tests must fail without the fix. Verify that before committing them.',
      'Before you open a pull request, make sure lint is clean.',
      'All tests must pass before pushing.',
      'Before committing, confirm:\n\n- the build succeeds\n- nothing else changed',
    ]) {
      expect(notFound(content), content).not.toContain('verification loop');
    }
    for (const content of [
      'Verify your signing key before committing.',
      'No need to verify the tests before committing a docs-only change.',
      'Verify that the tests pass.',
      'Tests must pass in CI.',
      'Before committing, check the build directory is ignored.',
      '- [ ] Verify that the tests pass before committing',
    ]) {
      expect(notFound(content), content).toContain('verification loop');
    }
  });
});

describe('examples/fixture-practice-wording-clean and fixture-practice-wording (#403)', () => {
  const perFile = async (name: string) =>
    (await scan({ checks: HINT_CHECKS, repoPath: path.join(EXAMPLES, name) })).issues.filter((i) => /^per-file-/.test(i.id)).map((i) => i.title);

  it('reports no per-file gap for a CLAUDE.md that states its rules in plain language', async () => {
    expect(await perFile('fixture-practice-wording-clean')).toEqual([]);
  });

  it('still reports a CLAUDE.md whose lines only share words with a rule', async () => {
    expect(await perFile('fixture-practice-wording')).toEqual(['No behavioral guidance in CLAUDE.md']);
  });
});

describe('#389: exact-case file names', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('matches a name only with the case its directory lists', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-case-'));
    fs.mkdirSync(path.join(dir, '.github'));
    fs.writeFileSync(path.join(dir, 'tools.md'), '# guide\n');
    fs.writeFileSync(path.join(dir, '.github', 'copilot-instructions.md'), '# rules\n');
    expect(hasExactCase(dir, 'tools.md')).toBe(true);
    expect(hasExactCase(dir, 'TOOLS.md')).toBe(false);
    expect(hasExactCase(dir, '.github/copilot-instructions.md')).toBe(true);
    expect(hasExactCase(dir, '.GitHub/copilot-instructions.md')).toBe(false);
  });

  it('rejects a name a case-insensitive filesystem would answer, judged on the listing alone', () => {
    // The listing is what a case-insensitive filesystem returns for a directory holding tools.md;
    // a stat of TOOLS.md would succeed there, the listing does not carry that spelling.
    const root = path.resolve('/repo');
    const listings = new Map([[root, new Set(['tools.md', '.github'])], [path.join(root, '.github'), new Set(['copilot-instructions.md'])]]);
    expect(hasExactCase(root, 'TOOLS.md', listings)).toBe(false);
    expect(hasExactCase(root, 'tools.md', listings)).toBe(true);
    expect(hasExactCase(root, '.github/Copilot-Instructions.md', listings)).toBe(false);
    expect(hasExactCase(root, '.github/copilot-instructions.md', listings)).toBe(true);
  });

  it('does not scan a lower-case tools.md as the TOOLS.md persona file', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-case-'));
    fs.writeFileSync(path.join(dir, 'tools.md'), '# Tool helpers\nA user guide.\n');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Rules\nRun `make check` before committing.\n');
    const scanned = await scanFiles({ repoPath: dir });
    expect(scanned.map((f) => f.relativePath)).toEqual(['AGENTS.md']);
  });
});
