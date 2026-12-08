/**
 * #272: per-agent always-loaded totals count `@` imports discovery did not find,
 * and the skill and command descriptions an agent lists every turn.
 *
 * Fixtures: examples/fixture-load-undercount (both kinds of extra text) and
 * examples/fixture-load-undercount-clean (nothing extra to count).
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRepoContext } from '../src/repo-context.js';
import { CODEX_SKILL_LISTING_MAX_CHARS, largestContext, listingChars, SKILL_LISTING_MAX_CHARS } from '../src/load-model.js';
import type { AgentContext } from '../src/load-model.js';
import { fileIdPath } from '../src/finding-id.js';
import { scan } from '../src/scan.js';
import type { InstructionFile } from '../src/types.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-undercount-'));
  tmpDirs.push(root);
  for (const [p, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), body);
  }
  return root;
}

async function contextsOf(root: string): Promise<AgentContext[]> {
  return (await buildRepoContext({ repoPath: root })).loadModel!.contexts;
}

const sumTokens = (files: readonly InstructionFile[]) => files.reduce((s, f) => s + f.estimatedTokens, 0);
const sumChars = (files: readonly InstructionFile[]) => files.reduce((s, f) => s + f.charCount, 0);
const skill = (description: string, extra = '') => `---\nname: s\ndescription: ${description}\n${extra}---\n\nBody text that loads only when invoked.\n`;

describe('load model extras: fixtures (#272)', () => {
  it('fixture-load-undercount counts the imported notes and the listed descriptions', async () => {
    const root = path.join(EXAMPLES, 'fixture-load-undercount');
    const context = await buildRepoContext({ repoPath: root });
    const ctx = largestContext(context.loadModel!)!;
    expect(ctx.agent).toBe('claude-code');
    expect(ctx.files.map(fileIdPath)).toEqual(['CLAUDE.md']);
    expect(ctx.external!.map(fileIdPath)).toEqual(['docs/architecture.md']);
    const listed = 'Deploy the staging build when the user asks to ship a change.'.length + 'Review the current diff for correctness bugs.'.length;
    expect(ctx.listingChars).toBe(listed);
    expect(ctx.chars).toBe(sumChars(ctx.files) + sumChars(ctx.external!) + listed);
    expect(ctx.tokens).toBe(sumTokens(ctx.files) + sumTokens(ctx.external!) + Math.round(listed / 4));
    expect(context.metrics.estimatedInstructionTokens).toBe(ctx.tokens);
    expect(context.metrics.instructionFileCount).toBe(2);
    expect(context.metrics.largestInstructionFiles!.map((f) => path.basename(f.path)).sort()).toEqual(['CLAUDE.md', 'architecture.md']);
    // Counted, never scanned: no detector reads the imported notes as instructions.
    expect(context.files.map(fileIdPath)).not.toContain('docs/architecture.md');
  });

  it('fixture-load-undercount-clean adds nothing: the imported AGENTS.md is scanned and counted once', async () => {
    const context = await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-load-undercount-clean') });
    const ctx = largestContext(context.loadModel!)!;
    expect(ctx.external).toBeUndefined();
    expect(ctx.listingChars).toBeUndefined();
    expect(ctx.files.map(fileIdPath).sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
    expect(ctx.tokens).toBe(sumTokens(ctx.files));
  });

  it('the total finding names what it counts besides the scanned files', async () => {
    const big = 'Keep request handlers thin and test every branch. '.repeat(1200);
    const report = await scan({ repoPath: repo({ 'CLAUDE.md': '# X\n\nRun `pnpm test`.\n\n@docs/big.md\n', 'docs/big.md': big }) });
    const total = report.issues.find((i) => i.id === 'context-bloat-total');
    expect(total?.evidence[0]).toContain('including 1 imported file outside the scan (docs/big.md)');
  });

  it('names an unscanned import in the total advice and locations when it is among the largest files (#319)', async () => {
    const big = 'Keep request handlers thin and test every branch. '.repeat(1200);
    const report = await scan({ repoPath: repo({ 'CLAUDE.md': '# X\n\nRun `pnpm test`.\n\n@docs/big.md\n', 'docs/big.md': big }) });
    const total = report.issues.find((i) => i.id === 'context-bloat-total')!;
    expect(total.recommendation).toMatch(/starting with the largest files: docs\/big\.md \([\d,]+ characters, imported, not scanned\), CLAUDE\.md/);
    expect(total.filePaths.map((p) => path.basename(p)).sort()).toEqual(['CLAUDE.md', 'big.md']);
  });
});

describe('load model extras: imports outside discovery (#272)', () => {
  it('follows imports only from files an agent loads every turn, not from a README nothing imports (#319)', async () => {
    const contexts = await contextsOf(repo({ 'CLAUDE.md': '# X\n\nRun `pnpm test`.\n', 'README.md': '# Readme\n\n@docs/readme-notes.md\n', 'docs/readme-notes.md': 'notes\n' }));
    expect(contexts.every((c) => c.external === undefined)).toBe(true);
    // Imported by CLAUDE.md, the README is loaded, so its own import is followed.
    const imported = await contextsOf(repo({ 'CLAUDE.md': '# X\n\n@README.md\n', 'README.md': '# Readme\n\n@docs/readme-notes.md\n', 'docs/readme-notes.md': 'notes\n' }));
    expect(imported.find((c) => c.agent === 'claude-code')!.external!.map(fileIdPath)).toEqual(['docs/readme-notes.md']);
  });

  it('follows an import chain from an unscanned file, up to Claude Code\'s four hops', async () => {
    const files: Record<string, string> = { 'CLAUDE.md': '# X\n\n@docs/a.md\n' };
    const chain = ['a', 'b', 'c', 'd', 'e'];
    chain.forEach((n, i) => (files[`docs/${n}.md`] = `# ${n}\n${i + 1 < chain.length ? `@${chain[i + 1]}.md\n` : ''}`));
    const claude = (await contextsOf(repo(files))).find((c) => c.agent === 'claude-code')!;
    expect(claude.external!.map(fileIdPath)).toEqual(['docs/a.md', 'docs/b.md', 'docs/c.md', 'docs/d.md']);
  });

  it('reads nothing outside the root, under an excluded path, or that is not a file', async () => {
    const root = repo({ 'CLAUDE.md': '# X\n\n@../outside.md\n@private/notes.md\n@docs/\n@missing.md\n', 'private/notes.md': 'secret notes\n', 'docs/x.md': 'x\n' });
    fs.writeFileSync(path.join(path.dirname(root), 'outside.md'), 'outside\n');
    tmpDirs.push(path.join(path.dirname(root), 'outside.md'));
    const context = await buildRepoContext({ repoPath: root, exclude: ['private'] });
    expect(largestContext(context.loadModel!)!.external).toBeUndefined();
  });

  it('does not add imports to agents that do not expand them (Codex)', async () => {
    const contexts = await contextsOf(repo({ 'AGENTS.md': '# X\n\n@docs/notes.md\n', 'docs/notes.md': 'notes\n' }));
    expect(contexts.find((c) => c.agent === 'codex')!.external).toBeUndefined();
    expect(contexts.find((c) => c.agent === 'claude-code')!.external!.map(fileIdPath)).toEqual(['docs/notes.md']);
  });
});

describe('load model extras: skill and command listings (#272)', () => {
  it('counts description and when_to_use, capped per entry, and skips opted-out or undescribed entries', () => {
    const f = (content: string) => ({ content } as InstructionFile);
    expect(listingChars(f(skill('Do the thing.')))).toBe('Do the thing.'.length);
    expect(listingChars(f(skill('Do the thing.', 'when_to_use: When asked.\n')))).toBe('Do the thing. When asked.'.length);
    expect(listingChars(f(skill('x'.repeat(5000))))).toBe(SKILL_LISTING_MAX_CHARS);
    expect(listingChars(f(skill('Do the thing.', 'disable-model-invocation: true\n')))).toBe(0);
    expect(listingChars(f('# No frontmatter\n'))).toBe(0);
  });

  it('reads the frontmatter edge cases as no listing (#319)', () => {
    const f = (content: string) => ({ content } as InstructionFile);
    expect(listingChars(f(skill('Do the thing.', 'disable-model-invocation: "true"\n')))).toBe(0);
    expect(listingChars(f(skill('Do the thing.', "disable-model-invocation: 'True'\n")))).toBe(0);
    expect(listingChars(f(skill('Do the thing.', 'disable-model-invocation: false\n')))).toBe('Do the thing.'.length);
    // An unclosed block or an unterminated quoted string does not parse as frontmatter.
    expect(listingChars(f('---\nname: s\ndescription: Do the thing.\n\nBody text.\n'))).toBe(0);
    expect(listingChars(f(skill('"Do the thing.')))).toBe(0);
    expect(listingChars(f(skill('"Do the thing."')))).toBe('Do the thing.'.length);
  });

  it('counts when_to_use for Claude Code only (#319)', () => {
    const file = { content: skill('Do the thing.', 'when_to_use: When asked.\n') } as InstructionFile;
    expect(listingChars(file, 'claude-code')).toBe('Do the thing. When asked.'.length);
    expect(listingChars(file, 'gemini-cli')).toBe('Do the thing.'.length);
    expect(listingChars(file, 'codex')).toBe('Do the thing.'.length);
  });

  it('caps the Codex listing at its default budget (#319)', async () => {
    const files: Record<string, string> = { 'AGENTS.md': '# X\n' };
    for (let i = 0; i < 8; i++) files[`.agents/skills/s${i}/SKILL.md`] = skill('d'.repeat(1500));
    const codex = (await contextsOf(repo(files))).find((c) => c.agent === 'codex')!;
    expect(codex.listingChars).toBe(CODEX_SKILL_LISTING_MAX_CHARS);
    expect(codex.chars).toBe(sumChars(codex.files) + CODEX_SKILL_LISTING_MAX_CHARS);
    expect(codex.tokens).toBe(Math.round(sumChars(codex.files) / 4) + CODEX_SKILL_LISTING_MAX_CHARS / 4);
  });

  it('lists Claude Code skills and commands for Claude Code only, and .agents/skills for Gemini CLI and Codex', async () => {
    const contexts = await contextsOf(
      repo({
        'CLAUDE.md': '# X\n',
        'GEMINI.md': '# X\n',
        'AGENTS.md': '# X\n',
        '.claude/skills/one/SKILL.md': skill('Claude skill.'),
        '.claude/commands/two.md': '---\ndescription: Claude command.\n---\n\nBody.\n',
        '.agents/skills/three/SKILL.md': skill('Shared skill.'),
      }),
    );
    expect(contexts.find((c) => c.agent === 'claude-code')!.listingChars).toBe('Claude skill.'.length + 'Claude command.'.length);
    expect(contexts.find((c) => c.agent === 'gemini-cli')!.listingChars).toBe('Shared skill.'.length);
    // #319: Codex lists `.agents/skills` (learn.chatgpt.com/docs/build-skills).
    expect(contexts.find((c) => c.agent === 'codex')!.listingChars).toBe('Shared skill.'.length);
  });
});
