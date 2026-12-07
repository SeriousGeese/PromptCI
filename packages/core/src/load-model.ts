/**
 * The load model (#270): which instruction files each coding agent holds in its
 * context, so every detector asks the same question the same way instead of
 * treating all scanned files as one agent's rulebook.
 *
 * Per vendor documentation (checked 2026-12):
 *
 *  - Claude Code (https://code.claude.com/docs/en/memory): `CLAUDE.md`,
 *    `.claude/CLAUDE.md` and `CLAUDE.local.md` in the working directory and its
 *    ancestors at launch; one in a subdirectory once Claude touches a file there.
 *    `.claude/rules/*.md` without `paths:` at launch, with `paths:` only for
 *    matching files. `@path` imports up to four hops. `AGENTS.md` only when there
 *    is no CLAUDE.md in the working directory or above it, or when imported.
 *    Command bodies load on invocation, output styles when selected.
 *  - Codex (AGENTS.md guide): from the project root down to the working
 *    directory, `AGENTS.override.md` else `AGENTS.md`, at most one file per
 *    directory, concatenated root first; it stops adding files once the combined
 *    size reaches `project_doc_max_bytes` (32 KiB by default).
 *  - Copilot cloud agent (docs.github.com, "Adding repository custom
 *    instructions"): `.github/copilot-instructions.md`, the matching path-specific
 *    `.instructions.md` files, and agent instructions: the nearest `AGENTS.md`,
 *    or "alternatively" a single root `CLAUDE.md` or `GEMINI.md`. PromptCI reads
 *    "alternatively" as a fallback, in that order, when there is no AGENTS.md.
 *  - Gemini CLI (geminicli.com, GEMINI.md and memport docs): `GEMINI.md` in the
 *    working directory and its ancestors, one in a subdirectory when a tool
 *    touches it, `@file` imports up to five levels. AGENTS.md only when
 *    configured, which a scan cannot see, so not by default.
 *  - Cursor, Windsurf / Devin Local, Cline, Kiro, Roo Code, Amazon Q, Junie and
 *    the persona-file agents: their own rule files (activation per
 *    rule-activation.ts) plus the AGENTS.md chain. Whether each reads AGENTS.md
 *    could not all be confirmed, so it is assumed: for a co-load question that
 *    errs toward "loaded together", the safe side. Windsurf and Roo Code also
 *    read a root `AGENT.md`; Junie reads `.junie/AGENTS.md` instead of the root one.
 *
 * A context is one agent in one working directory: two sibling packages'
 * CLAUDE.md files are never in one launch context, and Codex never reads two
 * AGENTS.md of sibling directories. The always-loaded figure a repository is
 * judged by is the LARGEST context, with the agent named.
 *
 * Co-load questions (could one agent see both texts at once?) use sessions: the
 * files an agent may hold together in one session, which adds scoped rules and
 * subdirectory memory files it loads lazily. When unsure, files co-load.
 *
 * With no agent's own file in the scan (a README-only repository), the model
 * falls back to one generic context of every file a tool would load, the
 * pre-#270 behaviour, so such a repository's results do not move.
 *
 * Deterministic and offline: it reads only the scanned files' paths and text.
 */

import * as path from 'node:path';
import type { InstructionFile, PromptCiIssue } from './types.js';
import { isOnDemandFileType } from './types.js';
import { fileIdPath } from './finding-id.js';
import { isClaudeRuleFile, neverLoadedTogether, ruleActivation } from './rule-activation.js';
import { inlineImports, splitReferenceDocs } from './reference-docs.js';

export type AgentId =
  | 'claude-code'
  | 'codex'
  | 'copilot'
  | 'gemini-cli'
  | 'cursor'
  | 'windsurf'
  | 'cline'
  | 'kiro'
  | 'roo'
  | 'amazonq'
  | 'junie'
  | 'persona';

/** Agents in report order. */
export const AGENT_IDS: readonly AgentId[] = [
  'claude-code', 'codex', 'copilot', 'gemini-cli', 'cursor', 'windsurf', 'cline', 'kiro', 'roo', 'amazonq', 'junie', 'persona',
];

export const AGENT_LABELS: Readonly<Record<AgentId, string>> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  copilot: 'Copilot cloud agent',
  'gemini-cli': 'Gemini CLI',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  cline: 'Cline',
  kiro: 'Kiro',
  roo: 'Roo Code',
  amazonq: 'Amazon Q Developer',
  junie: 'Junie',
  persona: 'persona-file agents',
};

/** Codex's default `project_doc_max_bytes`: the combined AGENTS.md chain it reads. */
export const CODEX_PROJECT_DOC_MAX_BYTES = 32 * 1024;
/** Import depth Claude Code expands (CLAUDE.md -> a -> b -> c -> d). */
const CLAUDE_IMPORT_HOPS = 4;
/** Import depth Gemini CLI expands by default. */
const GEMINI_IMPORT_HOPS = 5;

/** One agent's context in a session started in `cwd`. */
export type AgentContext = {
  /** Undefined only for the generic fallback context (no agent's own file was scanned). */
  agent?: AgentId;
  /** Working directory, repo-relative POSIX; '' is the repository root. */
  cwd: string;
  /** Files in context on every turn, in load order (a file Codex cuts off part-way is included). */
  files: InstructionFile[];
  /** Characters actually loaded: Codex stops at its byte limit. */
  chars: number;
  /** Tokens actually loaded (chars / 4, the scanner's estimator). */
  tokens: number;
  /** Codex only: the chain's whole size in UTF-8 bytes, before its limit. */
  chainBytes?: number;
  /** Codex only: every file of the chain, root first, including any past its limit. */
  chain?: InstructionFile[];
};

/** Files one agent may hold together in one session. */
export type AgentSession = {
  agent?: AgentId;
  files: ReadonlySet<InstructionFile>;
};

export type LoadModel = {
  /** Agents with their own instruction file in the scan, in report order. Empty means the fallback. */
  agents: AgentId[];
  /** Every (agent, working directory) context. */
  contexts: AgentContext[];
  /** Co-load sets. */
  sessions: AgentSession[];
  /** True when no agent's own file was scanned and one generic context stands in. */
  fallback: boolean;
  /** Every scanned file the model was built from. */
  files: readonly InstructionFile[];
  /**
   * README, CONTRIBUTING and the other human-facing docs nothing imports
   * (pcic-5rop.110). No agent loads them on its own, but agents routinely open
   * them, and pcic-5rop.110 kept them in the detectors' view: a coverage question
   * counts them for every agent (see coverageGroups).
   */
  referenceDocs: readonly InstructionFile[];
};

/** Directories that hold one tool's files and belong to the directory above them. */
const TOOL_DIRS: ReadonlySet<string> = new Set([
  '.claude', '.github', '.cursor', '.windsurf', '.devin', '.kiro', '.roo', '.amazonq', '.junie', '.clinerules', '.gemini', '.codex',
]);

/** The directory whose sessions a file belongs to: its own, with a tool directory stripped. */
function ownerDir(rel: string): string {
  const dirs = rel.split('/').slice(0, -1);
  const tool = dirs.findIndex((d) => TOOL_DIRS.has(d));
  return (tool === -1 ? dirs : dirs.slice(0, tool)).join('/');
}

/** The deepest directory every path is under ('' when they share none). */
function commonDir(paths: readonly string[]): string {
  let common = paths[0]!.split('/').slice(0, -1);
  for (const p of paths.slice(1)) {
    const dirs = p.split('/').slice(0, -1);
    let i = 0;
    while (i < common.length && i < dirs.length && common[i] === dirs[i]) i++;
    common = common.slice(0, i);
  }
  return common.join('/');
}

/** True when `dir` is `cwd` or one of its ancestors. */
function inChain(dir: string, cwd: string): boolean {
  return dir === '' || dir === cwd || cwd.startsWith(dir + '/');
}

function depth(dir: string): number {
  return dir === '' ? 0 : dir.split('/').length;
}

function compareRel(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

type Entry = { entry: InstructionFile; real: InstructionFile; rel: string; base: string; dir: string };

const AGENTS_CHAIN_TOOLS: ReadonlySet<AgentId> = new Set<AgentId>(['cursor', 'windsurf', 'cline', 'kiro', 'roo', 'amazonq', 'junie', 'persona']);
const OWN_TYPE: Partial<Record<AgentId, InstructionFile['fileType']>> = {
  cursor: 'cursor', windsurf: 'windsurf', cline: 'cline', kiro: 'kiro', roo: 'roo', amazonq: 'amazonq', junie: 'junie', persona: 'persona',
};

function isClaudeMemory(e: Entry): boolean {
  return e.entry.fileType === 'claude' && !isClaudeRuleFile(e.entry) && (e.base === 'CLAUDE.md' || e.base === 'CLAUDE.local.md');
}

function isAgentsMd(e: Entry): boolean {
  return e.entry.fileType === 'agents' && e.base === 'AGENTS.md';
}

function isAgentsOverride(e: Entry): boolean {
  return e.entry.fileType === 'agents' && e.base === 'AGENTS.override.md';
}

/**
 * Build the load model. `files` are the scanned (real) files; `aliases` are
 * symlinked names of them (`CLAUDE.md -> AGENTS.md`), which put the real file in
 * the alias's agent's context.
 */
export function buildLoadModel(files: readonly InstructionFile[], aliases: readonly InstructionFile[] = []): LoadModel {
  const byRel = new Map<string, InstructionFile>();
  for (const f of files) byRel.set(fileIdPath(f), f);
  // Files built by hand without `relativePath` carry absolute paths: their common
  // directory stands in for the repository root.
  const all = [...files, ...aliases];
  const rootPrefix = all.length > 0 && all.every((f) => f.relativePath === undefined) ? commonDir(all.map((f) => fileIdPath(f))) : '';
  const entries: Entry[] = [];
  // Resolves an import target to a scanned file, through an alias name too.
  const aliasTargets = new Map<string, InstructionFile>();
  for (const entry of all) {
    const real = entry.aliasOf !== undefined ? byRel.get(entry.aliasOf) : entry;
    if (!real) continue;
    const full = fileIdPath(entry);
    aliasTargets.set(full, real);
    const rel = rootPrefix !== '' && full.startsWith(rootPrefix + '/') ? full.slice(rootPrefix.length + 1) : full;
    entries.push({ entry, real, rel, base: path.posix.basename(rel), dir: ownerDir(rel) });
  }

  const expandImports = (seed: InstructionFile[], hops: number): InstructionFile[] => {
    const out: InstructionFile[] = [];
    const seen = new Set<InstructionFile>(seed);
    let frontier = seed;
    for (let hop = 1; hop <= hops && frontier.length > 0; hop++) {
      const next: InstructionFile[] = [];
      for (const file of frontier) {
        for (const target of inlineImports(fileIdPath(file), file.content)) {
          const t = aliasTargets.get(target);
          if (!t || seen.has(t)) continue;
          seen.add(t);
          out.push(t);
          next.push(t);
        }
      }
      frontier = next;
    }
    return out;
  };

  const always = (e: Entry) => ruleActivation(e.entry) === 'always';
  const contexts: AgentContext[] = [];
  const sessions: AgentSession[] = [];
  const agents: AgentId[] = [];

  const makeContext = (agent: AgentId | undefined, cwd: string, list: InstructionFile[]): AgentContext => {
    const unique: InstructionFile[] = [];
    for (const f of list) if (!unique.includes(f)) unique.push(f);
    const chars = unique.reduce((sum, f) => sum + f.charCount, 0);
    return { ...(agent ? { agent } : {}), cwd, files: unique, chars, tokens: unique.reduce((sum, f) => sum + f.estimatedTokens, 0) };
  };
  const cwdsOf = (dirs: Iterable<string>): string[] => [...new Set(['', ...dirs])].sort((a, b) => depth(a) - depth(b) || compareRel(a, b));
  const chainOrder = (list: Entry[]) => [...list].sort((a, b) => depth(a.dir) - depth(b.dir) || compareRel(a.rel, b.rel));

  // ── Claude Code ──
  const claudeMemory = entries.filter(isClaudeMemory);
  const claudeRules = entries.filter((e) => e.entry.fileType === 'claude' && isClaudeRuleFile(e.entry));
  // Claude Code reads AGENTS.md by default when there is no CLAUDE.md, and expands
  // its imports, so a repository with only AGENTS.md is in Claude Code's context too.
  if (claudeMemory.length > 0 || claudeRules.length > 0 || entries.some(isAgentsMd)) {
    agents.push('claude-code');
    const sessionFiles = new Set<InstructionFile>();
    for (const cwd of cwdsOf([...claudeMemory, ...entries.filter(isAgentsMd)].map((e) => e.dir))) {
      let memory = chainOrder(claudeMemory.filter((e) => inChain(e.dir, cwd)));
      if (memory.length === 0) memory = chainOrder(entries.filter((e) => isAgentsMd(e) && inChain(e.dir, cwd)));
      const rules = chainOrder(claudeRules.filter((e) => inChain(e.dir, cwd) && always(e)));
      const seed = [...memory, ...rules].map((e) => e.real);
      const ctx = makeContext('claude-code', cwd, [...seed, ...expandImports(seed, CLAUDE_IMPORT_HOPS)]);
      contexts.push(ctx);
      for (const f of ctx.files) sessionFiles.add(f);
    }
    const scoped = claudeRules.filter((e) => !always(e)).map((e) => e.real);
    for (const f of [...scoped, ...expandImports(scoped, CLAUDE_IMPORT_HOPS)]) sessionFiles.add(f);
    sessions.push({ agent: 'claude-code', files: sessionFiles });
  }

  // ── Codex ──
  const codexFiles = entries.filter((e) => isAgentsMd(e) || isAgentsOverride(e));
  if (codexFiles.length > 0) {
    agents.push('codex');
    for (const cwd of cwdsOf(codexFiles.map((e) => e.dir))) {
      const byDir = new Map<string, Entry>();
      for (const e of chainOrder(codexFiles.filter((x) => inChain(x.dir, cwd)))) {
        const held = byDir.get(e.dir);
        if (!held || (isAgentsOverride(e) && !isAgentsOverride(held))) byDir.set(e.dir, e);
      }
      const chain = [...byDir.values()].sort((a, b) => depth(a.dir) - depth(b.dir)).map((e) => e.real);
      let remaining = CODEX_PROJECT_DOC_MAX_BYTES;
      let chainBytes = 0;
      const loaded: InstructionFile[] = [];
      let chars = 0;
      for (const f of chain) {
        const bytes = Buffer.byteLength(f.content, 'utf8');
        chainBytes += bytes;
        if (remaining <= 0) continue;
        loaded.push(f);
        chars += bytes <= remaining ? f.charCount : Math.floor((f.charCount * remaining) / Math.max(bytes, 1));
        remaining -= bytes;
      }
      contexts.push({ agent: 'codex', cwd, files: loaded, chars, tokens: Math.round(chars / 4), chainBytes, chain });
      sessions.push({ agent: 'codex', files: new Set(loaded) });
    }
  }

  // ── Copilot cloud agent ──
  const copilotFiles = entries.filter((e) => e.entry.fileType === 'copilot');
  if (copilotFiles.length > 0) {
    agents.push('copilot');
    const agentsMd = entries.filter(isAgentsMd);
    const rootClaude = entries.find((e) => e.rel === 'CLAUDE.md' && e.entry.fileType === 'claude');
    const rootGemini = entries.find((e) => e.rel === 'GEMINI.md' && e.entry.fileType === 'gemini');
    const own = chainOrder(copilotFiles.filter(always)).map((e) => e.real);
    const scoped = chainOrder(copilotFiles.filter((e) => !always(e))).map((e) => e.real);
    for (const cwd of cwdsOf(agentsMd.map((e) => e.dir))) {
      const nearest = chainOrder(agentsMd.filter((e) => inChain(e.dir, cwd))).pop();
      const agentFile = nearest ?? rootClaude ?? rootGemini;
      const ctx = makeContext('copilot', cwd, [...own, ...(agentFile ? [agentFile.real] : [])]);
      contexts.push(ctx);
      sessions.push({ agent: 'copilot', files: new Set([...ctx.files, ...scoped]) });
    }
  }

  // ── Gemini CLI ──
  const geminiFiles = entries.filter((e) => e.entry.fileType === 'gemini' && e.base === 'GEMINI.md');
  if (geminiFiles.length > 0) {
    agents.push('gemini-cli');
    const sessionFiles = new Set<InstructionFile>();
    for (const cwd of cwdsOf(geminiFiles.map((e) => e.dir))) {
      const seed = chainOrder(geminiFiles.filter((e) => inChain(e.dir, cwd))).map((e) => e.real);
      const ctx = makeContext('gemini-cli', cwd, [...seed, ...expandImports(seed, GEMINI_IMPORT_HOPS)]);
      contexts.push(ctx);
      for (const f of ctx.files) sessionFiles.add(f);
    }
    sessions.push({ agent: 'gemini-cli', files: sessionFiles });
  }

  // ── Tools that read their own rule files plus AGENTS.md ──
  for (const agent of AGENT_IDS.filter((a) => AGENTS_CHAIN_TOOLS.has(a))) {
    const type = OWN_TYPE[agent]!;
    // Windsurf / Devin Local and Roo Code read a root AGENT.md as always-on rules.
    const readsAgentMd = agent === 'windsurf' || agent === 'roo';
    const own = entries.filter((e) => e.entry.fileType === type || (readsAgentMd && e.rel === 'AGENT.md' && e.entry.fileType === 'agents'));
    if (own.length === 0) continue;
    agents.push(agent);
    const ownAlways = chainOrder(own.filter(always)).map((e) => e.real);
    const ownScoped = chainOrder(own.filter((e) => !always(e))).map((e) => e.real);
    // Junie reads `.junie/AGENTS.md` in place of the root AGENTS.md.
    const readsAgentsChain = !(agent === 'junie' && own.some((e) => e.base === 'AGENTS.md'));
    const agentsMd = readsAgentsChain ? entries.filter(isAgentsMd) : [];
    const sessionFiles = new Set<InstructionFile>(ownScoped);
    for (const cwd of cwdsOf(agentsMd.map((e) => e.dir))) {
      const chain = chainOrder(agentsMd.filter((e) => inChain(e.dir, cwd))).map((e) => e.real);
      const ctx = makeContext(agent, cwd, [...ownAlways, ...chain]);
      contexts.push(ctx);
      for (const f of ctx.files) sessionFiles.add(f);
    }
    sessions.push({ agent, files: sessionFiles });
  }

  const referenceDocs = splitReferenceDocs([...files], [...aliases]).reference;
  if (agents.length > 0) return { agents, contexts, sessions, fallback: false, files, referenceDocs };

  // ── Fallback: no agent's own file. Every file a tool would load on its own,
  // minus on-demand files and reference docs nothing imports (pcic-5rop.110). ──
  const unloaded = new Set(referenceDocs);
  const candidates = files.filter((f) => !isOnDemandFileType(f.fileType) && !unloaded.has(f) && f.fileType !== 'docs');
  const ctx = makeContext(undefined, '', candidates.filter((f) => ruleActivation(f) === 'always'));
  return { agents: [], contexts: [ctx], sessions: [{ files: new Set(candidates) }], fallback: true, files, referenceDocs };
}

/** The context with the most characters loaded (ties: report order of agents, then shallower cwd). */
export function largestContext(model: LoadModel): AgentContext | undefined {
  let best: AgentContext | undefined;
  for (const ctx of model.contexts) if (!best || ctx.chars > best.chars) best = ctx;
  return best;
}

/** Every file some agent holds on every turn of some session. */
export function alwaysLoadedFiles(model: LoadModel): Set<InstructionFile> {
  const out = new Set<InstructionFile>();
  for (const ctx of model.contexts) for (const f of ctx.files) out.add(f);
  return out;
}

/** Every file some agent loads on its own at some point: always-loaded, scoped or lazily loaded. */
export function agentLoadedFiles(model: LoadModel): Set<InstructionFile> {
  const out = new Set<InstructionFile>();
  for (const s of model.sessions) for (const f of s.files) out.add(f);
  return out;
}

/**
 * True when one agent may hold both files in one session and their scopes are
 * not provably apart. A file is always co-loaded with itself. A file no agent
 * loads on its own (a command, a prompt, an un-imported document) co-loads with
 * nothing else.
 */
export function coLoaded(model: LoadModel, a: InstructionFile, b: InstructionFile): boolean {
  if (a === b) return true;
  if (neverLoadedTogether(a, b)) return false;
  return model.sessions.some((s) => s.files.has(a) && s.files.has(b));
}

/** The agents whose sessions hold `file`, in report order. */
export function agentsReading(model: LoadModel, file: InstructionFile): AgentId[] {
  const out: AgentId[] = [];
  for (const s of model.sessions) if (s.agent && s.files.has(file) && !out.includes(s.agent)) out.push(s.agent);
  return AGENT_IDS.filter((a) => out.includes(a));
}

/** One coverage question's answer set: the files these agents read in a session at the repository root. */
export type CoverageGroup = {
  /** Empty for the fallback group. */
  agents: AgentId[];
  files: InstructionFile[];
};

/**
 * The file sets a coverage question ("does the agent's instruction text mention
 * X?") is asked of: per agent, what it reads in a session at the repository root
 * (always-loaded files plus its scoped rules, which apply to some of the work).
 * Agents with identical sets share one group, so a single-file repository asks
 * once. Order follows the agents.
 */
export function coverageGroups(model: LoadModel): CoverageGroup[] {
  // With no agent file, every scanned file answers, as before #270.
  if (model.fallback) return [{ agents: [], files: [...model.files] }];
  const groups: CoverageGroup[] = [];
  const byKey = new Map<string, CoverageGroup>();
  for (const agent of model.agents) {
    const root = model.contexts.find((c) => c.agent === agent && c.cwd === '');
    const set = new Set<InstructionFile>(root?.files ?? []);
    // Un-imported README and CONTRIBUTING count for every agent (pcic-5rop.110).
    for (const f of model.referenceDocs) set.add(f);
    // Scoped rules apply to part of the work, so they count as read for coverage.
    for (const s of model.sessions) {
      if (s.agent !== agent) continue;
      for (const f of s.files) if (ruleActivation(f) === 'scoped') set.add(f);
    }
    const list = [...set].sort((x, y) => compareRel(fileIdPath(x), fileIdPath(y)));
    const key = list.map((f) => fileIdPath(f)).join('\n');
    const held = byKey.get(key);
    if (held) held.agents.push(agent);
    else {
      const group = { agents: [agent], files: list };
      byKey.set(key, group);
      groups.push(group);
    }
  }
  return groups;
}

/** "Claude Code and Codex", "Claude Code, Codex and Gemini CLI". */
export function agentList(agents: readonly AgentId[]): string {
  const labels = agents.map((a) => AGENT_LABELS[a]);
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

/** "Claude Code (session at the repository root)" or "Codex (session in packages/api/)". */
export function contextLabel(ctx: AgentContext): string {
  const where = ctx.cwd === '' ? 'session at the repository root' : `session in ${ctx.cwd}/`;
  return ctx.agent ? `${AGENT_LABELS[ctx.agent]} (${where})` : 'any agent';
}

/**
 * Run a coverage detector once per coverage group and merge what it reports
 * (#270): "is X documented?" is answered by the files the agent being judged
 * reads, never by another tool's file, a command or a prompt.
 *
 * A finding with no location is a coverage finding: when only some agents lack
 * the text, its summary names them. Its file list is the one the detector gives
 * when run over every scanned file, as before #270, so a committed baseline keeps
 * matching it; a gap that run does not report (another tool's file covered it)
 * names every scanned file when the detector named all it was given, else its
 * own list. A located finding (about
 * a line of one file) is reported once, from the first group that holds it.
 * With one group (one agent, or several reading the same files) the detector's
 * findings are returned as they are.
 */
export function perCoverageGroup(model: LoadModel, run: (files: InstructionFile[]) => PromptCiIssue[]): PromptCiIssue[] {
  const groups = coverageGroups(model);
  const allPaths = model.files.map((f) => f.path);
  const unlocated = (issue: PromptCiIssue) => issue.locations.length === 0;
  // What the detector reports over every scanned file, as before #270: only its
  // file lists are used, never its verdict.
  const overAll = new Map<string, PromptCiIssue>();
  const allFiles = new Set(model.files);
  if (groups.some((g) => g.files.length !== allFiles.size || g.files.some((f) => !allFiles.has(f)))) {
    for (const issue of run([...model.files])) overAll.set(issue.id, issue);
  }
  // True when the detector named exactly the files it was given.
  const namesItsInput = (issue: PromptCiIssue, input: readonly InstructionFile[]) => {
    const given = new Set(input.map((f) => f.path));
    return issue.filePaths.length === given.size && issue.filePaths.every((p) => given.has(p));
  };
  const withAllPaths = (issue: PromptCiIssue, input: readonly InstructionFile[]): PromptCiIssue => {
    if (!unlocated(issue)) return issue;
    const before = overAll.get(issue.id);
    if (before) return { ...issue, filePaths: before.filePaths };
    return namesItsInput(issue, input) ? { ...issue, filePaths: allPaths } : issue;
  };
  if (groups.length === 1) return run(groups[0]!.files).map((i) => withAllPaths(i, groups[0]!.files));
  const everyAgent = groups.flatMap((g) => g.agents);
  const byId = new Map<string, { issue: PromptCiIssue; agents: AgentId[]; input: readonly InstructionFile[] }>();
  for (const g of groups) {
    for (const issue of run(g.files)) {
      const held = byId.get(issue.id);
      if (held) held.agents.push(...g.agents);
      else byId.set(issue.id, { issue, agents: [...g.agents], input: g.files });
    }
  }
  return [...byId.values()].map(({ issue, agents, input }) => {
    if (!unlocated(issue)) return issue;
    const lacking = AGENT_IDS.filter((a) => agents.includes(a));
    const covered = AGENT_IDS.filter((a) => everyAgent.includes(a) && !agents.includes(a));
    if (covered.length === 0) return withAllPaths(issue, input);
    const verb = (list: AgentId[]) => (list.length === 1 ? 'loads' : 'load');
    return {
      ...withAllPaths(issue, input),
      summary:
        `${issue.summary} Judged per agent: the instruction files ${agentList(lacking)} ${verb(lacking)} do not cover it, ` +
        `while those ${agentList(covered)} ${verb(covered)} do; each agent reads only its own files.`,
    };
  });
}

/**
 * The scanned files each coverage group is missing a fact from, as one answer:
 * `uncovered` lists the agents whose group fails `test`. With the fallback group
 * (no agent file) the answer is just whether that one set passes.
 */
export function coverageGaps(
  model: LoadModel,
  test: (files: InstructionFile[]) => boolean,
): { covered: boolean; uncovered: AgentId[]; coveredBy: AgentId[] } {
  const groups = coverageGroups(model);
  const uncovered: AgentId[] = [];
  const coveredBy: AgentId[] = [];
  let anyFail = false;
  for (const g of groups) {
    if (test(g.files)) coveredBy.push(...g.agents);
    else {
      anyFail = true;
      uncovered.push(...g.agents);
    }
  }
  const order = (list: AgentId[]) => AGENT_IDS.filter((a) => list.includes(a));
  return { covered: !anyFail, uncovered: order(uncovered), coveredBy: order(coveredBy) };
}
