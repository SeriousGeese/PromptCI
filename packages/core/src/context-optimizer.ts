import * as path from 'node:path';
import { existsSync } from 'node:fs';
import { RepoTree } from './repo-tree.js';
import { parseSections } from './scanner.js';
import type { InstructionFile, InstructionSection } from './types.js';
import { INSTRUCTION_FILE_TYPES, isOnDemandFileType } from './types.js';
import { alwaysLoadedFiles, buildLoadModel } from './load-model.js';
import { ruleActivation } from './rule-activation.js';
import type { FileChange } from './fix-engine.js';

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
  /files\s+scanned\s*:\s*\**\s*\d+/i,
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

const VOLATILE_DATE_LINE_RE = /^\s*(?:[-*]\s+)?(?:last\s+)?(?:updated|modified|date|generated)\s*(?:at|on|date)?\s*:\s*(?:\d{4}-\d{2}-\d{2}|\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}(?:st|nd|rd|th)?,\s+\d{4}\b|\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}\b)/i;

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

export interface OptimizeOptions {
  repoRoot: string;
  characterLimit?: number;
  docsDir?: string;
}

export interface OptimizeResult {
  changes: FileChange[];
}

export async function optimizeContext(
  files: InstructionFile[],
  options: OptimizeOptions
): Promise<OptimizeResult> {
  const repoRoot = path.resolve(options.repoRoot);
  const characterLimit = options.characterLimit ?? 2000;

  // Resolve targetDocsDir dynamically
  let targetDocsDir = options.docsDir;
  if (!targetDocsDir) {
    // pcic-e6xa: which directory the optimizer writes into is decided through
    // the tree, so a `Docs` committed as a link out of the repository cannot
    // choose it (the write itself is separately guarded by
    // writeTargetWithinRoot). Both names are exact already, so the exact-case
    // lookup changes nothing about which one is picked.
    const tree = new RepoTree(repoRoot);
    if (tree.isDir('Docs')) {
      targetDocsDir = 'Docs';
    } else if (tree.isDir('docs')) {
      targetDocsDir = 'docs/ai';
    } else {
      targetDocsDir = 'Docs'; // Default fallback
    }
  }
  const resolvedDocsDir = path.resolve(repoRoot, targetDocsDir);

  const generatedFilenames = new Set<string>();
  const changes: FileChange[] = [];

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
  const alwaysLoaded = alwaysLoadedFiles(buildLoadModel(files));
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
    let cleanedContent = cleanVolatileDates(originalContent);
    cleanedContent = cleanAbsolutePaths(cleanedContent, repoRoot);

    // Re-parse sections on cleaned content
    const sections = parseSections(cleanedContent, file.path);

    const sectionsToSplit: Array<{
      section: InstructionSection;
      targetPath: string;
      relPath: string;
    }> = [];

    for (const sec of sections) {
      if (!sec.heading) continue;

      const isLarge = sec.text.length > characterLimit;
      const isVolatile = VOLATILE_PATTERNS.some((pat) => pat.test(sec.text));

      if (isLarge || isVolatile) {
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

        sectionsToSplit.push({
          section: sec,
          targetPath: newFilePath,
          relPath,
        });
      }
    }

    if (sectionsToSplit.length === 0) {
      // No splits, but check if content changed due to cleaners
      if (cleanedContent !== originalContent) {
        changes.push({
          filePath: file.path,
          originalContent,
          newContent: cleanedContent,
        });
      }
      continue;
    }

    const cleanedLines = cleanedContent.replace(/\r\n/g, '\n').split('\n');
    const hasCRLF = cleanedContent.includes('\r\n');
    const lineEnding = hasCRLF ? '\r\n' : '\n';

    // Sort splits in descending startLine to safely splice lines
    sectionsToSplit.sort((a, b) => b.section.startLine - a.section.startLine);

    for (const split of sectionsToSplit) {
      const { section, targetPath, relPath } = split;

      // Extracted text: promote heading to H1
      let sectionText = section.text;
      const headingMatch = /^(#{1,3})\s+(.+)$/m.exec(sectionText);
      if (headingMatch) {
        const headingText = headingMatch[2];
        sectionText = sectionText.replace(/^(#{1,3})\s+(.+)$/m, `# ${headingText}`);
      }

      // Add file change for new document
      changes.push({
        filePath: targetPath,
        originalContent: '',
        newContent: sectionText + lineEnding,
      });

      const startIdx = section.startLine - 1;
      const endIdx = section.endLine - 1;

      const originalHeadingLine = cleanedLines[startIdx];
      const replacement = [
        originalHeadingLine,
        '',
        `For details, see [${targetDocsDir}/${path.basename(targetPath)}](${relPath}).`,
      ];

      cleanedLines.splice(startIdx, endIdx - startIdx + 1, ...replacement);
    }

    const finalContent = cleanedLines.join(lineEnding);

    if (finalContent !== originalContent) {
      changes.push({
        filePath: file.path,
        originalContent,
        newContent: finalContent,
      });
    }
  }

  return { changes };
}
