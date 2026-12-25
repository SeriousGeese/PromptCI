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
 * Besides the scanned files, a context's size counts (#272) files an `@` import
 * pulls in that discovery did not find, and the skill and command descriptions
 * the agent lists every turn: Claude Code lists `.claude/skills` and
 * `.claude/commands` of the working directory and its ancestors (code.claude.com
 * skills docs: commands were merged into skills, `disable-model-invocation`
 * stops Claude invoking one), within a budget for the whole listing (#548);
 * Gemini CLI injects workspace skills' names and
 * descriptions (`.gemini/skills`, `.agents/skills`) at session start; Codex
 * starts with each `.agents/skills` skill's name and description, from the
 * working directory up to the repository root, within a listing budget
 * (learn.chatgpt.com/docs/build-skills, #319). Neither kind is a scanned file:
 * detectors never read them as rules.
 *
 * With no agent's own file in the scan (a README-only repository), the model
 * falls back to one generic context of every file a tool would load, the
 * pre-#270 behaviour, so such a repository's results do not move.
 *
 * Deterministic and offline: it reads only the scanned files' paths and text.
 */

import * as path from 'node:path';
import type { InstructionFile, PromptCiIssue } from './types.js';
import { INSTRUCTION_FILE_TYPES, isOnDemandFileType } from './types.js';
import { fileIdPath } from './finding-id.js';
import { isClaudeRuleFile, neverLoadedTogether, ruleActivation } from './rule-activation.js';
import { inlineImports, splitReferenceDocs } from './reference-docs.js';
import { parseFrontmatter } from './ai-config.js';
import { CODEX_PROJECT_DOC_MAX_BYTES } from './loader-table.js';
import { claudeCommandDir } from './linear-readers.js';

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

// Codex's default `project_doc_max_bytes` lives in the loader table (pcic-k1t3.2), with its source.
export { CODEX_PROJECT_DOC_MAX_BYTES };

/** Where Codex's byte limit cuts an AGENTS.md chain (see {@link codexCutOff}). */
export type CodexCutOff = {
  /** The file Codex starts but does not finish. */
  file: InstructionFile;
  /** How many of its bytes Codex reads. */
  bytesRead: number;
  /** Roughly the line the limit falls on (1-based). */
  line: number;
  /** The file's line count. */
  lines: number;
};

/**
 * The file in a Codex chain that the 32 KiB limit cuts partway through, or undefined
 * when the chain fits or the limit falls exactly at a file's end (that file is read
 * whole and the next is not read at all). The one place both the context-bloat
 * finding's line range and the effective-context view's `cutOffNearLine` come from.
 */
export function codexCutOff(chain: readonly InstructionFile[]): CodexCutOff | undefined {
  let before = 0;
  for (const file of chain) {
    if (before >= CODEX_PROJECT_DOC_MAX_BYTES) return undefined;
    const bytes = Buffer.byteLength(file.content, 'utf8');
    if (before + bytes > CODEX_PROJECT_DOC_MAX_BYTES) {
      const bytesRead = CODEX_PROJECT_DOC_MAX_BYTES - before;
      const lines = file.content.split('\n');
      let used = 0;
      let line = lines.length;
      for (let i = 0; i < lines.length; i++) {
        used += Buffer.byteLength(lines[i]!, 'utf8') + 1;
        if (used > bytesRead) {
          line = i + 1;
          break;
        }
      }
      return { file, bytesRead, line, lines: lines.length };
    }
    before += bytes;
  }
  return undefined;
}
/** Import depth Claude Code expands (CLAUDE.md -> a -> b -> c -> d). */
const CLAUDE_IMPORT_HOPS = 4;
/** Import depth Gemini CLI expands by default. */
const GEMINI_IMPORT_HOPS = 5;

/**
 * Text an agent loads that the scan does not treat as instruction files (#272):
 * `external` are files an `@` import pulls in that match no discovery pattern
 * (read by repo-context.ts, inside the repository root); `listed` are skills and
 * commands, whose descriptions the agent holds every turn so it knows what it can
 * invoke. Both add to a context's size only; detectors never read them as rules.
 * A `listed` entry whose `realRelativePath` is another file is a link's name for
 * that file's text (#545): it counts for the agents that follow skill links, and
 * one text counts once per agent.
 */
export type LoadExtras = {
  external?: readonly InstructionFile[];
  listed?: readonly InstructionFile[];
};

/** Claude Code truncates a skill's combined description and when_to_use at this many characters in its listing. */
export const SKILL_LISTING_MAX_CHARS = 1536;
/** Codex's skill-list budget when the model's context window is unknown (#319); it shortens descriptions past it. */
export const CODEX_SKILL_LISTING_MAX_CHARS = 8000;
/**
 * Claude Code's budget for its whole skill listing when the model's context window is unknown
 * (#548). Its environment-variable reference (code.claude.com/docs/en/env-vars,
 * `SLASH_COMMAND_TOOL_CHAR_BUDGET`): "The budget scales dynamically at 1% of the context window,
 * with a fallback of 8,000 characters." A scan does not know the model, so the documented
 * fallback is the default here: a session on a model with a larger window (1% of a 1M-token
 * window is more than 8,000 characters), or one that raises `skillListingBudgetFraction`, keeps
 * more, so the count may be low, never high.
 *
 * What goes first, from the skills page ("Skill descriptions are cut short"): "The listing always
 * contains every skill name, but if you have many skills, Claude Code drops some descriptions to
 * fit the listing's character budget", and "When the listing overflows, Claude Code drops
 * descriptions starting with the skills you invoke least". Which skills a user invokes least is
 * not in the repository, so the model keeps no order: it caps the sum of the descriptions at the
 * budget, the most any order can keep. Names are not counted, here or under the budget.
 */
export const CLAUDE_SKILL_LISTING_MAX_CHARS = 8000;

/**
 * Agents whose documentation says they follow a linked skill folder (#545): Claude Code's skills
 * page and Codex's. Only these list a skill under a link's name in the load model.
 */
export const FOLLOWS_SKILL_LINKS: ReadonlySet<AgentId> = new Set<AgentId>(['claude-code', 'codex']);

/**
 * Characters of a skill's or command's description in `agent`'s listing: the
 * frontmatter `description`, plus `when_to_use` for Claude Code (the field is
 * Claude Code's own, #319), capped per entry for Claude Code only (the budget
 * each of Claude Code and Codex documents for the whole list is applied by its
 * context). Zero when the
 * file opts out of model invocation (`disable-model-invocation` set to `true`,
 * `yes`, `on` or `1` in any letter case, quoted or not: the boolean values
 * Claude Code's skills docs list), states no description (the default Claude Code then derives is not
 * modelled), or has frontmatter that does not parse: an unclosed block or an
 * unterminated quoted string. Each is an undercount, never an overcount. A
 * value folded over indented continuation lines, quoted or plain, is read in
 * full (#330).
 */
export function listingChars(file: InstructionFile, agent: AgentId = 'claude-code'): number {
  const fm = parseFrontmatter(file.content);
  if (!fm.present || !fm.closed) return 0;
  const optOut = fm.data['disable-model-invocation'];
  if (optOut === true || optOut === 1 || (typeof optOut === 'string' && OPT_OUT_VALUES.has(optOut.trim().toLowerCase()))) return 0;
  const keys = agent === 'claude-code' ? ['description', 'when_to_use'] : ['description'];
  const lines = file.content.replace(/^\uFEFF/, '').split(/\r?\n/);
  const fields = keys.map((key) => foldedValue(lines, fm.keyLines[key], fm.fenceEndLine, fm.data[key]));
  if (fields.some((v) => v === undefined)) return 0;
  const desc = fields.filter((t) => t !== '').join(' ');
  // The per-entry cap is Claude Code's; Codex documents only a budget for the whole list (#330).
  return agent === 'claude-code' ? Math.min(desc.length, SKILL_LISTING_MAX_CHARS) : desc.length;
}

/** `disable-model-invocation` values read as an opt-out. */
const OPT_OUT_VALUES = new Set(['true', 'yes', 'on', '1']);

/**
 * A frontmatter string value with its folded continuation lines (#330): YAML joins the indented lines after
 * `description: Deploy the staging build` (plain) or `description: "Deploy the` (quoted, closed on a later
 * line) with single spaces. A plain value ends at a comment (` # note`, or a `# note` line); a quoted one
 * may carry a comment after its closing quote, and its escapes (`\"`, `''`) count as one character each.
 * `parsed` is the parser's value, a plain one already folded (#393). Undefined when a quoted value never closes, or has text after
 * its closing quote, which YAML rejects; '' when there is no string value.
 */
function foldedValue(lines: readonly string[], keyLine: number | undefined, fenceEndLine: number, parsed: unknown): string | undefined {
  if (typeof parsed !== 'string' || keyLine === undefined) return '';
  const first = lines[keyLine - 1] ?? '';
  const raw = first.slice(first.indexOf(':') + 1).trim();
  // A block scalar (`|`, `>`) is already joined by the parser.
  if (/^[|>]/.test(raw)) return parsed.trim();
  // The parser folds a plain value's continuation lines itself, ending it at a comment (#393).
  if (!/^["']/.test(raw)) return parsed.trim();
  // YAML folds a line break to a space, or, when blank lines follow it, to one newline per blank line.
  let value = raw;
  let blanks = 0;
  for (let i = keyLine; i < fenceEndLine - 1; i++) {
    const line = lines[i]!;
    if (line.trim() === '') {
      blanks++;
      continue;
    }
    if (!/^\s/.test(line)) break;
    value += (blanks > 0 ? '\n'.repeat(blanks) : ' ') + line.trim();
    blanks = 0;
  }
  return quotedScalar(value);
}

/** YAML double-quoted escapes that stand for another character; any other escaped character stands for itself. */
const YAML_ESCAPES: Record<string, string> = {
  n: '\n', t: '\t', r: '\r', '0': '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029',
};
const HEX_DIGITS: Record<string, number> = { x: 2, u: 4, U: 8 };

/**
 * The content of a YAML quoted scalar that starts `value`, unescaped. Undefined, which YAML rejects too, when
 * it never closes, has text after its closing quote other than a comment set off by whitespace, or holds a
 * `\x` / `\u` / `\U` escape that is not a full run of hex digits naming a code point up to U+10FFFF.
 */
function quotedScalar(value: string): string | undefined {
  const quote = value[0]!;
  let out = '';
  let i = 1;
  for (; i < value.length; i++) {
    const c = value[i]!;
    if (quote === "'" && c === "'") {
      if (value[i + 1] === "'") {
        out += "'";
        i++;
        continue;
      }
      break;
    }
    if (quote === '"' && c === '\\') {
      const next = value[i + 1];
      if (next === undefined) return undefined;
      const hex = HEX_DIGITS[next];
      if (hex !== undefined) {
        const digits = value.slice(i + 2, i + 2 + hex);
        if (!new RegExp(`^[0-9a-fA-F]{${hex}}$`).test(digits)) return undefined;
        const code = Number.parseInt(digits, 16);
        if (code > 0x10ffff) return undefined;
        // A lone surrogate (`\uD800`) is one UTF-16 unit: kept as is, it counts as one character.
        out += String.fromCodePoint(code);
        i += 1 + hex;
      } else {
        out += YAML_ESCAPES[next] ?? next;
        i++;
      }
      continue;
    }
    if (quote === '"' && c === '"') break;
    out += c;
  }
  if (i >= value.length) return undefined;
  const rest = value.slice(i + 1);
  if (rest.trim() !== '' && !/^\s+#/.test(rest)) return undefined;
  return out.trim();
}

/**
 * The directory a skill or command belongs to, and the agents that list it (#272, #319). A nested
 * `pkg/.claude/skills` (or `.agents/skills`) is listed only in a context whose working directory is inside
 * `pkg` (`listedFor` checks `inChain(dir, cwd)`): an agent started at the repository root does not walk down
 * into packages to find skills, so the root context counts only the root's own listings (#330).
 */
function listingOwners(rel: string, fileType: InstructionFile['fileType']): Array<{ agent: AgentId; dir: string }> {
  const claudeSkill = /^(?:(.*)\/)?\.claude\/skills\/[^/]+\/SKILL\.md$/.exec(rel);
  if (claudeSkill) return [{ agent: 'claude-code', dir: claudeSkill[1] ?? '' }];
  const commandDir = claudeCommandDir(rel);
  if (commandDir !== undefined && fileType === 'command') return [{ agent: 'claude-code', dir: commandDir }];
  // Gemini CLI injects every workspace skill's name and description at session start.
  const geminiSkill = /^(?:(.*)\/)?\.gemini\/skills\/[^/]+\/SKILL\.md$/.exec(rel);
  if (geminiSkill) return [{ agent: 'gemini-cli', dir: geminiSkill[1] ?? '' }];
  // `.agents/skills` is read by Gemini CLI and, from the working directory up to the root, by Codex.
  const sharedSkill = /^(?:(.*)\/)?\.agents\/skills\/[^/]+\/SKILL\.md$/.exec(rel);
  if (sharedSkill) return (['gemini-cli', 'codex'] as const).map((agent) => ({ agent, dir: sharedSkill[1] ?? '' }));
  return [];
}

/**
 * Why a file is in a context (#410): the documented rule that put it there.
 *
 *  - `memory`: the agent's own memory file in the working directory or an ancestor
 *    (Claude Code's CLAUDE.md / CLAUDE.local.md, Gemini CLI's GEMINI.md).
 *  - `agents-fallback`: Claude Code reads AGENTS.md because no CLAUDE.md is in the chain.
 *  - `agents-chain`: AGENTS.md (or Codex's AGENTS.override.md) read root first down to the working directory.
 *  - `agent-file`: Copilot's single agent-instructions file (nearest AGENTS.md, else root CLAUDE.md or GEMINI.md).
 *  - `rule`: an always-on rule or instructions file of the agent's own format.
 *  - `import`: pulled in by an `@path` import of `via`.
 *  - `fallback`: the generic context of a repository with no agent's own file.
 */
export type LoadReason = 'memory' | 'agents-fallback' | 'agents-chain' | 'agent-file' | 'rule' | 'import' | 'fallback';

/**
 * One file's place in a context, in load order (#410). `file` is the real file
 * (an alias resolved, so its text is never a link stub); `loadedAs` is the name
 * the agent reached it by when that is a symlinked name (`CLAUDE.md` for
 * `CLAUDE.md -> AGENTS.md`). `endLine` is set when the agent reads the file only
 * up to that line (Codex's byte limit).
 */
export type LoadSpan = {
  file: InstructionFile;
  reason: LoadReason;
  /** For `import`: the file whose `@` import pulled this one in. */
  via?: InstructionFile;
  /** Repo-relative name the agent loads it under, when that is an alias of `file` (for `import`, the name the import used). */
  loadedAs?: string;
  /** Last line read, when the agent stops part-way through the file. */
  endLine?: number;
};

/** One agent's context in a session started in `cwd`. */
export type AgentContext = {
  /** Undefined only for the generic fallback context (no agent's own file was scanned). */
  agent?: AgentId;
  /** Working directory, repo-relative POSIX; '' is the repository root. */
  cwd: string;
  /** Files in context on every turn, in load order (a file Codex cuts off part-way is included). */
  files: InstructionFile[];
  /** Imported files the scan did not discover, also loaded every turn (#272); counted in `chars`, never scanned. */
  external?: InstructionFile[];
  /** Characters of skill and command descriptions the agent lists every turn (#272); counted in `chars`. */
  listingChars?: number;
  /** Characters actually loaded: Codex stops at its byte limit. */
  chars: number;
  /** Tokens actually loaded (chars / 4, the scanner's estimator). */
  tokens: number;
  /** Codex only: the chain's whole size in UTF-8 bytes, before its limit. */
  chainBytes?: number;
  /** Codex only: every file of the chain, root first, including any past its limit. */
  chain?: InstructionFile[];
  /**
   * `files` with provenance, in the same order (#410). Always set by
   * {@link buildLoadModel}; optional only so hand-built contexts type-check.
   */
  spans?: LoadSpan[];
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
   * The symlinked names the model was built from (`CLAUDE.md -> AGENTS.md`, a link or,
   * on a checkout without link support, its folded stub), each carrying its real
   * file's content and `aliasOf`. Not in `files`: their content is scanned once, as the real file.
   */
  aliases?: readonly InstructionFile[];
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
export function buildLoadModel(
  files: readonly InstructionFile[],
  aliases: readonly InstructionFile[] = [],
  extras: LoadExtras = {},
): LoadModel {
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
  // An import target the scan did not discover: loaded with its importer, never scanned (#272).
  const externalSet = new Set<InstructionFile>();
  for (const f of extras.external ?? []) {
    const rel = fileIdPath(f);
    if (aliasTargets.has(rel)) continue;
    aliasTargets.set(rel, f);
    externalSet.add(f);
  }
  // #545: `text` is the file that holds an entry's text. A skill reached through a link is listed
  // under the link's name by the agents documented to follow one: Claude Code ("a `<skill-name>`
  // entry ... can be a symlink to a directory elsewhere on disk") and Codex ("supports symlinked
  // skill folders and follows the symlink target"). Gemini CLI's documentation does not say, so a
  // link name adds nothing to its listing: an undercount, never an overcount.
  const listings: Array<{ agent: AgentId; dir: string; chars: number; text: string }> = [];
  for (const f of extras.listed ?? []) {
    const rel = fileIdPath(f);
    const text = f.realRelativePath ?? rel;
    for (const owner of listingOwners(rel, f.fileType)) {
      if (text !== rel && !FOLLOWS_SKILL_LINKS.has(owner.agent)) continue;
      const chars = listingChars(f, owner.agent);
      if (chars > 0) listings.push({ ...owner, chars, text });
    }
  }
  // One text counts once per agent, however many of the agent's names reach it: Claude Code
  // "loads the skill once even if several locations point at the same target".
  const listedFor = (agent: AgentId, cwd: string) => {
    const counted = new Set<string>();
    let sum = 0;
    for (const l of listings) {
      if (l.agent !== agent || !inChain(l.dir, cwd) || counted.has(l.text)) continue;
      counted.add(l.text);
      sum += l.chars;
    }
    return sum;
  };

  /** How an `@` import reached a file: its importer and, through a symlinked name, that name. */
  type ImportEdge = { from: InstructionFile; as?: string };
  // `via`, when given, records the importer of each file an `@` import pulls in, and the
  // symlinked name the import used when it names an alias, for the span provenance of the
  // one context being built (#410).
  const expandImports = (seed: InstructionFile[], hops: number, via?: Map<InstructionFile, ImportEdge>): InstructionFile[] => {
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
          via?.set(t, target === fileIdPath(t) ? { from: file } : { from: file, as: target });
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

  // Provenance of a seed file: why it is loaded and, for a symlinked name, the name the agent used.
  type Seed = { real: InstructionFile; reason: LoadReason; loadedAs?: string };
  // `loadedAs` is the alias's own file id, the form resolveLoaded looks up.
  const seedOf = (e: Entry, reason: LoadReason): Seed =>
    e.entry === e.real ? { real: e.real, reason } : { real: e.real, reason, loadedAs: fileIdPath(e.entry) };
  const spansOf = (
    files: readonly InstructionFile[],
    seeds: readonly Seed[],
    via: ReadonlyMap<InstructionFile, ImportEdge>,
    fallbackReason: LoadReason,
  ): LoadSpan[] =>
    files.map((file) => {
      const seed = seeds.find((s) => s.real === file);
      if (seed) return { file, reason: seed.reason, ...(seed.loadedAs !== undefined ? { loadedAs: seed.loadedAs } : {}) };
      const edge = via.get(file);
      if (!edge) return { file, reason: fallbackReason };
      return { file, reason: 'import' as const, via: edge.from, ...(edge.as !== undefined ? { loadedAs: edge.as } : {}) };
    });
  const makeContext = (
    agent: AgentId | undefined,
    cwd: string,
    list: InstructionFile[],
    seeds: readonly Seed[] = [],
    via: ReadonlyMap<InstructionFile, ImportEdge> = new Map(),
  ): AgentContext => {
    const unique: InstructionFile[] = [];
    const external: InstructionFile[] = [];
    for (const f of list) {
      const into = externalSet.has(f) ? external : unique;
      if (!into.includes(f)) into.push(f);
    }
    // Claude Code drops descriptions once its whole listing passes its budget (#548); the other
    // agents built here document no budget for the whole list.
    const listedAll = agent ? listedFor(agent, cwd) : 0;
    const listed = agent === 'claude-code' ? Math.min(listedAll, CLAUDE_SKILL_LISTING_MAX_CHARS) : listedAll;
    const loaded = [...unique, ...external];
    const chars = loaded.reduce((sum, f) => sum + f.charCount, 0) + listed;
    const tokens = loaded.reduce((sum, f) => sum + f.estimatedTokens, 0) + Math.round(listed / 4);
    return {
      ...(agent ? { agent } : {}),
      cwd,
      files: unique,
      ...(external.length > 0 ? { external } : {}),
      ...(listed > 0 ? { listingChars: listed } : {}),
      chars,
      tokens,
      spans: spansOf(unique, seeds, via, agent ? 'rule' : 'fallback'),
    };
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
    // A nested `.claude/rules` directory with no memory file beside it is still a
    // place a session can start (review of #271).
    for (const cwd of cwdsOf([...claudeMemory, ...claudeRules, ...entries.filter(isAgentsMd)].map((e) => e.dir))) {
      let memory = chainOrder(claudeMemory.filter((e) => inChain(e.dir, cwd)));
      let memoryReason: LoadReason = 'memory';
      if (memory.length === 0) {
        memory = chainOrder(entries.filter((e) => isAgentsMd(e) && inChain(e.dir, cwd)));
        memoryReason = 'agents-fallback';
      }
      const rules = chainOrder(claudeRules.filter((e) => inChain(e.dir, cwd) && always(e)));
      const seed = [...memory, ...rules].map((e) => e.real);
      const seeds = [...memory.map((e) => seedOf(e, memoryReason)), ...rules.map((e) => seedOf(e, 'rule'))];
      const via = new Map<InstructionFile, ImportEdge>();
      const ctx = makeContext('claude-code', cwd, [...seed, ...expandImports(seed, CLAUDE_IMPORT_HOPS, via)], seeds, via);
      contexts.push(ctx);
      for (const f of ctx.files) sessionFiles.add(f);
    }
    const scoped = claudeRules.filter((e) => !always(e)).map((e) => e.real);
    for (const f of [...scoped, ...expandImports(scoped, CLAUDE_IMPORT_HOPS)]) if (!externalSet.has(f)) sessionFiles.add(f);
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
      const chainEntries = [...byDir.values()].sort((a, b) => depth(a.dir) - depth(b.dir));
      const chain = chainEntries.map((e) => e.real);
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
      // Skill descriptions Codex lists, within its default budget (#319); outside the AGENTS.md byte limit.
      const listed = Math.min(listedFor('codex', cwd), CODEX_SKILL_LISTING_MAX_CHARS);
      // `loaded` is a prefix of `chain`, so position i is chainEntries[i]; a cut falls on the last one read.
      const cut = codexCutOff(chain);
      const spans: LoadSpan[] = loaded.map((file, i) => {
        const { reason, loadedAs } = seedOf(chainEntries[i]!, 'agents-chain');
        return {
          file, reason,
          ...(loadedAs !== undefined ? { loadedAs } : {}),
          ...(cut && i === loaded.length - 1 ? { endLine: cut.line } : {}),
        };
      });
      contexts.push({
        agent: 'codex', cwd, files: loaded,
        ...(listed > 0 ? { listingChars: listed } : {}),
        chars: chars + listed, tokens: Math.round(chars / 4) + Math.round(listed / 4), chainBytes, chain, spans,
      });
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
      const seeds = [
        ...chainOrder(copilotFiles.filter(always)).map((e) => seedOf(e, 'rule')),
        ...(agentFile ? [seedOf(agentFile, 'agent-file')] : []),
      ];
      const ctx = makeContext('copilot', cwd, [...own, ...(agentFile ? [agentFile.real] : [])], seeds);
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
      const seedEntries = chainOrder(geminiFiles.filter((e) => inChain(e.dir, cwd)));
      const seed = seedEntries.map((e) => e.real);
      const seeds = seedEntries.map((e) => seedOf(e, 'memory'));
      const via = new Map<InstructionFile, ImportEdge>();
      const ctx = makeContext('gemini-cli', cwd, [...seed, ...expandImports(seed, GEMINI_IMPORT_HOPS, via)], seeds, via);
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
    // A root AGENT.md is itself one of their files (PromptCI#247): no other tool
    // reads it, so its presence is the sign one of them is in use, and it loads
    // beside the AGENTS.md chain.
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
      const chainEntries = chainOrder(agentsMd.filter((e) => inChain(e.dir, cwd)));
      const chain = chainEntries.map((e) => e.real);
      const seeds = [
        ...chainOrder(own.filter(always)).map((e) => seedOf(e, 'rule')),
        ...chainEntries.map((e) => seedOf(e, 'agents-chain')),
      ];
      const ctx = makeContext(agent, cwd, [...ownAlways, ...chain], seeds);
      contexts.push(ctx);
      for (const f of ctx.files) sessionFiles.add(f);
    }
    sessions.push({ agent, files: sessionFiles });
  }

  const referenceDocs = splitReferenceDocs([...files], [...aliases]).reference;
  if (agents.length > 0) return { agents, contexts, sessions, fallback: false, files, aliases, referenceDocs };

  // ── Fallback: no agent's own file. Every file a tool would load on its own,
  // minus on-demand files and reference docs nothing imports (pcic-5rop.110). ──
  const unloaded = new Set(referenceDocs);
  const candidates = files.filter((f) => !isOnDemandFileType(f.fileType) && !unloaded.has(f) && f.fileType !== 'docs');
  const ctx = makeContext(undefined, '', candidates.filter((f) => ruleActivation(f) === 'always'));
  return { agents: [], contexts: [ctx], sessions: [{ files: new Set(candidates) }], fallback: true, files, aliases, referenceDocs };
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
 * not provably apart. A file is always co-loaded with itself. A README or
 * CONTRIBUTING nothing imports is no per-turn cost, but agents routinely open it
 * (pcic-5rop.110, the stance coverageGroups takes too), so it may be read beside
 * any file an agent loads: when unsure, co-loaded. A command or prompt, loaded
 * only when invoked, co-loads only with the files of a session that imports it,
 * never with a README by that rule.
 */
export function coLoaded(model: LoadModel, a: InstructionFile, b: InstructionFile): boolean {
  if (a === b) return true;
  if (neverLoadedTogether(a, b)) return false;
  const onDemand = isOnDemandFileType(a.fileType) || isOnDemandFileType(b.fileType);
  if (!onDemand && (model.referenceDocs.includes(a) || model.referenceDocs.includes(b))) return true;
  return model.sessions.some((s) => s.files.has(a) && s.files.has(b));
}

/**
 * How closely one agent may hold two spans of instruction text together (#410),
 * strongest first:
 *
 *  - `same-file`: both are in one file (after resolving symlinked names).
 *  - `same-context`: some agent loads both at launch in one working directory,
 *    every turn (the spans themselves are read: Codex's byte limit can leave a
 *    later span out).
 *  - `same-session`: one agent may hold both in one session, at least one loaded
 *    lazily (a scoped rule, a subdirectory memory file once the agent works there).
 *  - `on-request`: one is a README or CONTRIBUTING nothing imports, which agents
 *    open on their own but never load.
 *  - `never`: no agent the scan models holds both: rules with disjoint globs, a
 *    command and an unrelated file. (Sibling packages' AGENTS.md are `same-session`:
 *    Codex never holds both, but an agent that loads subdirectory files lazily may.)
 *
 * For two scanned files, as whole files, `shareLoadSet(...).level !== 'never'`
 * agrees with {@link coLoaded}. Unlike coLoaded it also resolves a symlinked
 * name to its real file and honours line ranges. Files the scan did not read
 * (an import target outside the discovery patterns) share nothing. Each check
 * picks the level it needs (Docs/load-model.md lists them).
 */
export type CoLoadLevel = 'same-file' | 'same-context' | 'same-session' | 'on-request' | 'never';

/**
 * A file, or a line range of one. A path is repo-relative POSIX and may name a symlinked file.
 * Against a context that reads only part of a file (Codex's byte limit), a span counts as
 * loaded when the agent reads any of it: a whole file, or a range starting before the cut.
 * The question is whether the agent holds both texts at all, so a partly read span still
 * shares; a span that starts past the cut does not.
 */
export type SpanRef = {
  file: InstructionFile | string;
  /** 1-based, inclusive. Omitted: the whole file. */
  startLine?: number;
  endLine?: number;
};

export type LoadSetShare = {
  level: CoLoadLevel;
  /** For `same-file` and `same-context`: the contexts that load both spans every turn. */
  contexts: Array<{ agent?: AgentId; cwd: string }>;
  /** Agents that may hold both: from `contexts`, or from the sessions for `same-session`. Report order. */
  agents: AgentId[];
};

/**
 * The scanned file a reference stands for: the file itself, or the real file
 * behind a symlinked name (`CLAUDE.md -> AGENTS.md`, a link or its folded stub).
 * Lookup is by repo-relative path, so a file object from another view of the
 * same scan (the prose-masked one) still resolves. Undefined when the scan has
 * no such file.
 */
export function resolveLoaded(model: LoadModel, ref: InstructionFile | string): InstructionFile | undefined {
  const rel = typeof ref === 'string' ? path.posix.normalize(ref.replace(/\\/g, '/')).replace(/^\.\//, '') : fileIdPath(ref);
  if (typeof ref !== 'string' && model.files.includes(ref)) return ref;
  const direct = model.files.find((f) => fileIdPath(f) === rel);
  if (direct) return direct;
  const alias = (model.aliases ?? []).find((a) => fileIdPath(a) === rel);
  return alias?.aliasOf !== undefined ? model.files.find((f) => fileIdPath(f) === alias.aliasOf) : undefined;
}

/** True when `ctx` reads the lines of `span` in `file` (Codex may stop part-way through a file). */
function contextReads(ctx: AgentContext, file: InstructionFile, span: SpanRef): boolean {
  if (!ctx.files.includes(file)) return false;
  const endLine = ctx.spans?.find((s) => s.file === file)?.endLine;
  return endLine === undefined || (span.startLine ?? 1) <= endLine;
}

/**
 * #410: whether `file` is a name for another file's text: a symlink, a folded alias, or a link
 * stub read as its target on a checkout without link support. Moving or rewriting it would not
 * move the text, so a fix offers no file operation on it.
 */
export function isLinkedName(file: InstructionFile): boolean {
  return file.aliasOf !== undefined || file.realRelativePath !== undefined;
}

/**
 * #410: the repository path (forward slashes) of the file whose text `file` carries, its own when
 * it is no link. A relative path in the text is written from this file's directory.
 */
export function textSource(file: InstructionFile): string {
  return file.realRelativePath ?? file.aliasOf ?? fileIdPath(file);
}

/** The contexts that load `ref` every turn, with its provenance in each (#410). */
export function loadSetsOf(model: LoadModel, ref: InstructionFile | string): Array<{ context: AgentContext; span: LoadSpan }> {
  const file = resolveLoaded(model, ref);
  if (!file) return [];
  const out: Array<{ context: AgentContext; span: LoadSpan }> = [];
  for (const context of model.contexts) {
    const span = context.spans?.find((s) => s.file === file) ?? (context.files.includes(file) ? { file, reason: 'fallback' as const } : undefined);
    if (span) out.push({ context, span });
  }
  return out;
}

/** What one agent holds together with a file, where the file first applies (see {@link agentLoadSet}). */
export type AgentLoadSet = {
  /** The session the set is taken from. */
  context: AgentContext;
  /** Every file in the set: the context's files, plus the file itself when it loads lazily. */
  files: InstructionFile[];
  /** True when the file is a scoped rule or another file the agent loads on top of `context`. */
  lazy: boolean;
};

/**
 * The text `agent` holds together with `ref` (#410), for a check that judges a
 * file by what the agent actually reads rather than the file alone:
 *
 *  - a file the agent loads at launch: its context in the shallowest working
 *    directory that loads it, which is where the file first applies (a root
 *    CLAUDE.md: the root session; a nested one: the session in its directory);
 *  - a file it loads lazily (a scoped rule, a path-specific instructions file):
 *    that file on top of the deepest session start at or above its directory;
 *  - undefined when the agent never loads the file on its own.
 */
export function agentLoadSet(model: LoadModel, ref: InstructionFile | string, agent: AgentId): AgentLoadSet | undefined {
  const file = resolveLoaded(model, ref);
  if (!file) return undefined;
  const mine = model.contexts.filter((c) => c.agent === agent);
  const byDepth = (list: AgentContext[]) => [...list].sort((a, b) => depth(a.cwd) - depth(b.cwd) || compareRel(a.cwd, b.cwd));
  const holding = byDepth(mine.filter((c) => c.files.includes(file)));
  if (holding.length > 0) return { context: holding[0]!, files: [...holding[0]!.files], lazy: false };
  if (!model.sessions.some((s) => s.agent === agent && s.files.has(file))) return undefined;
  const home = ownerDir(typeof ref === 'string' ? ref : fileIdPath(ref));
  const base = byDepth(mine.filter((c) => inChain(c.cwd, home))).pop();
  return base ? { context: base, files: [...base.files, file], lazy: true } : undefined;
}

/**
 * Do two spans ever share a load set, and how closely (#410)? The scoping
 * question a cross-file check asks before it pairs two sentences: a conflict or
 * a duplicate between texts no agent holds together is no conflict or waste for
 * any agent. Unknown files (not in the scan) share nothing.
 */
export function shareLoadSet(model: LoadModel, a: SpanRef, b: SpanRef): LoadSetShare {
  const never: LoadSetShare = { level: 'never', contexts: [], agents: [] };
  const fa = resolveLoaded(model, a.file);
  const fb = resolveLoaded(model, b.file);
  if (!fa || !fb) return never;
  const inBoth = model.contexts.filter((c) => contextReads(c, fa, a) && contextReads(c, fb, b));
  const witnesses = inBoth.map((c) => ({ ...(c.agent ? { agent: c.agent } : {}), cwd: c.cwd }));
  const agentsOf = (list: ReadonlyArray<{ agent?: AgentId }>) => AGENT_IDS.filter((id) => list.some((x) => x.agent === id));
  if (fa === fb) return { level: 'same-file', contexts: witnesses, agents: agentsOf(witnesses) };
  if (neverLoadedTogether(fa, fb)) return never;
  if (inBoth.length > 0) return { level: 'same-context', contexts: witnesses, agents: agentsOf(witnesses) };
  // Codex loads nothing lazily: its sessions are its contexts, already asked above with its byte limit.
  const sessions = model.sessions.filter((s) => s.agent !== 'codex' && s.files.has(fa) && s.files.has(fb));
  if (sessions.length > 0) return { level: 'same-session', contexts: [], agents: agentsOf(sessions) };
  const onDemand = isOnDemandFileType(fa.fileType) || isOnDemandFileType(fb.fileType);
  if (!onDemand && (model.referenceDocs.includes(fa) || model.referenceDocs.includes(fb))) {
    return { level: 'on-request', contexts: [], agents: [] };
  }
  return never;
}

/**
 * #440: the directories two instruction files are written for, when those are separate parts
 * of the repository and no agent loads both files in one context. Undefined otherwise.
 *
 * Each agent documents its files as applying to a directory and everything below it: Claude
 * Code reads the CLAUDE.md of the working directory and its ancestors, Codex one AGENTS.md per
 * directory from the root down to the working directory, and a tool directory (`.cursor/`,
 * `.github/`) applies where it sits. Two files are apart when neither one's directory is the
 * other's or above it (`packages/a/AGENTS.md` and `packages/b/AGENTS.md`): no launch context
 * holds both, and work in one directory is governed by one of them only. Files for the same
 * directory, or for a directory and one above it, are not apart even when different tools read
 * them (`AGENTS.md` and `CLAUDE.md` side by side): they speak for the same code.
 *
 * Only directory-scoped agent files can be apart. A README or CONTRIBUTING, a command, a
 * prompt, a skill or a subagent applies wherever it is opened or invoked, so its directory
 * says nothing.
 */
export function scopedApart(
  model: LoadModel,
  a: InstructionFile | string,
  b: InstructionFile | string,
): { dirA: string; dirB: string } | undefined {
  const fa = resolveLoaded(model, a);
  const fb = resolveLoaded(model, b);
  if (!fa || !fb || fa === fb) return undefined;
  const directoryScoped = (f: InstructionFile) => INSTRUCTION_FILE_TYPES.has(f.fileType) && !isOnDemandFileType(f.fileType);
  if (!directoryScoped(fa) || !directoryScoped(fb)) return undefined;
  if (model.referenceDocs.includes(fa) || model.referenceDocs.includes(fb)) return undefined;
  const level = shareLoadSet(model, { file: fa }, { file: fb }).level;
  if (level !== 'same-session' && level !== 'never') return undefined;
  const dirA = ownerDir(fileIdPath(fa));
  const dirB = ownerDir(fileIdPath(fb));
  return inChain(dirA, dirB) || inChain(dirB, dirA) ? undefined : { dirA, dirB };
}

/** The agents whose sessions hold `file`, in report order. */
export function agentsReading(model: LoadModel, file: InstructionFile): AgentId[] {
  const out: AgentId[] = [];
  for (const s of model.sessions) if (s.agent && s.files.has(file) && !out.includes(s.agent)) out.push(s.agent);
  return AGENT_IDS.filter((a) => out.includes(a));
}

/** One coverage question's answer set: the files these agents read in their sessions. */
export type CoverageGroup = {
  /** Empty for the fallback group. */
  agents: AgentId[];
  files: InstructionFile[];
};

/**
 * The file sets a coverage question ("does the agent's instruction text mention
 * X?") is asked of: per agent, what it reads in any of its sessions (always-loaded
 * files plus its scoped rules, which apply to some of the work).
 * Agents with identical sets share one group, so a single-file repository asks
 * once. Order follows the agents.
 */
export function coverageGroups(model: LoadModel): CoverageGroup[] {
  // With no agent file, every scanned file answers, as before #270.
  if (model.fallback) return [{ agents: [], files: [...model.files] }];
  const groups: CoverageGroup[] = [];
  const byKey = new Map<string, CoverageGroup>();
  for (const agent of model.agents) {
    // Every session's always-loaded files: a nested CLAUDE.md or AGENTS.md that
    // documents something covers it for the work done there (review of #271).
    const set = new Set<InstructionFile>();
    for (const c of model.contexts) if (c.agent === agent) for (const f of c.files) set.add(f);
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

/** "loads" for one agent, "load" for several or for a plural label ("persona-file agents"). */
export function agentsVerb(agents: readonly AgentId[], singular: string, plural: string): string {
  return agents.length === 1 && agents[0] !== 'persona' ? singular : plural;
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
 * The detector also runs once over every scanned file, as before #270. A finding
 * from that run that is about particular files (a line, one file, .gitignore) is
 * kept exactly as it is: whether a file has a destructive command does not depend
 * on who reads it. Only a gap, a finding that names every file it was given, is
 * judged per group: it is reported when any agent's files lack the text, and when
 * only some do, its summary names both sides. A gap keeps the file list of the
 * all-files run when that run reports it too, so a committed baseline keeps
 * matching; a gap only some agents have names every scanned file.
 */
export function perCoverageGroup(model: LoadModel, run: (files: InstructionFile[]) => PromptCiIssue[]): PromptCiIssue[] {
  const groups = coverageGroups(model);
  const allFiles = [...model.files];
  const allSet = new Set(allFiles);
  const overAll = run(allFiles);
  const sameAsAll = (files: readonly InstructionFile[]) => files.length === allSet.size && files.every((f) => allSet.has(f));
  if (groups.length === 1 && sameAsAll(groups[0]!.files)) return overAll;

  // True when the detector named exactly the files it was given: a gap in the set.
  const namesItsInput = (issue: PromptCiIssue, input: readonly InstructionFile[]) => {
    const given = new Set(input.map((f) => f.path));
    return issue.filePaths.length === given.size && issue.filePaths.every((p) => given.has(p));
  };
  const isGapOverAll = (issue: PromptCiIssue) => allFiles.length > 1 && namesItsInput(issue, allFiles);
  const fileFindingIds = new Set(overAll.filter((i) => !isGapOverAll(i)).map((i) => i.id));
  const overAllGaps = new Map(overAll.filter(isGapOverAll).map((i) => [i.id, i] as const));

  const everyAgent = groups.flatMap((g) => g.agents);
  const gaps = new Map<string, { issue: PromptCiIssue; agents: AgentId[] }>();
  for (const g of groups) {
    for (const issue of run(g.files)) {
      if (fileFindingIds.has(issue.id) || !namesItsInput(issue, g.files)) continue;
      const held = gaps.get(issue.id);
      if (held) held.agents.push(...g.agents);
      else gaps.set(issue.id, { issue, agents: [...g.agents] });
    }
  }
  const allPaths = allFiles.map((f) => f.path);
  const merged = (id: string): PromptCiIssue | undefined => {
    const held = gaps.get(id);
    if (!held) return undefined;
    const { issue, agents } = held;
    const filePaths = overAllGaps.get(id)?.filePaths ?? allPaths;
    const lacking = AGENT_IDS.filter((a) => agents.includes(a));
    const covered = AGENT_IDS.filter((a) => everyAgent.includes(a) && !agents.includes(a));
    if (covered.length === 0 || lacking.length === 0) return { ...issue, filePaths };
    const verb = (list: AgentId[]) => agentsVerb(list, 'loads', 'load');
    return {
      ...issue,
      filePaths,
      summary:
        `${issue.summary} Judged per agent: the instruction files ${agentList(lacking)} ${verb(lacking)} do not cover it, ` +
        `while those ${agentList(covered)} ${verb(covered)} do; each agent reads only its own files.`,
    };
  };
  // Detector order: the all-files run first, then gaps only some agents have.
  const out: PromptCiIssue[] = [];
  const emitted = new Set<string>();
  for (const issue of overAll) {
    const next = fileFindingIds.has(issue.id) ? issue : merged(issue.id);
    if (next) {
      out.push(next);
      emitted.add(issue.id);
    }
  }
  for (const id of gaps.keys()) if (!emitted.has(id)) out.push(merged(id)!);
  return out;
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
