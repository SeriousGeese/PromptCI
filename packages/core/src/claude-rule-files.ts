/**
 * Claude Code rule files (`.claude/rules/`) whose frontmatter does not scope them as written.
 *
 * `paths` is the only field Claude Code reads from a rule. It takes glob patterns, a list or a
 * comma-separated string, relative to the directory that holds the rule's `.claude` folder. With
 * `paths` the rule loads for matching files; without it, in every session. A mistake is silent
 * (code.claude.com/docs/en/memory):
 *
 *  - dead-glob: no file matches any of the patterns, so the rule never loads. One dead pattern
 *    beside a live one costs nothing and is not reported.
 *  - invalid-glob: a `[` with no `]` after it. Claude Code reads the pattern as invalid: it matches nothing.
 *  - unknown-field: another tool's or a misspelled scope key (`path`, `globs`, `applyTo`) and no
 *    `paths`. Claude Code ignores it and loads the rule in every session.
 *  - fm-error: a quote in the frontmatter that is never closed. The YAML does not parse, so Claude
 *    Code drops the frontmatter, `paths` included, and loads the rule in every session.
 *
 * A rule file that is a link is left alone: its text belongs to another file, often one with
 * another tool's keys. Unscored hints. Deterministic and offline; the repository is walked at most once.
 */

import * as path from 'node:path';
import micromatch from 'micromatch';
import type { RepoContext } from './repo-context.js';
import type { InstructionFile, PromptCiIssue } from './types.js';
import { aiConfigIssue, asStringList, parseFrontmatter, shortHash } from './ai-config.js';
import type { Frontmatter } from './ai-config.js';
import { SUFFIX_SEARCH_IGNORED_DIRS, walk } from './dead-references.js';
import { fileIdPath } from './finding-id.js';
import { createGitIgnoreChecker } from './gitignore.js';
import { isLinkedName } from './load-model.js';
import { treeFor } from './repo-tree.js';
import { isClaudeRuleFile } from './rule-activation.js';
import { UNSCORED_TAG } from './health-score.js';

/** Keys that scope a rule in another tool, or that `paths` is easily mistaken for. */
const SCOPE_LIKE_KEYS: ReadonlySet<string> = new Set([
  'path', 'glob', 'globs', 'applyto', 'filematchpattern', 'files', 'file', 'pattern', 'patterns', 'paths',
]);
/** A list item that opens a quote and does not close it on its line. */
const OPEN_QUOTE_ITEM_RE = /^\s{0,40}-\s{1,10}(?:"(?:[^"\\]|\\.){0,1000}|'(?:[^']|''){0,1000})$/;
/** Patterns of one rule that are tested. */
const MAX_PATTERNS = 100;

/** `[` that no `]` closes: not a bracket expression, so the whole pattern is invalid. `\[` is a literal. */
function hasOpenBracket(pattern: string): boolean {
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '\\') { i++; continue; }
    // A `]` right after the `[` is a member of the set, not its end.
    if (pattern[i] === '[') {
      const close = pattern.indexOf(']', i + 2);
      if (close === -1) return true;
      i = close;
    }
  }
  return false;
}

/** A pattern whose matches can be looked for: no negation, variable, placeholder or `..` in it. */
function isTestable(pattern: string): boolean {
  return !/^!|[$<>]|^~/.test(pattern) && !climbs(pattern);
}

/** A path with a `..` segment, which could lead out of the scan root. */
function climbs(candidate: string): boolean {
  return candidate.split(/[\\/]/).includes('..');
}

/** The path a pattern spells out before its first wildcard. */
function literalPrefix(pattern: string): string {
  const wild = pattern.search(/[*?[{\\(]/);
  if (wild === -1) return pattern;
  return pattern.slice(0, Math.max(0, pattern.lastIndexOf('/', wild)));
}

/**
 * The micromatch patterns for one `paths` entry. One without a slash matches at any depth
 * (`*.md`), one that starts with a slash from the base directory only, and a directory stands for
 * the files below it.
 */
function toMatchers(pattern: string): string[] {
  const anchored = pattern.replace(/^\.?\//, '').replace(/\/$/, '');
  const at = !/^\.?\//.test(pattern) && !anchored.includes('/') ? `**/${anchored}` : anchored;
  return [at, `${at}/**`];
}

function openQuoteLine(content: string, fm: Frontmatter): number | undefined {
  const lines = content.split(/\r?\n/);
  for (let i = 1; i < fm.fenceEndLine - 1; i++) if (OPEN_QUOTE_ITEM_RE.test(lines[i] ?? '')) return i + 1;
  // The shared parser reports a scalar or an inline list left open.
  const open = fm.errors.find((error) => /^Unclosed (?:quoted value|flow)/.test(error));
  return open === undefined ? undefined : Number(/\bline (\d+)$/.exec(open)?.[1] ?? 1);
}

/** Findings for every `.claude/rules/` file of the scan. */
export function claudeRuleFileIssues(context: RepoContext): PromptCiIssue[] {
  const files = context.files.filter((f) => f.fileType === 'claude' && isClaudeRuleFile(f) && !isLinkedName(f));
  if (files.length === 0) return [];
  const tree = treeFor(context);
  const isIgnored = createGitIgnoreChecker(tree);
  let listing: ReturnType<typeof walk> | undefined;
  const issues: PromptCiIssue[] = [];

  const report = (
    file: InstructionFile, kind: string, key: string, line: number,
    fields: { title: string; summary: string; evidence: string[]; recommendation: string; confidence: number },
  ): void => {
    const rel = fileIdPath(file);
    issues.push(aiConfigIssue({
      id: `ai-config-claude-rule-${kind}-${shortHash(`${rel}|${key}`)}`,
      title: fields.title,
      summary: `${rel}: ${fields.summary}`,
      filePaths: [file.path],
      locations: [{ filePath: file.path, startLine: line, endLine: line }],
      evidence: fields.evidence,
      recommendation: fields.recommendation,
      confidence: fields.confidence,
      tags: [UNSCORED_TAG],
    }));
  };

  /** No file below `base` matches any of `patterns`; false whenever that cannot be known. */
  const matchesNothing = (base: string, patterns: readonly string[]): boolean => {
    for (const pattern of patterns) {
      if (!isTestable(pattern)) return false;
      // Build output, dependencies and ignored files are not in a checkout, or not in the walk below.
      if (pattern.split('/').some((segment) => SUFFIX_SEARCH_IGNORED_DIRS.has(segment))) return false;
      const relative = pattern.replace(/^\.?\//, '');
      // `logs/**` and `*.log`: the directory it starts in, and a name it would match.
      for (const sample of [literalPrefix(relative), relative.replace(/\*\*\//g, '').replace(/\*+/g, 'x')]) {
        // Taking the wildcards out can itself make a `..` (`.**/./x`).
        if (climbs(sample)) return false;
        if (sample !== '' && isIgnored(path.posix.join(base, sample)) !== false) return false;
      }
    }
    listing ??= walk(tree, ['**/*'], true);
    if (!listing.complete) return false;
    const below = base === '' ? listing.entries : listing.entries.filter((e) => e.startsWith(`${base}/`)).map((e) => e.slice(base.length + 1));
    return !micromatch.some(below, patterns.flatMap(toMatchers), { dot: true });
  };

  for (const file of files) {
    const fm = parseFrontmatter(file.content);
    if (!fm.present || !fm.closed) continue;
    const keys = Object.keys(fm.data);
    const hasPaths = Object.prototype.hasOwnProperty.call(fm.data, 'paths');

    if (hasPaths) {
      const quoteLine = openQuoteLine(file.content, fm);
      if (quoteLine !== undefined) {
        report(file, 'fm-error', 'open', quoteLine, {
          title: 'Claude Code rule frontmatter may not parse',
          summary: 'a quote or bracket in the frontmatter is never closed. Claude Code ignores frontmatter that is not valid YAML, so `paths` may have no effect and the rule may load in every session.',
          evidence: [`Line ${quoteLine}: ${(file.content.split(/\r?\n/)[quoteLine - 1] ?? '').trim().slice(0, 120)}`],
          recommendation: 'Close the quote or bracket.',
          confidence: 0.8,
        });
        continue;
      }
    } else {
      const key = keys.find((k) => SCOPE_LIKE_KEYS.has(k.toLowerCase()) && asStringList(fm.data[k] ?? null).length > 0);
      if (key !== undefined) {
        report(file, 'unknown-field', key, fm.keyLines[key] ?? 1, {
          title: `Claude Code rule is scoped with \`${key.slice(0, 40)}\`, not \`paths\``,
          summary: `\`${key.slice(0, 40)}\` looks like it limits the rule to some files, but \`paths\` is the only field Claude Code reads from a rule, so the rule may load in every session.`,
          evidence: [`${key}: ${asStringList(fm.data[key] ?? null).join(', ').slice(0, 120)}`],
          recommendation: 'Give the same patterns under `paths`. Another field can stay if another tool reads this file.',
          confidence: 0.75,
        });
      }
      continue;
    }

    const patterns = asStringList(fm.data.paths ?? null).slice(0, MAX_PATTERNS);
    const line = fm.keyLines.paths ?? 1;
    const invalid = patterns.filter(hasOpenBracket);
    for (const pattern of new Set(invalid)) {
      report(file, 'invalid-glob', pattern, line, {
        title: 'Claude Code rule has a `paths` pattern that may be invalid',
        summary: `the pattern \`${pattern.slice(0, 120)}\` has a \`[\` that is never closed, which Claude Code reads as an invalid pattern that matches nothing.`,
        evidence: [`paths: ${pattern.slice(0, 160)}`],
        recommendation: 'Close the bracket, or write `\\[` in a single-quoted pattern to match a literal `[`.',
        confidence: 0.8,
      });
    }
    const valid = patterns.filter((p) => !invalid.includes(p));
    if (valid.length === 0) continue;
    const rel = fileIdPath(file);
    const base = rel.slice(0, Math.max(0, rel.indexOf('.claude/rules/') - 1));
    if (matchesNothing(base, valid)) {
      report(file, 'dead-glob', valid.join('|'), line, {
        title: 'Claude Code rule is scoped to files that may not exist',
        summary: `no file in the repository matches ${valid.length === 1 ? `the \`paths\` pattern \`${valid[0]!.slice(0, 120)}\`` : `any of the ${valid.length} \`paths\` patterns`}, so the rule may never load.`,
        evidence: valid.slice(0, 5).map((p) => `paths: ${p.slice(0, 160)}`),
        recommendation: `Point the patterns at the current paths, written from ${base === '' ? 'the repository root' : `\`${base}/\``}, or remove the rule if the code it was for is gone.`,
        confidence: 0.65,
      });
    }
  }
  return issues;
}
