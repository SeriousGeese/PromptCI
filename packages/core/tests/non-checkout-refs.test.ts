/**
 * #436: paths the text says are not part of this checkout (output, another
 * repository's or an installed package's files, paths inside an archive or a
 * run-time folder, config locations a tool reads, files to be created, paths
 * said to be missing, examples of the form, paths a tool tests for, lookup
 * orders under a hidden directory) are not broken references.
 * Each shape is paired with a near miss that must still be reported.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { notInCheckoutReader, notInCheckoutReason } from '../src/non-checkout-paths.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRIGGER = path.resolve(HERE, '../../../examples/fixture-non-checkout-refs');
const CLEAN = path.resolve(HERE, '../../../examples/fixture-non-checkout-refs-clean');

type Issue = { id: string; evidence?: string[] };
const deadRefs = (issues: Issue[]): string[] =>
  issues
    .filter((i) => i.id.startsWith('dead-ref-') || i.id.startsWith('ai-config-skill-dead-ref-'))
    .flatMap((i) => (i.evidence ?? []).filter((e) => e.startsWith('Reference: ')))
    .map((e) => e.slice('Reference: '.length).replace(/`/g, ''))
    .sort();

const nothingExists = (): boolean => false;

describe('notInCheckoutReader (#436)', () => {
  it('reads a possessive owner as another repository, but not the project or the checkout itself', () => {
    const text = "Check ty's `docs/a.md` and\n`docs/b.md`. Edit the project's `docs/c.md` and ruff's `docs/d.md`, not the sibling's `docs/e.md`.\n";
    const read = notInCheckoutReader(text, 'ruff');
    expect(read(1, 'docs/a.md')?.reason).toBe('other-repository');
    expect(read(2, 'docs/b.md')?.reason).toBe('other-repository');
    expect(read(2, 'docs/c.md')).toBeUndefined();
    expect(read(2, 'docs/d.md')).toBeUndefined();
    expect(read(2, 'docs/e.md')).toBeUndefined();
  });

  it('reads output verbs with a destination, but keeps a list whose other paths exist', () => {
    const text = [
      'The release tool writes `.release-manifest.json`, so a manual edit is overwritten.',
      'The recorder writes the request body, but not the headers, to `codex/requests.jsonl`.',
      'Release-please writes versions to `src/_version.py`, `.manifest.json`, and `CHANGELOG.md`.',
      'The script reads a config and then opens `docs/x.md`.',
      'See `out/report.json`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    // No destination: a tool may write a committed file, so it is still a reference.
    expect(read(1, '.release-manifest.json')).toBeUndefined();
    expect(notInCheckoutReason(read, 2, 'codex/requests.jsonl', nothingExists)).toBe('output');
    const changelogExists = (p: string): boolean => p === 'CHANGELOG.md';
    expect(notInCheckoutReason(read, 3, '.manifest.json', changelogExists)).toBeUndefined();
    expect(notInCheckoutReason(read, 3, '.manifest.json', nothingExists)).toBe('output');
    expect(read(4, 'docs/x.md')).toBeUndefined();
    expect(read(5, 'out/report.json')).toBeUndefined();
  });

  it('reads generated, gitignored and archive-internal paths', () => {
    const text = [
      'Packages include a generated `RELEASE_NOTES.md` file.',
      '(`sqlite/index.ts` and `postgres/index.ts` are gitignored build artifacts)',
      'It reads `META-INF/MANIFEST.MF` out of each ZIP.',
      '`docs/guide.md` is the guide.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(read(1, 'RELEASE_NOTES.md')?.reason).toBe('output');
    expect(read(2, 'sqlite/index.ts')?.reason).toBe('output');
    expect(read(2, 'postgres/index.ts')?.reason).toBe('output');
    expect(read(3, 'META-INF/MANIFEST.MF')?.reason).toBe('archive-internal');
    expect(read(4, 'docs/guide.md')).toBeUndefined();
  });

  it('reads a GitHub link to another repository or an installed copy only for a first directory the checkout lacks', () => {
    const text = [
      'Write the [docs](https://github.com/acme/other-docs). Add a row to `python/index.md`.',
      '',
      'File an [issue](https://github.com/acme/other-docs/issues/1) and edit `python/index.md`.',
      '',
      'Diff against `fancylib/core.py`. Locate the installed source.',
      '',
      'Edit `src/thing.py`, see [this repo](https://github.com/acme/self).',
    ].join('\n');
    const read = notInCheckoutReader(text, 'self');
    expect(notInCheckoutReason(read, 1, 'python/index.md', nothingExists)).toBe('other-repository');
    const pythonDir = (p: string, asDir: boolean): boolean => asDir && p === 'python';
    expect(notInCheckoutReason(read, 1, 'python/index.md', pythonDir)).toBeUndefined();
    expect(read(3, 'python/index.md')).toBeUndefined();
    expect(notInCheckoutReason(read, 5, 'fancylib/core.py', nothingExists)).toBe('installed-package');
    expect(read(7, 'src/thing.py')).toBeUndefined();
  });

  it('reads run-time folders and project config twins of home paths', () => {
    const text = [
      'Results go to `<runDir>/judge/summary.txt`; `judge/map.json` maps them back.',
      'Put helpers in `$BH_AGENT_WORKSPACE/helpers.py`.',
      'Use `agent-workspace/helpers.py` and `other/helpers.py`.',
      '- Global: `~/.tool/hooks/TaskStart`',
      '- Workspace: `.tool/hooks/TaskStart`',
      '- Workspace: `.tool/hooks/TaskEnd`',
      'Files under `<package>/src/` are sources; see `src/x.ts`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(notInCheckoutReason(read, 1, 'judge/map.json', nothingExists)).toBe('run-directory');
    expect(notInCheckoutReason(read, 1, 'judge/map.json', (p, asDir) => asDir && p === 'judge')).toBeUndefined();
    expect(notInCheckoutReason(read, 3, 'agent-workspace/helpers.py', nothingExists)).toBe('run-directory');
    expect(read(3, 'other/helpers.py')).toBeUndefined();
    expect(read(5, '.tool/hooks/TaskStart')?.reason).toBe('config-location');
    expect(read(6, '.tool/hooks/TaskEnd')).toBeUndefined();
    // `<package>` is not a run-time placeholder.
    expect(read(7, 'src/x.ts')).toBeUndefined();
  });

  it('reads a file a rule says to create, or not to create, but not a path the rule only mentions', () => {
    const text = [
      'Create `docs/releases/vX.Y.0.mdx` following the style guide.',
      'Do not create flat provider files such as `src/stream-text/openai.ts`.',
      'Create a branch, then update `docs/release-steps.md`.',
      'Do not create new files in `src/legacy/`.',
      'Read `docs/a.md` and create a summary such as `docs/b.md`.',
      'The tool can create `docs/c.md`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(read(1, 'docs/releases/vX.Y.0.mdx')?.reason).toBe('to-be-created');
    expect(read(2, 'src/stream-text/openai.ts')?.reason).toBe('to-be-created');
    expect(read(3, 'docs/release-steps.md')).toBeUndefined();
    expect(read(4, 'src/legacy/')).toBeUndefined();
    // "such as" names an instance only for a rule against creating.
    expect(read(5, 'docs/a.md')).toBeUndefined();
    expect(read(5, 'docs/b.md')).toBeUndefined();
    // A description of what a tool can do is not a rule to create.
    expect(read(6, 'docs/c.md')).toBeUndefined();
  });

  it('reads a path the text says is missing', () => {
    const text = [
      "The changelog is at the root, not `apps/vscode/CHANGELOG.md` (doesn't exist).",
      'A relative link resolves elsewhere, so `../cli.md` would point at nothing on GitHub.',
      'Check that `docs/checklist.md` exists before releasing.',
      '`docs/guide.md` would help here.',
      'The older guide at `docs/old-guide.md` no longer exists.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(read(1, 'apps/vscode/CHANGELOG.md')?.reason).toBe('stated-absent');
    expect(read(2, '../cli.md')?.reason).toBe('stated-absent');
    expect(read(3, 'docs/checklist.md')).toBeUndefined();
    expect(read(4, 'docs/guide.md')).toBeUndefined();
    // A file that went away: the mention is the stale reference.
    expect(read(5, 'docs/old-guide.md')).toBeUndefined();
  });

  it('reads labelled examples and imagined files as illustrations, but keeps a list with a real file', () => {
    const text = [
      '- **Examples**: `references/finance.md` for schemas, `references/mnda.md` for the NDA',
      '- A `scripts/rotate_pdf.py` script would be helpful to store in the skill.',
      '- A `scripts/summary.py` script is required for the last step.',
      '- Note: see `references/real.md` for details.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(notInCheckoutReason(read, 1, 'references/finance.md', nothingExists)).toBe('illustrative');
    const mndaExists = (p: string): boolean => p === 'references/mnda.md';
    expect(notInCheckoutReason(read, 1, 'references/finance.md', mndaExists)).toBeUndefined();
    expect(read(2, 'scripts/rotate_pdf.py')?.reason).toBe('illustrative');
    expect(read(3, 'scripts/summary.py')).toBeUndefined();
    expect(read(4, 'references/real.md')).toBeUndefined();
  });

  it('reads build output with a destination and an explicit ./ config path beside its home twin', () => {
    const text = [
      '| `dist/` | Entire extension bundled into one minified `extension.js` |',
      'The bundle is described in `docs/bundling.md`, compiled from several sources.',
      '| user | `~/.config/opencode/opencode.json` |',
      '| project | `./opencode.json` |',
      'Settings are read from `./settings.json`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(notInCheckoutReason(read, 1, 'extension.js', nothingExists)).toBe('output');
    expect(read(2, 'docs/bundling.md')).toBeUndefined();
    expect(read(4, './opencode.json')?.reason).toBe('config-location');
    // Without `./` the name is an ordinary reference; without a home twin so is `./settings.json`.
    expect(read(4, 'opencode.json')).toBeUndefined();
    expect(read(5, './settings.json')).toBeUndefined();
  });

  it('reads a path a tool tests for, and an explicit ./ file in a list of places it scans', () => {
    const text = [
      'The loader looks for `conf/local.toml` and then checks for a file named `conf/site.toml`.',
      'If `docs/local-notes.md` exists, read it first.',
      'Scans Claude Desktop, Cursor, and `./mcp.json`.',
      'The linter scans `src/legacy/rules.ts` on every run.',
      'Check for `docs/checklist.md` before releasing.',
      'Look at `docs/a.md` if `docs/b.md` is unclear.',
      'The indexer scans the workspace and `tools.json`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(read(1, 'conf/local.toml')?.reason).toBe('probed');
    expect(read(1, 'conf/site.toml')?.reason).toBe('probed');
    expect(read(2, 'docs/local-notes.md')?.reason).toBe('probed');
    expect(read(3, './mcp.json')?.reason).toBe('probed');
    // A path a tool reads, a rule to check a file, and a condition about content, not existence.
    expect(read(4, 'src/legacy/rules.ts')).toBeUndefined();
    expect(read(5, 'docs/checklist.md')).toBeUndefined();
    expect(read(6, 'docs/b.md')).toBeUndefined();
    // Without `./` a name in a scan list is an ordinary reference.
    expect(read(7, 'tools.json')).toBeUndefined();
  });

  it('reads a lookup order under a hidden directory the checkout lacks', () => {
    const text = [
      '`.pax/settings.json` (with `.clai/settings.json` fallback; `project_settings.py`) may declare plugins.',
      'It reads `.tool/local.toml`, falling back to `.tool/default.toml`.',
      'It reads `config/local.yaml`, falling back to `config/default.yaml`.',
      'See `.tool/guide.md` and `.tool/reference.md`.',
      'Keys in `.pax/settings.json` apply at once.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(notInCheckoutReason(read, 1, '.pax/settings.json', nothingExists)).toBe('fallback-chain');
    expect(notInCheckoutReason(read, 1, '.clai/settings.json', nothingExists)).toBe('fallback-chain');
    expect(read(1, 'project_settings.py')).toBeUndefined();
    expect(notInCheckoutReason(read, 2, '.tool/local.toml', nothingExists)).toBe('fallback-chain');
    expect(notInCheckoutReason(read, 2, '.tool/default.toml', nothingExists)).toBe('fallback-chain');
    // The hidden directory is committed: its files are references.
    expect(notInCheckoutReason(read, 2, '.tool/default.toml', (p, asDir) => asDir && p === '.tool')).toBeUndefined();
    // A default under an ordinary directory is expected in the checkout.
    expect(read(3, 'config/local.yaml')).toBeUndefined();
    expect(read(3, 'config/default.yaml')).toBeUndefined();
    expect(read(4, '.tool/reference.md')).toBeUndefined();
    // A later mention of a file the lookup order named is the same file.
    expect(notInCheckoutReason(read, 5, '.pax/settings.json', nothingExists)).toBe('fallback-chain');
  });

  it('reads the derived side of a naming convention shown with an arrow', () => {
    const text = [
      'Test location mirrors source: `pkg/cli/cli_parser.py` → `tests/cli/test_cli_parser.py`.',
      'Naming convention: `src/models/user.ts` -> `src/models/user.test.ts`.',
      'Renamed in v2: `docs/setup.md` → `docs/setup-guide.md`.',
      'The pattern maps each source to a doc: `src/billing.ts` → `docs/invoices.md`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(read(1, 'tests/cli/test_cli_parser.py')?.reason).toBe('illustrative');
    expect(read(1, 'pkg/cli/cli_parser.py')).toBeUndefined();
    expect(read(2, 'src/models/user.test.ts')?.reason).toBe('illustrative');
    // A rename is a claim about a file, and unrelated names are not a naming convention.
    expect(read(3, 'docs/setup-guide.md')).toBeUndefined();
    expect(read(4, 'docs/invoices.md')).toBeUndefined();
  });

  it('reads a repository named in the sentence as the owner of a path, but not this one or a generic word', () => {
    const text = [
      'In the other-docs repo, add a row to `platforms/python/index.md`.',
      'Mirror the change from the `acme/widgets` repository under `widgets/core/api.md`.',
      'In this repo, update `platforms/go/index.md`.',
      'In the self repo, update `platforms/rust/index.md`.',
      'Update `platforms/java/index.md` as well.',
    ].join('\n');
    const read = notInCheckoutReader(text, 'self');
    expect(notInCheckoutReason(read, 1, 'platforms/python/index.md', nothingExists)).toBe('other-repository');
    expect(notInCheckoutReason(read, 1, 'platforms/python/index.md', (p, asDir) => asDir && p === 'platforms')).toBeUndefined();
    expect(notInCheckoutReason(read, 2, 'widgets/core/api.md', nothingExists)).toBe('other-repository');
    expect(read(3, 'platforms/go/index.md')).toBeUndefined();
    expect(read(4, 'platforms/rust/index.md')).toBeUndefined();
    expect(read(5, 'platforms/java/index.md')).toBeUndefined();
  });
});

describe('other-repository slugs (#436)', () => {
  it('reads paths in a slug\'s table row, its paragraph and the section under a slug heading', () => {
    const text = [
      '| Repo | File |', //1
      '|---|---|', //2
      '| `PostHog/posthog.com` | `src/data/tools.ts` |', //3
      '| this checkout | `src/app.ts` |', //4
      '',
      'Docs live in the `Acme/docs-site` repo,', //6
      'see `content/guide.md` there.', //7
      '',
      'Then edit `content/local.md`.', //9
      '## `Acme/sdk-js`', //10
      'Events are in `packages/core/events.ts`.', //11
      '## Local', //12
      'Events are in `packages/core/local.ts`.', //13
    ].join('\n');
    const read = notInCheckoutReader(text, 'widgets');
    expect(read(3, 'src/data/tools.ts')?.reason).toBe('other-repository');
    expect(read(4, 'src/app.ts')).toBeUndefined();
    expect(read(7, 'content/guide.md')?.reason).toBe('other-repository');
    expect(read(9, 'content/local.md')).toBeUndefined();
    expect(read(11, 'packages/core/events.ts')?.reason).toBe('other-repository');
    expect(read(13, 'packages/core/local.ts')).toBeUndefined();
  });

  it('reads a slug whose owner is this project without a cue word', () => {
    const read = notInCheckoutReader('The UI in `Widgets/secrets` copies `packages/web/api.ts`.\n', 'widgets');
    expect(read(1, 'packages/web/api.ts')?.reason).toBe('other-repository');
  });

  it('does not read this repository, a slug without a repository cue or naming a file, a bare file name or a fenced block', () => {
    const text = [
      'The `Acme/widgets` repo: edit `docs/a.md`.',
      '',
      'The `Acme/tooling` repo (this repo): edit `docs/b.md`.',
      '',
      'The `Settings/AccountSettings` stories cover `docs/c.md`.',
      '',
      'The `Acme/other` repo documents `README.md`.',
      '',
      '```',
      'The `Acme/other` repo has `docs/d.md`',
      '```',
      'It reads `META-INF/MANIFEST.MF` from each JAR, then `docs/e.md`.',
      '',
      'Repository files: the guide at `Docs/guide.md` and `docs/f.md`.',
    ].join('\n');
    const read = notInCheckoutReader(text, 'widgets');
    expect(read(1, 'docs/a.md')).toBeUndefined();
    expect(read(3, 'docs/b.md')).toBeUndefined();
    expect(read(5, 'docs/c.md')).toBeUndefined();
    expect(read(7, 'README.md')).toBeUndefined();
    expect(read(10, 'docs/d.md')).toBeUndefined();
    expect(read(12, 'docs/e.md')).toBeUndefined();
    expect(read(14, 'docs/f.md')).toBeUndefined();
  });
});

describe('fixture-non-checkout-refs and its clean twin (#436)', () => {
  it('still reports references the text says are here', async () => {
    const refs = deadRefs((await scan({ repoPath: TRIGGER })).issues as Issue[]);
    expect(refs).toEqual(
      expect.arrayContaining([
        'docs/missing-guide.md',
        '.release-manifest.json',
        'docs/platforms.md',
        '.tool/hooks.json',
        'scripts/run_report.py',
        'scripts/foo.py',
        'docs/release-steps.md',
        'docs/module-index.md',
        'docs/checklist.md',
        'docs/bundling.md',
        'scripts/second.py',
        'scripts/summary.py',
        './report-settings.json',
        'src/legacy/rules.ts',
        'config/default.yaml',
        'docs/setup-guide.md',
        'guides/platforms.md',
        'references/template.md',
        'data/tools.json',
        'docs/tooling-notes.md',
        'pipelines/missing_runner.py',
        'pipelines/runner.py',
      ]),
    );
  });

  it('reports nothing for output, other-repository, installed, archive, run-time, config-location, to-be-created, stated-absent, illustrative, probed and fallback-chain paths', async () => {
    expect(deadRefs((await scan({ repoPath: CLEAN })).issues as Issue[])).toEqual([]);
  });
});
