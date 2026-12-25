/**
 * #623: `promptci fix` and `promptci context optimize --write` check their own output and refuse
 * to write a result that takes a directive out of the reach of an agent that had it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { FileChange } from '@promptci/core';

/** When set, the fix recipe of every finding is replaced by these changes: the stand-in for a faulty recipe. */
let faultyRecipe: ((repoRoot: string) => Promise<FileChange[]>) | undefined;
/** When set, the check stops after this many comparisons: the stand-in for a repository too large to compare whole. */
let comparisonLimit: number | undefined;
/** When set, `context optimize` proposes these changes: the stand-in for a split that moves a rule. */
let faultyOptimize: ((repoRoot: string) => FileChange[]) | undefined;

vi.mock('@promptci/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@promptci/core')>();
  return {
    ...actual,
    applyFixRecipe: (...args: Parameters<typeof actual.applyFixRecipe>) =>
      faultyRecipe ? faultyRecipe(args[1]) : actual.applyFixRecipe(...args),
    optimizeContext: async (...args: Parameters<typeof actual.optimizeContext>) => {
      const result = await actual.optimizeContext(...args);
      return faultyOptimize ? { ...result, changes: faultyOptimize(args[1]!.repoRoot!) } : result;
    },
    checkDirectivesKept: (input: Parameters<typeof actual.checkDirectivesKept>[0], changes: Parameters<typeof actual.checkDirectivesKept>[1]) =>
      actual.checkDirectivesKept(input, changes, comparisonLimit === undefined ? {} : { maxComparisons: comparisonLimit }),
  };
});

const { runFix } = await import('../src/commands/fix.js');
const { runContextOptimize } = await import('../src/commands/context.js');
const { applyChangesInteractively } = await import('../src/lib/interactive-apply.js');
const { directiveGuard } = await import('../src/lib/directive-guard.js');

const RULES = '# Agents\n\n## Rules\n\n- Never commit secrets.\n- You must run `pnpm test` before you push.\n';

let tmpDir: string;
let logs: string[];
let errors: string[];
let stdout: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-guard-test-'));
  faultyRecipe = undefined;
  comparisonLimit = undefined;
  faultyOptimize = undefined;
  logs = [];
  errors = [];
  stdout = '';
  vi.spyOn(console, 'log').mockImplementation((...m) => { logs.push(m.join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...m) => { errors.push(m.join(' ')); });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += typeof chunk === 'string' ? chunk : chunk.toString();
    return true;
  });
  vi.spyOn(process, 'exit').mockImplementation((code?: number | string | null) => {
    throw new Error(`process.exit(${code})`);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function write(rel: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(tmpDir, rel)), { recursive: true });
  await fs.writeFile(path.join(tmpDir, rel), text, 'utf-8');
}
const read = (rel: string): Promise<string> => fs.readFile(path.join(tmpDir, rel), 'utf-8');

describe('promptci fix', () => {
  beforeEach(async () => {
    await write('.promptci/config.json', JSON.stringify({ severityThreshold: 'info', projectType: 'auto' }));
    await write('AGENTS.md', RULES);
    // A finding `fix` repairs by itself: the missing `.promptci/` ignore entry.
    await write('.gitignore', 'node_modules/\n');
  });

  /** A recipe that, while it edits AGENTS.md, drops a rule from it. */
  const dropsARule = async (repoRoot: string): Promise<FileChange[]> => {
    const filePath = path.join(repoRoot, 'AGENTS.md');
    const originalContent = await fs.readFile(filePath, 'utf-8');
    return [{ filePath, originalContent, newContent: originalContent.replace('- Never commit secrets.\n', '') }];
  };

  it('refuses a fix whose edit loses a directive, writes nothing and exits non-zero', async () => {
    faultyRecipe = dropsARule;
    await runFix({ scanPath: tmpDir, interactive: false });

    expect(await read('AGENTS.md')).toBe(RULES);
    expect(await read('.gitignore')).toBe('node_modules/\n');
    const out = logs.join('\n');
    expect(out).toContain('This change would lose 1 directive that an agent can reach now:');
    expect(out).toContain('  - AGENTS.md:5 (must_not, lost for Claude Code, Codex): Never commit secrets.');
    expect(out).toContain('Refused: nothing was written for this change.');
    expect(out).toMatch(/\d+ fix\(es\) were refused because the edit would lose a directive, or could not be checked for one\. Nothing was written for them\./);
    expect(out).not.toContain('Applied change to');
    expect(process.exitCode).toBe(1);
  });

  it('refuses a fix when the comparison could not be completed, and says why', async () => {
    // The edit itself keeps every rule: it is refused because that could not be established.
    faultyRecipe = async (repoRoot) => {
      const filePath = path.join(repoRoot, 'AGENTS.md');
      const originalContent = await fs.readFile(filePath, 'utf-8');
      return [{ filePath, originalContent, newContent: originalContent.replace('`pnpm test`', '`pnpm run test`') }];
    };
    comparisonLimit = 0;
    await runFix({ scanPath: tmpDir, interactive: false });

    expect(await read('AGENTS.md')).toBe(RULES);
    const out = logs.join('\n');
    expect(out).toContain('This change could not be checked for lost directives, because the comparison is incomplete:');
    expect(out).toContain('  - More than 0 comparisons were needed; the base directives after that were not compared.');
    expect(out).toContain('A directive that was not compared is not known to be kept.');
    expect(out).toContain('Refused: nothing was written for this change.');
    expect(process.exitCode).toBe(1);
  });

  it('in a repository that names more than 1,000 documents, refuses a fix to an instruction file with the cause, and still applies the others', async () => {
    await fs.mkdir(path.join(tmpDir, 'docs'));
    const links: string[] = [];
    for (let i = 0; i < 1001; i++) {
      await fs.writeFile(path.join(tmpDir, 'docs', `d${i}.md`), `# Document ${i}\n\n- Never skip check ${i}.\n`);
      links.push(`- [Document ${i}](docs/d${i}.md)`);
    }
    const agents = `${RULES}\n## Documents\n\n${links.join('\n')}\n`;
    await write('AGENTS.md', agents);

    // The fix to `.gitignore` touches no file that can hold a directive: it is applied.
    await runFix({ scanPath: tmpDir, interactive: false });
    expect(await read('.gitignore')).toContain('**/.promptci/*');
    expect(logs.join('\n')).not.toContain('could not be checked');
    expect(process.exitCode).toBeUndefined();

    // An edit to AGENTS.md cannot be checked whole, so it is refused, and the message says why.
    logs = [];
    faultyRecipe = async (repoRoot) => {
      const filePath = path.join(repoRoot, 'AGENTS.md');
      const originalContent = await fs.readFile(filePath, 'utf-8');
      return [{ filePath, originalContent, newContent: originalContent.replace('`pnpm test`', '`pnpm run test`') }];
    };
    await write('.gitignore', 'node_modules/\n');
    await runFix({ scanPath: tmpDir, interactive: false });
    expect(await read('AGENTS.md')).toBe(agents);
    const out = logs.join('\n');
    expect(out).toContain('This change could not be checked for lost directives, because the comparison is incomplete:');
    expect(out).toContain('  - Base: More than 1000 documents are named by the instruction files; the rest were not read.');
    expect(out).toContain('Refused: nothing was written for this change.');
    expect(process.exitCode).toBe(1);
  }, 60_000);

  it('says in a dry run that a real run would refuse, without failing', async () => {
    faultyRecipe = dropsARule;
    await runFix({ scanPath: tmpDir, interactive: false, dryRun: true });

    expect(await read('AGENTS.md')).toBe(RULES);
    const out = logs.join('\n');
    expect(out).toContain('[Dry run] A real run would refuse this change.');
    expect(out).toMatch(/fix\(es\) would be refused/);
    expect(process.exitCode).toBeUndefined();
  });

  it('applies a fix that rewords a rule and one that touches no instruction file', async () => {
    faultyRecipe = async (repoRoot) => {
      const filePath = path.join(repoRoot, 'AGENTS.md');
      const originalContent = await fs.readFile(filePath, 'utf-8');
      return originalContent.includes('`pnpm test`')
        ? [{ filePath, originalContent, newContent: originalContent.replace('`pnpm test`', '`pnpm run test`') }]
        : [];
    };
    await runFix({ scanPath: tmpDir, interactive: false });
    expect(await read('AGENTS.md')).toContain('- You must run `pnpm run test` before you push.');
    expect(process.exitCode).toBeUndefined();

    faultyRecipe = undefined;
    await runFix({ scanPath: tmpDir, interactive: false });
    expect(await read('.gitignore')).toContain('**/.promptci/*');
    expect(logs.join('\n')).not.toContain('would lose');
  });
});

describe('promptci fix: recipes that correct a directive are applied', () => {
  beforeEach(async () => {
    await write('.promptci/config.json', JSON.stringify({ severityThreshold: 'info', projectType: 'auto' }));
    await write('.gitignore', '**/.promptci/*\n!**/.promptci/config.json\nnode_modules/\n');
  });

  it('a package manager swap and a version bump, in commands and in a rule', async () => {
    await write('package.json', JSON.stringify({ name: 'x', packageManager: 'pnpm@9.15.9', scripts: { build: 'tsc', test: 'vitest' }, engines: { node: '>=22' } }));
    await write('pnpm-lock.yaml', '');
    await write(
      'AGENTS.md',
      '# Agents\n\nRequires Node.js 18+.\n\n## Commands\n\n```bash\nnpm install\nnpm run build\n```\n\n## Rules\n\n- Always run `npm run test` before you push.\n',
    );
    await runFix({ scanPath: tmpDir, interactive: false });
    expect(await read('AGENTS.md')).toBe(
      '# Agents\n\nRequires Node.js 22+.\n\n## Commands\n\n```bash\npnpm install\npnpm run build\n```\n\n## Rules\n\n- Always run `pnpm run test` before you push.\n',
    );
    expect(logs.join('\n')).not.toContain('would lose');
    expect(process.exitCode).toBeUndefined();
  });

  it('a command replaced by the one the project uses', async () => {
    await write('pyproject.toml', '[tool.poetry]\nname = "x"\nversion = "0.1.0"\n\n[tool.poetry.dependencies]\npython = "^3.11"\n');
    await write('poetry.lock', '');
    await write('AGENTS.md', '# Agents\n\n## Setup\n\n```bash\npip install -r requirements.txt\n```\n');
    await runFix({ scanPath: tmpDir, interactive: false });
    expect(await read('AGENTS.md')).toBe('# Agents\n\n## Setup\n\n```bash\npoetry install\n```\n');
    expect(logs.join('\n')).not.toContain('would lose');
    expect(process.exitCode).toBeUndefined();
  });
});

describe('promptci context optimize', () => {
  const background = Array.from({ length: 60 }, (_, i) => `Background line ${i}: the deploy pipeline has a long history that explains this step.`).join('\n');
  // The section names its checklist in plain words, by a path relative to services/api/. Moved to
  // Docs/, the same words name a file that is not there, so the checklist's rules are no longer
  // reachable. (#622: a Markdown link is rewritten for its new folder; a path in prose is not.)
  const NESTED = `# API service\n\n## Rules\n\n- Keep handlers small.\n\n## Deploy\n\nThe release checklist is in release-checklist.md.\n\n${background}\n`;
  const CHECKLIST = '# Release checklist\n\n- You must run `pnpm verify` before you deploy.\n- Never deploy on a Friday.\n';

  // One rule is written on a line that changes with every branch. #622: `context optimize` keeps
  // such a rule in place, so a split that moves it is stood in for here. The check is what is
  // tested: it has to warn whenever a rule leaves the always-loaded file, whatever moved it.
  const MOVING =
    '# Rules\n\n## Current Tasks\n\n- Never push this branch without a review (Current Branch: feat/caching).\n- Always rebase before you open the pull request.\n';
  const movesTheRule = (repoRoot: string): FileChange[] => [
    {
      filePath: path.join(repoRoot, 'AGENTS.md'),
      originalContent: MOVING,
      newContent:
        '# Rules\n\n## Current Tasks\n\n- Always rebase before you open the pull request.\n\nBackground for "Current Tasks": [Docs/current-tasks.md](Docs/current-tasks.md). Read it when your task touches this area. It also holds rules that are not repeated here.\n',
    },
    {
      filePath: path.join(repoRoot, 'Docs', 'current-tasks.md'),
      originalContent: '',
      newContent: '# Current Tasks\n\n- Never push this branch without a review (Current Branch: feat/caching).\n',
    },
  ];

  beforeEach(async () => {
    await write('AGENTS.md', RULES);
  });

  it('--write refuses a result that loses directives, writes nothing and exits non-zero', async () => {
    await write('services/api/AGENTS.md', NESTED);
    await write('services/api/release-checklist.md', CHECKLIST);

    await expect(runContextOptimize({ scanPath: tmpDir, write: true })).rejects.toThrow('process.exit(1)');

    expect(await read('services/api/AGENTS.md')).toBe(NESTED);
    await expect(fs.access(path.join(tmpDir, 'Docs'))).rejects.toThrow();
    const out = errors.join('\n');
    expect(out).toContain('This change would lose 2 directives that an agent can reach now:');
    expect(out).toContain('  - services/api/release-checklist.md:3 (sequence, lost for Claude Code, Codex): You must run `pnpm verify` before you deploy.');
    expect(out).toContain('  - services/api/release-checklist.md:4 (must_not, lost for Claude Code, Codex): Never deploy on a Friday.');
    expect(out).toContain('Refused: nothing was written.');
    expect(stdout).not.toContain('Applied change to');
  });

  it('--write refuses when the comparison could not be completed', async () => {
    await write('AGENTS.md', MOVING);
    faultyOptimize = movesTheRule;
    comparisonLimit = 0;

    await expect(runContextOptimize({ scanPath: tmpDir, write: true })).rejects.toThrow('process.exit(1)');

    expect(await read('AGENTS.md')).toBe(MOVING);
    await expect(fs.access(path.join(tmpDir, 'Docs'))).rejects.toThrow();
    const out = errors.join('\n');
    expect(out).toContain('This change could not be checked for lost directives, because the comparison is incomplete:');
    expect(out).toContain('Refused: nothing was written.');
  });

  it('--write warns about a rule that moves out of the always-loaded file, and still writes', async () => {
    await write('AGENTS.md', MOVING);
    faultyOptimize = movesTheRule;

    await runContextOptimize({ scanPath: tmpDir, write: true });

    expect(await read('Docs/current-tasks.md')).toContain('Never push this branch without a review (Current Branch: feat/caching).');
    expect(await read('AGENTS.md')).toContain('- Always rebase before you open the pull request.');
    const out = errors.join('\n');
    expect(out).toContain(
      'Warning: This change moves 1 directive out of the files loaded on every turn. It stays reachable, but an agent reads it only on demand:',
    );
    expect(out).toContain(
      '  - AGENTS.md:5 (must_not, on demand for Claude Code, Codex, now at Docs/current-tasks.md:3): Never push this branch without a review (Current Branch: feat/caching).',
    );
    expect(out).not.toContain('Refused');
    expect(out).not.toContain('would lose');
  });

  // #622: the split itself keeps the rule, volatile line and all, so there is nothing to warn about.
  it('--write leaves a rule on a volatile line in the always-loaded file', async () => {
    await write('AGENTS.md', MOVING);

    await runContextOptimize({ scanPath: tmpDir, write: true });

    expect(await read('AGENTS.md')).toBe(MOVING);
    await expect(fs.access(path.join(tmpDir, 'Docs'))).rejects.toThrow();
    expect(stdout).toContain('No cache optimization changes needed.');
    expect(errors).toEqual([]);
  });

  it('the preview names the rule that would move, and does not say --write would refuse', async () => {
    await write('AGENTS.md', MOVING);
    faultyOptimize = movesTheRule;

    await runContextOptimize({ scanPath: tmpDir });

    expect(stdout).toContain('This change moves 1 directive out of the files loaded on every turn.');
    expect(stdout).toContain('Preview only — no changes were made. Re-run with --write to apply them.');
    expect(await read('AGENTS.md')).toBe(MOVING);
    expect(errors).toEqual([]);
  });

  it('the preview shows the same loss and says --write would refuse', async () => {
    await write('services/api/AGENTS.md', NESTED);
    await write('services/api/release-checklist.md', CHECKLIST);

    await runContextOptimize({ scanPath: tmpDir });

    expect(stdout).toContain('This change would lose 2 directives that an agent can reach now:');
    expect(stdout).toContain('Preview only — no changes were made. --write would refuse these changes.');
    expect(stdout).not.toContain('Re-run with --write to apply them.');
    expect(await read('services/api/AGENTS.md')).toBe(NESTED);
  });

  it('--write still moves a section whose directives stay reachable through the pointer', async () => {
    await write('services/api/AGENTS.md', NESTED.replace('in release-checklist.md.', 'in [the checklist](/services/api/release-checklist.md).'));
    await write('services/api/release-checklist.md', CHECKLIST);

    await runContextOptimize({ scanPath: tmpDir, write: true });

    expect(await read('services/api/AGENTS.md')).toContain('[Docs/deploy.md](../../Docs/deploy.md). Read it when your task touches this area.');
    expect(await read('Docs/deploy.md')).toContain('(/services/api/release-checklist.md)');
    expect(errors.join('\n')).not.toContain('would lose');
  });

  // #622: before, this link broke when its section moved, and --write refused the result.
  it('--write moves a section with a relative link, rewritten for the new folder, and loses nothing', async () => {
    await write('services/api/AGENTS.md', NESTED.replace('in release-checklist.md.', 'in [the checklist](./release-checklist.md).'));
    await write('services/api/release-checklist.md', CHECKLIST);

    await runContextOptimize({ scanPath: tmpDir, write: true });

    expect(await read('Docs/deploy.md')).toContain('The release checklist is in [the checklist](../services/api/release-checklist.md).');
    expect(errors.join('\n')).not.toContain('would lose');
    expect(stdout).toContain('Applied change to');
  });
});

describe('applyChangesInteractively: the refuse check', () => {
  it('skips the refused unit, applies the others, and counts both', async () => {
    await write('AGENTS.md', RULES);
    await write('notes.txt', 'old\n');
    const agents = path.join(tmpDir, 'AGENTS.md');
    const notes = path.join(tmpDir, 'notes.txt');
    const lines: string[] = [];

    const result = await applyChangesInteractively(
      [
        { changes: [{ filePath: agents, originalContent: RULES, newContent: '# Agents\n' }] },
        { changes: [{ filePath: notes, originalContent: 'old\n', newContent: 'new\n' }] },
      ],
      { repoRoot: tmpDir, interactive: false, log: (m = '') => { lines.push(m); }, refuse: directiveGuard({ repoPath: tmpDir }) },
    );

    expect(result).toMatchObject({ appliedCount: 1, refusedCount: 1 });
    expect(await read('AGENTS.md')).toBe(RULES);
    expect(await read('notes.txt')).toBe('new\n');
    expect(lines.join('\n')).toContain('This change would lose 2 directives that an agent can reach now:');
    expect(lines).toContain('Refused: nothing was written for this change.');
  });
});
