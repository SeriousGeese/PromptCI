/**
 * `context optimize` and Codex's byte limit.
 *
 * Codex reads only the first 32 KiB of its AGENTS.md chain (`project_doc_max_bytes`). Since the
 * rules of a section stay in place when it moves (#622), a file made of many small sections, or of
 * rules, can still be over that limit after the usual moves. Then more text that is not a rule
 * moves, the section with the most of it first, until the chain fits. A rule never moves. When
 * the chain still does not fit, the result names each directive Codex does not read.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { optimizeContext, type OptimizeResult } from '../src/context-optimizer.js';
import { parseSections, scanFiles, scanFilesWithAliases } from '../src/scanner.js';
import { extractDirectives } from '../src/directives.js';
import { checkDirectivesKept } from '../src/directive-check.js';
import { buildLoadModel, codexCutOff, CODEX_PROJECT_DOC_MAX_BYTES as LIMIT } from '../src/load-model.js';
import type { InstructionFile } from '../src/types.js';
import { isPointerLine, type KeepUnit } from '../src/section-split.js';
import { canSymlink, trySymlink } from './ai-config-helpers.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

async function optimizeRepo(repoRoot: string, keep?: KeepUnit) {
  const files = await scanFiles({ repoPath: repoRoot });
  const result = await optimizeContext(files, { repoRoot, ...(keep ? { keep } : {}) });
  const agents = path.join(repoRoot, 'AGENTS.md');
  const original = fs.existsSync(agents) ? fs.readFileSync(agents, 'utf-8') : '';
  const rewritten = result.changes.find((c) => c.filePath === agents)?.newContent ?? original;
  return { repoRoot, files, agents, original, rewritten, result };
}

function withRepo<T>(files: Record<string, string>, run: (root: string) => Promise<T>): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-optimize-limit-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content, 'utf-8');
  }
  return run(root).finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

function writeChanges(result: OptimizeResult): void {
  for (const change of result.changes) {
    fs.mkdirSync(path.dirname(change.filePath), { recursive: true });
    fs.writeFileSync(change.filePath, change.newContent, 'utf-8');
  }
}

/**
 * The directives of a file, as `kind: text`, in order. A pointer this tool wrote is left out: the
 * classifier reads its "Read it when ..." as an instruction, and it is no rule of the author's.
 */
function directivesOf(content: string): string[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  return extractDirectives('AGENTS.md', lines.join('\n'))
    .filter((d) => !isPointerLine(lines[d.line - 1]!))
    .map((d) => `${d.kind}: ${d.normalized}`);
}

/** The bytes of each section of a file, by heading. */
function sectionBytes(content: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const sec of parseSections(content, 'AGENTS.md')) if (sec.heading) out.set(sec.heading, bytes(sec.text));
  return out;
}

/** Sentences that are no rule, each different, `count` of them. */
function prose(count: number, tag: string): string {
  return Array.from({ length: count }, (_, i) => `The ${tag} queue number ${i + 1} was rebuilt after the second quay opened.`).join(' ');
}

describe('context optimize: a file over Codex\'s byte limit is brought under it by moving text that is no rule', () => {
  const FIXTURE = path.join(EXAMPLES, 'fixture-optimize-codex-limit');

  it('fixture-optimize-codex-limit: the file is over the limit and no section is large or volatile', async () => {
    const { original, files } = await optimizeRepo(FIXTURE);
    expect(bytes(original)).toBeGreaterThan(LIMIT);
    const agents = files.find((f) => f.path.endsWith('AGENTS.md'))!;
    expect(Math.max(...agents.sections.map((s) => s.text.length))).toBeLessThan(2000);
    const codex = buildLoadModel(files).contexts.find((c) => c.agent === 'codex')!;
    expect(codex.chainBytes).toBe(bytes(original));
  });

  it('fixture-optimize-codex-limit: moves sections until the file fits, and reports it', async () => {
    const { agents, original, rewritten, result } = await optimizeRepo(FIXTURE);

    expect(bytes(rewritten)).toBeLessThanOrEqual(LIMIT);
    expect(result.codexLimits).toEqual([
      {
        cwd: '',
        files: [agents],
        limitBytes: LIMIT,
        bytesOnDisk: bytes(original),
        bytesBefore: bytes(original),
        bytesAfter: bytes(rewritten),
        sectionsMoved: result.sections.length,
        directivesPastLimit: [],
      },
    ]);
    expect(result.sections.length).toBeGreaterThan(0);
    for (const section of result.sections) {
      expect(section.trigger).toBe('limit');
      expect(['moved', 'split']).toContain(section.outcome);
      expect(section.movedDirectives).toBe(0);
    }
    expect(result.sizes).toEqual([{ filePath: agents, charactersBefore: original.length, charactersAfter: rewritten.length }]);
  });

  it('fixture-optimize-codex-limit: no rule moves', async () => {
    const { repoRoot, original, rewritten, result } = await optimizeRepo(FIXTURE);
    expect(directivesOf(original).length).toBe(37);
    expect(directivesOf(rewritten)).toEqual(directivesOf(original));
    for (const change of result.changes.filter((c) => c.originalContent === '')) {
      expect(extractDirectives(change.filePath, change.newContent)).toEqual([]);
    }
    expect(await checkDirectivesKept({ repoPath: repoRoot }, result.changes)).toEqual({ lost: [], moved: [], incomplete: [] });
  });

  it('fixture-optimize-codex-limit: takes the sections with the most text to move first, and no more than needed', async () => {
    const { files, original, rewritten, result } = await optimizeRepo(FIXTURE);

    // What each section would move, from a run that looks at every section.
    const all = await optimizeContext(files, { repoRoot: FIXTURE, characterLimit: 0, minMovedCharacters: 0 });
    const order = all.sections
      .filter((s) => s.movedCharacters > 0)
      .sort((a, b) => b.movedCharacters - a.movedCharacters || a.startLine - b.startLine)
      .map((s) => s.heading);
    const moved = result.sections.map((s) => s.heading);
    expect([...moved].sort()).toEqual(order.slice(0, moved.length).sort());
    // Reported in file order, like every other section.
    expect(result.sections.map((s) => s.startLine)).toEqual([...result.sections.map((s) => s.startLine)].sort((a, b) => a - b));

    // Without the last of them the file would still be over the limit.
    const before = sectionBytes(original);
    const after = sectionBytes(rewritten);
    const smallest = order[moved.length - 1]!;
    const saved = before.get(smallest)! - after.get(smallest)!;
    expect(saved).toBeGreaterThan(0);
    expect(bytes(rewritten) + saved).toBeGreaterThan(LIMIT);
  });

  it('fixture-optimize-codex-limit: whole blocks keep a paragraph that holds a rule, so its section is not worth moving', async () => {
    const { rewritten, result } = await optimizeRepo(FIXTURE, 'blocks');
    expect(result.sections.map((s) => s.heading)).not.toContain('Settlement rounding');
    expect(rewritten).toContain('the edge service in 2024 when the old database host was retired. Never round a settlement amount\nbefore the last step. The night batch was rewritten');
  });

  it('fixture-optimize-codex-limit: with --keep sentences only the rule of that paragraph stays', async () => {
    const { repoRoot, original, rewritten, result } = await optimizeRepo(FIXTURE, 'sentences');
    expect(bytes(rewritten)).toBeLessThanOrEqual(LIMIT);
    const rounding = result.sections.find((s) => s.heading === 'Settlement rounding')!;
    expect(rounding).toMatchObject({ trigger: 'limit', outcome: 'split', keptDirectives: 1, movedDirectives: 0 });
    // The rule is the author's text as it stood, its line break included.
    expect(rewritten).toContain('\n## Settlement rounding\n\nNever round a settlement amount\nbefore the last step.\n\nBackground for "Settlement rounding": ');
    expect(rewritten).not.toContain('The night batch was rewritten around events because two depots shared one');
    expect(directivesOf(rewritten)).toEqual(directivesOf(original));
    expect(await checkDirectivesKept({ repoPath: repoRoot }, result.changes)).toEqual({ lost: [], moved: [], incomplete: [] });
    // So another set of sections moves than with whole blocks.
    const blocks = await optimizeRepo(FIXTURE, 'blocks');
    expect(result.sections.map((s) => s.heading)).not.toEqual(blocks.result.sections.map((s) => s.heading));
  });

  it('gives the same result on every run, and changes nothing on a second run over its own output', async () => {
    await withRepo({ 'AGENTS.md': fs.readFileSync(path.join(FIXTURE, 'AGENTS.md'), 'utf-8') }, async (root) => {
      const first = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      const again = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      expect(again).toEqual(first);
      writeChanges(first);

      const files = await scanFiles({ repoPath: root });
      const codex = buildLoadModel(files).contexts.find((c) => c.agent === 'codex')!;
      expect(codex.chainBytes).toBeLessThanOrEqual(LIMIT);
      const second = await optimizeContext(files, { repoRoot: root });
      expect(second.changes).toEqual([]);
      expect(second.codexLimits).toEqual([]);
    });
  });
});

describe('context optimize: a file that is still over Codex\'s limit names the directives Codex does not read', () => {
  const FIXTURE = path.join(EXAMPLES, 'fixture-optimize-codex-limit-rules');

  it('fixture-optimize-codex-limit-rules: moves the sections of background, and that is not enough', async () => {
    const { agents, original, rewritten, result } = await optimizeRepo(FIXTURE);
    expect(bytes(original)).toBeGreaterThan(LIMIT);
    expect(result.sections.map((s) => s.heading)).toEqual([
      'Notes on tariffs',
      'Notes on tugs',
      'Notes on tides',
      'Notes on yards',
      'Notes on beacons',
    ]);
    for (const section of result.sections) expect(section).toMatchObject({ trigger: 'limit', outcome: 'moved', movedDirectives: 0 });

    expect(result.codexLimits.length).toBe(1);
    const limit = result.codexLimits[0]!;
    expect(limit).toMatchObject({ cwd: '', files: [agents], limitBytes: LIMIT, bytesBefore: bytes(original), bytesAfter: bytes(rewritten), sectionsMoved: 5 });
    expect(limit.bytesAfter).toBeGreaterThan(LIMIT);
    expect(limit.bytesAfter).toBeLessThan(limit.bytesBefore);
  });

  it('fixture-optimize-codex-limit-rules: leaves a sentence that is shorter than the pointer that would replace it', async () => {
    const { original, rewritten, result } = await optimizeRepo(FIXTURE);
    const kept = parseSections(original, 'AGENTS.md').filter((s) => s.heading === 'Rules for cranes');
    expect(kept.length).toBe(1);
    expect(rewritten).toContain(kept[0]!.text);
    expect(result.sections.map((s) => s.heading)).not.toContain('Rules for cranes');
  });

  it('fixture-optimize-codex-limit-rules: names each directive past the limit, with its line before and after', async () => {
    const { agents, original, rewritten, result } = await optimizeRepo(FIXTURE);
    const past = result.codexLimits[0]!.directivesPastLimit;

    // The same line the load model gives for where Codex stops reading.
    const cut = codexCutOff([{ content: rewritten } as InstructionFile])!;
    const lines = rewritten.split('\n');
    const expected = extractDirectives('AGENTS.md', rewritten).filter((d) => d.line > cut.line && !isPointerLine(lines[d.line - 1]!));
    expect(expected.length).toBeGreaterThan(5);
    expect(past.map((d) => ({ lineAfter: d.lineAfter, kind: d.kind, text: d.text }))).toEqual(
      expected.map((d) => ({ lineAfter: d.line, kind: d.kind, text: d.text })),
    );

    const before = original.split('\n');
    const after = rewritten.split('\n');
    for (const directive of past) {
      expect(directive.filePath).toBe(agents);
      expect(before[directive.line! - 1]).toBe(`- ${directive.text}`);
      expect(after[directive.lineAfter - 1]).toBe(`- ${directive.text}`);
      expect(directive.lineAfter).toBeLessThan(directive.line!);
    }
    // The first is the first rule after the line the limit falls on, and the last is the file's last rule.
    expect(past[0]!.lineAfter).toBeLessThanOrEqual(cut.line + 4);
    expect(past[past.length - 1]!.text).toBe('Never share a hoists sequence counter between two depots, even in a test.');
  });

  it('fixture-optimize-codex-limit-rules: no rule moves', async () => {
    const { repoRoot, original, rewritten, result } = await optimizeRepo(FIXTURE);
    expect(directivesOf(original).length).toBe(377);
    expect(directivesOf(rewritten)).toEqual(directivesOf(original));
    expect(await checkDirectivesKept({ repoPath: repoRoot }, result.changes)).toEqual({ lost: [], moved: [], incomplete: [] });
  });

  it('moves only the sections Codex reads when the file cannot fit: text past the limit stays', async () => {
    const rules = (name: string, count: number): string =>
      Array.from({ length: count }, (_, i) => `- Never close ${name} batch ${i + 1} before its audit line is written.`).join('\n');
    const content = [
      '# Rulebook',
      '',
      '## Early notes',
      '',
      prose(16, 'early'),
      '',
      '## First rules',
      '',
      rules('first', 520),
      '',
      '## Middle notes',
      '',
      prose(16, 'middle'),
      '',
      '## Last rules',
      '',
      rules('last', 200),
      '',
      '## Late notes',
      '',
      prose(16, 'late'),
      '',
    ].join('\n');
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { original, rewritten, result } = await optimizeRepo(root);
      // The rules alone are over the limit, so no set of moves makes the file fit.
      expect(bytes(rules('first', 520)) + bytes(rules('last', 200))).toBeGreaterThan(LIMIT);
      // "Early notes" is read by Codex, and moving it brings about 15 more rules under the limit.
      // The other two notes start past the limit, before that move and after it, and stay.
      // (The two lists of rules are large sections, reported as left in place.)
      expect(result.sections.filter((s) => s.outcome !== 'kept').map((s) => `${s.heading}: ${s.trigger}`)).toEqual(['Early notes: limit']);
      expect(rewritten).toContain(`## Middle notes\n\n${prose(16, 'middle')}\n`);
      expect(rewritten).toContain(`## Late notes\n\n${prose(16, 'late')}\n`);

      const limit = result.codexLimits[0]!;
      expect(limit).toMatchObject({ sectionsMoved: 1, bytesBefore: bytes(original), bytesAfter: bytes(rewritten) });
      const cutBefore = codexCutOff([{ content: original } as InstructionFile])!;
      const cutAfter = codexCutOff([{ content: rewritten } as InstructionFile])!;
      const readBefore = extractDirectives('AGENTS.md', original).filter((d) => d.line <= cutBefore.line).length;
      const readAfter = directivesOf(rewritten.split('\n').slice(0, cutAfter.line).join('\n')).length;
      expect(readAfter).toBeGreaterThan(readBefore + 10);
      expect(limit.directivesPastLimit.length).toBe(720 - readAfter);
    });
  });

  it('leaves a subfolder file alone when the root file already fills the limit', async () => {
    const rules = Array.from({ length: 700 }, (_, i) => `- Never close batch ${i + 1} before its audit line is written.`).join('\n');
    const sub = `# API\n\n## API notes\n\n${prose(20, 'api')}\n\n## API rules\n\n- Always log the api depot.\n`;
    await withRepo({ 'AGENTS.md': `# Rules\n\n## Batches\n\n${rules}\n`, 'packages/api/AGENTS.md': sub }, async (root) => {
      const result = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      // Codex in packages/api/ never reaches that file, so moving its notes would change nothing.
      expect(result.changes).toEqual([]);
      expect(result.sections.map((s) => `${s.heading}: ${s.trigger}, ${s.outcome}`)).toEqual(['Batches: large, kept']);
      expect(result.codexLimits.map((l) => ({ cwd: l.cwd, sectionsMoved: l.sectionsMoved }))).toEqual([
        { cwd: '', sectionsMoved: 0 },
        { cwd: 'packages/api', sectionsMoved: 0 },
      ]);
      expect(result.codexLimits[1]!.directivesPastLimit.at(-1)).toMatchObject({
        filePath: path.join(root, 'packages', 'api', 'AGENTS.md'),
        line: 9,
        text: 'Always log the api depot.',
      });
    });
  });

  it('reports a file of rules alone, with nothing to move and no change', async () => {
    const rules = Array.from({ length: 700 }, (_, i) => `- Never close batch ${i + 1} before its audit line is written.`).join('\n');
    await withRepo({ 'AGENTS.md': `# Rules\n\n## Batches\n\n${rules}\n` }, async (root) => {
      const { result, original } = await optimizeRepo(root);
      expect(bytes(original)).toBeGreaterThan(LIMIT);
      expect(result.changes).toEqual([]);
      expect(result.codexLimits.length).toBe(1);
      const limit = result.codexLimits[0]!;
      expect(limit).toMatchObject({ bytesBefore: bytes(original), bytesAfter: bytes(original), sectionsMoved: 0 });
      const cut = codexCutOff([{ content: original } as InstructionFile])!;
      expect(limit.directivesPastLimit.length).toBe(700 - (cut.line - 4));
      expect(limit.directivesPastLimit[0]).toMatchObject({ line: cut.line + 1, lineAfter: cut.line + 1, kind: 'must_not' });
    });
  });
});

describe('context optimize: Codex\'s limit changes nothing where it does not apply', () => {
  it('fixture-optimize-codex-limit-under: a file under the limit stays as it is', async () => {
    const { original, result } = await optimizeRepo(path.join(EXAMPLES, 'fixture-optimize-codex-limit-under'));
    expect(bytes(original)).toBeGreaterThan(24_000);
    expect(bytes(original)).toBeLessThanOrEqual(LIMIT);
    expect(result).toEqual({ changes: [], sections: [], sizes: [], codexLimits: [] });
  });

  it('leaves the same text alone in CLAUDE.md, which Codex does not read', async () => {
    const content = fs.readFileSync(path.join(EXAMPLES, 'fixture-optimize-codex-limit', 'AGENTS.md'), 'utf-8');
    await withRepo({ 'CLAUDE.md': content }, async (root) => {
      const files = await scanFiles({ repoPath: root });
      expect(buildLoadModel(files).contexts.some((c) => c.agent === 'codex')).toBe(false);
      expect(await optimizeContext(files, { repoRoot: root })).toEqual({ changes: [], sections: [], sizes: [], codexLimits: [] });
    });
  });

  it('leaves CLAUDE.md alone when AGENTS.md beside it is the file over the limit', async () => {
    const content = fs.readFileSync(path.join(EXAMPLES, 'fixture-optimize-codex-limit', 'AGENTS.md'), 'utf-8');
    await withRepo({ 'AGENTS.md': content, 'CLAUDE.md': content.replace('# Lantern Quay depot service', '# Lantern Quay, for Claude') }, async (root) => {
      const { result } = await optimizeRepo(root);
      expect(result.codexLimits.length).toBe(1);
      expect(result.changes.some((c) => c.filePath === path.join(root, 'CLAUDE.md'))).toBe(false);
      expect(new Set(result.sections.map((s) => s.filePath))).toEqual(new Set([path.join(root, 'AGENTS.md')]));
    });
  });
});

describe.skipIf(!canSymlink)('context optimize: Codex\'s limit where AGENTS.md is a link to CLAUDE.md', () => {
  it('works on the file the link names, when it is given the link names', async () => {
    const content = fs.readFileSync(path.join(EXAMPLES, 'fixture-optimize-codex-limit', 'AGENTS.md'), 'utf-8');
    await withRepo({ 'CLAUDE.md': content }, async (root) => {
      expect(trySymlink('CLAUDE.md', path.join(root, 'AGENTS.md'))).toBe(true);
      const claude = path.join(root, 'CLAUDE.md');

      const { files, aliases } = await scanFilesWithAliases({ repoPath: root });
      const result = await optimizeContext(files, { repoRoot: root, aliases });
      // Codex reads CLAUDE.md by the link, so its limit applies to that file.
      expect(result.codexLimits.map((l) => ({ cwd: l.cwd, files: l.files, bytesBefore: l.bytesBefore, past: l.directivesPastLimit }))).toEqual([
        { cwd: '', files: [claude], bytesBefore: bytes(content), past: [] },
      ]);
      expect(result.codexLimits[0]!.bytesAfter).toBeLessThanOrEqual(LIMIT);
      expect(new Set(result.sections.map((s) => s.filePath))).toEqual(new Set([claude]));
      // The link is never written to.
      expect(result.changes.some((c) => c.filePath === path.join(root, 'AGENTS.md'))).toBe(false);
      expect(await checkDirectivesKept({ repoPath: root }, result.changes)).toEqual({ lost: [], moved: [], incomplete: [] });

      // Without the link names the load model has no Codex file here, and nothing changes.
      expect(await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root })).toEqual({ changes: [], sections: [], sizes: [], codexLimits: [] });
    });
  });
});

describe('context optimize: how the Codex limit pass counts and chooses', () => {
  it('counts bytes, not characters', async () => {
    // 30 sections of about 970 characters and 1,480 bytes: under the limit by characters, over it by bytes.
    const section = (i: number): string => `## Ärger ${i}\n\nNever skip step ${i}.\n\n${'Die Prüfgröße der Fähre wächst über Nacht. '.repeat(11)}é${'ü'.repeat(460)}\n`;
    const content = `# Notes\n\n${Array.from({ length: 30 }, (_, i) => section(i + 1)).join('\n')}`;
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { original, rewritten, result } = await optimizeRepo(root);
      expect(original.length).toBeLessThan(LIMIT);
      expect(bytes(original)).toBeGreaterThan(LIMIT);
      expect(result.codexLimits.length).toBe(1);
      expect(result.codexLimits[0]!.bytesAfter).toBe(bytes(rewritten));
      expect(bytes(rewritten)).toBeLessThanOrEqual(LIMIT);
      expect(directivesOf(rewritten)).toEqual(directivesOf(original));
    });
  });

  it('goes on from the usual moves: a large section moves first, then smaller ones for the limit', async () => {
    const small = (i: number): string => `## Depot ${i}\n\nAlways log depot ${i}.\n\n${prose(18, `depot ${i}`)}\n`;
    const content = `# Service\n\n## History\n\n${prose(40, 'history')}\n\n${Array.from({ length: 30 }, (_, i) => small(i + 1)).join('\n')}`;
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { original, rewritten, result } = await optimizeRepo(root);
      const history = result.sections.find((s) => s.heading === 'History')!;
      expect(history).toMatchObject({ trigger: 'large', outcome: 'moved' });
      const forLimit = result.sections.filter((s) => s.trigger === 'limit');
      expect(forLimit.length).toBeGreaterThan(0);
      const limit = result.codexLimits[0]!;
      // `bytesBefore` is the size after the usual moves: what this pass started from.
      expect(limit.bytesOnDisk).toBe(bytes(original));
      expect(limit.bytesBefore).toBeLessThan(bytes(original));
      expect(limit.bytesBefore).toBeGreaterThan(LIMIT);
      expect(limit.bytesAfter).toBe(bytes(rewritten));
      expect(limit.bytesAfter).toBeLessThanOrEqual(LIMIT);
      expect(limit.sectionsMoved).toBe(forLimit.length);
      expect(directivesOf(rewritten)).toEqual(directivesOf(original));
    });
  });

  it('does not move a section whose table row reads as a rule', async () => {
    const table = `## Jobs\n\n| Job | Note |\n| --- | --- |\n| a | You must not run this in CI. |\n| b | ${'x'.repeat(1500)} |\n`;
    const small = (i: number): string => `## Depot ${i}\n\nAlways log depot ${i}.\n\n${prose(4, `depot ${i}`)}\n`;
    const content = `# Service\n\n${table}\n${Array.from({ length: 120 }, (_, i) => small(i + 1)).join('\n')}`;
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { original, rewritten, result } = await optimizeRepo(root);
      expect(bytes(original)).toBeGreaterThan(LIMIT);
      expect(result.sections.map((s) => s.heading)).not.toContain('Jobs');
      expect(rewritten).toContain('| a | You must not run this in CI. |');
      expect(result.sections.every((s) => s.movedDirectives === 0)).toBe(true);
    });
  });

  it('measures the chain of a subfolder, and leaves the root file alone when it fits on its own', async () => {
    const part = (name: string, count: number): string =>
      `# ${name}\n\n${Array.from({ length: count }, (_, i) => `## ${name} ${i + 1}\n\nAlways log ${name} ${i + 1}.\n\n${prose(12, `${name} ${i + 1}`)}\n`).join('\n')}`;
    await withRepo({ 'AGENTS.md': part('root', 16), 'packages/api/AGENTS.md': part('api', 26) }, async (root) => {
      const files = await scanFiles({ repoPath: root });
      const rootFile = path.join(root, 'AGENTS.md');
      const apiFile = path.join(root, 'packages', 'api', 'AGENTS.md');
      const rootBytes = bytes(fs.readFileSync(rootFile, 'utf-8'));
      const apiBytes = bytes(fs.readFileSync(apiFile, 'utf-8'));
      expect(rootBytes).toBeLessThan(LIMIT);
      expect(apiBytes).toBeLessThan(LIMIT);
      expect(rootBytes + apiBytes).toBeGreaterThan(LIMIT);

      const result = await optimizeContext(files, { repoRoot: root });
      expect(result.codexLimits.length).toBe(1);
      const limit = result.codexLimits[0]!;
      expect(limit).toMatchObject({ cwd: 'packages/api', files: [rootFile, apiFile], bytesBefore: rootBytes + apiBytes, directivesPastLimit: [] });
      expect(limit.bytesAfter).toBeLessThanOrEqual(LIMIT);
      const after = (file: string): number => bytes(result.changes.find((c) => c.filePath === file)?.newContent ?? fs.readFileSync(file, 'utf-8'));
      expect(after(rootFile) + after(apiFile)).toBe(limit.bytesAfter);
      // The subfolder's file is the one the limit cuts, so its sections move. The root file is read
      // by every session and fits on its own: it stays as it is.
      expect(result.changes.some((c) => c.filePath === rootFile)).toBe(false);
      expect(new Set(result.sections.map((s) => s.filePath))).toEqual(new Set([apiFile]));
      expect(await checkDirectivesKept({ repoPath: root }, result.changes)).toEqual({ lost: [], moved: [], incomplete: [] });
    });
  });

  it('moves sections of the root file for a subfolder only when the subfolder\'s file has none to give', async () => {
    const part = (name: string, count: number): string =>
      `# ${name}\n\n${Array.from({ length: count }, (_, i) => `## ${name} ${i + 1}\n\nAlways log ${name} ${i + 1}.\n\n${prose(12, `${name} ${i + 1}`)}\n`).join('\n')}`;
    const rules = `# api\n\n## api rules\n\n${Array.from({ length: 160 }, (_, i) => `- Never close api batch ${i + 1} before its audit line is written.`).join('\n')}\n`;
    await withRepo({ 'AGENTS.md': part('root', 30), 'packages/api/AGENTS.md': rules }, async (root) => {
      const rootFile = path.join(root, 'AGENTS.md');
      const apiFile = path.join(root, 'packages', 'api', 'AGENTS.md');
      const rootBytes = bytes(fs.readFileSync(rootFile, 'utf-8'));
      expect(rootBytes).toBeLessThan(LIMIT);
      expect(rootBytes + bytes(rules)).toBeGreaterThan(LIMIT);

      const result = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      expect(result.codexLimits.map((l) => l.cwd)).toEqual(['packages/api']);
      expect(result.codexLimits[0]!.bytesAfter).toBeLessThanOrEqual(LIMIT);
      expect(result.changes.some((c) => c.filePath === apiFile)).toBe(false);
      // (The subfolder's list of rules is a large section, reported as left in place.)
      expect(new Set(result.sections.filter((s) => s.outcome !== 'kept').map((s) => s.filePath))).toEqual(new Set([rootFile]));
      expect(await checkDirectivesKept({ repoPath: root }, result.changes)).toEqual({ lost: [], moved: [], incomplete: [] });
    });
  });

  it('names the directives of a later file in the chain that Codex does not reach', async () => {
    const rules = (name: string, count: number): string =>
      `# ${name}\n\n## ${name} rules\n\n${Array.from({ length: count }, (_, i) => `- Never close ${name} batch ${i + 1} before its audit line is written.`).join('\n')}\n`;
    await withRepo({ 'AGENTS.md': rules('root', 600), 'packages/api/AGENTS.md': rules('api', 3) }, async (root) => {
      const result = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      expect(result.codexLimits.map((l) => l.cwd)).toEqual(['', 'packages/api']);
      const [rootLimit, apiLimit] = result.codexLimits;
      const apiFile = path.join(root, 'packages', 'api', 'AGENTS.md');
      expect(rootLimit!.directivesPastLimit.every((d) => d.filePath === path.join(root, 'AGENTS.md'))).toBe(true);
      expect(apiLimit!.directivesPastLimit.length).toBe(rootLimit!.directivesPastLimit.length + 3);
      expect(apiLimit!.directivesPastLimit.slice(-3).map((d) => ({ filePath: d.filePath, line: d.line }))).toEqual([
        { filePath: apiFile, line: 5 },
        { filePath: apiFile, line: 6 },
        { filePath: apiFile, line: 7 },
      ]);
    });
  });

  it('keeps CRLF line endings, and counts them', async () => {
    const small = (i: number): string => `## Depot ${i}\r\n\r\nAlways log depot ${i}.\r\n\r\n${prose(9, `depot ${i}`)}\r\n`;
    const content = `# Service\r\n\r\n${Array.from({ length: 60 }, (_, i) => small(i + 1)).join('\r\n')}`;
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { original, rewritten, result } = await optimizeRepo(root);
      expect(bytes(original)).toBeGreaterThan(LIMIT);
      expect(result.codexLimits[0]!.bytesAfter).toBe(bytes(rewritten));
      expect(bytes(rewritten)).toBeLessThanOrEqual(LIMIT);
      expect(rewritten.split('\r\n').join('').includes('\n')).toBe(false);
    });
  });

  it('reads a very large file of small sections in bounded time', async () => {
    // Near the largest file the scanner reads (500 KiB), and every section is a candidate.
    const small = (i: number): string => `## Depot ${i}\n\nAlways log depot ${i}.\n\n${prose(3, `depot ${i}`)}\n`;
    const content = `# Service\n\n${Array.from({ length: 2000 }, (_, i) => small(i + 1)).join('\n')}`;
    expect(bytes(content)).toBeGreaterThan(400_000);
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const files = await scanFiles({ repoPath: root });
      expect(files.length).toBe(1);
      const started = Date.now();
      const result = await optimizeContext(files, { repoRoot: root });
      expect(Date.now() - started).toBeLessThan(20_000);
      expect(result.codexLimits.length).toBe(1);
      expect(result.codexLimits[0]!.bytesAfter).toBeGreaterThan(LIMIT);
      expect(result.codexLimits[0]!.directivesPastLimit.length).toBeGreaterThan(1000);
    });
  }, 60_000);
});
