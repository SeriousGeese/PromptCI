/**
 * #440, second round (the fresh5 train set). Four shapes of similar sections that are not
 * copies of each other, each with the near misses that are still reported:
 *
 * - sections written side by side in one file (one recipe per case);
 * - one template filled in for two directories, where each copy says which directory it is
 *   about by the directory's name, not by a path;
 * - a section of a parent file that names the file below it, beside that file's opening;
 * - one outline in two files for separate directories, with no line or sentence in common.
 */

import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scan } from '../src/scan.js';
import { HINT_CHECKS } from './hint-opt-in.js';

const fixture = (name: string) => path.resolve(__dirname, '../../../examples', name);
const read = (name: string, rel: string) => fs.readFileSync(path.join(fixture(name), rel), 'utf8');

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

/** A throwaway repository: the files of `from` (if given), then `files` written over them. */
function repo(files: Record<string, string>, from?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-440b-'));
  temps.push(dir);
  if (from) fs.cpSync(from, dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

async function duplicates(dir: string) {
  const report = await scan({ checks: HINT_CHECKS, repoPath: dir });
  return report.issues
    .filter((i) => i.category === 'duplicate')
    .map((i) => ({
      severity: i.severity,
      title: i.title,
      files: [...new Set(i.filePaths.map((f) => path.relative(dir, f).split(path.sep).join('/')))].sort(),
    }));
}

/** Replaces one occurrence of `from`, and fails loudly when the fixture no longer has it. */
function swap(text: string, from: string, to: string): string {
  expect(text.split(from).length, `"${from}" once in the fixture`).toBe(2);
  return text.replace(from, to);
}

// ── Sections side by side in one file ────────────────────────────────────────

describe('#440 sections written side by side in one file', () => {
  const REPORTED = 'fixture-duplicate-side-by-side';
  const CLEAN = 'fixture-duplicate-side-by-side-clean';
  const clean = () => read(CLEAN, 'AGENTS.md');
  const WARNING_RECIPE = [
    '### Adding a warning code',
    '',
    '1. Add the entry to the `warnings` table in `src/catalog.ts`.',
    '2. Pick a code in the range reserved for the domain.',
    '3. Add a test case in `tests/catalog.test.ts`.',
    '',
  ].join('\n');

  it('reports a recipe repeated further down the file', async () => {
    expect(await duplicates(fixture(REPORTED))).toEqual([
      {
        severity: 'warning',
        title: 'Possible duplicate: Adding an error code / Registering an error code',
        files: ['AGENTS.md'],
      },
    ]);
  });

  it('does not report two recipes that follow one another under different headings', async () => {
    expect(await duplicates(fixture(CLEAN))).toEqual([]);
  });

  it('near miss: the same two recipes are reported once another section stands between them', async () => {
    const apart = swap(clean(), '### Adding a warning code', '### Naming\n\n- A code is a domain prefix and four digits, as in `PAY-0042`.\n\n### Adding a warning code');
    expect((await duplicates(repo({ 'AGENTS.md': apart }))).map((d) => d.title)).toEqual([
      'Possible duplicate: Adding an error code / Adding a warning code',
    ]);
  });

  it('does not report a run of three recipes, the first and the third included', async () => {
    const third = WARNING_RECIPE.replace('a warning code', 'a notice code').replace('`warnings`', '`notices`');
    const three = swap(clean(), WARNING_RECIPE, WARNING_RECIPE + '\n' + third);
    expect(await duplicates(repo({ 'AGENTS.md': three }))).toEqual([]);
  });

  it('reports the same body under two headings that follow one another', async () => {
    const same = swap(clean(), '1. Add the entry to the `warnings` table', '1. Add the entry to the `errors` table');
    const text = swap(
      same,
      '3. Add a test case in `tests/catalog.test.ts`.\n\n## Rendering',
      '3. Add a test case in `tests/catalog.test.ts`.\n4. Describe the code on the handbook page for its domain.\n\n## Rendering',
    );
    expect((await duplicates(repo({ 'AGENTS.md': text }))).map((d) => d.title)).toEqual([
      'Possible duplicate: Adding an error code / Adding a warning code',
    ]);
  });

  it('reports a section and its own subsection: they are not two entries of one list', async () => {
    const nested = swap(clean(), '### Adding an error code', '## Adding an error code');
    expect((await duplicates(repo({ 'AGENTS.md': nested }))).map((d) => d.title)).toEqual([
      'Possible duplicate: Adding an error code / Adding a warning code',
    ]);
  });

  it('reports the same words under two headings that differ only in where a link goes', async () => {
    const deploy = (name: string) =>
      `### Deploy ${name}\n\nDeploy only from a green main build, announce it in the release channel first, wait for the\nsmoke tests, and follow the [runbook](https://example.com/runbooks/${name}.md) step by step.\n`;
    const text = swap(clean(), WARNING_RECIPE, deploy('staging') + '\n' + deploy('production'));
    expect((await duplicates(repo({ 'AGENTS.md': text }))).map((d) => d.title)).toEqual([
      'Possible duplicate: Deploy staging / Deploy production',
    ]);
  });

  it('reports two neighbours that send the reader to the same page', async () => {
    const pointer = (name: string) =>
      `### ${name}\n\nTo learn how the ${name.toLowerCase()} works, how it is tested and who reviews changes to it, read the\n[crate guide](https://example.com/crates/GUIDE.md) before the first change.\n`;
    const text = swap(clean(), WARNING_RECIPE, pointer('Parser') + '\n' + pointer('Formatter'));
    expect((await duplicates(repo({ 'AGENTS.md': text }))).map((d) => d.title)).toEqual(['Possible duplicate: Parser / Formatter']);
  });

  it('leaves the heading hint for two neighbours, one heading a prefix of the other, as it was', async () => {
    const text = [
      '# Shell',
      '',
      '## Surfaces',
      '',
      '### Desktop',
      '',
      'The desktop shows the modules a person launches most often, one icon for each.',
      '',
      '### Desktop window',
      '',
      'Anything launched from the desktop opens in a frame that owns its own scroll area.',
      '',
    ].join('\n');
    expect(await duplicates(repo({ 'AGENTS.md': text }))).toEqual([
      { severity: 'info', title: 'Overlapping section headings in one file: "Desktop" / "Desktop window"', files: ['AGENTS.md'] },
    ]);
  });
});

// ── One template, each copy naming its directory by name ─────────────────────

describe('#440 a template filled in per directory, named by the directory\'s name', () => {
  const REPORTED = 'fixture-duplicate-sibling-name';
  const CLEAN = 'fixture-duplicate-sibling-name-clean';
  const PG = 'adapters/postgres/AGENTS.md';
  const SQLITE = 'adapters/sqlite/AGENTS.md';
  const BOTH = [PG, SQLITE];

  it('reports a list each sibling file says to keep in step with the other', async () => {
    expect(await duplicates(fixture(REPORTED))).toEqual([
      { severity: 'warning', title: 'Possible duplicate: Layout', files: BOTH },
    ]);
  });

  it('does not report a layout section each sibling file writes for its own adapter', async () => {
    expect(await duplicates(fixture(CLEAN))).toEqual([]);
  });

  it('near miss: reported when only one of the two says which adapter it is about', async () => {
    const dir = repo({ [SQLITE]: swap(read(CLEAN, SQLITE), 'opens connections for SQLite and', 'opens connections and') }, fixture(CLEAN));
    expect((await duplicates(dir)).map((d) => d.files)).toEqual([BOTH]);
  });

  it('near miss: reported when one names the other directory too', async () => {
    const dir = repo(
      { [SQLITE]: swap(read(CLEAN, SQLITE), 'owns the pool.', 'owns the pool, as in postgres.') },
      fixture(CLEAN),
    );
    expect((await duplicates(dir)).map((d) => d.files)).toEqual([BOTH]);
  });

  it('near miss: reported once one directory is inside the other', async () => {
    const dir = repo({}, fixture(CLEAN));
    fs.mkdirSync(path.join(dir, 'adapters/postgres/sqlite'));
    fs.renameSync(path.join(dir, SQLITE), path.join(dir, 'adapters/postgres/sqlite/AGENTS.md'));
    expect((await duplicates(dir)).map((d) => d.files)).toEqual([[PG, 'adapters/postgres/sqlite/AGENTS.md']]);
  });

  it('does not take a longer word that holds the name for the name', async () => {
    // "postgresql" is not "postgres": the section no longer names its own directory.
    const dir = repo({ [PG]: swap(read(CLEAN, PG), 'opens connections for Postgres and', 'opens connections for PostgreSQL and') }, fixture(CLEAN));
    expect((await duplicates(dir)).map((d) => d.files)).toEqual([BOTH]);
  });

  it('does not count a name of one or two letters, which is an ordinary word', async () => {
    const section = (name: string) =>
      [
        `# ${name}`,
        '',
        '## Layout',
        '',
        `- \`src/driver.ts\` opens connections for ${name} and owns the pool.`,
        '- `src/dialect.ts` turns a query plan into SQL; it is the only file that writes SQL text.',
        '- `src/errors.ts` maps driver errors to the shared error codes.',
        '- `src/migrate.ts` applies migrations in order and records each one.',
        '',
        '## Notes',
        '',
        `- Notes that only ${name === 'pg' ? 'the first package has, about pooling and health checks' : 'the second package has, about locking and the write queue'}.`,
        '',
      ].join('\n');
    const dir = repo({
      'AGENTS.md': read(CLEAN, 'AGENTS.md'),
      'adapters/pg/AGENTS.md': section('pg'),
      'adapters/lt/AGENTS.md': section('lt'),
    });
    expect((await duplicates(dir)).map((d) => d.files)).toEqual([['adapters/lt/AGENTS.md', 'adapters/pg/AGENTS.md']]);
  });

  it('gives the same report twice', async () => {
    expect(await duplicates(fixture(REPORTED))).toEqual(await duplicates(fixture(REPORTED)));
  });
});

// ── A parent section that names the file below it ────────────────────────────

describe('#440 a parent section that sends the reader to the file below it', () => {
  const REPORTED = 'fixture-duplicate-parent-pointer';
  const CLEAN = 'fixture-duplicate-parent-pointer-clean';
  const BOTH = ['AGENTS.md', 'api/AGENTS.md'];
  const POINTER = ' See `api/AGENTS.md` for the versioning rules.';

  it('reports a summary the parent and the child both carry, when the parent names no file', async () => {
    expect(await duplicates(fixture(REPORTED))).toEqual([
      { severity: 'warning', title: 'Possible duplicate: API types', files: BOTH },
    ]);
  });

  it('does not report the summary when the parent section names the child file', async () => {
    expect(await duplicates(fixture(CLEAN))).toEqual([]);
  });

  it('takes the path from the parent file\'s own directory too', async () => {
    const dir = repo({
      'AGENTS.md': '# Monorepo\n\n## Commands\n\n- Build with `make build`.\n- Run the unit tests with `make test`.\n',
      'services/policy/AGENTS.md': read(CLEAN, 'AGENTS.md'),
      'services/policy/api/AGENTS.md': read(CLEAN, 'api/AGENTS.md'),
    });
    expect(await duplicates(dir)).toEqual([]);
  });

  it('near miss: reported when the parent names the directory but not the file', async () => {
    const dir = repo({ 'AGENTS.md': swap(read(CLEAN, 'AGENTS.md'), POINTER, ' The versioning rules are with the types in `api/v1`.') }, fixture(CLEAN));
    expect((await duplicates(dir)).map((d) => d.files)).toEqual([BOTH]);
  });

  it('near miss: reported when it is the child that names its parent', async () => {
    const dir = repo(
      { 'api/AGENTS.md': swap(read(REPORTED, 'api/AGENTS.md'), '`example.io/webhook-api` module.', '`example.io/webhook-api` module. See `../AGENTS.md` too.') },
      fixture(REPORTED),
    );
    expect((await duplicates(dir)).map((d) => d.files)).toEqual([BOTH]);
  });

  it('near miss: reported between two directories side by side, though one names the other\'s file', async () => {
    // One sentence is the same in both, so the two are not merely one outline (see below).
    const sentence = 'The `webhooks.example.io` types are not here: they live in the external\n`example.io/webhook-api` module.';
    const dir = repo({
      'AGENTS.md': '# Monorepo\n\n## Commands\n\n- Build with `make build`.\n- Run the unit tests with `make test`.\n',
      'docs/AGENTS.md': swap(
        read(CLEAN, 'AGENTS.md'),
        'The `webhooks.example.io` types are not there: they live in the external\n`example.io/webhook-api` module.',
        sentence,
      ),
      'api/AGENTS.md': read(CLEAN, 'api/AGENTS.md'),
    });
    expect((await duplicates(dir)).map((d) => d.files)).toEqual([['api/AGENTS.md', 'docs/AGENTS.md']]);
  });

  it('reports the same text in both files, whatever it names', async () => {
    const section = '## Generated code\n\n- Run `make codegen` after changing a type, and commit the generated files.\n- Never edit a generated file by hand; change its source. See `api/AGENTS.md` for the list of generators.\n';
    const dir = repo(
      {
        'AGENTS.md': read(CLEAN, 'AGENTS.md') + '\n' + section,
        'api/AGENTS.md': read(CLEAN, 'api/AGENTS.md') + '\n' + section,
      },
      fixture(CLEAN),
    );
    expect(await duplicates(dir)).toEqual([{ severity: 'high', title: 'Possible duplicate: Generated code', files: BOTH }]);
  });
});

// ── One outline, nothing said twice ──────────────────────────────────────────

describe('#440 one outline in two sibling files, with no statement in common', () => {
  const REPORTED = 'fixture-duplicate-sibling-outline';
  const CLEAN = 'fixture-duplicate-sibling-outline-clean';
  const PARSER = 'packages/parser/AGENTS.md';
  const PRINTER = 'packages/printer/AGENTS.md';
  const BOTH = [PARSER, PRINTER];

  it('reports the section when both files carry one line word for word', async () => {
    expect(await duplicates(fixture(REPORTED))).toEqual([
      { severity: 'info', title: 'Possible duplicate: Integration points', files: BOTH },
    ]);
  });

  it('does not report the section when the files share the outline and no line', async () => {
    expect(await duplicates(fixture(CLEAN))).toEqual([]);
  });

  it('near miss: the clean fixture is reported once one directory is inside the other', async () => {
    const dir = repo({}, fixture(CLEAN));
    fs.mkdirSync(path.join(dir, 'packages/parser/printer'));
    fs.renameSync(path.join(dir, PRINTER), path.join(dir, 'packages/parser/printer/AGENTS.md'));
    expect((await duplicates(dir)).map((d) => d.files)).toEqual([[PARSER, 'packages/parser/printer/AGENTS.md']]);
  });

  it('near miss: reported for two tools\' files in one directory', async () => {
    const dir = repo({ 'packages/parser/CLAUDE.md': read(CLEAN, PRINTER) }, fixture(CLEAN));
    fs.rmSync(path.join(dir, PRINTER));
    expect((await duplicates(dir)).map((d) => d.files)).toEqual([[PARSER, 'packages/parser/CLAUDE.md']]);
  });

  it('counts a sentence both files carry, though each wraps the paragraph at another column', async () => {
    const add = (text: string, paragraph: string) => text.trimEnd() + '\n\n' + paragraph + '\n';
    const dir = repo(
      {
        [PARSER]: add(read(CLEAN, PARSER), 'Changes to the public types need a note for the release.\nAsk the toolchain owners before adding a new dependency edge.'),
        [PRINTER]: add(read(CLEAN, PRINTER), 'Ask the toolchain owners before\nadding a new dependency edge.'),
      },
      fixture(CLEAN),
    );
    expect((await duplicates(dir)).map((d) => d.files)).toEqual([BOTH]);
  });

  it('does not count the heading, a code fence or a short label as a statement in common', async () => {
    const add = (text: string) => text.trimEnd() + '\n- **Owner**:\n\n```text\n```\n';
    const dir = repo({ [PARSER]: add(read(CLEAN, PARSER)), [PRINTER]: add(read(CLEAN, PRINTER)) }, fixture(CLEAN));
    expect(await duplicates(dir)).toEqual([]);
  });
});
