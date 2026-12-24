/**
 * The directive inventory and its comparison (#623): which rules and commands the instruction files
 * hold, which agent can reach each one, and what an edit did to them.
 *
 * The inventory lists every directive (directives.ts) of the scanned files and of the documents they
 * point at, with one reach per agent taken from the load model (load-model.ts):
 *
 * - `always`: in the agent's context on every turn of a session started at the repository root;
 * - `on_demand`: read only in some sessions or on some request. A file loaded when the agent works
 *   in a subdirectory, a scoped rule, a skill, command, prompt or subagent, and a document that a
 *   file the agent reaches names (a Markdown link, an `@path` mention or a path to a `.md` file),
 *   up to {@link MAX_POINTER_HOPS} pointers deep. A pointer carries the line that names the file
 *   and how many pointers lead to it;
 * - `not_loaded`: nothing the agent loads leads to it.
 *
 * A sentence that only sends the reader to a document its line names ("Read it when a command
 * above fails") is not listed: its work is the document's reach.
 *
 * {@link diffDirectiveInventories} compares two inventories. Every rule the base side holds, and
 * some agent could reach through at most {@link BASE_POINTER_HOPS} pointers, gets one status. The
 * head side is searched to the full depth, so an edit that puts one more document into a chain of
 * pointers does not read as a loss:
 *
 * - `lost`: an agent that could reach it can no longer reach any text that reads like it;
 * - `weakened`: it is still reachable, but only in softer words ("must" became "should", "never"
 *   became "avoid");
 * - `moved`: an agent that loaded it on every turn now reaches it only on demand;
 * - `unchanged`: none of these, whether the text is the same, reworded, or in another file that
 *   loads as broadly.
 *
 * A rule is matched by its text, not its place. The same normalized text matches; so does a
 * rewording that shares most of its words (word endings, modals and negations aside), with a lower
 * bar when both name the same command, path or flag. A directive edited where it stands (same
 * file and heading, text the base does not state elsewhere) matches on fewer shared words, and a
 * command on a spelling fix ("pnpm tset" to "pnpm test"). The polarity must agree: "always"
 * against "never" is not a rewording. Every match says why it matched. A match is a heuristic: a
 * rule rewritten in wholly new words reads as lost, and two rules that differ in one word can
 * read as one.
 *
 * Known limits: an agent is judged from the repository root, so a rule moved between two
 * subdirectories' files reads as unchanged; text that takes a rule back ("ignore the section
 * above") is not read; and whether an agent opens a document it is pointed at is not known, only
 * that it could.
 *
 * Deterministic: it reads the given files' text and, through `read`, the documents they name.
 */

import * as path from 'node:path';
import type { InstructionFile } from './types.js';
import { isOnDemandFileType } from './types.js';
import { AGENT_LABELS, FOLLOWS_SKILL_LINKS, buildLoadModel, type AgentId, type LoadExtras, type LoadModel } from './load-model.js';
import { directiveStrength, extractDirectives, type Directive, type DirectiveKind } from './directives.js';
import { fileIdPath } from './finding-id.js';
import { scanFencedLines } from './markdown-fences.js';
import { damerauLevenshtein } from './close-match.js';

// ── Inventory ────────────────────────────────────────────────────────────────

export type DirectiveReach = 'always' | 'on_demand' | 'not_loaded';

/** How one agent comes to a file or a directive. */
export interface AgentReach {
  /** An agent id of the load model, or `any` when the repository has no agent's own file. */
  agent: string;
  reach: DirectiveReach;
  /** The reason, in words: "loaded on every turn", "named in AGENTS.md:12". */
  how: string;
  /** For a document reached through a pointer: the line that names it. */
  via?: { file: string; line: number };
  /** For a document reached through a pointer: how many pointers lead to it from a file the agent loads. */
  hops?: number;
}

export interface InventoryDirective extends Directive {
  strength: 'strong' | 'soft';
  /** One entry per agent of the inventory, in its order. */
  reach: AgentReach[];
}

export interface DirectiveInventory {
  /** The agents judged, in report order; `['any']` for the fallback. */
  agents: string[];
  directives: InventoryDirective[];
  /** Every file read for directives, with its reach. */
  files: Array<{ file: string; reach: AgentReach[] }>;
  /** What was left unread or uncompared, in words. Empty when the inventory is whole. */
  incomplete: string[];
}

export interface InventoryInput {
  /** Every scanned file, on-demand ones (skills, commands) included. */
  files: readonly InstructionFile[];
  /** Symlinked names of scanned files. */
  aliases?: readonly InstructionFile[];
  /** Imported files the scan did not discover, and the listed skills: as the scan passes them to the load model. */
  extras?: LoadExtras;
  /**
   * The text of a repository file the scan did not read (a document an instruction file points
   * at), by repository-relative path, or undefined when there is none. Without it only scanned
   * files are followed.
   */
  read?: (relativePath: string) => string | undefined;
  /**
   * Directives already read, by file and text. Pass the same map to two inventories of mostly the
   * same files (a tree before and after an edit) and the files they share are parsed once.
   */
  cache?: Map<string, Directive[]>;
}

/** How many pointers deep a document may sit below a file the agent loads and still be read. */
export const MAX_POINTER_HOPS = 4;
/**
 * How many pointers deep a base directive may sit and still be compared. Two fewer than
 * {@link MAX_POINTER_HOPS}: a directive that an edit pushes one or two documents further down a
 * chain of pointers is still found on the head side, as on demand, and not reported as lost.
 */
export const BASE_POINTER_HOPS = 2;
/** How many documents outside the scan are read through pointers. */
export const MAX_POINTER_DOCUMENTS = 1000;
/** How many head directives one base directive is compared with before the diff is reported incomplete. */
export const MAX_DIRECTIVE_COMPARISONS = 5_000_000;

const REACH_RANK: Record<DirectiveReach, number> = { always: 2, on_demand: 1, not_loaded: 0 };

/** The agent's name as people write it. */
export function agentLabel(agent: string): string {
  return agent === 'any' ? 'Any agent' : (AGENT_LABELS[agent as AgentId] ?? agent);
}

/** The tool directories whose on-request files (skills, commands, prompts, subagents) one agent owns. */
const ON_REQUEST_OWNERS: ReadonlyArray<[RegExp, readonly string[]]> = [
  [/(?:^|\/)\.claude\//, ['claude-code']],
  [/(?:^|\/)\.github\//, ['copilot']],
  [/(?:^|\/)\.gemini\//, ['gemini-cli']],
  [/(?:^|\/)\.agents\//, ['codex', 'gemini-cli']],
  [/(?:^|\/)\.codex\//, ['codex']],
  [/(?:^|\/)\.cursor\//, ['cursor']],
  [/(?:^|\/)\.windsurf\//, ['windsurf']],
];

function ownsOnRequestFile(agent: string, rel: string): boolean {
  if (agent === 'any') return true;
  for (const [dir, owners] of ON_REQUEST_OWNERS) if (dir.test(rel)) return owners.includes(agent);
  return true;
}

type Pointer = { line: number; target: string };

const POINTER_EXTENSIONS = /\.(?:md|mdc|markdown|txt)$/i;
// Both are written so that a long hostile line is scanned once. A link is read from its "](": the
// text in the brackets is not needed, and a target cannot hold "]". A path starts only after a
// character that cannot be part of one, so each run of path characters is tried from its start alone.
const LINK_TARGET = /\]\(\s*<?([^)\s>\]]+)/g;
const PATH_MENTION = /(?<![\w./\\@-])@?((?:\.{1,2}\/)?(?:[\w.@-]+\/)*[\w.@-]+\.(?:md|mdc|markdown|txt))(?![\w/-])/gi;

/**
 * The documents `content` points at, as repository-relative paths that `exists` accepts: Markdown
 * links, `@path` mentions and written paths to a `.md`, `.mdc`, `.markdown` or `.txt` file, outside
 * code fences. A path is read from the file's own directory first, then from the repository root,
 * the two ways instruction files write them.
 */
function pointersOf(rel: string, content: string, exists: (target: string) => boolean): Pointer[] {
  const out: Pointer[] = [];
  const seen = new Set<string>();
  const dir = path.posix.dirname(rel);
  const resolve = (raw: string): string | undefined => {
    const clean = raw.replace(/[#?].*$/, '').replace(/\\/g, '/');
    if (clean === '' || /^[a-z][a-z0-9+.-]*:/i.test(clean) || clean.startsWith('~') || !POINTER_EXTENSIONS.test(clean)) return undefined;
    const candidates = clean.startsWith('/')
      ? [path.posix.normalize(clean.slice(1))]
      : [path.posix.normalize(path.posix.join(dir, clean)), path.posix.normalize(clean)];
    for (const candidate of candidates) {
      if (candidate.startsWith('..') || candidate === rel) continue;
      if (exists(candidate)) return candidate;
    }
    return undefined;
  };
  for (const fenceLine of scanFencedLines(content)) {
    if (fenceLine.inFence) continue;
    const found: string[] = [];
    for (const m of fenceLine.text.matchAll(LINK_TARGET)) found.push(m[1]!);
    for (const m of fenceLine.text.matchAll(PATH_MENTION)) found.push(m[1]!);
    for (const raw of found) {
      const target = resolve(raw);
      // Once per line: the first line that names a document is the one a reach is reported through.
      if (target === undefined || seen.has(`${fenceLine.lineNumber}\n${target}`)) continue;
      seen.add(`${fenceLine.lineNumber}\n${target}`);
      out.push({ line: fenceLine.lineNumber, target });
    }
  }
  return out;
}

/**
 * A sentence that only sends the reader to a document the same line names: "Read it when a command
 * above fails", "See docs/testing.md for the details". `promptci context optimize` writes such a
 * line for every section it moves. It is not listed as a directive: what it does is make the
 * document reachable, and the reach of the document's own directives already says so.
 */
const POINTER_SENTENCE =
  /^(?:[-*+]\s+)?(?:(?:please|then|also)\s+)?(?:read|see|refer\s+to|consult|open|look\s+at)\s+(?:it|them|this|that|these|those|the\s+(?:file|files|document|documents|doc|docs|guide|page|link|links)|\[|`|<|@|[\w./-]+\.(?:md|mdc|markdown|txt)\b)|\bso\s+read\s+it\s+before\b/i;

type FileReach = AgentReach & { endLine?: number };

/** The texts the inventory was read from, for the comparison's search of a command no heading lists. */
const INVENTORY_TEXTS = new WeakMap<DirectiveInventory, ReadonlyMap<string, string>>();

/** Build the inventory of `input`'s files and of the documents they point at. */
export function buildDirectiveInventory(input: InventoryInput): DirectiveInventory {
  const model: LoadModel = buildLoadModel(input.files, input.aliases ?? [], input.extras ?? {});
  const agents: string[] = model.fallback ? ['any'] : [...model.agents];
  const incomplete: string[] = [];

  // Every text by repository path: scanned files (a link's name reads as its file), then imports.
  const texts = new Map<string, string>();
  for (const f of input.files) texts.set(fileIdPath(f), f.content);
  for (const f of input.extras?.external ?? []) if (!texts.has(fileIdPath(f))) texts.set(fileIdPath(f), f.content);
  const aliasTarget = new Map<string, string>();
  for (const a of input.aliases ?? []) if (a.aliasOf !== undefined) aliasTarget.set(fileIdPath(a), a.aliasOf);

  let documentsRead = 0;
  let documentCapHit = false;
  const missing = new Set<string>();
  /** The text at `rel`, reading a document outside the scan once. */
  const textOf = (rel: string): string | undefined => {
    const known = texts.get(rel);
    if (known !== undefined) return known;
    if (missing.has(rel) || !input.read) return undefined;
    if (documentsRead >= MAX_POINTER_DOCUMENTS) {
      documentCapHit = true;
      return undefined;
    }
    const read = input.read(rel);
    if (read === undefined) {
      missing.add(rel);
      return undefined;
    }
    documentsRead++;
    texts.set(rel, read);
    return read;
  };
  const realName = (rel: string): string => aliasTarget.get(rel) ?? rel;
  const pointerCache = new Map<string, Pointer[]>();
  const pointers = (rel: string): Pointer[] => {
    let held = pointerCache.get(rel);
    if (!held) {
      const text = texts.get(rel) ?? '';
      held = pointersOf(rel, text, (target) => textOf(realName(target)) !== undefined).map((p) => ({ line: p.line, target: realName(p.target) }));
      pointerCache.set(rel, held);
    }
    return held;
  };

  const reachByAgent = new Map<string, Map<string, FileReach>>();
  for (const agent of agents) {
    const reach = new Map<string, FileReach>();
    const set = (rel: string, entry: FileReach): void => {
      if (!reach.has(rel)) reach.set(rel, entry);
    };
    const contexts = model.contexts.filter((c) => model.fallback || c.agent === agent);
    // A session started at the repository root: what the agent holds on every turn.
    for (const ctx of contexts.filter((c) => c.cwd === '')) {
      ctx.files.forEach((f, i) => {
        const endLine = ctx.spans?.[i]?.endLine;
        set(fileIdPath(f), { agent, reach: 'always', how: 'loaded on every turn', ...(endLine !== undefined ? { endLine } : {}) });
      });
      for (const f of ctx.external ?? []) set(fileIdPath(f), { agent, reach: 'always', how: 'imported by a file loaded on every turn' });
    }
    for (const ctx of contexts.filter((c) => c.cwd !== '')) {
      for (const f of [...ctx.files, ...(ctx.external ?? [])]) {
        set(fileIdPath(f), { agent, reach: 'on_demand', how: `loaded when the agent works in ${ctx.cwd}/` });
      }
    }
    for (const session of model.sessions) {
      if (!model.fallback && session.agent !== agent) continue;
      const scoped = [...session.files].map((f) => fileIdPath(f)).sort();
      for (const rel of scoped) set(rel, { agent, reach: 'on_demand', how: 'loaded for some files or directories only' });
    }
    for (const f of input.files) {
      const rel = fileIdPath(f);
      if (isOnDemandFileType(f.fileType) && ownsOnRequestFile(agent, rel)) {
        set(rel, { agent, reach: 'on_demand', how: 'loaded when it is invoked or selected' });
      }
    }
    // A skill under a linked directory (`.claude/skills -> ../.agents/skills`) is the agent's own
    // under the link's name, for the agents documented to follow such links (load-model.ts, #545).
    for (const f of input.extras?.listed ?? []) {
      const name = fileIdPath(f);
      const text = f.realRelativePath ?? name;
      if (text === name || !ownsOnRequestFile(agent, name)) continue;
      if (agent !== 'any' && !FOLLOWS_SKILL_LINKS.has(agent as AgentId)) continue;
      set(text, { agent, reach: 'on_demand', how: `loaded when it is invoked or selected, as ${name}` });
    }
    // Documents the reachable files name, breadth first, so the shortest chain of pointers wins.
    let frontier = [...reach.keys()].sort();
    for (let hop = 1; hop <= MAX_POINTER_HOPS && frontier.length > 0; hop++) {
      const next: string[] = [];
      for (const rel of frontier) {
        const from = reach.get(rel)!;
        for (const pointer of pointers(rel)) {
          if (reach.has(pointer.target)) continue;
          if (from.endLine !== undefined && pointer.line > from.endLine) continue;
          reach.set(pointer.target, { agent, reach: 'on_demand', how: `named in ${rel}:${pointer.line}`, via: { file: rel, line: pointer.line }, hops: hop });
          next.push(pointer.target);
        }
      }
      frontier = next;
    }
    reachByAgent.set(agent, reach);
  }
  const fileReach = (rel: string): FileReach[] =>
    agents.map((agent) => reachByAgent.get(agent)!.get(rel) ?? { agent, reach: 'not_loaded', how: 'not loaded' });
  const plain = (r: FileReach): AgentReach => ({ agent: r.agent, reach: r.reach, how: r.how, ...(r.via ? { via: r.via, hops: r.hops ?? 1 } : {}) });
  const directivesOf = (rel: string, text: string): Directive[] => {
    if (!input.cache) return extractDirectives(rel, text);
    const key = `${rel}\n${text}`;
    let held = input.cache.get(key);
    if (!held) input.cache.set(key, (held = extractDirectives(rel, text)));
    return held;
  };

  // Scanned files first, in path order, then the documents reached through pointers.
  const scanned = new Set(input.files.map((f) => fileIdPath(f)));
  const reached = new Set<string>();
  for (const reach of reachByAgent.values()) for (const rel of reach.keys()) reached.add(rel);
  const order = [...new Set([...scanned, ...reached])].filter((rel) => texts.has(rel)).sort();

  const directives: InventoryDirective[] = [];
  const files: DirectiveInventory['files'] = [];
  const used = new Map<string, string>();
  for (const rel of order) {
    const text = texts.get(rel)!;
    const reach = fileReach(rel);
    files.push({ file: rel, reach: reach.map(plain) });
    used.set(rel, text);
    const pointerLines = new Set(pointers(rel).map((p) => p.line));
    for (const directive of directivesOf(rel, text)) {
      if (directive.kind !== 'command' && pointerLines.has(directive.line) && POINTER_SENTENCE.test(directive.text)) continue;
      directives.push({
        ...directive,
        strength: directiveStrength(directive),
        reach: reach.map((r) =>
          r.endLine !== undefined && directive.line > r.endLine
            ? { agent: r.agent, reach: 'not_loaded' as const, how: `past the size limit ${agentLabel(r.agent)} reads this file up to (line ${r.endLine})` }
            : plain(r),
        ),
      });
    }
  }

  if (documentCapHit) incomplete.push(`More than ${MAX_POINTER_DOCUMENTS} documents are named by the instruction files; the rest were not read.`);

  const inventory: DirectiveInventory = { agents, directives, files, incomplete };
  INVENTORY_TEXTS.set(inventory, used);
  return inventory;
}

// ── Comparison ───────────────────────────────────────────────────────────────

export type DirectiveStatus = 'unchanged' | 'moved' | 'weakened' | 'lost';

/** Statuses a caller can fail on, least severe first: failing on one fails on every later one. */
export const DIRECTIVE_FAIL_LEVELS = ['moved', 'weakened', 'lost'] as const;
export type DirectiveFailLevel = (typeof DIRECTIVE_FAIL_LEVELS)[number];

/** Where a directive stands on one side of the comparison. */
export interface DirectivePlace {
  file: string;
  line: number;
  heading: string | null;
  kind: DirectiveKind;
  strength: 'strong' | 'soft';
  text: string;
  reach: AgentReach[];
}

export interface DirectiveMatch {
  /** `same_text`: equal once normalized. `reworded`: most words shared. `command`: the same command line, in a rule or in code. */
  how: 'same_text' | 'reworded' | 'command';
  /** Share of the two texts' words that both have, 0 to 1. */
  similarity: number;
  /** Commands, paths and flags both name. */
  sharedTokens: string[];
  /** The match in words. */
  explanation: string;
}

export interface DirectiveChange {
  status: DirectiveStatus;
  /** Every change that applies, most severe first; empty when `unchanged`. */
  changes: DirectiveFailLevel[];
  before: DirectivePlace;
  /** Other places the base side states the same text. */
  beforeCopies?: Array<{ file: string; line: number }>;
  /** The closest text on the head side; absent when nothing reads like the base directive. */
  after?: DirectivePlace;
  match?: DirectiveMatch;
  /** One entry per agent that could reach the directive on the base side. */
  agents: Array<{ agent: string; before: DirectiveReach; after: DirectiveReach; status: 'unchanged' | 'moved' | 'lost' }>;
  /** Why it has this status, in words. */
  reason: string;
}

export interface DirectiveDiff {
  /** The agents of the base side: the ones a directive can be lost for. */
  agents: string[];
  summary: { unchanged: number; moved: number; weakened: number; lost: number; added: number };
  /** Every base directive some agent could reach, most severe status first, then by file and line. */
  directives: DirectiveChange[];
  /** Head directives that match no base directive. */
  added: DirectivePlace[];
  incomplete: string[];
}

/** Words that carry a rule's force or grammar, not its subject: left out when two texts are compared. */
const COMPARE_STOP = new Set(
  (
    'a an the this that these those it its your our their you we they i to of in on at by for from with into as and or but so ' +
    'is are be been being was were am do does did done not no never always must shall should ought may might can could will would ' +
    "need needs have has had don't dont doesn't cannot can't won't shouldn't mustn't isn't aren't " +
    'please avoid prefer consider try ensure sure make every each all any only also just then if when where possible ideally ' +
    'preferably generally usually typically required expected supposed allowed permitted'
  ).split(' '),
);

/** A word without its ending, so "committing", "commits" and "committed" compare equal. Words with marks (paths, flags) are kept. */
function stem(word: string): string {
  if (!/^[a-z]+$/.test(word) || word.length < 4) return word;
  let w = word;
  if (w.endsWith('ies') && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2);
  else if (/(?:s|x|z|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  // "committ" -> "commit", "runn" -> "run".
  if (w.length > 3 && w[w.length - 1] === w[w.length - 2] && !/[aeiouls]$/.test(w)) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1);
  return w;
}

type Compared = { directive: InventoryDirective; text: string; words: Set<string>; tokens: Set<string>; negative: boolean };

/** Characters that take no space and show nothing (zero-width spaces and joiners, direction marks): text with and without them compares equal. */
const INVISIBLE = /\p{Cf}/gu;

function compared(directive: InventoryDirective): Compared {
  const text = directive.normalized.replace(INVISIBLE, '');
  const words = new Set<string>();
  for (const word of text.split(' ')) if (word !== '' && !COMPARE_STOP.has(word)) words.add(stem(word));
  return {
    directive,
    text,
    words,
    tokens: new Set(directive.tokens.map((t) => t.toLowerCase().replace(INVISIBLE, ''))),
    negative: directive.kind === 'must_not' || directive.kind === 'should_not',
  };
}

/**
 * Whether command `now` reads as an edit of command `before`: a spelling fix ("pnpm tset" to
 * "pnpm test") or one word changed ("yarn test" to "pnpm test"), never a wholly different line.
 */
function editedCommand(before: string, now: string): boolean {
  if (before.length > 200 || now.length > 200) return false;
  if (Math.abs(before.length - now.length) <= EDITED_COMMAND_DISTANCE && damerauLevenshtein(before, now) <= EDITED_COMMAND_DISTANCE) return true;
  const a = before.split(/\s+/);
  const b = now.split(/\s+/);
  if (a.length !== b.length || a.length < 2) return false;
  let differing = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) differing++;
  return differing === 1;
}

const REWORD_SIMILARITY = 0.6;
const REWORD_SIMILARITY_WITH_TOKEN = 0.5;
/** For a directive edited where it stands: same file and heading, and text the base does not state elsewhere. */
const EDITED_IN_PLACE_SIMILARITY = 0.4;
/** A command edited where it stands may differ by a spelling fix ("pnpm tset" to "pnpm test", "npm test" to "pnpm test") or by one word. */
const EDITED_COMMAND_DISTANCE = 2;

function percent(n: number): string {
  return `${Math.round(n * 100)}%`;
}

function tokenList(tokens: readonly string[]): string {
  return tokens.map((t) => `\`${t}\``).join(', ');
}

/**
 * Whether head directive `h` reads like base directive `b`, and why. `inPlace` is set when `h`
 * stands where `b` stood (same file and heading) and its text is not another base directive's: an
 * edit of `b`, so fewer shared words are asked for.
 */
function matchOf(b: Compared, h: Compared, inPlace: boolean): DirectiveMatch | undefined {
  if (b.negative !== h.negative) return undefined;
  const shared = [...b.tokens].filter((t) => h.tokens.has(t));
  if (b.text === h.text) {
    return { how: 'same_text', similarity: 1, sharedTokens: shared, explanation: 'the same text' };
  }
  if (b.directive.kind === 'command') {
    // The command line itself, in another command listing or inside a rule ("Run `pnpm test` before ...").
    const command = commandText(b.directive);
    const lower = command.toLowerCase().replace(INVISIBLE, '');
    if ([...h.tokens].some((t) => t === lower || t.startsWith(`${lower} `))) {
      return { how: 'command', similarity: 1, sharedTokens: [command], explanation: `names the same command, ${tokenList([command])}` };
    }
    if (!inPlace || h.directive.kind !== 'command') return undefined;
    const now = commandText(h.directive);
    if (!editedCommand(lower, now.toLowerCase().replace(INVISIBLE, ''))) return undefined;
    return { how: 'command', similarity: 1, sharedTokens: [], explanation: `edited in place: ${tokenList([command])} became ${tokenList([now])}` };
  }
  if (h.directive.kind === 'command') return undefined;
  let both = 0;
  for (const word of b.words) if (h.words.has(word)) both++;
  const union = b.words.size + h.words.size - both;
  if (union === 0) return undefined;
  const similarity = both / union;
  const bar = shared.length > 0 ? REWORD_SIMILARITY_WITH_TOKEN : REWORD_SIMILARITY;
  if (similarity >= bar) {
    const explanation =
      shared.length > 0
        ? `reworded: ${percent(similarity)} of the words are shared and both name ${tokenList(shared)}`
        : `reworded: ${percent(similarity)} of the words are shared`;
    return { how: 'reworded', similarity, sharedTokens: shared, explanation };
  }
  if (!inPlace || similarity < EDITED_IN_PLACE_SIMILARITY) return undefined;
  return { how: 'reworded', similarity, sharedTokens: shared, explanation: `edited in place: ${percent(similarity)} of the words are shared, under the same heading of the same file` };
}

/** The command line of a `command` directive: its first token (a list item's text also holds the description). */
function commandText(d: Directive): string {
  return d.tokens[0] ?? d.text;
}

function placeOf(d: InventoryDirective): DirectivePlace {
  return { file: d.file, line: d.line, heading: d.heading, kind: d.kind, strength: d.strength, text: d.text, reach: d.reach };
}

/** Whether `agent` reaches a base directive closely enough for it to be compared: at most {@link BASE_POINTER_HOPS} pointers away. */
function comparedFor(reach: readonly AgentReach[], agent: string): boolean {
  const entry = reach.find((r) => r.agent === agent) ?? reach.find((r) => r.agent === 'any');
  return entry !== undefined && entry.reach !== 'not_loaded' && (entry.hops ?? 0) <= BASE_POINTER_HOPS;
}

function reachFor(reach: readonly AgentReach[], agent: string): DirectiveReach {
  // The fallback's `any` stands for every agent, on either side.
  const entry = reach.find((r) => r.agent === agent) ?? reach.find((r) => r.agent === 'any');
  if (entry) return entry.reach;
  if (agent !== 'any') return 'not_loaded';
  return reach.reduce<DirectiveReach>((best, r) => (REACH_RANK[r.reach] > REACH_RANK[best] ? r.reach : best), 'not_loaded');
}

const STATUS_ORDER: Record<DirectiveStatus, number> = { lost: 0, weakened: 1, moved: 2, unchanged: 3 };

/** Compare the base inventory with the head inventory. See the module comment for the statuses. */
export function diffDirectiveInventories(base: DirectiveInventory, head: DirectiveInventory): DirectiveDiff {
  const incomplete = [...base.incomplete.map((m) => `Base: ${m}`), ...head.incomplete.map((m) => `Head: ${m}`)];
  const headCompared = head.directives.map(compared);
  const headTexts = INVENTORY_TEXTS.get(head) ?? new Map<string, string>();

  // Head directives by word and by token, so a base directive meets only those that share one.
  const byKey = new Map<string, number[]>();
  headCompared.forEach((h, i) => {
    for (const key of new Set([...h.words, ...h.tokens, `=${h.text}`])) {
      const list = byKey.get(key);
      if (list) list.push(i);
      else byKey.set(key, [i]);
    }
  });

  const commandsAt = new Map<string, number[]>();
  headCompared.forEach((h, i) => {
    if (h.directive.kind !== 'command') return;
    const key = `${h.directive.file}\n${h.directive.heading ?? ''}`;
    const list = commandsAt.get(key);
    if (list) list.push(i);
    else commandsAt.set(key, [i]);
  });

  // One entry per rule the base states, however many files repeat it.
  type Group = { first: Compared; copies: InventoryDirective[] };
  const groups = new Map<string, Group>();
  for (const directive of base.directives) {
    if (!base.agents.some((agent) => comparedFor(directive.reach, agent))) continue;
    const key = `${directive.kind === 'must_not' || directive.kind === 'should_not' ? '-' : '+'}${directive.kind === 'command' ? 'c' : 'r'}${directive.normalized}`;
    const held = groups.get(key);
    if (held) held.copies.push(directive);
    else groups.set(key, { first: compared(directive), copies: [directive] });
  }

  // Text the base states somewhere: a head directive with such text is that rule, not an edit of another.
  const baseTexts = new Set(base.directives.map((d) => d.normalized.replace(INVISIBLE, '')));
  const sameSpot = (b: InventoryDirective, h: InventoryDirective): boolean => b.file === h.file && b.heading === h.heading;

  const matchedHead = new Set<number>();
  let written: Map<string, DirectivePlace> | undefined;
  const changes: DirectiveChange[] = [];
  let comparisons = 0;
  let capped = false;

  for (const group of groups.values()) {
    if (capped) break;
    const b = group.first;
    // The base reach of the rule: the best any copy has, per agent.
    const judged = base.agents.filter((agent) => group.copies.some((c) => comparedFor(c.reach, agent)));
    const beforeReach = (agent: string): DirectiveReach =>
      group.copies.reduce<DirectiveReach>((best, c) => {
        const r = reachFor(c.reach, agent);
        return REACH_RANK[r] > REACH_RANK[best] ? r : best;
      }, 'not_loaded');
    // Shown as the copy that loads most broadly.
    const shown = [...group.copies].sort(
      (x, y) => judged.reduce((sum, a) => sum + REACH_RANK[reachFor(y.reach, a)] - REACH_RANK[reachFor(x.reach, a)], 0),
    )[0]!;

    const strongBefore = group.copies.some((c) => c.strength === 'strong');
    const matches: Array<{ place: DirectivePlace; match: DirectiveMatch }> = [];
    const meet = (indexes: Iterable<number>): void => {
      for (const i of indexes) {
        if (++comparisons > MAX_DIRECTIVE_COMPARISONS) {
          capped = true;
          return;
        }
        const h = headCompared[i]!;
        const inPlace = !baseTexts.has(h.text) && group.copies.some((c) => sameSpot(c, h.directive));
        const match = matchOf(b, h, inPlace);
        if (!match) continue;
        matchedHead.add(i);
        matches.push({ place: placeOf(h.directive), match });
      }
    };
    // The same text first. When it is still there, as firm and loaded as broadly for every agent,
    // nothing else can change the status, and the rewordings are not looked for: the usual case,
    // and the one that keeps a large repository cheap.
    const same = byKey.get(`=${b.text}`) ?? [];
    meet(same);
    const kept =
      matches.length > 0 &&
      (!strongBefore || matches.some((m) => m.place.strength === 'strong' && judged.some((a) => reachFor(m.place.reach, a) !== 'not_loaded'))) &&
      judged.every((a) => matches.some((m) => REACH_RANK[reachFor(m.place.reach, a)] >= REACH_RANK[beforeReach(a)]));
    if (!kept && !capped) {
      const candidates = new Set<number>();
      for (const key of [...b.words, ...b.tokens]) for (const i of byKey.get(key) ?? []) candidates.add(i);
      // A command with a spelling fix shares no whole token with its base: meet the commands that stand where it stood.
      if (b.directive.kind === 'command') {
        for (const copy of group.copies) for (const i of commandsAt.get(`${copy.file}\n${copy.heading ?? ''}`) ?? []) candidates.add(i);
      }
      for (const i of same) candidates.delete(i);
      meet([...candidates].sort((x, y) => x - y));
    }
    if (capped) break;

    // A command that no heading lists any more, but that a head file still writes in code.
    if (matches.length === 0 && b.directive.kind === 'command') {
      written ??= writtenCommands(head, headTexts);
      const command = commandText(b.directive);
      const place = written.get(command.toLowerCase());
      if (place) {
        matches.push({
          place: { ...place, text: command },
          match: {
            how: 'command',
            similarity: 1,
            sharedTokens: [command],
            explanation: `the command ${tokenList([command])} is still written there, outside a command-like heading`,
          },
        });
      }
    }

    const rank = (m: { place: DirectivePlace; match: DirectiveMatch }): number =>
      judged.reduce((sum, a) => sum + REACH_RANK[reachFor(m.place.reach, a)], 0);
    matches.sort(
      (x, y) =>
        rank(y) - rank(x) ||
        (x.place.strength === y.place.strength ? 0 : x.place.strength === 'strong' ? -1 : 1) ||
        y.match.similarity - x.match.similarity ||
        (x.place.file < y.place.file ? -1 : x.place.file > y.place.file ? 1 : x.place.line - y.place.line),
    );
    const best = matches[0];

    const agents = judged.map((agent) => {
      const before = beforeReach(agent);
      const after = matches.reduce<DirectiveReach>((top, m) => {
        const r = reachFor(m.place.reach, agent);
        return REACH_RANK[r] > REACH_RANK[top] ? r : top;
      }, 'not_loaded');
      const status: 'unchanged' | 'moved' | 'lost' = after === 'not_loaded' ? 'lost' : before === 'always' && after === 'on_demand' ? 'moved' : 'unchanged';
      return { agent, before, after, status };
    });
    const reachable = matches.filter((m) => judged.some((a) => reachFor(m.place.reach, a) !== 'not_loaded'));
    const found: DirectiveFailLevel[] = [];
    if (agents.some((a) => a.status === 'lost')) found.push('lost');
    if (strongBefore && reachable.length > 0 && reachable.every((m) => m.place.strength === 'soft')) found.push('weakened');
    if (agents.some((a) => a.status === 'moved')) found.push('moved');
    const status: DirectiveStatus = found[0] ?? 'unchanged';

    const beforeCopies = group.copies.filter((c) => c !== shown).map((c) => ({ file: c.file, line: c.line }));
    changes.push({
      status,
      changes: found,
      before: placeOf(shown),
      ...(beforeCopies.length > 0 ? { beforeCopies } : {}),
      ...(best ? { after: best.place, match: best.match } : {}),
      agents,
      reason: reasonFor(status, found, placeOf(shown), best, agents),
    });
  }
  if (capped) {
    incomplete.push(`More than ${MAX_DIRECTIVE_COMPARISONS} comparisons were needed; the base directives after that were not compared.`);
  }

  changes.sort(
    (x, y) =>
      STATUS_ORDER[x.status] - STATUS_ORDER[y.status] ||
      (x.before.file < y.before.file ? -1 : x.before.file > y.before.file ? 1 : x.before.line - y.before.line),
  );
  // New on the head side, within the depth the base side is compared at.
  const added = capped
    ? []
    : headCompared
        .filter((h, i) => !matchedHead.has(i) && head.agents.some((agent) => comparedFor(h.directive.reach, agent)))
        .map((h) => placeOf(h.directive));
  const count = (status: DirectiveStatus): number => changes.filter((c) => c.status === status).length;
  return {
    agents: [...base.agents],
    summary: { unchanged: count('unchanged'), moved: count('moved'), weakened: count('weakened'), lost: count('lost'), added: added.length },
    directives: changes,
    added,
    incomplete,
  };
}

/** How many leading words of a line of code are indexed: `pnpm lint --fix` is found by `pnpm lint`. */
const WRITTEN_COMMAND_WORDS = 6;

/**
 * Every line of a code fence and every code span of the head files, by its text and by each
 * shorter run of its leading words, lower-cased, with the place that writes it. Where several
 * files write the same code, the place the most agents reach is kept. Built once for a
 * comparison, in one pass over the text.
 */
function writtenCommands(head: DirectiveInventory, texts: ReadonlyMap<string, string>): Map<string, DirectivePlace> {
  const index = new Map<string, DirectivePlace>();
  const ranks = new Map<string, number>();
  for (const { file, reach } of head.files) {
    const text = texts.get(file);
    if (text === undefined) continue;
    const rank = reach.reduce((sum, r) => sum + REACH_RANK[r.reach], 0);
    const add = (code: string, line: number): void => {
      const words = code.trim().toLowerCase().split(/\s+/, WRITTEN_COMMAND_WORDS + 1);
      if (words[0] === '') return;
      for (let n = Math.min(words.length, WRITTEN_COMMAND_WORDS); n >= 1; n--) {
        const key = words.slice(0, n).join(' ');
        if ((ranks.get(key) ?? -1) >= rank) continue;
        ranks.set(key, rank);
        index.set(key, { file, line, heading: null, kind: 'command', strength: 'strong', text: key, reach });
      }
    };
    for (const line of scanFencedLines(text)) {
      if (line.kind === 'content') add(line.text.trim().replace(/^[$%]\s+/, ''), line.lineNumber);
      else if (line.kind === 'text' && line.text.includes('`')) {
        const parts = line.text.split('`');
        // Odd parts sit between two ticks; a last odd part has no closing tick.
        for (let i = 1; i < parts.length - 1; i += 2) add(parts[i]!, line.lineNumber);
      }
    }
  }
  return index;
}

function reasonFor(
  status: DirectiveStatus,
  found: readonly DirectiveFailLevel[],
  before: DirectivePlace,
  best: { place: DirectivePlace; match: DirectiveMatch } | undefined,
  agents: DirectiveChange['agents'],
): string {
  const names = (wanted: 'moved' | 'lost'): string => agents.filter((a) => a.status === wanted).map((a) => agentLabel(a.agent)).join(', ');
  const where = best ? `${best.place.file}:${best.place.line}` : '';
  const parts: string[] = [];
  if (found.includes('lost')) {
    parts.push(
      best
        ? `${names('lost')} could reach it before. The closest text now, at ${where} (${best.match.explanation}), is in a file not loaded for ${names('lost')}.`
        : 'No directive on the head side reads like it.',
    );
  }
  if (found.includes('weakened') && best) {
    parts.push(`The base states it firmly; the head, at ${where}, states it as a preference.`);
  }
  if (found.includes('moved') && best) {
    const via = best.place.reach.find((r) => r.via);
    parts.push(`It was loaded on every turn and is now read only on demand (${names('moved')}), at ${where}` + (via ? `, ${via.how}.` : '.'));
  }
  if (status === 'unchanged' && best) {
    const samePlace = best.place.file === before.file && best.place.line === before.line;
    parts.push(best.match.how === 'same_text' ? (samePlace ? 'The same text in the same place.' : `The same text, at ${where}.`) : `Kept at ${where}: ${best.match.explanation}.`);
  }
  return parts.join(' ');
}
