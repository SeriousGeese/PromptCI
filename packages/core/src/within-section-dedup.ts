/**
 * Within-section semantic dedup detector (FEAT-013).
 *
 * The cross-file `detectDuplicates` detector works at section granularity and
 * misses a single section that restates the same point several ways. This
 * detector looks *inside* a section: for sections with more than five
 * paragraphs, it computes pairwise Jaccard similarity on the paragraphs and
 * flags any pair that is ≥ 0.65 similar, naming the paragraph numbers.
 *
 * Info severity only — near-duplicate prose within one section is worth a
 * gentle nudge, not a hard failure. Deterministic: no clock, network, or
 * randomness.
 */

import * as crypto from 'node:crypto';
import type { InstructionFile, InstructionSection, PromptCiIssue } from './types.js';
import { INSTRUCTION_FILE_TYPES } from './types.js';
import { snippet } from './evidence.js';
import { lineStableFingerprints } from './baseline.js';
import { fileIdPath } from './finding-id.js';
import { UNSCORED_TAG } from './health-score.js';
import { scanFencedLines } from './markdown-fences.js';

/** Persistent, always-loaded instruction files this detector applies to. */
const TARGET_FILE_TYPES = INSTRUCTION_FILE_TYPES;

const MIN_PARAGRAPHS = 6; // "> 5 paragraphs"
const PARAGRAPH_JACCARD_THRESHOLD = 0.65;
const MIN_PARAGRAPH_CHARS = 40; // normalised; shorter paragraphs are too noisy
const MIN_PARAGRAPH_TOKENS = 8;

type Paragraph = {
  /** 1-based position among the section's paragraphs (all splits, not just qualifying). */
  number: number;
  text: string;
  startLine: number;
  tokens: Set<string>;
  /** The label the paragraph opens with ("incorrect", "option b"), when it has one. */
  label: string | undefined;
};

/**
 * #607: a paragraph that opens with a label naming what it is set against ("Incorrect:", "Option B:",
 * "**Before**"). Two paragraphs with DIFFERENT labels are a deliberate pair (a bad and a good example,
 * alternative templates), not a point restated; two with the same label (two "Avoid:" paragraphs) are
 * still a repeat. The label must be the whole opening, ended by a colon or the end of the line, so
 * "Good-quality code", "Right-click" and "After - we ship" are prose.
 */
const CONTRAST_LABEL_RE =
  /^(incorrect|correct|bad|good|wrong|right|before|after|avoid|prefer|option\s+\w{1,12}|alternative(?:\s+\w{1,12})?|variant(?:\s+\w{1,12})?)(?:\s+(?:example|approach|pattern|way|version|output|template))?[*_]*\s*(?::|$)/i;

function contrastLabel(text: string): string | undefined {
  const first = text.split('\n', 1)[0] ?? '';
  const m = CONTRAST_LABEL_RE.exec(first.replace(/^[\s>*_#`-]+/, '').replace(/^\d+[.)]\s+/, ''));
  return m ? m[1]!.toLowerCase().replace(/\s+/g, ' ') : undefined;
}

/** Normalise paragraph text for comparison: lowercase, strip markdown, collapse ws. */
export function normalizeParagraph(text: string): string {
  return text
    .toLowerCase()
    .replace(/^#{1,6}\s+/gm, '')
    // pcic-1ik0.25: the indent before a marker stays on its own line (see normalizeSection in
    // duplicates.ts: `^[\s]*` ran across every blank line above it, quadratic).
    .replace(/^[^\S\n\r\u2028\u2029]*[-*+]\s+/gm, '')
    .replace(/^[^\S\n\r\u2028\u2029]*\d+[.)]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(text: string): Set<string> {
  return new Set(text.match(/\b\w+\b/g) ?? []);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const t of a) if (b.has(t)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

/**
 * Split a section into paragraphs (blank-line separated), tracking each
 * paragraph's 1-based number and its start line within the file. Code-fence
 * paragraphs are skipped entirely — a repeated code block is the concern of the
 * duplicate-section detector, not prose dedup. #607: that includes the chunks of a
 * fenced block that a blank line inside the fence cuts off, which carry no fence
 * marker of their own.
 */
function splitParagraphs(section: InstructionSection): Paragraph[] {
  // The shared scanner decides what is inside a fence, so a blank line in a fenced block, an info
  // string on a closing line and the rest of CommonMark's rules are read the same way everywhere.
  const fenced = scanFencedLines(section.text);
  const paragraphs: Paragraph[] = [];
  let current: string[] = [];
  let currentStart = section.startLine;
  let paragraphNumber = 0;
  let currentIsCode = false;

  const flush = () => {
    if (current.length === 0) return;
    paragraphNumber++;
    const text = current.join('\n');
    if (!currentIsCode && !text.includes('```') && !text.includes('~~~')) {
      const norm = normalizeParagraph(text);
      const tokens = tokenize(norm);
      if (norm.length >= MIN_PARAGRAPH_CHARS && tokens.size >= MIN_PARAGRAPH_TOKENS) {
        paragraphs.push({ number: paragraphNumber, text, startLine: currentStart, tokens, label: contrastLabel(text) });
      }
    }
    current = [];
    currentIsCode = false;
  };

  for (let i = 0; i < fenced.length; i++) {
    const { text: line, inFence } = fenced[i]!;
    if (line.trim() === '') {
      // A blank line cuts a paragraph even inside a fence; the chunk after it is still code.
      flush();
      currentIsCode = inFence;
    } else {
      if (current.length === 0) currentStart = section.startLine + i;
      if (inFence) currentIsCode = true;
      current.push(line);
    }
  }
  flush();

  return paragraphs;
}

function issueId(filePath: string, startLine: number): string {
  const hash = crypto
    .createHash('sha1')
    .update(`within-section-dup:${filePath}:${startLine}`)
    .digest('hex')
    .slice(0, 12);
  return `within-section-dup-${hash}`;
}

export function detectWithinSectionDedup(files: InstructionFile[]): PromptCiIssue[] {
  const issues: PromptCiIssue[] = [];
  // #504: the evidence numbers the two paragraphs by their place in the section; identity is
  // the file, the section heading and the two paragraphs' text.
  const stableKey = lineStableFingerprints();

  for (const file of files) {
    if (!TARGET_FILE_TYPES.has(file.fileType)) continue;

    for (const section of file.sections) {
      const paragraphs = splitParagraphs(section);
      // "> 5 paragraphs" is measured against the qualifying (comparable)
      // paragraphs — trivial one-liners never counted toward the section total.
      if (paragraphs.length < MIN_PARAGRAPHS) continue;

      // Find the single strongest similar pair (and how many pairs cross the bar).
      let best: { a: Paragraph; b: Paragraph; sim: number } | null = null;
      let pairCount = 0;

      for (let i = 0; i < paragraphs.length; i++) {
        for (let j = i + 1; j < paragraphs.length; j++) {
          // #607: an Incorrect / Correct pair, or alternative templates, are set against each other on purpose.
          const a = paragraphs[i]!.label;
          const b = paragraphs[j]!.label;
          if (a !== undefined && b !== undefined && a !== b) continue;
          const sim = jaccard(paragraphs[i]!.tokens, paragraphs[j]!.tokens);
          if (sim >= PARAGRAPH_JACCARD_THRESHOLD) {
            pairCount++;
            if (!best || sim > best.sim) best = { a: paragraphs[i]!, b: paragraphs[j]!, sim };
          }
        }
      }

      if (!best) continue;

      const heading = section.heading ?? '(untitled section)';
      const pct = Math.round(best.sim * 100);
      const morePairs = pairCount > 1 ? ` (${pairCount} similar pairs in total)` : '';

      issues.push({
        id: issueId(fileIdPath(file), section.startLine),
        severity: 'info',
        category: 'duplicate',
        title: `Possible repetition within section: ${heading}`,
        summary:
          `Within "${heading}", paragraphs ${best.a.number} and ${best.b.number} are about ` +
          `${pct}% similar${morePairs}. The section may be restating the same point several ` +
          `ways — consider consolidating.`,
        filePaths: [file.path],
        locations: [
          { filePath: file.path, startLine: best.a.startLine, endLine: best.a.startLine },
          { filePath: file.path, startLine: best.b.startLine, endLine: best.b.startLine },
        ],
        evidence: [
          `Paragraph ${best.a.number}: "${snippet(best.a.text, 120)}"`,
          `Paragraph ${best.b.number}: "${snippet(best.b.text, 120)}"`,
        ],
        recommendation:
          'Merge the near-duplicate paragraphs into one clear statement. If both are ' +
          'intentional (e.g. a summary and a detailed version), make the distinction explicit.',
        confidence: 0.5,
        // #607: no labelled finding of this check was ever right, so it is a hint until one is.
        tags: [UNSCORED_TAG],
        ...stableKey('within-section-dup', [fileIdPath(file)], [heading, best.a.text, best.b.text]),
      });
    }
  }

  return issues;
}
