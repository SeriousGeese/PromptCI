/**
 * Stale-instruction detector for PromptCI.
 *
 * Flags sections that likely reference outdated content:
 *   - Recent-but-past years that appear outside code blocks (rolling window,
 *     see STALE_YEAR_WINDOW below)
 *   - Cleanup keywords: "TODO remove", "remove later", "temporary fix", "workaround"
 *   - "deprecated" near a version number or tool name
 *   - Known old framework versions (React 16, Next.js 9, Unity 2019, etc.)
 *
 * Findings are heuristic — wording is intentionally cautious.
 *
 * #412: the patterns are matched sentence by sentence, as the sentence-role layer splits the
 * section, so no match spans two sentences ("Node" ending a line, "1." starting the next list
 * item) and the negation look-back never reaches into the previous sentence. Sentences that make
 * no claim of their own are skipped: headings, table cells, examples and references (a list of
 * talks or links). So are link text, quotations ('for example: "rewritten in 2021"') and, for
 * years and versions, code spans. A prohibition ("do not add workarounds", "never use Vue 2") is
 * a current rule about the old thing, not a stale one. Dated TODO markers in HTML comments are
 * not sentences and are still read from the section text.
 */

import * as crypto from 'node:crypto';
import type { InstructionFile, InstructionSection, PromptCiIssue } from './types.js';
import { stripCodeBlocks } from './markdown-fences.js';
import { snippet } from './evidence.js';
import { sectionIdPath } from './finding-id.js';
import { UNSCORED_TAG } from './health-score.js';
import { sentenceRoles, type RoledSentence, type RoleLayer } from './sentence-roles.js';
import type { Block } from './sentences.js';

// ─── Pattern definitions ──────────────────────────────────────────────────────

/**
 * BUG-14: the stale-year window is derived from the current date rather than
 * hardcoded. The previous literal alternation (2019…2025) was correct only for
 * calendar 2026 and silently stopped flagging last year's dates every Jan 1.
 *
 * How far back the window reaches. In year Y the detector flags
 * Y-STALE_YEAR_WINDOW … Y-1 inclusive; the current year is never stale, and
 * years older than the window are assumed to be deliberate historical
 * references (founding dates, cited papers, license years) rather than
 * instructions that rotted.
 */
const STALE_YEAR_WINDOW = 7;

/** Seam for tests; production callers always get the real clock. */
export function currentYear(now: Date = new Date()): number {
  return now.getFullYear();
}

let cachedYear = 0;
let cachedYearRe: RegExp | null = null;

/**
 * Years likely stale in an AI instruction context.
 * Must not be immediately preceded or followed by "/" or "-" (avoids ISO dates
 * like 2022-01-01 or paths like /2022/report) — those are not year references.
 *
 * Rebuilt only when the calendar year changes, so a long-running process that
 * crosses midnight on New Year's Eve picks up the new window.
 */
function staleYearPattern(): RegExp {
  const year = currentYear();
  if (cachedYearRe && cachedYear === year) return cachedYearRe;

  const years: string[] = [];
  for (let y = year - STALE_YEAR_WINDOW; y <= year - 1; y++) years.push(String(y));

  cachedYear = year;
  cachedYearRe = new RegExp(`(?<![/-])\\b(${years.join('|')})\\b(?![/-])`, 'g');
  return cachedYearRe;
}

/**
 * BUG-A1: Section headings that indicate historical records rather than active
 * instructions. Old year references in changelogs and release notes are expected
 * and must not be flagged as stale instructions.
 */
const HISTORY_SECTION_RE =
  /\b(?:history|changelog|change\s*log|release\s+notes?|releases?|versions?|what.?s\s+new|for\s+reference)\b/i;

/**
 * Explicit cleanup markers. #372: a bare "workaround" is not one. "Prefer fixing the cause
 * over adding a workaround" is a standing rule; a workaround the text ties to something
 * that ends ("temporary workaround", "workaround until …", "workaround for the upstream
 * bug", a "Workaround:" label), "a hack" or a "HACK:" label (not the verb: "go hack on
 * it"), a "(temporary)" note or "remove when …" is.
 * {@link isStandingRuleContext} drops a marker that a rule against it introduces.
 */
const CLEANUP_KEYWORD_RE =
  /\b(TODO\s*:?\s*remove\b|remove\s+(?:later|(?:this\s+|it\s+)?(?:when|once))\b|temporary\s+(?:fix|workaround|hack)\b|workaround(?:\s*:|\s+until\b|\s+for\s+now\b|\s+for\s+(?:(?:the|an?)\s+)?(?:upstream|bug|issue|regression)\b|\s+for\s+#\d+)|(?:a|an|the|this|that)\s+hack\b|hack\s*:)|\(temporary\)/gi;

/** "avoid a hack", "prefer X over adding a workaround": a rule against the thing, not a marker. */
function isStandingRuleContext(text: string, index: number): boolean {
  // #412: the look-back stops at the blank line that separates two sentences.
  const window = text.slice(Math.max(0, index - 60), index);
  const before = window.slice(window.lastIndexOf('\n\n') + 1).toLowerCase();
  return /\b(?:avoid|don['’]?t|do\s+not|never|no|over|instead\s+of|rather\s+than)\s+(?:[\w-]+\s+){0,3}$/.test(before);
}

/**
 * A list item whose every stale-looking year is part of a link's text or its address: the
 * year dates the linked talk, post or release ("- [Talk, March 2023](…)", "- Conf 2023:
 * [Title](https://conf.org/2023/…)"). "- As of 2023 run [the script](scripts/migrate.sh)"
 * is not: its year belongs to the instruction.
 */
function isDatedCitation(line: string): boolean {
  if (!/^[ \t]*(?:[-*+]|\d+[.)])[ \t]/.test(line)) return false;
  const linked = [...line.matchAll(/\[([^\]\n]{0,300})\]\(([^)\s]{0,500})(?:\s[^)\n]{0,200})?\)/g)].map((m) => `${m[1]} ${m[2]}`).join(' ');
  if (!linked) return false;
  const years = line.match(staleYearPattern()) ?? [];
  return years.length > 0 && years.every((year) => linked.includes(year));
}

/**
 * BUG-004: Dated TODO/FIXME/WORKAROUND markers inside HTML comments.
 * The main STALE_YEAR_RE intentionally excludes ISO-formatted dates like 2022-03-10
 * (using a negative lookahead on "/"). This separate pattern catches years that appear
 * inside parenthesised dates in HTML comments, e.g.:
 *   <!-- TODO (2022-03-10): migrate NextAuth v3 callbacks -->
 *   <!-- WORKAROUND (2021-08-14): ... -->
 * Groups: [1]=keyword, [2]=year
 *
 * ST1: Both `(?:(?!-->)[\s\S])*?` spans use a "tempered dot" — match anything
 * (including newlines) as long as it's not the start of the comment's closing
 * `-->`. This allows the keyword and its date to be split across lines
 * (`<!-- TODO\n(2022-03-10): ... -->`) and allows ordinary `>` characters
 * before the keyword (`<!-- if retries > 3 TODO (2022-01-01): remove -->`),
 * neither of which the old `[^>]*?` / `[^(>\n]*` classes permitted, while
 * still stopping at the actual end of the same comment.
 */
//   /<!--(?:(?!-->)[\s\S])*?\b(TODO|FIXME|WORKAROUND|HACK|NOTE)\b(?:(?!-->)[\s\S])*?\(\s*(\d{4})[-–\d]/gi
// is read in parts by htmlCommentDatedTodos (pcic-1ik0.25): the tempered spans re-read the rest of
// the file from every "<!--" with no "-->" after it, seconds on a line of "<!-- ".
const DATED_TODO_KEYWORD_RE = /\b(TODO|FIXME|WORKAROUND|HACK|NOTE)\b/gi;
const DATED_TODO_DATE_RE = /\(\s*(\d{4})[-–\d]/g;

/**
 * The matches the HTML-comment dated-TODO pattern above finds, in order: from a "<!--", the first
 * keyword before the comment closes, then the first "(yyyy-" date after it before the close.
 * Each part is searched forward once, so the whole file is read a bounded number of times.
 */
export function htmlCommentDatedTodos(text: string): Array<{ match: string; keyword: string; year: string }> {
  const found: Array<{ match: string; keyword: string; year: string }> = [];
  const keywords = new RegExp(DATED_TODO_KEYWORD_RE.source, DATED_TODO_KEYWORD_RE.flags);
  const dates = new RegExp(DATED_TODO_DATE_RE.source, DATED_TODO_DATE_RE.flags);
  const firstFrom = (re: RegExp) => {
    let from = -1;
    let hit: RegExpExecArray | null = null;
    return (pos: number): RegExpExecArray | null => {
      if (from !== -1 && pos >= from && (hit === null || hit.index >= pos)) return hit;
      re.lastIndex = pos;
      hit = re.exec(text);
      from = pos;
      return hit;
    };
  };
  const keywordFrom = firstFrom(keywords);
  const dateFrom = firstFrom(dates);
  let closeFrom = -1;
  let close = -1;
  for (let pos = 0; ; ) {
    const open = text.indexOf('<!--', pos);
    if (open === -1) break;
    const body = open + 4;
    if (closeFrom === -1 || body < closeFrom || (close !== -1 && close < body)) {
      close = text.indexOf('-->', body);
      closeFrom = body;
    }
    const end = close === -1 ? text.length : close;
    const keyword = keywordFrom(body);
    const date = keyword && keyword.index < end ? dateFrom(keyword.index + keyword[0].length) : null;
    if (!keyword || !date || date.index >= end) {
      pos = open + 1;
      continue;
    }
    const matchEnd = date.index + date[0].length;
    found.push({ match: text.slice(open, matchEnd), keyword: keyword[1]!, year: date[1]! });
    pos = matchEnd;
  }
  return found;
}

/**
 * "deprecated" within ~10 words of a version number or recognisable tool name.
 */
const DEPRECATED_NEAR_VERSION_RE =
  /deprecated[\w\s,.()\\\-:`]{0,60}(v?\d+[\w.]+|react|next\.?js|angular|vue|webpack|babel|unity|jest|mocha)/gi;

/**
 * Known old framework/library versions that signal stale instructions.
 *
 * ST2: Every numeric version is prefixed with an optional `v?` so aliases
 * like "React v16", "Node v12", "Angular v8" are caught too — the old
 * patterns only matched the bare-number form, which was inconsistent with
 * manifest-consistency.ts's checkNodeVersionMismatch (which already accepts
 * `v?`).
 */
const OLD_VERSION_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\breact\s+v?1[0-6]\b/gi, label: 'React 16 or earlier' },
  { re: /\bnext\.?js\s+v?[1-9]\b/gi, label: 'Next.js 9 or earlier' },
  { re: /\bunity\s+v?201[0-9]\b/gi, label: 'Unity 2019 or earlier' },
  { re: /\bangular\s+v?[1-9]\b/gi, label: 'Angular 9 or earlier' },
  { re: /\bvue\s+v?[12]\b/gi, label: 'Vue 2 or earlier' },
  { re: /\bwebpack\s+v?[1-3]\b/gi, label: 'Webpack 3 or earlier' },
  { re: /\bbabel\s+v?[1-6]\b/gi, label: 'Babel 6 or earlier' },
  // BUG-005: Fixed — original pattern required "node.js" (with .js); bare "Node 12" was missed.
  //          Extended range to 16 since Node 14 & 16 are also EOL.
  { re: /\bnode(?:\.js?)?\s+v?(1[0-6]|[1-9])\b/gi, label: 'Node.js 16 or earlier' },
  { re: /\btypescript\s+v?[1-3]\b/gi, label: 'TypeScript 3 or earlier' },
  // BUG-005: Added Go — Go 1.17 and earlier pre-date generics (1.18) and are commonly stale.
  { re: /\bgo\s+v?1\.(1[0-7]|[0-9])\b/gi, label: 'Go 1.17 or earlier' },
  // BUG-005: Added Python 2 — Python 2 reached EOL in 2020.
  { re: /\bpython\s+v?2\./gi, label: 'Python 2' },
  // BUG-G2: Python 3.9 and earlier are EOL (3.9 EOL Oct 2025, 3.8 Oct 2024, earlier all prior).
  // Catches "Python 3.6", "Python 3.8", etc. without a 4-digit year.
  { re: /\bpython\s+v?3\.[0-9]\b/gi, label: 'Python 3.9 or earlier' },
  // BUG-005: Added .NET 5 and earlier (non-LTS / EOL versions).
  { re: /\.NET\s+v?[1-5]\b/gi, label: '.NET 5 or earlier' },
];

// ─── Helpers ─────────────────────────────────────────────────────────────────

function issueId(section: InstructionSection, tag: string): string {
  const key = `${sectionIdPath(section)}:${section.startLine}:${tag}`;
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
  return `stale-${hash}`;
}

function collectMatches(text: string, re: RegExp): string[] {
  const matches: string[] = [];
  let m: RegExpExecArray | null;
  const cloned = new RegExp(re.source, re.flags);
  while ((m = cloned.exec(text)) !== null) {
    matches.push(m[0]);
  }
  return matches;
}

/**
 * BUG-013: Returns {match, index} pairs so we can check whether each match
 * occurs in a negation / avoidance context before flagging it as stale.
 */
function collectMatchesWithIndex(text: string, re: RegExp): Array<{ match: string; index: number }> {
  const results: Array<{ match: string; index: number }> = [];
  let m: RegExpExecArray | null;
  const cloned = new RegExp(re.source, re.flags);
  while ((m = cloned.exec(text)) !== null) {
    results.push({ match: m[0], index: m.index });
  }
  return results;
}

function collectOldHtmlTodoMatches(text: string): string[] {
  const matches: string[] = [];
  for (const m of htmlCommentDatedTodos(text)) {
    const year = Number(m.year);
    // BUG-14: was `year <= 2025`. Anything before the current year is a dated
    // marker that has already come due; the current year has not.
    if (year < currentYear()) {
      matches.push(m.match);
    }
  }
  return matches;
}

/**
 * BUG-013: Detect whether an old-version reference is in a negation / avoidance
 * context (e.g. "do not add Vue 2 compat", "avoid Vue 2", "dropped Vue 2 support").
 *
 * If so, the mention is a CURRENT rule ("don't use the old version") rather than
 * a stale instruction, and should not be flagged.
 *
 * Looks at up to 80 chars before the match index for negation keywords.
 *
 * ST4: the trailing window only excludes sentence-ending punctuation
 * (`.`/`!`/`?`), not newlines — a single hard-wrap ("Do not\nadd Vue 2...")
 * no longer hides the negation keyword from the match. A BLANK line (a real
 * paragraph break) still ends the window, via the `(?!\n[ \t]*\n)` tempered
 * repetition, so negation from an unrelated earlier paragraph can't leak in.
 */
function isVersionInNegationContext(text: string, index: number): boolean {
  const preceding = text.slice(Math.max(0, index - 80), index).toLowerCase();
  return /\b(?:do\s+not|don['']?t|avoid|never|no\s+longer|drop(?:ped|ping)?|remov(?:ed?|ing)|deprecat(?:ed?|ing)|stop(?:ped|ping)?\s+(?:using|support(?:ing)?))\b(?:(?!\n[ \t]*\n)[^.!?])*$/.test(preceding);
}


/** Roles whose sentences make no claim of their own about the project. */
const NO_CLAIM_ROLES = new Set(['heading', 'table-cell', 'example', 'reference']);

/**
 * The claim-making sentences of `section`, joined by blank lines (so a match or a negation window
 * never crosses from one sentence into the next), with link text and quotations (and code spans,
 * unless kept) blanked out, followed by the raw text of the section's HTML comments (TODO and
 * workaround notes live there).
 */
function claimProse(
  file: InstructionFile,
  section: InstructionSection,
  keepCode: boolean,
  skip: (s: RoledSentence) => boolean = () => false,
): string {
  const roles = sentenceRoles(file.content);
  const all = roles.sentences;
  let lo = 0;
  let hi = all.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (all[mid]!.startLine < section.startLine) lo = mid + 1;
    else hi = mid;
  }
  const parts: string[] = [];
  for (let k = lo; k < all.length && all[k]!.startLine <= section.endLine; k++) {
    const s = all[k]!;
    if (NO_CLAIM_ROLES.has(s.role) || s.directive?.polarity === 'dont' || skip(s)) continue;
    parts.push(blankSpans(s, keepCode));
  }
  for (const b of commentBlocks(roles, section)) parts.push(file.content.slice(b.start, b.end));
  return parts.join('\n\n');
}

/** The HTML-comment blocks that start inside `section`'s lines (blocks come in line order). */
function commentBlocks(roles: RoleLayer, section: InstructionSection): Block[] {
  const blocks = roles.layer.blocks;
  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (blocks[mid]!.startLine < section.startLine) lo = mid + 1;
    else hi = mid;
  }
  const out: Block[] = [];
  for (let k = lo; k < blocks.length && blocks[k]!.startLine <= section.endLine; k++) {
    if (blocks[k]!.kind === 'html-comment') out.push(blocks[k]!);
  }
  return out;
}

/** A sentence's text with link text, quotations (and code spans, unless kept) blanked; offsets kept. */
function blankSpans(s: RoledSentence, keepCode: boolean): string {
  const spans = [...s.linkSpans, ...s.quoteSpans, ...(keepCode ? [] : s.codeSpans)].sort((a, b) => a[0] - b[0]);
  if (spans.length === 0) return s.text;
  let out = '';
  let at = 0;
  for (const [start, end] of spans) {
    const from = Math.max(start, at);
    if (end <= from) continue;
    out += s.text.slice(at, from) + ' '.repeat(end - from);
    at = end;
  }
  return out + s.text.slice(at);
}

// ─── Main detector ────────────────────────────────────────────────────────────

/**
 * Detect sections that may contain stale or outdated instructions.
 *
 * Returns one issue per offending section (multiple patterns in the same
 * section are merged into a single issue).
 */
export function detectStaleInstructions(files: InstructionFile[]): PromptCiIssue[] {
  const issues: PromptCiIssue[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    for (const section of file.sections) {
      // BUG-A1: Skip history/changelog/release-notes sections — old year references
      // in these sections are historical records, not actionable instructions.
      if (section.heading && HISTORY_SECTION_RE.test(section.heading)) continue;

      const text = section.text;
      const sectionLines = text.split(/\r?\n/);
      // A sentence that lies wholly on dated-citation lines ("- [Talk, March 2023](…)") dates a
      // past event. Each line is judged once.
      const citation = new Map<number, boolean>();
      const isCitationLine = (line: number) => {
        let hit = citation.get(line);
        if (hit === undefined) citation.set(line, (hit = isDatedCitation(sectionLines[line - section.startLine] ?? '')));
        return hit;
      };
      const isCitation = (s: RoledSentence) => {
        for (let line = s.startLine; line <= s.endLine; line++) if (!isCitationLine(line)) return false;
        return true;
      };
      const textNoCode = claimProse(file, section, false);
      const textNoFencedCode = claimProse(file, section, true);
      const yearText = claimProse(file, section, false, isCitation);
      const evidence: string[] = [];
      let confidence = 0;
      const sectionKey = `${file.path}:${section.startLine}`;

      // 1. Stale years — only in prose, not inside code blocks (confidence 0.6)
      const yearMatches = collectMatches(yearText, staleYearPattern());
      if (yearMatches.length > 0) {
        evidence.push(`Year reference(s) that may be outdated: ${[...new Set(yearMatches)].join(', ')}`);
        confidence = Math.max(confidence, 0.6);
      }

      // 2. Cleanup keywords (confidence 0.6)
      const cleanupMatches = collectMatchesWithIndex(textNoFencedCode, CLEANUP_KEYWORD_RE)
        .filter(({ index }) => !isStandingRuleContext(textNoFencedCode, index))
        .map(({ match }) => match);
      if (cleanupMatches.length > 0) {
        evidence.push(
          `Cleanup keyword(s): ${[...new Set(cleanupMatches.map((m) => m.trim()))].join(', ')}`,
        );
        confidence = Math.max(confidence, 0.6);
      }

      // 3. "deprecated" near version/tool (confidence 0.7)
      const deprecatedMatches = collectMatches(textNoFencedCode, DEPRECATED_NEAR_VERSION_RE);
      if (deprecatedMatches.length > 0) {
        evidence.push(`"deprecated" near version/tool: ${snippet(deprecatedMatches[0] ?? '', 80)}`);
        confidence = Math.max(confidence, 0.7);
      }

      // 4. Old framework versions (confidence 0.7)
      // BUG-013: Skip matches that appear in a negation context
      // ("do not add Vue 2 compat", "avoid Vue 2", etc.) — those are current rules,
      // not stale instructions.
      for (const { re, label } of OLD_VERSION_PATTERNS) {
        const hits = collectMatchesWithIndex(textNoCode, re);
        const relevantHits = hits.filter(({ index }) => !isVersionInNegationContext(textNoCode, index));
        if (relevantHits.length > 0) {
          evidence.push(`Old version reference: ${label} ("${relevantHits[0]!.match}")`);
          confidence = Math.max(confidence, 0.7);
        }
      }

      // 5. BUG-004: Dated TODO/FIXME/WORKAROUND in HTML comments.
      // The main STALE_YEAR_RE skips ISO dates (2022-03-10) by design; this catches them
      // specifically when they appear as a timestamp inside an HTML comment keyword.
      const htmlTodoMatches = collectOldHtmlTodoMatches(stripCodeBlocks(text));
      if (htmlTodoMatches.length > 0) {
        evidence.push(
          `Dated ${htmlTodoMatches[0]!.match(/TODO|FIXME|WORKAROUND|HACK|NOTE/i)?.[0] ?? 'TODO'} ` +
          `marker in HTML comment: ${snippet(htmlTodoMatches[0] ?? '', 80)}`,
        );
        confidence = Math.max(confidence, 0.65);
      }

      if (evidence.length === 0) continue;
      if (seen.has(sectionKey)) continue;
      seen.add(sectionKey);

      issues.push({
        id: issueId(section, 'stale'),
        severity: 'warning',
        category: 'stale_instruction',
        title: 'Instruction may reference outdated content',
        summary:
          'This instruction may reference outdated content. Review and update or remove it.',
        filePaths: [file.path],
        locations: [{ filePath: file.path, startLine: section.startLine, endLine: section.endLine }],
        evidence: [`Section: "${snippet(text, 100)}"`, ...evidence],
        // BUG-14: advisory only. This finding is deliberately NOT auto-fixable —
        // a year in an instruction file may be a copyright line, a release date,
        // a version pin, or a prose reference, and rewriting it to the current
        // year corrupts every one of those. It carries no fixRecipe: the edit is
        // the reader's judgement, not text to paste.
        recommendation:
          'Review this section for accuracy. Update any outdated version numbers, tool references, ' +
          'or remove temporary notes that are no longer relevant. Leave copyright lines, release dates, ' +
          'and historical references as they are.',
        confidence,
        // #395: an unscored hint until the check is about 80% right on repositories it was not tuned on.
        tags: [UNSCORED_TAG],
      });
    }
  }

  return issues;
}
