/**
 * #270: one load model every detector consumes. Each case is a trigger row of the
 * issue: what an agent actually holds in one session decides totals, co-load
 * questions and coverage questions, and cross-tool drift is never an in-context
 * contradiction or a token saving.
 */

import { describe, it, expect, afterAll } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan } from '../src/scan.js';
import { buildRepoContext } from '../src/repo-context.js';
import { optimizeContext } from '../src/context-optimizer.js';
import { buildLoadModel, coLoaded, largestContext } from '../src/load-model.js';
import { ruleActivation, scopesDisjoint, neverLoadedTogether } from '../src/rule-activation.js';
import { UNSCORED_TAG } from '../src/health-score.js';
import type { InstructionFile, PromptCiIssue } from '../src/types.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(__dirname, '../../../examples');

const roots: string[] = [];
function tmpRepo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-270-'));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return root;
}
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

/** Distinct prose of about `chars` characters, so no duplicate or conflict check fires on it. */
function prose(tag: string, chars: number): string {
  const lines: string[] = [`# ${tag} guide`, ''];
  let n = 0;
  while (lines.join('\n').length < chars) {
    n++;
    lines.push(`- ${tag} note ${n}: the ${tag.toLowerCase()} module ${n} keeps handler ${n} beside its own code.`);
  }
  return lines.join('\n') + '\n';
}

const rel = (root: string, p: string) => path.relative(root, p).split(path.sep).join('/');
const byTitle = (issues: PromptCiIssue[], re: RegExp) => issues.filter((i) => re.test(i.title));
const missingContextId = (key: string) => `missing-context-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 12)}`;

function file(relPath: string, content: string, fileType: InstructionFile['fileType']): InstructionFile {
  return {
    path: `/repo/${relPath}`,
    relativePath: relPath,
    fileType,
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.ceil(content.length / 4),
  } as InstructionFile;
}

describe('#270 file typing: commands and other .claude files are on demand', () => {
  it('types commands and output styles as command, other .claude markdown as docs, and keeps them out of the total', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\nRun `pnpm test` before you say a change is done.\n',
      '.claude/commands/release.md': prose('Release', 25_000),
      '.claude/commands/ops/deploy.md': prose('Deploy', 25_000),
      '.claude/output-styles/terse.md': prose('Terse', 25_000),
      '.claude/plans/old.md': prose('Plan', 21_000),
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const types = Object.fromEntries(report.filesScanned.map((f) => [rel(root, f.path), f.fileType]));
    expect(types['.claude/commands/release.md']).toBe('command');
    expect(types['.claude/commands/ops/deploy.md']).toBe('command');
    expect(types['.claude/output-styles/terse.md']).toBe('command');
    expect(types['.claude/plans/old.md']).toBe('docs');

    // Only CLAUDE.md is loaded on every turn.
    expect(report.metrics?.instructionFileCount).toBe(1);
    expect(report.metrics?.largestContextAgent).toBe('Claude Code');
    expect(byTitle(report.issues, /^Total instruction context/)).toEqual([]);

    // A 21k plan note and 25k commands are unscored info notes, not per-turn cost.
    const sized = report.issues.filter((i) => i.category === 'context_bloat');
    for (const i of sized) {
      expect(i.severity, i.title).toBe('info');
      expect(i.tags).toContain(UNSCORED_TAG);
    }
    expect(byTitle(sized, /On-demand prompt file is large/).length).toBe(3);
  });
});

describe('#270 totals: the largest per-agent context, never every tool summed', () => {
  it('does not add a 9k command to a 25k CLAUDE.md', async () => {
    const root = tmpRepo({
      'CLAUDE.md': prose('Claude', 25_000),
      '.claude/commands/foo.md': prose('Foo', 9_000),
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root, contextBudget: 30_000 });
    expect(byTitle(report.issues, /^Total instruction context/)).toEqual([]);
    expect(report.metrics?.instructionFileCount).toBe(1);
  });

  it('does not add CLAUDE.md, GEMINI.md and copilot-instructions together', async () => {
    const root = tmpRepo({
      'CLAUDE.md': prose('Claude', 12_000),
      'GEMINI.md': prose('Gemini', 12_000),
      '.github/copilot-instructions.md': prose('Copilot', 12_000),
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root, contextBudget: 30_000 });
    // 36k summed would cross 30k. The largest context is Copilot's: its own file plus
    // the root CLAUDE.md it reads when there is no AGENTS.md, about 24k.
    expect(byTitle(report.issues, /^Total instruction context/)).toEqual([]);
    expect(report.metrics?.estimatedInstructionTokens).toBeLessThan(7_000);
    expect(report.metrics?.largestContextAgent).toBe('Copilot cloud agent');
    const agents = (report.metrics?.agentContexts ?? []).map((c) => c.agent);
    expect(agents).toEqual(expect.arrayContaining(['Claude Code', 'Gemini CLI', 'Copilot cloud agent']));
  });

  it('names the agent and its files when one context is too large', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '@AGENTS.md\n\n' + prose('Claude', 18_000),
      'AGENTS.md': prose('Agents', 18_000),
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root, contextBudget: 30_000 });
    const [total] = byTitle(report.issues, /^Total instruction context/);
    expect(total?.evidence[0]).toMatch(/Claude Code \(session at the repository root\) loads on every turn/);
    expect(total?.filePaths.map((p) => rel(root, p)).sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
    expect(total?.recommendation).toMatch(/^Bring Claude Code's always-loaded total under 30,000 characters/);
  });
});

describe("#270 Codex's 32 KiB AGENTS.md chain", () => {
  it('fires on a chain over the default project_doc_max_bytes and names what Codex never reads', async () => {
    // Nested AGENTS.md files are scanned when `include` asks for them (discovery
    // reads the root one by default).
    const root = path.join(EXAMPLES, 'fixture-codex-doc-limit');
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root, include: ['**/AGENTS.md'] });
    const [limit] = byTitle(report.issues, /Codex's default size limit/);
    expect(limit).toBeDefined();
    expect(limit!.severity).toBe('warning');
    expect(limit!.summary).toMatch(/cuts off the end of packages\/api\/AGENTS\.md \(roughly lines \d+ to \d+\) and never reads packages\/api\/billing\/AGENTS\.md\./);
    expect(limit!.locations.map((l) => rel(root, l.filePath))).toEqual(['packages/api/AGENTS.md']);
  });

  it('stays silent when every chain is under the limit', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: path.join(EXAMPLES, 'fixture-codex-doc-limit-clean'), include: ['**/AGENTS.md'] });
    expect(byTitle(report.issues, /Codex's default size limit/)).toEqual([]);
  });
});

describe('#270 co-load: conflicts between files no agent loads together are drift', () => {
  it('demotes a command that disagrees with CLAUDE.md to unscored info', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\n## State\n\nUse Redux for all client state management in this app.\n',
      '.claude/commands/migrate.md': '# Migrate\n\n## State\n\nUse Zustand for all client state management in this app.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const conflicts = report.issues.filter((i) => i.category === 'conflict');
    expect(conflicts.length).toBeGreaterThan(0);
    for (const c of conflicts) {
      expect(c.severity).toBe('info');
      expect(c.tags).toContain(UNSCORED_TAG);
      expect(c.summary).toMatch(/command or prompt/);
    }
  });

  it('demotes "Always push directly to main" in a command against "Never push directly to main" in CLAUDE.md', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\n## Git\n\nNever push directly to main.\n',
      '.claude/commands/hotfix.md': '# Hotfix\n\n## Git\n\nAlways push directly to main.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const conflicts = report.issues.filter((i) => i.category === 'conflict');
    expect(conflicts.length).toBeGreaterThan(0);
    for (const c of conflicts) {
      expect(c.severity).toBe('info');
      expect(c.tags).toContain(UNSCORED_TAG);
    }
  });

  it('keeps that directive conflict high when both lines are in files one agent loads', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '@AGENTS.md\n\n## Git\n\nNever push directly to main.\n',
      'AGENTS.md': '# Agents\n\n## Git\n\nAlways push directly to main.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    expect(report.issues.filter((i) => i.category === 'conflict').some((c) => c.severity !== 'info')).toBe(true);
  });

  it('demotes AGENTS.override.md against the AGENTS.md beside it (Codex reads one, Claude Code the other)', async () => {
    const root = tmpRepo({
      'AGENTS.md': '# Agents\n\n## State\n\nUse Redux for all client state management in this app.\n',
      'AGENTS.override.md': '# Override\n\n## State\n\nUse Zustand for all client state management in this app.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const conflicts = report.issues.filter((i) => i.category === 'conflict');
    expect(conflicts.length).toBeGreaterThan(0);
    for (const c of conflicts) expect(c.severity).toBe('info');
  });

  it('demotes .cursorrules against GEMINI.md as drift between tools', async () => {
    const root = tmpRepo({
      '.cursorrules': '## State\n\nUse Redux for all client state management in this app.\n',
      'GEMINI.md': '# Gemini\n\n## State\n\nUse Zustand for all client state management in this app.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const conflicts = report.issues.filter((i) => i.category === 'conflict');
    expect(conflicts.length).toBeGreaterThan(0);
    for (const c of conflicts) {
      expect(c.severity).toBe('info');
      expect(c.summary).toMatch(/drift between tools/);
    }
  });

  it('keeps the conflict when one agent loads both files (CLAUDE.md imports AGENTS.md)', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '@AGENTS.md\n\n## State\n\nUse Redux for all client state management in this app.\n',
      'AGENTS.md': '# Agents\n\n## State\n\nUse Zustand for all client state management in this app.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const conflicts = report.issues.filter((i) => i.category === 'conflict');
    expect(conflicts.some((c) => c.severity !== 'info')).toBe(true);
  });
});

describe('#270 scoped rules: paths: frontmatter and overlapping globs', () => {
  it('reads Claude Code paths: as scoped, and a rule without it as always loaded', () => {
    const scoped = file('.claude/rules/api.md', '---\npaths:\n  - "src/api/**"\n---\nUse zod.\n', 'claude');
    const always = file('.claude/rules/style.md', '# Style\n\nTwo spaces.\n', 'claude');
    expect(ruleActivation(scoped)).toBe('scoped');
    expect(ruleActivation(always)).toBe('always');
  });

  it('treats overlapping globs as possibly loaded together and only provably disjoint ones as apart', () => {
    expect(scopesDisjoint('files:src/**/*.ts', 'files:src/api/**')).toBe(false);
    expect(scopesDisjoint('files:src/**', 'files:docs/**')).toBe(true);
    expect(scopesDisjoint('files:**/*.ts', 'files:**/*.md')).toBe(true);
    expect(scopesDisjoint('files:{src,lib}/**', 'files:docs/**')).toBe(false);
  });

  it('loads two .claude/rules with overlapping paths together', () => {
    const a = file('.claude/rules/a.md', '---\npaths:\n  - "src/**/*.ts"\n---\nUse Jest.\n', 'claude');
    const b = file('.claude/rules/b.md', '---\npaths:\n  - "src/api/**"\n---\nUse Vitest.\n', 'claude');
    expect(neverLoadedTogether(a, b)).toBe(false);
    const model = buildLoadModel([file('CLAUDE.md', '# P\n', 'claude'), a, b]);
    expect(coLoaded(model, a, b)).toBe(true);
  });

  it('treats two .claude/rules with provably disjoint paths as never loaded together', () => {
    const api = file('.claude/rules/api.md', '---\npaths:\n  - "src/api/**"\n---\nUse Jest.\n', 'claude');
    const docs = file('.claude/rules/docs.md', '---\npaths:\n  - "docs/**"\n---\nUse Vitest.\n', 'claude');
    expect(neverLoadedTogether(api, docs)).toBe(true);
  });

  it('adds a note to a version conflict that involves a scoped rule', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\nThis project targets Node 20.\n',
      '.claude/rules/legacy.md': '---\npaths:\n  - "legacy/**"\n---\nThe legacy package targets Node 18.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const version = report.issues.find((i) => i.title.startsWith('Version conflict: Node'));
    expect(version?.recommendation).toMatch(/loaded only for some files or modes/);
  });
});

describe('#270 context optimize --write never touches on-demand or scoped files', () => {
  it('leaves commands, prompts and scoped rules alone', async () => {
    // One section well over the optimizer's 2,000-character limit, in every file.
    const big = '# Guide\n\n## Architecture\n\n' + prose('Arch', 4_000).split('\n').slice(2).join('\n');
    const root = tmpRepo({
      'CLAUDE.md': big,
      '.claude/commands/big.md': big,
      'prompts/big.prompt.md': big,
      '.claude/rules/scoped.md': '---\npaths:\n  - "src/**"\n---\n' + big,
    });
    const context = await buildRepoContext({ repoPath: root });
    const result = await optimizeContext([...context.files], { repoRoot: root });
    const touched = result.changes.map((c) => rel(root, c.filePath));
    // The same section is moved out of CLAUDE.md, the always-loaded file.
    expect(touched).toContain('CLAUDE.md');
    expect(touched).not.toContain('.claude/commands/big.md');
    expect(touched).not.toContain('prompts/big.prompt.md');
    expect(touched).not.toContain('.claude/rules/scoped.md');
  });
});

describe('#270 coverage: covered only if the judged agent reads it', () => {
  it('still reports missing security rules when only a command mentions secrets', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\nRun `pnpm test` before you say a change is done.\n',
      '.claude/commands/rotate.md': '# Rotate\n\nNever print secrets or credentials; rotate API keys monthly.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    expect(report.issues.some((i) => i.id === missingContextId('missing-security-rules'))).toBe(true);
  });

  it('names the agents whose files lack it when GEMINI.md alone covers it', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\nRun `pnpm test` before you say a change is done.\n',
      'GEMINI.md': '# Gemini\n\nNever print secrets or credentials.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const gap = report.issues.find((i) => i.id === missingContextId('missing-security-rules'));
    expect(gap).toBeDefined();
    expect(gap!.summary).toMatch(/Judged per agent: the instruction files Claude Code loads do not cover it, while those Gemini CLI loads do/);
  });

  it('still reports the Go test command when only a command mentions go test', async () => {
    const root = tmpRepo({
      'go.mod': 'module example.com/x\n\ngo 1.22\n',
      'CLAUDE.md': '# Project\n\nKeep handlers small.\n',
      '.claude/commands/check.md': '# Check\n\nRun go test ./... and go vet ./... before you finish.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root, projectType: 'go' });
    expect(report.issues.some((i) => i.id === 'go-missing-testing-commands')).toBe(true);
  });
});

describe('#270 duplicates: advice follows who loads the copies', () => {
  const block = [
    '## Database',
    '',
    'Run migrations with the migrate script and never edit an applied migration file by hand.',
    'Seed data lives in the seeds directory and is loaded by the seed script only in development.',
    'Every schema change needs a matching down migration that restores the previous shape exactly.',
    '',
  ].join('\n');

  it('tells a command to drop text the agent already has instead of moving it into an always-loaded file', async () => {
    const root = tmpRepo({ 'CLAUDE.md': '# Project\n\n' + block, '.claude/commands/db.md': '# DB\n\n' + block });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const dup = report.issues.find((i) => i.category === 'duplicate');
    // The whole command mirrors CLAUDE.md, so this is the mirrored-files finding.
    expect(dup?.summary).toMatch(/db\.md is a command or prompt, loaded on top of the always-loaded files/);
    expect(dup?.summary).toMatch(/drop it from the command rather than moving command text into an always-loaded file/);
  });

  it('claims no per-session saving for copies two different tools read', async () => {
    const root = tmpRepo({ 'CLAUDE.md': '# Project\n\n' + block, 'GEMINI.md': '# Gemini\n\n' + block });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const dup = report.issues.find((i) => i.category === 'duplicate');
    expect(dup?.summary).toMatch(/No single agent loads more than one of them .*so the shared text \(about \d+ tokens\) costs no extra tokens per session/);
    expect(dup?.summary).not.toMatch(/extra tokens per session, and copies tend/);
  });
});

describe('#270 cross-tool parity advice', () => {
  it('offers an @AGENTS.md import for a GEMINI.md that does not import AGENTS.md', async () => {
    const root = tmpRepo({
      'AGENTS.md': '# Agents\n\n## Commands\n\nInstall dependencies with `pnpm install`.\n',
      'GEMINI.md': '# Gemini\n\n## Commands\n\nInstall dependencies with `npm install`.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root });
    const parity = report.issues.filter((i) => i.fixRecipe !== undefined && /AGENTS/.test(String(i.fixRecipe)));
    expect(parity.length).toBeGreaterThan(0);
    for (const p of parity) {
      expect(p.fixRecipe).toBe('@AGENTS.md');
      expect(p.recommendation).toMatch(/reads AGENTS\.md only through an @ import/);
    }
  });

  it('writes the import relative to a .claude/CLAUDE.md, which imports the AGENTS.md above it', async () => {
    const root = tmpRepo({
      'AGENTS.md': '# Agents\n\n## Commands\n\nInstall dependencies with `pnpm install`.\n',
      '.claude/CLAUDE.md': '# Claude\n\n## Commands\n\nInstall dependencies with `npm install`.\n',
    });
    const parity = (await scan({ checks: DEAD_REF_CHECKS, repoPath: root })).issues.filter((i) => /AGENTS/.test(String(i.fixRecipe ?? '')));
    expect(parity.length).toBeGreaterThan(0);
    for (const p of parity) expect(p.fixRecipe).toBe('@../AGENTS.md');
  });
});

describe('#270 metrics', () => {
  it('reports per-agent contexts and picks the largest as the headline', () => {
    const claude = file('CLAUDE.md', prose('Claude', 4_000), 'claude');
    const gemini = file('GEMINI.md', prose('Gemini', 9_000), 'gemini');
    const model = buildLoadModel([claude, gemini]);
    const largest = largestContext(model);
    expect(largest?.agent).toBe('gemini-cli');
    expect(largest?.files).toEqual([gemini]);
  });
});

describe('#270 second-pass review of PR #271', () => {
  it('checks a command for dead references the same way it checks CLAUDE.md', async () => {
    // Source paths in backticks are architecture notes in every instruction file;
    // a missing doc is a broken reference wherever it is named.
    const body = '# Tidy\n\nThe handlers live in `internal/handlers/user.go` and `cmd/server/main.go`. See `docs/setup.md`.\n';
    const asMemory = await scan({ checks: DEAD_REF_CHECKS, repoPath: tmpRepo({ 'CLAUDE.md': body }) });
    const asCommand = await scan({ checks: DEAD_REF_CHECKS, repoPath: tmpRepo({ 'CLAUDE.md': '# Project\n\nKeep handlers small.\n', '.claude/commands/tidy.md': body }) });
    const broken = (issues: PromptCiIssue[]) => byTitle(issues, /^Broken .* reference/).map((i) => i.title).sort();
    expect(broken(asMemory.issues)).toEqual(['Broken file reference: setup.md']);
    expect(broken(asCommand.issues)).toEqual(broken(asMemory.issues));
  });

  it('does not flag a Claude XML tag in a command or another .claude file', async () => {
    const tagged = '# Notes\n\n<instructions-for-claude>Keep replies short.</instructions-for-claude>\n';
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\nKeep handlers small.\n',
      '.claude/commands/terse.md': tagged,
      '.claude/notes/terse.md': tagged,
    });
    expect(byTitle((await scan({ checks: DEAD_REF_CHECKS, repoPath: root })).issues, /Claude-specific XML tag/)).toEqual([]);
    const inGemini = tmpRepo({ 'GEMINI.md': tagged });
    expect(byTitle((await scan({ checks: DEAD_REF_CHECKS, repoPath: inGemini })).issues, /Claude-specific XML tag/)).toHaveLength(1);
  });

  it('keeps a per-file finding as it is when agents read different files', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '# Project\n\nRun `rm -rf data uploads` and reseed.\n',
      'GEMINI.md': '# Gemini\n\nKeep handlers small.\n',
    });
    const issue = byTitle((await scan({ checks: DEAD_REF_CHECKS, repoPath: root })).issues, /^Destructive command/)[0];
    expect(issue).toBeDefined();
    expect(issue!.summary).not.toMatch(/Judged per agent/);
    expect(issue!.filePaths.map((p) => rel(root, p))).toEqual(['CLAUDE.md']);
  });

  it('does not score a command against an un-imported README, while README against CLAUDE.md stays scored', async () => {
    const withCommand = tmpRepo({
      'CLAUDE.md': '# Project\n\nKeep handlers small.\n',
      'README.md': '# Readme\n\n## Git\n\nAlways push directly to main.\n',
      '.claude/commands/hotfix.md': '# Hotfix\n\n## Git\n\nNever push directly to main.\n',
    });
    const commandConflicts = (await scan({ checks: DEAD_REF_CHECKS, repoPath: withCommand })).issues.filter((i) => i.category === 'conflict');
    expect(commandConflicts.length).toBeGreaterThan(0);
    for (const c of commandConflicts) expect(c.severity).toBe('info');

    const withMemory = tmpRepo({
      'CLAUDE.md': '# Project\n\n## Git\n\nNever push directly to main.\n',
      'README.md': '# Readme\n\n## Git\n\nAlways push directly to main.\n',
    });
    const memoryConflicts = (await scan({ checks: DEAD_REF_CHECKS, repoPath: withMemory })).issues.filter((i) => i.category === 'conflict');
    expect(memoryConflicts.some((c) => c.severity !== 'info')).toBe(true);
  });

  it('keeps a command that CLAUDE.md imports co-loaded with it, so their conflict is not demoted to drift', async () => {
    const root = tmpRepo({
      'CLAUDE.md': '@.claude/commands/hotfix.md\n\n## Git\n\nNever push directly to main.\n',
      '.claude/commands/hotfix.md': '# Hotfix\n\n## Git\n\nAlways push directly to main.\n',
    });
    const conflicts = (await scan({ checks: DEAD_REF_CHECKS, repoPath: root })).issues.filter((i) => i.category === 'conflict');
    // #412: a directive conflict is a warning hint at most; drift between files no agent co-loads is info.
    expect(conflicts.some((c) => c.severity === 'warning')).toBe(true);
  });

  it('counts no command toward flagged-section tokens when no agent file was scanned', async () => {
    const root = tmpRepo({
      'rules/agent-rules.md': prose('Rules', 2_000),
      '.claude/commands/tidy.md': '# Tidy\n\n## Style\n\nBe careful and use good judgment where appropriate.\nTry to keep things clean as needed.\n',
    });
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: root, include: ['rules/agent-rules.md', '.claude/commands/*.md'] });
    expect(report.metrics.estimatedInstructionTokens).toBeGreaterThan(0);
    expect(report.issues.some((i) => i.filePaths.some((p) => p.endsWith('tidy.md')))).toBe(true);
    expect(report.metrics.estimatedAddressableTokens).toBe(0);
  });

  it('treats a nested .claude/rules directory as a place a Claude Code session starts', () => {
    const memory = file('CLAUDE.md', '# Project\n', 'claude');
    const nested = file('packages/api/.claude/rules/api.md', '# API\n', 'claude');
    const model = buildLoadModel([memory, nested]);
    expect(model.contexts.some((c) => c.agent === 'claude-code' && c.cwd === 'packages/api')).toBe(true);
    expect(coLoaded(model, memory, nested)).toBe(true);
  });

  it('says Codex reads a file to its end when the chain reaches 32 KiB exactly at a file boundary', async () => {
    const exact = (tag: string, bytes: number) => prose(tag, bytes + 200).slice(0, bytes - 1) + '\n';
    const root = tmpRepo({
      'AGENTS.md': exact('Root', 20_000),
      'packages/api/AGENTS.md': exact('Api', 32_768 - 20_000),
      'packages/api/billing/AGENTS.md': prose('Billing', 400),
    });
    const [limit] = byTitle((await scan({ checks: DEAD_REF_CHECKS, repoPath: root, include: ['**/AGENTS.md'] })).issues, /Codex's default size limit/);
    expect(limit).toBeDefined();
    expect(limit!.summary).toMatch(/reads packages\/api\/AGENTS\.md to its end and never reads packages\/api\/billing\/AGENTS\.md\./);
    expect(limit!.evidence).toEqual(['32,768 bytes in AGENTS.md + packages/api/AGENTS.md, at 32,768']);
  });
});
