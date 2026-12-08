/**
 * The loader table (pcic-k1t3.2): what each coding agent surface loads from a
 * repository, in which order, with which limits, and what it ignores. One row
 * per surface, each with the vendor pages it was read from and the day it was
 * last checked, the same pattern as the model price table and the provenance
 * records (provenance/).
 *
 * The load model (load-model.ts) is the executable half: it decides which files
 * an agent holds in one session. This table is the documented half: the facts
 * the model and the loader findings rest on, in a shape a dashboard can show
 * ("what this agent sees") and a re-verification job can walk. Where the two
 * share a number (Codex's 32 KiB) the model imports it from here.
 *
 * Plain data. Nothing here reads the clock or the network: `checkedOn` and each
 * source's `readOn` are the days a person or an agent read the page, and
 * {@link loaderTableDateProblems} takes "today" as an argument (the weekly
 * provenance job passes the real date; tests pass a fixed one).
 *
 * {@link LOADER_TABLE_REVISION} changes whenever a row does, so a hosted
 * consumer can re-evaluate every installed repository when a vendor ships a
 * loader change (pcic-k1t3.4: format migrations re-run on a table change).
 */

import { createHash } from 'node:crypto';
import type { AgentId } from './load-model.js';
import type { ProvenanceSource } from './provenance/types.js';
import { PROVENANCE_MAX_AGE_DAYS, daysSince } from './provenance/check.js';

/** One agent surface. Two surfaces of one product (Cursor and Bugbot, Copilot's agent and its code review) load differently. */
export type LoaderSurface =
  | 'claude-code'
  | 'codex'
  | 'copilot-agent'
  | 'copilot-review'
  | 'gemini-cli'
  | 'cursor'
  | 'bugbot'
  | 'windsurf'
  | 'junie';

export type LoaderLimit = {
  /** The setting or rule, as the vendor names it. */
  name: string;
  value: number;
  unit: 'bytes' | 'characters' | 'lines';
  /** What happens past it, in the vendor's terms. */
  behaviour: string;
};

export type LoaderRow = {
  surface: LoaderSurface;
  label: string;
  /** The load model's agent this surface maps to, when it has one. */
  agent?: AgentId;
  /** Files and paths it loads, repo-relative globs. */
  loads: readonly string[];
  /** Precedence and merge rules, one sentence each. */
  precedence: readonly string[];
  limits: readonly LoaderLimit[];
  /** Paths it does not load, and why. */
  ignored: ReadonlyArray<{ pattern: string; note: string }>;
  /** Which side of a pull request it reads its instructions from, when the vendor says. */
  readsFrom?: 'head-branch' | 'base-branch';
  /** Something the row's reader should know that is not a load rule (a product rename, a claim left out). */
  caveat?: string;
  /** `YYYY-MM-DD` the row was last checked against its sources. */
  checkedOn: string;
  /** Pages read for the row; at least one `supports`. */
  sources: readonly ProvenanceSource[];
};

const CHECKED = '2026-12-08';

const page = (url: string, title: string, note: string): ProvenanceSource => ({
  url,
  title,
  readOn: CHECKED,
  stance: 'supports',
  note,
});

/** Codex's default `project_doc_max_bytes`: the combined AGENTS.md chain it reads. */
export const CODEX_PROJECT_DOC_MAX_BYTES = 32 * 1024;
/** Bugbot truncates each rule file it includes in a review at this many characters. */
export const BUGBOT_RULE_MAX_CHARS = 30_000;
/** Claude Code skips (does not load) a memory file over this many bytes. */
export const CLAUDE_MEMORY_SKIP_BYTES = 4 * 1024 * 1024;

export const LOADER_TABLE: readonly LoaderRow[] = [
  {
    surface: 'claude-code',
    label: 'Claude Code',
    agent: 'claude-code',
    loads: ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md', '**/CLAUDE.md (when Claude reads a file there)', '.claude/rules/**/*.md', 'AGENTS.md (only without a CLAUDE.md, or when imported)'],
    precedence: [
      'Reads AGENTS.md only when there is no CLAUDE.md in the working directory or above it; an `@AGENTS.md` import in CLAUDE.md loads it beside CLAUDE.md.',
      'Expands `@path` imports up to four hops.',
    ],
    limits: [{ name: 'memory file size', value: CLAUDE_MEMORY_SKIP_BYTES, unit: 'bytes', behaviour: 'a file over the limit is skipped, not truncated' }],
    ignored: [{ pattern: 'AGENTS.md', note: 'not read when a CLAUDE.md exists in the working directory or above it, unless imported' }],
    checkedOn: CHECKED,
    sources: [
      page(
        'https://code.claude.com/docs/en/memory',
        'Claude Code: Memory',
        'Says Claude reads AGENTS.md only when there is no CLAUDE.md in the working directory or above it, that an @AGENTS.md import loads it, and that it skips a file over 4 MiB.',
      ),
    ],
  },
  {
    surface: 'codex',
    label: 'Codex',
    agent: 'codex',
    loads: ['AGENTS.override.md', 'AGENTS.md', '**/AGENTS.override.md', '**/AGENTS.md'],
    precedence: [
      'From the project root down to the working directory, one file per directory: AGENTS.override.md, else AGENTS.md.',
      'Files are concatenated root first.',
    ],
    limits: [
      {
        name: 'project_doc_max_bytes',
        value: CODEX_PROJECT_DOC_MAX_BYTES,
        unit: 'bytes',
        behaviour: 'stops adding files once the combined size reaches the limit (32 KiB by default)',
      },
    ],
    ignored: [{ pattern: 'AGENTS.md', note: 'not read in a directory that has an AGENTS.override.md' }],
    caveat: 'The page does not say whether Codex warns when it stops adding files; PromptCI does not claim either way.',
    checkedOn: CHECKED,
    sources: [
      page(
        'https://learn.chatgpt.com/docs/agent-configuration/agents-md',
        'OpenAI Codex: Custom instructions with AGENTS.md (developers.openai.com redirects here)',
        'Says Codex checks AGENTS.override.md then AGENTS.md per directory and stops adding files once the combined size reaches project_doc_max_bytes, 32 KiB by default.',
      ),
    ],
  },
  {
    surface: 'copilot-agent',
    label: 'Copilot cloud agent',
    agent: 'copilot',
    loads: ['.github/copilot-instructions.md', '.github/instructions/**/*.instructions.md (by applyTo)', 'AGENTS.md (nearest)', 'CLAUDE.md or GEMINI.md (root, as an alternative)'],
    precedence: [
      'Path-specific .instructions.md files apply to the files their applyTo glob matches.',
      'Agent instructions are the nearest AGENTS.md, or alternatively a single CLAUDE.md or GEMINI.md in the repository root.',
    ],
    limits: [],
    ignored: [{ pattern: '.github/instructions/**/*.md', note: 'a file there whose name does not end in .instructions.md is not loaded' }],
    checkedOn: CHECKED,
    sources: [
      page(
        'https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/add-custom-instructions/add-repository-instructions',
        'GitHub Docs: Adding repository custom instructions for GitHub Copilot',
        'Lists copilot-instructions.md, NAME.instructions.md with applyTo, AGENTS.md anywhere in the repository and a single root CLAUDE.md or GEMINI.md as agent instructions.',
      ),
    ],
  },
  {
    surface: 'copilot-review',
    label: 'Copilot code review',
    agent: 'copilot',
    loads: ['.github/copilot-instructions.md', '.github/instructions/**/*.instructions.md (by applyTo)', 'AGENTS.md'],
    precedence: ['Reads repository custom instructions, agent instructions and agent skills from the pull request head branch.'],
    limits: [],
    ignored: [],
    readsFrom: 'head-branch',
    caveat: 'Neither page says from which branch Copilot code review reads REVIEW.md, CLAUDE.md or GEMINI.md; no character limit for code review is stated.',
    checkedOn: CHECKED,
    sources: [
      page(
        'https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/add-custom-instructions/add-repository-instructions',
        'GitHub Docs: Adding repository custom instructions for GitHub Copilot',
        'Says Copilot reads repository custom instructions, agent instructions and agent skills from the head branch.',
      ),
      page(
        'https://blog.github.com/changelog/2026-06-18-copilot-code-review-agents-md-support-and-ui-improvements/',
        'GitHub changelog 2026-06-18: Copilot code review AGENTS.md support (github.blog redirects here)',
        'Says Copilot code review now supports repository-level AGENTS.md files read from the repository root.',
      ),
    ],
  },
  {
    surface: 'gemini-cli',
    label: 'Gemini CLI',
    agent: 'gemini-cli',
    loads: ['GEMINI.md', '**/GEMINI.md (just in time)', 'AGENTS.md (only when listed in context.fileName)'],
    precedence: ['Loads context files hierarchically: global, the workspace and its parent directories, then just-in-time files.', 'Expands `@file` imports.'],
    limits: [],
    ignored: [{ pattern: 'AGENTS.md', note: 'read only when settings list it in context.fileName' }],
    caveat: 'The page carries a banner: Gemini CLI was replaced by Antigravity CLI on 2026-06-18 for unpaid-tier and Google One users.',
    checkedOn: CHECKED,
    sources: [
      page(
        'https://geminicli.com/docs/cli/gemini-md/',
        'Gemini CLI: GEMINI.md',
        'Names GEMINI.md as the default context file, describes hierarchical loading and shows context.fileName listing AGENTS.md.',
      ),
    ],
  },
  {
    surface: 'cursor',
    label: 'Cursor',
    agent: 'cursor',
    loads: ['.cursor/rules/**/*.mdc', 'AGENTS.md', '**/AGENTS.md'],
    precedence: ['A rule applies by its frontmatter: alwaysApply, globs, or description (the agent decides).'],
    limits: [],
    ignored: [{ pattern: '.cursor/rules/**/*.md', note: 'a plain .md file in .cursor/rules is ignored by the rules system; the Terminal UI does read .md rules' }],
    caveat: 'cursor.com/docs/rules redirects to docs.grok.com (Grok Build branding); the page no longer mentions .cursorrules, so PromptCI does not claim it is ignored.',
    checkedOn: CHECKED,
    sources: [
      page(
        'https://docs.grok.com/build/agents-window/rules',
        'Rules (cursor.com/docs/rules redirects here; Grok Build docs)',
        'Says project rules must use the .mdc extension, a plain .md file in .cursor/rules is ignored by the rules system, and AGENTS.md is supported in the root and subdirectories.',
      ),
    ],
  },
  {
    surface: 'bugbot',
    label: 'Cursor Bugbot',
    loads: ['.cursor/BUGBOT.md', '**/.cursor/BUGBOT.md (upward from changed files)', 'rule files a BUGBOT.md links to'],
    precedence: ['Always includes the root .cursor/BUGBOT.md and any found traversing upward from changed files.'],
    limits: [{ name: 'rule file', value: BUGBOT_RULE_MAX_CHARS, unit: 'characters', behaviour: 'each rule is truncated at 30,000 characters in a review' }],
    ignored: [
      { pattern: '.cursor/rules/**', note: 'project rules do not apply to Bugbot runs unless a .cursor/BUGBOT.md links to them' },
      { pattern: '**/BUGBOT.md', note: 'a BUGBOT.md outside a .cursor/ directory is not looked for' },
    ],
    readsFrom: 'head-branch',
    caveat: 'The linked rule files are read from the pull request head commit; .cursor/config/bugbot.yaml is read from the base branch.',
    checkedOn: CHECKED,
    sources: [
      page(
        'https://docs.grok.com/build/agents-window/bugbot',
        'Bugbot (cursor.com/docs/bugbot redirects here; Grok Build docs)',
        'Says Bugbot includes the root .cursor/BUGBOT.md and those upward from changed files, ignores .cursor/rules unless linked, and truncates each rule at 30,000 characters.',
      ),
    ],
  },
  {
    surface: 'windsurf',
    label: 'Windsurf / Devin Local',
    agent: 'windsurf',
    loads: ['.devin/rules/*.md', '.devin/global_rules.md', '.windsurf/rules/*.md', '.windsurf/global_rules.md', '.windsurfrules', 'AGENTS.md'],
    precedence: ['The legacy .windsurf files and AGENTS.md are imported by default and read as always-on rules.'],
    limits: [],
    ignored: [],
    caveat: 'No character limit is stated on the page read; the 6,000 and 12,000 character figures from earlier notes are not encoded.',
    checkedOn: CHECKED,
    sources: [
      page(
        'https://docs.devin.ai/desktop/cascade/memories',
        'Devin Local: Memories and rules (docs.windsurf.com redirects here)',
        'Says the legacy .windsurf/rules/*.md, .windsurf/global_rules.md and .windsurfrules files are imported by default and AGENTS.md is read as always-on.',
      ),
    ],
  },
  {
    surface: 'junie',
    label: 'Junie',
    agent: 'junie',
    loads: ['.junie/AGENTS.md', 'AGENTS.md with .junie/playbook.md and .junie/rules/*.md', '.junie/guidelines.md or .junie/guidelines/ (legacy)'],
    precedence: [
      'Reads .junie/AGENTS.md; else the root AGENTS.md with the playbook and rules; else the legacy .junie/guidelines.md file or folder.',
    ],
    limits: [],
    ignored: [{ pattern: '.junie/guidelines.md', note: 'the legacy guidelines are the last step of the lookup, after .junie/AGENTS.md and the root AGENTS.md' }],
    caveat: 'The page gives a lookup order, not an explicit "only when the earlier files are missing"; PromptCI says the legacy file may not be read.',
    checkedOn: CHECKED,
    sources: [
      page(
        'https://junie.jetbrains.com/docs/guidelines-and-memory.html',
        'Junie docs: Guidelines and memory',
        'Gives the lookup order .junie/AGENTS.md, root AGENTS.md, then the legacy .junie/guidelines.md, which is still supported.',
      ),
    ],
  },
];

/**
 * A content hash of the table: changes whenever any row does, and never otherwise.
 * A consumer stores it and re-evaluates installs when it moves.
 */
export const LOADER_TABLE_REVISION: string = createHash('sha256').update(JSON.stringify(LOADER_TABLE)).digest('hex').slice(0, 12);

/** The row for a surface. */
export function loaderRow(surface: LoaderSurface): LoaderRow {
  return LOADER_TABLE.find((r) => r.surface === surface)!;
}

/**
 * Structure and age problems on `today` (`YYYY-MM-DD`): a row with no supporting
 * source, a malformed or future date, or a row checked more than
 * PROVENANCE_MAX_AGE_DAYS (90) days ago. Empty when the table is current.
 */
export function loaderTableDateProblems(rows: readonly LoaderRow[], today: string): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.surface)) problems.push(`${row.surface}: duplicate row`);
    seen.add(row.surface);
    if (!row.sources.some((s) => s.stance === 'supports')) problems.push(`${row.surface}: no supporting source`);
    const age = daysSince(row.checkedOn, today);
    if (age === undefined) problems.push(`${row.surface}: checkedOn "${row.checkedOn}" is not a YYYY-MM-DD date`);
    else if (age < 0) problems.push(`${row.surface}: checkedOn ${row.checkedOn} is after ${today}`);
    else if (age > PROVENANCE_MAX_AGE_DAYS) {
      const urls = [...new Set(row.sources.map((s) => s.url))].join(', ');
      problems.push(`${row.surface}: loader row checked ${age} days ago (${row.checkedOn}), over ${PROVENANCE_MAX_AGE_DAYS}; re-read ${urls}`);
    }
    for (const s of row.sources) {
      const read = daysSince(s.readOn, today);
      if (read === undefined || read < 0) problems.push(`${row.surface}: source ${s.url} has a bad readOn "${s.readOn}"`);
    }
  }
  return problems;
}
