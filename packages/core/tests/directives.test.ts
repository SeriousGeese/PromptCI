/**
 * #623: the directive classifier. `classifyLine` reads one line, `extractDirectives` a whole file;
 * both are built on the sentence-role grammar, so a description, a question or a heading is never a
 * directive.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { classifyLine, extractDirectives, type DirectiveKind } from '../src/directives.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

const prose = (line: string, heading: string | null = null) => classifyLine(line, { heading, inCodeFence: false });
const fenced = (line: string, heading: string | null) => classifyLine(line, { heading, inCodeFence: true });

describe('classifyLine: rule sentences', () => {
  it.each<[string, DirectiveKind]>([
    ['Never commit secrets.', 'must_not'],
    ['Do not edit generated files.', 'must_not'],
    ["- Don't add star imports.", 'must_not'],
    ['No emojis in commit messages.', 'must_not'],
    ['Agents must not tag contributors.', 'must_not'],
    ['Agents should never force-push.', 'must_not'],
    ['No force pushes to main.', 'must_not'],
    ['No new dependencies without approval.', 'must_not'],
    ['No tests should be skipped.', 'must_not'],
    ['Note: Run the tests first.', 'must'],
    ['Important: Never commit secrets.', 'must_not'],
    ['    - Never push to main', 'must_not'],
    ['Avoid default exports.', 'should_not'],
    ['You should not mock the database.', 'should_not'],
    ['Try not to add dependencies.', 'should_not'],
    ["Don't reformat files where possible.", 'should_not'],
    ['Run the tests.', 'must'],
    ['Always sign off commits.', 'must'],
    ['You must use pnpm.', 'must'],
    ['Tests must pass.', 'must'],
    ['If the build fails, rerun it.', 'must'],
    ['Remove code that should not ship.', 'must'],
    ['Prefer named exports.', 'should'],
    ['Consider adding a test.', 'should'],
    ['You should add a test for every fix.', 'should'],
    ['Skills should be symlinks.', 'should'],
    ['Use tabs where possible.', 'should'],
    ['Run `pnpm lint` before committing.', 'sequence'],
    ['After editing the schema, regenerate the types.', 'sequence'],
    ['Before committing: run `pnpm test`.', 'sequence'],
    ['Build first, then run the tests.', 'sequence'],
    ['Once the build passes, push the branch.', 'sequence'],
  ])('reads "%s" as %s', (line, kind) => {
    expect(prose(line)).toBe(kind);
  });

  it.each([
    // A report that there is nothing, not a prohibition.
    'No findings.',
    'No tests yet.',
    'No issues found.',
    'No errors were found.',
    'No known issues.',
    'No changes needed.',
    // A line of a status record: what follows the label says what is going on.
    'Active Task: Fix the login bug',
    'Status: Fix the build',
    'Next: run the migration',
    'TODO: add tests',
    '- **Status:** Fix the flaky test',
    'The module never checks membership.',
    'This repo is a pnpm workspace with two packages.',
    'Adapters are loaded once at start-up, so a change to one needs a restart.',
    '## Never commit secrets',
    'What should the agent do first?',
    'See [CONTRIBUTING.md](CONTRIBUTING.md).',
    'You may use any editor.',
    '`pnpm test`',
    '',
    '```bash',
    '| Rule | Why |',
    '| Never push to main | It is protected |',
  ])('reads "%s" as no directive', (line) => {
    expect(prose(line)).toBeNull();
  });

  it('does not read a name with what it does as a rule', () => {
    // The words after the colon describe the thing named, in the imperative mood.
    expect(prose('- `AuthWithHttp()`: Handle HTTP-based authentication')).toBeNull();
    expect(prose('- `ac/`: access controller that manages firewall rules')).toBeNull();
    expect(prose('- `--force`: never pass this flag in CI.')).toBe('must_not');
    expect(prose('- `pnpm lint`: always run it on changed files.')).toBe('must');
    expect(prose('- `pnpm lint`: run it before pushing.')).toBe('sequence');
  });

  it('reads a name with what it is as a description when a dash follows the name', () => {
    // "`reporters/` — output reporters" says what the folder is. "Output" is a verb of the
    // imperative list, so the role grammar reads the clause as a rule.
    expect(prose('- `src/reporter/` — output reporters')).toBeNull();
    expect(prose('- `scripts/` - release scripts')).toBeNull();
    expect(prose('- `Makefile` -- build automation')).toBeNull();
    expect(prose('- `tests/` – test fixtures and helpers')).toBeNull();
    expect(prose('- `tests/` — Test fixtures (internal + OpenAPI specs)')).toBeNull();
    expect(prose('- `dist/` — output')).toBeNull();
    expect(prose('`scripts/` — release scripts')).toBeNull();
    expect(prose('1. `scripts/` — release scripts')).toBeNull();
    // A clause further on that is no rule changes nothing, and a semicolon in a code span starts none.
    expect(prose('- `target/` — build output; `target/debug/plan` is the built binary')).toBeNull();
    expect(prose('- `tests/` — test fixtures of `plan --all; keep going`')).toBeNull();
  });

  it('keeps a rule behind a name and a dash', () => {
    // A negation anywhere in the clause, not only at its start.
    expect(prose('- `--force` — never pass this flag in CI.')).toBe('must_not');
    expect(prose('- `make seed` — load fixtures, never run it in prod')).toBe('must');
    expect(prose('- `make seed` — load fixtures and never run it in prod')).toBe('must');
    expect(prose('- `make seed` — load fixtures but do not run it in prod')).toBe('must');
    expect(prose('- `make seed` — load fixtures (never in prod)')).toBe('must');
    expect(prose('- `fixtures/` — test data, never load it in production')).toBe('must');
    expect(prose('- `fixtures/` — test data (never in prod)')).toBe('must');
    expect(prose('- `fixtures/` — test data, not for production')).toBe('must');
    // A modal, an order word, a condition.
    expect(prose('- `pnpm lint` — always run it on changed files.')).toBe('must');
    expect(prose('- `pnpm lint` — run it before pushing.')).toBe('sequence');
    expect(prose('- `src/rounds/` — rounds must not span two depots.')).toBe('must_not');
    expect(prose('- `fixtures/` — test data that must stay under 1 MB')).toBe('must');
    expect(prose('- `schema.sql` — when you change the schema, regenerate it')).toBe('must');
    expect(prose('- `fixtures/` — test data; if you add a depot, add its rounds')).toBe('must');
    // An imperative that tells the reader what to do with the name.
    expect(prose('- `pnpm` — use this instead of npm')).toBe('must');
    expect(prose('- `routes.ts` — keep this in sync with `depots.ts`')).toBe('must');
    expect(prose('- `routes.ts` — update this when you add a route')).toBe('must');
    expect(prose('- `tests/` — add a test for every fix')).toBe('must');
    expect(prose('- `vendor/` — leave this alone')).toBe('must');
    expect(prose('- `vendor/` — treat as read-only')).toBe('must');
    expect(prose('- `pnpm` — prefer this over npm')).toBe('should');
    expect(prose('- `pnpm` — prefer this.')).toBe('should');
    expect(prose('- `--dry-run` — use it on every deploy')).toBe('must');
    expect(prose('- `bundle-barrel-imports` - Import directly, avoid barrel files')).toBe('must');
    expect(prose('- `sdk/` — pin all 3 SDK packages to the same version')).toBe('must');
    expect(prose('- `seq` — set to 0 on send, ignore on receive')).toBe('must');
    expect(prose('- `mcp.json` — disable unused servers in the config')).toBe('must');
    expect(prose('- `pnpm` — build tool, use it instead of npm')).toBe('must');
    expect(prose('- `pnpm` — build tool (prefer it over npm)')).toBe('must');
  });

  it('keeps a clause that opens with a verb a rule behind a name and a dash, even one that describes', () => {
    // "`make unit` - Run unit tests only" says what the command does, in the words of an
    // instruction. Nothing in the line tells the two apart, and a lost rule costs more than a
    // description that is kept.
    expect(prose('- `make unit` - Run unit tests only')).toBe('must');
    expect(prose('- `make seed` -- load the fixtures')).toBe('must');
    expect(prose('- `AuthWithHttp()` – Handle HTTP-based authentication')).toBe('must');
    expect(prose('- `ac/` — manage the firewall rules')).toBe('must');
    // One of the nouns, used as the verb: an article, a pronoun, a preposition, an adverb or a
    // code span follows it, or a second verb is joined to it.
    expect(prose('- `parser.ts` — test the parser')).toBe('must');
    expect(prose('- `logger.ts` — log it')).toBe('must');
    expect(prose('- `logger.ts` — log to stderr')).toBe('must');
    expect(prose('- `docs/` — build incrementally')).toBe('must');
    expect(prose('- `docs/` — build `site/` from it')).toBe('must');
    expect(prose('- `docs/` — build and publish the docs')).toBe('must');
    expect(prose('- `audit.ts` — Log violations, continue processing')).toBe('must');
    expect(prose('- `tokens.ts` — Type for date format tokens')).toBe('must');
  });

  it('reads one of the nouns with a bare noun behind it as a description, which is the limit of the reading', () => {
    // "test fixtures" and "test edge cases" have the same shape. Behind a name the noun reading
    // wins; "always test edge cases" or "test all edge cases" states the rule.
    expect(prose('- `parser.ts` — test edge cases')).toBeNull();
    expect(prose('- `parser.ts` — always test edge cases')).toBe('must');
    expect(prose('- `parser.ts` — test all edge cases')).toBe('must');
  });

  it('still reads a rule behind a dash when the dash does not follow a name', () => {
    // A statement, then its rule.
    expect(prose('Size labels are automatic — set them only on request.')).toBe('must');
    expect(prose('- The `dist/` folder is generated — rebuild it with `pnpm build`.')).toBe('must');
    // Two names, or a name among words, are no name with what it is.
    expect(prose('- `a` and `b` — test fixtures')).toBe('must');
    expect(prose('- The `tests/` folder — test fixtures')).toBe('must');
    // The rule is in a clause further on: it is not what the name is.
    expect(prose('- `src/pool/` — node worker pool; keep its contract stable.')).toBe('must');
    expect(prose('- `tests/` — test fixtures; keep one file for each depot.')).toBe('must');
    expect(prose('- `tests/` — test fixtures — never edit them by hand.')).toBe('must');
    // An item of a task list is a thing to do.
    expect(prose('- [ ] `tests/` — test fixtures')).toBe('must');
    expect(prose('- [x] `tests/` — test fixtures')).toBe('must');
  });

  it('leaves the colon form as it was', () => {
    expect(prose('- `ac/`: manage the firewall rules')).toBeNull();
    expect(prose('- `src/reporter/`: output reporters')).toBeNull();
    expect(prose('- `pnpm lint`: run it before pushing.')).toBe('sequence');
  });

  it('does not read a guess about the past as a rule', () => {
    expect(prose('False negative: PromptCI missed something it should have caught.')).toBeNull();
    expect(prose('You should have seen the warning by now.')).toBeNull();
    expect(prose('Agents should have a test for every fix.')).toBe('should');
    expect(prose('Every PR must have linked tests.')).toBe('must');
  });

  it('keeps the strength of a rule whose order word is not about order', () => {
    expect(prose('Run the migration once.')).toBe('must');
    expect(prose('Name files after their component.')).toBe('must');
    expect(prose('If the build fails, then rerun it.')).toBe('must');
  });

  it('reads a positive rule under a "Before ..." heading as a step in an order', () => {
    expect(prose('- Run the smoke test.', 'Before you finish')).toBe('sequence');
    expect(prose('- Never skip the smoke test.', 'Before you finish')).toBe('must_not');
    expect(prose('- Run the smoke test.', 'Rules')).toBe('must');
  });

  it('reads nothing under a heading that lists records or samples', () => {
    expect(prose('- Add the diff command.', 'Changelog')).toBeNull();
    expect(prose('- Fix the flaky upload test.', 'TODO')).toBeNull();
    expect(prose('- Never rewrite published commits.', 'Git history')).toBe('must_not');
    expect(prose('Never commit secrets.', 'Example prompts')).toBeNull();
  });
});

describe('classifyLine: commands', () => {
  it.each([
    ['bun run typecheck', 'Commands'],
    ['pnpm test --coverage', 'Testing'],
    ['$ ./scripts/check.sh --fast', 'Verification'],
    ['CI=1 pnpm test', 'Build and test'],
    ['  cargo clippy --all-targets', 'Lint'],
    ['make check', 'Before you finish'],
  ])('reads the fenced line "%s" under "%s" as a command', (line, heading) => {
    expect(fenced(line, heading)).toBe('command');
  });

  it.each<[string, string | null]>([
    ['bun run typecheck', 'Architecture'],
    ['bun run typecheck', null],
    ['# run the unit tests', 'Commands'],
    ['', 'Commands'],
    ['PASS  src/a.test.ts', 'Testing'],
    ['Tests  42 passed', 'Testing'],
    ['const x = build();', 'Build'],
    ['Never commit secrets.', 'Commands'],
    ['pnpm test', 'Changelog'],
  ])('reads the fenced line "%s" under "%s" as no directive', (line, heading) => {
    expect(fenced(line, heading)).toBeNull();
  });

  it('reads a list item or table row that names a command under a command-like heading', () => {
    expect(prose('- `pnpm test`: the unit tests', 'Commands')).toBe('command');
    expect(prose('| `pnpm build` | Build every package |', 'Commands')).toBe('command');
    expect(prose('- `pnpm test`: the unit tests', 'Architecture')).toBeNull();
    expect(prose('- `src/index.ts`: the entry point', 'Commands')).toBeNull();
    expect(prose('| Command | Purpose |', 'Commands')).toBeNull();
    expect(prose('The suite runs `pnpm test` under the hood.', 'Testing')).toBeNull();
  });

  it('reads a described command as the command, and a bare tool name only where it leads', () => {
    expect(prose('- `pnpm build`: build the service', 'Commands')).toBe('command');
    expect(prose('- `make`: build everything', 'Build')).toBe('command');
    expect(prose('- Rebuild: `cd web && pnpm build`', 'Build')).toBe('command');
    expect(prose('- The local run needs `docker` and `gh`', 'Testing')).toBeNull();
    expect(prose('| **`pytest`** | The unit tests |', 'Testing')).toBe('command');
    expect(prose('| Unit tests | `pytest` |', 'Testing')).toBe('command');
    expect(prose('- `pnpm build`: build the service', 'Architecture')).toBeNull();
  });

  it('reads a list item that is a rule as the rule, not as a command', () => {
    expect(prose('- Run `pnpm format` when you touch Markdown.', 'Commands')).toBe('must');
  });
});

describe('extractDirectives', () => {
  it('reads no rule in a status record, whatever mood its values are in', () => {
    const record = '# Notes\n\n## Status\n\nCurrent Branch: feat/caching\nActive Task: implement cache checks\n\nHealth Score: 87\nFiles scanned: 12\nRun: do it again tomorrow\n\nNo findings.\n';
    expect(extractDirectives('AGENTS.md', record)).toEqual([]);
    // A label that introduces a rule is not a status label.
    const mixed = '# Notes\n\nStatus: green\n\nNote: Never edit the generated files.\n';
    expect(extractDirectives('AGENTS.md', mixed).map((d) => `${d.line} ${d.kind}`)).toEqual(['5 must_not']);
  });

  it('records the sentence, its line, its heading and the tokens it names', () => {
    const md = [
      '# Project',
      '',
      'Intro text.',
      '',
      '## Rules',
      '',
      '- Never commit secrets or `.env` files.',
      '- Run `pnpm lint --fix` before committing,',
      '  and fix what it reports in packages/core/src.',
    ].join('\n');
    expect(extractDirectives('AGENTS.md', md)).toEqual([
      {
        kind: 'must_not',
        text: 'Never commit secrets or `.env` files.',
        normalized: 'never commit secrets or .env files',
        line: 7,
        file: 'AGENTS.md',
        heading: 'Rules',
        tokens: ['.env'],
      },
      {
        kind: 'sequence',
        text: 'Run `pnpm lint --fix` before committing, and fix what it reports in packages/core/src.',
        normalized: 'run pnpm lint --fix before committing and fix what it reports in packages/core/src',
        line: 8,
        file: 'AGENTS.md',
        heading: 'Rules',
        tokens: ['pnpm lint --fix', '--fix', 'packages/core/src'],
      },
    ]);
  });

  it('gives a rule before the first heading a null heading', () => {
    expect(extractDirectives('CLAUDE.md', 'Always run the formatter.\n')).toMatchObject([{ kind: 'must', heading: null, line: 1 }]);
  });

  it('does not read a slash pair as a path', () => {
    expect(extractDirectives('a.md', 'Prefer small diffs and/or focused PRs.\n')[0]!.tokens).toEqual([]);
  });

  it('reads commands from shell fences under a command-like heading or one below it', () => {
    const md = [
      '## Commands',
      '',
      '### Backend',
      '',
      '```',
      'cargo test',
      '```',
      '',
      '```ts',
      'node.run()',
      '```',
      '',
      '```bash',
      'pnpm test',
    ].join('\n');
    // The TypeScript block is sample code, and the last fence never closes.
    expect(extractDirectives('a.md', md).map((d) => [d.kind, d.text, d.line, d.heading])).toEqual([['command', 'cargo test', 6, 'Backend']]);
  });

  it('drops the prompt and the trailing comment of a command, and keeps a quoted "#"', () => {
    const md = ['## Commands', '', '```sh', '$ bun run typecheck   # strict tsc', 'git commit -m "fix #12"', '```'].join('\n');
    expect(extractDirectives('a.md', md).map((d) => [d.text, d.tokens])).toEqual([
      ['bun run typecheck', ['bun run typecheck']],
      ['git commit -m "fix #12"', ['git commit -m "fix #12"', '-m']],
    ]);
  });

  it('does not take the title of the document for a command-like heading', () => {
    const md = ['# Development guide', '', '## Layout', '', '- `pnpm build` writes to `dist/`', '', '```', 'pnpm why vite', '```'].join('\n');
    expect(extractDirectives('a.md', md)).toEqual([]);
    const titled = ['# Commands', '', '```', 'pnpm test', '```'].join('\n');
    expect(extractDirectives('a.md', titled).map((d) => d.text)).toEqual(['pnpm test']);
  });

  it('reads the rules under a title that names a roadmap, examples or samples', () => {
    for (const title of ['# Sample App', '# Examples monorepo', '# roadmap-service', '# Changelog generator']) {
      const md = [title, '', 'What the project is.', '', '## Rules', '', '- Never commit secrets.'].join('\n');
      expect(extractDirectives('a.md', md).map((d) => `${d.line} ${d.kind}`), title).toEqual(['7 must_not']);
      const commands = [title, '', '## Commands', '', '```', 'pnpm test', '```'].join('\n');
      expect(extractDirectives('a.md', commands).map((d) => d.text), title).toEqual(['pnpm test']);
    }
  });

  it('still reads a document that is a changelog, and a records section at any depth, as records', () => {
    expect(extractDirectives('a.md', '# Changelog\n\n- Add the diff command.\n')).toEqual([]);
    const nested = ['# Sample App', '', '## Layout', '', '### Examples', '', '- Add the adapter to the registry.'].join('\n');
    expect(extractDirectives('a.md', nested)).toEqual([]);
    const below = ['# Guide', '', '## Roadmap', '', '### Next', '', '- Remove the legacy adapter.'].join('\n');
    expect(extractDirectives('a.md', below)).toEqual([]);
  });

  it('reads a very long line once, not once per word', () => {
    const spaced = `pnpm test${' '.repeat(200_000)}--coverage`;
    expect(classifyLine(spaced, { heading: 'Commands', inCodeFence: true })).toBe('command');
    const spans = `- ${'`gh` '.repeat(20_000)}and \`pnpm test\``;
    expect(classifyLine(spans, { heading: 'Commands', inCodeFence: false })).toBe('command');
    const md = `## Commands\n\n${spans}\n\n\`\`\`\n${spaced}\n\`\`\`\n\nNever ${'run a/b.ts and '.repeat(20_000)}stop.\n`;
    expect(extractDirectives('a.md', md).map((d) => d.kind)).toEqual(['command', 'command', 'must_not']);
  });

  // One 300 KB line of each shape took seconds while a pattern was tried again from every
  // character of the run.
  it.each<[string, string]>([
    ['at signs', '@'.repeat(300_000)],
    ['at signs before a path', `${'@'.repeat(300_000)}a/b.ts`],
    ['backticks', '`'.repeat(300_000)],
    ['backticks around a word', `${'`'.repeat(150_000)}pnpm test${'`'.repeat(149_000)}`],
    ['closing marks before a letter', `${')'.repeat(300_000)}x`],
    ['full stops inside a path', `src/${'.'.repeat(300_000)}x`],
  ])('reads a long run of %s once', (_name, run) => {
    const started = performance.now();
    classifyLine(`Never commit ${run}`, { heading: 'Rules', inCodeFence: false });
    classifyLine(`- ${run}`, { heading: 'Commands', inCodeFence: false });
    const md = `## Rules\n\nNever commit ${run}\n\n## Commands\n\n- ${run}\n- \`pnpm test\`\n`;
    const directives = extractDirectives('a.md', md);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(directives.map((d) => d.kind)).toContain('must_not');
    expect(directives.map((d) => d.text)).toContain('`pnpm test`');
  });

  it('is deterministic: the same text gives the same list', () => {
    const md = fs.readFileSync(path.join(EXAMPLES, 'fixture-directives/AGENTS.md'), 'utf8');
    expect(extractDirectives('AGENTS.md', md)).toEqual(extractDirectives('AGENTS.md', md));
  });
});

describe('examples/fixture-directives', () => {
  const md = fs.readFileSync(path.join(EXAMPLES, 'fixture-directives/AGENTS.md'), 'utf8');
  const directives = extractDirectives('AGENTS.md', md);

  it('lists every rule and command, and none of the prose', () => {
    expect(directives.map((d) => `${d.line} ${d.kind}: ${d.text}`)).toEqual([
      '8 must_not: Never commit secrets or `.env` files.',
      '9 must_not: Do not edit the generated client in `src/generated/`.',
      '10 should_not: Avoid default exports.',
      '11 should_not: You should not mock the storage layer in integration tests.',
      '12 must: Use `pnpm` for every install.',
      '13 must: Always sign off commits with `git commit -s`.',
      '14 should: Prefer small, focused pull requests.',
      '15 should: Storage adapters should be covered by a contract test.',
      '16 sequence: Run `pnpm lint` before committing, and fix what it reports.',
      '18 sequence: After editing `schema.sql`, regenerate the types.',
      '19 must: If a migration fails, stop and ask.',
      '30 command: pnpm typecheck',
      '31 command: pnpm test --coverage',
      '32 command: ./scripts/smoke.sh --fast',
      '35 command: `pnpm build`: build the service',
      '36 must: Run `pnpm format` when you touch Markdown.',
      '40 command: | `make migrate` | Apply pending migrations |',
      '59 sequence: Run the smoke test.',
      '60 sequence: Update the changelog entry.',
    ]);
  });

  it('agrees with classifyLine on every line that holds a whole directive', () => {
    const lines = md.split('\n');
    for (const d of directives) {
      // Line 16 wraps: its first line alone still reads as the same rule.
      const inCodeFence = d.kind === 'command' && !/^[-|]/.test(lines[d.line - 1]!);
      expect(classifyLine(lines[d.line - 1]!, { heading: d.heading, inCodeFence }), `line ${d.line}`).toBe(d.kind);
    }
  });

  it('names the commands, flags and paths of a directive', () => {
    const tokens = (line: number) => directives.find((d) => d.line === line)!.tokens;
    expect(tokens(9)).toEqual(['src/generated/']);
    expect(tokens(13)).toEqual(['git commit -s', '-s']);
    expect(tokens(31)).toEqual(['pnpm test --coverage', '--coverage']);
    expect(tokens(32)).toEqual(['./scripts/smoke.sh --fast', './scripts/smoke.sh', '--fast']);
    expect(tokens(40)).toEqual(['make migrate']);
  });
});

describe('a wrapped line that starts with a number', () => {
  const read = (md: string): string[] => extractDirectives('AGENTS.md', md).map((d) => `${d.line} ${d.kind}: ${d.text}`);

  it('does not cut the rule of a list item', () => {
    expect(read('- Always use the build script. Never run the one from\n  2019. It was slow back then.\n')).toEqual([
      '1 must: Always use the build script.',
      '1 must_not: Never run the one from 2019.',
    ]);
    expect(read('1. Always run the linter.\n2. Never skip the tests written in\n   2019. They still matter.\n3. Always push.\n')).toEqual([
      '1 must: Always run the linter.',
      '2 must_not: Never skip the tests written in 2019.',
      '4 must: Always push.',
    ]);
  });

  it('reads a list where the line is not indented under the item, as Markdown does', () => {
    // Left of the bullet's text, "2019." starts a numbered list in Markdown, so the rule ends there.
    expect(read('- Never run the script from\n2019. Always ask first.\n')).toEqual(['1 must_not: Never run the script from', '2 must: Always ask first.']);
    // Bullets, then steps that go on at 3.
    expect(read('- Always use pnpm\n- Always lint\n3. Never push to main\n')).toEqual([
      '1 must: Always use pnpm',
      '2 must: Always lint',
      '3 must_not: Never push to main',
    ]);
    expect(read('## Commands\n\n- `pnpm build`\n3. `pnpm test`\n')).toEqual(['3 command: `pnpm build`', '4 command: `pnpm test`']);
  });

  it('reads a step indented less than the text of the step above as a step', () => {
    expect(read('1. Always lint\n  2. Never skip tests\n')).toEqual(['1 must: Always lint', '2 must_not: Never skip tests']);
    expect(read('1. Always lint\n 2. Never skip tests\n')).toEqual(['1 must: Always lint', '2 must_not: Never skip tests']);
    expect(read('10. Always lint.\n   11. Never skip tests.\n')).toEqual(['1 must: Always lint.', '2 must_not: Never skip tests.']);
    expect(read('## Commands\n\n1. `pnpm build`\n  2. `pnpm test`\n')).toEqual(['3 command: `pnpm build`', '4 command: `pnpm test`']);
  });

  it('does not cut the rule of a list item whose marker is followed by a tab', () => {
    // The tab puts the text in column 4, and the tab of the next line stands under it.
    expect(read('-\tNever run the script from\n\t2019. It was slow.\n')).toEqual(['1 must_not: Never run the script from 2019.']);
    expect(read('1.\tNever skip the tests written in\n\t2019. They matter.\n2.\tAlways lint.\n')).toEqual([
      '1 must_not: Never skip the tests written in 2019.',
      '3 must: Always lint.',
    ]);
  });

  it('reads a marker indented four columns or more past its block as text of the rule above', () => {
    expect(read('1.   Never deploy on a Friday\n    - not even a small fix.\n')).toEqual(['1 must_not: Never deploy on a Friday - not even a small fix.']);
    // Three columns in, it is a nested item.
    expect(read('- Never deploy on a Friday\n     - Always ask first.\n')).toEqual(['1 must_not: Never deploy on a Friday', '2 must: Always ask first.']);
  });

  it('does not cut the rule of a paragraph', () => {
    expect(read('The build script is old. Never run it on a branch cut before\n2019. Always check the date first.\n')).toEqual([
      '1 must_not: Never run it on a branch cut before 2019.',
      '2 must: Always check the date first.',
    ]);
  });

  it('is not a listed command under a command-like heading', () => {
    expect(read('## Commands\n\nThe old runner was removed in\n2019. `pnpm test:legacy` went with it.\n')).toEqual([]);
    expect(read('## Commands\n\n- The old runner was removed in\n  2019. `pnpm test:legacy` went with it.\n- `pnpm test`\n')).toEqual(['5 command: `pnpm test`']);
  });

  it('still reads a numbered list of rules or commands, whatever number it starts at', () => {
    expect(read('1. Always run the linter.\n2. Never skip the tests.\n')).toEqual(['1 must: Always run the linter.', '2 must_not: Never skip the tests.']);
    // At the start of the document, and after a blank line.
    expect(read('3. Always run the linter.\n4. Never skip the tests.\n')).toEqual(['1 must: Always run the linter.', '2 must_not: Never skip the tests.']);
    expect(read('The later steps:\n\n5. Always run the linter.\n6. Never skip the tests.\n')).toEqual(['3 must: Always run the linter.', '4 must_not: Never skip the tests.']);
    expect(read('## Commands\n\n1. `pnpm build`\n2. `pnpm test`\n')).toEqual(['3 command: `pnpm build`', '4 command: `pnpm test`']);
    expect(read('## Commands\n\n4. `pnpm build`\n5. `pnpm test`\n')).toEqual(['3 command: `pnpm build`', '4 command: `pnpm test`']);
    expect(read('## Commands\n4. `pnpm build`\n5. `pnpm test`\n')).toEqual(['2 command: `pnpm build`', '3 command: `pnpm test`']);
  });
});

describe('examples/fixture-directive-wrapped-number', () => {
  const read = (name: string): string[] =>
    extractDirectives('AGENTS.md', fs.readFileSync(path.join(EXAMPLES, name, 'AGENTS.md'), 'utf8')).map((d) => `${d.kind}: ${d.text}`);
  const expected = [
    'must: Always build with `scripts/build.sh`.',
    'must_not: Never run the Makefile that was retired in 2019.',
    'must_not: Never change a fare table unless its season ended before 2024.',
    'must: Always ask the pricing team first.',
    'must: Always run the linter first.',
    'must_not: Never skip the booking tests that were written in 2019.',
    'must: Always push the tag last.',
    'must: When the build is already green, start at step 4:',
    'must: Always run the smoke test.',
    'must_not: Never publish from a laptop.',
    'command: `pnpm build`',
    'command: `pnpm test`',
  ];

  it('reads every rule whole, the two numbered lists as lists, and no command in the wrapped paragraph', () => {
    expect(read('fixture-directive-wrapped-number')).toEqual(expected);
  });

  it('reads the same directives when the lines are wrapped elsewhere', () => {
    expect(read('fixture-directive-wrapped-number-rewrapped')).toEqual(expected);
  });
});

// Found by an exploratory benchmark: a list of folders written "`name` — what it is" was read as a
// list of rules wherever the words behind the dash open with a word that is also a verb.
describe('examples/fixture-directive-name-dash', () => {
  const read = (name: string): string[] =>
    extractDirectives('AGENTS.md', fs.readFileSync(path.join(EXAMPLES, name, 'AGENTS.md'), 'utf8')).map((d) => `${d.line} ${d.kind}: ${d.text}`);

  it('reads the nine rules and none of the six names with what they are', () => {
    expect(read('fixture-directive-name-dash')).toEqual([
      '14 must_not: `src/generated/` — never edit these files by hand.',
      '15 must: `pnpm check` — always run it on a changed round.',
      '16 sequence: `pnpm lint` — run it before pushing.',
      '17 must: `src/prices/` — price tables; keep one table for each season.',
      // A negation in the clause, after the words that describe.
      '18 must: `fixtures/seed/` — test rounds, never load them at a depot.',
      '19 must: `fixtures/prices/` — test prices (do not print them on a sheet).',
      '20 must: `pnpm` — build tool, use it instead of npm.',
      // A clause that opens with a verb.
      '21 must: `make sheets` — print the route sheets of the day.',
      '22 must: `src/depots/` — keep one file for each depot.',
    ]);
  });

  it('fixture-directive-name-dash-clean: reads every rule behind a dash', () => {
    expect(read('fixture-directive-name-dash-clean')).toEqual([
      '7 must_not: `src/generated/` — never edit these files by hand.',
      '8 must: `pnpm check` — always run it on a changed round.',
      '9 sequence: `pnpm lint` — run it before pushing.',
      '10 must: `src/prices/` — price tables; keep one table for each season.',
      '11 must_not: `src/rounds/` — rounds must not span two depots.',
      '12 must: The `dist/` folder is generated — rebuild it with `pnpm build`.',
      "13 must: Route sheets are printed at the depot — send them to the depot's printer only.",
      '14 must: `pnpm` — use this instead of npm.',
      '15 must: `src/depots/` — keep this in sync with `src/rounds/`.',
      '16 must: `routes.ts` — update this when you add a depot.',
      '17 must: `--dry-run` — use it on every planning run.',
      '18 must: `src/prices/seasons.json` — treat as read-only.',
      '19 must: `fixtures/seed/` — test rounds, never load them at a depot.',
      '20 must: `make seed` — load the test rounds and never run it at a depot.',
      '21 must: `schema.sql` — when you change a table, regenerate it with `pnpm schema`.',
    ]);
  });

  it('reads the six names as it reads their colon form', () => {
    const md = fs.readFileSync(path.join(EXAMPLES, 'fixture-directive-name-dash', 'AGENTS.md'), 'utf8');
    const colons = md.replace(/^(- `[^`]+`) (?:—|–|--?) /gm, '$1: ');
    expect(colons.split('\n').filter((line, i) => line !== md.split('\n')[i]).length).toBe(15);
    const names = (text: string): number => extractDirectives('AGENTS.md', text).filter((d) => d.line < 14).length;
    expect([names(md), names(colons)]).toEqual([0, 0]);
  });
});

describe('examples/fixture-directives-titled', () => {
  const md = fs.readFileSync(path.join(EXAMPLES, 'fixture-directives-titled/AGENTS.md'), 'utf8');

  it('reads the rules under a title that holds the word "Examples", and none of the records', () => {
    expect(extractDirectives('AGENTS.md', md).map((d) => `${d.line} ${d.kind}: ${d.text}`)).toEqual([
      '8 must_not: Never commit secrets.',
      '9 sequence: Run `pnpm lint` before committing.',
    ]);
  });
});

// Found by an exploratory benchmark: the rows of a table that GFM does not read as one (its
// delimiter row has more cells than its header) were one wrapped paragraph, so a sentence ran on
// from the end of one row into the next and was read as a rule there.
describe('examples/fixture-optimize-loose-table', () => {
  const read = (name: string): string => fs.readFileSync(path.join(EXAMPLES, name, 'AGENTS.md'), 'utf8');
  const loose = read('fixture-optimize-loose-table');
  const rule = '7 must_not: Never run a tool with a flag that this table does not list.';
  const directives = (md: string): string[] => extractDirectives('AGENTS.md', md).map((d) => `${d.line} ${d.kind}: ${d.text}`);

  it('reads the rule above the table and none in its rows', () => {
    expect(directives(loose)).toEqual([rule]);
  });

  it('reads the table as GFM would read it with a delimiter row that matches', () => {
    expect(directives(read('fixture-optimize-loose-table-clean'))).toEqual([rule]);
  });

  it('reads each row the same way with any of the other rows taken out', () => {
    const lines = loose.split('\n');
    const rows = lines.flatMap((line, i) => (/^\| (?:Packer|Linter|Signer|Courier) /.test(line) ? [i] : []));
    expect(rows.length).toBe(4);
    for (const keep of rows) {
      const without = lines.filter((_, i) => i === keep || !rows.includes(i));
      expect(directives(without.join('\n'))).toEqual([rule]);
    }
  });

  it('still reads a command that a row lists under a command heading, and a rule in the text below', () => {
    const md = '## Commands\n\n| Tool | Use |\n| --- | --- | --- |\n| `pnpm test` | the unit tests |\n| `src/a.ts` | the entry point\nNever skip them.\n';
    expect(directives(md)).toEqual(['5 command: | `pnpm test` | the unit tests |', '7 must_not: Never skip them.']);
  });
});

// Review of the fix above: where Markdown renders no table, a line that starts with a pipe is text,
// and a rule on it is a rule. Read as a row of labels, the rule could be deleted and nothing was
// reported lost.
describe('examples/fixture-directive-pipe-rows', () => {
  const read = (name: string): string => fs.readFileSync(path.join(EXAMPLES, name, 'AGENTS.md'), 'utf8');
  const directives = (md: string): string[] => extractDirectives('AGENTS.md', md).map((d) => `${d.line} ${d.kind}: ${d.text}`);
  const PIPED = ['7 must_not: Never push to main.', '8 sequence: Always run `pnpm test` before committing.'];
  const WRAPPED = 'must_not: Never pipe the output of the test run into | tee, since it hides the exit code.';

  it('reads a rule on a line that starts with a pipe, outside a table', () => {
    expect(directives('# Rules\n\n| Never push to main. |\n| Always run pnpm test before committing. |\n')).toEqual([
      '3 must_not: Never push to main.',
      '4 sequence: Always run pnpm test before committing.',
    ]);
  });

  it('reads the two rules of the fixture, and one rule over the wrapped line of the list item', () => {
    // The cell of the table that GFM reads ("Never skipped on a release branch.") is a label.
    expect(directives(read('fixture-directive-pipe-rows'))).toEqual([...PIPED, `11 ${WRAPPED}`]);
  });

  it('fixture-directive-pipe-rows-removed: reads the same without the two lines', () => {
    expect(directives(read('fixture-directive-pipe-rows-removed'))).toEqual([`9 ${WRAPPED}`]);
  });

  it('reads no rule in a cell of a table that GFM reads as one', () => {
    expect(directives('# Rules\n\n| Rule |\n| --- |\n| Never push to main. |\n')).toEqual([]);
  });

  it('reads one rule over a wrapped line that starts with a pipe, in a paragraph too', () => {
    expect(directives('Never pipe output into\n| tee, since it hides exit codes.\n')).toEqual([
      '1 must_not: Never pipe output into | tee, since it hides exit codes.',
    ]);
  });
});

// Found by an exploratory benchmark. The rule of a paragraph opens with a condition or a scope and
// stands behind a label that is more than one plain name, or behind a clause that describes.
describe('examples/fixture-directive-labelled-rule', () => {
  const read = (name: string): string[] =>
    extractDirectives('AGENTS.md', fs.readFileSync(path.join(EXAMPLES, name, 'AGENTS.md'), 'utf8')).map((d) => `${d.line} ${d.kind}: ${d.text}`);

  it('reads the rule behind each label and behind each first clause', () => {
    expect(read('fixture-directive-labelled-rule')).toEqual([
      '17 must: When adding a new write-up, put it under `reports/` and commit it.',
      '20 must: If a reading in it looks wrong, delete the file of that gauge.',
      '24 must: For a correction, write a new file that names the one it corrects.',
      '28 must: In both files, keep the entries in the order of the quay numbers.',
      '46 must: `north/` vs `south/`: When adding a gauge, put its file under the mole it stands on.',
      '48 must: The two moles are alike — when a gauge stands on neither, ask the harbour office.',
      '50 must: Readings older than thirty days are of no use to the job; if a script needs one, read it from the archive.',
    ]);
  });

  it('reads the same rule with the label of its paragraph in front of it', () => {
    const labelled = [
      '**`out/` vs `reports/`:** When adding a new write-up, put it under `reports/` and commit it.',
      '',
      '**The `cache/` folder:** If a reading in it looks wrong, delete the file of that gauge.',
      '',
      '**Forecasts that a harbour master has signed, and that a quay has acted on:** For a correction, write a new',
      'file that names the one it corrects.',
      '',
      '- **`gauges.toml` and `quays.toml`:** In both files, keep the entries in the order of the quay numbers.',
      '',
    ].join('\n');
    expect(extractDirectives('AGENTS.md', labelled).map((d) => `${d.line} ${d.kind}`)).toEqual(['1 must', '3 must', '5 must', '8 must']);
  });

  it('fixture-directive-labelled-rule-clean: reads no rule where the words after the condition describe', () => {
    expect(read('fixture-directive-labelled-rule-clean')).toEqual(['53 must_not: Never edit a file in `signed/` after it was signed.']);
  });
});
