import * as path from 'node:path';
import { existsSync } from 'node:fs';
import { RepoTree } from './repo-tree.js';
import { parseSections } from './scanner.js';
import type { InstructionFile, InstructionSection } from './types.js';
import { INSTRUCTION_FILE_TYPES, isOnDemandFileType } from './types.js';
import { alwaysLoadedFiles, buildLoadModel, codexCutOff, CODEX_PROJECT_DOC_MAX_BYTES } from './load-model.js';
import { ruleActivation } from './rule-activation.js';
import type { FileChange } from './fix-engine.js';
import { classifyLine, extractDirectives, type Directive, type DirectiveKind } from './directives.js';
import {
  describePointer,
  isPointerLine,
  pointerTarget,
  splitSection,
  type KeepUnit,
  type LineFate,
  type SectionSplit,
  type SplitSentence,
} from './section-split.js';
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
  /**
   * Why the section was looked at. `limit`: it is neither large nor volatile, or too little of it
   * would have moved, and it moved to bring an AGENTS.md chain under Codex's byte limit (see
   * {@link CodexLimitOutcome}).
   */
  trigger: 'large' | 'volatile' | 'limit';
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
  /** The fewest characters that had to move for this section to be moved. 0 for the trigger `limit`. */
  minMovedCharacters: number;
}

/** A directive Codex does not read, because it is past the byte limit of the AGENTS.md chain. */
export interface DirectivePastLimit {
  /** Absolute path of the instruction file. */
  filePath: string;
  /**
   * 1-based line of the file on disk where the directive starts. Absent when it could not be
   * matched to a line of the file on disk.
   */
  line?: number;
  /** 1-based line where it starts in the file as this run would write it. */
  lineAfter: number;
  kind: DirectiveKind;
  text: string;
}

/**
 * What `optimizeContext` did about one AGENTS.md chain that was still over Codex's byte limit
 * (`project_doc_max_bytes`, 32 KiB by default) after the usual moves.
 *
 * Codex reads the chain's files root first and stops at the limit, so what is past it is not in
 * Codex's context. For such a chain, more text moves out of sections that are neither large nor
 * volatile: the section that holds the most text that is no directive first, until the chain fits.
 * A directive never moves.
 *
 * When the chain cannot fit whatever moves, only sections that start in the part Codex reads move,
 * and `directivesPastLimit` lists what Codex still does not read.
 */
export interface CodexLimitOutcome {
  /** The working directory of the Codex session: repo-relative with forward slashes, '' for the root. */
  cwd: string;
  /** Absolute paths of the chain's files, root first. */
  files: string[];
  /** The limit, in UTF-8 bytes. */
  limitBytes: number;
  /** The chain's size as it is on disk. */
  bytesOnDisk: number;
  /**
   * The chain's size before any section moved for this chain's limit: with the large and volatile
   * sections moved, and the sections that moved for a shorter chain's limit.
   */
  bytesBefore: number;
  /** The chain's size as this run would leave it. At or under `limitBytes` when the chain now fits. */
  bytesAfter: number;
  /** How many sections moved for this chain's limit. They are in `sections`, with the trigger `limit`. */
  sectionsMoved: number;
  /**
   * The directives past the limit when the chain still does not fit, in the order Codex would have
   * read them. Empty when it fits.
   */
  directivesPastLimit: DirectivePastLimit[];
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
  /**
   * One entry for each Codex AGENTS.md chain that was over Codex's byte limit after the usual moves,
   * the shortest chain first. Empty when none was.
   */
  codexLimits: CodexLimitOutcome[];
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

/** One instruction file while its sections are being planned. Nothing is rendered until every pass is done. */
interface FilePlan {
  file: InstructionFile;
  /** Its place among the files this run works on. */
  fileIndex: number;
  originalContent: string;
  /** The file without its volatile date lines and absolute paths. */
  cleanedContent: string;
  /** The lines of `cleanedContent`, without their line ends. Never changed: `splits` say what replaces what. */
  lines: string[];
  lineEnding: string;
  /** The line of the file on disk that line `n` of the cleaned text came from. */
  diskLine: (n: number) => number;
  sections: InstructionSection[];
  /** The directives of the cleaned text. */
  directives: Directive[];
  directiveLines: Map<number, DirectiveKind>;
  sentences: Map<number, SplitSentence[]> | undefined;
  /** The sections that move, with the lines left in place of each and the bytes that saves. */
  splits: Array<{ section: InstructionSection; replacement: string[]; saved: number }>;
  /** Bytes the `splits` take out of the file, pointers counted. */
  saved: number;
  /** The sections the usual pass looked at, with what it found. */
  looked: Map<InstructionSection, { split: SectionSplit; report: OptimizedSection; volatile: boolean }>;
  /** Where this file's change goes in the result's `changes`. */
  changeIndex: number;
  /** The file's size once its lines are joined with one line ending. Worked out when first needed. */
  joinedBytes?: number;
  /** The bytes before each line of `lines`, line ends counted. Worked out when first needed. */
  bytesBeforeLine?: number[];
  /** The sections the usual pass left alone that could move for Codex's limit. Worked out when first needed. */
  candidates?: LimitCandidate[];
}

/** The planned move of one section. */
interface PreparedMove {
  /** The lines left in the section's place: its heading, what stays, and the pointer. */
  replacement: string[];
  targetPath: string;
  pointer: string;
  outcome: 'moved' | 'split';
  /** The name of the new document, in lower case. Absent when the text is added to an earlier one. */
  filename?: string;
  /** Records the document the text moves to. */
  commit: () => void;
}

/** A section the usual pass left alone, with what would move out of it. */
interface LimitCandidate {
  plan: FilePlan;
  section: InstructionSection;
  sectionLines: string[];
  split: SectionSplit;
  /** Moved, or found not to pay for its pointer. */
  done: boolean;
}

/** UTF-8 bytes that leave a file when `replacement` takes the place of `lines`. Negative when it grows. */
function savedBytes(lines: readonly string[], replacement: readonly string[], lineEnding: string): number {
  let saved = (lines.length - replacement.length) * lineEnding.length;
  for (const line of lines) saved += Buffer.byteLength(line, 'utf8');
  for (const line of replacement) saved -= Buffer.byteLength(line, 'utf8');
  return saved;
}

/**
 * The UTF-8 size of a file as planned, with `more` further bytes saved. A file no section moves out
 * of is written as its cleaned text; any other is its lines joined with one line ending.
 */
function plannedBytes(plan: FilePlan, more?: number): number {
  if (plan.splits.length === 0 && more === undefined) return Buffer.byteLength(plan.cleanedContent, 'utf8');
  if (plan.joinedBytes === undefined) {
    let total = Math.max(plan.lines.length - 1, 0) * plan.lineEnding.length;
    for (const line of plan.lines) total += Buffer.byteLength(line, 'utf8');
    plan.joinedBytes = total;
  }
  return plan.joinedBytes - plan.saved - (more ?? 0);
}

/**
 * How far into a file Codex reads when `room` bytes of its limit are left for it, as bytes of the
 * file's lines as they are now: the sections that move give that many bytes back, so the point lies
 * further on than `room`. A section that starts before it is one Codex reads, at least in part.
 */
function readUpTo(plan: FilePlan, room: number): number {
  if (room <= 0) return 0;
  const before = bytesBeforeLines(plan);
  let saved = 0;
  for (const split of [...plan.splits].sort((a, b) => a.section.startLine - b.section.startLine)) {
    if (before[split.section.startLine - 1]! - saved >= room) break;
    const end = before[split.section.endLine]!;
    // The limit falls inside what is left of this section.
    if (end - saved - split.saved >= room) return end;
    saved += split.saved;
  }
  return room + saved;
}

/** The bytes before each line of a file's cleaned text, with one entry more for its end. */
function bytesBeforeLines(plan: FilePlan): number[] {
  if (!plan.bytesBeforeLine) {
    const out: number[] = [];
    let total = 0;
    for (const line of plan.lines) {
      out.push(total);
      total += Buffer.byteLength(line, 'utf8') + plan.lineEnding.length;
    }
    out.push(total);
    plan.bytesBeforeLine = out;
  }
  return plan.bytesBeforeLine;
}

/**
 * The sections of a file that could move for Codex's limit: those the usual pass left alone, from
 * which some text would move and no rule. A volatile section the usual pass kept has nothing to
 * move. A section whose table row reads as a rule is left out: that row would move with its table.
 */
function limitCandidates(plan: FilePlan, keep: KeepUnit): LimitCandidate[] {
  const moving = new Set(plan.splits.map((s) => s.section));
  const out: LimitCandidate[] = [];
  for (const section of plan.sections) {
    if (!section.heading || moving.has(section)) continue;
    const looked = plan.looked.get(section);
    if (looked?.volatile) continue;
    const sectionLines = plan.lines.slice(section.startLine - 1, section.endLine);
    const split =
      looked?.split ??
      splitSection({
        lines: sectionLines,
        startLine: section.startLine,
        directiveLines: plan.directiveLines,
        readsAsRule: tableRowReadsAsRule,
        keep,
        sentences: plan.sentences,
      });
    if (split.move.length === 0 || split.movedCharacters <= 0 || split.movedDirectives > 0) continue;
    out.push({ plan, section, sectionLines, split, done: false });
  }
  return out;
}

/**
 * The directives of a file as this run would write it, each with the line it starts on in the file
 * on disk. A directive that stays is the author's own text, in its original order, so each is
 * matched to the next directive of the same kind and text in the file on disk.
 *
 * A pointer this tool wrote is left out: the classifier reads its "Read it when ..." as an
 * instruction, but it is no rule of the author's.
 */
function directivesWithDiskLines(file: InstructionFile, content: string, plan: FilePlan | undefined): DirectivePastLimit[] {
  const text = content.replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const after = extractDirectives(file.path, text).filter((d) => !isPointerLine(lines[d.line - 1] ?? ''));
  if (!plan || content === plan.cleanedContent) {
    return after.map((d) => ({ filePath: file.path, line: plan ? plan.diskLine(d.line) : d.line, lineAfter: d.line, kind: d.kind, text: d.text }));
  }
  const key = (d: Directive): string => `${d.kind}\u0000${d.text}`;
  const places = new Map<string, { at: number[]; next: number }>();
  for (const [i, d] of plan.directives.entries()) {
    const entry = places.get(key(d));
    if (entry) entry.at.push(i);
    else places.set(key(d), { at: [i], next: 0 });
  }
  let from = 0;
  return after.map((d) => {
    const entry = places.get(key(d));
    let line: number | undefined;
    if (entry) {
      while (entry.next < entry.at.length && entry.at[entry.next]! < from) entry.next++;
      if (entry.next < entry.at.length) {
        const index = entry.at[entry.next]!;
        entry.next++;
        from = index + 1;
        line = plan.diskLine(plan.directives[index]!.line);
      }
    }
    return { filePath: file.path, ...(line !== undefined ? { line } : {}), lineAfter: d.line, kind: d.kind, text: d.text };
  });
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
  const reported: Array<{ report: OptimizedSection; fileIndex: number }> = [];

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
  const model = buildLoadModel(files, options.aliases ?? []);
  const alwaysLoaded = alwaysLoadedFiles(model);
  const targetFiles = files.filter((f) =>
    INSTRUCTION_FILE_TYPES.has(f.fileType) &&
    f.fileType !== 'persona' &&
    !isOnDemandFileType(f.fileType) &&
    ruleActivation(f) === 'always' &&
    alwaysLoaded.has(f)
  );

  /**
   * Plans the move of one section: the document its text goes to, and the lines left in its place.
   * Nothing is recorded until `commit` is called, so a move that turns out not to pay can be dropped.
   */
  const prepareMove = (
    plan: FilePlan,
    sec: InstructionSection,
    sectionLines: readonly string[],
    split: SectionSplit,
    /** Names of new documents that are planned and not recorded yet. */
    alsoTaken?: ReadonlySet<string>,
  ): PreparedMove => {
    const file = plan.file;
    const lineEnding = plan.lineEnding;
    const heading = sec.heading!;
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
      const replacement = [sectionLines[0]!, '', ...split.stay];
      if (endsBlank) replacement.push('');
      return {
        replacement,
        targetPath: earlier.filePath,
        pointer: earlier.pointer,
        outcome: 'split',
        commit: () => {
          const existing = changes.find((c) => c.filePath === earlier.filePath);
          const base = existing ? existing.newContent : earlier.content;
          const ending = base.includes('\r\n') ? '\r\n' : lineEnding;
          const newContent = base.replace(/(?:\r?\n)+$/, '') + ending + ending + added.join(ending) + ending;
          if (existing) existing.newContent = newContent;
          else changes.push({ filePath: earlier.filePath, originalContent: earlier.content, newContent });
        },
      };
    }

    let slug = slugify(heading);
    if (!slug) slug = 'section';

    let candidateFilename = `${slug}.md`;
    let counter = 1;

    while (
      generatedFilenames.has(candidateFilename.toLowerCase()) ||
      alsoTaken?.has(candidateFilename.toLowerCase()) ||
      existsSync(path.join(resolvedDocsDir, candidateFilename))
    ) {
      counter++;
      candidateFilename = `${slug}-${counter}.md`;
    }

    const newFilePath = path.join(resolvedDocsDir, candidateFilename);
    const relPath = path.relative(path.dirname(file.path), newFilePath).replace(/\\/g, '/');
    const pointer = describePointer({
      heading,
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

    // What is left: the heading, the directives, then the pointer. The blank line that parted the
    // section from the next heading stays.
    const replacement = [sectionLines[0]!, ''];
    if (split.stay.length > 0) replacement.push(...split.stay, '');
    replacement.push(pointer);
    if (endsBlank) replacement.push('');

    return {
      replacement,
      targetPath: newFilePath,
      pointer,
      outcome: split.stay.length > 0 ? 'split' : 'moved',
      filename: candidateFilename.toLowerCase(),
      commit: () => {
        generatedFilenames.add(candidateFilename.toLowerCase());
        // A relative link was written against this file's folder. In the new file it has to name
        // the same target from the docs folder.
        const rebased = rebaseLinks({ lines: trimBlankEnds(moved), fromDir, toDir, fromFile: path.basename(file.path), exists: pathExists });
        changes.push({
          filePath: newFilePath,
          originalContent: '',
          newContent: rebased.join(lineEnding) + lineEnding,
        });
      },
    };
  };

  /** Records a planned move: the document, the lines left in the file, and what the plan says of it. */
  const commitMove = (plan: FilePlan, sec: InstructionSection, sectionLines: readonly string[], move: PreparedMove, report: OptimizedSection): void => {
    move.commit();
    report.outcome = move.outcome;
    report.targetPath = move.targetPath;
    report.pointer = move.pointer;
    const saved = savedBytes(sectionLines, move.replacement, plan.lineEnding);
    plan.splits.push({ section: sec, replacement: move.replacement, saved });
    plan.saved += saved;
  };

  const plans: FilePlan[] = [];

  for (const [fileIndex, file] of targetFiles.entries()) {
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

    const plan: FilePlan = {
      file,
      fileIndex,
      originalContent,
      cleanedContent,
      lines: cleanedLines,
      lineEnding,
      diskLine,
      sections,
      directives,
      directiveLines,
      sentences,
      splits: [],
      saved: 0,
      looked: new Map(),
      changeIndex: 0,
    };
    plans.push(plan);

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
      reported.push({ report, fileIndex });
      plan.looked.set(sec, { split, report, volatile: isVolatile });

      // #622: with its directives kept, too little of the section is left to be worth a file. A
      // volatile section is moved for what its lines do to the prompt cache, whatever their size.
      if (split.move.length === 0 || (!isVolatile && split.movedCharacters < minMovedCharacters)) continue;

      commitMove(plan, sec, sectionLines, prepareMove(plan, sec, sectionLines, split), report);
    }

    // Where this file's own change goes in `changes`: after the documents its sections moved into.
    plan.changeIndex = changes.length;
  }

  // ── Codex's byte limit ──
  //
  // Codex reads its AGENTS.md chain root first and stops at `project_doc_max_bytes`. Since a
  // section's directives stay in the file when it moves, a file of many small sections, or of
  // rules, can be over that limit after the moves above, and the rules past it are then not in
  // Codex's context at all. So for a chain that is still over the limit, text moves out of the
  // sections that were left alone, the section with the most text to move first, until the chain
  // fits. The same split decides what moves, so a directive never does. A chain of another agent,
  // and a chain that fits, is not looked at.
  //
  // A chain that cannot fit even so (its rules alone are over the limit) is cut off whatever moves.
  // There only the sections Codex reads move, so that more of the rules after them come under the
  // limit; the text past the limit is left as it is.
  const planOf = new Map<InstructionFile, FilePlan>(plans.map((plan) => [plan.file, plan]));
  const bytesOf = (file: InstructionFile): number => {
    const plan = planOf.get(file);
    return plan ? plannedBytes(plan) : Buffer.byteLength(file.content, 'utf8');
  };
  const chains = model.contexts
    .filter((ctx) => ctx.agent === 'codex' && ctx.chain !== undefined)
    .map((ctx) => ({ cwd: ctx.cwd, chain: ctx.chain! }))
    .sort((a, b) => a.chain.length - b.chain.length || (a.cwd < b.cwd ? -1 : a.cwd > b.cwd ? 1 : 0));

  const overLimit: Array<{ cwd: string; chain: InstructionFile[]; bytesBefore: number; sectionsMoved: number }> = [];
  for (const { cwd, chain } of chains) {
    let total = 0;
    for (const file of chain) total += bytesOf(file);
    if (total <= CODEX_PROJECT_DOC_MAX_BYTES) continue;
    const outcome = { cwd, chain, bytesBefore: total, sectionsMoved: 0 };
    overLimit.push(outcome);

    // The chain's last file first: it is the one the limit cuts, and a file nearer the root is
    // read by more sessions, so it changes only when the files below it have nothing left to move.
    // Within a file, the section with the most text to move first; of two with as much, the earlier.
    const candidates: Array<{ candidate: LimitCandidate; chainIndex: number }> = [];
    for (const [chainIndex, file] of chain.entries()) {
      const plan = planOf.get(file);
      if (!plan) continue;
      plan.candidates ??= limitCandidates(plan, keep);
      for (const candidate of plan.candidates) if (!candidate.done) candidates.push({ candidate, chainIndex });
    }
    candidates.sort(
      (a, b) =>
        b.chainIndex - a.chainIndex ||
        b.candidate.split.movedCharacters - a.candidate.split.movedCharacters ||
        a.candidate.section.startLine - b.candidate.section.startLine,
    );

    // Whether the chain can fit at all: the same moves in the same order, none of them recorded.
    const planned = new Map<FilePlan, number>();
    const names = new Set<string>();
    let reachable = total;
    for (const { candidate } of candidates) {
      if (reachable <= CODEX_PROJECT_DOC_MAX_BYTES) break;
      const { plan, section, sectionLines, split } = candidate;
      const move = prepareMove(plan, section, sectionLines, split, names);
      const more = planned.get(plan);
      const before = plannedBytes(plan, more);
      const after = plannedBytes(plan, (more ?? 0) + savedBytes(sectionLines, move.replacement, plan.lineEnding));
      if (after >= before) continue;
      planned.set(plan, (more ?? 0) + before - after);
      if (move.filename) names.add(move.filename);
      reachable -= before - after;
    }
    const canFit = reachable <= CODEX_PROJECT_DOC_MAX_BYTES;

    for (;;) {
      if (total <= CODEX_PROJECT_DOC_MAX_BYTES) break;
      // A chain that cannot fit is cut off wherever its sections go. Then a section moves only when
      // it starts in the part Codex reads: that brings later text, and its rules, under the limit.
      // Moving text Codex does not reach would change nothing for it.
      let reads: Map<FilePlan, number> | undefined;
      if (!canFit) {
        reads = new Map();
        let offset = 0;
        for (const file of chain) {
          const plan = planOf.get(file);
          if (plan) reads.set(plan, readUpTo(plan, CODEX_PROJECT_DOC_MAX_BYTES - offset));
          offset += bytesOf(file);
        }
      }
      const next = candidates.find(
        ({ candidate }) =>
          !candidate.done &&
          (!reads || bytesBeforeLines(candidate.plan)[candidate.section.startLine - 1]! < (reads.get(candidate.plan) ?? 0)),
      );
      if (!next) break;
      const { plan, section, sectionLines, split } = next.candidate;
      next.candidate.done = true;
      const move = prepareMove(plan, section, sectionLines, split);
      // The pointer costs bytes too. A section whose moved text is shorter than its pointer stays.
      const before = plannedBytes(plan);
      const after = plannedBytes(plan, savedBytes(sectionLines, move.replacement, plan.lineEnding));
      if (after >= before) continue;

      const looked = plan.looked.get(section);
      const report: OptimizedSection = looked?.report ?? {
        filePath: plan.file.path,
        heading: section.heading!,
        startLine: plan.diskLine(section.startLine),
        endLine: plan.diskLine(section.endLine),
        trigger: 'limit',
        outcome: 'kept',
        lines: split.lines.map((l) => ({ ...l, line: plan.diskLine(l.line) })),
        keptDirectives: split.keptDirectives,
        movedDirectives: split.movedDirectives,
        movedCharacters: split.movedCharacters,
        minMovedCharacters: 0,
      };
      report.trigger = 'limit';
      report.minMovedCharacters = 0;
      if (!looked) reported.push({ report, fileIndex: plan.fileIndex });
      commitMove(plan, section, sectionLines, move, report);
      total -= before - after;
      outcome.sectionsMoved++;
    }
  }

  // Each file as this run leaves it. Its change goes where it went before there was a limit pass:
  // after the documents of its own sections. The last file first, so the places stay right.
  const sizes: OptimizedFileSize[] = [];
  const finalContent = new Map<InstructionFile, string>();
  for (const plan of [...plans].reverse()) {
    let content = plan.cleanedContent;
    if (plan.splits.length > 0) {
      // Sort splits in descending startLine to safely splice lines
      plan.splits.sort((a, b) => b.section.startLine - a.section.startLine);
      const lines = [...plan.lines];
      for (const { section, replacement } of plan.splits) {
        lines.splice(section.startLine - 1, section.endLine - section.startLine + 1, ...replacement);
      }
      content = lines.join(plan.lineEnding);
    }
    finalContent.set(plan.file, content);
    if (content === plan.originalContent) continue;
    changes.splice(plan.changeIndex, 0, { filePath: plan.file.path, originalContent: plan.originalContent, newContent: content });
    sizes.unshift({ filePath: plan.file.path, charactersBefore: plan.originalContent.length, charactersAfter: content.length });
  }

  // What Codex still does not read, for each chain that did not fit after the usual moves.
  const contentOf = (file: InstructionFile): string => finalContent.get(file) ?? file.content;
  const directivesAfter = new Map<InstructionFile, DirectivePastLimit[]>();
  const directivesOfFile = (file: InstructionFile): DirectivePastLimit[] => {
    let list = directivesAfter.get(file);
    if (!list) {
      list = directivesWithDiskLines(file, contentOf(file), planOf.get(file));
      directivesAfter.set(file, list);
    }
    return list;
  };
  const codexLimits: CodexLimitOutcome[] = overLimit.map(({ cwd, chain, bytesBefore, sectionsMoved }) => {
    const after = chain.map((file) => ({ ...file, content: contentOf(file) }));
    const sizesAfter = after.map((file) => Buffer.byteLength(file.content, 'utf8'));
    const bytesAfter = sizesAfter.reduce((sum, n) => sum + n, 0);
    const directivesPastLimit: DirectivePastLimit[] = [];
    if (bytesAfter > CODEX_PROJECT_DOC_MAX_BYTES) {
      // The load model's own line for where Codex stops, so that this list and the scan agree.
      const cut = codexCutOff(after);
      let read = 0;
      for (const [i, file] of chain.entries()) {
        if (read >= CODEX_PROJECT_DOC_MAX_BYTES) {
          for (const directive of directivesOfFile(file)) directivesPastLimit.push(directive);
        } else if (read + sizesAfter[i]! > CODEX_PROJECT_DOC_MAX_BYTES) {
          const lastLine = cut?.line ?? 0;
          for (const directive of directivesOfFile(file)) if (directive.lineAfter > lastLine) directivesPastLimit.push(directive);
        }
        read += sizesAfter[i]!;
      }
    }
    return {
      cwd,
      files: chain.map((file) => file.path),
      limitBytes: CODEX_PROJECT_DOC_MAX_BYTES,
      bytesOnDisk: chain.reduce((sum, file) => sum + Buffer.byteLength(file.content, 'utf8'), 0),
      bytesBefore,
      bytesAfter,
      sectionsMoved,
      directivesPastLimit,
    };
  });

  // In file order, whichever pass moved a section.
  reported.sort((a, b) => a.fileIndex - b.fileIndex || a.report.startLine - b.report.startLine);

  return { changes, sections: reported.map((r) => r.report), sizes, codexLimits };
}
