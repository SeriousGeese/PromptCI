/**
 * Consolidating a mirrored CLAUDE.md with an `@AGENTS.md` import
 * (pcic-1ik0.10). OPT-IN ONLY: the mirrored-files finding is advisory
 * (`autoApplySafe: false`), and the fix engine runs this recipe only when the
 * caller names the finding (`promptci fix --issue <id>`).
 *
 * Why opt-in: Claude Code's memory docs say an import that resolves outside
 * the session's working directory is "external" and needs a one-time
 * approval; declined, it stays disabled. A repo-root CLAUDE.md is also loaded
 * by sessions started in a subdirectory, and from there `@AGENTS.md` is
 * external, so the import loads when the session starts at the repository
 * root but not, without that approval, from a subdirectory (a headless session
 * there was observed not to load it). The copied text loads in both cases.
 * That trade-off is the user's to make.
 *
 * Scope: only a repo-root `CLAUDE.md` copy of the repo-root `AGENTS.md`
 * (same directory, so relative `@` paths in the shared text resolve the same
 * before and after the edit). `.claude/CLAUDE.md` is never edited: relative
 * paths in its shared text would resolve from another directory after the
 * edit, and spotting every such mention is not reliable. GEMINI.md is never edited: Gemini CLI documents
 * `@file.md` imports, but Antigravity CLI, which replaced it for many users,
 * documents that `@filename` does not inline the file. A markdown link is
 * never written: no tool loads one.
 *
 * Refused (no edit, with a reason) unless the copy is exactly "AGENTS.md plus
 * trailing tool-specific sections": see {@link consolidateWithImport}. A
 * second, explicit mode (`subset`, pcic-5rop.64) also accepts a copy that
 * lacks some of AGENTS.md's sections, the state a consolidation leaves: the
 * import then ADDS those sections to what Claude Code reads, which the caller
 * must say (see {@link subsetImportCaveat}).
 *
 * Pure: content in, content out. The caller reads and writes files.
 */

import * as path from 'node:path';
import type { InstructionSection } from './types.js';
import { parseSections } from './scanner.js';
import { scanFencedLines } from './markdown-fences.js';
import { sameSectionText } from './same-text.js';
import { withoutCodeSpans } from './linear-readers.js';

/** The file a mirror group consolidates into. */
export const MIRROR_CANONICAL_BASENAME = 'AGENTS.md';

/**
 * Tools whose instruction file loads an `@path` import, by the file's
 * basename. Used to judge whether a file FORWARDS to AGENTS.md (an import
 * there puts the canonical guidance in that tool's context). The recipe
 * itself edits only CLAUDE.md (see {@link importRecipeTarget}).
 */
const IMPORTING_TOOL_BY_BASENAME: Readonly<Record<string, 'claude-code' | 'gemini-cli'>> = {
  'CLAUDE.md': 'claude-code',
  'GEMINI.md': 'gemini-cli',
};

/** The importing tool for an instruction file, or undefined when it documents no import. */
export function importingToolFor(filePath: string): 'claude-code' | 'gemini-cli' | undefined {
  const base = path.basename(filePath);
  return Object.hasOwn(IMPORTING_TOOL_BY_BASENAME, base) ? IMPORTING_TOOL_BY_BASENAME[base] : undefined;
}

/**
 * The import recipe's rule for which copies it may edit, by repo-relative
 * POSIX path: only the repo-root `CLAUDE.md`, importing the repo-root
 * `AGENTS.md` (`@AGENTS.md`). It is in AGENTS.md's own directory, so a
 * relative `@` path inside the shared text resolves to the same file before
 * and after the edit, and from a session at the repository root the import
 * resolves inside the working directory (not external). `.claude/CLAUDE.md`
 * is refused (its relative paths resolve from `.claude/`), and a CLAUDE.md in
 * a subdirectory too (its import of the root AGENTS.md is external where it is
 * loaded). Returns the import path, or undefined.
 */
export function importRecipeTarget(copyRel: string, canonicalRel: string): string | undefined {
  if (canonicalRel !== MIRROR_CANONICAL_BASENAME) return undefined;
  return copyRel === 'CLAUDE.md' ? 'AGENTS.md' : undefined;
}

/** POSIX path from the importing file's directory to the canonical file. */
export function importTarget(importingFile: string, canonicalFile: string): string {
  return path.relative(path.dirname(importingFile), canonicalFile).split(path.sep).join('/');
}

/** `@path` on a line of its own (trailing spaces allowed). */
const IMPORT_LINE_RE = /^@(\S+)\s*$/;

/** Normalises an import path for comparison: forward slashes, no leading `./`. */
function normImport(p: string): string {
  return p.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
}

/** An HTML block whose content runs to its closing tag (CommonMark type 1). */
const HTML_RAW_BLOCK_RE = /^ {0,3}<(pre|script|style|textarea)(?=[\s>]|$)/i;
/** Any other HTML tag opening a line starts an HTML block that runs to the next blank line. */
const HTML_BLOCK_RE = /^ {0,3}<\/?[A-Za-z][A-Za-z0-9-]*(?=[\s/>]|$)/;

/**
 * Line indices that hold live Markdown text: outside fenced code, HTML
 * comments (`<!-- ... -->`) and HTML blocks (`<pre>` to `</pre>`, or a line
 * opening with a tag such as `<div>` up to the next blank line). Claude Code
 * loads none of those as an import. A line that only partly overlaps a
 * comment counts as inside it. Code spans are removed before looking for a
 * comment, so `` `<!--` `` in prose does not open one. Errs on the side of
 * "not live": a line it cannot place for sure is not counted as an import.
 */
export function liveLines(content: string): boolean[] {
  const lines = content.split(/\r?\n/);
  const fences = scanFencedLines(content);
  const live: boolean[] = [];
  let inComment = false;
  let rawTag: string | undefined;
  let inHtmlBlock = false;
  lines.forEach((line, i) => {
    if (fences[i]?.inFence) {
      live.push(false);
      return;
    }
    if (rawTag !== undefined) {
      live.push(false);
      if (line.toLowerCase().includes(`</${rawTag}>`)) rawTag = undefined;
      return;
    }
    if (inHtmlBlock) {
      if (line.trim() === '') {
        inHtmlBlock = false;
        live.push(true);
      } else {
        live.push(false);
      }
      return;
    }
    if (!inComment) {
      const raw = HTML_RAW_BLOCK_RE.exec(line);
      if (raw) {
        const tag = raw[1]!.toLowerCase();
        if (!line.toLowerCase().includes(`</${tag}>`)) rawTag = tag;
        live.push(false);
        return;
      }
      if (!/^ {0,3}<!--/.test(line) && HTML_BLOCK_RE.test(line)) {
        inHtmlBlock = true;
        live.push(false);
        return;
      }
    }
    let touchedComment = inComment;
    let rest = withoutCodeSpans(line, '');
    for (;;) {
      if (inComment) {
        const close = rest.indexOf('-->');
        if (close < 0) break;
        inComment = false;
        rest = rest.slice(close + 3);
      } else {
        const open = rest.indexOf('<!--');
        if (open < 0) break;
        inComment = true;
        touchedComment = true;
        rest = rest.slice(open + 4);
      }
    }
    live.push(!touchedComment);
  });
  return live;
}

/**
 * Live import lines (outside fences, HTML comments and HTML blocks), as the
 * 1-based line number and the normalised target. The one reader of import
 * lines: agent-practices (does the file forward?) and dead-references (does
 * the import resolve?) both go through it.
 */
export function liveImportLines(content: string): Array<{ line: number; target: string }> {
  const lines = content.split(/\r?\n/);
  const live = liveLines(content);
  const out: Array<{ line: number; target: string }> = [];
  lines.forEach((line, i) => {
    if (!live[i]) return;
    const m = IMPORT_LINE_RE.exec(line);
    if (m) out.push({ line: i + 1, target: normImport(m[1]!) });
  });
  return out;
}

/** One `@path` a tool reads as an import, as {@link importMentions} finds it. */
export type ImportMention = {
  /** 1-based line number. */
  line: number;
  /** The path as written after the `@`, with `\ ` read as a space. */
  written: string;
  /**
   * The readings of `written` that could be the path: itself and, when it ends in
   * punctuation, the same text without it (`@docs/a.md.` at the end of a sentence).
   * The docs do not say where a path ends besides a space, so a caller treats the
   * import as missing only when every reading is.
   */
  readings: string[];
  /** The line holds nothing but `@` imports. */
  ownLine: boolean;
};

/** Punctuation a sentence can put after a path: `see @docs/a.md.`, `(@docs/a.md)`. */
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}']);

/**
 * The line with every Markdown code span blanked out (same length), or
 * `undefined` when a backtick run is left unclosed on the line: a span may then
 * run across lines, and nothing on such a line is read as an import. Linear: a
 * run is closed by the next run of the same length, found through one pointer
 * per length.
 */
export function blankCodeSpans(line: string): string | undefined {
  const runs: Array<{ at: number; len: number }> = [];
  for (let i = 0; i < line.length; ) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    let j = i;
    while (j < line.length && line[j] === '`') j++;
    runs.push({ at: i, len: j - i });
    i = j;
  }
  if (runs.length === 0) return line;
  const byLen = new Map<number, number[]>();
  runs.forEach((r, k) => {
    const list = byLen.get(r.len);
    if (list) list.push(k);
    else byLen.set(r.len, [k]);
  });
  const next = new Map<number, number>();
  const out = line.split('');
  for (let k = 0; k < runs.length; ) {
    const run = runs[k]!;
    const list = byLen.get(run.len)!;
    let p = next.get(run.len) ?? 0;
    while (p < list.length && list[p]! <= k) p++;
    next.set(run.len, p);
    if (p >= list.length) return undefined;
    const close = runs[list[p]!]!;
    for (let x = run.at; x < close.at + close.len; x++) out[x] = ' ';
    k = list[p]! + 1;
  }
  return out.join('');
}

/**
 * The `@path` imports a tool reads in an instruction file, by its documented
 * syntax. Lines {@link liveLines} rules out (fences, HTML comments and blocks),
 * indented code, code spans, and a line with an unclosed code span are never
 * read. A path ends at the first space; `\ ` is an escaped space (Claude Code).
 *
 * - `claude-code`: an `@` at the start of a line or after whitespace begins an
 *   import anywhere in the text, inline in a sentence or in a list item
 *   (code.claude.com/docs/en/memory). The docs say nothing about other text
 *   before the `@` (`(@x.md)`, `user@x.md`), so those are not read.
 * - `gemini-cli`: its docs show imports on lines of their own, several to a line
 *   (`@./header.md @./content.md`), and say nothing about one inside a sentence,
 *   so only a line made of `@` imports is read.
 *
 * Text that is quoted (`@"x.md"`, not imported per the Claude docs), holds a
 * second `@`, or a backslash other than an escaped space, is not returned.
 * Whether a path is a file path at all is the caller's question.
 */
export function importMentions(content: string, tool: 'claude-code' | 'gemini-cli'): ImportMention[] {
  const lines = content.split(/\r?\n/);
  const live = liveLines(content);
  const out: ImportMention[] = [];
  lines.forEach((raw, i) => {
    if (!live[i] || /^(?: {4,}|\t)\S/.test(raw) || !raw.includes('@')) return;
    const line = blankCodeSpans(raw);
    if (line === undefined) return;
    const tokens: Array<{ at: number; written: string; escaped: boolean }> = [];
    for (let at = line.indexOf('@'); at !== -1; at = line.indexOf('@', at + 1)) {
      // `raw`, not the blanked line: text right after a code span is not after whitespace.
      if (at > 0 && !/\s/.test(raw[at - 1]!)) continue;
      let written = '';
      let escaped = false;
      let j = at + 1;
      for (; j < line.length; j++) {
        const c = line[j]!;
        if (c === '\\' && line[j + 1] === ' ') {
          written += ' ';
          escaped = true;
          j++;
          continue;
        }
        if (/\s/.test(c)) break;
        written += c;
      }
      tokens.push({ at, written, escaped });
      at = j - 1;
    }
    if (tokens.length === 0) return;
    const ownLine = line.trim().split(/\s+/).every((t) => t.startsWith('@'));
    if (tool === 'gemini-cli' && (!ownLine || tokens.some((t) => t.escaped))) return;
    for (const { written } of tokens) {
      if (written === '' || /^["']/.test(written) || written.includes('@') || written.includes('\\')) continue;
      let end = written.length;
      while (end > 0 && TRAILING_PUNCTUATION.has(written[end - 1]!)) end--;
      const stripped = written.slice(0, end);
      const readings = stripped === '' ? [] : stripped === written ? [written] : [stripped, written];
      if (readings.length > 0) out.push({ line: i + 1, written, readings, ownLine });
    }
  });
  return out;
}

/** Import targets on live lines of their own (outside fences and HTML comments), normalised. */
export function importTargets(content: string): string[] {
  return liveImportLines(content).map((l) => l.target);
}

/**
 * The repo-relative POSIX paths a file's live import lines point at, resolved
 * from the importing file's directory (the rule both Claude Code and Gemini
 * CLI document).
 */
export function resolvedImports(fileRel: string, content: string): string[] {
  const dir = path.posix.dirname(fileRel.replace(/\\/g, '/'));
  return importTargets(content).map((t) => path.posix.normalize(path.posix.join(dir, t)));
}

/** True when a section is nothing but import lines (and blank lines) under its heading, if any. */
export function isImportOnlySection(section: Pick<InstructionSection, 'text' | 'heading'>): boolean {
  const lines = section.text.split(/\r?\n/).slice(section.heading !== undefined ? 1 : 0);
  const content = lines.map((l) => l.trim()).filter((l) => l !== '');
  return content.length > 0 && content.every((l) => IMPORT_LINE_RE.test(l));
}

/** Leading YAML front matter (`---` ... `---`) line count, 0 when there is none. */
function frontMatterLines(lines: string[]): number {
  if (lines[0]?.trim() !== '---') return 0;
  for (let i = 1; i < lines.length; i++) if (lines[i]!.trim() === '---') return i + 1;
  return 0;
}

/** Heading level of a section (1 for `#`), or 0 for the preamble before the first heading. */
function headingLevel(section: InstructionSection): number {
  if (section.heading === undefined) return 0;
  const m = /^ {0,3}(#{1,6})\s/.exec(section.text.split('\n')[0] ?? '');
  return m ? m[1]!.length : 0;
}

export type ImportConsolidation =
  | {
      ok: true;
      newContent: string;
      /** Headings of the sections dropped from the copy, in order. */
      dropped: string[];
      /** Headings of the copy-only sections kept below the import, in order. */
      kept: string[];
      /**
       * Headings of the canonical sections the copy lacks, in the canonical
       * order: what Claude Code reads after the edit and did not before.
       * Always empty unless `subset` was asked for, and empty when the copy's
       * leading import lines already import the canonical file (Claude Code
       * already reads those sections through it).
       */
      gained: string[];
    }
  | { ok: false; reason: string };

/**
 * Rewrite `copyContent`, a CLAUDE.md that mirrors the canonical AGENTS.md, so
 * it imports the canonical file instead of repeating it. The edit is made
 * only when the copy is exactly "every section of AGENTS.md, then sections
 * only the copy has"; otherwise it is refused with a reason:
 *
 * - every section of the canonical file, its preamble included, must be in
 *   the copy, the same text under {@link sameSectionText} (byte-identical up
 *   to line endings, trailing whitespace, BOM and edge blank lines): an
 *   import must not ADD text Claude did not have;
 * - a copy section under a heading the canonical file also has, with other
 *   text, is drift: refused (importing would put both versions in context);
 * - the copied sections are the canonical sections, once each, in the
 *   canonical order: the import must not reorder what Claude reads;
 * - every dropped section comes before every kept one, and the first kept
 *   section is no deeper than the dropped sections (ignoring an H1 title):
 *   a kept section must not move, or read as part of AGENTS.md (a kept
 *   tail may nest under its own first section);
 * - the copy must be in the canonical file's directory, so a relative `@`
 *   path in the shared text (on its own line or inline in prose) resolves to
 *   the same file before and after the edit;
 * - the canonical file must not hold the same section twice (the copy's
 *   duplicate would be dropped, and the canonical duplicate is then imported);
 * - the canonical file must not import the copy (circular);
 * - there must be something to drop.
 *
 * The import line goes at the top (after front matter) unless the leading
 * import-only block already imports the canonical file. Line endings and
 * the final newline are kept.
 *
 * `subset` (pcic-5rop.64, an explicit second mode): the first rule is
 * relaxed, nothing else. The copy may lack canonical sections (it is a
 * subset of AGENTS.md, as a consolidation leaves it); they are returned as
 * `gained`, because after the edit Claude Code reads them too. The copied
 * sections must still be canonical sections, once each, in the canonical
 * order (with gaps), and drift, a moved or nested kept section, the
 * directory, a canonical duplicate and a circular import are refused as
 * before. Nothing the copy has is lost in either mode: every dropped section
 * is the same text in the canonical file, and every kept one stays.
 */
export function consolidateWithImport(
  copyContent: string,
  canonicalContent: string,
  paths: { copyRel: string; canonicalRel: string; importPath: string },
  options: { subset?: boolean } = {},
): ImportConsolidation {
  const refuse = (reason: string): ImportConsolidation => ({ ok: false, reason });
  if (path.posix.dirname(paths.copyRel) !== path.posix.dirname(paths.canonicalRel)) {
    return refuse(
      `${paths.copyRel} is not in ${paths.canonicalRel}'s directory: relative @ paths in the shared text would resolve from another directory after the edit`,
    );
  }
  if (resolvedImports(paths.canonicalRel, canonicalContent).includes(paths.copyRel)) {
    return refuse(`${paths.canonicalRel} imports ${paths.copyRel} (circular)`);
  }

  const eol = copyContent.includes('\r\n') ? '\r\n' : '\n';
  const canonicalSections = parseSections(canonicalContent, 'canonical');
  const canonicalTexts = new Set(canonicalSections.map((s) => sameSectionText(s)).filter((t) => t !== ''));
  if (canonicalTexts.size !== canonicalSections.filter((s) => sameSectionText(s) !== '').length) {
    return refuse(`${paths.canonicalRel} has the same section more than once; consolidate it there first`);
  }
  const headingKey = (h: string | undefined) => (h ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const canonicalHeadings = new Set(
    canonicalSections.filter((s) => s.heading !== undefined).map((s) => headingKey(s.heading)),
  );

  const lines = copyContent.split(/\r?\n/);
  const frontCount = frontMatterLines(lines);
  const front = lines.slice(0, frontCount);
  const body = lines.slice(frontCount).join('\n');
  const allSections = parseSections(body, 'copy').filter((s) => sameSectionText(s) !== '');
  // Text before the first heading that is only import lines stays on top, as
  // is: it is not content that could move or read as part of AGENTS.md.
  const leading = allSections[0] !== undefined && allSections[0].heading === undefined && isImportOnlySection(allSections[0])
    ? allSections[0]
    : undefined;
  const sections = leading ? allSections.slice(1) : allSections;

  const copyTexts = new Set(sections.map((s) => sameSectionText(s)));
  const missing = canonicalSections.filter((s) => sameSectionText(s) !== '' && !copyTexts.has(sameSectionText(s)));
  if (missing.length > 0 && !options.subset) {
    const names = missing.map((s) => s.heading ?? '(text before the first heading)').join(', ');
    return refuse(`${paths.copyRel} lacks text that ${paths.canonicalRel} has (${names}); an import would add it`);
  }

  const dropped: InstructionSection[] = [];
  const kept: InstructionSection[] = [];
  for (const section of sections) {
    if (canonicalTexts.has(sameSectionText(section))) {
      if (kept.length > 0) {
        return refuse(`a section only ${paths.copyRel} has comes before "${section.heading ?? '(preamble)'}"; it would move`);
      }
      dropped.push(section);
      continue;
    }
    if (section.heading !== undefined && canonicalHeadings.has(headingKey(section.heading))) {
      return refuse(`"${section.heading}" differs between ${paths.copyRel} and ${paths.canonicalRel} (drift)`);
    }
    kept.push(section);
  }
  if (dropped.length === 0) return refuse(`${paths.copyRel} repeats nothing from ${paths.canonicalRel}`);

  // The copied sections must be AGENTS.md's sections, once each, in AGENTS.md's
  // order: otherwise the import changes the order (or count) Claude reads them in.
  // In subset mode the copy may skip sections (the gaps are `gained`), but what
  // it has must still come once each and in that order.
  const canonicalOrder = canonicalSections.map((s) => sameSectionText(s)).filter((t) => t !== '');
  const droppedOrder = dropped.map((s) => sameSectionText(s));
  const positions = droppedOrder.map((t) => canonicalOrder.indexOf(t));
  const inOrder = positions.every((p, i) => i === 0 || p > positions[i - 1]!);
  if (!inOrder || (!options.subset && droppedOrder.length !== canonicalOrder.length)) {
    return refuse(`${paths.copyRel} has the sections of ${paths.canonicalRel} in another order (or more than once)`);
  }

  // A kept tail must start at the top level (no deeper than the dropped
  // sections, an H1 title aside): its first section must not read as part of
  // the last section of AGENTS.md. Sections after it may nest under it.
  const droppedLevels = dropped.map(headingLevel).filter((l) => l >= 2);
  const topLevel = droppedLevels.length > 0 ? Math.min(...droppedLevels) : 2;
  const firstKept = kept[0];
  if (firstKept && (headingLevel(firstKept) === 0 || headingLevel(firstKept) > topLevel)) {
    return refuse(`"${firstKept.heading ?? '(preamble)'}" sits under a section being removed; it would read as part of ${paths.canonicalRel}`);
  }

  const leadingLines = leading ? sameSectionText(leading).split('\n') : [];
  const keptLines = kept.flatMap((s) => s.text.split('\n'));
  // Only an import in the leading import-only block counts as already there:
  // anywhere else (a kept section, raw HTML, a comment) it may not load, and
  // a second import line is harmless.
  const alreadyImports = importTargets(leadingLines.join('\n')).includes(normImport(paths.importPath));
  // Drop only the seams the removals left: the blank lines at the start and
  // end of what is kept. Every dropped section comes before every kept one
  // (refused above otherwise), so the kept sections are one contiguous tail of
  // the copy and every blank line inside it, in a fenced block or not, stays
  // as it was (pcic-pyds).
  let start = 0;
  let end = keptLines.length;
  while (start < end && keptLines[start]!.trim() === '') start++;
  while (end > start && keptLines[end - 1]!.trim() === '') end--;
  const squeezed = keptLines.slice(start, end);

  const head = [...leadingLines, ...(alreadyImports ? [] : [`@${paths.importPath}`])];
  const out = [...front, ...head];
  if (squeezed.length > 0) {
    if (head.length > 0) out.push('');
    out.push(...squeezed);
  }
  const finalNewline = /\r?\n$/.test(copyContent) ? eol : '';
  return {
    ok: true,
    newContent: out.join(eol) + finalNewline,
    dropped: dropped.map((s) => s.heading ?? '(preamble)'),
    kept: kept.map((s) => s.heading ?? '(preamble)'),
    gained: alreadyImports ? [] : missing.map((s) => s.heading ?? '(text before the first heading)'),
  };
}

/**
 * What to say wherever a subset import (`subset`, pcic-5rop.64) is offered:
 * the sections Claude Code gains, and that the copy loses nothing. `gained`
 * is {@link ImportConsolidation}'s list (or a plan's); empty means the copy
 * held every section, so there is nothing to add to the plain import's wording.
 */
export function subsetImportCaveat(gained: readonly string[], canonicalRel: string = MIRROR_CANONICAL_BASENAME): string {
  if (gained.length === 0) return '';
  return (
    `CLAUDE.md has fewer sections than ${canonicalRel}, so after this import Claude Code also reads the ` +
    `${gained.length === 1 ? 'section' : `${gained.length} sections`} only ${canonicalRel} has: ${gained.join(', ')}. ` +
    `Nothing in CLAUDE.md is lost: every section the edit removes is the same text in ${canonicalRel}, and any ` +
    'section only CLAUDE.md has stays below the import.'
  );
}
