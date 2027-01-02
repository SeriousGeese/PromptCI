import * as path from 'node:path';
import type { Readable } from 'node:stream';
import { analyzeContext, describeTokenEstimator, scanFilesWithAliases, optimizeContext, checkDirectivesKept } from '@promptci/core';
import type { CodexLimitOutcome, ContextAnalysis, KeepUnit, OptimizedFileSize, OptimizedSection, PromptCiIssue } from '@promptci/core';
import { loadConfig } from '../config.js';
import { requireDirectoryOrExit } from '../lib/directory.js';
import { applyChangesInteractively, NonInteractiveError, type ApplyUnit } from '../lib/interactive-apply.js';
import { directiveMovedLines, directiveRefusalLines, oneLine } from '../lib/directive-guard.js';

export type ContextAnalyzeOptions = {
  scanPath?: string;
  json?: boolean;
};

async function validateDirectory(rawPath: string): Promise<string> {
  const resolvedPath = path.resolve(rawPath);
  await requireDirectoryOrExit(resolvedPath);
  return resolvedPath;
}

function severityRank(issue: PromptCiIssue): number {
  return { critical: 0, high: 1, warning: 2, info: 3 }[issue.severity];
}

function formatContextAnalysis(analysis: ContextAnalysis): string {
  const lines: string[] = [];
  lines.push('Context analysis complete');
  lines.push('');
  lines.push(`Repo: ${analysis.repoPath}`);
  lines.push(`Instruction files: ${analysis.metrics.instructionFileCount}`);
  lines.push(
    `Estimated instruction tokens per request: ${analysis.metrics.estimatedInstructionTokens}` +
      (analysis.metrics.largestContextAgent ? ` (${analysis.metrics.largestContextAgent}, the largest per-agent context)` : ''),
  );
  for (const c of analysis.metrics.agentContexts ?? []) {
    lines.push(`  ${c.agent}${c.cwd ? ` (in ${c.cwd}/)` : ''}: ${c.estimatedTokens} tokens in ${c.fileCount} file(s)`);
  }
  // #625: the estimator and its factor version, so the figures above can be judged.
  if (analysis.metrics.tokenEstimator) lines.push(`Token estimate: ${describeTokenEstimator(analysis.metrics.tokenEstimator)}`);
  lines.push(`Package manager: ${analysis.packageJson.packageManagerName}`);
  if (analysis.packageJson.enginesNode) lines.push(`Node engine: ${analysis.packageJson.enginesNode}`);
  if (analysis.packageJson.scriptNames.length > 0) {
    lines.push(`Package scripts: ${analysis.packageJson.scriptNames.join(', ')}`);
  }
  lines.push(`Workflow commands: ${analysis.workflows.commands.length}`);
  lines.push('');

  if (analysis.metrics.largestInstructionFiles.length > 0) {
    lines.push('Largest instruction files:');
    for (const file of analysis.metrics.largestInstructionFiles) {
      lines.push(`- ${file.path}: ~${file.estimatedTokens} tokens`);
    }
    lines.push('');
  }

  if (analysis.issues.length === 0) {
    lines.push('No context issues found.');
  } else {
    lines.push('Context issues:');
    for (const issue of [...analysis.issues].sort((a, b) => severityRank(a) - severityRank(b))) {
      lines.push(`- [${issue.severity}] ${issue.title}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

export async function runContextAnalyze(options: ContextAnalyzeOptions): Promise<void> {
  const resolvedPath = await validateDirectory(options.scanPath ?? process.cwd());

  let config;
  try {
    config = await loadConfig(resolvedPath);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const analysis = await analyzeContext({
    repoPath: resolvedPath,
    projectType: config.projectType,
    include: config.include,
    exclude: config.exclude,
  });

  if (options.json) {
    process.stdout.write(JSON.stringify(analysis, null, 2) + '\n');
  } else {
    process.stdout.write(formatContextAnalysis(analysis));
  }
}

/** The values of `context optimize --keep`. */
export const KEEP_VALUES: KeepUnit[] = ['blocks', 'sentences'];

export type ContextOptimizeOptions = {
  scanPath?: string;
  /** Accepted for compatibility; previewing is the default. */
  dryRun?: boolean;
  /** Required to actually modify files. */
  write?: boolean;
  /** `blocks` (the default) keeps a paragraph that holds a rule whole; `sentences` keeps only its rule sentences. */
  keep?: KeepUnit;
  /**
   * Prompt for confirmation before each write. `--write` is itself the explicit
   * opt-in to apply, so this defaults to false (apply without prompting); tests
   * and callers that want per-change confirmation pass `interactive: true`.
   */
  interactive?: boolean;
  /** Scripted confirmation answers (tests / piped input). */
  answers?: string[];
  /** Input stream for prompts. Injectable for tests; defaults to process.stdin. */
  input?: Readable;
};

export async function runContextOptimize(options: ContextOptimizeOptions): Promise<void> {
  // `context optimize` rewrites instruction files in place and moves whole
  // sections into new documents, with no undo. It used to do that by default
  // with only --dry-run to opt out; previewing is now the default and --write
  // is the explicit opt-in. Both paths run through the shared diff/confirm
  // helper so a preview and a real apply render identically.
  const apply = options.write === true && options.dryRun !== true;

  if (options.write && options.dryRun) {
    console.error('Error: --write and --dry-run cannot be combined.');
    process.exit(1);
  }

  const resolvedPath = await validateDirectory(options.scanPath ?? process.cwd());

  let config;
  try {
    config = await loadConfig(resolvedPath);
  } catch (err) {
    console.error(`Error loading config: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  // With the symlinked names: an agent reads a file by each of them (`AGENTS.md -> CLAUDE.md` is
  // Codex's file), and the optimizer asks the load model which files an agent loads on every turn.
  const { files, aliases } = await scanFilesWithAliases({
    repoPath: resolvedPath,
    projectType: config.projectType,
    include: config.include,
    exclude: config.exclude,
  });

  const { changes, sections, sizes, codexLimits } = await optimizeContext(files, { repoRoot: resolvedPath, keep: options.keep, aliases });

  // #622: which lines stay in the always-loaded file and which move, before the diffs.
  for (const line of formatOptimizePlan(sections, sizes, resolvedPath, codexLimits)) print(line);

  // The directives Codex still does not read, when an AGENTS.md chain stays over Codex's byte
  // limit. A warning, never a refusal: the changes still make the file smaller.
  const pastLimit = codexLimitWarningLines(codexLimits, resolvedPath);
  const warnPastLimit = (): void => {
    if (pastLimit.length === 0) return;
    if (apply) {
      const [first, ...rest] = pastLimit;
      console.error(`Warning: ${first}`);
      for (const line of rest) console.error(line);
    } else {
      for (const line of pastLimit) print(line);
      print('');
    }
  };

  if (changes.length === 0) {
    warnPastLimit();
    print('No cache optimization changes needed.');
    return;
  }

  // #623: the changes are checked together, since a section and the document it moves into are
  // separate changes. A result that would take a directive out of an agent's reach is not written,
  // and neither is one the check could not finish comparing. A directive that only moves out of
  // the always-loaded files is written, with a warning.
  const check = await checkDirectivesKept(
    { repoPath: resolvedPath, projectType: config.projectType, include: config.include, exclude: config.exclude },
    changes,
  );
  const refusal = directiveRefusalLines(check);
  if (refusal && apply) {
    for (const line of refusal) console.error(line);
    console.error('Refused: nothing was written.');
    process.exit(1);
  }
  if (check.moved.length > 0 && apply) {
    const [first, ...rest] = directiveMovedLines(check.moved);
    console.error(`Warning: ${first}`);
    for (const line of rest) console.error(line);
  }
  if (apply) warnPastLimit();

  if (apply) {
    print(`\nApplying caching optimization changes (${changes.length} change(s)):`);
  } else {
    print(`\nProposed caching optimization changes (${changes.length} change(s)):`);
  }

  // Each change is its own confirmation unit. optimizeContext produces a single
  // change per file, so no per-file merge is needed here.
  const units: ApplyUnit[] = changes.map((change) => ({ changes: [change] }));

  let appliedCount: number;
  try {
    ({ appliedCount } = await applyChangesInteractively(units, {
      repoRoot: resolvedPath,
      dryRun: !apply,
      interactive: options.interactive ?? false,
      answers: options.answers,
      input: options.input,
      promptText: '\nApply this change? (y/N): ',
      log: print,
    }));
  } catch (err) {
    if (err instanceof NonInteractiveError) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  if (!apply && check.moved.length > 0) {
    print('');
    for (const line of directiveMovedLines(check.moved)) print(line);
  }
  if (!apply && pastLimit.length > 0) {
    print('');
    for (const line of pastLimit) print(line);
  }
  if (!apply && refusal) {
    print('');
    for (const line of refusal) print(line);
    print('\nPreview only — no changes were made. --write would refuse these changes.');
  } else if (!apply) {
    print('\nPreview only — no changes were made. Re-run with --write to apply them.');
  } else if (appliedCount > 0) {
    print('\nOptimization complete.');
  } else {
    print('\nNo changes applied.');
  }
}

/**
 * The plan `context optimize` prints before its diffs: for every section it looked at, which lines
 * stay in the instruction file and which move, then each rewritten file's size before and after.
 *
 * A section that moves whole with no directive in it is one line, since the diff below lists its
 * text. Any other lists every line, so a reader can check that each rule stays where the agent
 * sees it.
 */
export function formatOptimizePlan(
  sections: readonly OptimizedSection[],
  sizes: readonly OptimizedFileSize[],
  repoRoot: string,
  codexLimits: readonly CodexLimitOutcome[] = [],
): string[] {
  if (sections.length === 0 && codexLimits.length === 0) return [];
  const rel = (p: string): string => path.relative(repoRoot, p).replace(/\\/g, '/');
  const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
  const out: string[] = sections.length === 0 ? [] : ['', 'Sections considered:'];

  for (const section of sections) {
    // A section that is neither large nor volatile moves only for Codex's byte limit; the block
    // at the end of the plan says which chain was over it. A file near the root can change for a
    // session in a subfolder while its own session fits, so the line names that session.
    const forLimit =
      section.trigger !== 'limit'
        ? ''
        : section.limitCwd
          ? `, for the byte limit of a Codex session in ${section.limitCwd}/`
          : ", for Codex's byte limit";
    const where = `${rel(section.filePath)} "${section.heading}" (lines ${section.startLine}-${section.endLine})${forLimit}`;
    const staying = section.lines.filter((l) => l.fate !== 'move').length;
    const moving = section.lines.filter((l) => l.fate !== 'stay').length;

    if (section.outcome === 'kept' && section.trigger === 'volatile') {
      // Nothing moves from a volatile section only when every line of it is needed by a rule.
      out.push(`- ${where}: left in place. Its volatile text is part of a rule, or the line a rule is nested under.`);
      continue;
    }
    if (section.outcome === 'kept') {
      out.push(
        `- ${where}: left in place. With its ${count(section.keptDirectives, 'directive')} kept, ` +
          `${count(section.movedCharacters, 'character')} would move, and a section moves only for ` +
          `${section.minMovedCharacters} or more.`,
      );
      continue;
    }
    const target = rel(section.targetPath!);
    // A directive never moves. A table row that reads as a rule does: the classifier reads a table
    // cell as a label.
    const withVolatile =
      section.movedDirectives === 0
        ? ''
        : ` ${count(section.movedDirectives, 'table row')} that ${section.movedDirectives === 1 ? 'reads' : 'read'} as a rule ${section.movedDirectives === 1 ? 'moves' : 'move'} too; the pointer says so.`;
    if (section.outcome === 'moved' && section.movedDirectives === 0) {
      out.push(`- ${where}: no directives found, all ${count(moving, 'line')} move to ${target}.`);
      continue;
    }
    out.push(
      `- ${where}: ${count(staying, 'line')} ${staying === 1 ? 'stays' : 'stay'} (${count(section.keptDirectives, 'directive')}), ` +
        `${count(moving, 'line')} ${moving === 1 ? 'moves' : 'move'} to ${target}.${withVolatile}`,
    );
    const width = String(section.endLine).length;
    for (const line of section.lines) {
      const kind = line.directive ? `  [${line.directive}]` : '';
      out.push(`    ${line.fate} ${String(line.line).padStart(width)} | ${line.text}${kind}`);
    }
  }

  if (sections.some((s) => s.lines.some((l) => l.fate === 'both'))) {
    out.push('', '"both" marks context that is kept on each side: a sub-heading, a table header or the line that introduces a list.');
  }

  if (sizes.length > 0) {
    out.push('', 'Always-loaded size:');
    for (const size of sizes) {
      const delta = size.charactersAfter - size.charactersBefore;
      const percent = size.charactersBefore === 0 ? 0 : Math.round((delta / size.charactersBefore) * 100);
      const sign = delta > 0 ? '+' : '';
      out.push(
        `- ${rel(size.filePath)}: ${size.charactersBefore} -> ${size.charactersAfter} characters (${sign}${percent}%)`,
      );
    }
  }

  if (codexLimits.length > 0) {
    const limit = codexLimits[0]!.limitBytes;
    out.push('', `Codex's byte limit (project_doc_max_bytes, ${limit} bytes by default; Codex stops reading its AGENTS.md files there):`);
    for (const chain of codexLimits) {
      const n = chain.sectionsMoved;
      const cut = chain.directivesPastLimit.filter((d) => d.cut).length;
      const past = chain.directivesPastLimit.length - cut;
      const pastLimit =
        past + cut === 0
          ? 'No directive is past the limit.'
          : cut === 0
            ? `Codex likely does not read ${count(past, 'directive')} past the limit.`
            : past === 0
              ? `The limit cuts through ${count(cut, 'directive')}, and none is past it.`
              : `Codex likely does not read ${count(past, 'directive')} past the limit, and the limit cuts through ${cut} more.`;
      // A file before the chain's last place is read by other sessions too: those in its own
      // folder, and in every other folder below it. Say so when it changes for this one. A
      // subfolder's link to the root file puts that file in the last place as well, and it is
      // still the root session's file.
      const shared = [...new Set(chain.files.slice(0, -1))]
        .map((file) => ({ file, moved: sections.filter((s) => s.trigger === 'limit' && s.limitCwd === chain.cwd && s.filePath === file).length }))
        .filter(({ moved }) => moved > 0)
        .map(
          ({ file, moved }) =>
            `${moved} of them ${moved === 1 ? 'is' : 'are'} in ${rel(file)}, which Codex sessions in other folders read too, ` +
            'so that file changes for those sessions as well. ',
        )
        .join('');
      let result: string;
      if (chain.bytesAfter <= chain.limitBytes) {
        result =
          `${count(n, 'more section')} ${n === 1 ? 'moves' : 'move'} for it, the ones whose move saves the most bytes first. ` +
          `${shared}That leaves ${chain.bytesAfter} bytes, under the limit.`;
      } else if (n === 0) {
        result = `The moves this command makes cannot bring it under the limit, and nothing that Codex reads is left to move. ${pastLimit}`;
      } else {
        result =
          `The moves this command makes cannot bring it under the limit. ${count(n, 'section')} that Codex reads ` +
          `${n === 1 ? 'moves' : 'move'} for it, which brings more of the rules after ${n === 1 ? 'it' : 'them'} under the limit. ` +
          `${shared}That leaves ${chain.bytesAfter} bytes. ${pastLimit}`;
      }
      out.push(
        `- ${codexChainLabel(chain, rel)}: over the limit at ${chain.bytesBefore} bytes${chain.bytesBefore === chain.bytesOnDisk ? '' : ' after the other moves'}. ${result}`,
      );
    }
  }
  out.push('');
  return out;
}

/**
 * The files of a Codex chain, and the folder of the session when it is not the repository root. A
 * file that is in the chain twice (a subfolder's AGENTS.md that is a link to it) is named once.
 */
function codexChainLabel(chain: CodexLimitOutcome, rel: (p: string) => string): string {
  const times = new Map<string, number>();
  for (const file of chain.files) times.set(file, (times.get(file) ?? 0) + 1);
  const files = [...times].map(([file, n]) => rel(file) + (n === 1 ? '' : n === 2 ? ' read twice' : ` read ${n} times`));
  return files.join(' + ') + (chain.cwd === '' ? '' : ` (a Codex session in ${chain.cwd}/)`);
}

/**
 * The lines that name each directive Codex does not read whole, for every AGENTS.md chain that is
 * still over Codex's byte limit after the changes: those past the limit, and before them the one
 * the limit cuts through. Empty when every chain fits.
 *
 * A directive is named once, by the line it starts on in the file on disk, with its line after the
 * changes when that differs. A longer chain repeats the directives of the chain it starts with, so
 * those are counted and not listed again.
 */
export function codexLimitWarningLines(codexLimits: readonly CodexLimitOutcome[], repoRoot: string): string[] {
  const rel = (p: string): string => path.relative(repoRoot, p).replace(/\\/g, '/');
  const out: string[] = [];
  const listed = new Set<string>();
  let any = false;
  for (const chain of codexLimits) {
    if (chain.directivesPastLimit.length === 0) continue;
    any = true;
    const n = chain.directivesPastLimit.length;
    const changed = chain.bytesAfter !== chain.bytesBefore || chain.directivesPastLimit.some((d) => d.line !== d.lineAfter);
    // The lines first, since the header points at them. A directive an earlier chain listed is
    // counted here and not printed again.
    const lines: string[] = [];
    let repeated = 0;
    // Where the directive the limit cuts through is: the first line printed here, or a line above.
    let cutAt: 'none' | 'first' | 'later' | 'above' = 'none';
    for (const d of chain.directivesPastLimit) {
      const key = `${d.filePath}\u0000${d.lineAfter}\u0000${d.kind}\u0000${d.text}`;
      if (listed.has(key)) {
        repeated++;
        if (d.cut) cutAt = 'above';
        continue;
      }
      listed.add(key);
      if (d.cut) cutAt = lines.length === 0 ? 'first' : 'later';
      const file = rel(d.filePath);
      const after = d.line === d.lineAfter ? '' : d.line === undefined ? ', line as it is after these changes' : `, line ${d.lineAfter} after these changes`;
      // Codex reads the start of this one: a rule without its end is not the rule.
      const cutOff = d.cut ? `, cut off: Codex reads the first ${d.cut.bytesRead} of its ${d.cut.bytes} bytes` : '';
      lines.push(`  - ${file}:${d.line ?? d.lineAfter} (${d.kind}${after}${cutOff}): ${oneLine(d.text)}`);
    }
    const printed = lines.length;
    if (repeated > 0) lines.push(`  - ${printed === 0 ? '' : 'and '}the ${repeated} listed above`);
    // The limit is one point of the chain, so it cuts through one directive at most. "The first"
    // is only right when that directive is the first line below the header.
    const cutThrough =
      cutAt === 'none'
        ? ''
        : n === 1
          ? 'it'
          : cutAt === 'first'
            ? 'the first'
            : cutAt === 'above' && printed > 0
              ? 'one of those listed above'
              : 'one of them';
    // One file read twice is one subject, and several files are several.
    const still = changed ? 'still ' : '';
    const size =
      chain.files.length === 1
        ? `is ${still}`
        : `${still}${new Set(chain.files).size === 1 ? 'adds' : 'add'} up to `;
    out.push(
      `With Codex's default limit of ${chain.limitBytes} bytes (project_doc_max_bytes), ${codexChainLabel(chain, rel)} ` +
        `${size}${chain.bytesAfter} bytes${changed ? ' after these changes' : ''}, ` +
        `so Codex likely does not read ${n === 1 ? 'this directive' : `these ${n} directives`}` +
        `${cutThrough === '' ? '' : ` in full (the limit cuts through ${cutThrough})`}:`,
      ...lines,
    );
  }
  if (any) {
    out.push(
      'Codex does not see what is past its limit. Move these higher in the file, shorten the file by hand, ' +
        'or raise project_doc_max_bytes in the Codex configuration.',
    );
  }
  return out;
}

function print(msg: string = '') {
  process.stdout.write(msg + '\n');
}

