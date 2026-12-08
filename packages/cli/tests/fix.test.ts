import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { runFix } from '../src/commands/fix.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function makeTempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'promptci-fix-test-'));
}

describe('runFix CLI command', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await makeTempDir();
    // Create default .promptci config
    const configDir = path.join(tmpDir, '.promptci');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'config.json'),
      JSON.stringify({ severityThreshold: 'info', projectType: 'auto' }),
      'utf-8'
    );
    // Write a dummy instruction file to enable scanning detectors
    await fs.writeFile(path.join(tmpDir, 'CLAUDE.md'), '## Rules\n', 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('automatically applies missing .promptci/ gitignore fix in non-interactive mode', async () => {
    const gitignorePath = path.join(tmpDir, '.gitignore');
    await fs.writeFile(gitignorePath, 'node_modules/\n', 'utf-8');

    await runFix({ scanPath: tmpDir, interactive: false });

    const content = await fs.readFile(gitignorePath, 'utf-8');
    expect(content).toContain('node_modules/');
    // BUG-7: report files are ignored, but the shared baseline stays committed
    // so `scan --baseline` / `--fail-on-new` work in CI.
    expect(content).toContain('**/.promptci/*');
    expect(content).toContain('!**/.promptci/baseline.json');
    expect(content).toContain('!**/.promptci/config.json');
  });

  it('automatically ignores unignored output directories in non-interactive mode', async () => {
    const gitignorePath = path.join(tmpDir, '.gitignore');
    await fs.writeFile(gitignorePath, 'node_modules/\n', 'utf-8');

    // Create unignored dir (e.g. dist)
    const distPath = path.join(tmpDir, 'dist');
    await fs.mkdir(distPath, { recursive: true });

    await runFix({ scanPath: tmpDir, interactive: false });

    const content = await fs.readFile(gitignorePath, 'utf-8');
    expect(content).toContain('dist/');
  });

  // BUG-14: stale-year findings are advisory. `fix` used to blind-substitute
  // every matched year with the current one, which corrupted copyright lines,
  // release dates, and version pins indiscriminately.
  it('does not rewrite years in instruction files — stale findings are advisory', async () => {
    const claudeMdPath = path.join(tmpDir, 'CLAUDE.md');
    const original =
      '## Coding Rules\n' +
      'Follow guidelines for the 2023 release cycle.\n' +
      '\n' +
      'Copyright 2021 Example Corp. Shipped in 2020.\n';
    await fs.writeFile(claudeMdPath, original, 'utf-8');

    await runFix({ scanPath: tmpDir, interactive: false });

    const content = await fs.readFile(claudeMdPath, 'utf-8');
    expect(content).toBe(original);
  });

  // pcic-1ik0.10: the CLAUDE.md import is opt-in only. A plain `fix` leaves a
  // mirrored CLAUDE.md alone (an import does not load in a session started in
  // a subdirectory without approval); naming the finding with --issue applies it.
  it('leaves a mirrored CLAUDE.md alone by default and imports AGENTS.md when the finding is named', async () => {
    const agentsPath = path.join(tmpDir, 'AGENTS.md');
    const claudePath = path.join(tmpDir, 'CLAUDE.md');
    const duplicateBody =
      '## Testing Conventions\n' +
      'Run all tests before saying work is done. Ensure coverage matches or exceeds 80%.\n' +
      'Always document design constraints in the codebase.\n';
    await fs.writeFile(agentsPath, duplicateBody, 'utf-8');
    await fs.writeFile(claudePath, duplicateBody, 'utf-8');

    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...m) => { logs.push(m.join(' ')); });
    try {
      await runFix({ scanPath: tmpDir, interactive: false });
      expect(await fs.readFile(claudePath, 'utf-8')).toBe(duplicateBody);
      const hint = logs.find((l) => l.startsWith('Opt-in fix available') && l.includes('--issue duplicate-'));
      expect(hint).toMatch(/promptci fix --issue (duplicate-[0-9a-f]{12})/);
      const id = /--issue (duplicate-[0-9a-f]{12})/.exec(hint!)![1]!;

      await runFix({ scanPath: tmpDir, issueId: id, interactive: false });
    } finally {
      spy.mockRestore();
    }
    expect(await fs.readFile(agentsPath, 'utf-8')).toBe(duplicateBody);
    expect(await fs.readFile(claudePath, 'utf-8')).toBe('@AGENTS.md\n');
  });

  // pcic-k1t3.4: the CLAUDE.md copy removal, the .cursorrules move and the .md rule rename are
  // opt-in. A plain `fix` names them and leaves the files alone; `--issue <id>` applies one.
  it('leaves a CLAUDE.md copy, .cursorrules and a .md Cursor rule alone by default and applies each migration only when named', async () => {
    const body = '# Guide\n\nRun `npm test` before saying work is done.\n';
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), body, 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'CLAUDE.md'), body, 'utf-8');
    await fs.writeFile(path.join(tmpDir, '.cursorrules'), 'Use pnpm.\n', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'package.json'), '{"name":"x"}', 'utf-8');
    await fs.mkdir(path.join(tmpDir, '.cursor', 'rules'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, '.cursor', 'rules', 'style.md'), 'Prefer named exports.\n', 'utf-8');

    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...m) => { logs.push(m.join(' ')); });
    try {
      await runFix({ scanPath: tmpDir, interactive: false });
      expect(await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf-8')).toBe(body);
      expect(await fs.readFile(path.join(tmpDir, '.cursorrules'), 'utf-8')).toBe('Use pnpm.\n');
      expect(await fs.readFile(path.join(tmpDir, '.cursor', 'rules', 'style.md'), 'utf-8')).toBe('Prefer named exports.\n');
      const idOf = (prefix: string) => {
        const hint = logs.find((l) => l.startsWith('Opt-in fix available') && l.includes(`--issue ${prefix}`));
        expect(hint, prefix).toBeDefined();
        return new RegExp(`--issue (${prefix}[0-9a-f]{12})`).exec(hint!)![1]!;
      };
      const mirror = idOf('migrate-claude-md-mirror-');
      const cursorrules = idOf('migrate-cursorrules-to-mdc-');
      const mdRule = idOf('loader-cursor-md-rule-ignored-');

      await runFix({ scanPath: tmpDir, issueId: mirror, interactive: false });
      await expect(fs.access(path.join(tmpDir, 'CLAUDE.md'))).rejects.toThrow();
      expect(await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8')).toBe(body);

      await runFix({ scanPath: tmpDir, issueId: cursorrules, interactive: false });
      await expect(fs.access(path.join(tmpDir, '.cursorrules'))).rejects.toThrow();
      expect(await fs.readFile(path.join(tmpDir, '.cursor', 'rules', 'project-rules.mdc'), 'utf-8')).toMatch(/alwaysApply: true[\s\S]*Use pnpm\.\n$/);

      await runFix({ scanPath: tmpDir, issueId: mdRule, interactive: false });
      await expect(fs.access(path.join(tmpDir, '.cursor', 'rules', 'style.md'))).rejects.toThrow();
      expect(await fs.readFile(path.join(tmpDir, '.cursor', 'rules', 'style.mdc'), 'utf-8')).toMatch(/alwaysApply: true[\s\S]*Prefer named exports\.\n$/);
    } finally {
      spy.mockRestore();
    }
  });

  // pcic-1ik0.18: a script rename is opt-in only. A plain `fix --no-interactive`
  // names it and leaves the command alone; `--issue <id>` makes the rename.
  it.each([
    ['bulid', 'build'],
    ['test:from', 'test:form'],
    ['db:seed', 'db:speed'],
  ])('leaves npm run %s alone by default and renames it to %s only when the finding is named', async (written, defined) => {
    const agentsPath = path.join(tmpDir, 'AGENTS.md');
    const text = `# Agents\n\n\`\`\`bash\nnpm run ${written}\n\`\`\`\n`;
    await fs.writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'app', scripts: { [defined]: 'x' } }), 'utf-8');
    await fs.writeFile(agentsPath, text, 'utf-8');

    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...m) => { logs.push(m.join(' ')); });
    try {
      await runFix({ scanPath: tmpDir, interactive: false });
      expect(await fs.readFile(agentsPath, 'utf-8')).toBe(text);
      const hint = logs.find((l) => l.startsWith('Opt-in fix available') && l.includes(`npm run ${written}`));
      expect(hint).toMatch(/promptci fix --issue (\S+)/);
      const id = /--issue (\S+)/.exec(hint!)![1]!;

      await runFix({ scanPath: tmpDir, issueId: id, interactive: false });
    } finally {
      spy.mockRestore();
    }
    expect(await fs.readFile(agentsPath, 'utf-8')).toBe(text.replace(`npm run ${written}`, `npm run ${defined}`));
  });

  it('prints why the opt-in import is refused and edits nothing', async () => {
    const agentsPath = path.join(tmpDir, 'AGENTS.md');
    const claudePath = path.join(tmpDir, 'CLAUDE.md');
    const body =
      '## Testing Conventions\n' +
      'Run all tests before saying work is done. Ensure coverage matches or exceeds 80%.\n' +
      'Always document design constraints in the codebase.\n' +
      '\n## Style Conventions\n' +
      'Format with Prettier defaults and keep imports sorted; never reformat files you did not change.\n' +
      'Prefer named exports, and keep each module focused on one responsibility.\n';
    const claude = `## Binding\nEverything below binds Claude.\n\n${body}`;
    await fs.writeFile(agentsPath, body, 'utf-8');
    await fs.writeFile(claudePath, claude, 'utf-8');
    const { scan } = await import('@promptci/core');
    const mirror = (await scan({ repoPath: tmpDir })).issues.find((i) => (i.tags ?? []).includes('mirrored-files'));
    expect(mirror).toBeDefined();

    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...m) => { logs.push(m.join(' ')); });
    try {
      await runFix({ scanPath: tmpDir, issueId: mirror!.id, interactive: false });
    } finally {
      spy.mockRestore();
    }
    expect(await fs.readFile(claudePath, 'utf-8')).toBe(claude);
    expect(logs).toContain(`No edit for ${mirror!.id}:`);
    expect(logs.some((l) => l.includes('comes before "Testing Conventions"; it would move'))).toBe(true);
  });

  // pcic-5rop.64: a CLAUDE.md that is a subset of AGENTS.md (after a
  // consolidation) is refused by default, and the refusal names the flag and
  // what Claude would gain; --import-subset makes the edit.
  it('refuses a subset CLAUDE.md by default, names --import-subset, and imports with it', async () => {
    const src = path.resolve(__dirname, '../../../examples/fixture-mirror-refuse-canonical-extra');
    const agents = await fs.readFile(path.join(src, 'AGENTS.md'), 'utf-8');
    const claude = await fs.readFile(path.join(src, 'CLAUDE.md'), 'utf-8');
    const claudePath = path.join(tmpDir, 'CLAUDE.md');
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), agents, 'utf-8');
    await fs.writeFile(claudePath, claude, 'utf-8');
    const { scan } = await import('@promptci/core');
    const mirror = (await scan({ repoPath: tmpDir })).issues.find((i) => (i.tags ?? []).includes('mirrored-files'));
    expect(mirror).toBeDefined();
    const gainedLine =
      '  CLAUDE.md has fewer sections than AGENTS.md, so after this import Claude Code also reads the 2 sections only AGENTS.md has: ' +
      'Codex sandbox, Cursor background agents. Nothing in CLAUDE.md is lost: every section the edit removes is the same text in ' +
      'AGENTS.md, and any section only CLAUDE.md has stays below the import.';

    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...m) => { logs.push(m.join(' ')); });
    try {
      await runFix({ scanPath: tmpDir, issueId: mirror!.id, interactive: false });
      expect(await fs.readFile(claudePath, 'utf-8')).toBe(claude);
      expect(logs).toContain(`No edit for ${mirror!.id}:`);
      expect(logs).toContain(gainedLine);
      expect(logs).toContain(`  To import anyway: promptci fix --issue ${mirror!.id} --import-subset`);

      logs.length = 0;
      await runFix({ scanPath: tmpDir, issueId: mirror!.id, interactive: false, importSubset: true });
    } finally {
      spy.mockRestore();
    }
    expect(logs).toContain(gainedLine);
    expect(await fs.readFile(claudePath, 'utf-8')).toBe('@AGENTS.md\n');
  });

  // Review of PR 224: the hint only where the flag would make the edit, and no caveat line where
  // nothing is gained.
  it.each([
    ['drift', 'fixture-mirrored-drift'],
    ['another order', 'fixture-mirror-refuse-reordered'],
  ])('a refusal for %s names no --import-subset and prints no caveat', async (_name, fixtureName) => {
    const src = path.resolve(__dirname, '../../../examples', fixtureName);
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      await fs.writeFile(path.join(tmpDir, name), await fs.readFile(path.join(src, name), 'utf-8'), 'utf-8');
    }
    const { scan } = await import('@promptci/core');
    const mirror = (await scan({ repoPath: tmpDir })).issues.find((i) => (i.tags ?? []).includes('mirrored-files'));
    expect(mirror).toBeDefined();
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...m) => { logs.push(m.join(' ')); });
    try {
      await runFix({ scanPath: tmpDir, issueId: mirror!.id, interactive: false });
    } finally {
      spy.mockRestore();
    }
    expect(logs).toContain(`No edit for ${mirror!.id}:`);
    expect(logs.some((l) => l.includes('--import-subset'))).toBe(false);
    expect(logs.some((l) => l.includes('fewer sections than'))).toBe(false);
    expect(logs.filter((l) => l.trim() === '')).toEqual([]);
  });

  it('a complete copy imports without --import-subset and prints no subset caveat or blank line', async () => {
    const body =
      '## Testing Conventions\n' +
      'Run all tests before saying work is done. Ensure coverage matches or exceeds 80%.\n' +
      'Always document design constraints in the codebase.\n';
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), body, 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'CLAUDE.md'), body, 'utf-8');
    const { scan } = await import('@promptci/core');
    const mirror = (await scan({ repoPath: tmpDir })).issues.find((i) => (i.tags ?? []).includes('mirrored-files'));
    expect(mirror).toBeDefined();
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...m) => { logs.push(m.join(' ')); });
    try {
      await runFix({ scanPath: tmpDir, issueId: mirror!.id, interactive: false });
    } finally {
      spy.mockRestore();
    }
    expect(await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf-8')).toBe('@AGENTS.md\n');
    expect(logs.some((l) => l.includes('fewer sections than'))).toBe(false);
    expect(logs.filter((l) => l.trim() === '')).toEqual([]);
  });

  it('a subset copy that already imports AGENTS.md on top: the hint names the flag but lists no gained sections', async () => {
    const src = path.resolve(__dirname, '../../../examples/fixture-mirror-refuse-canonical-extra');
    const claudePath = path.join(tmpDir, 'CLAUDE.md');
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), await fs.readFile(path.join(src, 'AGENTS.md'), 'utf-8'), 'utf-8');
    await fs.writeFile(claudePath, `@AGENTS.md\n\n${await fs.readFile(path.join(src, 'CLAUDE.md'), 'utf-8')}`, 'utf-8');
    const { scan } = await import('@promptci/core');
    const mirror = (await scan({ repoPath: tmpDir })).issues.find((i) => (i.tags ?? []).includes('mirrored-files'));
    expect(mirror).toBeDefined();
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...m) => { logs.push(m.join(' ')); });
    try {
      await runFix({ scanPath: tmpDir, issueId: mirror!.id, interactive: false });
      expect(logs).toContain(`  To import anyway: promptci fix --issue ${mirror!.id} --import-subset`);
      await runFix({ scanPath: tmpDir, issueId: mirror!.id, interactive: false, importSubset: true });
    } finally {
      spy.mockRestore();
    }
    expect(logs.some((l) => l.includes('fewer sections than'))).toBe(false);
    expect(logs.filter((l) => l.trim() === '')).toEqual([]);
    expect(await fs.readFile(claudePath, 'utf-8')).toBe('@AGENTS.md\n');
  });

  // pcic-1ik0.5 (PromptCI#160): a near-duplicate is two copies that have
  // drifted apart. Consolidating it unattended would replace the text that
  // differs with a pointer, deleting the conflict along with its evidence.
  it('leaves near-duplicate (drifted) sections in both files untouched', async () => {
    const agentsPath = path.join(tmpDir, 'AGENTS.md');
    const claudePath = path.join(tmpDir, 'CLAUDE.md');
    const body = (word: string) =>
      '## Database Rules\n' +
      `Every schema change ships as a new migration under drizzle/ and is ${word} edited after merge.\n` +
      'Queries go through the repository modules in src/repos so transactions stay in one place.\n' +
      'Route handlers must not import the database client directly; tests stub the repositories.\n';
    await fs.writeFile(agentsPath, body('never'), 'utf-8');
    await fs.writeFile(claudePath, body('always'), 'utf-8');

    await runFix({ scanPath: tmpDir, interactive: false });

    expect(await fs.readFile(agentsPath, 'utf-8')).toBe(body('never'));
    expect(await fs.readFile(claudePath, 'utf-8')).toBe(body('always'));
  });

  it('leaves a copy whose nested list was flattened untouched', async () => {
    const agentsPath = path.join(tmpDir, 'AGENTS.md');
    const claudePath = path.join(tmpDir, 'CLAUDE.md');
    const body = (indent: string) =>
      '## Release Steps\n' +
      'Follow these steps in order for every release and never skip one of them, even for hotfixes.\n' +
      `- Build the packages\n${indent}- run pnpm build in the repository root\n${indent}- check that dist/ holds the bundles\n` +
      `- Publish the packages\n${indent}- run pnpm publish from each package directory\n`;
    await fs.writeFile(agentsPath, body('  '), 'utf-8');
    await fs.writeFile(claudePath, body(''), 'utf-8');

    await runFix({ scanPath: tmpDir, interactive: false });

    expect(await fs.readFile(agentsPath, 'utf-8')).toBe(body('  '));
    expect(await fs.readFile(claudePath, 'utf-8')).toBe(body(''));
  });

  it('leaves a copy whose fenced code lost its indentation untouched', async () => {
    const agentsPath = path.join(tmpDir, 'AGENTS.md');
    const claudePath = path.join(tmpDir, 'CLAUDE.md');
    const body = (indent: string) =>
      '## Database Rules\n' +
      'Every schema change ships as a new migration under drizzle/ and is never edited after merge.\n' +
      'Queries go through the repository modules in src/repos so transactions stay in one place.\n' +
      '\n```python\nif x:\n' + `${indent}run()\nelse:\n${indent}stop()\n` + '```\n';
    await fs.writeFile(agentsPath, body('    '), 'utf-8');
    await fs.writeFile(claudePath, body(''), 'utf-8');

    await runFix({ scanPath: tmpDir, interactive: false });

    expect(await fs.readFile(agentsPath, 'utf-8')).toBe(body('    '));
    expect(await fs.readFile(claudePath, 'utf-8')).toBe(body(''));
  });

  it('prompts user in interactive mode and applies changes on confirmation', async () => {
    const gitignorePath = path.join(tmpDir, '.gitignore');
    await fs.writeFile(gitignorePath, 'node_modules/\n', 'utf-8');

    // Answer 'y' (yes)
    await runFix({ scanPath: tmpDir, interactive: true, answers: ['y'] });

    const content = await fs.readFile(gitignorePath, 'utf-8');
    expect(content).toContain('.promptci/');
  });

  it('prompts user in interactive mode and skips changes on rejection', async () => {
    const gitignorePath = path.join(tmpDir, '.gitignore');
    await fs.writeFile(gitignorePath, 'node_modules/\n', 'utf-8');

    // Answer 'n' (no)
    await runFix({ scanPath: tmpDir, interactive: true, answers: ['n'] });

    const content = await fs.readFile(gitignorePath, 'utf-8');
    expect(content).toBe('node_modules/\n');
  });

  // The CI path (#106): interactive fix with stdin that is not a TTY and carries
  // no answer must fail fast and write nothing, not hang or apply silently.
  it('refuses to apply, and exits 1, when stdin ends with no answer and no --yes/--no-interactive is given', async () => {
    const gitignorePath = path.join(tmpDir, '.gitignore');
    await fs.writeFile(gitignorePath, 'node_modules/\n', 'utf-8');

    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([]) as unknown as typeof process.stdin);
    let written = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
      return true;
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((m?: unknown) => { errors.push(String(m)); });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);

    try {
      await expect(runFix({ scanPath: tmpDir, interactive: true })).rejects.toThrow('process.exit(1)');
    } finally {
      vi.restoreAllMocks();
    }

    expect(written).toContain('Apply this fix? (y/N):');
    expect(errors.join('\n')).toContain('stdin is not an interactive terminal');
    expect(await fs.readFile(gitignorePath, 'utf-8')).toBe('node_modules/\n');
  });

  it('does not modify files when --dry-run is specified', async () => {
    const gitignorePath = path.join(tmpDir, '.gitignore');
    await fs.writeFile(gitignorePath, 'node_modules/\n', 'utf-8');

    await runFix({ scanPath: tmpDir, dryRun: true });

    const content = await fs.readFile(gitignorePath, 'utf-8');
    expect(content).toBe('node_modules/\n');
  });
});
