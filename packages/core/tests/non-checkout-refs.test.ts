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
import { hasBracketPlaceholder, hasTemplateSegment, possessiveOwners, reusableWorkflowAddress } from '../src/reference-context.js';
import { extractFileRefs } from '../src/skills-detector.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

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
      'The older guide at `docs/old-guide.md` no longer applies.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(read(1, 'apps/vscode/CHANGELOG.md')?.reason).toBe('stated-absent');
    expect(read(2, '../cli.md')?.reason).toBe('stated-absent');
    expect(read(3, 'docs/checklist.md')).toBeUndefined();
    expect(read(4, 'docs/guide.md')).toBeUndefined();
    expect(read(5, 'docs/old-guide.md')).toBeUndefined();
  });

  it('reads a path the text says is gone, wherever the file names it again', () => {
    const text = [
      '`pkg/utils/yaml` no longer exists (deleted by the rewrite); the callers moved.',
      'Use the new verifiers (not `pkg/cosign`/`pkg/notary`, which no longer exist).',
      '`jobs/run_workflow.py` and the `nightly-run` schedules it served are gone.',
      '`pkg/background/generate` itself (its only remaining caller) was deleted in #1.',
      'The legacy `pkg/autogen` (autogen for `old.io` rules) was deleted in #1.',
      'The doc still references a deleted `lib/mcpcat.ts`.',
      'They were registered from the now-deleted `pkg/controllers/cleanup`.',
      'Fix it in place, unlike the old `docs/cosign.md`/`docs/tools.md` references.',
      '#17713 section 3 deleted',
      '`api/v1`, `api/v1beta1`, and the generated clients.',
      'It also deleted both escape-hatch registration sites (`pkg/webhooks/legacy_hatch.go`, registered from the server).',
      'Status writers lived in `pkg/controllers/cleanup/legacy_status.go` and `pkg/utils/yaml`.',
      'They were deleted with the engine and `api/v2` (#1) and no longer exist here.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    const gone: Array<[number, string]> = [
      [1, 'pkg/utils/yaml'], [2, 'pkg/cosign'], [2, 'pkg/notary'], [3, 'jobs/run_workflow.py'], [4, 'pkg/background/generate'],
      [5, 'pkg/autogen'], [6, 'lib/mcpcat.ts'], [7, 'pkg/controllers/cleanup'], [8, 'docs/cosign.md'], [8, 'docs/tools.md'],
      [10, 'api/v1'], [10, 'api/v1beta1'], [11, 'pkg/webhooks/legacy_hatch.go'],
      // Said once, it holds for every mention in the file and for what was under it.
      [12, 'pkg/controllers/cleanup/legacy_status.go'], [12, 'pkg/utils/yaml'], [13, 'api/v2'],
    ];
    for (const [line, ref] of gone) expect(read(line, ref)?.reason, `${line} ${ref}`).toBe('stated-absent');
  });

  it('reads "there is no" and "has no" only when the clause ends at the path', () => {
    const text = [
      'There is no `pkg/background/dpol` and no reference to it anywhere.',
      'It has no `pkg/cel/compiler` and no `pkg/cel/validate.go`.',
      'The index has no `docs/review-rules.md` entry yet.',
      'Check that `docs/x.md` has no broken links.',
      'There is no reason to skip `docs/y.md`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(read(1, 'pkg/background/dpol')?.reason).toBe('stated-absent');
    expect(read(2, 'pkg/cel/compiler')?.reason).toBe('stated-absent');
    expect(read(2, 'pkg/cel/validate.go')?.reason).toBe('stated-absent');
    expect(read(3, 'docs/review-rules.md')).toBeUndefined();
    expect(read(4, 'docs/x.md')).toBeUndefined();
    expect(read(5, 'docs/y.md')).toBeUndefined();
  });

  it('keeps a path a past sentence still places here', () => {
    const text = [
      'The section was removed from `docs/handlers.md` in the rewrite.',
      'We deleted the flag that `docs/flags.md` described.',
      'The guide at `docs/guide.md` is no longer current.',
      '`docs/setup.md` is going away next year.',
      'Delete `docs/draft.md` and its index entry in `docs/index.md`.',
      'The oldest entries are in `docs/history.md`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    for (const [line, ref] of [[1, 'docs/handlers.md'], [2, 'docs/flags.md'], [3, 'docs/guide.md'], [4, 'docs/setup.md'], [5, 'docs/index.md'], [6, 'docs/history.md']] as const) {
      expect(read(line, ref), `${line} ${ref}`).toBeUndefined();
    }
  });

  it('reads the column of a table whose header says it lists what is gone', () => {
    const text = [
      '| Former script | Go equivalent |',
      '|---------------|---------------|',
      '| `weather.sh` | `svc/weather.go` |',
      '| `clipboard_check.sh`, `clipboard_insert.sh` | `svc/clipboard.go` \\| IPC |',
      '',
      '| Script | Old name |',
      '|---|---|',
      '| `tools/run.sh` | `tools/go.sh` |',
      '',
      '| Former script | Go equivalent |',
      '| `no-delimiter.sh` | x |',
      '',
      '```',
      '| Old path | New path |',
      '|---|---|',
      '| `fenced/old.sh` | x |',
      '```',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(read(3, 'weather.sh')?.reason).toBe('stated-absent');
    expect(read(4, 'clipboard_check.sh')?.reason).toBe('stated-absent');
    expect(read(4, 'clipboard_insert.sh')?.reason).toBe('stated-absent');
    // The other column names where each went: still a reference.
    expect(read(3, 'svc/weather.go')).toBeUndefined();
    expect(read(4, 'svc/clipboard.go')).toBeUndefined();
    expect(read(8, 'tools/go.sh')?.reason).toBe('stated-absent');
    expect(read(8, 'tools/run.sh')).toBeUndefined();
    expect(read(11, 'no-delimiter.sh')).toBeUndefined();
    expect(read(16, 'fenced/old.sh')).toBeUndefined();
  });

  it('reads a recipe step that makes something in a file, but not a directory, a source or a prohibition', () => {
    const text = [
      '1. Create handler in `src/newCommand.ts`',
      '2. Create test `__tests__/my_rule.spec.ts`:',
      '3. Create a route in `src/routes/`.',
      '4. Create the page from `docs/page-template.md`.',
      '5. Do not create helpers in `src/shared/helpers.ts`.',
      '6. Import the handler in `src/index.ts`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(read(1, 'src/newCommand.ts')?.reason).toBe('to-be-created');
    expect(read(2, '__tests__/my_rule.spec.ts')?.reason).toBe('to-be-created');
    expect(read(3, 'src/routes/')).toBeUndefined();
    expect(read(4, 'docs/page-template.md')).toBeUndefined();
    expect(read(5, 'src/shared/helpers.ts')).toBeUndefined();
    expect(read(6, 'src/index.ts')).toBeUndefined();
  });

  it('reads the object of a verb that only makes, and a counted list of written files', () => {
    const text = [
      'Plugin mode (generates `formkitPlugin.mjs`) is the default.',
      'The train run persists `feature_columns.json` next to `model.pkl`.',
      '`--output NAME` writes two files: `NAME-findings.json` (the scan report) and `NAME-log.txt` (every line).',
      'The checker reads two files: `conf/a.json` and `conf/b.json`.',
      'The release tool updates `docs/versions.md`.',
    ].join('\n');
    const read = notInCheckoutReader(text);
    expect(notInCheckoutReason(read, 1, 'formkitPlugin.mjs', nothingExists)).toBe('output');
    expect(notInCheckoutReason(read, 2, 'feature_columns.json', nothingExists)).toBe('output');
    expect(notInCheckoutReason(read, 3, 'NAME-findings.json', nothingExists)).toBe('output');
    expect(notInCheckoutReason(read, 3, 'NAME-log.txt', nothingExists)).toBe('output');
    // A list that names a committed file is a list of files a tool rewrites.
    expect(notInCheckoutReason(read, 3, 'NAME-log.txt', (p) => p === 'NAME-findings.json')).toBeUndefined();
    expect(read(4, 'conf/a.json')).toBeUndefined();
    expect(read(5, 'docs/versions.md')).toBeUndefined();
  });

  it('reads a lower-case slug owned by this project only while no directory has the owner name', () => {
    const text = [
      '| `widgets/learn`: `ingest/ingest.py`, `.github/workflows/ingest.yml` | the site |',
      '',
      '| `other/learn`: `ingest/other.py` | the site |',
      '',
      '| `widgets/README.md`: `ingest/readme.py` | a file |',
    ].join('\n');
    const read = notInCheckoutReader(text, 'widgets');
    expect(notInCheckoutReason(read, 1, 'ingest/ingest.py', nothingExists)).toBe('other-repository');
    expect(notInCheckoutReason(read, 1, '.github/workflows/ingest.yml', nothingExists)).toBe('other-repository');
    // `widgets/` is a directory of this checkout: `widgets/learn` is a path in it.
    expect(notInCheckoutReason(read, 1, 'ingest/ingest.py', (p, asDir) => asDir && p === 'widgets')).toBeUndefined();
    expect(read(3, 'ingest/other.py')).toBeUndefined();
    expect(read(5, 'ingest/readme.py')).toBeUndefined();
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
    const refs = deadRefs((await scan({ checks: DEAD_REF_CHECKS, repoPath: TRIGGER })).issues as Issue[]);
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
        // Near misses of the fresh3 / fresh5 round.
        'docs/old-guide.md',
        'docs/handlers.md',
        'docs/review-rules.md',
        'docs/page-template.md',
        'conf/a.json',
        'conf/b.json',
        'backend/data/pipelines/absent_runner.py/pyi',
        'pages/[slug]/detail.txt',
        'references/absent-flags.md',
        'ingest/ingest.py',
        'tools/weather.sh',
        'flag-catalog/absent-naming.md',
        'references/absent-reserved.md',
        '@docs/absent-overview.md',
      ]),
    );
  });

  it('reports nothing for output, other-repository, installed, archive, run-time, config-location, to-be-created, stated-absent, illustrative, probed and fallback-chain paths, placeholders, and paths another skill or a named owner holds', async () => {
    expect(deadRefs((await scan({ checks: DEAD_REF_CHECKS, repoPath: CLEAN })).issues as Issue[])).toEqual([]);
  });
});

describe('placeholders, addresses and owners (#436)', () => {
  it('reads a metasyntactic directory and a run of N as a template, but not real names', () => {
    expect(hasTemplateSegment('foo/__init__.py')).toBe(true);
    expect(hasTemplateSegment('src/baz/AGENTS.md')).toBe(true);
    expect(hasTemplateSegment('evals_report_trial_NNN.json')).toBe(true);
    expect(hasTemplateSegment('bar/status.ts')).toBe(false);
    expect(hasTemplateSegment('food/menu.py')).toBe(false);
    expect(hasTemplateSegment('docs/NNN.md')).toBe(false);
    expect(hasTemplateSegment('docs/CNN-notes.md')).toBe(false);
  });

  it('reads a bracketed name in a segment', () => {
    expect(hasBracketPlaceholder('src/inputs/[name].ts')).toBe(true);
    expect(hasBracketPlaceholder('__tests__/[feature].spec.ts')).toBe(true);
    expect(hasBracketPlaceholder('pages/[slug]/detail.txt')).toBe(true);
    expect(hasBracketPlaceholder('src/inputs/name.ts')).toBe(false);
    expect(hasBracketPlaceholder('docs/[1].md')).toBe(false);
    expect(hasBracketPlaceholder('docs/a[b/c].md')).toBe(false);
  });

  it('reads the address of a reusable workflow', () => {
    expect(reusableWorkflowAddress('acme/tools/.github/workflows/release.yml')).toEqual({ repo: 'tools', path: '.github/workflows/release.yml' });
    expect(reusableWorkflowAddress('acme/tools/.github/workflows/release.yaml@v2')?.path).toBe('.github/workflows/release.yaml');
    expect(reusableWorkflowAddress('.github/workflows/release.yml')).toBeUndefined();
    expect(reusableWorkflowAddress('acme/tools/docs/release.yml')).toBeUndefined();
    expect(reusableWorkflowAddress('a/b/c/.github/workflows/release.yml')).toBeUndefined();
  });

  it('offers what the text named before "its" or "their", nearest first, within the paragraph', () => {
    const lines = [
      'Read [the placement skill](../skills/placing/SKILL.md) when you decide.',
      'Its `scripts/split.py` is the report.',
      '',
      'Load the `depot-ci` skill.',
      'See `docs/a.md` and its `references/x.md` workflow, or [the site](https://example.com/x).',
      '',
      'An unrelated paragraph names `docs/b.md`.',
      '',
      'Then `scripts/split.py` runs on its own; exits `0`.',
    ];
    expect(possessiveOwners(lines, 2, 'scripts/split.py')).toEqual(['../skills/placing/SKILL.md']);
    expect(possessiveOwners(lines, 5, 'references/x.md')).toEqual(['docs/a.md', 'depot-ci']);
    // No possessive before the path: nothing is offered.
    expect(possessiveOwners(lines, 9, 'scripts/split.py')).toEqual([]);
    expect(possessiveOwners(lines, 7, 'docs/b.md')).toEqual([]);
    expect(possessiveOwners(['its `a.md` '.repeat(2000)], 1, 'a.md')).toEqual([]);
  });

  it('does not read link syntax inside a code span as a link', () => {
    const refs = extractFileRefs(
      ['A `![alt](./shots/file.png)` reference is rewritten.', 'Write `[locks](./docs/locks.md#x)`; see [the guide](docs/guide.md) and [`docs/b.md`](docs/b.md).'].join('\n'),
    );
    expect(refs).toEqual([
      { ref: 'docs/guide.md', line: 2 },
      { ref: 'docs/b.md', line: 2 },
    ]);
  });
});
