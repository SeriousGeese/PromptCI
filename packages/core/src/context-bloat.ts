/**
 * Context-bloat detector: how much does this repo's instruction context cost
 * to carry on every agent turn, and which file is responsible?
 *
 * This absorbed the former context-cost detector. The two fired the same
 * category on the same files at thresholds that differed only in unit —
 * 8,000 chars is ~2,000 tokens against a 2,500-token rule — so a large file
 * produced two findings stating one fact, and each had to be dismissed
 * separately. Sizes are measured in characters, with the token estimate in
 * the evidence; README dominance, the one fact the token detector had to
 * itself, moved here intact.
 */

import * as crypto from 'node:crypto';
import type { InstructionFile, PromptCiIssue } from './types.js';
import { fileIdPath } from './finding-id.js';
import { legacyFingerprint, measurementFingerprint } from './baseline.js';
import { NO_CHANGE_TAG, UNSCORED_TAG, scorePoints } from './health-score.js';
import { aliasesWithNewType } from './alias-files.js';
import { splitReferenceDocs } from './reference-docs.js';
import { agentsOverridePairs, preLoadModelActivation } from './rule-activation.js';
import {
  AGENT_LABELS,
  CODEX_PROJECT_DOC_MAX_BYTES,
  agentLoadedFiles,
  buildLoadModel,
  codexCutOff,
  contextLabel,
  largestContext,
} from './load-model.js';
import type { LoadModel } from './load-model.js';
import { isOnDemandFileType } from './types.js';

export type ContextBloatThresholds = {
  fileWarning: number;
  fileHigh: number;
  totalWarning: number;
  totalHigh: number;
  /**
   * Line count above which a Copilot instructions file is reported as long. PromptCI's own
   * heuristic: GitHub documents no line limit for these files (#189).
   */
  copilotLineWarning: number;
  /**
   * Higher char thresholds for README files — READMEs are project docs that agents
   * read for context, not pure instruction files, so they naturally run longer.
   */
  readmeFileWarning: number;
  readmeFileHigh: number;
  /**
   * Lower char thresholds for `.windsurfrules`: Windsurf silently truncates a
   * rules file past ~6,000 characters, and the combined global+workspace budget
   * is ~12,000. Rules past the limit never reach the model.
   */
  windsurfFileWarning: number;
  windsurfFileHigh: number;
};

const DEFAULTS: ContextBloatThresholds = {
  fileWarning: 8_000,
  fileHigh: 20_000,
  totalWarning: 30_000,
  totalHigh: 60_000,
  copilotLineWarning: 1_000,
  // READMEs are project documentation consumed by agents for context — they
  // naturally run longer than pure instruction files. Use a relaxed threshold.
  readmeFileWarning: 15_000,
  readmeFileHigh: 30_000,
  // Windsurf truncates a `.windsurfrules` file beyond ~6,000 characters; 12,000
  // is the combined global+workspace budget. Tighter than the generic bars.
  windsurfFileWarning: 6_000,
  windsurfFileHigh: 12_000,
};

function fileIssueId(filePath: string): string {
  const hash = crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 12);
  return `context-bloat-file-${hash}`;
}

const TOTAL_ISSUE_ID = 'context-bloat-total';

/** A count written for a reader, with a fixed locale so the output is the same on every machine. */
function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

/** Size evidence a person reads: "69,409 characters, about 17,352 tokens". */
function sizeEvidence(chars: number, tokens: number): string {
  return `${fmt(chars)} characters, about ${fmt(tokens)} tokens`;
}

/**
 * The 0.4.17 size evidence, which the fingerprint keeps hashing so a committed baseline
 * still matches the reworded finding (`legacyFingerprint`).
 */
function legacySizeEvidence(chars: number, tokens: number): string[] {
  return [`charCount: ${fmt(chars)}`, `estimatedTokens: ~${fmt(tokens)}`];
}

/**
 * A finding shown with `title` and `evidence`. Its fingerprint is `key` (#492): what the
 * finding is about, not the size measured, so the same file growing or shrinking past the
 * same threshold is the same finding. `legacy` is the 0.4.17 evidence, which the
 * fingerprint hashed up to 0.5.2 and a baseline written then still matches
 * (`earlierFingerprints`).
 */
function withLegacyEvidence(key: string, title: string, evidence: string[], legacy: string[]) {
  return { title, evidence, ...legacyFingerprint(title, evidence, title, legacy), ...measurementFingerprint(key) };
}

/** The fingerprint key of a per-file size finding: the file and the threshold tier it is past. */
function fileSizeKey(file: InstructionFile, tier: 'reference' | 'warning' | 'high'): string {
  return `context-bloat-file:${fileIdPath(file)}:${tier}`;
}

/** What to do about one file past a size threshold, with the size that clears the finding. */
function trimFileAdvice(target: number): string {
  return (
    'Move sections the agent needs only for some tasks into a separate document it reads on demand ' +
    '(a link, not an @ import, which would load it on every turn), and shorten the longest sections. ' +
    `The finding clears below ${fmt(target)} characters.`
  );
}

/** How many of the largest files the total finding names. */
const LARGEST_FILES_NAMED = 3;

/**
 * A README this far past both bars is carrying the repo's agent context.
 * Absolute floor as well as ratio: half of a 200-token context is not a
 * finding, it is a small repo.
 */
const README_DOMINANCE_RATIO = 0.5;
const README_DOMINANCE_MIN_TOKENS = 1_000;

/** Marks the findings that are about what the context costs to carry. */
const COST_TAGS = ['cost', 'context'];

/**
 * BUG-A: `{ ...DEFAULTS, ...thresholds }` looks safe but isn't — object spread
 * copies a key's value even when that value is `undefined`, it only skips
 * keys that are ABSENT. detectors.ts always passes an object literal with all
 * four threshold keys present (e.g. `totalWarning: context.contextBudget`),
 * so when no budget is configured every key is `undefined` rather than
 * missing — silently overriding every real default and disabling every
 * charCount/totalChars comparison (`n >= undefined` is always false).
 *
 * Merges key-by-key, only applying an override when it's not `undefined`, so
 * a caller passing `{ totalWarning: undefined }` (whether by an explicit
 * `undefined` literal or a variable that resolved to `undefined`) can never
 * blank out a real default.
 */
function mergeThresholds(
  defaults: ContextBloatThresholds,
  overrides?: Partial<ContextBloatThresholds>,
): ContextBloatThresholds {
  if (!overrides) return defaults;
  const merged = { ...defaults };
  for (const key of Object.keys(overrides) as Array<keyof ContextBloatThresholds>) {
    const value = overrides[key];
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return merged;
}

/**
 * Symlink aliases of a file of a DIFFERENT type whose own tool has a size limit
 * (`.windsurfrules -> AGENTS.md`: Windsurf truncates the content it reads under
 * that name). They get only that tool-specific check, against the real content;
 * the total and every generic threshold keep counting the content once.
 */
function aliasesOfType(files: InstructionFile[], aliases: InstructionFile[], fileType: InstructionFile['fileType']) {
  return aliasesWithNewType(files, aliases, (type) => type === fileType);
}

/**
 * The legacy `.windsurfrules` file, the one the Windsurf size limit is about. A
 * `.windsurf/rules/*.md` or `.devin/` rule file is also typed 'windsurf'
 * (pcic-k1t3.10), but no limit is documented for those, so they get the
 * generic thresholds.
 */
function isLegacyWindsurfRules(file: InstructionFile): boolean {
  return file.fileType === 'windsurf' && fileIdPath(file).split('/').pop()?.toLowerCase() === '.windsurfrules';
}

/** The sentence saying whose total it is: empty for the generic fallback context. */
function totalScope(ctx: ReturnType<typeof largestContext>): string {
  if (!ctx?.agent) return '';
  return (
    ` This is what ${contextLabel(ctx)} loads on every turn, the largest of the per-agent contexts by characters; ` +
    "other tools' files and on-demand commands, skills and prompts are not added to it."
  );
}

/**
 * pcic-k1t3.2: roughly which lines of the crossing file fall past the limit, from
 * the bytes before it. Approximate: the docs say Codex stops adding files at the
 * limit, not where inside a file it stops. Summary text only, so the fingerprint
 * earlier releases wrote (title, evidence, files) is unchanged.
 */
function cutOffRange(chain: readonly InstructionFile[], crossing: InstructionFile): string {
  const cut = codexCutOff(chain);
  return cut && cut.file === crossing ? ` (roughly lines ${cut.line} to ${cut.lines})` : '';
}

/**
 * #270: Codex concatenates the AGENTS.md chain from the repository root down to the
 * working directory and stops adding files once the combined size reaches
 * `project_doc_max_bytes` (32 KiB by default), so the file that crosses the limit is
 * cut off and any deeper one is not read at all. One finding per crossing point:
 * every working directory whose chain crosses at the same file shares it.
 */
function codexLimitFindings(model: LoadModel): Array<{ issue: PromptCiIssue; soleCause?: InstructionFile }> {
  const byCrossing = new Map<string, { chain: InstructionFile[]; bytes: number; dropped: Set<InstructionFile>; mostWithoutCrossing: number }>();
  for (const ctx of model.contexts) {
    if (ctx.agent !== 'codex' || ctx.chain === undefined || (ctx.chainBytes ?? 0) <= CODEX_PROJECT_DOC_MAX_BYTES) continue;
    let running = 0;
    const kept: InstructionFile[] = [];
    let crossedAt = -1;
    ctx.chain.forEach((f, i) => {
      if (crossedAt >= 0) return;
      running += Buffer.byteLength(f.content, 'utf8');
      kept.push(f);
      // Reaching the limit exactly at a file's end reads that file whole and stops.
      if (running >= CODEX_PROJECT_DOC_MAX_BYTES) crossedAt = i;
    });
    if (crossedAt < 0) continue;
    const key = kept.map((f) => f.path).join('\u0000');
    const held = byCrossing.get(key) ?? { chain: kept, bytes: running, dropped: new Set<InstructionFile>(), mostWithoutCrossing: 0 };
    for (const f of ctx.chain.slice(crossedAt + 1)) held.dropped.add(f);
    // #561: the largest any of these chains would be with the crossing file taken out.
    const withoutCrossing = (ctx.chainBytes ?? 0) - Buffer.byteLength(kept[crossedAt]!.content, 'utf8');
    held.mostWithoutCrossing = Math.max(held.mostWithoutCrossing, withoutCrossing);
    byCrossing.set(key, held);
  }
  const issues: Array<{ issue: PromptCiIssue; soleCause?: InstructionFile }> = [];
  for (const { chain, bytes, dropped, mostWithoutCrossing } of byCrossing.values()) {
    const crossing = chain[chain.length - 1]!;
    // #561: the crossing file alone is the cause when it is at or past the limit by itself
    // and no chain that crosses here would reach the limit without it.
    const soleCause =
      Buffer.byteLength(crossing.content, 'utf8') >= CODEX_PROJECT_DOC_MAX_BYTES && mostWithoutCrossing < CODEX_PROJECT_DOC_MAX_BYTES;
    const cutOff = bytes > CODEX_PROJECT_DOC_MAX_BYTES;
    const rels = chain.map((f) => fileIdPath(f));
    const droppedRels = [...dropped].map((f) => fileIdPath(f)).sort();
    const paths = [...chain, ...[...dropped].sort((a, b) => (fileIdPath(a) < fileIdPath(b) ? -1 : 1))].map((f) => f.path);
    issues.push({ ...(soleCause ? { soleCause: crossing } : {}), issue: {
      id: fileIssueId(`${fileIdPath(crossing)}:codex-project-doc-limit`),
      severity: 'warning',
      category: 'context_bloat',
      title: "AGENTS.md chain may exceed Codex's default size limit",
      summary:
        `Codex reads AGENTS.md files from the repository root down to the working directory and stops adding them once ` +
        `their combined size reaches project_doc_max_bytes, ${fmt(CODEX_PROJECT_DOC_MAX_BYTES)} bytes (32 KiB) by default. ` +
        `${rels.join(' + ')} ${rels.length === 1 ? 'is' : 'add up to'} ${fmt(bytes)} bytes, so with the default setting Codex likely ` +
        (cutOff
          ? `cuts off the end of ${fileIdPath(crossing)}${cutOffRange(chain, crossing)}` + (droppedRels.length > 0 ? ` and never reads ${droppedRels.join(', ')}.` : '.')
          : `reads ${fileIdPath(crossing)} to its end and never reads ${droppedRels.join(', ')}.`),
      filePaths: paths,
      locations: [{ filePath: crossing.path }],
      evidence: [`${fmt(bytes)} bytes in ${rels.join(' + ')}, ${cutOff ? 'over' : 'at'} ${fmt(CODEX_PROJECT_DOC_MAX_BYTES)}`],
      // #492: one finding per file the chain crosses the limit at, whatever the byte count.
      ...measurementFingerprint(`context-bloat-codex-limit:${fileIdPath(crossing)}`),
      recommendation:
        `Bring the chain under ${fmt(CODEX_PROJECT_DOC_MAX_BYTES)} bytes: move sections Codex needs only for some tasks into ` +
        'documents it opens on demand, and shorten the longest sections. If the team sets project_doc_max_bytes higher in ' +
        "its Codex configuration, this finding does not apply; suppress it with a reason.",
      confidence: 0.7,
      tags: COST_TAGS,
    } });
  }
  return issues;
}

/**
 * #561: the file that alone is the cause of the total finding at `threshold`, if there is one.
 * It is in the context, it would reach `threshold` as the only thing loaded (for a Codex
 * context, the part of it that fits under the byte limit), and everything else the total
 * counts (the other files, imports outside the scan, skill and command descriptions) is
 * together under `warning`, so without the file there would be no total finding at all.
 * At most one file can qualify when `threshold >= warning`: a second one would itself be
 * part of the first one's "everything else".
 */
function soleCauseOfTotal(ctx: ReturnType<typeof largestContext>, threshold: number, warning: number): InstructionFile | undefined {
  if (!ctx) return undefined;
  const everything =
    ctx.files.reduce((sum, f) => sum + f.charCount, 0) +
    (ctx.external ?? []).reduce((sum, f) => sum + f.charCount, 0) +
    (ctx.listingChars ?? 0);
  return ctx.files.find((f) => {
    const bytes = Buffer.byteLength(f.content, 'utf8');
    const alone =
      ctx.agent === 'codex' && bytes > CODEX_PROJECT_DOC_MAX_BYTES
        ? Math.floor((f.charCount * CODEX_PROJECT_DOC_MAX_BYTES) / bytes)
        : f.charCount;
    return alone >= threshold && everything - f.charCount < warning;
  });
}

/** One of the three size findings that a single file alone accounts for. */
type SoleCauseFinding = { issue: PromptCiIssue; file: InstructionFile; kind: 'file' | 'total' | 'codex' };

/** Ties between equally strong findings go to the one that names the file most directly. */
const KIND_ORDER: Record<SoleCauseFinding['kind'], number> = { file: 0, total: 1, codex: 2 };

/**
 * #561: one oversized file can be the whole reason for its own size finding, the Codex
 * chain limit and the always-loaded total. That is one problem, so it is scored once:
 * for each file that alone is the cause of two or three of them, the strongest (most
 * health-score points; a tie goes to the per-file finding, then the total) keeps its
 * score, and the others are tagged unscored and say which finding carries it. Every
 * finding is still reported with its id, severity and fingerprint unchanged. A finding
 * with several files behind it is not in `causes` and is left as it is.
 */
function scoreSharedCauseOnce(issues: PromptCiIssue[], causes: SoleCauseFinding[]): PromptCiIssue[] {
  const byFile = new Map<string, SoleCauseFinding[]>();
  for (const cause of causes) byFile.set(cause.file.path, [...(byFile.get(cause.file.path) ?? []), cause]);
  const restated = new Map<PromptCiIssue, SoleCauseFinding>();
  for (const group of byFile.values()) {
    if (group.length < 2) continue;
    const [carrier, ...rest] = [...group].sort(
      (a, b) => scorePoints(b.issue) - scorePoints(a.issue) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind],
    );
    for (const other of rest) restated.set(other.issue, carrier!);
  }
  if (restated.size === 0) return issues;
  return issues.map((issue) => {
    const carrier = restated.get(issue);
    if (!carrier) return issue;
    return {
      ...issue,
      summary:
        `${issue.summary} Not counted in the health score: ${fileIdPath(carrier.file)} alone appears to account for this, ` +
        `and "${carrier.issue.title}" (${carrier.issue.id}) carries the score for it.`,
      tags: [...(issue.tags ?? []), UNSCORED_TAG],
    };
  });
}

/**
 * The symlinked name an agent loads `file` by (`AGENTS.md` for `AGENTS.md -> README.md`), when
 * that is the only way the file gets into a context. Undefined when an `@` import loads it in
 * some context, or when no agent loads it under another name.
 */
function linkedNameOf(model: LoadModel, file: InstructionFile): string | undefined {
  let name: string | undefined;
  for (const context of model.contexts) {
    for (const span of context.spans ?? []) {
      if (span.file !== file) continue;
      if (span.reason === 'import') return undefined;
      name ??= span.loadedAs;
    }
  }
  return name;
}

export function detectContextBloat(
  files: InstructionFile[],
  thresholds?: Partial<ContextBloatThresholds>,
  aliases: InstructionFile[] = [],
  unloadedReferenceDocs: readonly InstructionFile[] = splitReferenceDocs(files, aliases).reference,
  model: LoadModel = buildLoadModel(files, aliases),
): PromptCiIssue[] {
  const t: ContextBloatThresholds = mergeThresholds(DEFAULTS, thresholds);
  const issues: PromptCiIssue[] = [];
  // #561: the findings one file alone accounts for, grouped and scored once at the end.
  const soleCauses: SoleCauseFinding[] = [];
  const scannedFiles = new Set(files);

  // #270: a file no agent loads on its own (a slash command, a prompt, a
  // `.claude/plans/` note, an un-imported README) costs no turn anything.
  const loadedByAgent = agentLoadedFiles(model);
  const unloadedSet = new Set([...unloadedReferenceDocs, ...files.filter((f) => !loadedByAgent.has(f))]);

  for (const file of [...files, ...aliasesOfType(files, aliases, 'windsurf').filter(isLegacyWindsurfRules)]) {
    const { charCount, estimatedTokens, path: filePath, fileType } = file;
    const isWindsurf = isLegacyWindsurfRules(file);
    const isUnloadedRef = unloadedSet.has(file);

    // Per-file-type thresholds: READMEs are project docs consumed for context
    // (relaxed), while `.windsurfrules` is truncated by Windsurf past a low
    // char limit (tighter, with Windsurf-specific guidance).
    let warnThreshold = t.fileWarning;
    let highThreshold = t.fileHigh;
    if (fileType === 'readme') {
      warnThreshold = t.readmeFileWarning;
      highThreshold = t.readmeFileHigh;
    } else if (isWindsurf) {
      warnThreshold = t.windsurfFileWarning;
      highThreshold = t.windsurfFileHigh;
    }

    // Windsurf silently drops rules past its truncation limit, so the guidance
    // is about staying under the limit, not just "trim/split for cost".
    const windsurfRecommendation =
      `Trim the file under ~${fmt(t.windsurfFileWarning)} characters, or split it into ` +
      'scoped `.windsurf/rules/*.md` files so each loads only when relevant — Windsurf ' +
      'silently truncates rules past its limit, so later rules never reach the model.';

    // A README or CONTRIBUTING no CLAUDE.md imports is read only when an agent
    // opens it, so its size is no per-turn cost: one unscored info note at the
    // warning bar, with no cost tags (pcic-5rop.111). The same holds for a
    // command or prompt, loaded only when invoked, and any other file no agent
    // loads on its own (#270).
    if (isUnloadedRef) {
      if (charCount >= warnThreshold) {
        const onDemand = isOnDemandFileType(fileType);
        issues.push({
          id: fileIssueId(fileIdPath(file)),
          severity: 'info',
          category: 'context_bloat',
          ...withLegacyEvidence(
            fileSizeKey(file, 'reference'),
            onDemand ? 'On-demand prompt file is large' : 'Reference document is large',
            [sizeEvidence(charCount, estimatedTokens)],
            legacySizeEvidence(charCount, estimatedTokens),
          ),
          summary: onDemand
            ? `File is ${fmt(charCount)} chars, above ${fmt(warnThreshold)}. It is a command or prompt, loaded only when ` +
              'it is invoked; it adds nothing to every turn and costs no health-score points.'
            : `File is ${fmt(charCount)} chars, above ${fmt(warnThreshold)}. No instruction file imports it, ` +
              'so agents read it only when they open it; it adds nothing to every turn and costs no health-score points.',
          filePaths: [filePath],
          locations: [{ filePath }],
          recommendation:
            'No action needed for per-turn cost. If an instruction file imports it with @, it counts toward every turn; trim it first.',
          confidence: 1.0,
          tags: [UNSCORED_TAG, NO_CHANGE_TAG],
        });
      }
      continue;
    }

    if (charCount >= highThreshold) {
      issues.push({
        id: fileIssueId(fileIdPath(file)),
        severity: 'high',
        category: 'context_bloat',
        ...withLegacyEvidence(
          fileSizeKey(file, 'high'),
          isWindsurf ? '.windsurfrules is past the Windsurf size limit' : 'Instruction file is very large',
          [sizeEvidence(charCount, estimatedTokens)],
          legacySizeEvidence(charCount, estimatedTokens),
        ),
        summary: isWindsurf
          ? `File is ${fmt(charCount)} chars, past Windsurf's ~${fmt(t.windsurfFileHigh)}-char combined budget — rules beyond the ~${fmt(t.windsurfFileWarning)}-char limit are silently truncated.`
          : `File is ${fmt(charCount)} chars, above high threshold (${fmt(highThreshold)}).`,
        filePaths: [filePath],
        locations: [{ filePath }],
        recommendation: isWindsurf ? windsurfRecommendation : trimFileAdvice(warnThreshold),
        confidence: 1.0,
        tags: COST_TAGS,
      });
    } else if (charCount >= warnThreshold) {
      issues.push({
        id: fileIssueId(fileIdPath(file)),
        severity: 'warning',
        category: 'context_bloat',
        ...withLegacyEvidence(
          fileSizeKey(file, 'warning'),
          isWindsurf ? '.windsurfrules may exceed the Windsurf size limit' : 'Instruction file may be too large',
          [sizeEvidence(charCount, estimatedTokens)],
          legacySizeEvidence(charCount, estimatedTokens),
        ),
        summary: isWindsurf
          ? `File is ${fmt(charCount)} chars, past Windsurf's ~${fmt(t.windsurfFileWarning)}-char truncation limit — rules beyond it may be silently dropped.`
          : `File is ${fmt(charCount)} chars, above warning threshold (${fmt(warnThreshold)}).`,
        filePaths: [filePath],
        locations: [{ filePath }],
        recommendation: isWindsurf ? windsurfRecommendation : trimFileAdvice(warnThreshold),
        confidence: 1.0,
        tags: COST_TAGS,
      });
    } else {
      continue;
    }
    // A symlink alias checked against its own tool's limit is a different problem from the real file's size.
    if (scannedFiles.has(file)) soleCauses.push({ issue: issues[issues.length - 1]!, file, kind: 'file' });
  }

  // Copilot instructions files: a generic size hint against our own line heuristic (not a GitHub limit).
  for (const file of [...files, ...aliasesOfType(files, aliases, 'copilot')]) {
    if (file.fileType === 'copilot' && file.lineCount > t.copilotLineWarning) {
      issues.push({
        id: fileIssueId(fileIdPath(file) + ':copilot-lines'),
        severity: 'info',
        category: 'context_bloat',
        ...withLegacyEvidence(
          `context-bloat-copilot-lines:${fileIdPath(file)}`,
          'Copilot instructions file is long',
          [
            `${fmt(file.lineCount)} lines`,
            `PromptCI's size hint: ${fmt(t.copilotLineWarning)} lines (its own heuristic, not a documented limit)`,
          ],
          [`lineCount: ${fmt(file.lineCount)}`, `threshold: ${fmt(t.copilotLineWarning)} lines (PromptCI heuristic)`],
        ),
        summary:
          `File is ${fmt(file.lineCount)} lines, past PromptCI's ${fmt(t.copilotLineWarning)}-line ` +
          `size hint for a Copilot instructions file. This is PromptCI's own rule of thumb, not a documented limit; ` +
          `a long file adds context to every request and is harder to keep accurate.`,
        filePaths: [file.path],
        locations: [{ filePath: file.path }],
        recommendation:
          'Split into multiple focused instruction files, or move rarely-needed context to separate docs that are linked rather than inlined.',
        confidence: 0.6,
        tags: [UNSCORED_TAG],
      });
    }
  }

  // The total is what ONE agent holds on every turn (#270): the largest per-agent
  // context of load-model.ts, with the agent named. A rule file its tool loads only
  // for some files, one mode or on request (rule-activation.ts) still gets the
  // per-file checks above but is in no context (pcic-k1t3.10); Codex reads
  // AGENTS.override.md instead of the AGENTS.md beside it and stops at its byte
  // limit; other tools' files are not added to an agent that never reads them.
  // A README or CONTRIBUTING nothing imports is in no context (pcic-5rop.110).
  for (const { issue, soleCause } of codexLimitFindings(model)) {
    issues.push(issue);
    if (soleCause) soleCauses.push({ issue, file: soleCause, kind: 'codex' });
  }

  // #625: the checks compare characters, so this is the largest context by characters and its
  // token figure is characters ÷ 4 with no per-agent factor. A report's headline is the largest
  // context after the factors (headlineContext), which can be another agent's; the evidence says
  // which estimate this is, and a refit of the factors changes no finding.
  const largestCtx = largestContext(model);
  const alwaysLoaded = largestCtx?.files ?? [];
  const totalChars = largestCtx?.chars ?? 0;
  const totalTokens = largestCtx?.tokens ?? 0;
  const externalFiles = largestCtx?.external ?? [];
  // #319: an unscanned import is part of the total, so it is located and named in the advice too.
  const allPaths = [...alwaysLoaded, ...externalFiles].map((f) => f.path);
  // Earlier fingerprint only (the fingerprint itself is the threshold tier, #492):
  // the total as releases before #270 measured it (every
  // always-loaded file of every tool, an AGENTS.override.md pair counted once,
  // README nothing imports left out), so a baseline committed then still matches
  // this finding on unchanged files. It is never shown.
  const replaced = new Set(
    agentsOverridePairs(files).map(([agents, override]) => (override.charCount >= agents.charCount ? agents : override)),
  );
  const unloadedRefs = new Set(unloadedReferenceDocs);
  const preLoadModel = files.filter((f) => preLoadModelActivation(f) === 'always' && !replaced.has(f) && !unloadedRefs.has(f));
  const preLoadModelTokens = preLoadModel.reduce((sum, f) => sum + f.estimatedTokens, 0);
  const totalBasis = {
    evidence: [
      `totalCharCount: ${fmt(preLoadModel.reduce((sum, f) => sum + f.charCount, 0))}`,
      `totalEstimatedTokens: ~${fmt(preLoadModelTokens)}`,
    ],
    filePaths: preLoadModel.map((f) => f.path),
  };
  const fileWord = `file${alwaysLoaded.length === 1 ? '' : 's'}`;
  // #272: what the total holds besides the scanned files.
  const extraParts = [
    ...(largestCtx?.external?.length
      ? [`${largestCtx.external.length} imported file${largestCtx.external.length === 1 ? '' : 's'} outside the scan (${largestCtx.external.map((f) => fileIdPath(f)).join(', ')})`]
      : []),
    ...(largestCtx?.listingChars ? [`${fmt(largestCtx.listingChars)} characters of skill and command descriptions`] : []),
  ];
  const extraNote = extraParts.length > 0 ? `, including ${extraParts.join(' and ')}` : '';
  const totalEvidence = largestCtx?.agent
    ? [
        `${fmt(totalChars)} characters across ${alwaysLoaded.length} ${fileWord} ${contextLabel(largestCtx)} ` +
          `loads on every turn${extraNote}, about ${fmt(totalTokens)} tokens (characters ÷ 4, with no per-agent factor): ` +
          'the largest per-agent context by characters',
      ]
    : [`${fmt(totalChars)} characters across ${alwaysLoaded.length} always-loaded ${fileWord}, about ${fmt(totalTokens)} tokens`];
  // The largest always-loaded files, imports outside the scan among them (#319), by size and then path so ties are stable.
  const largest = [...alwaysLoaded, ...externalFiles]
    .sort((a, b) => b.charCount - a.charCount || (fileIdPath(a) < fileIdPath(b) ? -1 : fileIdPath(a) > fileIdPath(b) ? 1 : 0))
    .slice(0, LARGEST_FILES_NAMED)
    .map((f) => `${fileIdPath(f)} (${fmt(f.charCount)} characters${externalFiles.includes(f) ? ', imported, not scanned' : ''})`);
  const whose = largestCtx?.agent ? `${AGENT_LABELS[largestCtx.agent]}'s always-loaded total` : 'the always-loaded total';
  const totalAdvice =
    `Bring ${whose} under ${fmt(t.totalWarning)} characters, starting with the largest ` +
    `file${largest.length === 1 ? '' : 's'}: ${largest.join(', ')}. Move sections the agent needs only for some tasks ` +
    'into documents it reads on demand (a link, not an @ import), and shorten the longest sections.';

  const totalThreshold = totalChars >= t.totalHigh ? t.totalHigh : t.totalWarning;
  const totalCause = totalChars >= t.totalWarning ? soleCauseOfTotal(largestCtx, totalThreshold, t.totalWarning) : undefined;
  if (totalChars >= t.totalHigh) {
    issues.push({
      id: TOTAL_ISSUE_ID,
      severity: 'high',
      category: 'context_bloat',
      title: 'Total instruction context is very large',
      evidence: totalEvidence,
      fingerprintBasis: { title: 'Total instruction context is very large', ...totalBasis },
      ...measurementFingerprint('context-bloat-total:high'),
      summary: `Total is ${fmt(totalChars)} chars, above high threshold (${fmt(t.totalHigh)}).${totalScope(largestCtx)}`,
      filePaths: allPaths,
      locations: allPaths.map((p) => ({ filePath: p })),
      recommendation: totalAdvice,
      confidence: 1.0,
      tags: COST_TAGS,
    });
  } else if (totalChars >= t.totalWarning) {
    issues.push({
      id: TOTAL_ISSUE_ID,
      severity: 'warning',
      category: 'context_bloat',
      title: 'Total instruction context may be too large',
      evidence: totalEvidence,
      fingerprintBasis: { title: 'Total instruction context may be too large', ...totalBasis },
      ...measurementFingerprint('context-bloat-total:warning'),
      summary: `Total is ${fmt(totalChars)} chars, above warning threshold (${fmt(t.totalWarning)}).${totalScope(largestCtx)}`,
      filePaths: allPaths,
      locations: allPaths.map((p) => ({ filePath: p })),
      recommendation: totalAdvice,
      confidence: 1.0,
      tags: COST_TAGS,
    });
  }
  if (totalCause) soleCauses.push({ issue: issues[issues.length - 1]!, file: totalCause, kind: 'total' });

  // Which file is the context? A README that accounts for most of it is not
  // necessarily too big — it is in the wrong place, since a README is written
  // for people and an `@README.md` import carries it on every agent turn. So
  // does an instruction file that is a symlink to it (`AGENTS.md -> README.md`).
  // A README nothing imports or links to costs no turn anything, so it never
  // fires here.
  const readme = alwaysLoaded.find((file) => file.fileType === 'readme');
  if (
    totalTokens > 0 &&
    readme &&
    readme.estimatedTokens >= README_DOMINANCE_MIN_TOKENS &&
    readme.estimatedTokens / totalTokens >= README_DOMINANCE_RATIO
  ) {
    const share = Math.round((readme.estimatedTokens / totalTokens) * 100);
    const linkName = linkedNameOf(model, readme);
    issues.push({
      id: fileIssueId(`${fileIdPath(readme)}:readme-dominates`),
      severity: 'info',
      category: 'context_bloat',
      ...withLegacyEvidence(
        `context-bloat-readme-dominates:${fileIdPath(readme)}`,
        'README dominates scanned instruction context',
        [`README: about ${fmt(readme.estimatedTokens)} of ${fmt(totalTokens)} always-loaded tokens`],
        // The pre-#270 total, so a baseline committed then still matches (see totalBasis).
        [`README: ~${readme.estimatedTokens} of ~${preLoadModelTokens} always-loaded tokens`],
      ),
      summary:
        `README content accounts for about ${share}% of the always-loaded instruction tokens, because ` +
        `${linkName === undefined ? 'an @ import loads it' : `\`${linkName}\` is a link to it`}. ` +
        'That may be appropriate, but AI-specific guidance is usually cheaper in a smaller canonical file.',
      filePaths: [readme.path],
      locations: [{ filePath: readme.path }],
      recommendation:
        linkName === undefined
          ? 'Consider keeping AI rules in AGENTS.md and dropping the `@README.md` import, leaving README as project documentation.'
          : `Consider making \`${linkName}\` a file of its own that holds the AI rules, leaving README as project documentation.`,
      confidence: 0.65,
      tags: COST_TAGS,
    });
  }

  return scoreSharedCauseOnce(issues, soleCauses);
}
