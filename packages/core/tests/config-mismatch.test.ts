import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectConfigMismatch } from '../src/config-mismatch.js';
import { buildRepoContext } from '../src/repo-context.js';
import { findRule } from '../src/rule-registry.js';
import { UNSCORED_TAG } from '../src/health-score.js';
import type { PromptCiIssue } from '../src/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(__dirname, '../../../examples');

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-config-mismatch-'));
  cleanups.push(root);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  return root;
}
async function scan(files: Record<string, string>): Promise<PromptCiIssue[]> {
  return detectConfigMismatch(await buildRepoContext({ repoPath: repo(files) }));
}
/** The setting of each finding (`indent`, `dev-port`, ...), sorted. */
async function settings(files: Record<string, string>): Promise<string[]> {
  return (await scan(files)).map((i) => /^config-mismatch-(.+)-[0-9a-f]{12}$/.exec(i.id)![1]!).sort();
}

const pkg = (extra: Record<string, unknown> = {}) => JSON.stringify({ name: 'app', private: true, scripts: { test: 'vitest' }, ...extra }, null, 2);
const json = (v: unknown) => JSON.stringify(v, null, 2);
const doc = (...lines: string[]) => `# Project\n\n## Conventions\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`;

describe('config-mismatch: finding shape', () => {
  it('reports a hashed, registered, unscored conflict hint quoting both sides', async () => {
    const [issue, ...rest] = await scan({
      'package.json': pkg(),
      '.prettierrc': json({ tabWidth: 2 }),
      'AGENTS.md': doc('Use 4-space indentation.'),
    });
    expect(rest).toEqual([]);
    expect(issue).toMatchObject({ severity: 'warning', category: 'conflict', tags: [UNSCORED_TAG] });
    expect(issue!.id).toMatch(/^config-mismatch-indent-[0-9a-f]{12}$/);
    expect(findRule(issue!.id)?.id).toBe('config-mismatch-indent');
    expect(issue!.summary).toContain('may not match');
    expect(issue!.evidence).toEqual(['AGENTS.md:5: - Use 4-space indentation.', '.prettierrc:2: "tabWidth": 2']);
    expect(issue!.locations).toEqual([expect.objectContaining({ startLine: 5 })]);
    expect(issue!.fingerprintKey).toBeTruthy();
  });

  it('reports one finding per setting per file, with every statement as evidence', async () => {
    const issues = await scan({
      'package.json': pkg(),
      '.prettierrc': json({ tabWidth: 2 }),
      'AGENTS.md': doc('Use 4-space indentation.', 'We indent with four spaces.'),
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]!.evidence.filter((e) => e.startsWith('AGENTS.md'))).toHaveLength(2);
  });

  it('keeps the id stable when lines move', async () => {
    const a = await scan({ 'package.json': pkg(), '.prettierrc': json({ tabWidth: 2 }), 'AGENTS.md': doc('Use 4-space indentation.') });
    const b = await scan({ 'package.json': pkg(), '.prettierrc': json({ tabWidth: 2 }), 'AGENTS.md': `# Intro\n\nHello.\n\n${doc('Use 4-space indentation.')}` });
    expect(a[0]!.id).toBe(b[0]!.id);
    expect(a[0]!.fingerprintKey).toBe(b[0]!.fingerprintKey);
  });
});

describe('config-mismatch: indent', () => {
  it.each([
    ['Prettier tabWidth', { '.prettierrc': json({ tabWidth: 2 }) }],
    ['EditorConfig indent_size', { '.editorconfig': 'root = true\n\n[*]\nindent_style = space\nindent_size = 2\n' }],
    ['a YAML .prettierrc', { '.prettierrc': 'tabWidth: 2\nsemi: true\n' }],
    ['a prettier.config.js object literal', { 'prettier.config.js': 'module.exports = {\n  tabWidth: 2,\n};\n' }],
    ['the package.json prettier key', { 'package.json': pkg({ prettier: { tabWidth: 2 } }) }],
  ])('flags 4-space indentation against %s', async (_label, configs) => {
    expect(await settings({ 'package.json': pkg(), ...configs, 'CLAUDE.md': doc('Use 4-space indentation.') })).toEqual(['indent']);
  });

  it('flags tabs against a config that indents with spaces', async () => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ useTabs: false }), 'CLAUDE.md': doc('Indent with tabs.') })).toEqual(['indent']);
  });

  it('flags "Indent code with 4 spaces." against tabWidth', async () => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ tabWidth: 2 }), 'CLAUDE.md': doc('Indent code with 4 spaces.') })).toEqual(['indent']);
  });

  it('flags spaces-not-tabs against useTabs: true', async () => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ useTabs: true }), 'CLAUDE.md': doc('Indent with spaces, not tabs.') })).toEqual(['indent']);
  });

  it.each([
    ['the values agree', { '.prettierrc': json({ tabWidth: 4 }) }, 'Use 4-space indentation.'],
    ['no config sets it (defaults are not read)', {}, 'Use 4-space indentation.'],
    ['Prettier and EditorConfig disagree', { '.prettierrc': json({ tabWidth: 2 }), '.editorconfig': '[*]\nindent_size = 4\n' }, 'Use 4-space indentation.'],
    ['an override sets it per glob', { '.prettierrc': json({ tabWidth: 2, overrides: [{ files: '*.ts', options: { tabWidth: 4 } }] }) }, 'Use 4-space indentation.'],
    ['the config is computed', { 'prettier.config.js': 'const base = require("./base");\nmodule.exports = { ...base, tabWidth: 2 };\n' }, 'Use 4-space indentation.'],
    ['the config comes from a package', { '.prettierrc': '"@acme/prettier-config"\n' }, 'Use 4-space indentation.'],
    ['an EditorConfig section with a path sets it', { '.editorconfig': '[*]\nindent_size = 2\n\n[src/legacy/**]\nindent_size = 4\n' }, 'Use 4-space indentation.'],
    ['the rule is about Python', { '.prettierrc': json({ tabWidth: 2 }) }, 'Use 4-space indentation in Python files.'],
    ['the rule is about JSON', { '.prettierrc': json({ tabWidth: 2 }) }, 'Use 4-space indentation in JSON files.'],
    ['the rule names another formatter', { '.prettierrc': json({ tabWidth: 2 }) }, 'Biome enforces 4-space indentation.'],
    ['the rule is hedged', { '.prettierrc': json({ tabWidth: 2 }) }, 'You may use 4-space indentation.'],
    ['the rule is history', { '.prettierrc': json({ tabWidth: 2 }) }, 'We used to use 4-space indentation.'],
    ['the rule is conditional', { '.prettierrc': json({ tabWidth: 2 }) }, 'If you touch old files, use 4-space indentation.'],
    ['the number is only in code', { '.prettierrc': json({ tabWidth: 2 }) }, 'Indentation is set by `indent: 4 spaces` in the generator.'],
    ['Biome formats the repository', { '.prettierrc': json({ tabWidth: 2 }), 'biome.json': json({ formatter: { indentWidth: 4 } }) }, 'Use 4-space indentation.'],
    ['the verb does something else with tabs', { '.prettierrc': json({ useTabs: true }) }, 'Never convert tabs in indentation.'],
    ['the rule is about continuation lines', { '.prettierrc': json({ tabWidth: 2 }) }, 'Indent continuation lines with 4 spaces.'],
    ['the rule is about nested bullets', { '.prettierrc': json({ tabWidth: 2 }) }, 'Use 4-space indentation for nested bullets.'],
    ['a ruled-out object is qualified', { '.prettierrc': json({ useTabs: true }) }, "Don't use tabs inside string literals in indentation helpers."],
    ['the rule says when to act', { '.prettierrc': json({ tabWidth: 2 }) }, 'Before you commit, use 4-space indentation.'],
    ['a gate is said to fail on tabs', { '.prettierrc': json({ useTabs: false }) }, 'Lint fails if you use tabs for indentation.'],
    ['ESLint sets the indent rule', { '.prettierrc': json({ tabWidth: 2 }), '.eslintrc.json': json({ rules: { indent: ['error', 4] } }) }, 'Use 4-space indentation.'],
  ])('is quiet when %s', async (_label, configs, rule) => {
    expect(await settings({ 'package.json': pkg(), ...configs, 'CLAUDE.md': doc(rule) })).toEqual([]);
  });

  it('is quiet for an unscoped rule in a repository with another language', async () => {
    expect(await settings({ 'package.json': pkg(), 'pyproject.toml': '[project]\nname = "x"\n', '.prettierrc': json({ tabWidth: 2 }), 'CLAUDE.md': doc('Use 4-space indentation.') })).toEqual([]);
  });

  it('still flags a rule that names TypeScript in a mixed repository', async () => {
    expect(await settings({ 'package.json': pkg(), 'pyproject.toml': '[project]\nname = "x"\n', '.prettierrc': json({ tabWidth: 2 }), 'CLAUDE.md': doc('Use 4-space indentation in TypeScript.') })).toEqual(['indent']);
  });

  it('holds a nested instruction file against the configs of its own directory', async () => {
    const files = {
      'package.json': pkg(),
      '.prettierrc': json({ tabWidth: 2 }),
      'packages/legacy/package.json': pkg({ name: 'legacy' }),
      'packages/legacy/.prettierrc': json({ tabWidth: 4 }),
      'packages/legacy/AGENTS.md': doc('Use 4-space indentation.'),
    };
    expect(await settings(files)).toEqual([]);
    // The root file speaks for the whole tree, and the nested config disagrees with the root one.
    expect(await settings({ ...files, 'AGENTS.md': doc('Use 2-space indentation.') })).toEqual([]);
  });

  it('is quiet in an example section', async () => {
    const text = '# Project\n\n## Bad examples\n\n- Use 4-space indentation.\n';
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ tabWidth: 2 }), 'CLAUDE.md': text })).toEqual([]);
  });
});

describe('config-mismatch: quotes', () => {
  it('flags double quotes against singleQuote: true', async () => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ singleQuote: true }), 'CLAUDE.md': doc('Use double quotes for strings.') })).toEqual(['quotes']);
  });

  it('flags single quotes against singleQuote: false', async () => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ singleQuote: false }), 'CLAUDE.md': doc('Prefer single quotes over double quotes.') })).toEqual(['quotes']);
  });

  it.each([
    ['Prettier handles it (issue #610)', 'Prettier handles formatting; do not adjust quotes by hand.'],
    ['the rule is about JSON (issue #610)', 'Use double quotes in JSON files.'],
    ['the rule is about JSX attributes', 'Use double quotes for JSX attributes.'],
    ['the rule is about shell arguments', 'Wrap shell arguments in double quotes.'],
    ['the values agree', 'Use single quotes.'],
    ['both kinds appear without a contrast', 'Single quotes and double quotes are both fine.'],
  ])('is quiet when %s', async (_label, rule) => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ singleQuote: true }), 'CLAUDE.md': doc(rule) })).toEqual([]);
  });

  it('flags a ruled-out style: "don\'t use double quotes" against singleQuote: false', async () => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ singleQuote: false }), 'CLAUDE.md': doc("Don't use double quotes.") })).toEqual(['quotes']);
  });

  it.each([
    ['the verb does something else with the quotes', 'Never escape double quotes.'],
    ['a ruled-out object is qualified', "Don't use double quotes inside template literals."],
  ])('is quiet when %s', async (_label, rule) => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ singleQuote: false }), 'CLAUDE.md': doc(rule) })).toEqual([]);
  });

  it('is quiet when singleQuote is not set (the default is not read)', async () => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ semi: true }), 'CLAUDE.md': doc('Use double quotes for strings.') })).toEqual([]);
  });

  it('is quiet when ESLint sets the quotes rule', async () => {
    const files = { 'package.json': pkg(), '.prettierrc': json({ singleQuote: true }), 'eslint.config.js': 'export default [{ rules: { quotes: ["error", "double"] } }];\n', 'CLAUDE.md': doc('Use double quotes for strings.') };
    expect(await settings(files)).toEqual([]);
  });
});

describe('config-mismatch: semicolons', () => {
  it('flags semicolons against semi: false', async () => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ semi: false }), 'CLAUDE.md': doc('Always use semicolons.') })).toEqual(['semicolons']);
  });

  it('flags no semicolons against semi: true', async () => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ semi: true }), 'CLAUDE.md': doc('Omit semicolons.') })).toEqual(['semicolons']);
  });

  it.each([
    ["Don't forget semicolons."],
    ['Never omit semicolons.'],
  ])('reads "%s" as neither stating nor ruling out semicolons when it cannot tell', async (rule) => {
    // "Don't forget" is read as "remember": semicolons on, against semi: false. "Never omit" is a
    // double negative this does not resolve, so it says nothing.
    const got = await settings({ 'package.json': pkg(), '.prettierrc': json({ semi: false }), 'CLAUDE.md': doc(rule) });
    expect(got).toEqual(rule.startsWith("Don't") ? ['semicolons'] : []);
  });

  it.each([
    ['the values agree', 'Omit semicolons.'],
    ['the rule is about prose', 'Avoid semicolons in commit messages.'],
    ['the rule is about CSS', 'Always use semicolons in CSS.'],
    ['the rule is hedged', 'Semicolons can be omitted.'],
    ['the object is qualified', 'Add missing semicolons where needed.'],
  ])('is quiet when %s', async (_label, rule) => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ semi: false }), 'CLAUDE.md': doc(rule) })).toEqual([]);
  });

  it.each([
    ['a double negative', 'Never omit semicolons.'],
    ['a qualified object', 'Remove unnecessary semicolons.'],
    ['"leave as they are"', 'Leave semicolons as they are.'],
  ])('is quiet against semi: true for %s', async (_label, rule) => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ semi: true }), 'CLAUDE.md': doc(rule) })).toEqual([]);
  });
});

describe('config-mismatch: dev-port', () => {
  it('flags a dev-server port the dev script does not use (issue #610)', async () => {
    const issues = await scan({ 'package.json': pkg({ scripts: { dev: 'vite --port 3000' } }), 'CLAUDE.md': doc('The dev server runs on port 4000.') });
    expect(issues.map((i) => i.id.replace(/-[0-9a-f]{12}$/, ''))).toEqual(['config-mismatch-dev-port']);
    expect(issues[0]!.evidence.some((e) => e.startsWith('package.json:') && e.includes('vite --port 3000'))).toBe(true);
  });

  it('flags the dev script on next dev -p', async () => {
    expect(await settings({ 'package.json': pkg({ scripts: { dev: 'next dev -p 3001' } }), 'CLAUDE.md': doc('Run `pnpm dev` and open http://localhost:3000.') })).toEqual(['dev-port']);
  });

  it.each([
    ['the port belongs to another service (issue #610)', { dev: 'vite --port 3000' }, 'Postgres runs on port 5432.'],
    ['the API is meant', { dev: 'vite --port 3000' }, 'The API dev server listens on port 8000.'],
    ['the ports agree', { dev: 'vite --port 3000' }, 'The dev server runs on port 3000.'],
    ['the script sets no port', { dev: 'vite' }, 'The dev server runs on port 4000.'],
    ['the script starts several processes', { dev: 'concurrently "vite --port 3000" "node api.js"' }, 'The dev server runs on port 4000.'],
    ['the script sets PORT', { dev: 'PORT=3000 next dev -p 3000' }, 'The dev server runs on port 4000.'],
    ['the script is not vite or next', { dev: 'webpack serve --port 3000' }, 'The dev server runs on port 4000.'],
    ['two ports are named', { dev: 'vite --port 3000' }, 'The dev server runs on port 4000 and proxies to port 3000.'],
    ['Storybook is meant', { dev: 'vite --port 3000' }, 'The Storybook dev server runs on port 6006.'],
    ['the sentence passes its own port flag', { dev: 'vite --port 3000' }, 'Run `pnpm dev --port 4000` to start the dev server on port 4000.'],
    ['the sentence sets PORT', { dev: 'next dev -p 3000' }, 'Run `PORT=4000 pnpm dev`; the dev server runs on port 4000.'],
    ['the script is vite preview', { dev: 'vite preview --port 3000' }, 'The dev server runs on port 4000.'],
  ])('is quiet when %s', async (_label, scripts, rule) => {
    expect(await settings({ 'package.json': pkg({ scripts }), 'CLAUDE.md': doc(rule) })).toEqual([]);
  });

  it('is quiet when vite.config also sets a port', async () => {
    const files = { 'package.json': pkg({ scripts: { dev: 'vite --port 3000' } }), 'vite.config.ts': 'export default { server: { port: 4000 } };\n', 'CLAUDE.md': doc('The dev server runs on port 4000.') };
    expect(await settings(files)).toEqual([]);
  });
});

describe('config-mismatch: coverage', () => {
  it('flags a line-coverage gate against Jest coverageThreshold (issue #610)', async () => {
    const files = { 'package.json': pkg({ jest: { coverageThreshold: { global: { lines: 80 } } } }), 'CLAUDE.md': doc('CI fails if line coverage drops below 95%.') };
    expect(await settings(files)).toEqual(['coverage']);
  });

  it('flags a gate against Vitest thresholds', async () => {
    const files = {
      'package.json': pkg(),
      'vitest.config.ts': 'import { defineConfig } from "vitest/config";\nexport default defineConfig({\n  test: { coverage: { thresholds: { lines: 80, branches: 70 } } },\n});\n',
      'CLAUDE.md': doc('Line coverage must be at least 90%.'),
    };
    expect(await settings(files)).toEqual(['coverage']);
  });

  it('flags a gate against coverage.py fail_under', async () => {
    const files = { 'pyproject.toml': '[project]\nname = "x"\n\n[tool.coverage.report]\nfail_under = 85\n', 'CLAUDE.md': doc('CI enforces 100% coverage.') };
    expect(await settings(files)).toEqual(['coverage']);
  });

  it.each([
    ['the rule is a goal for new code (issue #610)', 'Aim for 95% coverage on new code.'],
    ['the values agree', 'CI fails if line coverage drops below 80%.'],
    ['no gate word is used', 'We have 95% line coverage.'],
    ['another metric is named', 'Branch coverage must be at least 95%.'],
  ])('is quiet when %s', async (_label, rule) => {
    expect(await settings({ 'package.json': pkg({ jest: { coverageThreshold: { global: { lines: 80 } } } }), 'CLAUDE.md': doc(rule) })).toEqual([]);
  });

  it('is quiet when Jest sets thresholds per path too', async () => {
    const files = { 'package.json': pkg({ jest: { coverageThreshold: { global: { lines: 80 }, './src/core/': { lines: 95 } } } }), 'CLAUDE.md': doc('CI fails if line coverage drops below 95%.') };
    expect(await settings(files)).toEqual([]);
  });

  it.each([
    ['Codecov holds a gate', { 'codecov.yml': 'coverage:\n  status:\n    project:\n      default:\n        target: 95%\n' }, 'CI fails if line coverage drops below 95%.'],
    ['the gate is on the patch', {}, 'CI fails if patch line coverage drops below 95%.'],
  ])('is quiet when %s', async (_label, extra, rule) => {
    const files = { 'package.json': pkg({ jest: { coverageThreshold: { global: { lines: 80 } } } }), ...extra, 'CLAUDE.md': doc(rule) };
    expect(await settings(files)).toEqual([]);
  });

  it('is quiet when package.json configures nyc', async () => {
    const files = { 'package.json': pkg({ nyc: { 'check-coverage': true, lines: 95 }, jest: { coverageThreshold: { global: { lines: 80 } } } }), 'CLAUDE.md': doc('CI fails if line coverage drops below 95%.') };
    expect(await settings(files)).toEqual([]);
  });

  it('is quiet when a threshold is negative (a count, not a percentage)', async () => {
    const files = { 'package.json': pkg({ jest: { coverageThreshold: { global: { lines: -10 } } } }), 'CLAUDE.md': doc('CI fails if line coverage drops below 95%.') };
    expect(await settings(files)).toEqual([]);
  });

  it('is quiet when a workflow passes its own fail-under', async () => {
    const files = {
      'pyproject.toml': '[project]\nname = "x"\n\n[tool.coverage.report]\nfail_under = 85\n',
      '.github/workflows/ci.yml': 'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pytest --cov --cov-fail-under=100\n',
      'CLAUDE.md': doc('CI enforces 100% coverage.'),
    };
    expect(await settings(files)).toEqual([]);
  });
});

describe('config-mismatch: import-alias', () => {
  const ts = (paths: Record<string, string[]>) => json({ compilerOptions: { baseUrl: '.', paths } });

  it('flags an alias no config defines while tsconfig defines others (issue #610)', async () => {
    const issues = await scan({ 'package.json': pkg(), 'tsconfig.json': ts({ '@/*': ['src/*'] }), 'CLAUDE.md': doc('Import shared code through the `~/` alias.') });
    expect(issues.map((i) => i.id.replace(/-[0-9a-f]{12}$/, ''))).toEqual(['config-mismatch-import-alias']);
    expect(issues[0]!.summary).toContain('`@/*`');
  });

  it.each([
    ['the root tsconfig defines it', { 'tsconfig.json': ts({ '~/*': ['src/*'] }) }],
    ['a nested tsconfig defines it (issue #610)', { 'tsconfig.json': ts({ '@/*': ['src/*'] }), 'apps/web/tsconfig.json': ts({ '~/*': ['src/*'] }) }],
    ['a bundler config defines it (issue #610)', { 'tsconfig.json': ts({ '@/*': ['src/*'] }), 'vite.config.ts': 'export default { resolve: { alias: { "~": "/src" } } };\n' }],
    ['a bundler config defines it as a regular expression', { 'tsconfig.json': ts({ '@/*': ['src/*'] }), 'vite.config.ts': 'export default { resolve: { alias: [{ find: /^~\\//, replacement: "/src/" }] } };\n' }],
    ['package.json imports defines it (issue #610)', { 'tsconfig.json': ts({ '@/*': ['src/*'] }), 'package.json': pkg({ imports: { '#lib/*': './src/lib/*' } }) }],
    ['a framework brings its own aliases', { 'tsconfig.json': ts({ '@/*': ['src/*'] }), 'nuxt.config.ts': 'export default defineNuxtConfig({});\n' }],
    ['the tsconfig extends a package', { 'tsconfig.json': json({ extends: '@acme/tsconfig', compilerOptions: { paths: { '@/*': ['src/*'] } } }) }],
    ['the tsconfig sets no paths', { 'tsconfig.json': json({ compilerOptions: { strict: true } }) }],
  ])('is quiet when %s', async (_label, configs) => {
    const alias = 'imports' in (JSON.parse((configs as Record<string, string>)['package.json'] ?? '{}') as object) ? '#lib/' : '~/';
    expect(await settings({ 'package.json': pkg(), ...configs, 'CLAUDE.md': doc(`Import shared code through the \`${alias}\` alias.`) })).toEqual([]);
  });

  it.each([
    ['tsconfig paths has longer keys under it', { 'tsconfig.json': ts({ '~/components/*': ['src/components/*'], '@/*': ['src/*'] }) }],
    ['a Jest moduleNameMapper anchors it', { 'tsconfig.json': ts({ '@/*': ['src/*'] }), 'jest.config.js': "module.exports = { moduleNameMapper: { '^~/(.*)$': '<rootDir>/src/$1' } };\n" }],
  ])('is quiet when %s', async (_label, configs) => {
    expect(await settings({ 'package.json': pkg(), ...configs, 'CLAUDE.md': doc('Import shared code through the `~/` alias.') })).toEqual([]);
  });

  it('is quiet when the sentence does not call it an alias', async () => {
    const files = { 'package.json': pkg(), 'tsconfig.json': ts({ '@/*': ['src/*'] }), 'CLAUDE.md': doc('Packages are imported from `@acme/` scope.') };
    expect(await settings(files)).toEqual([]);
  });

  it('is quiet for an npm scope the repository depends on', async () => {
    const files = { 'package.json': pkg({ dependencies: { '@acme/ui': '1.0.0' } }), 'tsconfig.json': ts({ '@/*': ['src/*'] }), 'CLAUDE.md': doc('Import components through the `@acme/` alias.') };
    expect(await settings(files)).toEqual([]);
  });

  it('is quiet for a do-not rule', async () => {
    expect(await settings({ 'package.json': pkg(), 'tsconfig.json': ts({ '@/*': ['src/*'] }), 'CLAUDE.md': doc('Do not import through the `~/` alias.') })).toEqual([]);
  });
});

describe('config-mismatch: fixtures', () => {
  it('flags every setting in examples/fixture-config-mismatch', async () => {
    const issues = detectConfigMismatch(await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-config-mismatch') }));
    expect(issues.map((i) => /^config-mismatch-(.+)-[0-9a-f]{12}$/.exec(i.id)![1]).sort()).toEqual(
      ['coverage', 'dev-port', 'import-alias', 'indent', 'quotes', 'semicolons'],
    );
  });

  it('is quiet on the should-NOT cases in examples/fixture-config-mismatch-clean', async () => {
    expect(detectConfigMismatch(await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-config-mismatch-clean') }))).toEqual([]);
  });
});

// Cases from the independent review of #610: each was wrong before the second pass.
describe('config-mismatch: review cases (#610)', () => {
  const style = { 'package.json': pkg(), '.prettierrc': json({ tabWidth: 2, singleQuote: true, semi: false }) };

  it.each([
    'Always end statements with semicolons.',
    'Terminate every statement with a semicolon.',
    'Every statement must end with a semicolon.',
    'We use semicolons.',
  ])('reports "%s" against semi: false', async (rule) => {
    expect(await settings({ ...style, 'AGENTS.md': doc(rule) })).toEqual(['semicolons']);
  });

  it.each([
    'Use 4-space indentation in `*.py` files.',
    '`.github/workflows/*.yml` use 4-space indentation.',
    '`pyproject.toml` uses 4-space indentation.',
    '`package.json` is indented with 4 spaces by npm.',
    'Makefiles use tabs for indentation.',
    'Dockerfiles use 4-space indentation.',
    'Workflows use 4-space indentation.',
    'Generated files under `src/gen/` use 4-space indentation.',
    'Use double quotes in locale `.json` and `.po` files.',
    'Use backticks, not double quotes, for strings with interpolation.',
    'Use template literals instead of double quotes.',
    'Use double quotes in JSX.',
  ])('is quiet on "%s"', async (rule) => {
    expect(await settings({ ...style, 'AGENTS.md': doc(rule) })).toEqual([]);
  });

  it.each([
    ['a parent bullet', '# P\n\n## Style\n\n- Python\n  - Use 4-space indentation.\n  - Use double quotes.\n'],
    ['a bold line', '# P\n\n## Style\n\n**Python**\n\n- Use 4-space indentation.\n- Use double quotes.\n'],
    ['a "Python:" line above the list', '# P\n\n## Style\n\nPython:\n\n- Use 4-space indentation.\n- Use double quotes.\n'],
    ['a generated-code heading', '# P\n\n## Generated code\n\n- Use 4-space indentation.\n'],
    ['a vendored-code heading', '# P\n\n## Vendored code\n\n- Use 4-space indentation.\n'],
  ])('is quiet when %s names another language or code', async (_label, md) => {
    expect(await settings({ ...style, 'AGENTS.md': md })).toEqual([]);
  });

  it.each([
    ['Python sources', { 'app/main.py': 'print(1)\n' }],
    ['C# sources', { 'src/Program.cs': 'class P {}\n' }],
    ['a Python manifest', { 'pyproject.toml': '[project]\nname = "x"\n' }],
  ])('is quiet on an unscoped style rule in a repository with %s', async (_label, extra) => {
    expect(await settings({ ...style, ...extra, 'AGENTS.md': doc('Use 4-space indentation.', 'Use double quotes.') })).toEqual([]);
  });

  it('holds an unscoped style rule in a repository of JS and TS sources', async () => {
    expect(await settings({ ...style, 'src/a.ts': 'export {};\n', 'src/b.js': '', 'AGENTS.md': doc('Use 4-space indentation.') })).toEqual(['indent']);
  });

  const jestGate = { 'package.json': pkg({ jest: { coverageThreshold: { global: { lines: 80 } } } }) };
  it.each([
    'Type coverage must be at least 90%.',
    'API documentation coverage must be at least 90%.',
    'E2E coverage of critical flows must be at least 90%.',
    'Every file needs at least 90% coverage.',
    '`src/billing/` must keep 100% coverage.',
    'The `web` package must keep at least 90% coverage.',
    'Python coverage must be at least 90%.',
    'CI must pass; the last coverage report showed 85%.',
  ])('is quiet on "%s"', async (rule) => {
    expect(await settings({ ...jestGate, 'AGENTS.md': doc(rule) })).toEqual([]);
  });

  it.each([
    'Coverage must be at least 90%.',
    'Line coverage must be at least 90%.',
    'CI fails if test coverage drops below 90%.',
    'Keep line coverage above 90%; the gate fails below it.',
    'Keep line coverage at or above 90%; CI fails below that.',
  ])('reports "%s" against a line gate of 80%%', async (rule) => {
    expect(await settings({ ...jestGate, 'AGENTS.md': doc(rule) })).toEqual(['coverage']);
  });

  const devPkg = { 'package.json': json({ name: 'app', scripts: { dev: 'vite --port 3000' } }) };
  it.each([
    'Run `pnpm dev` and the Supabase studio is at http://localhost:54323.',
    'The `api` dev server listens on port 4000.',
    'Requests to `/api` are proxied by the dev server to port 4000.',
  ])('is quiet on "%s"', async (rule) => {
    expect(await settings({ ...devPkg, 'AGENTS.md': doc(rule) })).toEqual([]);
  });

  it('is quiet when a nested instruction file has no package of its own', async () => {
    expect(await settings({ ...devPkg, 'apps/web/AGENTS.md': doc('The dev server runs on port 4000.') })).toEqual([]);
  });

  it('quotes the live config line, not a commented-out one', async () => {
    const [issue] = await scan({ 'package.json': pkg(), '.prettierrc': '{\n  // was "tabWidth": 8\n  "tabWidth": 2\n}\n', 'AGENTS.md': doc('Use 4-space indentation.') });
    expect(issue!.evidence).toContain('.prettierrc:3: "tabWidth": 2');
  });

  it('quotes the live line of a YAML config, not a commented-out one', async () => {
    const [issue] = await scan({ 'package.json': pkg(), '.prettierrc.yaml': '# tabWidth: 8\ntabWidth: 2\n', 'AGENTS.md': doc('Use 4-space indentation.') });
    expect(issue!.evidence).toContain('.prettierrc.yaml:2: tabWidth: 2');
  });

  it('is quiet on a rule that a nested list narrows', async () => {
    const md = '# Project\n\n## Conventions\n\n- Use 4-space indentation:\n  - in `*.py` files\n';
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ tabWidth: 2 }), 'AGENTS.md': md })).toEqual([]);
  });

  it('probes EditorConfig with .js and .ts when there are no source files', async () => {
    const files = { 'package.json': pkg(), '.editorconfig': '[*.{js,ts}]\nindent_size = 2\n', 'AGENTS.md': doc('Use 4-space indentation.') };
    expect(await settings(files)).toEqual(['indent']);
  });

  it('reads a Prettier config that starts with a byte-order mark', async () => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': `\uFEFF${json({ tabWidth: 2 })}`, 'AGENTS.md': doc('Use 4-space indentation.') })).toEqual(['indent']);
  });

  it('reads an EditorConfig [*.{js,ts}] section for a repository of only those files', async () => {
    const files = { 'package.json': pkg(), '.editorconfig': '[*.{js,ts}]\nindent_style = space\nindent_size = 2\n', 'src/a.ts': '', 'src/b.js': '', 'AGENTS.md': doc('Use 4-space indentation.') };
    expect(await settings(files)).toEqual(['indent']);
  });
});

describe('config-mismatch: what surrounds the sentence (second review of #610)', () => {
  const under = (heading: string, line: string) => `# Acme\n\n## ${heading}\n\n${line}\n`;
  const vite = { 'package.json': json({ name: 'app', scripts: { dev: 'vite --port 3000' } }) };
  const jest = { 'package.json': pkg({ jest: { coverageThreshold: { global: { lines: 80 } } } }) };
  const paths = { 'package.json': pkg(), 'tsconfig.json': json({ compilerOptions: { paths: { '@/*': ['src/*'] } } }) };
  const aliasRule = { 'AGENTS.md': doc('Import shared code through the `~/` alias.') };

  it.each([
    ['Docs site', 'The app runs on port 4000.'],
    ['Storybook', 'The dev server runs on port 6006.'],
    ['API', 'The dev server runs on port 4000.'],
    ['Backend', 'The app runs on port 8000.'],
    ['Docker', 'The app is available at http://localhost:8080.'],
    ['End-to-end tests', 'The dev server runs on port 4173.'],
    ['Preview', 'The app runs on port 4173.'],
    ['Mobile', 'The app runs on port 8081.'],
    ['Server', 'The dev server runs on port 4000.'],
    ['App', 'The app runs on port 5000.'],
    ['Build', 'The app runs on port 4173.'],
    ['Workflows', 'The dev server runs on port 4000.'],
  ])('reads no port under "## %s"', async (heading, line) => {
    expect(await settings({ ...vite, 'AGENTS.md': under(heading, line) })).toEqual([]);
  });

  it.each(['Commands', 'Getting started', 'Local development', '🚀 Quick Start', '1. Setup & Run', 'Dev server', 'Running the app'])('reads a port under "## %s"', async (heading) => {
    expect(await settings({ ...vite, 'AGENTS.md': under(heading, 'The dev server runs on port 4000.') })).toEqual(['dev-port']);
  });

  it.each([
    ['a bold label', { 'AGENTS.md': '# Acme\n\n**Storybook**\n\nThe dev server runs on port 6006.\n' }],
    ['a rule file named for a part', { '.claude/rules/storybook.md': '# Rules\n\nThe dev server runs on port 6006.\n' }],
    ['a rule file described as about a part', { '.cursor/rules/development.mdc': '---\ndescription: Docs site dev server\nalwaysApply: true\n---\n\n# Rules\n\nThe dev server runs on port 6006.\n' }],
    ['a rule file with a glob', { '.claude/rules/development.md': '---\npaths:\n  - "apps/docs/**"\n---\n\n# Rules\n\nThe dev server runs on port 6006.\n' }],
  ])('reads no port under %s', async (_label, files) => {
    expect(await settings({ ...vite, ...files })).toEqual([]);
  });

  it.each(['Python service', 'Backend', 'End-to-end', 'Documentation', 'UI package', 'Integration tests', 'Server'])('reads no coverage gate under "## %s"', async (heading) => {
    expect(await settings({ ...jest, 'AGENTS.md': under(heading, 'Coverage must be at least 90%.') })).toEqual([]);
  });

  it.each(['Testing', 'Code quality', 'Before you commit', 'Build and test', 'Continuous integration'])('reads a coverage gate under "## %s"', async (heading) => {
    expect(await settings({ ...jest, 'AGENTS.md': under(heading, 'Coverage must be at least 90%.') })).toEqual(['coverage']);
  });

  it('is quiet on a coverage gate in a repository with another language, whose tests may have their own', async () => {
    const rule = { 'AGENTS.md': under('Testing', 'Coverage must be at least 90%.') };
    expect(await settings({ ...jest, 'go.mod': 'module x\n', ...rule })).toEqual([]);
    const py = { 'pyproject.toml': '[tool.coverage.report]\nfail_under = 80\n' };
    expect(await settings({ ...py, 'app/main.py': '', ...rule })).toEqual(['coverage']);
    expect(await settings({ ...py, 'web/src/a.ts': '', ...rule })).toEqual([]);
  });

  it.each([
    ['build/webpack.config.js', 'module.exports = { resolve: { alias: { "~": "src" } } };\n'],
    ['out/vite.config.ts', 'export default {};\n'],
    ['bin/tsconfig.json', '{}'],
    ['vendor/x/vite.config.ts', 'export default {};\n'],
    ['webpack.common.js', 'module.exports = { resolve: { alias: { "~": "src" } } };\n'],
    ['electron.vite.config.ts', 'export default { renderer: { resolve: { alias: { "~": "src" } } } };\n'],
    ['.storybook/main.ts', 'export default { viteFinal: (c) => ({ ...c, resolve: { alias: { "~": "src" } } }) };\n'],
  ])('is quiet on an alias %s may define', async (file, body) => {
    expect(await settings({ ...paths, ...aliasRule, [file]: body })).toEqual([]);
  });

  it('still reports an alias beside build output with no config in it', async () => {
    expect(await settings({ ...paths, ...aliasRule, 'build/assets/index.js': 'x\n', 'bin/run.sh': 'x\n' })).toEqual(['import-alias']);
  });

  it.each(['Set up a git alias for `~` in your shell.', 'Use the `~` alias for the home directory.'])('is quiet on an alias that is not for imports: %s', async (line) => {
    expect(await settings({ ...paths, 'AGENTS.md': doc(line) })).toEqual([]);
  });

  it('is quiet when only a directory below the file has a Prettier config', async () => {
    expect(await settings({ 'package.json': pkg(), 'web/.prettierrc': json({ singleQuote: true }), 'AGENTS.md': doc('Use double quotes.') })).toEqual([]);
  });

  it('is quiet when ESLint passes Prettier its own options', async () => {
    const eslint = "export default [{ rules: { 'prettier/prettier': ['error', { singleQuote: false }] } }];\n";
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ singleQuote: true }), 'eslint.config.js': eslint, 'AGENTS.md': doc('Use double quotes.') })).toEqual([]);
  });

  it.each(['Kubernetes manifests', 'Helm charts', 'C++ engine', 'Gameplay C# code'])('is quiet on a style rule under "## %s"', async (heading) => {
    expect(await settings({ 'package.json': pkg(), '.prettierrc': json({ tabWidth: 2 }), 'AGENTS.md': under(heading, 'Use 4-space indentation.') })).toEqual([]);
  });

  it.each([
    ['Prettier', { '.prettierrc': json({ singleQuote: true }), 'web/package.json': '{ "prettier": { "singleQuote": false }, ', 'web/AGENTS.md': doc('Use double quotes.') }],
    ['a coverage gate in another file', { 'package.json': '{ "jest": { "coverageThreshold": ', 'jest.config.js': 'module.exports = { coverageThreshold: { global: { lines: 80 } } };\n', 'AGENTS.md': doc('Coverage must be at least 90%.') }],
    ['a coverage gate in a malformed jest.config.json', { 'jest.config.json': '{ "coverageThreshold": ', 'vitest.config.ts': 'export default { test: { coverage: { thresholds: { lines: 80 } } } };\n', 'AGENTS.md': doc('Coverage must be at least 90%.') }],
    ['a dev port', { 'package.json': '{ "scripts": { "dev": "vite --port 3000" }, ', 'AGENTS.md': doc('The dev server runs on port 4000.') }],
  ])('is quiet when a malformed JSON config may set it: %s', async (_label, files) => {
    expect(await settings({ 'package.json': pkg(), ...files })).toEqual([]);
  });

  it('is quiet on an unscoped style rule beside a Pipfile', async () => {
    expect(await settings({ 'package.json': pkg(), Pipfile: '', '.prettierrc': json({ tabWidth: 2 }), 'AGENTS.md': doc('Use 4-space indentation.') })).toEqual([]);
  });
});
