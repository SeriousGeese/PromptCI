import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectTypeScript, unsetStrictDefault } from '../src/frameworks/typescript.js';
import { runFrameworkPacks } from '../src/framework-packs.js';
import { buildRepoContext } from '../src/repo-context.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(__dirname, '../../../examples');

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-ts-pack-'));
  cleanups.push(root);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  return root;
}
const pkg = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'x', packageManager: 'pnpm@9.0.0', scripts: { typecheck: 'tsc --noEmit', test: 'vitest' }, devDependencies: { typescript: '^5.0.0' }, ...extra });
const tsconfig = (compilerOptions: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => JSON.stringify({ compilerOptions, ...extra });
async function ids(files: Record<string, string>): Promise<string[]> {
  return detectTypeScript(await buildRepoContext({ repoPath: repo(files) })).map((i) => i.id).sort();
}
const TYPECHECK = 'typescript-missing-typecheck-guidance';
const STRICT = 'typescript-strictness-mismatch';
const MODULE = 'typescript-module-system-mismatch';

describe('TypeScript pack: type-check guidance', () => {
  it('flags a TypeScript repo whose instructions never mention a type-check', async () => {
    const root = repo({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: true }), 'CLAUDE.md': '# X\n\nRun `pnpm test`.\n' });
    const [issue] = detectTypeScript(await buildRepoContext({ repoPath: root }));
    expect(issue).toMatchObject({ id: TYPECHECK, severity: 'warning', category: 'missing_context', locations: [] });
    expect(issue!.fixRecipe).toContain('pnpm typecheck');
    expect(issue!.filePaths).toEqual([path.join(root, 'CLAUDE.md')]);
  });

  it.each([
    ['tsc', 'Run `npx tsc --noEmit` before finishing.'],
    ['a type-check step', 'Always type-check your changes.'],
    ['the typecheck script', 'Run `pnpm typecheck`.'],
    ['a script that runs the compiler', 'Run `pnpm build` (it runs the compiler).'],
  ])('is satisfied by %s', async (_label, text) => {
    const files = { 'package.json': pkg({ scripts: { build: 'tsc -p .', typecheck: 'tsc --noEmit' } }), 'tsconfig.json': tsconfig({ strict: true }), 'CLAUDE.md': `# X\n\n${text}\n` };
    expect(await ids(files)).toEqual([]);
  });

  it('defers to ci-alignment when CI runs a type-check', async () => {
    const files = {
      'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: true }), 'CLAUDE.md': '# X\n\nRun `pnpm test`.\n',
      '.github/workflows/ci.yml': 'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm typecheck\n',
    };
    expect(await ids(files)).toEqual([]);
  });

  it('needs a tsconfig or a compiler script: a typescript dependency alone (an eslint parser peer) is not enough', async () => {
    const files = { 'package.json': JSON.stringify({ name: 'x', scripts: { lint: 'eslint .' }, devDependencies: { typescript: '^5.0.0' } }), 'CLAUDE.md': '# X\n\nRun `npm test`.\n' };
    expect(await ids(files)).toEqual([]);
  });

  it('is silent for a repo with no TypeScript signal or no instruction files', async () => {
    expect(await ids({ 'package.json': JSON.stringify({ name: 'x' }), 'CLAUDE.md': '# X\n' })).toEqual([]);
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig() })).toEqual([]);
  });
});

describe('TypeScript pack: review follow-ups', () => {
  const md = (body: string) => `# X\n\n${body}\n`;

  it('treats a compiler script as a TypeScript signal with no tsconfig or typescript dependency', async () => {
    const scriptOnly = JSON.stringify({ name: 'x', packageManager: 'pnpm@9.0.0', scripts: { typecheck: 'tsc --noEmit' } });
    expect(await ids({ 'package.json': scriptOnly, 'CLAUDE.md': md('Run `pnpm lint`.') })).toEqual([TYPECHECK]);
  });

  it('reads strict as unknown when the repo has even one workspace package', async () => {
    expect(await ids({
      'package.json': pkg({ workspaces: ['packages/*'] }),
      'packages/app/package.json': JSON.stringify({ name: 'app' }),
      'packages/app/tsconfig.json': tsconfig({ strict: true }),
      'tsconfig.json': tsconfig({}),
      'CLAUDE.md': md('Run `pnpm typecheck`. TypeScript strict mode.'),
    })).toEqual([]);
  });

  it('does not follow an array extends with more than one base, and follows a one-entry array', async () => {
    const files = (ext: string[]) => ({
      'package.json': pkg(), 'tsconfig.json': JSON.stringify({ extends: ext }),
      'a.json': tsconfig({ strict: true }), 'b.json': tsconfig({}),
      'CLAUDE.md': md('Run `pnpm typecheck`. TypeScript strict mode.'),
    });
    expect(await ids(files(['./a.json', './b.json']))).toEqual([]);
    expect(await ids(files(['./b.json']))).toEqual([STRICT]);
  });

  it('does not read lint presets that say "strict" as compiler strictness', async () => {
    const lines = ['Use the typescript-eslint strict config.', 'TypeScript lint enables `strict-boolean-expressions`.', 'Extend `strict-type-checked` for TS files.'];
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: false }), 'CLAUDE.md': md(`Run \`pnpm typecheck\`.\n${lines.join('\n')}`) })).toEqual([]);
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: false }), 'CLAUDE.md': md('Run `pnpm typecheck`. Compile with `tsc --strict`.') })).toEqual([STRICT]);
  });

  it.each([
    'Enable `strict` in tsconfig.json.',
    'tsconfig.json has strict enabled.',
    'Always keep `strict` on.',
    'In tsconfig.json, strict is true.',
    'strict is true.',
    'Run tsc with strict flag.',
  ])('reads %j as a compiler strictness claim (#306)', async (line) => {
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: false }), 'CLAUDE.md': md(`Run \`pnpm typecheck\`.\n${line}`) })).toEqual([STRICT]);
  });

  it.each([
    'Use the typescript-eslint `strict` config.',
    'Extend the `strict` preset in tsconfig-adjacent lint config.',
    'tsconfig.json is checked by the typescript-eslint strict-type-checked config.',
    'Keep `strict-boolean-expressions` on.',
    'ESLint: enable the `strict` rule.',
    'tsconfig.json does not have strict enabled.',
    'tsconfig.json: strict is false.',
    'tsconfig sets strict to false.',
    'tsconfig strict: off.',
    'Use `strict` mode in JavaScript modules.',
    'Enable the `strict` option in the build script.',
  ])('still does not read %j as compiler strictness (#306)', async (line) => {
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: false }), 'CLAUDE.md': md(`Run \`pnpm typecheck\`.\n${line}`) })).toEqual([]);
  });

  it.each([
    '`strict` is off for now.', 'tsconfig.json: strict is false.', 'tsconfig.json does not have strict enabled.', 'tsconfig sets strict to false.', 'tsconfig strict: off.',
    // #321
    'tsconfig sets strict to off.', 'tsconfig sets strict to disabled.', 'TypeScript: set strict mode to off.',
  ])(
    'reads %j as a strict-off claim when tsconfig enables strict (#306)',
    async (line) => {
      expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: true }), 'CLAUDE.md': md(`Run \`pnpm typecheck\`.\n${line}`) })).toEqual([STRICT]);
    },
  );

  it('reads "tsconfig sets strict to true" as strict on, not off (#321)', async () => {
    const line = 'tsconfig sets strict to true.';
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: false }), 'CLAUDE.md': md(`Run \`pnpm typecheck\`.\n${line}`) })).toEqual([STRICT]);
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: true }), 'CLAUDE.md': md(`Run \`pnpm typecheck\`.\n${line}`) })).toEqual([]);
  });

  it('reads `module.exports` guidance as CommonJS in a "type": "module" package', async () => {
    const files = { 'package.json': pkg({ type: 'module' }), 'tsconfig.json': tsconfig({ strict: true }), 'CLAUDE.md': md('Run `pnpm typecheck`. Export helpers with `module.exports`.') };
    expect(await ids(files)).toEqual([MODULE]);
    expect(await ids({ ...files, 'CLAUDE.md': md('Run `pnpm typecheck`. Never use `module.exports`.') })).toEqual([]);
  });
});

describe('TypeScript pack: strictness', () => {
  const md = (line: string) => `# X\n\nRun \`pnpm typecheck\`.\n\n${line}\n`;

  it('flags a strict-mode claim when strict is false, and points at the claim line', async () => {
    const root = repo({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: false }), 'CLAUDE.md': md('- TypeScript strict mode everywhere.') });
    const [issue] = detectTypeScript(await buildRepoContext({ repoPath: root }));
    expect(issue).toMatchObject({ id: STRICT, category: 'conflict' });
    expect(issue!.locations[0]).toMatchObject({ startLine: 5 });
    expect(issue!.summary).toContain('"strict": false');
  });

  it('flags a strict-mode claim when strict is unset in a single-config repo (default off)', async () => {
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({}), 'CLAUDE.md': md('Use strict TypeScript (tsconfig strict).') })).toEqual([STRICT]);
  });

  describe('an unset strict follows the installed TypeScript (#318)', () => {
    const files = (typescript: string | undefined, line: string) => ({
      'package.json': pkg({ devDependencies: typescript === undefined ? {} : { typescript } }),
      'tsconfig.json': tsconfig({}),
      'CLAUDE.md': md(line),
    });

    it('reads unset as on from TypeScript 6: a strict claim is clean, a strict-off claim fires', async () => {
      expect(await ids(files('^6.0.0', 'TypeScript strict mode everywhere.'))).toEqual([]);
      expect(await ids(files('~6.1.2', 'Keep `strict` on in tsconfig.json.'))).toEqual([]);
      expect(await ids(files('^6.0.0', 'TypeScript strict mode is off in this repo.'))).toEqual([STRICT]);
      const [issue] = detectTypeScript(await buildRepoContext({ repoPath: repo(files('>=6', 'TypeScript strict mode is off.')) }));
      expect(issue!.summary).toContain('unset, which TypeScript 6 and later read as on');
    });

    it('reads unset as off before TypeScript 6, and says so', async () => {
      expect(await ids(files('^5.9.3', 'TypeScript strict mode is off in this repo.'))).toEqual([]);
      const [issue] = detectTypeScript(await buildRepoContext({ repoPath: repo(files('5.9.3', 'TypeScript strict mode everywhere.')) }));
      expect(issue).toMatchObject({ id: STRICT });
      expect(issue!.summary).toContain('TypeScript before 6 defaults it to off');
    });

    it('reports nothing when the TypeScript version is unknown or spans 6', async () => {
      for (const spec of [undefined, '>=5.0.0', '^5.0.0 || ^6.0.0', '*', 'latest', 'catalog:', 'workspace:*']) {
        expect(await ids(files(spec, 'TypeScript strict mode everywhere.'))).toEqual([]);
        expect(await ids(files(spec, 'TypeScript strict mode is off in this repo.'))).toEqual([]);
      }
    });

    it('reads a typescript in dependencies when devDependencies has none', async () => {
      const f = { ...files(undefined, 'TypeScript strict mode is off.'), 'package.json': pkg({ devDependencies: {}, dependencies: { typescript: '^6.0.0' } }) };
      expect(await ids(f)).toEqual([STRICT]);
    });

    it.each([
      ['^6.0.0', true], ['6.0.2', true], ['>=6', true], ['>5', true], ['~6.1', true], ['^7.0.0', true],
      ['^5.9.3', false], ['~5.6.0', false], ['5.x', false], ['>=5.0.0 <6', false], ['>=4 <6.0.0', false], ['^4.9 || ^5.0', false], ['5.0.0 - 5.9.3', false],
      ['>=5.0.0', undefined], ['>=5 <6.1', undefined], ['^5 || ^6', undefined], ['*', undefined], ['latest', undefined], ['catalog:', undefined], [undefined, undefined],
      // #321: pre-releases, alternatives above 6, wrapped specs and comma-joined comparators.
      ['6.0.0-rc.1', true], ['^6 || ^7', true],
      ['npm:typescript@^6', true], ['npm:typescript@~5.6.0', false], ['npm:other-compiler@^6', undefined],
      ['github:microsoft/TypeScript#v6.0.0', true], ['git+https://github.com/microsoft/TypeScript.git#v5.9.3', false],
      ['microsoft/TypeScript#semver:^6.0.0', true], ['github:someone/fork#v6.0.0', undefined],
      ['^5, ^6', undefined], ['>=5, <6', false], ['>=6, <8', true],
    ] as const)('reads typescript %j as an unset-strict default of %j', (spec, expected) => {
      expect(unsetStrictDefault(spec)).toBe(expected);
    });
  });

  it('flags the reverse: instructions say strict is off while tsconfig enables it', async () => {
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: true }), 'CLAUDE.md': md('TypeScript strict mode is off in this repo.') })).toEqual([STRICT]);
  });

  it('follows a relative extends chain', async () => {
    const files = {
      'package.json': pkg(),
      'tsconfig.json': JSON.stringify({ extends: './config/base.json' }),
      'config/base.json': tsconfig({ strict: true }),
      'CLAUDE.md': md('TypeScript strict mode.'),
    };
    expect(await ids(files)).toEqual([]);
  });

  it('treats strict as unknown when the base comes from a package, or the root is solution-style or one of several configs', async () => {
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': JSON.stringify({ extends: '@tsconfig/strictest/tsconfig.json' }), 'CLAUDE.md': md('TypeScript strict mode.') })).toEqual([]);
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': JSON.stringify({ files: [], references: [{ path: './app' }] }), 'CLAUDE.md': md('TypeScript strict mode.') })).toEqual([]);
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({}), 'tsconfig.base.json': tsconfig({ strict: true }), 'CLAUDE.md': md('TypeScript strict mode.') })).toEqual([]);
  });

  it('reads TypeScript context only: React StrictMode, "use strict" and "strictly follow" are not claims', async () => {
    const lines = ['Wrap the app in React strict mode.', 'Every TS file is ES module code, no "use strict" needed.', 'Strictly follow the TypeScript style guide.'];
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: false }), 'CLAUDE.md': md(lines.join('\n')) })).toEqual([]);
  });

  it('reads forbidding `any` as a strictness claim only when no lint setup enforces it', async () => {
    const files = (devDependencies: Record<string, string>) => ({
      'package.json': pkg({ devDependencies: { typescript: '^5.0.0', ...devDependencies } }),
      'tsconfig.json': tsconfig({ strict: false }),
      'CLAUDE.md': md('Never use `any`.'),
    });
    expect(await ids(files({}))).toEqual([STRICT]);
    expect(await ids(files({ 'typescript-eslint': '^8.0.0' }))).toEqual([]);
    // "any" as a determiner is not the type.
    expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: false }), 'CLAUDE.md': md('Do not use any global state library.') })).toEqual([]);
  });
});

describe('TypeScript pack: module system', () => {
  const md = (line: string) => `# X\n\nRun \`pnpm typecheck\`.\n\n${line}\n`;
  const files = (type: string | undefined, line: string) => ({
    'package.json': pkg(type ? { type } : {}),
    'tsconfig.json': tsconfig({ strict: true }),
    'CLAUDE.md': md(line),
  });

  it('flags CommonJS guidance in a "type": "module" package', async () => {
    expect(await ids(files('module', 'Use CommonJS for new files.'))).toEqual([MODULE]);
    expect(await ids(files('module', 'Use `require()` instead of import.'))).toEqual([MODULE]);
  });

  it('flags ES-module guidance in a "type": "commonjs" package', async () => {
    expect(await ids(files('commonjs', 'Write ES modules only.'))).toEqual([MODULE]);
  });

  it('accepts negations, .cjs/.mjs notes and a package with no type', async () => {
    expect(await ids(files('module', 'Never use CommonJS `require`.'))).toEqual([]);
    expect(await ids(files('module', 'Config files that must use CommonJS are named .cjs.'))).toEqual([]);
    expect(await ids(files('commonjs', 'Do not write ES modules here.'))).toEqual([]);
    expect(await ids(files(undefined, 'Use ES modules.'))).toEqual([]);
  });
});

const IMPORT_EXT = 'typescript-import-extension-mismatch';

describe('TypeScript pack: tsconfig module and .mts / .cts (#300)', () => {
  const files = (opts: Record<string, unknown>, text: string, type?: string) => ({
    'package.json': pkg(type ? { type } : {}),
    'tsconfig.json': tsconfig({ strict: true, ...opts }),
    'CLAUDE.md': `# X\n\nRun \`pnpm typecheck\`.\n${text}\n`,
  });

  it('with no package.json type, compares CommonJS guidance with a tsconfig module that emits ES modules', async () => {
    for (const m of ['ESNext', 'es2022', 'ES2020', 'es2015']) {
      const [issue] = detectTypeScript(await buildRepoContext({ repoPath: repo(files({ module: m }, 'Use `require()` for new helpers.')) }));
      expect(issue!.id).toBe(MODULE);
      expect(issue!.summary).toContain(`"module": "${m.toLowerCase()}"`);
      expect(issue!.locations[0]!.startLine).toBe(4);
    }
    expect(await ids(files({ module: 'esnext' }, 'Export helpers with `module.exports`.'))).toEqual([MODULE]);
  });

  it('does not read CommonJS guidance for config files and scripts as source guidance under module esnext', async () => {
    for (const text of ['Config files like `jest.config.js` use CommonJS.', 'Use CommonJS for the eslint config.', 'Build scripts use `require()` for helpers.', 'Prettier config uses `module.exports`.']) {
      expect(await ids(files({ module: 'esnext' }, text))).toEqual([]);
    }
    expect(await ids(files({ module: 'esnext' }, 'Use CommonJS for new source files.'))).toEqual([MODULE]);
  });

  it('does not judge ES module guidance under module commonjs, nor CommonJS guidance under commonjs / nodenext without a type', async () => {
    expect(await ids(files({ module: 'commonjs' }, 'Use ES modules.'))).toEqual([]);
    expect(await ids(files({ module: 'commonjs' }, 'Use `require()` for new helpers.'))).toEqual([]);
    expect(await ids(files({ module: 'nodenext' }, 'Use `require()` for new helpers.'))).toEqual([]);
    expect(await ids(files({ module: 'preserve' }, 'Use `require()` for new helpers.'))).toEqual([]);
    expect(await ids(files({}, 'Use `require()` for new helpers.'))).toEqual([]);
  });

  it('reads module through a relative extends base, and not through a package base', async () => {
    const base = { 'package.json': pkg(), 'CLAUDE.md': '# X\n\nRun `pnpm typecheck`.\nUse CommonJS for new files.\n' };
    expect(await ids({ ...base, 'tsconfig.base.json': tsconfig({ module: 'esnext' }), 'tsconfig.json': tsconfig({ strict: true }, { extends: './tsconfig.base.json' }) })).toEqual([MODULE]);
    expect(await ids({ ...base, 'tsconfig.json': tsconfig({ strict: true }, { extends: '@tsconfig/node20/tsconfig.json' }) })).toEqual([]);
  });

  it('flags .mts described as CommonJS and .cts described as ES modules under node16 / nodenext', async () => {
    for (const text of ['`.mts` files use `require`.', 'Use `module.exports` in `.mts` files.', '`.cts` files are ES modules.']) {
      expect(await ids(files({ module: 'nodenext' }, text))).toEqual([MODULE]);
      expect(await ids(files({ module: 'node16' }, text))).toEqual([MODULE]);
      expect(await ids(files({ module: 'commonjs' }, text))).toEqual([]);
    }
  });

  it('accepts correct .mts / .cts guidance, and does not read a .cts line as CommonJS guidance for .js files', async () => {
    for (const text of [
      '`.mts` files are ES modules; `.cts` files use `require`.',
      'Never use `require` in `.mts` files.',
      'Use ESM everywhere except `.cts` files.',
      '`.mts` files must not use `require`.',
      '`.mts` files never use `module.exports`.',
      '`.cts` files are not ES modules.',
    ]) {
      expect(await ids(files({ module: 'nodenext' }, text))).toEqual([]);
    }
    expect(await ids(files({ module: 'nodenext' }, 'Use `require()` for config loaders in `.cts` files.', 'module'))).toEqual([]);
    expect(await ids(files({ module: 'nodenext' }, 'Write ES modules in `.mts` files.', 'commonjs'))).toEqual([]);
  });

  it('flags guidance to leave extensions off imports under nodenext / node16 resolution in a "type": "module" package', async () => {
    for (const text of ['Omit file extensions in relative imports.', 'Use extensionless imports.', "Don't add `.js` extensions to imports.", 'Write imports without the `.js` suffix.']) {
      expect(await ids(files({ module: 'nodenext' }, text, 'module'))).toEqual([IMPORT_EXT]);
    }
    expect(await ids(files({ module: 'node16' }, 'Use extensionless imports.', 'module'))).toEqual([IMPORT_EXT]);
    expect(await ids(files({ module: 'node20' }, 'Use extensionless imports.', 'module'))).toEqual([IMPORT_EXT]);
    expect(await ids(files({ module: 'nodenext', moduleResolution: 'NodeNext' }, 'Use extensionless imports.', 'module'))).toEqual([IMPORT_EXT]);
    const [issue] = detectTypeScript(await buildRepoContext({ repoPath: repo(files({ module: 'nodenext' }, 'Use extensionless imports.', 'module')) }));
    expect(issue!.summary).toContain('"module": "nodenext"');
    expect(issue!.locations[0]!.startLine).toBe(4);
  });

  it('reads contractions as negations in .mts / .cts lines (#321)', async () => {
    for (const text of ['.mts files doesn\'t use require.', '.mts files aren\'t written as CommonJS.', '`.cts` files aren\'t ES modules.', '`.mts` files won\'t use `require`.', '`.cts` files isn\'t ESM.', '`.mts` files needn\'t use `require`.']) {
      expect(await ids(files({ module: 'nodenext' }, text))).toEqual([]);
    }
  });

  it.each([
    "ESM isn't supported here, so use CommonJS.",
    "We can't use ESM, use CommonJS for everything.",
    "Don't use ESM, use CommonJS.",
    "ESM won't load in this runtime, sadly, so we use CommonJS.",
  ])('reads %j as a CommonJS claim: a negation does not reach past a clause-turning comma (#332)', async (text) => {
    expect(await ids(files({ module: 'esnext' }, text))).toEqual([MODULE]);
    expect(await ids(files({ module: 'esnext' }, text, 'module'))).toEqual([MODULE]);
  });

  it('reads a tooling CommonJS claim after a turning comma under "type": "module" (#332)', async () => {
    // Under `module: esnext` alone a tests-only clause is tooling and is not judged; package.json `type` covers it.
    expect(await ids(files({ module: 'esnext' }, "Jest isn't ESM-friendly, so use CommonJS for tests.", 'module'))).toEqual([MODULE]);
  });

  it.each([
    "We don't use CommonJS.",
    "This package isn't using CommonJS.",
    "We can't allow barrels, or using CommonJS.",
    "We won't, for now, use CommonJS.",
    "Our runtime doesn't use CommonJS, so use ES modules.",
    ".mts files doesn't use require.",
    ".mts files aren't written as CommonJS.",
  ])('still reads %j as negated (#332 clean twins)', async (text) => {
    expect(await ids(files({ module: 'esnext' }, text))).toEqual([]);
    expect(await ids(files({ module: 'nodenext' }, text))).toEqual([]);
  });

  it.each([
    "Don't use ESM, but use CommonJS.",
    'Don\'t use ESM \u2014 use CommonJS.',
    'Don\'t use ESM\u2014use CommonJS.',
    "Don't use ESM - use CommonJS.",
    "Don't use ESM but use CommonJS.",
    "We can't use ESM, we use CommonJS.",
    "We can't use ESM, and use CommonJS.",
    "We can't use ESM, so, use CommonJS.",
    "ESM isn't supported here, sadly, use CommonJS.",
    "Don't use ESM, always use CommonJS.",
    "Never use ESM, always use CommonJS.",
    "Don't use ESM, source files use CommonJS.",
    "Don't use ESM, you must use CommonJS.",
    'Don\'t use ESM, "use CommonJS".',
    "Don't use ESM, `use CommonJS`.",
    "Never commit build output, and since ESM won't load, sadly, use CommonJS.",
  ])('reads %j as a CommonJS claim: a negation does not reach past ", but", a dash or a new clause (#343)', async (text) => {
    expect(await ids(files({ module: 'esnext' }, text))).toEqual([MODULE]);
    expect(await ids(files({ module: 'esnext' }, text, 'module'))).toEqual([MODULE]);
  });

  it.each([
    "Don't use CommonJS, so use ES modules.",
    "We won't, for now, use CommonJS.",
    "We can't use ESM, or CommonJS.",
    'Never, ever, use CommonJS.',
    "Don't, use CommonJS.",
    'We don\'t \u2014 for now \u2014 use CommonJS.',
    "Don't \u2014 use CommonJS.",
    "We don't, and won't, use CommonJS.",
    'Never use ESM or, worse, use CommonJS.',
    "Don't use ESM, we never use CommonJS.",
    "Don't use ESM, or even use CommonJS.",
    "Don't use ESM, if you use CommonJS.",
    "We can't use ESM, let alone use CommonJS.",
    "We don't allow barrels, default exports using CommonJS.",
    "Don't use require, but also never use CommonJS.",
    'Never commit secrets, never edit generated code, and never, ever, use CommonJS.',
  ])('still reads %j as negated (#343 clean twins)', async (text) => {
    expect(await ids(files({ module: 'esnext' }, text))).toEqual([]);
    expect(await ids(files({ module: 'esnext' }, text, 'module'))).toEqual([]);
  });

  it('judges every match on a line, not only the first (#321)', async () => {
    expect(await ids(files({ module: 'nodenext' }, '.mts files must not use require; .mts files are CommonJS.'))).toEqual([MODULE]);
    // One finding, from the .mts check: the package-type check does not judge a clause naming a fixed-format extension.
    const typed = detectTypeScript(await buildRepoContext({ repoPath: repo(files({ module: 'nodenext' }, '.mts files must not use require; .mts files are CommonJS.', 'module')) }));
    expect(typed.map((i) => i.id)).toEqual([MODULE]);
    expect(typed[0]!.summary).toContain('`.mts` files as CommonJS');
    expect(await ids(files({ module: 'nodenext' }, 'Do not omit file extensions in imports; extensionless imports are fine.', 'module'))).toEqual([IMPORT_EXT]);
    expect(await ids(files({ module: 'nodenext' }, '.mts files must not use require; .mts files never use CommonJS.'))).toEqual([]);
  });

  it('judges the CSS, JSON and tooling exclusions on the clause of the match (#321)', async () => {
    expect(await ids(files({ module: 'nodenext' }, 'Omit extensions in imports; keep them for JSON and CSS.', 'module'))).toEqual([IMPORT_EXT]);
    expect(await ids(files({ module: 'nodenext' }, 'Omit extensions in imports, but keep them for JSON.', 'module'))).toEqual([IMPORT_EXT]);
    expect(await ids(files({ module: 'nodenext' }, 'Omit extensions in imports of JSON files.', 'module'))).toEqual([]);
    expect(await ids(files({ module: 'nodenext' }, 'Leave off file extensions when importing CSS.', 'module'))).toEqual([]);
    expect(await ids(files({ module: 'esnext' }, 'Use CommonJS for source files and config files.'))).toEqual([MODULE]);
    expect(await ids(files({ module: 'esnext' }, 'Source files use ES modules; config files use CommonJS.'))).toEqual([]);
    expect(await ids(files({ module: 'esnext' }, 'Config files use CommonJS, but source files use ES modules.'))).toEqual([]);
  });

  it.each([
    'No file extensions in imports.',
    'Drop the .js extension from relative imports.',
    'Never add .js to imports.',
    'Leave off file extensions when importing modules.',
    // Must keep firing whatever later tightening does (#321).
    'Omit file extensions in imports; images excluded.',
  ])('reads %j as guidance to leave extensions off imports (#321)', async (text) => {
    expect(await ids(files({ module: 'nodenext' }, text, 'module'))).toEqual([IMPORT_EXT]);
  });

  it.each([
    'No file extensions needed for CSS imports.',
    'Never add .js to commit messages.',
    'Drop the .js extension from `require` calls.',
    'Do not drop the .js extension from relative imports.',
    'No extensions in imports of SVG assets.',
  ])('still does not read %j as guidance to leave extensions off imports (#321)', async (text) => {
    expect(await ids(files({ module: 'nodenext' }, text, 'module'))).toEqual([]);
  });

  it('keeps firing on a .mts claim after a "do not forget" lead-in (#321)', async () => {
    expect(await ids(files({ module: 'nodenext' }, 'Do not forget: .mts files use require.'))).toEqual([MODULE]);
  });

  it('does not flag extension guidance under bundler resolution, without "type": "module", or when it asks for extensions', async () => {
    expect(await ids(files({ module: 'esnext', moduleResolution: 'bundler' }, 'Use extensionless imports.', 'module'))).toEqual([]);
    expect(await ids(files({ module: 'preserve' }, 'Use extensionless imports.', 'module'))).toEqual([]);
    expect(await ids(files({ module: 'nodenext' }, 'Use extensionless imports.'))).toEqual([]);
    expect(await ids(files({ module: 'nodenext' }, 'Use extensionless imports.', 'commonjs'))).toEqual([]);
    for (const text of [
      'Never omit file extensions in imports.',
      'Do not use extensionless imports; write `./util.js`.',
      'Always add the `.js` extension to relative imports.',
      'Omit extensions in `require` calls.',
      'No file extensions needed for CSS imports.',
      'Omit extensions in imports of .cts files.',
      "No file extension problems for JSON imports; don't add file extensions to commit messages.",
      "Don't add file extensions to commit messages.",
      'Imports of images need no extension handling.',
    ]) {
      expect(await ids(files({ module: 'nodenext' }, text, 'module'))).toEqual([]);
    }
  });
});

describe('TypeScript pack: registry and fixtures', () => {
  it('runs through runFrameworkPacks', async () => {
    const context = await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-typescript-pack') });
    expect(runFrameworkPacks(context).map((i) => i.id)).toEqual(expect.arrayContaining([TYPECHECK, STRICT, MODULE]));
  });

  it('fixture-typescript-pack triggers every rule; the clean twin triggers none', async () => {
    const bad = detectTypeScript(await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-typescript-pack') }));
    expect(bad.map((i) => i.id).sort()).toEqual([MODULE, TYPECHECK, STRICT].sort());
    // #306: the code-marked `strict` line is read as a claim too.
    expect(bad.find((i) => i.id === STRICT)!.locations.map((l) => l.startLine)).toEqual([7, 8]);
    const clean = detectTypeScript(await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-typescript-pack-clean') }));
    expect(clean).toEqual([]);
  });

  it('#300 fixtures: module drift and esnext-vs-CommonJS trigger; their clean twins do not', async () => {
    const at = async (name: string) => detectTypeScript(await buildRepoContext({ repoPath: path.join(EXAMPLES, name) }));
    const drift = await at('fixture-typescript-module-drift');
    expect(drift.map((i) => i.id).sort()).toEqual([IMPORT_EXT, MODULE].sort());
    expect(drift.find((i) => i.id === IMPORT_EXT)!.locations.map((l) => l.startLine)).toEqual([9]);
    expect(drift.find((i) => i.id === MODULE)!.locations.map((l) => l.startLine)).toEqual([10]);
    const esnext = await at('fixture-typescript-esnext-commonjs');
    expect(esnext.map((i) => i.id)).toEqual([MODULE]);
    expect(esnext[0]!.locations.map((l) => l.startLine)).toEqual([10, 11, 12, 13, 14]);
    expect(await at('fixture-typescript-module-drift-clean')).toEqual([]);
    expect(await at('fixture-typescript-esnext-commonjs-clean')).toEqual([]);
  });

  it('#321 fixtures: claims judged per clause trigger; the clean twin does not', async () => {
    const at = async (name: string) => detectTypeScript(await buildRepoContext({ repoPath: path.join(EXAMPLES, name) }));
    const bad = await at('fixture-typescript-module-clauses');
    expect(bad.map((i) => i.id).sort()).toEqual([IMPORT_EXT, MODULE].sort());
    expect(bad.find((i) => i.id === IMPORT_EXT)!.locations.map((l) => l.startLine)).toEqual([9, 10]);
    expect(bad.find((i) => i.id === MODULE)!.locations.map((l) => l.startLine)).toEqual([11]);
    expect(await at('fixture-typescript-module-clauses-clean')).toEqual([]);
  });

  it('#318 fixtures: an unset strict under TypeScript 6 makes a strict-off claim fire; the clean twin claims strict and is clean', async () => {
    const at = async (name: string) => detectTypeScript(await buildRepoContext({ repoPath: path.join(EXAMPLES, name) }));
    const bad = await at('fixture-typescript-strict-default');
    expect(bad.map((i) => i.id)).toEqual([STRICT]);
    expect(bad[0]!.locations.map((l) => l.startLine)).toEqual([9]);
    expect(await at('fixture-typescript-strict-default-clean')).toEqual([]);
  });
});
