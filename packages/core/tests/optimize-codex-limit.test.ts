/**
 * `context optimize` and Codex's byte limit.
 *
 * Codex reads only the first 32 KiB of its AGENTS.md chain (`project_doc_max_bytes`). Since the
 * rules of a section stay in place when it moves (#622), a file made of many small sections, or of
 * rules, can still be over that limit after the usual moves. Then more text that is not a rule
 * moves, the section whose move saves the most bytes first, until the chain fits. A rule never
 * moves. When the chain still does not fit, the result names each directive Codex does not read
 * whole: those past the limit, and the one the limit cuts through.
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

/**
 * The directives of a file of one-line rules that Codex does not read whole when the file is its
 * whole chain: those whose line ends past the limit. A pointer this tool wrote is left out.
 */
function notReadWhole(content: string): Array<{ line: number; kind: string; text: string; start: number }> {
  const lines = content.split('\n');
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += bytes(line) + 1;
  }
  return extractDirectives('AGENTS.md', content)
    .filter((d) => !isPointerLine(lines[d.line - 1]!) && starts[d.line - 1]! + bytes(lines[d.line - 1]!) > LIMIT)
    .map((d) => ({ line: d.line, kind: d.kind, text: d.text, start: starts[d.line - 1]! }));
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

  it('fixture-optimize-codex-limit: takes the sections whose move saves the most bytes first, and no more than needed', async () => {
    const { agents, files, original, rewritten, result } = await optimizeRepo(FIXTURE);

    // What the move of each section saves, from a run that moves every section that has text to move.
    const all = await optimizeContext(files, { repoRoot: FIXTURE, characterLimit: 0, minMovedCharacters: 0 });
    const before = sectionBytes(original);
    const afterAll = sectionBytes(all.changes.find((c) => c.filePath === agents)!.newContent);
    const order = all.sections
      .filter((s) => s.outcome !== 'kept')
      .map((s) => ({ heading: s.heading, startLine: s.startLine, saved: before.get(s.heading)! - afterAll.get(s.heading)! }))
      .sort((a, b) => b.saved - a.saved || a.startLine - b.startLine);
    const moved = result.sections.map((s) => s.heading);
    expect(moved.length).toBe(6);
    expect([...moved].sort()).toEqual(order.slice(0, moved.length).map((s) => s.heading).sort());
    // Reported in file order, like every other section.
    expect(result.sections.map((s) => s.startLine)).toEqual([...result.sections.map((s) => s.startLine)].sort((a, b) => a - b));

    // Without the last of them the file would still be over the limit.
    const after = sectionBytes(rewritten);
    const smallest = order[moved.length - 1]!;
    expect(before.get(smallest.heading)! - after.get(smallest.heading)!).toBe(smallest.saved);
    expect(smallest.saved).toBeGreaterThan(0);
    expect(bytes(rewritten) + smallest.saved).toBeGreaterThan(LIMIT);
  });

  it('fixture-optimize-codex-limit: whole blocks keep a paragraph that holds a rule, so its section is not worth moving', async () => {
    const { rewritten, result } = await optimizeRepo(FIXTURE, 'blocks');
    expect(result.sections.map((s) => s.heading)).not.toContain('Settlement rounding');
    expect(rewritten).toContain('polling loop after the harbour office began to send partial files. Never round a settlement amount\nbefore the last step. Each weight slip carries two timestamps');
  });

  it('fixture-optimize-codex-limit: with --keep sentences only the rule of that paragraph stays', async () => {
    const { repoRoot, original, rewritten, result } = await optimizeRepo(FIXTURE, 'sentences');
    expect(bytes(rewritten)).toBeLessThanOrEqual(LIMIT);
    const rounding = result.sections.find((s) => s.heading === 'Settlement rounding')!;
    expect(rounding).toMatchObject({ trigger: 'limit', outcome: 'split', keptDirectives: 1, movedDirectives: 0 });
    // The rule is the author's text as it stood, its line break included.
    expect(rewritten).toContain('\n## Settlement rounding\n\nNever round a settlement amount\nbefore the last step.\n\nBackground for "Settlement rounding": ');
    expect(original).toContain('Each weight slip carries two timestamps, which the roster sync reads before');
    expect(rewritten).not.toContain('Each weight slip carries two timestamps, which the roster sync reads before');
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

    // Every rule of the file that Codex does not read to its end: the limit cuts through the first.
    const expected = notReadWhole(rewritten);
    expect(expected.length).toBe(11);
    expect(past.map((d) => ({ lineAfter: d.lineAfter, kind: d.kind, text: d.text }))).toEqual(
      expected.map((d) => ({ lineAfter: d.line, kind: d.kind, text: d.text })),
    );
    // Each rule is a list item: its text starts two bytes into its line.
    expect(expected[0]!.start + 2).toBeLessThan(LIMIT);
    expect(past[0]!.cut).toEqual({ bytesRead: LIMIT - (expected[0]!.start + 2), bytes: bytes(expected[0]!.text) });
    expect(past.slice(1).some((d) => d.cut)).toBe(false);

    const before = original.split('\n');
    const after = rewritten.split('\n');
    for (const directive of past) {
      expect(directive.filePath).toBe(agents);
      expect(before[directive.line! - 1]).toBe(`- ${directive.text}`);
      expect(after[directive.lineAfter - 1]).toBe(`- ${directive.text}`);
      expect(directive.lineAfter).toBeLessThan(directive.line!);
    }
    // The first is the rule on the line the limit falls on, and the last is the file's last rule.
    expect(past[0]!.lineAfter).toBe(codexCutOff([{ content: rewritten } as InstructionFile])!.line);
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
      expect(limit.directivesPastLimit.length).toBe(notReadWhole(rewritten).length);
      expect([720 - readAfter, 720 - readAfter + 1]).toContain(limit.directivesPastLimit.length);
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
      const expected = notReadWhole(original);
      expect(limit.directivesPastLimit.length).toBe(expected.length);
      expect(expected.length).toBeGreaterThan(100);
      expect(limit.directivesPastLimit[0]).toMatchObject({ line: expected[0]!.line, lineAfter: expected[0]!.line, kind: 'must_not' });
      expect(limit.directivesPastLimit.at(-1)).toMatchObject({ line: 704, text: 'Never close batch 700 before its audit line is written.' });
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

describe('context optimize: a directive the limit cuts through is named, and marked as cut', () => {
  const rule = (i: number): string => `- Never close batch ${i} before its audit line is written.`;
  const rulesFile = (pad: number, count = 700): string =>
    `# Rules${'x'.repeat(pad)}\n\n## Batches\n\n${Array.from({ length: count }, (_, i) => rule(i + 1)).join('\n')}\n`;
  /** The line the limit falls on, with the bytes where the text of its rule starts and ends. */
  const atLimit = (content: string): { line: number; textStart: number; textEnd: number } => {
    let at = 0;
    for (const [i, line] of content.split('\n').entries()) {
      const end = at + bytes(line);
      if (LIMIT <= end) return { line: i + 1, textStart: at + 2, textEnd: end };
      at = end + 1;
    }
    throw new Error('the content is under the limit');
  };
  /** A file of rules where the limit falls `into` bytes into the text of a rule. */
  const fileWithLimitAt = (into: (textBytes: number) => number): string => {
    for (let pad = 0; pad < 200; pad++) {
      const content = rulesFile(pad);
      const { textStart, textEnd } = atLimit(content);
      if (LIMIT - textStart === into(textEnd - textStart)) return content;
    }
    throw new Error('no padding puts the limit there');
  };

  it('names the rule Codex reads only the start of, with how much of it Codex reads', async () => {
    const content = fileWithLimitAt(() => 34);
    const { line } = atLimit(content);
    const text = rule(line - 4).slice(2);
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { agents, result } = await optimizeRepo(root);
      expect(result.changes).toEqual([]);
      const past = result.codexLimits[0]!.directivesPastLimit;
      // Codex reads "- " and 34 bytes of the rule on that line: not the rule.
      expect(past[0]).toEqual({ filePath: agents, line, lineAfter: line, kind: 'must_not', text, cut: { bytesRead: 34, bytes: bytes(text) } });
      expect(past[1]).toEqual({ filePath: agents, line: line + 1, lineAfter: line + 1, kind: 'must_not', text: rule(line - 3).slice(2) });
      expect(past.filter((d) => d.cut).length).toBe(1);
      expect(past.length).toBe(704 - line + 1);
    });
  });

  it('does not name a rule that ends where the limit falls: Codex reads all of it', async () => {
    const content = fileWithLimitAt((textBytes) => textBytes);
    const { line } = atLimit(content);
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { result } = await optimizeRepo(root);
      const past = result.codexLimits[0]!.directivesPastLimit;
      expect(past[0]).toMatchObject({ line: line + 1, text: rule(line - 3).slice(2) });
      expect(past.some((d) => d.cut)).toBe(false);
      expect(past.length).toBe(704 - line);
    });
  });

  it('names a rule that starts where the limit falls as past it, not as cut', async () => {
    const content = fileWithLimitAt(() => 0);
    const { line } = atLimit(content);
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { result } = await optimizeRepo(root);
      const past = result.codexLimits[0]!.directivesPastLimit;
      expect(past[0]).toMatchObject({ line, text: rule(line - 4).slice(2) });
      expect(past.some((d) => d.cut)).toBe(false);
      expect(past.length).toBe(704 - line + 1);
    });
  });

  it('names a rule that starts on an earlier line than the one the limit falls on', async () => {
    const first = 'You must never close the ledger batch';
    const second = 'before its audit line is written and signed.';
    let content = '';
    let start = 0;
    const count = 560;
    for (let pad = 0; pad < 2000 && content === ''; pad++) {
      const head = `# Rules${'x'.repeat(pad)}\n\n## Batches\n\n${Array.from({ length: count }, (_, i) => rule(i + 1)).join('\n')}\n\n`;
      // The limit falls in the second line of the sentence.
      const secondStart = bytes(head) + bytes(first) + 1;
      if (secondStart + 5 <= LIMIT && LIMIT < secondStart + bytes(second)) {
        start = bytes(head);
        content = `${head}${first}\n${second}\n\n${Array.from({ length: 40 }, (_, i) => rule(count + i + 1)).join('\n')}\n`;
      }
    }
    expect(content).not.toBe('');
    const line = content.split('\n').indexOf(first) + 1;
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { result } = await optimizeRepo(root);
      const past = result.codexLimits[0]!.directivesPastLimit;
      expect(past[0]).toMatchObject({
        line,
        lineAfter: line,
        text: `${first} ${second}`,
        cut: { bytesRead: LIMIT - start, bytes: bytes(first) + 1 + bytes(second) },
      });
      expect(past.length).toBe(41);
    });
  });

  it('marks the cut in a subfolder\'s file by the room the root file leaves', async () => {
    const root = `# Root\n\n## Root rules\n\n${Array.from({ length: 300 }, (_, i) => rule(i + 1)).join('\n')}\n`;
    const room = LIMIT - bytes(root);
    let api = '';
    for (let pad = 0; pad < 200 && api === ''; pad++) {
      const candidate = `# Api${'x'.repeat(pad)}\n\n## Api rules\n\n${Array.from({ length: 400 }, (_, i) => rule(i + 1)).join('\n')}\n`;
      let at = 0;
      for (const text of candidate.split('\n')) {
        if (at + 2 + 20 === room && text.startsWith('- ')) api = candidate;
        at += bytes(text) + 1;
      }
    }
    expect(api).not.toBe('');
    await withRepo({ 'AGENTS.md': root, 'packages/api/AGENTS.md': api }, async (repo) => {
      const result = await optimizeContext(await scanFiles({ repoPath: repo }), { repoRoot: repo });
      expect(result.codexLimits.map((l) => l.cwd)).toEqual(['packages/api']);
      const past = result.codexLimits[0]!.directivesPastLimit;
      expect(past[0]!.filePath).toBe(path.join(repo, 'packages', 'api', 'AGENTS.md'));
      expect(past[0]!.cut).toEqual({ bytesRead: 20, bytes: bytes(past[0]!.text) });
      expect(past.slice(1).some((d) => d.cut)).toBe(false);
    });
  });
});

describe('context optimize: which Codex session a section moves for', () => {
  const part = (name: string, count: number): string =>
    `# ${name}\n\n${Array.from({ length: count }, (_, i) => `## ${name} ${i + 1}\n\nAlways log ${name} ${i + 1}.\n\n${prose(12, `${name} ${i + 1}`)}\n`).join('\n')}`;

  it('says so on each section: the root file changes for a subfolder\'s session though it fits on its own', async () => {
    const rules = `# api\n\n## api rules\n\n${Array.from({ length: 160 }, (_, i) => `- Never close api batch ${i + 1} before its audit line is written.`).join('\n')}\n`;
    await withRepo({ 'AGENTS.md': part('root', 30), 'packages/api/AGENTS.md': rules }, async (root) => {
      const rootFile = path.join(root, 'AGENTS.md');
      expect(bytes(fs.readFileSync(rootFile, 'utf-8'))).toBeLessThan(LIMIT);
      const result = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      // No chain of the root session is over the limit: the root file changes for packages/api alone.
      expect(result.codexLimits.map((l) => l.cwd)).toEqual(['packages/api']);
      const moved = result.sections.filter((s) => s.trigger === 'limit');
      expect(moved.length).toBe(result.codexLimits[0]!.sectionsMoved);
      expect(moved.length).toBeGreaterThan(0);
      for (const section of moved) expect(section).toMatchObject({ filePath: rootFile, limitCwd: 'packages/api' });
      // A section that did not move for the limit has no such field.
      for (const section of result.sections.filter((s) => s.trigger !== 'limit')) expect('limitCwd' in section).toBe(false);
    });
  });

  it('names the root session for a section that moves for the root file\'s own limit', async () => {
    const { result } = await optimizeRepo(path.join(EXAMPLES, 'fixture-optimize-codex-limit'));
    expect(result.sections.length).toBeGreaterThan(0);
    for (const section of result.sections) expect(section).toMatchObject({ trigger: 'limit', limitCwd: '' });
  });

  it('names each session when the root and a subfolder are both over the limit', async () => {
    await withRepo({ 'AGENTS.md': part('root', 40), 'packages/api/AGENTS.md': part('api', 30) }, async (root) => {
      const rootFile = path.join(root, 'AGENTS.md');
      const apiFile = path.join(root, 'packages', 'api', 'AGENTS.md');
      const result = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      expect(result.codexLimits.map((l) => l.cwd)).toEqual(['', 'packages/api']);
      for (const limit of result.codexLimits) {
        expect(result.sections.filter((s) => s.limitCwd === limit.cwd).length).toBe(limit.sectionsMoved);
      }
      expect(new Set(result.sections.filter((s) => s.limitCwd === '').map((s) => s.filePath))).toEqual(new Set([rootFile]));
      expect(result.sections.some((s) => s.limitCwd === 'packages/api' && s.filePath === apiFile)).toBe(true);
    });
  });
});

describe.skipIf(!canSymlink)('context optimize: a subfolder whose AGENTS.md is a link to the root file', () => {
  const small = (i: number): string => `## Depot ${String(i).padStart(2, '0')}\n\nAlways log depot ${String(i).padStart(2, '0')}.\n\n${prose(6, `depot ${String(i).padStart(2, '0')}`)}\n`;

  it('counts a move twice, since Codex reads the file twice, and stops at the first section that fits', async () => {
    const content = `# Service\n\n${Array.from({ length: 40 }, (_, i) => small(i + 1)).join('\n')}`;
    expect(bytes(content)).toBeLessThan(LIMIT);
    expect(2 * bytes(content)).toBeGreaterThan(LIMIT);
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      fs.mkdirSync(path.join(root, 'sub'));
      expect(trySymlink(path.join('..', 'AGENTS.md'), path.join(root, 'sub', 'AGENTS.md'))).toBe(true);
      const agents = path.join(root, 'AGENTS.md');
      const { files, aliases } = await scanFilesWithAliases({ repoPath: root });
      const result = await optimizeContext(files, { repoRoot: root, aliases });

      expect(result.codexLimits.length).toBe(1);
      const limit = result.codexLimits[0]!;
      expect(limit).toMatchObject({ cwd: 'sub', files: [agents, agents], bytesOnDisk: 2 * bytes(content), bytesBefore: 2 * bytes(content) });
      const rewritten = result.changes.find((c) => c.filePath === agents)!.newContent;
      expect(limit.bytesAfter).toBe(2 * bytes(rewritten));
      expect(limit.bytesAfter).toBeLessThanOrEqual(LIMIT);
      // Every section saves the same, and each move counts twice. One move fewer would not fit.
      const moved = result.sections.filter((s) => s.trigger === 'limit');
      expect(moved.length).toBe(limit.sectionsMoved);
      const perMove = (limit.bytesBefore - limit.bytesAfter) / moved.length;
      expect(limit.bytesAfter + perMove).toBeGreaterThan(LIMIT);
      // Each section is reported, and its document written, once.
      expect(new Set(moved.map((s) => s.heading)).size).toBe(moved.length);
      expect(new Set(result.changes.map((c) => c.filePath)).size).toBe(result.changes.length);
      expect(limit.directivesPastLimit).toEqual([]);
      expect(await checkDirectivesKept({ repoPath: root }, result.changes)).toEqual({ lost: [], moved: [], incomplete: [] });
    });
  });

  it('names no directive that Codex read in the first copy', async () => {
    // Rules alone, 20 KB: Codex reads the file whole, then the start of it again.
    const content = `# Rules\n\n## Batches\n\n${Array.from({ length: 350 }, (_, i) => `- Never close batch ${i + 1} before its audit line is written.`).join('\n')}\n`;
    expect(bytes(content)).toBeLessThan(LIMIT);
    expect(2 * bytes(content)).toBeGreaterThan(LIMIT);
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      fs.mkdirSync(path.join(root, 'sub'));
      expect(trySymlink(path.join('..', 'AGENTS.md'), path.join(root, 'sub', 'AGENTS.md'))).toBe(true);
      const { files, aliases } = await scanFilesWithAliases({ repoPath: root });
      const result = await optimizeContext(files, { repoRoot: root, aliases });
      expect(result.changes).toEqual([]);
      expect(result.codexLimits.map((l) => ({ cwd: l.cwd, bytesAfter: l.bytesAfter, past: l.directivesPastLimit }))).toEqual([
        { cwd: 'sub', bytesAfter: 2 * bytes(content), past: [] },
      ]);
    });
  });
});

describe('context optimize: a file with more than one kind of line ending', () => {
  const small = (i: number): string => `## Depot ${i}\n\nAlways log depot ${i}.\n\n${prose(9, `depot ${i}`)}\n`;

  it('counts the bytes on disk, and keeps the ending of each line it does not rewrite', async () => {
    // One CRLF line, in a section of rules that does not move.
    const content = `# Service\n\n## House rules\n\n- Never skip the audit.\r\n- Always log the depot.\n\n${Array.from({ length: 60 }, (_, i) => small(i + 1)).join('\n')}`;
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { original, rewritten, result } = await optimizeRepo(root);
      expect(original).toBe(content);
      expect(bytes(original)).toBeGreaterThan(LIMIT);
      const limit = result.codexLimits[0]!;
      expect(limit.bytesOnDisk).toBe(bytes(original));
      expect(limit.bytesBefore).toBe(bytes(original));
      expect(limit.bytesAfter).toBe(bytes(rewritten));
      expect(limit.bytesAfter).toBeLessThanOrEqual(LIMIT);
      // The one CRLF line is still the only one.
      expect(rewritten.split('\r\n').length).toBe(2);
      expect(rewritten).toContain('- Never skip the audit.\r\n- Always log the depot.\n');
      // The new documents take the ending most lines of the file have.
      for (const change of result.changes) expect(change.filePath === path.join(root, 'AGENTS.md') || !change.newContent.includes('\r')).toBe(true);
      expect(directivesOf(rewritten)).toEqual(directivesOf(original));
    });
  });

  it('writes a rewritten section with the ending most lines of the file have', async () => {
    const crlf = (i: number): string => small(i).replace(/\n/g, '\r\n');
    // CRLF throughout, but for one LF line in a section of rules that does not move.
    const content = `# Service\r\n\r\n## House rules\r\n\r\n- Never skip the audit.\n- Always log the depot.\r\n\r\n${Array.from({ length: 60 }, (_, i) => crlf(i + 1)).join('\r\n')}`;
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { original, rewritten, result } = await optimizeRepo(root);
      const limit = result.codexLimits[0]!;
      expect(limit.bytesBefore).toBe(bytes(original));
      expect(limit.bytesAfter).toBe(bytes(rewritten));
      expect(limit.bytesAfter).toBeLessThanOrEqual(LIMIT);
      expect(rewritten).toContain('- Never skip the audit.\n- Always log the depot.\r\n');
      // Every other line ends in CRLF, the pointers included.
      expect(rewritten.replace('- Never skip the audit.\n', '').split('\r\n').join('').includes('\n')).toBe(false);
    });
  });

  it('does not change a file for its line endings alone', async () => {
    const content = `# Service\n\n## House rules\n\n- Never skip the audit.\r\n- Always log the depot.\n`;
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { result } = await optimizeRepo(root);
      expect(result).toEqual({ changes: [], sections: [], sizes: [], codexLimits: [] });
    });
  });

  it('keeps the other lines\' endings when a large section moves, with no limit in play', async () => {
    const content = `# Guide\n\n## House rules\n\n- Never skip the audit.\r\n- Always log the depot.\n\n## History\n\n${prose(40, 'history')}\n`;
    await withRepo({ 'CLAUDE.md': content }, async (root) => {
      const result = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      const rewritten = result.changes.find((c) => c.filePath === path.join(root, 'CLAUDE.md'))!.newContent;
      expect(rewritten.split('\r\n').length).toBe(2);
      expect(rewritten).toContain('- Never skip the audit.\r\n- Always log the depot.\n');
    });
  });
});

describe('context optimize: the Codex limit pass ranks sections by the bytes a move saves', () => {
  it('moves the section that saves more bytes, though another has more characters', async () => {
    // "Wide" has fewer characters to move than "Long" and more bytes: each of its letters is two bytes.
    const wide = `## Wide\n\nAlways log the wide depot.\n\n${'ü'.repeat(500)}\n`;
    const long = `## Long\n\nAlways log the long depot.\n\n${'u'.repeat(700)}\n`;
    const head = `# Service\n\n${long}\n${wide}\n## Batches\n\n`;
    const rules: string[] = [];
    // Just over the limit: either section alone brings the file under it.
    for (let i = 1; bytes(head) + bytes(rules.join('\n')) + 1 <= LIMIT + 200; i++) rules.push(`- Never close batch ${i} before its audit line is written.`);
    const content = `${head}${rules.join('\n')}\n`;
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { original, rewritten, result } = await optimizeRepo(root);
      expect(bytes(original)).toBeGreaterThan(LIMIT);
      expect(bytes(original)).toBeLessThan(LIMIT + 300);
      expect(result.sections.filter((s) => s.trigger === 'limit').map((s) => s.heading)).toEqual(['Wide']);
      expect(bytes(rewritten)).toBeLessThanOrEqual(LIMIT);
      expect(result.sections.find((s) => s.heading === 'Wide')!.movedCharacters).toBeLessThan(700);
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

  // The split keeps a table with such a row, so the text around it can move for the limit like any
  // other text. Before, the whole section was left out of this step.
  it('moves the text around a table whose row reads as a rule, and keeps the table', async () => {
    const table = '| Job | Note |\n| --- | --- |\n| a | You must not run this in CI. |\n| b | Runs the slow tests. |\n';
    const jobs = `## Jobs\n\n${prose(12, 'jobs')}\n\n${table}`;
    const small = (i: number): string => `## Depot ${i}\n\nAlways log depot ${i}.\n\n${prose(4, `depot ${i}`)}\n`;
    const content = `# Service\n\n${jobs}\n${Array.from({ length: 120 }, (_, i) => small(i + 1)).join('\n')}`;
    await withRepo({ 'AGENTS.md': content }, async (root) => {
      const { original, rewritten, result } = await optimizeRepo(root);
      expect(bytes(original)).toBeGreaterThan(LIMIT);
      const section = result.sections.find((s) => s.heading === 'Jobs')!;
      expect(section).toMatchObject({ trigger: 'limit', outcome: 'split', keptDirectives: 1, movedDirectives: 0 });
      expect(rewritten).toContain(`\n${table}`);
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
