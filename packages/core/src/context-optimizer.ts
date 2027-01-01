import * as path from 'node:path';
import { existsSync } from 'node:fs';
import { RepoTree } from './repo-tree.js';
import { parseSections } from './scanner.js';
import type { InstructionFile, InstructionSection } from './types.js';
import { INSTRUCTION_FILE_TYPES, isOnDemandFileType } from './types.js';
import { alwaysLoadedFiles, buildLoadModel, CODEX_PROJECT_DOC_MAX_BYTES } from './load-model.js';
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
  return cleanVolatileDatesWithLines(content).cleaned;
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
  /**
   * The kind of the directive that starts on this line, when one does. For a table row that stays
   * because one of its cells states a rule, the kind of that rule.
   */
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
  /**
   * How many directives start in the lines that stay. A table row that states a rule in one of its
   * cells counts as one: the classifier reads a cell as a label, but the row stays like a directive,
   * and its table with it.
   */
  keptDirectives: number;
  /**
   * How many rules move. Always 0: a directive never moves, and neither does a table row that states
   * a rule. Up to 0.6.0 such a row moved with its table and was counted here.
   */
  movedDirectives: number;
  /** Characters that leave the file (or would have, for `kept`), before the pointer is added. */
  movedCharacters: number;
  /** The fewest characters that had to move for this section to be moved. 0 for the trigger `limit`. */
  minMovedCharacters: number;
  /**
   * The Codex session the section moved for: the `cwd` of its {@link CodexLimitOutcome}, '' for the
   * root. Present only with the trigger `limit`. A file near the root is part of the chain of every
   * session below it, so it can change for a subfolder's session while its own chain fits.
   */
  limitCwd?: string;
}

/**
 * A directive Codex does not read whole, because of the byte limit of the AGENTS.md chain: one past
 * the limit, or the one the limit cuts through.
 */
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
  /**
   * Present when the limit falls inside the directive: it starts in the part Codex reads and ends
   * past it, so Codex reads `bytesRead` of its `bytes` (UTF-8 bytes of the file as this run would
   * write it, from where the sentence or command starts to where it ends). At most one directive of
   * a chain has it, and it is the first of the list.
   */
  cut?: { bytesRead: number; bytes: number };
}

/**
 * What `optimizeContext` did about one AGENTS.md chain that was still over Codex's byte limit
 * (`project_doc_max_bytes`, 32 KiB by default) after the usual moves.
 *
 * Codex reads the chain's files root first and stops at the limit, so what is past it is not in
 * Codex's context. For such a chain, more text moves out of sections that are neither large nor
 * volatile: the section whose move saves the most bytes first, until the chain fits. A directive
 * never moves.
 *
 * A file can be in a chain twice (a subfolder's `AGENTS.md` that is a link to the root file). Codex
 * reads it twice, so its bytes, and what a move saves, count twice.
 *
 * When the chain cannot fit whatever moves, only sections that start in the part Codex reads move,
 * and `directivesPastLimit` lists what Codex still does not read.
 */
export interface CodexLimitOutcome {
  /** The working directory of the Codex session: repo-relative with forward slashes, '' for the root. */
  cwd: string;
  /** Absolute paths of the chain's files, root first. A file Codex reads twice is there twice. */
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
   * The directives Codex does not read whole when the chain still does not fit, in the order Codex
   * would have read them: first the one the limit cuts through, if there is one, then those past
   * the limit. Empty when the chain fits. A directive of a file Codex read earlier in the chain is
   * not listed for the second copy.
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
  const { lines, lineEnds } = splitLines(content);
  const kept: string[] = [];
  const lineNumbers: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (VOLATILE_DATE_LINE_RE.test(lines[i]!)) continue;
    // Each line keeps its own ending, so a file with both kinds is not rewritten for that alone.
    kept.push(lines[i]! + lineEnds[i]!);
    lineNumbers.push(i + 1);
  }
  // The last line that is left ends the text: it has no line ending after it.
  if (kept.length > 0 && lineNumbers[lineNumbers.length - 1] !== lines.length) {
    kept[kept.length - 1] = kept[kept.length - 1]!.replace(/\r?\n$/, '');
  }
  return { cleaned: kept.join(''), lineNumbers };
}

/**
 * The lines of a text without their line endings, and the ending each had (`\r\n`, `\n`, or ''
 * for the last line).
 */
function splitLines(content: string): { lines: string[]; lineEnds: string[] } {
  const raw = content.split('\n');
  const lines: string[] = [];
  const lineEnds: string[] = [];
  for (const [i, line] of raw.entries()) {
    if (i === raw.length - 1) {
      lines.push(line);
      lineEnds.push('');
    } else if (line.endsWith('\r')) {
      lines.push(line.slice(0, -1));
      lineEnds.push('\r\n');
    } else {
      lines.push(line);
      lineEnds.push('\n');
    }
  }
  return { lines, lineEnds };
}

function isVolatileLine(line: string): boolean {
  return VOLATILE_PATTERNS.some((pat) => pat.test(line));
}

/** A word that states an obligation or a prohibition. */
const RULE_WORD =
  /\b(?:must|shall|should|ought\s+to|always|never|required|forbidden|prohibited|not\s+allowed|may\s+not|cannot|can['’]t|do\s+not|don['’]t|avoid)\b/i;

/**
 * The kind of the rule that a table row states in one of its cells, or null: the cell holds such a
 * word, and the classifier reads the cell's text as a rule when it stands alone ("You must not run
 * this in CI"). A cell that says what a command does ("Run the unit tests") states none. Of two
 * cells that state a rule, the first gives the kind.
 */
function ruleInTableRow(row: string): DirectiveKind | null {
  if (!RULE_WORD.test(row)) return null;
  for (const cell of row.split('|')) {
    if (!RULE_WORD.test(cell)) continue;
    const kind = classifyLine(cell, { heading: null, inCodeFence: false });
    if (kind !== null && kind !== 'command') return kind;
  }
  return null;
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
  /** The ending of each line of `lines` in `cleanedContent`: `\r\n`, `\n`, or '' for the last. */
  lineEnds: string[];
  /**
   * The ending most lines of the file have. The lines this run writes (a pointer, the lines left of
   * a section that moves, a new document) end with it; every other line keeps its own.
   */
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
  /** The UTF-8 size of `cleanedContent`. Worked out when first needed. */
  cleanedBytes?: number;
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
  /**
   * The bytes its move takes out of the file, pointer counted, as worked out when it was first
   * ranked. The sections are ranked by it.
   */
  saved?: number;
  /** Moved, or found not to pay for its pointer. */
  done: boolean;
}

/**
 * The ending of each line of `replacement` when it takes the place of `section`: the file's usual
 * one, and after the last line none when the section ends the file.
 */
function replacementEnd(plan: FilePlan, section: InstructionSection, index: number, count: number): string {
  return index === count - 1 && plan.lineEnds[section.endLine - 1] === '' ? '' : plan.lineEnding;
}

/**
 * UTF-8 bytes that leave a file when `replacement` takes the place of `section`, line endings
 * counted as they are on each line. Negative when the file grows.
 */
function savedBytes(plan: FilePlan, section: InstructionSection, replacement: readonly string[]): number {
  let saved = 0;
  for (let i = section.startLine - 1; i < section.endLine; i++) {
    saved += Buffer.byteLength(plan.lines[i]!, 'utf8') + plan.lineEnds[i]!.length;
  }
  for (const [i, line] of replacement.entries()) {
    saved -= Buffer.byteLength(line, 'utf8') + replacementEnd(plan, section, i, replacement.length).length;
  }
  return saved;
}

/** The UTF-8 size of a file as planned, with `more` further bytes saved. */
function plannedBytes(plan: FilePlan, more?: number): number {
  plan.cleanedBytes ??= Buffer.byteLength(plan.cleanedContent, 'utf8');
  return plan.cleanedBytes - plan.saved - (more ?? 0);
}

/** The file as this run leaves it: each section that moves replaced, every other line as it was. */
function renderPlan(plan: FilePlan): string {
  if (plan.splits.length === 0) return plan.cleanedContent;
  const splits = [...plan.splits].sort((a, b) => a.section.startLine - b.section.startLine);
  const out: string[] = [];
  let next = 0;
  for (let i = 0; i < plan.lines.length; i++) {
    const split = splits[next];
    if (split && i === split.section.startLine - 1) {
      for (const [k, line] of split.replacement.entries()) {
        out.push(line, replacementEnd(plan, split.section, k, split.replacement.length));
      }
      i = split.section.endLine - 1;
      next++;
    } else {
      out.push(plan.lines[i]!, plan.lineEnds[i]!);
    }
  }
  return out.join('');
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
    for (const [i, line] of plan.lines.entries()) {
      out.push(total);
      total += Buffer.byteLength(line, 'utf8') + plan.lineEnds[i]!.length;
    }
    out.push(total);
    plan.bytesBeforeLine = out;
  }
  return plan.bytesBeforeLine;
}

/**
 * The sections of a file that could move for Codex's limit: those the usual pass left alone, from
 * which some text would move and no rule. A volatile section the usual pass kept has nothing to
 * move. A table with a row that reads as a rule stays in its section, as in the usual pass.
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
        ruleInRow: ruleInTableRow,
        keep,
        sentences: plan.sentences,
      });
    if (split.move.length === 0 || split.movedCharacters <= 0 || split.movedDirectives > 0) continue;
    out.push({ plan, section, sectionLines, split, done: false });
  }
  return out;
}

/** A directive of a file as this run would write it, with the bytes of that file it takes up. */
interface PlacedDirective extends DirectivePastLimit {
  /** Where the sentence or command starts and ends, in UTF-8 bytes of the file: `[startByte, endByte)`. */
  startByte: number;
  endByte: number;
}

/**
 * The directives of a file as this run would write it, each with the line it starts on in the file
 * on disk and the bytes it takes up. A directive that stays is the author's own text, in its
 * original order, so each is matched to the next directive of the same kind and text in the file on
 * disk.
 *
 * A pointer this tool wrote is left out: the classifier reads its "Read it when ..." as an
 * instruction, but it is no rule of the author's.
 */
function directivesWithDiskLines(file: InstructionFile, content: string, plan: FilePlan | undefined): PlacedDirective[] {
  const { lines, lineEnds } = splitLines(content);
  const text = lines.join('\n');
  const after = extractDirectives(file.path, text).filter((d) => !isPointerLine(lines[d.line - 1] ?? ''));

  // Where each line starts: in characters of `text`, and in bytes of `content`.
  const charStart: number[] = [];
  const byteStart: number[] = [];
  let chars = 0;
  let bytes = 0;
  for (const [i, line] of lines.entries()) {
    charStart.push(chars);
    byteStart.push(bytes);
    chars += line.length + 1;
    bytes += Buffer.byteLength(line, 'utf8') + lineEnds[i]!.length;
  }
  /** The byte of `content` at character `column` of a line. */
  const byteAt = (line: number, column: number): number => {
    const lineText = lines[line - 1] ?? '';
    return (byteStart[line - 1] ?? bytes) + Buffer.byteLength(lineText.slice(0, Math.max(0, Math.min(column, lineText.length))), 'utf8');
  };
  // The sentence layer says where a rule starts and ends. A command is on its own line.
  const sentences = new Map<string, { start: number; end: number; endLine: number }>();
  for (const sentence of sentenceRoles(text).sentences) {
    const key = `${sentence.startLine}\u0000${sentence.text}`;
    if (!sentences.has(key)) sentences.set(key, { start: sentence.start, end: sentence.end, endLine: sentence.endLine });
  }
  const span = (d: Directive): { startByte: number; endByte: number } => {
    const sentence = d.kind === 'command' ? undefined : sentences.get(`${d.line}\u0000${d.text}`);
    if (sentence && charStart[d.line - 1] !== undefined && charStart[sentence.endLine - 1] !== undefined) {
      return {
        startByte: byteAt(d.line, sentence.start - charStart[d.line - 1]!),
        endByte: byteAt(sentence.endLine, sentence.end - charStart[sentence.endLine - 1]!),
      };
    }
    const lineText = lines[d.line - 1] ?? '';
    const at = lineText.indexOf(d.text);
    if (at >= 0) return { startByte: byteAt(d.line, at), endByte: byteAt(d.line, at + d.text.length) };
    return { startByte: byteAt(d.line, lineText.length - lineText.trimStart().length), endByte: byteAt(d.line, lineText.trimEnd().length) };
  };

  if (!plan || content === plan.cleanedContent) {
    return after.map((d) => ({ filePath: file.path, line: plan ? plan.diskLine(d.line) : d.line, lineAfter: d.line, kind: d.kind, text: d.text, ...span(d) }));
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
    return { filePath: file.path, ...(line !== undefined ? { line } : {}), lineAfter: d.line, kind: d.kind, text: d.text, ...span(d) };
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
  const commitMove = (plan: FilePlan, sec: InstructionSection, move: PreparedMove, report: OptimizedSection): void => {
    move.commit();
    report.outcome = move.outcome;
    report.targetPath = move.targetPath;
    report.pointer = move.pointer;
    const saved = savedBytes(plan, sec, move.replacement);
    plan.splits.push({ section: sec, replacement: move.replacement, saved });
    plan.saved += saved;
  };

  const plans: FilePlan[] = [];

  for (const [fileIndex, file] of targetFiles.entries()) {
    const originalContent = file.content;

    // Apply cleaners to the entire file content
    const { cleaned, lineNumbers } = cleanVolatileDatesWithLines(originalContent);
    const cleanedContent = cleanAbsolutePaths(cleaned, repoRoot);
    const { lines: cleanedLines, lineEnds } = splitLines(cleanedContent);
    // The ending most lines have. A file of one kind, as nearly every file is, has that one.
    const crlfLines = lineEnds.filter((end) => end === '\r\n').length;
    const lineEnding = crlfLines > 0 && crlfLines >= lineEnds.length - 1 - crlfLines ? '\r\n' : '\n';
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
      lineEnds,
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
        ruleInRow: ruleInTableRow,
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

      commitMove(plan, sec, prepareMove(plan, sec, sectionLines, split), report);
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
  // sections that were left alone, the section whose move saves the most bytes first, until the
  // chain fits. The same split decides what moves, so a directive never does. A chain of another
  // agent, and a chain that fits, is not looked at.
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

    // A file can be in the chain twice: a subfolder's AGENTS.md that is a link to the root file.
    // Codex reads it twice, so what a move saves in it counts that many times.
    const times = new Map<FilePlan, number>();
    const lastPlace = new Map<LimitCandidate, number>();
    for (const [chainIndex, file] of chain.entries()) {
      const plan = planOf.get(file);
      if (!plan) continue;
      times.set(plan, (times.get(plan) ?? 0) + 1);
      plan.candidates ??= limitCandidates(plan, keep);
      for (const candidate of plan.candidates) {
        if (candidate.done) continue;
        // What the move saves, pointer counted. A section whose text is shorter than its pointer stays.
        candidate.saved ??= savedBytes(plan, candidate.section, prepareMove(plan, candidate.section, candidate.sectionLines, candidate.split).replacement);
        if (candidate.saved <= 0) candidate.done = true;
        else lastPlace.set(candidate, chainIndex);
      }
    }
    // The chain's last file first: it is the one the limit cuts, and a file nearer the root is
    // read by more sessions, so it changes only when the files below it have nothing left to move.
    // Within a file, the section whose move saves the most bytes first; of two that save as much,
    // the earlier.
    const candidates = [...lastPlace].map(([candidate, chainIndex]) => ({ candidate, chainIndex }));
    candidates.sort(
      (a, b) =>
        b.chainIndex - a.chainIndex ||
        b.candidate.saved! - a.candidate.saved! ||
        a.candidate.section.startLine - b.candidate.section.startLine,
    );

    // Whether the chain can fit at all: the same moves in the same order, none of them recorded.
    const names = new Set<string>();
    let reachable = total;
    for (const { candidate } of candidates) {
      if (reachable <= CODEX_PROJECT_DOC_MAX_BYTES) break;
      const { plan, section, sectionLines, split } = candidate;
      const move = prepareMove(plan, section, sectionLines, split, names);
      const saved = savedBytes(plan, section, move.replacement);
      if (saved <= 0) continue;
      if (move.filename) names.add(move.filename);
      reachable -= saved * times.get(plan)!;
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
          // Of a file that is there twice, the copy Codex reads further into.
          if (plan) reads.set(plan, Math.max(reads.get(plan) ?? 0, readUpTo(plan, CODEX_PROJECT_DOC_MAX_BYTES - offset)));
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
      // With the name its document gets now. The pointer costs bytes too.
      const saved = savedBytes(plan, section, move.replacement);
      if (saved <= 0) continue;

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
      report.limitCwd = cwd;
      if (!looked) reported.push({ report, fileIndex: plan.fileIndex });
      commitMove(plan, section, move, report);
      total -= saved * times.get(plan)!;
      outcome.sectionsMoved++;
    }
  }

  // Each file as this run leaves it. Its change goes where it went before there was a limit pass:
  // after the documents of its own sections. The last file first, so the places stay right.
  const sizes: OptimizedFileSize[] = [];
  const finalContent = new Map<InstructionFile, string>();
  for (const plan of [...plans].reverse()) {
    const content = renderPlan(plan);
    finalContent.set(plan.file, content);
    if (content === plan.originalContent) continue;
    changes.splice(plan.changeIndex, 0, { filePath: plan.file.path, originalContent: plan.originalContent, newContent: content });
    sizes.unshift({ filePath: plan.file.path, charactersBefore: plan.originalContent.length, charactersAfter: content.length });
  }

  // What Codex still does not read, for each chain that did not fit after the usual moves.
  const contentOf = (file: InstructionFile): string => finalContent.get(file) ?? file.content;
  const directivesAfter = new Map<InstructionFile, PlacedDirective[]>();
  const directivesOfFile = (file: InstructionFile): PlacedDirective[] => {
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
      // By the byte, as Codex cuts: a directive that starts at or after the limit is past it, and
      // one that starts before it and ends after it is cut. (The scan goes by the line the limit
      // falls on, and counts the directive that starts on that line as read.)
      const seen = new Set<InstructionFile>();
      let read = 0;
      for (const [i, file] of chain.entries()) {
        const room = CODEX_PROJECT_DOC_MAX_BYTES - read;
        read += sizesAfter[i]!;
        // Of a file that is in the chain twice, the first copy is the one Codex reads more of.
        if (seen.has(file)) continue;
        seen.add(file);
        if (sizesAfter[i]! <= room) continue;
        for (const { startByte, endByte, ...directive } of directivesOfFile(file)) {
          if (startByte >= room) directivesPastLimit.push(directive);
          else if (endByte > room) directivesPastLimit.push({ ...directive, cut: { bytesRead: room - startByte, bytes: endByte - startByte } });
        }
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
