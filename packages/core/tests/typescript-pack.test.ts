import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectTypeScript } from '../src/frameworks/typescript.js';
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

  it.each(['`strict` is off for now.', 'tsconfig.json: strict is false.', 'tsconfig.json does not have strict enabled.', 'tsconfig sets strict to false.', 'tsconfig strict: off.'])(
    'reads %j as a strict-off claim when tsconfig enables strict (#306)',
    async (line) => {
      expect(await ids({ 'package.json': pkg(), 'tsconfig.json': tsconfig({ strict: true }), 'CLAUDE.md': md(`Run \`pnpm typecheck\`.\n${line}`) })).toEqual([STRICT]);
    },
  );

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
});
