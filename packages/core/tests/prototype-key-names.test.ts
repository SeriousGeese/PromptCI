/**
 * #507: a name read from a scanned file may be an `Object.prototype` property
 * (`constructor`, `__proto__`, `toString`, `hasOwnProperty`). A lookup in a plain
 * object then returns the inherited value: `npm install constructor` crashed the
 * scan with "providers.some is not a function". Such a name must read as any
 * other unknown name does.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parseFrontmatter } from '../src/ai-config.js';
import { createBaseline, filterNewIssues } from '../src/baseline.js';
import { computeHealthScore } from '../src/health-score.js';
import { diffInstructionChanges } from '../src/instruction-change-gate.js';
import { scan } from '../src/scan.js';
import type { ProjectType, PromptCiIssue } from '../src/types.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

/** Each prototype name with an unknown name of the same shape, so both read the same way. */
const NAMES: ReadonlyArray<readonly [name: string, control: string]> = [
  ['constructor', 'qqstructor'],
  ['__proto__', '__qqoto__'],
  ['toString', 'qqString'],
  ['hasOwnProperty', 'qqsOwnProperty'],
];

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function repoWith(files: Record<string, string>): string {
  const repo = makeTempRepo('promptci-proto-');
  temps.push(repo);
  for (const [rel, content] of Object.entries(files)) writeFile(repo, rel, content);
  return repo;
}

/** A repository that uses `name` as a command, a package, a tool, a script, a catalog, a key and a file extension. */
function repoNaming(name: string): string {
  return repoWith({
    'package.json': JSON.stringify(
      {
        name: 'app',
        private: true,
        scripts: { build: 'tsc -p .', test: 'vitest run' },
        dependencies: { react: `catalog:${name}`, [name]: 'catalog:' },
        devDependencies: { typescript: '^5.6.0', vitest: '^2.1.0' },
      },
      null,
      2,
    ),
    'pnpm-workspace.yaml': `packages:\n  - .\ncatalog:\n  ${name}: ^1.0.0\ncatalogs:\n  ${name}:\n    react: ^19.0.0\n    polluted507: ^1.0.0\n`,
    'AGENTS.md': [
      '# Agent guide',
      '',
      `Run \`npm install ${name}\` before the tests, and \`npx ${name} build\` after them.`,
      `Use ${name} rather than lodash for helpers.`,
      '',
      '```sh',
      `npm install --save-dev ${name}`,
      `pnpm ${name}`,
      `pnpm run ${name}`,
      `yarn ${name} --check`,
      `bun ${name}`,
      `${name} --version`,
      '```',
      '',
      '```ts',
      `import thing from '${name}';`,
      `const other = require('${name}');`,
      '```',
      '',
      '- Run `pnpm build` and `pnpm test` before you open a pull request.',
      '',
    ].join('\n'),
    '.cursor/rules/style.mdc': `---\ndescription: Style rules\n${name}: yes\nglobs:\n  - "src/**"\n---\n\n# Style\n\nUse two spaces to indent.\n`,
    '.claude/skills/helper/SKILL.md': `---\nname: helper\ndescription: Runs the helper script when asked to.\n---\n\n# Helper\n\nRun \`scripts/run.${name}\` with \`${name}\`.\n`,
    [`.claude/skills/helper/scripts/run.${name}`]: 'echo hello\n',
  });
}

/** Findings with the name replaced, and without ids (a hash of the name). */
function shape(issues: PromptCiIssue[], name: string, repo: string): unknown {
  const text = JSON.stringify(issues.map(({ id: _id, ...rest }) => rest));
  return JSON.parse(text.split(repo).join('REPO').split(name).join('NAME'));
}

describe('fixture-proto-names (#507)', () => {
  it('completes, and reports the prototype names as missing commands and packages', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-proto-names') });
    const titles = report.issues.map((i) => i.title);
    expect(titles.filter((t) => t.startsWith('Possible reference to missing command or file'))).toEqual([
      'Possible reference to missing command or file: `pnpm constructor`',
      'Possible reference to missing command or file: `pnpm toString --check`',
      'Possible reference to missing command or file: `pnpm hasOwnProperty`',
      'Possible reference to missing command or file: `pnpm __proto__`',
      'Possible reference to missing command or file: `pnpm run constructor`',
      'Possible reference to missing command or file: `pnpm run toString`',
    ]);
    expect(titles.filter((t) => t.startsWith('Package named in instructions'))).toEqual([
      'Package named in instructions is not in any package.json: constructor',
    ]);
  });

  it('stays clean when the same commands name what the package declares', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-proto-names-clean') });
    expect(report.issues.filter((i) => i.id.startsWith('cmd-validity-') || i.id.startsWith('dep-staleness-'))).toEqual([]);
  });
});

describe('a name that is an Object.prototype property (#507)', () => {
  it.each(NAMES)('%s as a command, package and tool name reads as an unknown name', async (name, control) => {
    const repo = repoNaming(name);
    const controlRepo = repoNaming(control);
    const report = await scan({ repoPath: repo });
    const expected = await scan({ repoPath: controlRepo });
    expect(shape(report.issues, name, repo)).toEqual(shape(expected.issues, control, controlRepo));
    expect(report.healthScore).toBe(expected.healthScore);
    // Something was reported for the name: the comparison is not of two empty lists.
    expect(report.issues.some((i) => JSON.stringify(i).includes(name))).toBe(true);
    // A catalog named `__proto__` must not write its entries onto Object.prototype.
    expect(({} as Record<string, unknown>).polluted507).toBeUndefined();
    expect((Object as unknown as Record<string, unknown>).polluted507).toBeUndefined();
  });

  it.each(NAMES)('%s as the project type runs no project-type rules', async (name) => {
    const repo = repoWith({ 'AGENTS.md': '# Agent guide\n\nRun `make test` before you open a pull request.\n' });
    const report = await scan({ repoPath: repo, projectType: name as ProjectType });
    const expected = await scan({ repoPath: repo, projectType: 'unknown' });
    expect(report.issues.map((i) => i.title)).toEqual(expected.issues.map((i) => i.title));
  });
});

describe('parseFrontmatter with a prototype-named key (#507)', () => {
  it.each(NAMES)('keeps %s as an ordinary key', (name) => {
    for (const [source, value] of [
      [`---\n${name}: yes\n---\n`, 'yes'],
      [`---\n${name}:\n  - a\n  - b\n---\n`, ['a', 'b']],
      [`---\n${name}: [a, b]\n---\n`, ['a', 'b']],
    ] as const) {
      const fm = parseFrontmatter(source);
      expect(Object.keys(fm.data)).toEqual([name]);
      expect(Object.getOwnPropertyDescriptor(fm.data, name)?.value).toEqual(value);
      expect(Object.getOwnPropertyDescriptor(fm.keyLines, name)?.value).toBe(2);
      expect(Object.getPrototypeOf(fm.data)).toBe(Object.prototype);
      expect(fm.errors).toEqual([]);
    }
  });

  it('reports a repeated __proto__ key as a duplicate', () => {
    expect(parseFrontmatter('---\n__proto__: a\n__proto__: b\n---\n').errors).toEqual(['Duplicate frontmatter key "__proto__" (line 3)']);
  });
});

describe('other lookups keyed by a prototype name (#507)', () => {
  const issue: PromptCiIssue = {
    id: 'vague-guidance-abc',
    category: 'vague_guidance',
    severity: 'warning',
    title: 'Vague guidance',
    summary: 'A rule is vague.',
    filePaths: ['AGENTS.md'],
    evidence: ['Keep it clean.'],
    confidence: 0.8,
  } as PromptCiIssue;

  it.each(NAMES)('a baseline entry whose severity is %s reads as an unknown severity', (name) => {
    const withSeverity = (severity: string) => createBaseline([issue]).map((entry) => ({ ...entry, severity })) as ReturnType<typeof createBaseline>;
    const result = filterNewIssues([issue], withSeverity(name));
    const expected = filterNewIssues([issue], withSeverity('bogus'));
    expect(result.newIssues).toEqual(expected.newIssues);
    expect(result.newIssues).toEqual([issue]);
  });

  it.each(NAMES)('a finding tagged %s scores as one with an unknown tag', (name) => {
    expect(computeHealthScore([{ ...issue, tags: [name] }])).toBe(computeHealthScore([{ ...issue, tags: ['qq-unknown'] }]));
  });

  it.each(NAMES.filter(([name]) => name !== '__proto__'))('a removed agent setting named %s is reported as removed', (name, control) => {
    const changes = (key: string) =>
      diffInstructionChanges({
        base: [{ path: '.claude/settings.json', content: JSON.stringify({ [key]: { on: true }, model: 'a' }) }],
        head: [{ path: '.claude/settings.json', content: JSON.stringify({ model: 'a' }) }],
      }).settingChanges.map((s) => [s.key, s.change]);
    expect(changes(name)).toEqual([[name, 'removed']]);
    expect(changes(control)).toEqual([[control, 'removed']]);
  });

  it.each(NAMES)('a marketplace and a plugin named %s are reported as new sources', (name, control) => {
    const sources = (key: string) =>
      diffInstructionChanges({
        base: [{ path: '.claude/settings.json', content: '{}' }],
        head: [
          {
            path: '.claude/settings.json',
            content: `{ "extraKnownMarketplaces": { ${JSON.stringify(key)}: { "source": "./local" } }, "enabledPlugins": { ${JSON.stringify(key)}: true } }`,
          },
        ],
      }).skillSources.map((s) => [s.kind, s.name === key ? 'NAME' : s.name]);
    expect(sources(name)).toEqual(sources(control));
    expect(sources(name)).toHaveLength(2);
  });
});
