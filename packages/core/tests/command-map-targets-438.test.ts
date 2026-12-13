/**
 * #438: command-validity asks the repository map whether a documented `make`
 * target, `just` recipe, Cargo alias or pyproject script exists, and which cargo
 * workspace a build runs in. Unknown is never absent: a target the map cannot
 * rule out, or a membership it cannot settle, is never a "missing" finding.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { RepoTree } from '../src/repo-tree.js';
import { buildRepoMap, hasTarget, repoMapOf, targetsIn } from '../src/repo-map.js';
import { parseJustfile } from '../src/repo-map-formats.js';
import { buildRepoContext } from '../src/repo-context.js';
import { COMMAND_TIER_TAGS, detectCommandValidity } from '../src/command-validity.js';
import { UNSCORED_TAG } from '../src/health-score.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

const tempRepos: string[] = [];
afterEach(() => {
  for (const dir of tempRepos.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function repoWith(files: Record<string, string>): string {
  const repo = makeTempRepo('promptci-cmd-map-');
  tempRepos.push(repo);
  for (const [rel, content] of Object.entries(files)) writeFile(repo, rel, content);
  return repo;
}

type Finding = { category: string; summary: string; tags?: string[]; fixEdits?: unknown };

async function commandIssues(repoPath: string): Promise<Finding[]> {
  return (await scan({ repoPath })).issues.filter((i) => i.category === 'command_validity');
}

/** The summaries of the command findings of a scan of `files`, sorted. */
async function summaries(files: Record<string, string>): Promise<string[]> {
  return (await commandIssues(repoWith(files))).map((i) => i.summary).sort();
}

const fence = (...lines: string[]): string => `\`\`\`sh\n${lines.join('\n')}\n\`\`\`\n`;
const ALIASES = '[alias]\nxtask = "run --package xtask --"\nlint-all = "clippy --workspace"\n';
const SCRIPTS = '[project]\nname = "acme"\n\n[project.scripts]\nacme-serve = "acme.server:main"\n';

describe('the fixtures (#438)', () => {
  it.each([
    ['fixture-cmd-just-recipes', ['just recipe "build" does not appear in tools/justfile', 'just recipe "deploy" does not appear in Justfile']],
    [
      'fixture-cmd-cargo-alias',
      ['Script "./target/debug/gen" does not appear to exist in the repository', 'cargo alias "xtsak" does not appear in .cargo/config.toml, which defines "xtask"'],
    ],
    [
      'fixture-cmd-pyproject-script',
      [
        'pyproject script "acme-migarte" does not appear in pyproject.toml, which defines "acme-migrate"',
        'pyproject script "acme-sevre" does not appear in pyproject.toml, which defines "acme-serve"',
      ],
    ],
  ])('%s reports exactly its documented findings', async (fixture, expected) => {
    const issues = await commandIssues(path.join(EXAMPLES, fixture));
    expect(issues.map((i) => i.summary).sort()).toEqual(expected);
    // Hints like every command finding (#395), and never with an edit.
    expect(issues.every((i) => i.tags?.includes(UNSCORED_TAG) && i.fixEdits === undefined)).toBe(true);
  });

  it.each(['fixture-cmd-just-recipes-clean', 'fixture-cmd-cargo-alias-clean', 'fixture-cmd-pyproject-script-clean'])(
    '%s reports no command finding',
    async (fixture) => {
      expect(await commandIssues(path.join(EXAMPLES, fixture))).toEqual([]);
    },
  );

  it('tags a misspelled alias or script as a manifest miss', async () => {
    const tags = (await commandIssues(path.join(EXAMPLES, 'fixture-cmd-pyproject-script'))).map((i) => i.tags);
    expect(tags).toEqual([[UNSCORED_TAG, COMMAND_TIER_TAGS.manifest], [UNSCORED_TAG, COMMAND_TIER_TAGS.manifest]]);
  });
});

describe('make targets come from the map', () => {
  it('reports a target the Makefile lacks, in the directory the command runs in', async () => {
    const files = { Makefile: 'build:\n\t@true\n', 'tools/Makefile': 'gen:\n\t@true\n' };
    expect(await summaries({ ...files, 'AGENTS.md': fence('make build', 'make deploy', 'make -C tools gen', 'cd tools && make build') })).toEqual([
      'make target "build" does not appear in tools/Makefile',
      'make target "deploy" does not appear in Makefile',
    ]);
  });

  it('never reports a target of a Makefile the map could not list in full, or of a directory with no Makefile', async () => {
    const doc = fence('make deploy', 'make -C tools deploy', 'make -C none deploy', 'make -C node_modules/dep deploy');
    expect(
      await summaries({
        Makefile: 'include rules.mk\nbuild:\n\t@true\n',
        'tools/Makefile': '$(BIN): main.o\n\t@true\n',
        'none/README.md': 'x',
        // The walk does not enter node_modules: a Makefile there is not one the map saw.
        'node_modules/dep/Makefile': 'build:\n\t@true\n',
        'AGENTS.md': doc,
      }),
    ).toEqual([]);
  });
});

describe('just recipes come from the map', () => {
  it('reads a justfile under any casing of its name', async () => {
    expect(await summaries({ JUSTFILE: 'build:\n    echo\n', 'AGENTS.md': fence('just build', 'just ship') })).toEqual([
      'just recipe "ship" does not appear in JUSTFILE',
    ]);
  });

  it('does not judge a directory that holds several justfiles: just refuses to pick one', async () => {
    const map = repoMapOf(new RepoTree(repoWith({ justfile: 'build:\n    echo\n', '.justfile': 'test:\n    echo\n' })));
    expect(targetsIn(map, '.', 'just').map((s) => s.file)).toEqual(['.justfile', 'justfile']);
    expect(await summaries({ justfile: 'build:\n    echo\n', '.justfile': 'test:\n    echo\n', 'AGENTS.md': fence('just ship') })).toEqual([]);
  });

  it('does not judge a recipe a nearer justfile could define without being listed', async () => {
    const root = 'ship:\n    echo\n';
    // An import in the nearest justfile, and one the walk never enters.
    expect(await summaries({ justfile: root, 'ops/justfile': "import 'x.just'\nplan:\n    echo\n", 'AGENTS.md': '`cd ops && just deploy`\n' })).toEqual([]);
    expect(await summaries({ justfile: root, '.venv/justfile': 'deploy:\n    echo\n', 'AGENTS.md': '`cd .venv && just deploy`\n' })).toEqual([]);
    // Near miss: a plain directory with no justfile falls through to the root's.
    expect(await summaries({ justfile: root, 'ops/README.md': 'x', 'AGENTS.md': '`cd ops && just deploy`\n' })).toEqual([
      'just recipe "deploy" does not appear in justfile',
    ]);
  });

  it('lists a recipe that shares its line with attributes, and leaves `set fallback` not complete', () => {
    expect(parseJustfile('[private]\nhidden:\n  x\n[no-cd] [linux] inline:\n  x\n')).toEqual({ names: ['hidden', 'inline'], complete: true });
    expect(parseJustfile('set fallback\nbuild:\n  x\n')).toEqual({ names: ['build'], complete: false });
    expect(parseJustfile('set fallback := true\nbuild:\n  x\n').complete).toBe(false);
    expect(parseJustfile('set fallback := false\nset shell := ["bash", "-c"]\nbuild:\n  x\n')).toEqual({ names: ['build'], complete: true });
  });
});

describe('a misspelled Cargo alias', () => {
  const repo = { '.cargo/config.toml': ALIASES, 'Cargo.toml': '[package]\nname = "x"\n' };

  it('is reported when exactly one alias is one slip away, in a fence or a code span', async () => {
    expect(await summaries({ ...repo, 'AGENTS.md': `${fence('cargo xtsak ci', 'cargo +nightly lnit-all')}\nRun \`cargo xtaskk\` first.\n` })).toEqual([
      'cargo alias "lnit-all" does not appear in .cargo/config.toml, which defines "lint-all"',
      'cargo alias "xtaskk" does not appear in .cargo/config.toml, which defines "xtask"',
      'cargo alias "xtsak" does not appear in .cargo/config.toml, which defines "xtask"',
    ]);
  });

  it('is never a plugin, a cargo command, a defined alias, or a name far from every alias', async () => {
    const doc = fence('cargo xtask ci', 'cargo lint-all', 'cargo nextest run', 'cargo insta review', 'cargo test', 'cargo deploy', 'cargo -Z unstable xtsak', 'cargo task');
    expect(await summaries({ ...repo, 'AGENTS.md': doc })).toEqual([]);
  });

  it('reads the config of every directory from the command up to the root', async () => {
    const files = { ...repo, 'crates/a/.cargo/config.toml': '[alias]\nbench-all = "bench --workspace"\n', 'crates/a/Cargo.toml': '[package]\nname = "a"\n' };
    // Defined above: fine from below. Defined below: not an alias at the root, and not close to one there.
    expect(await summaries({ ...files, 'AGENTS.md': '`cd crates/a && cargo xtask`\n\n`cd crates/a && cargo bnech-all`\n\n`cargo bnech-all`\n' })).toEqual([
      'cargo alias "bnech-all" does not appear in crates/a/.cargo/config.toml, which defines "bench-all"',
    ]);
    // A nested instruction file documents its own directory: its config applies too.
    expect(await summaries({ ...files, 'crates/a/AGENTS.md': '`cargo bench-all`\n\n`cargo xtsak`\n' })).toEqual([
      'cargo alias "xtsak" does not appear in .cargo/config.toml, which defines "xtask"',
    ]);
  });

  it('is not reported when the map cannot rule the name out', async () => {
    const doc = fence('cargo xtsak ci');
    // A config that is not TOML: what it defines is unknown.
    expect(await summaries({ ...repo, '.cargo/config.toml': '[alias\nxtask = ', 'AGENTS.md': doc })).toEqual([]);
    // A second config, anywhere, that could not be read in full.
    expect(await summaries({ ...repo, 'vendor/x/.cargo/config.toml': '[alias\n', 'AGENTS.md': doc })).toEqual([]);
    // Another config of the repository defines the name: it exists, somewhere else.
    expect(await summaries({ ...repo, 'tools/.cargo/config.toml': '[alias]\nxtsak = "run"\n', 'AGENTS.md': doc })).toEqual([]);
    // Two aliases one slip away: which was meant is not known.
    expect(await summaries({ ...repo, '.cargo/config.toml': '[alias]\nxtask = "run"\nxstak = "run"\n', 'AGENTS.md': doc })).toEqual([]);
    // No alias table at all.
    expect(await summaries({ 'Cargo.toml': repo['Cargo.toml'], 'AGENTS.md': doc })).toEqual([]);
  });

  it('is not reported when a directory on the way was never listed', () => {
    const tree = new RepoTree(repoWith({ ...repo, 'a/b/c/d/x.txt': '' }));
    const partial = buildRepoMap(tree, { maxDepth: 2 });
    expect(partial.unlisted).toBe(true);
    expect(hasTarget(partial, '.', 'cargo-alias', 'xtsak')).toBe('absent');
    // No config was seen in `a`, and the walk did not list everything: one may be there.
    expect(hasTarget(partial, 'a', 'cargo-alias', 'xtsak')).toBe('unknown');
    const whole = buildRepoMap(tree);
    expect(whole.unlisted).toBe(false);
    expect(hasTarget(whole, 'a', 'cargo-alias', 'xtsak')).toBe('absent');
    // A directory the walk does not enter is never "absent".
    expect(hasTarget(whole, 'node_modules/dep', 'make', 'build')).toBe('unknown');
  });

  it('keeps `unlisted` apart from `incomplete`: a package.json that does not parse hides no target file', () => {
    const map = repoMapOf(new RepoTree(repoWith({ ...repo, 'web/package.json': '{ not json' })));
    expect(map.incomplete).toBe(true);
    expect(map.unlisted).toBe(false);
    expect(hasTarget(map, 'web', 'cargo-alias', 'xtsak')).toBe('absent');
  });
});

describe('a misspelled pyproject script', () => {
  it('is reported for `uv run` and `poetry run` when exactly one declared script is one slip away', async () => {
    const files = { 'pyproject.toml': SCRIPTS, 'tools/pyproject.toml': '[tool.poetry]\nname = "t"\n\n[tool.poetry.scripts]\ngen-docs = "t:main"\n' };
    expect(await summaries({ ...files, 'AGENTS.md': `${fence('uv run --frozen acme-sevre', 'uv run -- acme-serv', 'cd tools && poetry run gen-dosc')}` })).toEqual([
      'pyproject script "acme-sevre" does not appear in pyproject.toml, which defines "acme-serve"',
      'pyproject script "gen-dosc" does not appear in tools/pyproject.toml, which defines "gen-docs"',
    ]);
  });

  it('is never a program of the environment, a file, or a command that runs somewhere else', async () => {
    const doc = fence(
      'uv run acme-serve',
      'uv run pytest -q',
      'uv run acme-worker',
      'uv run scripts/acme-sevre.py',
      'uv run --package tools acme-sevre',
      'uv run --directory tools acme-sevre',
      'uv run -m acme-sevre',
      'uv sync',
      'poetry install',
      'poetry run -vvv acme-sevre',
    );
    expect(await summaries({ 'pyproject.toml': SCRIPTS, 'AGENTS.md': doc })).toEqual([]);
  });

  it('is not reported when a pyproject.toml of the repository may declare more than the map lists', async () => {
    const doc = fence('uv run acme-sevre');
    // `dynamic = ["scripts"]`: a build backend fills them in.
    expect(await summaries({ 'pyproject.toml': SCRIPTS, 'plugins/x/pyproject.toml': '[project]\nname = "x"\ndynamic = ["scripts"]\n', 'AGENTS.md': doc })).toEqual([]);
    // Declared by another package of the repository, which a workspace installs beside this one.
    expect(await summaries({ 'pyproject.toml': SCRIPTS, 'plugins/x/pyproject.toml': '[project]\nname = "x"\n\n[project.scripts]\nacme-sevre = "x:main"\n', 'AGENTS.md': doc })).toEqual([]);
    expect(await summaries({ 'pyproject.toml': '[project\nname = ', 'AGENTS.md': doc })).toEqual([]);
  });
});

describe('cargo build output follows workspace membership', () => {
  const crate = (name: string): string => `[package]\nname = "${name}"\n`;
  const workspace = {
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\nexclude = ["tools/gen"]\n',
    'crates/cli/Cargo.toml': crate('cli'),
    'tools/gen/Cargo.toml': crate('gen'),
    'bench/Cargo.toml': crate('bench'),
  };
  const missing = (bin: string): string => `Script "${bin}" does not appear to exist in the repository`;

  it('a build in a member writes to the workspace root, from a subdirectory of the crate too', async () => {
    expect(await summaries({ ...workspace, 'AGENTS.md': fence('cd crates/cli && cargo build', './target/debug/cli') })).toEqual([]);
    expect(await summaries({ ...workspace, 'crates/cli/src/main.rs': '', 'AGENTS.md': fence('cd crates/cli/src && cargo build', './target/debug/cli') })).toEqual([]);
    // Near miss: the member has no target/ of its own.
    expect(await summaries({ ...workspace, 'AGENTS.md': fence('cd crates/cli && cargo build', 'cd crates/cli && ./target/debug/cli') })).toEqual([
      missing('./target/debug/cli'),
    ]);
  });

  it('a build in an excluded crate, or one no workspace encloses, writes to its own directory', async () => {
    expect(await summaries({ ...workspace, 'AGENTS.md': fence('cd tools/gen && cargo build', 'cd tools/gen && ./target/debug/gen') })).toEqual([]);
    expect(await summaries({ ...workspace, 'AGENTS.md': fence('cd tools/gen && cargo build', './target/debug/gen') })).toEqual([missing('./target/debug/gen')]);
    const lone = { 'engine/Cargo.toml': crate('engine'), 'package.json': '{}' };
    expect(await summaries({ ...lone, 'AGENTS.md': fence('cd engine && cargo build --release', 'cd engine && ./target/release/engine') })).toEqual([]);
  });

  it('an unknown membership excuses both places: it is never read as "not a member"', async () => {
    // `bench` is neither listed nor excluded: cargo may still take it as a path dependency.
    expect(await summaries({ ...workspace, 'AGENTS.md': fence('cd bench && cargo build', './target/debug/bench', 'cd bench && ./target/debug/bench') })).toEqual([]);
    // A workspace manifest that is not TOML: whether `crates/cli` is a member is not known.
    const corrupt = { ...workspace, 'Cargo.toml': '[workspace\nmembers = [' };
    expect(await summaries({ ...corrupt, 'AGENTS.md': fence('cd crates/cli && cargo build', './target/debug/cli', 'cd crates/cli && ./target/debug/cli') })).toEqual([]);
  });

  it('still excuses nothing without a build line, or in a directory with no Cargo.toml', async () => {
    expect(await summaries({ ...workspace, 'AGENTS.md': fence('./target/debug/cli') })).toEqual([missing('./target/debug/cli')]);
    expect(await summaries({ 'docs/readme.md': 'x', 'AGENTS.md': fence('cd docs && cargo build', 'cd docs && ./target/debug/x') })).toEqual([missing('./target/debug/x')]);
  });
});

describe('the unattended script rename in a repository that declares another workspace', () => {
  const files = { 'package.json': '{"name":"app","scripts":{"build":"x","lint":"x"}}', 'src/index.ts': 'x', 'CLAUDE.md': `## Checks\n\n${fence('npm run lnit')}` };

  it('is offered in a single package, and withheld once a cargo, go or uv workspace is declared', async () => {
    const edits = async (extra: Record<string, string>): Promise<unknown> => (await commandIssues(repoWith({ ...files, ...extra })))[0]!.fixEdits;
    expect(await edits({})).toHaveLength(1);
    // A lone crate declares no workspace.
    expect(await edits({ 'Cargo.toml': '[package]\nname = "app"\n' })).toHaveLength(1);
    expect(await edits({ 'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n' })).toBeUndefined();
    expect(await edits({ 'go.work': 'go 1.22\nuse ./svc\n' })).toBeUndefined();
    expect(await edits({ 'pyproject.toml': '[tool.uv.workspace]\nmembers = ["libs/*"]\n' })).toBeUndefined();
    // Not read is not "declares none".
    expect(await edits({ 'Cargo.toml': '[workspace\nmembers = [' })).toBeUndefined();
  });
});

describe('the lookups stay linear on hostile input', () => {
  it('judges thousands of distinct cargo and uv commands against large tables inside the detector budget', async () => {
    const aliases = Array.from({ length: 1000 }, (_, i) => `alias-number-${i} = "run"`).join('\n');
    const scripts = Array.from({ length: 1000 }, (_, i) => `script-number-${i} = "m:f"`).join('\n');
    // About 120 KB of commands, one code span a line, as the hostile-input harness sizes its files.
    const lines: string[] = [];
    for (let i = 0; lines.length < 3600; i++) lines.push(`cargo alias-numbre-${i}`, `uv run script-numbre-${i}`, `cd a/b/c/d && cargo alais-number-${i}`);
    const repo = repoWith({
      '.cargo/config.toml': `[alias]\n${aliases}\n`,
      'pyproject.toml': `[project]\nname = "x"\n\n[project.scripts]\n${scripts}\n`,
      'a/b/c/d/x.txt': '',
      'AGENTS.md': `${lines.map((line) => `\`${line}\``).join('\n\n')}\n`,
    });
    const context = await buildRepoContext({ repoPath: repo });
    const started = performance.now();
    const issues = detectCommandValidity(context);
    expect(performance.now() - started).toBeLessThan(2000);
    // Every name is one swapped pair of letters from a name that exists (0 to 999), or far from all of them.
    expect(issues).toHaveLength(3000);
    expect(issues.some((i) => i.summary === 'cargo alias "alias-numbre-7" does not appear in .cargo/config.toml, which defines "alias-number-7"')).toBe(true);
  });
});
