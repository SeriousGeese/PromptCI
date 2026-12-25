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
import { calibrateTokens } from '../src/token-calibration.js';
import { generateSarifReport } from '../src/sarif.js';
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
    // #625: the load model counts characters ÷ 4; the headline applies Claude Code's token factor.
    expect(context.metrics.estimatedInstructionTokens).toBe(calibrateTokens(ctx.tokens, 'claude-code'));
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

  it('locates an unscanned import in SARIF and still lets the scanned file suppress the total (#330)', async () => {
    const big = 'Keep request handlers thin and test every branch. '.repeat(1200);
    const files = { 'CLAUDE.md': '# X\n\nRun `pnpm test`.\n\n@docs/big.md\n', 'docs/big.md': big };
    const report = await scan({ repoPath: repo(files) });
    const sarif = JSON.parse(generateSarifReport(report, '0.0.0')) as {
      runs: Array<{ results: Array<{ ruleId: string; message: { text: string }; locations: Array<{ physicalLocation: { artifactLocation: { uri: string } } }> }> }>;
    };
    const result = sarif.runs[0]!.results.find((r) => r.ruleId === 'context_bloat' && r.message.text.startsWith('Total is'))!;
    expect(result.locations.map((l) => l.physicalLocation.artifactLocation.uri).sort()).toEqual(['CLAUDE.md', 'docs/big.md']);
    // An annotation in the scanned importer suppresses it; the unscanned file is never read for annotations.
    const suppressed = await scan({
      repoPath: repo({ ...files, 'CLAUDE.md': '<!-- promptci-ignore: context_bloat reason: the imported notes are intentional -->\n' + files['CLAUDE.md'] }),
    });
    expect(suppressed.issues.find((i) => i.id === 'context-bloat-total')).toBeUndefined();
    const inImport = await scan({
      repoPath: repo({ ...files, 'docs/big.md': '<!-- promptci-ignore: context_bloat reason: intentional -->\n' + big }),
    });
    expect(inImport.issues.find((i) => i.id === 'context-bloat-total')).toBeDefined();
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

  it('follows the imports of a scanned file the chain reaches, in the same hop count (#330)', async () => {
    const contexts = await contextsOf(
      repo({
        'CLAUDE.md': '# X\n\n@docs/a.md\n',
        'docs/a.md': '# a\n@b.md\n',
        'docs/b.md': '# b\n@../README.md\n',
        'README.md': '# Readme\n\n@docs/c.md\n',
        'docs/c.md': '# c\n@d.md\n',
        'docs/d.md': '# d, hop 5: past Claude Code\'s four\n',
      }),
    );
    const claude = contexts.find((c) => c.agent === 'claude-code')!;
    expect(claude.external!.map(fileIdPath)).toEqual(['docs/a.md', 'docs/b.md', 'docs/c.md']);
    expect(claude.files.map(fileIdPath)).toContain('README.md');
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

  it('reads CRLF and BOM skill files like LF ones (#330)', () => {
    const f = (content: string) => ({ content } as InstructionFile);
    const lf = skill('Do the thing.', 'when_to_use: When asked.\n');
    const expected = 'Do the thing. When asked.'.length;
    expect(listingChars(f(lf.replace(/\n/g, '\r\n')))).toBe(expected);
    expect(listingChars(f('\uFEFF' + lf))).toBe(expected);
    expect(listingChars(f('\uFEFF' + lf.replace(/\n/g, '\r\n')))).toBe(expected);
    expect(listingChars(f(skill('Do the thing.', 'disable-model-invocation: true\n').replace(/\n/g, '\r\n')))).toBe(0);
  });

  it('reads a description folded over continuation lines, quoted or plain (#330)', () => {
    const f = (content: string) => ({ content } as InstructionFile);
    const full = 'Deploy the staging build when the user asks to ship.';
    expect(listingChars(f(skill('"Deploy the staging build\n  when the user asks to ship."')))).toBe(full.length);
    expect(listingChars(f(skill("'Deploy the staging build\n  when the user asks to ship.'")))).toBe(full.length);
    expect(listingChars(f(skill('Deploy the staging build\n  when the user asks to ship.')))).toBe(full.length);
    expect(listingChars(f(skill('Deploy the staging build\n  when the user asks to ship.', 'when_to_use: Ship\n  requests.\n')))).toBe(`${full} Ship requests.`.length);
    // Still unterminated after its continuation lines: YAML rejects it.
    expect(listingChars(f(skill('"Deploy the staging build\n  when the user asks to ship.')))).toBe(0);
    // A block scalar and a one-line value are read as before.
    expect(listingChars(f(skill('>\n  Deploy the staging build\n  when the user asks to ship.')))).toBe(full.length);
    expect(listingChars(f(skill('Do the thing.')))).toBe('Do the thing.'.length);
  });

  it('reads yes / on / 1 in any letter case as an opt-out of model invocation (#330)', () => {
    const f = (content: string) => ({ content } as InstructionFile);
    for (const v of ['yes', 'Yes', 'YES', 'on', 'On', '"yes"', "'ON'", '1', '"1"', 'TRUE', 'True']) {
      expect(listingChars(f(skill('Do the thing.', `disable-model-invocation: ${v}\n`)))).toBe(0);
    }
    for (const v of ['no', 'off', 'false', '0', 'No', 'OFF']) {
      expect(listingChars(f(skill('Do the thing.', `disable-model-invocation: ${v}\n`)))).toBe('Do the thing.'.length);
    }
  });

  it('caps each entry at 1,536 characters for Claude Code only (#330)', () => {
    const file = { content: skill('d'.repeat(2000)) } as InstructionFile;
    expect(listingChars(file, 'claude-code')).toBe(SKILL_LISTING_MAX_CHARS);
    expect(listingChars(file, 'codex')).toBe(2000);
    expect(listingChars(file, 'gemini-cli')).toBe(2000);
  });

  it('reads quoted-scalar escapes, a comment after the closing quote, and a comment that ends a plain value (#330)', () => {
    const f = (content: string) => ({ content } as InstructionFile);
    expect(listingChars(f(skill('"a \\"q\\" b"')))).toBe('a "q" b'.length);
    expect(listingChars(f(skill("'it''s here'")))).toBe("it's here".length);
    expect(listingChars(f(skill('"tab\\there \\u00e9"')))).toBe('tab\there \u00e9'.length);
    expect(listingChars(f(skill('"abc" # a comment')))).toBe(3);
    expect(listingChars(f(skill("'abc'   # a comment")))).toBe(3);
    expect(listingChars(f(skill('"abc" trailing text')))).toBe(0);
    expect(listingChars(f(skill('"ends in an escaped quote\\"')))).toBe(0);
    // A comment line or an inline comment ends a plain multi-line value.
    expect(listingChars(f(skill('Deploy the build\n  # not part of it\n  nor this')))).toBe('Deploy the build'.length);
    expect(listingChars(f(skill('Deploy the build\n  when asked # note\n  nor this')))).toBe('Deploy the build when asked'.length);
    expect(listingChars(f(skill('Deploy the build # note\n  nor this')))).toBe('Deploy the build'.length);
    // Inside quotes a # is text.
    expect(listingChars(f(skill('"Deploy # the\n  build"')))).toBe('Deploy # the build'.length);
  });

  it('reads a bad hex escape as no listing instead of throwing (#330)', () => {
    const f = (content: string) => ({ content } as InstructionFile);
    for (const d of ['"\\U00110000"', '"\\UFFFFFFFF"', '"\\u12"', '"\\xZZ"', '"\\u12G4"']) {
      expect(() => listingChars(f(`---\nname: x\ndescription: ${d}\n---\n`))).not.toThrow();
      expect(listingChars(f(`---\nname: x\ndescription: ${d}\n---\n`))).toBe(0);
    }
    // The top of the range and a lone surrogate are one code point each.
    expect(listingChars(f('---\nname: x\ndescription: "\\U0010FFFF"\n---\n'))).toBe(2);
    expect(listingChars(f('---\nname: x\ndescription: "a\\uD800b"\n---\n'))).toBe(3);
    expect(listingChars(f('---\nname: x\ndescription: "\\u00e9\\x41"\n---\n'))).toBe(2);
  });

  it('needs whitespace before a comment after the closing quote, and folds blank lines to newlines (#330)', () => {
    const f = (content: string) => ({ content } as InstructionFile);
    expect(listingChars(f(skill('"abc"#c')))).toBe(0);
    expect(listingChars(f(skill('"abc" #c')))).toBe(3);
    // One blank line folds to one newline in place of the space; two to two.
    expect(listingChars(f(skill('"foo\n\n  bar"')))).toBe('foo\nbar'.length);
    expect(listingChars(f(skill('"foo\n\n\n  bar"')))).toBe('foo\n\nbar'.length);
    expect(listingChars(f(skill('foo\n\n\n  bar')))).toBe('foo\n\nbar'.length);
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

  it('lists a discovered .gemini/skills skill for Gemini CLI only', async () => {
    const contexts = await contextsOf(
      repo({
        'CLAUDE.md': '# X\n',
        'GEMINI.md': '# X\n',
        'AGENTS.md': '# X\n',
        '.gemini/skills/four/SKILL.md': skill('Gemini skill.'),
      }),
    );
    expect(contexts.find((c) => c.agent === 'gemini-cli')!.listingChars).toBe('Gemini skill.'.length);
    expect(contexts.find((c) => c.agent === 'claude-code')!.listingChars ?? 0).toBe(0);
    expect(contexts.find((c) => c.agent === 'codex')!.listingChars ?? 0).toBe(0);
  });
});
