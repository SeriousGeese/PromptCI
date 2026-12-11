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
  | 'copilot-vscode'
  | 'gemini-cli'
  | 'agy'
  | 'cursor'
  | 'bugbot'
  | 'windsurf'
  | 'junie';

export type LoaderLimit = {
  /** The setting or rule, as the vendor names it. */
  name: string;
  value: number;
  unit: 'bytes' | 'characters' | 'lines' | 'tokens';
  /** What happens past it, in the vendor's terms. */
  behaviour: string;
};

/**
 * What the vendor documents about one way of keeping content from the agent.
 * `honoured`: the docs say it applies (with `appliesTo` saying to what). `not-honoured`:
 * the docs say it does not. `undocumented`: the pages read are silent; nothing is claimed.
 */
export type LoaderContentIgnore = {
  /** The file or rule: `.gitignore`, `.geminiignore`, `permissions.deny Read(...)`. */
  mechanism: string;
  status: 'honoured' | 'not-honoured' | 'undocumented';
  /** What it keeps the content out of, in the vendor's terms (indexing, the @ picker, tool reads). */
  appliesTo?: string;
  note?: string;
};

export type LoaderSettingsFile = {
  scope: 'managed' | 'system' | 'user' | 'project' | 'local' | 'workspace' | 'repository';
  /** A path (`~` is the home directory, others repo-relative), or a description when it is not a file. */
  location: string;
  /** Whether the docs say the file is meant to be committed (`undefined`: they do not say). */
  shared?: boolean;
};

export type LoaderSettings = {
  files: readonly LoaderSettingsFile[];
  /** Precedence, one sentence each; the first says the order, highest first, when documented. */
  precedence: readonly string[];
};

export type LoaderHooks = {
  /** `documented` lists events; `none` means the docs say there are none; `undocumented` claims nothing. */
  status: 'documented' | 'none' | 'undocumented';
  /** Event names as the vendor spells them, in lifecycle order where the docs give one. */
  events: readonly string[];
  /** Where hooks are configured. */
  configuredIn: readonly string[];
  /** Whether and how a hook can stop an action, in the vendor's terms. */
  blocking?: string;
  note?: string;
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
  /**
   * #360: how the surface keeps file content out of the agent (for S5, #362). One entry per
   * mechanism the vendor documents, and every named mechanism it is silent on as `undocumented`.
   * Metadata only: no detector reads it yet.
   */
  contentIgnore?: readonly LoaderContentIgnore[];
  /** #360: settings files by scope, and their precedence (for S2, #361). Metadata only. */
  settings?: LoaderSettings;
  /** #360: the hook lifecycle. Metadata only. */
  hooks?: LoaderHooks;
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

/** #360: the day the ignore, settings and hook facts (and the agy row) were read. */
const CHECKED_360 = '2026-12-11';

const page360 = (url: string, title: string, note: string): ProvenanceSource => ({ ...page(url, title, note), readOn: CHECKED_360 });

/** The ignore files #360 asks about that a row's pages never mention: recorded as undocumented, nothing claimed. */
const silentOn = (...mechanisms: string[]): LoaderContentIgnore[] => mechanisms.map((mechanism) => ({ mechanism, status: 'undocumented' }));

/** Antigravity CLI truncates any single rule file over this many bytes. */
export const AGY_RULE_FILE_MAX_BYTES = 24_000;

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
    contentIgnore: [
      {
        mechanism: '.gitignore',
        status: 'honoured',
        appliesTo: 'the @ file picker (respectGitignore, default true) and the Grep tool',
        note: 'Glob does not respect .gitignore by default, so it finds gitignored files; CLAUDE_CODE_GLOB_NO_IGNORE=false changes that.',
      },
      { mechanism: '.claudeignore', status: 'not-honoured', note: 'documented as having no effect; its entries belong in Read deny rules' },
      {
        mechanism: 'permissions.deny Read(...)',
        status: 'honoured',
        appliesTo: 'the Read tool; best effort for Grep and Glob; Bash file commands it recognises (cat, head, tail, sed, tee) and redirection targets',
        note:
          'gitignore pattern syntax: //path is absolute, ~/path is from home, /path is relative to the settings file, path or ./path to the current directory. ' +
          'Some Bash commands (grep -r, Python or Node scripts) can still read a denied file.',
      },
      ...silentOn('.aiignore', '.geminiignore', '.cursorignore', '.codeiumignore'),
    ],
    settings: {
      files: [
        { scope: 'managed', location: 'managed-settings.json, an MDM policy, or server-managed settings' },
        { scope: 'user', location: '~/.claude/settings.json' },
        { scope: 'project', location: '.claude/settings.json', shared: true },
        { scope: 'local', location: '.claude/settings.local.json', shared: false },
      ],
      precedence: [
        'Highest first: managed, command line (--settings, one session), local (.claude/settings.local.json), project (.claude/settings.json), user (~/.claude/settings.json).',
        'List settings such as permissions.allow are combined across scopes, not replaced.',
        'Claude Code adds **/.claude/settings.local.json to the global git excludes file when it first writes that file; one created by hand must be gitignored by hand.',
      ],
    },
    hooks: {
      status: 'documented',
      events: [
        'Setup', 'SessionStart', 'UserPromptSubmit', 'UserPromptExpansion', 'PreToolUse', 'PermissionRequest', 'PermissionDenied', 'PostToolUse',
        'PostToolUseFailure', 'PostToolBatch', 'SubagentStart', 'SubagentStop', 'TaskCreated', 'TaskCompleted', 'Elicitation', 'ElicitationResult',
        'Stop', 'StopFailure', 'Interrupt', 'TeammateIdle', 'PreCompact', 'PostCompact', 'SessionEnd', 'PreSkillShellCommand', 'Notification',
        'MessageDisplay', 'InstructionsLoaded', 'ConfigChange', 'CwdChanged', 'DirectoryAdded', 'FileChanged', 'WorktreeCreate', 'WorktreeRemove',
        'PreModelSwitch', 'PostModelSwitch',
      ],
      configuredIn: ['~/.claude/settings.json', '.claude/settings.json', '.claude/settings.local.json', 'managed policy settings', 'a plugin\'s hooks/hooks.json', 'skill and subagent frontmatter'],
      blocking:
        'Exit code 2 blocks on the events the hooks page marks (PreToolUse, UserPromptSubmit, Stop, SubagentStop, PreCompact, ConfigChange and others); ' +
        'PreToolUse also takes a JSON permissionDecision (allow, deny, ask, defer).',
      note:
        'Interactive sessions hold back hooks from every settings file until the workspace trust dialog is accepted; -p and SDK sessions treat the folder ' +
        'as trusted, so hooks committed in .claude/settings.json run. The events up to SessionEnd are in the lifecycle diagram\'s order; the rest are listed by the events table without one.',
    },
    checkedOn: CHECKED,
    sources: [
      page(
        'https://code.claude.com/docs/en/memory',
        'Claude Code: Memory',
        'Says Claude reads AGENTS.md only when there is no CLAUDE.md in the working directory or above it, that an @AGENTS.md import loads it, and that it skips a file over 4 MiB.',
      ),
      page360(
        'https://code.claude.com/docs/en/settings',
        'Claude Code: Settings (docs.anthropic.com redirects here)',
        'Gives the precedence "managed settings, command line, project local, shared project, user", says list settings are combined, and that Claude Code adds settings.local.json to the global git excludes.',
      ),
      page360(
        'https://code.claude.com/docs/en/settings-reference',
        'Claude Code: Settings reference',
        'Says respectGitignore controls whether the @ file picker leaves out files that match .gitignore patterns, default true.',
      ),
      page360(
        'https://code.claude.com/docs/en/tools-reference',
        'Claude Code: Tools reference',
        'Says Grep respects .gitignore and Glob does not by default.',
      ),
      page360(
        'https://code.claude.com/docs/en/permissions',
        'Claude Code: Permissions',
        'Says a .claudeignore file has no effect, gives the Read deny rule syntax, and says some Bash commands can still read a denied file.',
      ),
      page360(
        'https://code.claude.com/docs/en/hooks',
        'Claude Code: Hooks reference',
        'Lists the hook events, where hooks are configured, which events exit code 2 blocks, and that hooks wait for the workspace trust dialog in interactive sessions.',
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
    contentIgnore: [
      { mechanism: '.gitignore', status: 'undocumented', note: 'no page read says whether file search, @ mentions or reads skip gitignored files' },
      {
        mechanism: '[permissions] deny (permission profiles, beta)',
        status: 'honoured',
        appliesTo: 'local commands Codex runs on your behalf',
        note:
          'Whether a deny also limits Codex\'s own file reading is not stated; files created after a process starts are not added to its deny list. ' +
          'Admins can set permissions.filesystem.deny_read in requirements.toml. Sandbox-protected paths (.git, .agents, .codex) are write-protected, not read-protected.',
      },
      ...silentOn('.codexignore', '.aiignore', '.geminiignore', '.cursorignore', '.codeiumignore'),
    ],
    settings: {
      files: [
        { scope: 'managed', location: '/etc/codex/requirements.toml, cloud-managed defaults, or the legacy /etc/codex/managed_config.toml' },
        { scope: 'system', location: '/etc/codex/config.toml' },
        { scope: 'user', location: '~/.codex/config.toml, and ~/.codex/<profile>.config.toml for --profile' },
        { scope: 'project', location: '.codex/config.toml (any directory from the project root to the working directory)' },
      ],
      precedence: [
        'Highest first: CLI flags and -c/--config overrides, project .codex/config.toml (closest to the working directory wins), the --profile file, ~/.codex/config.toml, cloud-managed defaults, /etc/codex/config.toml, built-in defaults.',
        'Project .codex/ layers (config, hooks, rules) load only when the project is trusted.',
        'requirements.toml constrains values: a conflicting value falls back to a compatible one and the user is notified.',
      ],
    },
    hooks: {
      status: 'documented',
      events: [
        'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PreCompact', 'PostCompact', 'UserPromptSubmit', 'SubagentStop',
        'Stop', 'PreModelRequest', 'PostModelRequest', 'Interrupt', 'SessionStart', 'SubagentStart', 'SessionEnd',
      ],
      configuredIn: ['/etc/codex/hooks.json', '$CODEX_HOME/hooks.json', '.codex/hooks.json (trusted projects)', '[hooks] in config.toml', 'requirements.toml (managed)', 'plugins'],
      blocking:
        'PreToolUse blocks with permissionDecision "deny" or exit code 2; UserPromptSubmit with decision "block"; for PermissionRequest any deny wins. ' +
        'A PreToolUse error, timeout or malformed response can let the tool run; background hooks cannot block.',
      note:
        'Enabled by default. Non-managed hooks must be reviewed and trusted (/hooks) before they run; user and system hooks still load in untrusted projects. ' +
        'Events are in the order the page lists them, which is not a lifecycle order. The older notify setting fires only on agent-turn-complete.',
    },
    checkedOn: CHECKED,
    sources: [
      page(
        'https://learn.chatgpt.com/docs/agent-configuration/agents-md',
        'OpenAI Codex: Custom instructions with AGENTS.md (developers.openai.com redirects here)',
        'Says Codex checks AGENTS.override.md then AGENTS.md per directory and stops adding files once the combined size reaches project_doc_max_bytes, 32 KiB by default.',
      ),
      page360(
        'https://learn.chatgpt.com/docs/config-file/config-basic',
        'OpenAI Codex: Config basics (developers.openai.com/codex/config-basic redirects here)',
        'Gives the precedence list, highest first, and says Codex loads project .codex/ layers only when you trust the project.',
      ),
      page360(
        'https://learn.chatgpt.com/docs/config-file/config-advanced',
        'OpenAI Codex: Advanced config',
        'Documents -c/--config overrides, profile files, and notify firing only on agent-turn-complete.',
      ),
      page360(
        'https://learn.chatgpt.com/docs/enterprise/managed-configuration',
        'OpenAI Codex: Managed configuration',
        'Documents /etc/codex/requirements.toml and the legacy managed_config.toml, and that a conflicting value falls back to a compatible one.',
      ),
      page360(
        'https://learn.chatgpt.com/docs/permissions',
        'OpenAI Codex: Permissions (developers.openai.com/codex/permissions redirects here)',
        'Says deny is for files or subtrees Codex should not read, scoped to local commands Codex runs on your behalf.',
      ),
      page360(
        'https://learn.chatgpt.com/docs/hooks',
        'OpenAI Codex: Hooks (developers.openai.com/codex/hooks redirects here)',
        'Lists the hook events and hooks.json locations, says non-managed hooks must be reviewed and trusted, and documents PreToolUse deny and exit code 2.',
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
    contentIgnore: [
      {
        mechanism: 'Copilot content exclusion (repository or organization settings on GitHub, not a repository file)',
        status: 'honoured',
        appliesTo: 'chat and agent sessions of Copilot in the cloud, through Copilot tools',
        note: 'The agent might not detect indirect file access; exclusions do not apply to symlinks, and third-party MCP servers may not respect them.',
      },
      { mechanism: '.gitignore', status: 'undocumented' },
      ...silentOn('.copilotignore', '.aiignore', '.geminiignore', '.cursorignore', '.codeiumignore'),
    ],
    settings: {
      files: [
        { scope: 'repository', location: '.github/workflows/copilot-setup-steps.yml (the agent environment; used only from the default branch)', shared: true },
        { scope: 'repository', location: 'MCP configuration in the repository settings on GitHub (not a file)' },
        { scope: 'repository', location: 'firewall: the Internet access settings on GitHub (not a file)' },
      ],
      precedence: [
        'Organization-level and repository-level firewall rules are combined.',
        'The sandbox ships no user-level hook files, settings.json, config.json or installed plugins: .github/hooks/*.json is the only hook configuration by default.',
      ],
    },
    hooks: {
      status: 'documented',
      events: [
        'sessionStart', 'sessionEnd', 'userPromptSubmitted', 'userPromptTransformed', 'preToolUse', 'postToolUse',
        'postToolUseFailure', 'agentStop', 'subagentStart', 'subagentStop', 'errorOccurred', 'preCompact',
      ],
      configuredIn: ['.github/hooks/*.json (on the default branch)'],
      blocking: 'preToolUse returns permissionDecision allow, deny or ask; under the cloud agent ask is treated as deny, and any deny blocks the tool. Command preToolUse hooks fail closed on errors; timeouts fail open.',
      note: 'preCompact fires only with trigger "auto"; notification does not fire and permissionRequest does not apply under Copilot in the cloud. Only the bash field is honoured. Events are listed as the reference lists them, not in a lifecycle order.',
    },
    checkedOn: CHECKED,
    sources: [
      page(
        'https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/add-custom-instructions/add-repository-instructions',
        'GitHub Docs: Adding repository custom instructions for GitHub Copilot',
        'Lists copilot-instructions.md, NAME.instructions.md with applyTo, AGENTS.md anywhere in the repository and a single root CLAUDE.md or GEMINI.md as agent instructions.',
      ),
      page360(
        'https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/content-exclusion',
        'GitHub Docs: Content exclusion for GitHub Copilot (/concepts/context/content-exclusion redirects here)',
        'Marks "Chat and agent support" Supported for Copilot in the cloud and for Visual Studio Code, and says the agent might not detect indirect file access.',
      ),
      page360(
        'https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/customize-the-agent-environment',
        'GitHub Docs: Customizing the development environment for Copilot cloud agent',
        'Says the environment is set up by .github/workflows/copilot-setup-steps.yml, which must be on the default branch.',
      ),
      page360(
        'https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/configure-mcp-servers',
        'GitHub Docs: Configuring MCP servers for Copilot cloud agent',
        'Says MCP servers are configured as JSON in the repository settings.',
      ),
      page360(
        'https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-the-firewall',
        'GitHub Docs: Customizing the firewall for Copilot cloud agent',
        'Says the firewall is managed from the Internet access settings and organization and repository rules are combined.',
      ),
      page360(
        'https://docs.github.com/en/copilot/reference/hooks-reference',
        'GitHub Docs: Hooks reference',
        'Lists which hook events fire under the cloud agent, says ask is treated as deny there, and that .github/hooks/*.json is the only hook configuration by default.',
      ),
    ],
  },
  {
    surface: 'copilot-vscode',
    label: 'Copilot agent mode in VS Code',
    loads: ['.github/copilot-instructions.md', '.github/instructions/**/*.instructions.md (by applyTo)', 'AGENTS.md'],
    precedence: ['The page says not to rely on a universal precedence order: combination rules differ by harness.'],
    limits: [],
    ignored: [],
    caveat:
      'No `agent` mapping, and no detector reads this row, so it changes no scan output. ' +
      'The instructions page also describes Claude and Codex harnesses in VS Code, which load their own files; only the Copilot harness is recorded here. ' +
      'The page says the Local harness is deprecated and will be removed in February 2027.',
    contentIgnore: [
      {
        mechanism: 'Copilot content exclusion (repository or organization settings on GitHub, not a repository file)',
        status: 'honoured',
        appliesTo: 'chat and agent in Visual Studio Code',
        note: 'The agent might not detect indirect file access.',
      },
      {
        mechanism: '.gitignore',
        status: 'honoured',
        appliesTo: 'text search, grep and the semantic index',
        note: 'Bypassed when a file is open or text is selected in an ignored file.',
      },
      { mechanism: 'files.exclude', status: 'honoured', appliesTo: 'the Explorer, text search, grep and the semantic index' },
      { mechanism: 'search.exclude', status: 'honoured', appliesTo: 'text search and grep (the file stays in the Explorer)' },
      ...silentOn('.copilotignore', '.aiignore', '.geminiignore', '.cursorignore', '.codeiumignore'),
    ],
    settings: {
      files: [
        { scope: 'managed', location: 'policy settings' },
        { scope: 'user', location: 'the User settings.json' },
        { scope: 'workspace', location: '.vscode/settings.json (in a multi-root workspace, the workspace configuration file)', shared: true },
      ],
      precedence: [
        'Later scopes override earlier: Default, User, Remote, Workspace, Workspace Folder, then the language-specific variants; Policy always overrides.',
        'chat.useHooks is read from User settings or an enforced ChatHooks policy, not from workspace settings.',
      ],
    },
    hooks: {
      status: 'documented',
      events: ['sessionStart', 'userPromptSubmitted', 'preToolUse', 'postToolUse', 'preCompact', 'subagentStart', 'subagentStop', 'agentStop', 'sessionEnd'],
      configuredIn: [
        '~/.copilot/hooks/',
        '.github/hooks/*.json',
        '.github/copilot/settings.json',
        '.github/copilot/settings.local.json',
        '~/.copilot/settings.json',
        '.claude/settings.json',
        'custom agent frontmatter',
      ],
      blocking: 'preToolUse can return permissionDecision "deny" with a reason; a hook can also block a submitted prompt before it reaches the model.',
      note: 'In preview. Hooks from all applicable sources run together; no order between them is documented. chat.useHooks false is not a global switch: user, policy and plugin hooks still run.',
    },
    checkedOn: CHECKED_360,
    sources: [
      page360(
        'https://code.visualstudio.com/docs/agent-customization/custom-instructions',
        'VS Code docs: Custom instructions (/docs/copilot/customization/custom-instructions redirects here)',
        'Lists .github/copilot-instructions.md or AGENTS.md and .github/instructions/*.instructions.md with applyTo for Copilot, and says not to rely on a universal precedence order.',
      ),
      page360(
        'https://code.visualstudio.com/docs/agents/reference/workspace-context',
        'VS Code docs: Workspace context reference (/docs/copilot/reference/workspace-context redirects here)',
        'Says .gitignore and files.exclude exclude files from text search, grep and the semantic index, search.exclude from text search and grep, and .gitignore is bypassed for an open file.',
      ),
      page360(
        'https://code.visualstudio.com/docs/configure/settings',
        'VS Code docs: Settings',
        'Says later scopes override earlier ones, lists Default, User, Remote, Workspace and Workspace Folder, and that Policy always overrides.',
      ),
      page360(
        'https://code.visualstudio.com/docs/agent-customization/hooks',
        'VS Code docs: Agent hooks (/docs/copilot/customization/hooks redirects here)',
        'Says agent hooks are in preview, lists the events and hook file locations, and shows a preToolUse deny.',
      ),
      page360(
        'https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/content-exclusion',
        'GitHub Docs: Content exclusion for GitHub Copilot',
        'Marks "Chat and agent support" Supported for Visual Studio Code.',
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
    caveat:
      'Status, re-read 2026-12-11: the pages carry the banners "Unpaid tier and Google One users: Gemini CLI was replaced by Antigravity CLI on June 18th, 2026" ' +
      'and "Gemini CLI has not been optimized for Gemini 4 Neon". The CLI is still documented for other users; see the agy row for its replacement.',
    contentIgnore: [
      { mechanism: '.gitignore', status: 'honoured', appliesTo: 'searching (context.fileFiltering.respectGitIgnore, default true)' },
      {
        mechanism: '.geminiignore',
        status: 'honoured',
        appliesTo: 'tools that support it (context.fileFiltering.respectGeminiIgnore, default true)',
        note: 'Ignored paths stay visible to other services such as Git; a change takes effect after a restart.',
      },
      {
        mechanism: 'policy rules with a deny decision',
        status: 'honoured',
        appliesTo: 'tool calls, matched by tool name and an argsPattern regex',
        note: 'No read_file path example is given; the workspace policy tier is currently non-functional; tools.exclude is deprecated in favour of deny rules.',
      },
      ...silentOn('.aiignore', '.cursorignore', '.codeiumignore'),
    ],
    settings: {
      files: [
        { scope: 'system', location: '/etc/gemini-cli/system-defaults.json (system defaults) and /etc/gemini-cli/settings.json (system overrides)' },
        { scope: 'user', location: '~/.gemini/settings.json' },
        { scope: 'project', location: '.gemini/settings.json' },
      ],
      precedence: [
        'Lowest to highest: defaults, system defaults, user, project, system settings, environment variables, command-line arguments.',
        'The hooks page gives a different order for hooks, highest first: project, user, system, extensions; the pages do not reconcile the two.',
        'With folder trust enabled (off by default), an untrusted folder\'s .gemini/settings.json is not loaded.',
      ],
    },
    hooks: {
      status: 'documented',
      events: ['SessionStart', 'SessionEnd', 'BeforeAgent', 'AfterAgent', 'BeforeModel', 'AfterModel', 'BeforeToolSelection', 'BeforeTool', 'AfterTool', 'PreCompress', 'Notification'],
      configuredIn: ['the hooks key of settings.json at each scope', 'extensions'],
      blocking: 'A hook blocks with exit code 2, or exit 0 with JSON {"decision": "deny"}.',
      note: 'Events are in the order the page lists them. hooksConfig.enabled defaults to true. Project hooks are fingerprinted: a changed project hook is treated as untrusted and the user is warned.',
    },
    checkedOn: CHECKED_360,
    sources: [
      page360(
        'https://geminicli.com/docs/cli/gemini-md/',
        'Gemini CLI: GEMINI.md',
        'Names GEMINI.md as the default context file, describes hierarchical loading, shows context.fileName listing AGENTS.md, and carries the Antigravity CLI replacement banner.',
      ),
      page360(
        'https://geminicli.com/docs/reference/configuration/',
        'Gemini CLI: Configuration reference',
        'Lists the settings files and their precedence, and respectGitIgnore and respectGeminiIgnore, both default true.',
      ),
      page360(
        'https://geminicli.com/docs/cli/gemini-ignore/',
        'Gemini CLI: Ignoring files',
        'Says paths in .geminiignore are excluded from tools that support this feature but stay visible to other services such as Git.',
      ),
      page360(
        'https://geminicli.com/docs/reference/policy-engine/',
        'Gemini CLI: Policy engine',
        'Documents deny rules with argsPattern, the non-functional workspace tier and the deprecation of tools.exclude.',
      ),
      page360(
        'https://geminicli.com/docs/cli/trusted-folders/',
        'Gemini CLI: Trusted folders',
        'Says folder trust is disabled by default and an untrusted folder\'s .gemini/settings.json is not loaded.',
      ),
      page360(
        'https://geminicli.com/docs/hooks/',
        'Gemini CLI: Hooks',
        'Lists the hook events, the hook merge order, exit code 2 as a block, and fingerprinting of project hooks.',
      ),
    ],
  },
  {
    surface: 'agy',
    label: 'Antigravity CLI (agy)',
    loads: [
      'AGENTS.md or GEMINI.md (workspace folder and each parent up to the repository root)',
      '.agents/AGENTS.md or .agents/GEMINI.md (same directories)',
      '.agents/rules/*.md (same directories)',
      '.agent/rules/*.md (legacy, same directories)',
    ],
    precedence: [
      'Loads rules at the workspace folder and each parent folder up to the repository root, never from subfolders below the workspace folder.',
      'Rules are cumulative rather than replacement-based.',
      '`@[label](path)` inlines the target file; a plain `@filename` does not.',
    ],
    limits: [
      { name: 'per-file limit', value: AGY_RULE_FILE_MAX_BYTES, unit: 'bytes', behaviour: 'a rule file over 24,000 bytes is truncated' },
      { name: 'rules budget', value: 20_000, unit: 'tokens', behaviour: 'all active global and always_on rules share a 20,000-token budget' },
    ],
    ignored: [{ pattern: '**/AGENTS.md', note: 'not loaded from subfolders below the workspace folder, even when the agent reads files there' }],
    caveat:
      'Replaced Gemini CLI for unpaid-tier and Google One users on 2026-06-18 (Gemini CLI banner); no deprecation or end date is stated for agy itself. ' +
      'No `agent` mapping: the load model has no agy agent and no detector reads this row, so it changes no scan output. ' +
      'Global rules (~/.gemini/AGENTS.md, ~/.gemini/GEMINI.md, ~/.gemini/config/rules/*.md) are outside the repository.',
    contentIgnore: [
      {
        mechanism: 'permissions deny read_file(<path>)',
        status: 'honoured',
        appliesTo: 'read_file on the path; denying it also blocks write_file there',
        note: 'Rules evaluate Deny > Ask > Allow.',
      },
      {
        mechanism: '.gitignore',
        status: 'undocumented',
        note: 'The settings page lists "Respect .gitignore" under strict-mode file system access, but does not say it applies to the CLI.',
      },
      ...silentOn('.geminiignore', '.aiignore', '.cursorignore', '.codeiumignore'),
    ],
    settings: {
      files: [
        { scope: 'user', location: '~/.gemini/antigravity-cli/settings.json' },
        { scope: 'project', location: 'the Project scope of /permissions (file path undocumented)' },
      ],
      precedence: [
        'Flag overrides apply only to the current session and are not saved to settings.json.',
        '/permissions has Project, Shared and Global scopes; their files and the order between them are not documented.',
      ],
    },
    hooks: {
      status: 'documented',
      events: ['SessionStart', 'PreToolUse', 'PostToolUse', 'PreInvocation', 'PostInvocation', 'Stop'],
      configuredIn: ['.agents/hooks.json', '~/.gemini/config/hooks.json', 'a plugin\'s hooks.json'],
      blocking: 'Through stdout JSON: PreToolUse returns deny, ask or force_ask; PreInvocation and PostInvocation can terminate; Stop can continue; PostToolUse cannot block.',
      note: 'Hooks in ~/.gemini/antigravity-cli/settings.json are not loaded. Whether project hooks need trust, exit-code semantics and the order between hook sources are not documented.',
    },
    checkedOn: CHECKED_360,
    sources: [
      page360(
        'https://antigravity.google/docs/rules/',
        'Antigravity docs: Rules',
        'Lists AGENTS.md, GEMINI.md, .agents/ and .agents/rules/ from the workspace folder up to the repository root, not below it, and the 24,000-byte and 20,000-token limits.',
      ),
      page360(
        'https://antigravity.google/docs/settings/?tab=cli',
        'Antigravity docs: Settings, CLI tab (/docs/cli/settings redirects here)',
        'Names ~/.gemini/antigravity-cli/settings.json and says flag overrides apply only to the current session.',
      ),
      page360(
        'https://antigravity.google/docs/permissions/',
        'Antigravity docs: Permissions',
        'Says rules evaluate Deny > Ask > Allow and denying read_file on a path also blocks write_file there.',
      ),
      page360(
        'https://antigravity.google/docs/cli/commands/permissions/',
        'Antigravity docs: /permissions command',
        'Names the Project, Shared and Global permission scopes.',
      ),
      page360(
        'https://antigravity.google/docs/hooks/',
        'Antigravity docs: Hooks',
        'Lists the six hook events, .agents/hooks.json and ~/.gemini/config/hooks.json, and says hooks in the CLI settings.json are not loaded.',
      ),
      page360(
        'https://antigravity.google/docs/cli/gcli-migration/',
        'Antigravity docs: Migrating from Gemini CLI',
        'Says Antigravity CLI preserves backward compatibility with the core constructs popularized by Gemini CLI.',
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
    contentIgnore: [
      {
        mechanism: '.cursorignore',
        status: 'honoured',
        appliesTo: 'code accessible to Agent and Tab, and @ mentions',
        note:
          'The terminal and MCP server tools used by Agent cannot block access to it. A hierarchical setting searches parent directories; a global ignore list ' +
          'in user settings is empty by default. The Terminal UI does not read it.',
      },
      {
        mechanism: '.gitignore',
        status: 'honoured',
        appliesTo: 'files are automatically ignored, as for .cursorignore',
        note: 'The page does not say whether that covers agent reads, indexing or both.',
      },
      { mechanism: '.cursorindexingignore', status: 'undocumented', note: 'named as an Agents Window feature; what it does is not described on the page read' },
      ...silentOn('.aiignore', '.geminiignore', '.codeiumignore'),
    ],
    settings: {
      files: [],
      precedence: [
        'No settings or permissions file for the Agents Window agent is documented on the pages read; cursor.com/docs/cli/reference/permissions now redirects to a Grok CLI page, a different surface.',
      ],
    },
    hooks: {
      status: 'documented',
      events: [
        'sessionStart', 'sessionEnd', 'preToolUse', 'postToolUse', 'postToolUseFailure', 'subagentStart', 'subagentStop', 'beforeShellExecution',
        'afterShellExecution', 'beforeMCPExecution', 'afterMCPExecution', 'beforeReadFile', 'afterFileEdit', 'beforeSubmitPrompt', 'preCompact', 'stop',
        'afterAgentResponse', 'afterAgentThought', 'beforeTabFileRead', 'afterTabFileEdit', 'workspaceOpen',
      ],
      configuredIn: ['.cursor/hooks.json', '~/.cursor/hooks.json', '/etc/cursor/hooks.json (enterprise, Linux)', 'team hooks from the dashboard'],
      blocking:
        'Exit code 2 blocks the action (as permission "deny"); beforeReadFile exists to block sensitive files from being sent to the model. ' +
        'A crash or timeout allows the action unless the hook sets failClosed: true.',
      note: 'Priority, highest first: enterprise, team, project, user. Agents Window hooks do not run in the Terminal UI as-is. Events are in the order the page lists them.',
    },
    checkedOn: CHECKED,
    sources: [
      page(
        'https://docs.grok.com/build/agents-window/rules',
        'Rules (cursor.com/docs/rules redirects here; Grok Build docs)',
        'Says project rules must use the .mdc extension, a plain .md file in .cursor/rules is ignored by the rules system, and AGENTS.md is supported in the root and subdirectories.',
      ),
      page360(
        'https://docs.grok.com/build/agents-window/reference/ignore-file',
        'Ignore files (cursor.com/docs/context/ignore-files redirects here; Grok Build docs)',
        'Says .cursorignore blocks Agent, Tab and @ mention access but not terminal or MCP tools, and that files in .gitignore are ignored automatically.',
      ),
      page360(
        'https://docs.grok.com/build/agents-window/hooks',
        'Hooks (cursor.com/docs/agent/hooks redirects here; Grok Build docs)',
        'Lists the hook events and hooks.json locations, the enterprise-team-project-user priority, and exit code 2 as a block.',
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
    contentIgnore: [
      { mechanism: '.gitignore', status: 'honoured', appliesTo: 'indexing (with node_modules and hidden paths, by default)' },
      {
        mechanism: '.gitignore',
        status: 'not-honoured',
        appliesTo: 'agent reads: by default the agent can read and edit files .gitignore matches',
        note: 'Turning off the Gitignore access toggle blocks the agent\'s file tools only, not shell commands or search tools.',
      },
      { mechanism: '.devinignore', status: 'honoured', appliesTo: 'indexing only', note: 'does not block the file tools of Devin Local' },
      { mechanism: '.codeiumignore', status: 'honoured', appliesTo: 'indexing only', note: 'the legacy file has the same effect as .devinignore' },
      ...silentOn('.aiignore', '.geminiignore', '.cursorignore'),
    ],
    settings: {
      files: [],
      precedence: ['Allow, Deny and Ask rules are set in the Devin Local settings and can be configured at the project, user or organization level; their files and order are not documented. Deny rules have the highest priority.'],
    },
    hooks: {
      status: 'documented',
      events: ['PreToolUse'],
      configuredIn: ['.devin/hooks.v1.json (in the project or at the user level)'],
      blocking: 'The page\'s PreToolUse example runs before shell commands and can block the command.',
      note: 'Hooks neither load nor run while a workspace is open in Restricted Mode. The page shows only PreToolUse; the full Desktop event list is not on it.',
    },
    checkedOn: CHECKED,
    sources: [
      page(
        'https://docs.devin.ai/desktop/cascade/memories',
        'Devin Local: Memories and rules (docs.windsurf.com redirects here)',
        'Says the legacy .windsurf/rules/*.md, .windsurf/global_rules.md and .windsurfrules files are imported by default and AGENTS.md is read as always-on.',
      ),
      page360(
        'https://docs.devin.ai/desktop/context-awareness/devin-ignore',
        'Devin Local: Ignore files (docs.windsurf.com/context-awareness/windsurf-ignore redirects here)',
        'Says indexing ignores .gitignore paths by default, yet Devin Local can read and edit files .gitignore matches; .devinignore does not block its file tools; .codeiumignore has the same effect as .devinignore.',
      ),
      page360(
        'https://docs.devin.ai/desktop/devin-local/permissions',
        'Devin Local: Permissions',
        'Says Allow, Deny and Ask rules can be configured at the project, user or organization level and Deny has the highest priority.',
      ),
      page360(
        'https://docs.devin.ai/desktop/devin-local/customizations',
        'Devin Local: Customizations (docs.windsurf.com/windsurf/cascade/hooks redirects here)',
        'Says hooks are configured in .devin/hooks.v1.json in the project or at the user level, a PreToolUse hook can block a command, and hooks do not run in Restricted Mode.',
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
    contentIgnore: [
      {
        mechanism: '.aiignore',
        status: 'honoured',
        appliesTo: 'files and directories Junie processes, unless you explicitly permit it',
        note: 'Same syntax as .gitignore.',
      },
      ...['.cursorignore', '.codeiumignore', '.aiexclude'].map(
        (mechanism): LoaderContentIgnore => ({
          mechanism,
          status: 'undocumented',
          note: 'The AI Assistant page says this file is supported in place of .aiignore; it does not say whether Junie reads it.',
        }),
      ),
      { mechanism: '.gitignore', status: 'undocumented' },
      { mechanism: 'read-deny permission rules', status: 'undocumented', note: 'the CLI allowlist page documents no deny rule' },
      ...silentOn('.geminiignore'),
    ],
    settings: {
      files: [
        { scope: 'user', location: '~/.junie/config.json (and ~/.junie/allowlist.json for the action allowlist)' },
        { scope: 'project', location: '.junie/config.json (loaded only when the project is trusted)' },
      ],
      precedence: ['Junie CLI: config.json layers are merged, and command-line flags override their values; the page orders flags, JUNIE_PROXY_CONFIG, --config-location files, project, then user.'],
    },
    hooks: {
      status: 'documented',
      events: ['SessionStart', 'ModelResolve', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'StopFailure', 'PermissionRequest', 'SessionEnd'],
      configuredIn: ['~/.junie/config.json', 'a --config-location file', '.junie/config.json (not run automatically: project configuration is repository-controlled)'],
      blocking: 'Exit code 2, or decision "block" or "deny" in stdout, blocks; PostToolUse, SessionStart, SessionEnd, StopFailure and ModelResolve cannot block.',
      note: 'Documented for the Junie CLI only; hooks in the IDE plugin are not documented.',
    },
    checkedOn: CHECKED,
    sources: [
      page(
        'https://junie.jetbrains.com/docs/guidelines-and-memory.html',
        'Junie docs: Guidelines and memory',
        'Gives the lookup order .junie/AGENTS.md, root AGENTS.md, then the legacy .junie/guidelines.md, which is still supported.',
      ),
      page360(
        'https://www.jetbrains.com/help/ai-assistant/junie-agent.html',
        'JetBrains AI Assistant help: Junie',
        'Says Junie respects the existing .aiignore file and will not process files or directories listed there unless you explicitly permit it.',
      ),
      page360(
        'https://www.jetbrains.com/help/ai-assistant/disable-ai-assistant.html',
        'JetBrains AI Assistant help: Restrict or disable AI Assistant features',
        'Says .aiignore uses .gitignore syntax and .cursorignore, .codeiumignore and .aiexclude files are also supported.',
      ),
      page360(
        'https://junie.jetbrains.com/docs/junie-cli-configuration.html',
        'Junie docs: CLI configuration',
        'Names ~/.junie/config.json and <project-root>/.junie/config.json, loaded when the project is trusted, and says flags override merged config layers.',
      ),
      page360(
        'https://junie.jetbrains.com/docs/action-allowlist-junie-cli.html',
        'Junie docs: Action allowlist',
        'Names ~/.junie/allowlist.json and evaluates rules top to bottom, first match wins.',
      ),
      page360(
        'https://junie.jetbrains.com/docs/junie-cli-hooks.html',
        'Junie docs: CLI hooks',
        'Lists the hook events, says exit code 2 blocks, and that Junie will not run shell commands from project configuration automatically.',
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
