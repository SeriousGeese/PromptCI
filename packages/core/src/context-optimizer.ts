import * as path from 'node:path';
import { existsSync } from 'node:fs';
import { RepoTree } from './repo-tree.js';
import { parseSections } from './scanner.js';
import type { InstructionFile, InstructionSection } from './types.js';
import { INSTRUCTION_FILE_TYPES, isOnDemandFileType } from './types.js';
import { alwaysLoadedFiles, buildLoadModel } from './load-model.js';
import { ruleActivation } from './rule-activation.js';
import type { FileChange } from './fix-engine.js';
import { classifyLine, extractDirectives, type DirectiveKind } from './directives.js';
import { describePointer, pointerTarget, splitSection, type KeepUnit, type LineFate, type SplitSentence } from './section-split.js';
import { sentenceRoles } from './sentence-roles.js';
import { rebaseLinks } from './link-rebase.js';

const DATE_PATTERNS = [
  /\b(?:last\s+updated|last\s+modified|updated\s+at|modified\s+at|date)\b\s*:\s*\b\d{4}-\d{2}-\d{2}\b/i,
  /\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}\b/i,
  /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}(?:st|nd|rd|th)?,\s+\d{4}\b/i,
];

// These must match *pasted scan output*, never prose that merely mentions
// PromptCI. `/promptci\s+report/i`, `/latest\s+scan\s+results/i` and
// `/scan\s+history/i` used to be in this list, so any repo documenting PromptCI
// — this one's own README included — had those sections torn out into a
// generated docs file. Every surviving pattern requires a concrete artifact:
// a number the scanner emitted, or the exact title/footer of a generated report.
const SCAN_REPORT_PATTERNS = [
  /health\s+score\s*:\s*\d+/i,
  // The stars and the white space after them are one optional group. Written `\s*\**\s*`, the two
  // runs of white space shared a long run every possible way: quadratic time on a hostile line.
  /files\s+scanned\s*:\s*(?:\*+\s*)?\d+/i,
  /^#{1,6}\s*promptci\s+health\s+report\s*$/im,
  /\bgenerated\s+by\s+\[?promptci\b/i,
];

const BRANCH_TASK_PATTERNS = [
  /current\s+branch\s*:\s*\S+/i,
  /git\s+branch\s*:\s*\S+/i,
  /current\s+task\s*:\s*\S+/i,
];

const LOCAL_PATH_PATTERN = /(?:[a-zA-Z]:\\users\\[a-zA-Z0-9_-]+)|(?:\/users\/[a-zA-Z0-9_-]+\/)|(?:\/home\/(?!runner)[a-zA-Z0-9_-]+\/)/i;

const VOLATILE_PATTERNS = [
  ...DATE_PATTERNS,
  ...SCAN_REPORT_PATTERNS,
  ...BRANCH_TASK_PATTERNS,
  LOCAL_PATH_PATTERN,
];

// The optional word takes the white space before it into its group, for the same reason: with
// `\s*(?:at|on|date)?\s*:` a line of "date" and 400,000 tabs took about a minute.
const VOLATILE_DATE_LINE_RE = /^\s*(?:[-*]\s+)?(?:last\s+)?(?:updated|modified|date|generated)(?:\s*(?:at|on|date))?\s*:\s*(?:\d{4}-\d{2}-\d{2}|\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}(?:st|nd|rd|th)?,\s+\d{4}\b|\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}\b)/i;

function escapeRegExp(string: string): string {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function cleanAbsolutePaths(content: string, repoRoot: string): string {
  const winRoot = repoRoot.replace(/\//g, '\\');
  const unixRoot = repoRoot.replace(/\\/g, '/');

  let updated = content;

  // Replace Windows absolute paths
  const winEscaped = escapeRegExp(winRoot);
  const winRegex = new RegExp(winEscaped + '([^\\s"\'\\)\\>]*)', 'gi');
  updated = updated.replace(winRegex, (match, suffix) => {
    const rel = suffix.replace(/\\/g, '/');
    return '.' + (rel.startsWith('/') ? rel : '/' + rel);
  });

  // Replace Unix absolute paths
  const unixEscaped = escapeRegExp(unixRoot);
  const unixRegex = new RegExp(unixEscaped + '([^\\s"\'\\)\\>]*)', 'gi');
  updated = updated.replace(unixRegex, (match, suffix) => {
    const rel = suffix;
    return '.' + (rel.startsWith('/') ? rel : '/' + rel);
  });

  return updated;
}

export function cleanVolatileDates(content: string): string {
  const lines = content.split(/\r?\n/);
  const filteredLines = lines.filter((line) => !VOLATILE_DATE_LINE_RE.test(line));
  const hasCRLF = content.includes('\r\n');
  return filteredLines.join(hasCRLF ? '\r\n' : '\n');
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export type { KeepUnit } from './section-split.js';

export interface OptimizeOptions {
  repoRoot: string;
  characterLimit?: number;
  docsDir?: string;
  /**
   * A large section moves only when at least this many characters would leave the file once its
   * directives stay. Below it the section is left alone: a new file and a pointer are not worth a
   * few lines. Default: a quarter of `characterLimit`.
   */
  minMovedCharacters?: number;
  /**
   * How much of a paragraph or list item stays when a directive starts in it. `blocks` (the
   * default): all of it, as the author wrote it. `sentences`: only its directive sentences, and
   * its other sentences move. A sentence is never cut.
   */
  keep?: KeepUnit;
  /**
   * The symlinked names of `files` (`AGENTS.md -> CLAUDE.md`), as `scanFilesWithAliases` returns
   * them. An agent reads a file by each of its names, so without them the load model that picks
   * the files to rewrite is the model of a repository with no links: Codex has no file where
   * `AGENTS.md` is a link, and has the wrong one where `AGENTS.override.md` is. A link is never
   * written to, only the file it names.
   */
  aliases?: readonly InstructionFile[];
}

/** One line of a section that `optimizeContext` looked at. */
export interface OptimizedLine {
  /** 1-based line number in the instruction file as it is on disk. */
  line: number;
  text: string;
  /** `stay`: remains in the instruction file. `move`: goes to the new file. `both`: context kept in each (a sub-heading, a table header). */
  fate: LineFate;
  /** The kind of the directive that starts on this line, when one does. */
  directive?: DirectiveKind;
}

/** What `optimizeContext` decided for one section that was large or held volatile text. */
export interface OptimizedSection {
  /** Absolute path of the instruction file. */
  filePath: string;
  heading: string;
  /** 1-based lines of the section in the instruction file as it is on disk. */
  startLine: number;
  endLine: number;
  /** Why the section was looked at. */
  trigger: 'large' | 'volatile';
  /**
   * `moved`: the whole body moved. `split`: its directives stayed and the rest moved. `kept`:
   * nothing moved, because too little would have.
   */
  outcome: 'moved' | 'split' | 'kept';
  /** Absolute path of the new file. Absent when `outcome` is `kept`. */
  targetPath?: string;
  /** The line left under the heading. Absent when `outcome` is `kept`. */
  pointer?: string;
  /** Every non-blank body line with where it goes. For `kept`, where it would have gone. */
  lines: OptimizedLine[];
  /** How many directives start in the lines that stay. */
  keptDirectives: number;
  /**
   * How many rules move. Above zero only when a rule shares a paragraph, list item or code fence
   * with a volatile line (or is nested under such an item), or when a table row that moves reads
   * as a rule: a table cell is a label to the classifier, never a directive. The pointer then says
   * that the file holds rules.
   */
  movedDirectives: number;
  /** Characters that leave the file (or would have, for `kept`), before the pointer is added. */
  movedCharacters: number;
  /** The fewest characters that had to move for this section to be moved. */
  minMovedCharacters: number;
}

/** The size of one rewritten instruction file before and after. */
export interface OptimizedFileSize {
  /** Absolute path of the instruction file. */
  filePath: string;
  charactersBefore: number;
  charactersAfter: number;
}

export interface OptimizeResult {
  changes: FileChange[];
  /** Every section that was large or volatile, moved or not, in file order. */
  sections: OptimizedSection[];
  /** One entry for each instruction file in `changes`. */
  sizes: OptimizedFileSize[];
}

/**
 * `content` without its volatile date lines, and for each line that is left, its 1-based line
 * number in `content`.
 */
function cleanVolatileDatesWithLines(content: string): { cleaned: string; lineNumbers: number[] } {
  const lines = content.split(/\r?\n/);
  const kept: string[] = [];
  const lineNumbers: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (VOLATILE_DATE_LINE_RE.test(lines[i]!)) continue;
    kept.push(lines[i]!);
    lineNumbers.push(i + 1);
  }
  return { cleaned: kept.join(content.includes('\r\n') ? '\r\n' : '\n'), lineNumbers };
}

function isVolatileLine(line: string): boolean {
  return VOLATILE_PATTERNS.some((pat) => pat.test(line));
}

/** A word that states an obligation or a prohibition. */
const RULE_WORD =
  /\b(?:must|shall|should|ought\s+to|always|never|required|forbidden|prohibited|not\s+allowed|may\s+not|cannot|can['’]t|do\s+not|don['’]t|avoid)\b/i;

/**
 * True for a table row with a cell that states a rule: it holds such a word, and the classifier
 * reads the cell's text as a rule when it stands alone ("You must not run this in CI"). A cell that
 * says what a command does ("Run the unit tests") is not one.
 */
function tableRowReadsAsRule(row: string): boolean {
  if (!RULE_WORD.test(row)) return false;
  return row.split('|').some((cell) => {
    if (!RULE_WORD.test(cell)) return false;
    const kind = classifyLine(cell, { heading: null, inCodeFence: false });
    return kind !== null && kind !== 'command';
  });
}

/**
 * The sentences of a file by the line each starts on, for `keep: 'sentences'`. A sentence is a
 * directive when the classifier listed one with its text at its line: the sentence layer says
 * where a sentence starts and ends, and the classifier alone says what a rule is.
 */
function sentencesByLine(
  lines: readonly string[],
  text: string,
  directives: ReadonlyArray<{ kind: DirectiveKind; line: number; text: string }>,
): Map<number, SplitSentence[]> {
  const rules = new Map<string, DirectiveKind>();
  for (const directive of directives) {
    if (directive.kind !== 'command') rules.set(`${directive.line}\u0000${directive.text}`, directive.kind);
  }
  const lineStart: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStart.push(offset);
    offset += line.length + 1;
  }
  const byLine = new Map<number, SplitSentence[]>();
  for (const sentence of sentenceRoles(text).sentences) {
    const start = lineStart[sentence.startLine - 1];
    if (start === undefined) continue;
    const directive = rules.get(`${sentence.startLine}\u0000${sentence.text}`);
    const entry: SplitSentence = { startColumn: sentence.start - start, endLine: sentence.endLine, ...(directive ? { directive } : {}) };
    const list = byLine.get(sentence.startLine);
    if (list) list.push(entry);
    else byLine.set(sentence.startLine, [entry]);
  }
  return byLine;
}

/** A document larger than this is not added to: the section gets a new one. */
const MAX_EARLIER_DOCUMENT_BYTES = 1_000_000;

function trimBlankEnds(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === '') start++;
  while (end > start && lines[end - 1]!.trim() === '') end--;
  return lines.slice(start, end);
}

export async function optimizeContext(
  files: InstructionFile[],
  options: OptimizeOptions
): Promise<OptimizeResult> {
  const repoRoot = path.resolve(options.repoRoot);
  const characterLimit = options.characterLimit ?? 2000;
  const minMovedCharacters = options.minMovedCharacters ?? Math.round(characterLimit / 4);
  const keep: KeepUnit = options.keep ?? 'blocks';

  // The repository as the scan sees it: exact names on every file system, and nothing through a
  // link that leaves the repository.
  const tree = new RepoTree(repoRoot);

  // Resolve targetDocsDir dynamically
  let targetDocsDir = options.docsDir;
  if (!targetDocsDir) {
    // pcic-e6xa: which directory the optimizer writes into is decided through
    // the tree, so a `Docs` committed as a link out of the repository cannot
    // choose it (the write itself is separately guarded by
    // writeTargetWithinRoot). Both names are exact already, so the exact-case
    // lookup changes nothing about which one is picked.
    if (tree.isDir('Docs')) {
      targetDocsDir = 'Docs';
    } else if (tree.isDir('docs')) {
      targetDocsDir = 'docs/ai';
    } else {
      targetDocsDir = 'Docs'; // Default fallback
    }
  }
  const resolvedDocsDir = path.resolve(repoRoot, targetDocsDir);
  // Asked once for each path: a link in a subfolder's file may be written against the root. The
  // tree answers, so that macOS, Windows and Linux agree on "Docs/Testing.md" where the file is
  // "docs/testing.md" (#389).
  const known = new Map<string, boolean>();
  const pathExists = (rel: string): boolean => {
    let found = known.get(rel);
    if (found === undefined) {
      found = tree.exists(rel);
      known.set(rel, found);
    }
    return found;
  };

  /**
   * The document an earlier run moved part of this section into: the one its last pointer names,
   * when that is a file in the docs folder that opens with the section's heading as this tool
   * writes it. Any other target is left alone, and the section gets a new document: a line of a
   * pointer's shape may be the author's, and may name a file of theirs.
   */
  const earlierDocument = (
    sectionLines: readonly string[],
    from: string,
    headingLine: string,
  ): { filePath: string; content: string; pointer: string } | undefined => {
    for (let i = sectionLines.length - 1; i >= 1; i--) {
      const target = pointerTarget(sectionLines[i]!);
      if (target === undefined) continue;
      const filePath = path.resolve(path.dirname(from), target);
      if (path.dirname(filePath) !== resolvedDocsDir || !filePath.toLowerCase().endsWith('.md')) return undefined;
      const earlier = changes.find((c) => c.filePath === filePath);
      let content: string;
      if (earlier) {
        content = earlier.newContent;
      } else {
        const read = tree.readText(filePath, { maxBytes: MAX_EARLIER_DOCUMENT_BYTES });
        if (read.state !== 'found') return undefined;
        content = read.content;
      }
      const first = content.split(/\r?\n/, 1)[0]!;
      if (first.trim() !== headingLine.replace(/\r$/, '').trim()) return undefined;
      return { filePath, content: earlier ? earlier.originalContent : content, pointer: sectionLines[i]!.trim() };
    }
    return undefined;
  };

  const generatedFilenames = new Set<string>();
  const changes: FileChange[] = [];
  const reported: OptimizedSection[] = [];
  const sizes: OptimizedFileSize[] = [];

  // Focus only on agent instruction files. 'readme' is deliberately absent:
  // README.md is a human-facing document that happens to be scanned for
  // context cost, and restructuring someone's README is never what they asked
  // for when they ran `promptci context optimize`. Persona files (SOUL.md,
  // USER.md, TOOLS.md) are excluded for the same reason: they are identity
  // prose a user writes by hand, and `optimize --write` must not restructure them.
  //
  // #270: only files some agent loads on EVERY turn. Moving a section out of a
  // slash command, an output style or a prompt (loaded only when invoked) empties
  // the prompt it exists to hold, and a scoped rule is loaded only for its files, so
  // a link in place of its text is a rule that no longer says anything. The cleaners
  // below are skipped for them too: a date or path in a task prompt may be the task.
  const alwaysLoaded = alwaysLoadedFiles(buildLoadModel(files, options.aliases ?? []));
  const targetFiles = files.filter((f) =>
    INSTRUCTION_FILE_TYPES.has(f.fileType) &&
    f.fileType !== 'persona' &&
    !isOnDemandFileType(f.fileType) &&
    ruleActivation(f) === 'always' &&
    alwaysLoaded.has(f)
  );

  for (const file of targetFiles) {
    const originalContent = file.content;

    // Apply cleaners to the entire file content
    const { cleaned, lineNumbers } = cleanVolatileDatesWithLines(originalContent);
    const cleanedContent = cleanAbsolutePaths(cleaned, repoRoot);
    const hasCRLF = cleanedContent.includes('\r\n');
    const lineEnding = hasCRLF ? '\r\n' : '\n';
    const cleanedLines = cleanedContent.replace(/\r\n/g, '\n').split('\n');
    /** The line of the file on disk that line `n` of the cleaned text came from. */
    const diskLine = (n: number): number => lineNumbers[n - 1] ?? n;

    // Re-parse sections on cleaned content
    const sections = parseSections(cleanedContent, file.path);

    // #622: the lines where a directive starts. They stay in this file when their section moves.
    const directiveLines = new Map<number, DirectiveKind>();
    const cleanedText = cleanedLines.join('\n');
    const directives = extractDirectives(file.path, cleanedText);
    for (const directive of directives) {
      if (!directiveLines.has(directive.line)) directiveLines.set(directive.line, directive.kind);
    }
    const sentences = keep === 'sentences' ? sentencesByLine(cleanedLines, cleanedText, directives) : undefined;

    const sectionsToSplit: Array<{
      section: InstructionSection;
      targetPath: string;
      replacement: string[];
    }> = [];

    for (const sec of sections) {
      if (!sec.heading) continue;

      const isLarge = sec.text.length > characterLimit;
      const isVolatile = VOLATILE_PATTERNS.some((pat) => pat.test(sec.text));
      if (!isLarge && !isVolatile) continue;

      const startIdx = sec.startLine - 1;
      const endIdx = sec.endLine - 1;
      const sectionLines = cleanedLines.slice(startIdx, endIdx + 1);
      // A volatile line takes its paragraph, list item or code fence out of the file, a rule in it
      // included. A section that is volatile only in its heading, or across a line break, has no
      // such line: its rules stay and the rest moves. The heading stays whichever way, and so does
      // the pointer that quotes it.
      const split = splitSection({
        lines: sectionLines,
        startLine: sec.startLine,
        directiveLines,
        mustMove: isVolatile ? isVolatileLine : undefined,
        readsAsRule: tableRowReadsAsRule,
        keep,
        sentences,
      });

      const report: OptimizedSection = {
        filePath: file.path,
        heading: sec.heading,
        startLine: diskLine(sec.startLine),
        endLine: diskLine(sec.endLine),
        trigger: isVolatile ? 'volatile' : 'large',
        outcome: 'kept',
        lines: split.lines.map((l) => ({ ...l, line: diskLine(l.line) })),
        keptDirectives: split.keptDirectives,
        movedDirectives: split.movedDirectives,
        movedCharacters: split.movedCharacters,
        minMovedCharacters,
      };
      reported.push(report);

      // #622: with its directives kept, too little of the section is left to be worth a file. A
      // volatile section is moved for what its lines do to the prompt cache, whatever their size.
      if (split.move.length === 0 || (!isVolatile && split.movedCharacters < minMovedCharacters)) continue;

      const fromDir = path.relative(repoRoot, path.dirname(file.path)).replace(/\\/g, '/');
      const toDir = path.relative(repoRoot, resolvedDocsDir).replace(/\\/g, '/');
      const headingLine = sectionLines[0]!.replace(/^( {0,3})#{1,3}(\s+)/, '$1#$2');
      const endsBlank = sectionLines.length > 1 && sectionLines[sectionLines.length - 1]!.trim() === '';

      // The section already has a pointer from an earlier run, and more of it moves now (a run
      // with `keep: 'sentences'` after one with whole blocks, or a volatile line added since). The
      // text goes into the document that pointer names, so the section keeps one pointer and one
      // document. Only into a document this tool wrote for this heading, in its own folder.
      // And only when that pointer stays where it is: one that is part of a paragraph that moves
      // would leave the section without a pointer.
      const earlier = split.stay.length === 0 ? undefined : earlierDocument(sectionLines, file.path, headingLine);
      if (earlier && split.stay.some((line) => line.trim() === earlier.pointer)) {
        const added = rebaseLinks({ lines: trimBlankEnds(split.move), fromDir, toDir, fromFile: path.basename(file.path), exists: pathExists });
        const existing = changes.find((c) => c.filePath === earlier.filePath);
        const base = existing ? existing.newContent : earlier.content;
        const ending = base.includes('\r\n') ? '\r\n' : lineEnding;
        const newContent = base.replace(/(?:\r?\n)+$/, '') + ending + ending + added.join(ending) + ending;
        if (existing) existing.newContent = newContent;
        else changes.push({ filePath: earlier.filePath, originalContent: earlier.content, newContent });

        const replacement = [sectionLines[0]!, '', ...split.stay];
        if (endsBlank) replacement.push('');
        report.outcome = 'split';
        report.targetPath = earlier.filePath;
        report.pointer = earlier.pointer;
        sectionsToSplit.push({ section: sec, targetPath: earlier.filePath, replacement });
        continue;
      }

      let slug = slugify(sec.heading);
      if (!slug) slug = 'section';

      let candidateFilename = `${slug}.md`;
      let counter = 1;

      while (
        generatedFilenames.has(candidateFilename.toLowerCase()) ||
        existsSync(path.join(resolvedDocsDir, candidateFilename))
      ) {
        counter++;
        candidateFilename = `${slug}-${counter}.md`;
      }

      generatedFilenames.add(candidateFilename.toLowerCase());

      const newFilePath = path.join(resolvedDocsDir, candidateFilename);
      const relPath = path.relative(path.dirname(file.path), newFilePath).replace(/\\/g, '/');
      const pointer = describePointer({
        heading: sec.heading,
        link: `[${targetDocsDir}/${candidateFilename}](${relPath})`,
        keptKinds: split.keptKinds,
        movedDirectives: split.movedDirectives,
        moved: split.moved,
      });

      // The new document: the section's heading as an H1, then what moved.
      let moved: string[];
      if (split.stay.length === 0) {
        // Nothing stays: the section moves as it stood, blank lines and all.
        moved = [headingLine, ...sectionLines.slice(1)];
      } else {
        moved = [headingLine, '', ...split.move];
      }
      // A relative link was written against this file's folder. In the new file it has to name
      // the same target from the docs folder.
      const rebased = rebaseLinks({ lines: trimBlankEnds(moved), fromDir, toDir, fromFile: path.basename(file.path), exists: pathExists });
      changes.push({
        filePath: newFilePath,
        originalContent: '',
        newContent: rebased.join(lineEnding) + lineEnding,
      });

      // What is left: the heading, the directives, then the pointer. The blank line that parted the
      // section from the next heading stays.
      const replacement = [sectionLines[0]!, ''];
      if (split.stay.length > 0) replacement.push(...split.stay, '');
      replacement.push(pointer);
      if (endsBlank) replacement.push('');

      report.outcome = split.stay.length > 0 ? 'split' : 'moved';
      report.targetPath = newFilePath;
      report.pointer = pointer;
      sectionsToSplit.push({ section: sec, targetPath: newFilePath, replacement });
    }

    if (sectionsToSplit.length === 0) {
      // No splits, but check if content changed due to cleaners
      if (cleanedContent !== originalContent) {
        changes.push({
          filePath: file.path,
          originalContent,
          newContent: cleanedContent,
        });
        sizes.push({ filePath: file.path, charactersBefore: originalContent.length, charactersAfter: cleanedContent.length });
      }
      continue;
    }

    // Sort splits in descending startLine to safely splice lines
    sectionsToSplit.sort((a, b) => b.section.startLine - a.section.startLine);

    for (const { section, replacement } of sectionsToSplit) {
      cleanedLines.splice(section.startLine - 1, section.endLine - section.startLine + 1, ...replacement);
    }

    const finalContent = cleanedLines.join(lineEnding);

    if (finalContent !== originalContent) {
      changes.push({
        filePath: file.path,
        originalContent,
        newContent: finalContent,
      });
      sizes.push({ filePath: file.path, charactersBefore: originalContent.length, charactersAfter: finalContent.length });
    }
  }

  return { changes, sections: reported, sizes };
}
