/**
 * Effective context per agent (pcic-k1t3.2) and format migrations (pcic-k1t3.4).
 *
 * {@link buildEffectiveContext} answers "what does each agent actually receive
 * here": per agent, per working directory, the files it loads on every turn,
 * where Codex stops reading, the tokens that costs, and the scanned files the
 * agent will NOT load, each with the loader-table rule that says so.
 *
 * It reads the load model (load-model.ts), which stays on the safe side for the
 * detectors' co-load questions (when unsure, files co-load). This view follows
 * the documented main surface of each agent (loader-table.ts) instead, so it
 * can say a file is not loaded where the load model keeps it for safety: a
 * plain `.md` file in `.cursor/rules` (ignored by Cursor's rules system, read
 * by its Terminal UI) and the legacy Junie guidelines when an AGENTS.md exists.
 *
 * {@link detectEffectiveContext} turns that view into findings, worded as
 * possibilities, and adds the format migrations whose recipes the fix engine
 * applies (`fileMigrations` on the finding). Deterministic and offline.
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { FileMigration, InstructionFile, PromptCiIssue } from './types.js';
import { fileIdPath } from './finding-id.js';
import { AGENT_IDS, AGENT_LABELS, codexCutOff, isLinkedName, textSource } from './load-model.js';
import type { AgentContext, AgentId, LoadModel } from './load-model.js';
import { CODEX_PROJECT_DOC_MAX_BYTES, LOADER_TABLE_REVISION } from './loader-table.js';
import { parseFrontmatter } from './ai-config.js';
import { TOKEN_ESTIMATOR, TOKEN_FACTOR_VERSION, calibrateTokens } from './token-calibration.js';

export type EffectiveFile = {
  /** Repo-relative POSIX path. */
  path: string;
  estimatedTokens: number;
  /** Codex only: roughly the line its byte limit falls on; the rest of the file is not read. */
  cutOffNearLine?: number;
};

export type IgnoredInstructionFile = {
  path: string;
  /** Why the agent does not load it, from the loader table. */
  reason: string;
  /**
   * `documented`: the vendor documentation says so. `likely`: inferred from documented
   * behaviour the documentation does not state outright (Junie's lookup order).
   */
  certainty: 'documented' | 'likely';
};

export type EffectiveWorkingDirectory = {
  /** Repo-relative working directory; '' is the repository root. */
  cwd: string;
  /** Files loaded on every turn, in load order. */
  files: EffectiveFile[];
  /** Files an `@` import pulls in that the scan did not discover (counted in `estimatedTokens`). */
  importedFiles?: string[];
  /** Tokens of skill and command descriptions the agent lists every turn (counted in `estimatedTokens`). */
  listingTokens?: number;
  /** Tokens loaded on every turn in this working directory. */
  estimatedTokens: number;
};

export type EffectiveAgentContext = {
  agent: AgentId;
  label: string;
  /**
   * The largest working directory's `estimatedTokens`: the instruction tokens this
   * agent sends with each request, at most.
   */
  tokensPerTurn: number;
  contexts: EffectiveWorkingDirectory[];
  /** Scanned files of this agent's kind it will not load anywhere. */
  ignored: IgnoredInstructionFile[];
};

export type EffectiveContext = {
  /** The loader-table revision this view was computed with (see LOADER_TABLE_REVISION). */
  loaderTableRevision: string;
  /**
   * #625: the estimator behind every token figure in this view: characters ÷ 4.
   * Optional only because views built before it existed do not carry it.
   */
  tokenEstimator?: typeof TOKEN_ESTIMATOR;
  /**
   * #625: the version of the per-agent factor table each agent's figures in this
   * view are scaled with; `"0"` means no factor has been fitted. Optional like
   * `tokenEstimator`.
   */
  tokenFactorVersion?: string;
  /** True when no agent's own instruction file was scanned: `agents` is then empty. */
  fallback: boolean;
  agents: EffectiveAgentContext[];
};

const rel = (f: InstructionFile) => fileIdPath(f);
const base = (f: InstructionFile) => path.posix.basename(rel(f));

/** A plain `.md` rule under `.cursor/rules/`: Cursor's rules system wants `.mdc`. A README there documents the rules. */
export function isCursorMdRule(f: InstructionFile): boolean {
  const p = rel(f);
  return (
    f.fileType === 'cursor' &&
    /(?:^|\/)\.cursor\/rules\//.test(p) &&
    p.toLowerCase().endsWith('.md') &&
    path.posix.basename(p).toLowerCase() !== 'readme.md'
  );
}

/** The legacy Junie guidelines: `.junie/guidelines.md` or a file under `.junie/guidelines/`. */
function isJunieGuidelines(f: InstructionFile): boolean {
  const p = rel(f);
  return f.fileType === 'junie' && (p === '.junie/guidelines.md' || p.startsWith('.junie/guidelines/'));
}

function isRootAgentsMd(f: InstructionFile): boolean {
  return f.fileType === 'agents' && rel(f) === 'AGENTS.md';
}

function isClaudeMemoryFile(f: InstructionFile): boolean {
  const b = base(f);
  return f.fileType === 'claude' && (b === 'CLAUDE.md' || b === 'CLAUDE.local.md');
}

/** True when Junie reads a guidelines file instead of the legacy guidelines (.junie/AGENTS.md or the root AGENTS.md). */
function junieHasAgentsFile(model: LoadModel): boolean {
  return model.files.some((f) => (f.fileType === 'junie' && rel(f) === '.junie/AGENTS.md') || isRootAgentsMd(f));
}

/** Files the agent's documented main surface does not load although the load model keeps them (see the header). */
type Dropped = { reason: string; certainty: IgnoredInstructionFile['certainty'] };

function surfaceDropped(agent: AgentId, model: LoadModel): Map<InstructionFile, Dropped> {
  const out = new Map<InstructionFile, Dropped>();
  if (agent === 'cursor') {
    for (const f of model.files) {
      if (isCursorMdRule(f)) {
        out.set(f, {
          reason: 'Cursor loads project rules only from .mdc files; a plain .md file in .cursor/rules is ignored by its rules system (its Terminal UI does read it).',
          certainty: 'documented',
        });
      }
    }
  }
  if (agent === 'junie' && junieHasAgentsFile(model)) {
    for (const f of model.files) {
      if (isJunieGuidelines(f)) {
        out.set(f, {
          reason: 'Junie looks for .junie/AGENTS.md, then the root AGENTS.md, and reads the legacy guidelines as the last step of that lookup.',
          certainty: 'likely',
        });
      }
    }
  }
  return out;
}

/**
 * Scanned files of an agent's own kind that it never loads in any working
 * directory, with the reason. Only files the agent could be expected to read
 * are listed (its own files, and AGENTS.md for an agent that may read it).
 */
function ignoredFiles(agent: AgentId, model: LoadModel, contexts: AgentContext[], dropped: Map<InstructionFile, Dropped>): IgnoredInstructionFile[] {
  const loaded = new Set<InstructionFile>();
  for (const s of model.sessions) if (s.agent === agent) for (const f of s.files) loaded.add(f);
  const out: IgnoredInstructionFile[] = [];
  for (const [f, { reason, certainty }] of dropped) out.push({ path: rel(f), reason, certainty });
  if (agent === 'claude-code') {
    for (const f of model.files) {
      if (f.fileType === 'agents' && base(f) === 'AGENTS.md' && !loaded.has(f)) {
        out.push({
          path: rel(f),
          reason: 'Claude Code reads AGENTS.md only when there is no CLAUDE.md in the working directory or above it, and no CLAUDE.md imports this one.',
          certainty: 'documented',
        });
      }
    }
  }
  if (agent === 'codex') {
    for (const ctx of contexts) {
      for (const f of ctx.chain ?? []) {
        if (!loaded.has(f) && !out.some((o) => o.path === rel(f))) {
          out.push({
            path: rel(f),
            reason: `Codex stops adding AGENTS.md files once their combined size reaches project_doc_max_bytes (${CODEX_PROJECT_DOC_MAX_BYTES} bytes by default).`,
            certainty: 'documented',
          });
        }
      }
    }
    for (const f of model.files) {
      if (f.fileType === 'agents' && base(f) === 'AGENTS.md' && !loaded.has(f) && !out.some((o) => o.path === rel(f))) {
        const dir = path.posix.dirname(rel(f));
        const override = model.files.some((o) => o.fileType === 'agents' && base(o) === 'AGENTS.override.md' && path.posix.dirname(rel(o)) === dir);
        if (override) out.push({ path: rel(f), reason: 'Codex reads AGENTS.override.md in place of the AGENTS.md beside it.', certainty: 'documented' });
      }
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** What each agent receives, per working directory. */
export function buildEffectiveContext(model: LoadModel): EffectiveContext {
  const estimator = { tokenEstimator: TOKEN_ESTIMATOR, tokenFactorVersion: TOKEN_FACTOR_VERSION };
  if (model.fallback) return { loaderTableRevision: LOADER_TABLE_REVISION, ...estimator, fallback: true, agents: [] };
  const agents: EffectiveAgentContext[] = [];
  for (const agent of AGENT_IDS.filter((a) => model.agents.includes(a))) {
    const contexts = model.contexts.filter((c) => c.agent === agent);
    const dropped = surfaceDropped(agent, model);
    // #625: every figure here is this agent's, so each carries its factor.
    const scaled = (tokens: number) => calibrateTokens(tokens, agent);
    const views: EffectiveWorkingDirectory[] = contexts.map((ctx) => {
      const cut = ctx.agent === 'codex' && ctx.chain ? codexCutOff(ctx.chain) : undefined;
      const kept = ctx.files.filter((f) => !dropped.has(f));
      const droppedTokens = ctx.files.filter((f) => dropped.has(f)).reduce((sum, f) => sum + f.estimatedTokens, 0);
      return {
        cwd: ctx.cwd,
        files: kept.map((f) =>
          cut && cut.file === f
            ? {
                path: rel(f),
                // Only the part Codex reads, as the context's own total counts it.
                estimatedTokens: scaled(Math.round(Math.floor((f.charCount * cut.bytesRead) / Math.max(Buffer.byteLength(f.content, 'utf8'), 1)) / 4)),
                cutOffNearLine: cut.line,
              }
            : { path: rel(f), estimatedTokens: scaled(f.estimatedTokens) },
        ),
        ...(ctx.external && ctx.external.length > 0 ? { importedFiles: ctx.external.map(rel) } : {}),
        ...(ctx.listingChars ? { listingTokens: scaled(Math.round(ctx.listingChars / 4)) } : {}),
        estimatedTokens: scaled(Math.max(0, ctx.tokens - droppedTokens)),
      };
    });
    agents.push({
      agent,
      label: AGENT_LABELS[agent],
      tokensPerTurn: views.reduce((max, v) => Math.max(max, v.estimatedTokens), 0),
      contexts: views,
      ignored: ignoredFiles(agent, model, contexts, dropped),
    });
  }
  return { loaderTableRevision: LOADER_TABLE_REVISION, ...estimator, fallback: false, agents };
}

// ── Findings ────────────────────────────────────────────────────────────────

/** Tag on every finding this module emits; migrations add {@link MIGRATION_TAG}. */
export const LOADER_TAG = 'loader';
/** Tag on a format-migration finding: its recipe moves or removes a file (see `fileMigrations`). */
export const MIGRATION_TAG = 'format-migration';
/** Where a migrated `.cursorrules` goes. */
export const CURSORRULES_MIGRATION_TARGET = '.cursor/rules/project-rules.mdc';

function issueId(kind: string, key: string): string {
  return `${kind}-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 12)}`;
}

const tags = (migration: boolean) => [LOADER_TAG, ...(migration ? [MIGRATION_TAG] : []), `loader-table:${LOADER_TABLE_REVISION}`];

function claudeAgentsNotRead(model: LoadModel, ctx: EffectiveContext): PromptCiIssue[] {
  const claude = ctx.agents.find((a) => a.agent === 'claude-code');
  if (!claude) return [];
  const out: PromptCiIssue[] = [];
  const memoryFiles = model.files.filter(isClaudeMemoryFile);
  // #394: a symlinked CLAUDE.md (`CLAUDE.md -> AGENTS.md`, a link or its folded stub on a checkout
  // without link support) is a memory file too. It carries its real file's text, which is what
  // Claude Code loads.
  const linkedMemory = (model.aliases ?? []).filter(isClaudeMemoryFile);
  const memory = [...memoryFiles, ...linkedMemory].map(rel).sort();
  // A CLAUDE.md that names AGENTS.md at all (a pointer, "see AGENTS.md") shows the
  // split is known: Claude Code can open it when told to, so the finding stays silent.
  if (memoryFiles.some((f) => f.content.includes('AGENTS.md'))) return [];
  // A linked one's text is the AGENTS.md it links to, which may name itself ("keep AGENTS.md
  // current"): only a path to the ignored file itself (`ts/AGENTS.md`) points Claude Code at it,
  // written from the repository root or from the linked file's own directory, never a bare
  // `AGENTS.md`, and as a whole path (`other-ts/AGENTS.md` is another file).
  const namesPath = (text: string, p: string) =>
    p.includes('/') &&
    // Preceded by the start, a space or opening punctuation, or a `./` that starts a path.
    new RegExp('(?<=^|[\\s`\'"(\\[<:]|(?<![\\w.])\\./)' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])').test(text);
  const namedByLink = (ignoredPath: string) =>
    linkedMemory.some((f) => {
      const fromTarget = path.posix.relative(path.posix.dirname(textSource(f)), ignoredPath);
      return namesPath(f.content, ignoredPath) || namesPath(f.content, fromTarget);
    });
  for (const ignored of claude.ignored) {
    if (!ignored.path.endsWith('AGENTS.md')) continue;
    if (namedByLink(ignored.path)) continue;
    const file = model.files.find((f) => rel(f) === ignored.path)!;
    out.push({
      id: issueId('loader-claude-agents-md-not-read', ignored.path),
      severity: 'info',
      category: 'structure',
      title: 'Claude Code may not read this AGENTS.md',
      summary:
        `Claude Code reads AGENTS.md only when there is no CLAUDE.md in the working directory or above it, unless a CLAUDE.md imports it. ` +
        `${ignored.path} sits beside or below ${memory.join(', ')}, and nothing Claude Code loads imports it, so with the default setting ` +
        `its guidance likely never reaches Claude Code.`,
      filePaths: [file.path],
      locations: [{ filePath: file.path }],
      evidence: [`${ignored.path} is not loaded by Claude Code; Claude memory files: ${memory.join(', ')}`],
      recommendation:
        `If Claude Code should follow ${ignored.path}, import it from the CLAUDE.md beside or above it (an \`@\` import of its path), ` +
        'or point to it from CLAUDE.md. If the split is deliberate, suppress this with a reason.',
      confidence: 0.6,
      tags: tags(false),
    });
  }
  return out;
}

/** Frontmatter a rule file migrated to `.mdc` gets when it has none: applied on every request, as a `.md` rule is in the Terminal UI. */
function mdcFrontmatter(description: string): string {
  // A file name can hold `: `, `#` or a line break: quote anything but plain words (a JSON string is a YAML scalar).
  const value = /^[\w .()-]+$/.test(description) ? description : JSON.stringify(description);
  return `---\ndescription: ${value}\nalwaysApply: true\n---\n\n`;
}

function cursorMdRules(model: LoadModel): PromptCiIssue[] {
  if (!model.agents.includes('cursor')) return [];
  const taken = new Set(model.files.map(rel));
  const out: PromptCiIssue[] = [];
  for (const f of model.files.filter(isCursorMdRule).sort((a, b) => (rel(a) < rel(b) ? -1 : 1))) {
    const from = rel(f);
    const to = from.replace(/\.md$/i, '.mdc');
    const free = !taken.has(to) && !isLinkedName(f);
    const prepend = parseFrontmatter(f.content).present ? '' : mdcFrontmatter(`Migrated from ${path.posix.basename(from)}`);
    const migrations: FileMigration[] = free ? [{ op: 'move', from, to, ...(prepend ? { prepend } : {}) }] : [];
    out.push({
      id: issueId('loader-cursor-md-rule-ignored', from),
      severity: 'warning',
      category: 'ai_config',
      title: 'Cursor may ignore this rule: .cursor/rules expects .mdc files',
      summary:
        `Cursor's rules documentation says project rules must use the .mdc extension and that a plain .md file in .cursor/rules is ignored ` +
        `by the rules system (the Terminal UI does read .md rules). ${from} is likely not applied in Cursor's agent.`,
      filePaths: [f.path],
      locations: [{ filePath: f.path }],
      evidence: [`${from} has the .md extension`],
      recommendation:
        `Rename ${from} to ${to}` + (prepend ? ' and give it frontmatter (alwaysApply: true keeps it applied on every request)' : '') + '. ' +
        "If the rule is meant only for Cursor's Terminal UI, which reads .md rules, keep it and suppress this with a reason " +
        '(`promptci fix --issue <id>` makes the rename).',
      // Opt-in: the rename makes Cursor's agent start applying a rule it skipped, on every request.
      autoApplySafe: false,
      ...(free ? { fileMigrations: migrations } : {}),
      confidence: 0.6,
      tags: tags(true),
    });
  }
  return out;
}

function cursorrulesMigration(model: LoadModel): PromptCiIssue[] {
  const legacy = model.files.find((f) => f.fileType === 'cursor' && rel(f) === '.cursorrules');
  if (!legacy) return [];
  const taken = model.files.some((f) => rel(f) === CURSORRULES_MIGRATION_TARGET);
  const free = !taken && !isLinkedName(legacy) && legacy.content.trim() !== '';
  // A .cursorrules that already starts with frontmatter keeps it; a second block would break the rule.
  const prepend = parseFrontmatter(legacy.content).present ? undefined : mdcFrontmatter('Project rules (migrated from .cursorrules)');
  return [
    {
      id: issueId('migrate-cursorrules-to-mdc', '.cursorrules'),
      severity: 'info',
      category: 'ai_config',
      title: 'Consider moving .cursorrules to .cursor/rules',
      summary:
        "Cursor's current rules documentation describes project rules as .mdc files under .cursor/rules and no longer mentions the " +
        'root .cursorrules file. Moving it keeps the rules in the format the documentation describes; the text is unchanged.',
      filePaths: [legacy.path],
      locations: [{ filePath: legacy.path }],
      evidence: ['.cursorrules is present'],
      recommendation:
        `Move .cursorrules to ${CURSORRULES_MIGRATION_TARGET}` +
        (prepend ? ' with alwaysApply: true frontmatter, so it still applies to every request.' : ', keeping its frontmatter.') +
        ' Check first that no other tool the team uses still reads .cursorrules (`promptci fix --issue <id>` makes the move).',
      // Opt-in: the loader table does not claim Cursor ignores .cursorrules, and other tools may read it.
      autoApplySafe: false,
      ...(free
        ? { fileMigrations: [{ op: 'move', from: '.cursorrules', to: CURSORRULES_MIGRATION_TARGET, ...(prepend ? { prepend } : {}) }] }
        : {}),
      confidence: 0.6,
      tags: tags(true),
    },
  ];
}

function junieGuidelines(model: LoadModel, ctx: EffectiveContext): PromptCiIssue[] {
  if (!model.agents.includes('junie')) return [];
  const guidelines = model.files.filter(isJunieGuidelines).sort((a, b) => (rel(a) < rel(b) ? -1 : 1));
  if (guidelines.length === 0) return [];
  const junie = ctx.agents.find((a) => a.agent === 'junie');
  const ignored = new Set((junie?.ignored ?? []).map((i) => i.path));
  const out: PromptCiIssue[] = [];
  const shadowed = guidelines.filter((f) => ignored.has(rel(f)));
  if (shadowed.length > 0) {
    const by = model.files.some((f) => f.fileType === 'junie' && rel(f) === '.junie/AGENTS.md') ? '.junie/AGENTS.md' : 'AGENTS.md';
    out.push({
      id: issueId('loader-junie-guidelines-not-read', shadowed.map(rel).join('\n')),
      severity: 'info',
      category: 'structure',
      title: 'Junie may not read its legacy guidelines here',
      summary:
        `Junie looks for .junie/AGENTS.md, then the root AGENTS.md, and reads its legacy guidelines as the last step of that lookup. ` +
        `${by} exists, so ${shadowed.map(rel).join(', ')} may not reach Junie.`,
      filePaths: shadowed.map((f) => f.path),
      locations: shadowed.map((f) => ({ filePath: f.path })),
      evidence: [`${by} takes precedence over ${shadowed.map(rel).join(', ')}`],
      recommendation: `Move what Junie still needs from ${shadowed.map(rel).join(', ')} into ${by}, then delete the legacy file.`,
      confidence: 0.7,
      tags: tags(false),
    });
    return out;
  }
  // Junie reads the legacy file: offer the move to its current name when it is one file.
  const single = guidelines.length === 1 && rel(guidelines[0]!) === '.junie/guidelines.md' ? guidelines[0]! : undefined;
  if (single) {
    const free = !isLinkedName(single);
    out.push({
      id: issueId('migrate-junie-guidelines-to-agents', rel(single)),
      severity: 'info',
      category: 'ai_config',
      title: 'Consider moving .junie/guidelines.md to .junie/AGENTS.md',
      summary:
        "Junie's documentation calls .junie/guidelines.md its legacy format (still supported) and reads .junie/AGENTS.md first. " +
        'Renaming keeps the same text for Junie only, in the current format.',
      filePaths: [single.path],
      locations: [{ filePath: single.path }],
      evidence: ['.junie/guidelines.md is present and no AGENTS.md is read in its place'],
      recommendation: 'Rename .junie/guidelines.md to .junie/AGENTS.md.',
      autoApplySafe: free,
      ...(free ? { fileMigrations: [{ op: 'move', from: '.junie/guidelines.md', to: '.junie/AGENTS.md' }] } : {}),
      confidence: 0.6,
      tags: tags(true),
    });
  }
  return out;
}

/** Text equal for the mirror check: line endings and trailing whitespace do not count. */
export function sameInstructionText(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trim();
  return norm(a) === norm(b);
}

/**
 * A repository-root CLAUDE.md that is an exact copy of the root AGENTS.md, with no
 * other Claude memory file anywhere: removing it lets Claude Code read AGENTS.md
 * itself (it does when there is no CLAUDE.md), in every working directory, with
 * no import to approve.
 */
function claudeMirrorMigration(model: LoadModel): PromptCiIssue[] {
  const claude = model.files.find((f) => f.fileType === 'claude' && rel(f) === 'CLAUDE.md' && !isLinkedName(f));
  const agents = model.files.find(isRootAgentsMd);
  if (!claude || !agents || isLinkedName(agents)) return [];
  if (!sameInstructionText(claude.content, agents.content)) return [];
  // Any other memory file (nested, .claude/CLAUDE.md, CLAUDE.local.md) keeps Claude Code off AGENTS.md somewhere.
  if (model.files.some((f) => f !== claude && f.fileType === 'claude' && (isClaudeMemoryFile(f) || rel(f) === '.claude/CLAUDE.md'))) return [];
  // Refused when removing it would leave something behind: another file that names
  // CLAUDE.md (a link or an import would break), a third copy of the same text (the
  // mirror group would only shrink), or a heading AGENTS.md repeats (the copy hides it).
  const others = [...model.files, ...model.referenceDocs].filter((f) => f !== claude && f !== agents);
  if ([agents, ...others].some((f) => f.content.includes('CLAUDE.md'))) return [];
  if (others.some((f) => sameInstructionText(f.content, agents.content))) return [];
  const headings = agents.sections.map((sec) => sec.heading?.trim().toLowerCase()).filter((h): h is string => !!h);
  if (new Set(headings).size !== headings.length) return [];
  return [
    {
      id: issueId('migrate-claude-md-mirror', 'CLAUDE.md'),
      severity: 'info',
      category: 'structure',
      title: 'CLAUDE.md repeats AGENTS.md word for word',
      summary:
        'CLAUDE.md is an exact copy of AGENTS.md. Claude Code reads AGENTS.md when there is no CLAUDE.md in the working directory or ' +
        'above it, so removing the copy leaves Claude Code with the same text, read from one file, in every working directory.',
      filePaths: [claude.path, agents.path],
      locations: [{ filePath: claude.path }],
      evidence: ['CLAUDE.md and AGENTS.md have the same text', 'no other CLAUDE.md, .claude/CLAUDE.md or CLAUDE.local.md is scanned'],
      recommendation:
        'Delete CLAUDE.md and keep AGENTS.md as the one copy, once everyone runs a Claude Code version that reads AGENTS.md ' +
        '(`promptci fix --issue <id>` makes the deletion). To keep CLAUDE.md instead, the mirrored-files finding on the same ' +
        'pair offers an import of AGENTS.md. Before deleting, search the repository for other mentions of CLAUDE.md: ' +
        'this check reads only the scanned instruction files, so a script, CI step or doc outside them that names ' +
        'CLAUDE.md would break.',
      // Opt-in (`promptci fix --issue <id>`), like the mirrored-files import: whether every
      // Claude Code in use reads AGENTS.md is not something the scan can check.
      autoApplySafe: false,
      fileMigrations: [{ op: 'delete-copy', path: 'CLAUDE.md', copyOf: 'AGENTS.md' }],
      confidence: 0.7,
      tags: tags(true),
    },
  ];
}

/** Loader findings and format migrations (detector id `effective-context`). */
export function detectEffectiveContext(model: LoadModel): PromptCiIssue[] {
  if (model.fallback) return [];
  const ctx = buildEffectiveContext(model);
  return [
    ...claudeAgentsNotRead(model, ctx),
    ...claudeMirrorMigration(model),
    ...cursorMdRules(model),
    ...cursorrulesMigration(model),
    ...junieGuidelines(model, ctx),
  ];
}
