/**
 * #282: PHP framework pack.
 *
 * Fixtures: examples/fixture-php-pack (triggers every rule) and
 * examples/fixture-php-pack-clean (must stay clean).
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectPhp } from '../src/frameworks/php.js';
import { buildRepoContext } from '../src/repo-context.js';
import { scan } from '../src/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-php-'));
  tmpDirs.push(root);
  for (const [p, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), body);
  }
  return root;
}

async function issues(files: Record<string, string>) {
  return detectPhp(await buildRepoContext({ repoPath: repo(files) }));
}
async function ids(files: Record<string, string>): Promise<string[]> {
  return (await issues(files)).map((i) => i.id).sort();
}

const COMPOSER = (extra: Record<string, unknown> = {}) => JSON.stringify({ name: 'x/y', ...extra });
const OK = 'Run `./vendor/bin/phpunit` before finishing.\n';

describe('PHP pack fixtures (#282)', () => {
  it('fixture-php-pack reports the missing test command and the version below the floor', async () => {
    const found = detectPhp(await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-php-pack') }));
    expect(found.map((i) => i.id).sort()).toEqual(['php-missing-test-commands', 'php-version-mismatch']);
    expect(found.find((i) => i.id === 'php-missing-test-commands')!.recommendation).toContain('./vendor/bin/phpunit');
    const version = found.find((i) => i.id === 'php-version-mismatch')!;
    expect(version.title).toBe('PHP version mismatch: instruction says 7.4, composer.json requires ≥8.2');
    expect(version.locations[0]!.startLine).toBe(5);
  });

  it('fixture-php-pack-clean produces no pack finding and no missing-setup finding', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-php-pack-clean') });
    expect(report.issues.filter((i) => i.id.startsWith('php-'))).toEqual([]);
    expect(report.issues.filter((i) => i.title === 'No setup or validation commands found')).toEqual([]);
  });
});

describe('detectPhp (#282)', () => {
  it('is off without a root composer.json, whatever the prose says', async () => {
    expect(await ids({ 'AGENTS.md': 'Uses PHP 5.6.\n' })).toEqual([]);
  });

  it.each([
    '`./vendor/bin/phpunit`',
    '`vendor/bin/pest --parallel`',
    '`php artisan test`',
    '`composer test`',
    'Run phpunit.phar first.',
    '`artisan test --parallel`',
    '`./vendor/bin/sail artisan test`',
    '`sail test`',
    'Run pest before finishing.',
    '`vendor/bin/paratest`',
    '`vendor/bin/codecept run unit`',
    '`composer check`',
    '`composer run ci`',
  ])(
    'accepts %s as a test command',
    async (text) => {
      expect(await ids({ 'composer.json': COMPOSER(), 'AGENTS.md': `${text}\n` })).toEqual([]);
    },
  );

  it.each([
    [{ scripts: { test: 'phpunit' } }, {}, 'composer test'],
    [{}, { artisan: '#!/usr/bin/env php\n' }, 'php artisan test'],
    [{ 'require-dev': { 'pestphp/pest': '^3.0' } }, {}, './vendor/bin/pest'],
    [{}, {}, './vendor/bin/phpunit'],
  ])('recommends the command the project uses (%#)', async (extra, more, expected) => {
    const [issue] = await issues({ 'composer.json': COMPOSER(extra), ...more, 'AGENTS.md': '# Rules\n' });
    expect(issue!.recommendation).toContain(expected);
  });

  it('reads require.php as a floor: a mention at or above it agrees', async () => {
    const c = COMPOSER({ require: { php: '>=8.1' } });
    expect(await ids({ 'composer.json': c, 'AGENTS.md': `PHP 8.3. ${OK}` })).toEqual([]);
    expect(await ids({ 'composer.json': c, 'AGENTS.md': `PHP 8.1. ${OK}` })).toEqual([]);
    expect(await ids({ 'composer.json': c, 'AGENTS.md': `PHP8.0. ${OK}` })).toEqual(['php-version-mismatch']);
  });

  it('reads "PHP 7.4+" and "PHP 7.4 or later" as minimums, which a floor never contradicts', async () => {
    const c = COMPOSER({ require: { php: '^8.2' } });
    expect(await ids({ 'composer.json': c, 'AGENTS.md': `PHP 7.4+. ${OK}` })).toEqual([]);
    expect(await ids({ 'composer.json': c, 'AGENTS.md': `PHP 7.4 or later. ${OK}` })).toEqual([]);
    expect(await ids({ 'composer.json': c, 'AGENTS.md': `PHP 7.4. ${OK}` })).toEqual(['php-version-mismatch']);
  });

  it('takes the lowest alternative of an || constraint', async () => {
    const c = COMPOSER({ require: { php: '^7.4 || ^8.0' } });
    expect(await ids({ 'composer.json': c, 'AGENTS.md': `PHP 7.4. ${OK}` })).toEqual([]);
    expect(await ids({ 'composer.json': c, 'AGENTS.md': `PHP 7.3. ${OK}` })).toEqual(['php-version-mismatch']);
  });

  it.each(['`sail test`', '`vendor/bin/codecept run`', '`composer ci`'])(
    'does not report "No setup or validation commands found" for %s',
    async (text) => {
      const report = await scan({ repoPath: repo({ 'composer.json': COMPOSER(), 'AGENTS.md': `# Rules\n\nRun ${text} before finishing.\n` }) });
      expect(report.issues.filter((i) => i.title === 'No setup or validation commands found')).toEqual([]);
    },
  );

  it('reports nothing when one mention agrees, or composer.json has no require.php or is not JSON', async () => {
    expect(
      await ids({ 'composer.json': COMPOSER({ require: { php: '^8.2' } }), 'AGENTS.md': `Moved from PHP 7.4 to PHP 8.2. ${OK}` }),
    ).toEqual([]);
    expect(await ids({ 'composer.json': COMPOSER(), 'AGENTS.md': `PHP 5.6. ${OK}` })).toEqual([]);
    expect(await ids({ 'composer.json': '{ not json', 'AGENTS.md': `PHP 5.6. ${OK}` })).toEqual([]);
  });
});
