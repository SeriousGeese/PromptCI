/**
 * PHP framework pack (issue #282). Read from local files only, and enabled only
 * by a root `composer.json`, never by prose.
 *
 *  1. Missing test commands: no instruction file names a command that runs the
 *     tests: PHPUnit (`./vendor/bin/phpunit`, or its PHAR), Pest, ParaTest,
 *     Codeception (`codecept run`), `artisan test` / `sail test` (Laravel) or
 *     a Composer script (`composer test`, `composer check`, `composer ci`).
 *  2. PHP version below the floor: instructions name PHP versions ("PHP 7.4")
 *     and every one is below the floor of composer.json `require.php`
 *     (`^8.1`, `>=8.2`, `^7.4 || ^8.0`), read with manifest-versions'
 *     parseVersionSpec. The constraint is a floor, not a pin: a mention at or
 *     above it agrees, and so does a mention worded as a minimum ("PHP 8.1+",
 *     "PHP 8.1 or later"). A composer.json without `require.php` is not
 *     compared.
 *
 * Deterministic and offline; findings are cautiously worded.
 */
import type { RepoContext } from '../repo-context.js';
import type { PromptCiIssue } from '../types.js';
import { readTextWithinRoot } from '../ai-config.js';
import { treeFor } from '../repo-tree.js';
import { formatVersion, isBelowFloor, parseVersionSpec } from '../manifest-versions.js';
import { lineAt, versionMentions } from './version-mentions.js';

const PHP_TEST_RE =
  /\b(?:phpunit|pest|paratest|codecept\s+run|artisan\s+test|sail\s+(?:artisan\s+)?test|composer\s+(?:run(?:-script)?\s+)?(?:test|check|ci))\b/i;
/** "PHP 8.2", "PHP8.1". */
const PHP_VERSION_RE = /\bPHP\s?(\d)\.(\d{1,2})\b/gi;

type Composer = { requirePhp?: string; hasTestScript: boolean; usesPest: boolean };

function readComposer(raw: string): Composer {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { hasTestScript: false, usesPest: false };
  }
  const obj = (v: unknown): Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const root = obj(json);
  const requirePhp = obj(root.require).php;
  return {
    ...(typeof requirePhp === 'string' ? { requirePhp } : {}),
    hasTestScript: 'test' in obj(root.scripts),
    usesPest: 'pestphp/pest' in obj(root['require-dev']) || 'pestphp/pest' in obj(root.require),
  };
}

export function detectPhp(context: RepoContext): PromptCiIssue[] {
  const tree = treeFor(context);
  if (!tree.isFile('composer.json')) return [];
  const composer = readComposer(readTextWithinRoot(context.repoRoot, 'composer.json') ?? '');
  const { files } = context;
  const issues: PromptCiIssue[] = [];
  const combined = files.map((f) => f.content).join('\n');

  // 1. Missing test commands.
  if (files.length > 0 && !PHP_TEST_RE.test(combined)) {
    const preferred = composer.hasTestScript
      ? 'composer test'
      : tree.isFile('artisan')
        ? 'php artisan test'
        : composer.usesPest
          ? './vendor/bin/pest'
          : './vendor/bin/phpunit';
    issues.push({
      id: 'php-missing-test-commands',
      severity: 'warning',
      category: 'structure',
      title: 'Missing PHP Test Commands',
      summary: `PHP project detected (composer.json), but the instructions do not appear to name a command that runs the tests, such as "${preferred}".`,
      filePaths: files.map((f) => f.path),
      locations: [],
      evidence: ['composer.json at the repository root; no phpunit, pest, paratest, codecept, artisan test or composer test command found in instructions.'],
      recommendation: `Add an instruction telling the agent to run "${preferred}" before it says a change is done.`,
      fixRecipe: `Before saying work is complete, run ${preferred} and make sure it passes.`,
      confidence: 0.8,
    });
  }

  // 2. PHP version below the composer.json floor.
  const parsed = composer.requirePhp !== undefined ? parseVersionSpec(composer.requirePhp, 2, 'npm') : null;
  if (parsed) {
    const floor = parsed.floor;
    const label = (floor.exclusive ? '>' : '≥') + formatVersion(floor.version);
    const mentions = versionMentions(files, PHP_VERSION_RE);
    if (mentions.length > 0 && mentions.every((m) => !m.floor && isBelowFloor(m.version, floor))) {
      const first = mentions[0]!;
      const line = lineAt(first.file.content, first.index);
      issues.push({
        id: 'php-version-mismatch',
        severity: 'warning',
        category: 'stale_instruction',
        title: `PHP version mismatch: instruction says ${formatVersion(first.version)}, composer.json requires ${label}`,
        summary: `Instructions mention PHP ${formatVersion(first.version)}, but composer.json requires PHP ${composer.requirePhp} (${label}).`,
        filePaths: [first.file.path],
        locations: [{ filePath: first.file.path, startLine: line, endLine: line }],
        evidence: [
          `composer.json require.php: ${composer.requirePhp}`,
          `Instructions mention PHP ${[...new Set(mentions.map((m) => formatVersion(m.version)))].join(', ')}`,
        ],
        recommendation: `Update the instructions to a PHP version composer.json allows (${label}).`,
        confidence: 0.75,
      });
    }
  }

  return issues;
}
