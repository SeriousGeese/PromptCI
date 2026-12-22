import type { CheckProvenance, ProvenanceSource, ProvenanceThreshold, SourceStance } from './types.js';

/**
 * Provenance for the checks that rest on what the AI tools read: skills, subagents,
 * hooks and settings, MCP config, Cursor rules, Copilot instructions, Windsurf rules
 * and the skill supply-chain scan (pcic-kvv3.1, issue #162).
 *
 * Every source below is a page an agent fetched and read (2026-11-13 and 2026-11-14);
 * nothing is filled in from memory. Where a page disagrees with what a detector assumes
 * the source carries `contradicts` and the note says how. This is an agent backfill and
 * is pending human review.
 */

const D1 = '2026-11-13';
const D2 = '2026-11-14';
/** The instruction-file formats core discovers (pcic-k1t3.10). */
const D_FORMATS = '2026-11-25';
const VERIFIED_FORMATS = { date: D_FORMATS, by: 'agent run 2026-11-25 (pcic-k1t3.10), pending human review' } as const;

type Page = { url: string; title: string; readOn: string };

const PAGES = {
  ccSkills: { url: 'https://code.claude.com/docs/en/skills', title: 'Claude Code: Skills', readOn: D1 },
  agentSkillsSpec: { url: 'https://agentskills.io/specification', title: 'Agent Skills specification', readOn: D1 },
  ccSubagents: { url: 'https://code.claude.com/docs/en/sub-agents', title: 'Claude Code: Subagents', readOn: D1 },
  ccHooks: { url: 'https://code.claude.com/docs/en/hooks', title: 'Claude Code: Hooks reference', readOn: D2 },
  ccSettings: { url: 'https://code.claude.com/docs/en/settings', title: 'Claude Code: Settings files and precedence', readOn: D2 },
  ccMcp: { url: 'https://code.claude.com/docs/en/mcp', title: 'Claude Code: Connect to tools via MCP', readOn: D2 },
  ccCli: { url: 'https://code.claude.com/docs/en/cli-reference', title: 'Claude Code: CLI reference', readOn: D2 },
  ccTools: { url: 'https://code.claude.com/docs/en/tools-reference', title: 'Claude Code: Tools reference', readOn: D2 },
  skillsOverview: {
    url: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview',
    title: 'Anthropic: Agent Skills overview',
    readOn: D2,
  },
  codexSkills: { url: 'https://learn.chatgpt.com/docs/build-skills', title: 'OpenAI Codex: Build skills', readOn: D2 },
  codexCli: {
    url: 'https://learn.chatgpt.com/docs/developer-commands?surface=cli',
    title: 'OpenAI Codex: CLI command reference',
    readOn: D2,
  },
  geminiCli: { url: 'https://geminicli.com/docs/cli/cli-reference/', title: 'Gemini CLI: CLI reference', readOn: D2 },
  copilotCli: {
    url: 'https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference',
    title: 'GitHub Copilot CLI: command reference',
    readOn: D2,
  },
  cursorRules: { url: 'https://cursor.com/docs/rules', title: 'Cursor: Rules', readOn: D2 },
  ghRepoInstructions: {
    url: 'https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/add-custom-instructions/add-repository-instructions',
    title: 'GitHub Docs: Adding repository custom instructions for Copilot',
    readOn: D2,
  },
  vscodeInstructionsRef: {
    url: 'https://code.visualstudio.com/docs/agents/reference/custom-instructions-reference',
    title: 'VS Code: Custom instructions reference',
    readOn: D2,
  },
  windsurfRules: { url: 'https://docs.devin.ai/desktop/devin-local/customizations', title: 'Devin Local docs: Customizations (docs.windsurf.com redirects here; Windsurf has no docs of its own to read, so this is another product\'s documentation)', readOn: D2 },
  rfc8259: { url: 'https://www.rfc-editor.org/info/rfc8259/', title: 'RFC 8259: The JSON Data Interchange Format', readOn: D2 },
  // Read 2026-11-25 for the instruction-file formats core discovers (pcic-k1t3.10).
  codexAgentsMd: { url: 'https://learn.chatgpt.com/docs/agent-configuration/agents-md', title: 'OpenAI Codex: Custom instructions with AGENTS.md', readOn: D_FORMATS },
  devinCustomizations: { url: 'https://docs.devin.ai/desktop/devin-local/customizations', title: 'Devin Local docs: Customizations (docs.windsurf.com redirects here)', readOn: D_FORMATS },
  kiroSteering: { url: 'https://kiro.dev/docs/steering/', title: 'Kiro docs: Steering', readOn: D_FORMATS },
  rooInstructions: {
    url: 'https://roocodeinc.github.io/Roo-Code/features/custom-instructions',
    title: 'Roo Code docs: Custom Instructions (docs.roocode.com redirects here)',
    readOn: D_FORMATS,
  },
  amazonQRules: {
    url: 'https://docs.aws.amazon.com/amazonq/latest/qdeveloper-ug/context-project-rules.html',
    title: 'Amazon Q Developer User Guide: Creating project rules',
    readOn: D_FORMATS,
  },
  junieGuidelines: { url: 'https://junie.jetbrains.com/docs/guidelines-and-memory.html', title: 'Junie docs: Guidelines and memory', readOn: D_FORMATS },
} as const satisfies Record<string, Page>;

const cite = (page: Page, stance: SourceStance, note: string): ProvenanceSource => ({ ...page, stance, note });

const VERIFIED = { date: D2, by: 'Claude agent backfill (pcic-kvv3.1), pending human review' } as const;

const unverified = (
  name: string,
  value: number | string,
  where: string,
  unit?: string,
): ProvenanceThreshold => ({ name, value, ...(unit ? { unit } : {}), where, source: 'unverified' });

/** Pages re-read on 2026-11-15 for the issue #176-#196 fixes (vendor docs alignment). */
const READ_1115 = '2026-11-15';
const reread = (page: Page): Page => ({ ...page, readOn: READ_1115 });
const VERIFIED_1115 = (issue: string) => ({ date: READ_1115, by: `agent run 2026-11-15 (issue ${issue})` }) as const;
/** Pages read on 2026-12-12 for the tool skill directories discovery reads. */
const READ_1212 = '2026-12-12';
const SKILL_DIR_PAGES = {
  geminiSkills: { url: 'https://geminicli.com/docs/cli/skills/', title: 'Gemini CLI: Agent Skills', readOn: READ_1212 },
  clineSkills: { url: 'https://docs.cline.bot/customization/skills.md', title: 'Cline docs: Skills', readOn: READ_1212 },
  cursorSkills: {
    url: 'https://cursor.com/docs/skills.md',
    title: 'Cursor docs: Agent skills (the address redirected to docs.grok.com/build/agents-window/skills.md when read)',
    readOn: READ_1212,
  },
  opencodeSkills: { url: 'https://opencode.ai/docs/skills.md', title: 'OpenCode docs: Skills', readOn: READ_1212 },
} as const satisfies Record<string, Page>;
const VERIFIED_1212 = { date: READ_1212, by: 'agent run 2026-12-12 (recall audit), pending human review' } as const;
/** Pages read on 2026-12-08 for the loader table and the effective-context findings (pcic-k1t3.2). */
const READ_1208 = '2026-12-08';
const VERIFIED_1208 = { date: READ_1208, by: 'agent run 2026-12-08 (pcic-k1t3.2, pcic-k1t3.4)' } as const;

/** Pages read on 2026-12-22 for the settings and rule-file entries Claude Code skips. */
const READ_1222 = '2026-12-22';
const SKIPPED_ENTRY_PAGES = {
  permissions: { url: 'https://code.claude.com/docs/en/permissions', title: 'Claude Code: Configure permissions', readOn: READ_1222 },
  hooks: { url: 'https://code.claude.com/docs/en/hooks', title: 'Claude Code: Hooks reference', readOn: READ_1222 },
  settings: { url: 'https://code.claude.com/docs/en/settings', title: 'Claude Code: Settings files and precedence', readOn: READ_1222 },
  tools: { url: 'https://code.claude.com/docs/en/tools-reference', title: 'Claude Code: Tools reference', readOn: READ_1222 },
  memory: { url: 'https://code.claude.com/docs/en/memory', title: 'Claude Code docs: How Claude remembers your project', readOn: READ_1222 },
} as const satisfies Record<string, Page>;
const VERIFIED_1222 = { date: READ_1222, by: 'agent run 2026-12-22 (skipped settings and rule entries), pending human review' } as const;

export const TOOL_CONFIG_PROVENANCE: readonly CheckProvenance[] = [
  // ── ai-config-skills ────────────────────────────────────────────────────────
  {
    id: 'ai-config-skills/frontmatter-fields',
    detector: 'ai-config-skills',
    title: 'Skill frontmatter fields',
    kind: 'tool-fact',
    claim:
      'Claude Code treats every SKILL.md frontmatter field as optional (`name` defaults to the directory name, `description` to the first non-empty body line, nested maps such as `hooks` and `metadata` are valid and unknown keys are ignored), while the Agent Skills specification and OpenAI Codex docs both say a SKILL.md must include `name` and `description`.',
    appliesTo: ['claude-code', 'codex'],
    sources: [
      cite(
        reread(PAGES.ccSkills),
        'supports',
        'Says all frontmatter fields are optional, that `name` defaults to the directory name and `description` falls back to the first non-empty line of the body, that `hooks` and `metadata` are nested maps, and that a field Claude Code does not recognise is ignored without an error.',
      ),
      cite(
        reread(PAGES.agentSkillsSpec),
        'supports',
        'Marks `name` and `description` as required frontmatter fields and `metadata` as an optional map, which is why a portable skill needs both fields.',
      ),
      cite(
        reread(PAGES.codexSkills),
        'supports',
        'States that SKILL.md must include `name` and `description`; it does not say what Codex does with a skill that lacks them, so the detector only words the missing-field finding as a Codex-and-spec portability hint.',
      ),
    ],
    lastVerified: VERIFIED_1115('#191'),
  },
  {
    id: 'ai-config-skills/name-matches-directory',
    detector: 'ai-config-skills',
    title: 'Skill name matches its directory',
    kind: 'tool-fact',
    claim:
      "In Claude Code a skill's `name` sets its command and defaults to the directory name, so a `name` that differs from the directory is valid there, while the Agent Skills specification requires `name` to match the parent directory name.",
    appliesTo: ['claude-code', 'codex'],
    sources: [
      cite(
        reread(PAGES.ccSkills),
        'supports',
        'Says `name` sets the command shown in the `/` menu and typed by the user, defaults to the directory name, and that the directory name also invokes the skill, so the two need not match.',
      ),
      cite(
        reread(PAGES.agentSkillsSpec),
        'supports',
        'Says `name` must match the parent directory name, which is why a difference is reported as a portability hint (info, unscored) for other Agent Skills tools.',
      ),
      cite(reread(PAGES.codexSkills), 'context', 'Does not say whether `name` must match the directory.'),
    ],
    lastVerified: VERIFIED_1115('#192'),
  },
  {
    id: 'ai-config-skills/description-trigger',
    detector: 'ai-config-skills',
    title: 'Skill description is the trigger text',
    kind: 'opinion',
    claim:
      "A skill's `description` is the text the agent reads to decide when to use it, so a missing, very short or duplicated description makes it harder for the agent to pick the right skill.",
    appliesTo: ['claude-code', 'codex'],
    sources: [
      cite(
        reread(PAGES.ccSkills),
        'context',
        'Says an omitted description falls back to the first non-empty line of the body and that description plus `when_to_use` is truncated at 1,536 characters in the skill listing, so the key use case belongs first; it sets no minimum length and does not discuss duplicate descriptions.',
      ),
      cite(
        reread(PAGES.codexSkills),
        'context',
        'Says Codex can choose a skill when a task matches its description and advises front-loading the key use case; it does not measure how length or duplication changes selection.',
      ),
      cite(
        reread(PAGES.agentSkillsSpec),
        'context',
        'Requires a description of 1 to 1,024 characters that says what the skill does and when to use it, with no 12-character minimum.',
      ),
    ],
    unverified: true,
    caveat:
      'Reported as an info-level, unscored hint: no page or eval shows that a short or duplicated description changes whether a skill is chosen, and the 12-character cut-off is the author\'s own.',
    thresholds: [unverified('MIN_DESCRIPTION_CHARS', 12, 'skills-detector.ts:MIN_DESCRIPTION_CHARS', 'characters')],
    lastVerified: VERIFIED_1115('#193'),
  },
  {
    id: 'ai-config-skills/locations-and-bundled-refs',
    detector: 'ai-config-skills',
    title: 'Where skills live and how bundled files resolve',
    kind: 'tool-fact',
    claim:
      "Agent Skills are discovered under `.claude/skills/`, `.agents/skills/` and plugin `skills/<name>/` directories, and files a skill references by relative path resolve from the skill's own directory.",
    appliesTo: ['claude-code', 'codex'],
    sources: [
      cite(
        PAGES.ccSkills,
        'supports',
        'Lists .claude/skills/<name>/SKILL.md for projects and <plugin>/skills/<name>/SKILL.md for plugins, and shows supporting files linked by relative path from SKILL.md; it never mentions .agents/skills.',
      ),
      cite(
        PAGES.codexSkills,
        'supports',
        'Lists .agents/skills in the working directory, its parents and the repository root as Codex repository skill locations, and does not list .codex/skills.',
      ),
      cite(PAGES.agentSkillsSpec, 'supports', 'Says file references inside a skill use relative paths from the skill root.'),
    ],
    lastVerified: VERIFIED,
  },

  {
    id: 'ai-config-skills/body-size',
    detector: 'ai-config-skills',
    title: 'A skill body over the recommended size',
    kind: 'opinion',
    claim:
      'A SKILL.md body should stay under about 5,000 tokens and 500 lines, with detailed reference material in separate files, because the whole body is loaded when the skill is activated.',
    appliesTo: 'all',
    sources: [
      cite(
        { ...PAGES.agentSkillsSpec, readOn: READ_1212 },
        'context',
        'Under progressive disclosure it lists the instructions level as "< 5000 tokens recommended", loaded in full when the skill is activated, and says to keep the main SKILL.md under 500 lines and move detailed reference material to separate files.',
      ),
      cite(
        SKILL_DIR_PAGES.clineSkills,
        'context',
        'Its loading table gives the SKILL.md instructions level, loaded when the skill is triggered, a token cost of under 5k tokens.',
      ),
    ],
    unverified: true,
    caveat:
      'Reported as an info-level, unscored hint: both pages give a recommendation, no tool is documented to enforce it, no eval shows that a smaller body changes what an agent does, and tokens are estimated as characters divided by four.',
    thresholds: [
      { name: 'SKILL_BODY_MAX_TOKENS', value: 5000, unit: 'estimated tokens', where: 'skills-detector.ts:SKILL_BODY_MAX_TOKENS', source: cite({ ...PAGES.agentSkillsSpec, readOn: READ_1212 }, 'supports', 'Says "< 5000 tokens recommended" for the instructions level.') },
      { name: 'SKILL_BODY_MAX_LINES', value: 500, unit: 'lines', where: 'skills-detector.ts:SKILL_BODY_MAX_LINES', source: cite({ ...PAGES.agentSkillsSpec, readOn: READ_1212 }, 'supports', 'Says to keep the main SKILL.md under 500 lines.') },
    ],
    lastVerified: VERIFIED_1212,
  },
  {
    id: 'ai-config-skills/tool-skill-directories',
    detector: 'ai-config-skills',
    title: "Each tool's own project skills directory",
    kind: 'tool-fact',
    claim:
      'Gemini CLI reads project skills from `.gemini/skills/`, Cline from `.cline/skills/`, Cursor from `.cursor/skills/` and, for compatibility, `.codex/skills/`, and OpenCode from `.opencode/skills/`; each skill is a directory holding a SKILL.md.',
    appliesTo: ['gemini-cli', 'cursor'],
    sources: [
      cite(
        SKILL_DIR_PAGES.geminiSkills,
        'supports',
        'Lists workspace skills in .gemini/skills/ or the .agents/skills/ alias, and says the name and description of every enabled skill are injected at session start while the SKILL.md body is added on activation.',
      ),
      cite(
        SKILL_DIR_PAGES.clineSkills,
        'context',
        'Says to place skill directories in .cline/skills/ (workspace) or ~/.cline/skills/ (global), each a directory containing a SKILL.md, with the instructions level described as under 5k tokens.',
      ),
      cite(
        SKILL_DIR_PAGES.cursorSkills,
        'supports',
        'Lists .agents/skills/ and .cursor/skills/ as project-level skill locations and says skills are also loaded from .claude/skills/ and .codex/skills/ for compatibility.',
      ),
      cite(
        SKILL_DIR_PAGES.opencodeSkills,
        'context',
        'Lists .opencode/skills as the project source, with .claude/skills and .agents/skills as project compatibility sources; OpenCode is not one of the tools this catalog names, and neither is Cline.',
      ),
    ],
    caveat:
      'Discovery reads these directories at the repository root only. A `.gemini/skills` description counts toward Gemini CLI\'s always-loaded listing; descriptions in the other four directories are not yet counted toward any agent\'s listing. The Cursor claims, `.codex/skills` included, rest on one page whose address redirected to another product\'s documentation when read, so a person should re-read it. `.factory/skills` is not read: no page was read for it. geminicli.com carries a banner (read 2026-11-14): Gemini CLI was replaced by Antigravity CLI on June 18th, 2026 for unpaid-tier and Google One users; a claim about gemini-cli may not hold for the replacement.',
    lastVerified: VERIFIED_1212,
  },

  // ── ai-config-subagents ─────────────────────────────────────────────────────
  {
    id: 'ai-config-subagents/frontmatter-and-location',
    detector: 'ai-config-subagents',
    title: 'Subagent file and frontmatter',
    kind: 'tool-fact',
    claim:
      'Claude Code requires `name` and `description` in subagent frontmatter, scans `.claude/agents/` recursively, and documents nested maps (`hooks`, `mcpServers`, `experimental`) as valid frontmatter.',
    appliesTo: ['claude-code'],
    sources: [
      cite(
        reread(PAGES.ccSubagents),
        'supports',
        'Says only `name` and `description` are required and that .claude/agents/ is scanned recursively.',
      ),
      cite(
        reread(PAGES.ccSubagents),
        'supports',
        'Documents `hooks`, `mcpServers` and `experimental` as nested maps in subagent frontmatter and says an unrecognised field is ignored without an error, so the detector reports none of them.',
      ),
    ],
    lastVerified: VERIFIED_1115('#194'),
  },
  {
    id: 'ai-config-subagents/model-values',
    detector: 'ai-config-subagents',
    title: 'Subagent model values',
    kind: 'tool-fact',
    claim:
      "A subagent's `model` frontmatter accepts `sonnet`, `opus`, `haiku`, `fable`, `inherit` or a full model ID, which the page defines as a value the `--model` flag accepts.",
    appliesTo: ['claude-code'],
    sources: [
      cite(
        reread(PAGES.ccSubagents),
        'supports',
        'Lists the accepted values as sonnet, opus, haiku, fable, a full model ID such as claude-opus-5-5, or inherit, and describes a full model ID as "a value the --model flag accepts".',
      ),
    ],
    caveat:
      'The detector also accepts `default` and `opusplan`, a `[1m]` suffix and Bedrock or Vertex style ids (`anthropic.claude-…`, `arn:aws:bedrock:…`, `claude-…@date`) silently as `--model` values; the subagents page does not enumerate them, and no page read here lists the `--model` values. Anything else is reported at info.',
    lastVerified: VERIFIED_1115('#176'),
  },
  {
    id: 'ai-config-subagents/tool-names',
    detector: 'ai-config-subagents',
    title: 'Subagent tool names',
    kind: 'tool-fact',
    claim:
      'A subagent `tools` entry is a tool name from the Claude Code tools reference, the `Task` alias of `Agent`, a parenthesised form such as `Agent(worker)`, an `mcp__` tool name or `*`, so any other name (apart from legacy names the detector still accepts silently) is a likely typo.',
    appliesTo: ['claude-code'],
    sources: [
      cite(
        reread(PAGES.ccSubagents),
        'supports',
        'Documents `Agent(agent_type)` parenthesised entries, the `Task(...)` alias that still works after the rename to Agent, and `mcp__server__*` entries in `tools`; it does not say how a name that matches no tool is handled when other entries resolve.',
      ),
      cite(
        reread(PAGES.ccTools),
        'supports',
        'Its tool table lists the names the detector accepts, including Skill, LSP, PowerShell, Monitor, TaskStop, SendMessage and ToolSearch, and says the names are the exact strings used in subagent tool lists.',
      ),
    ],
    caveat:
      'LS, MultiEdit, NotebookRead, BashOutput, KillBash, KillShell and SlashCommand have no row in the tools reference but are accepted silently because real configs still use them.',
    lastVerified: VERIFIED_1115('#177'),
  },
  {
    id: 'ai-config-subagents/duplicate-prompts',
    detector: 'ai-config-subagents',
    title: 'Near-identical subagent prompts',
    kind: 'opinion',
    claim:
      'Two subagents whose prompt bodies are at least 80 percent identical are usually a copy-paste that should be consolidated or differentiated.',
    appliesTo: ['claude-code'],
    sources: [],
    unverified: true,
    thresholds: [
      unverified('DUP_SIMILARITY', 0.8, 'subagents-detector.ts:DUP_SIMILARITY', 'Jaccard similarity'),
      unverified('MIN_BODY_LINES', 5, 'subagents-detector.ts:MIN_BODY_LINES', 'normalized lines'),
      unverified('minimum normalized line length', 8, 'subagents-detector.ts:normalizeBodyLines', 'characters'),
    ],
    lastVerified: VERIFIED,
  },

  // ── ai-config-hooks-settings ────────────────────────────────────────────────
  {
    id: 'ai-config-hooks-settings/settings-files',
    detector: 'ai-config-hooks-settings',
    title: 'Hooks in Claude Code settings files',
    kind: 'tool-fact',
    claim:
      'Claude Code reads `hooks` from `.claude/settings.json` and `.claude/settings.local.json` as event-keyed groups of `{type: command, command}` entries, and a file that is not valid strict JSON is not loaded.',
    appliesTo: ['claude-code'],
    sources: [
      cite(
        PAGES.ccHooks,
        'supports',
        'Lists .claude/settings.json and .claude/settings.local.json as hook locations and shows event, matcher group and hooks array nesting with `type: command` handlers, alongside http, mcp_tool, prompt and agent handler types the detector does not audit.',
      ),
      cite(
        PAGES.ccSettings,
        'supports',
        'Says settings files are strict JSON so a comment or trailing comma is a syntax error, and that an invalid project or local file raises a Settings Error and is skipped in a -p run.',
      ),
    ],
    lastVerified: VERIFIED,
  },
  {
    id: 'ai-config-hooks-settings/project-dir-quoting',
    detector: 'ai-config-hooks-settings',
    title: 'Quoting the project directory in hook commands',
    kind: 'tool-fact',
    claim:
      'In a shell-form command hook (no `args`) an unquoted `$CLAUDE_PROJECT_DIR` path is split by the shell when the project path contains a space, while a hook with `args` set runs in exec form with no shell, needs no quoting, and has the braced `${CLAUDE_PROJECT_DIR}` placeholder substituted into `command` and `args`.',
    appliesTo: ['claude-code'],
    sources: [
      cite(
        reread(PAGES.ccHooks),
        'supports',
        'Says a command hook runs in shell form when `args` is omitted, where the shell tokenizes the string and each path placeholder should be wrapped in double quotes.',
      ),
      cite(
        reread(PAGES.ccHooks),
        'supports',
        'Says a hook with `args` set runs in exec form with no shell and each element is passed as one argument with no quoting, so the quoting hint is not raised for exec-form hooks.',
      ),
      cite(
        reread(PAGES.ccHooks),
        'supports',
        'Documents `${CLAUDE_PROJECT_DIR}` (braced) as the path placeholder, substituted as plain strings into `command` and each `args` element in exec form; the unbraced `$CLAUDE_PROJECT_DIR` appears only as an environment variable or shell expansion, so the detector reports an unbraced use in exec form as an info hint.',
      ),
    ],
    lastVerified: VERIFIED_1115('#195'),
  },
  {
    id: 'ai-config-hooks-settings/remote-pipe',
    detector: 'ai-config-hooks-settings',
    title: 'Hook that pipes a download into a shell',
    kind: 'opinion',
    claim:
      "A hook command that pipes curl or wget output straight into a shell runs whatever the remote host serves with the user's own permissions.",
    appliesTo: ['claude-code'],
    sources: [],
    unverified: true,
    lastVerified: VERIFIED,
  },
  {
    id: 'ai-config-hooks-settings/missing-script',
    detector: 'ai-config-hooks-settings',
    title: 'Hook script missing from the repository',
    kind: 'repo-fact',
    claim: 'A repo-relative script that a hook command runs is not present in the scanned repository.',
    appliesTo: 'all',
    sources: [],
    lastVerified: VERIFIED,
  },

  {
    id: 'ai-config-hooks-settings/permission-rules',
    detector: 'ai-config-hooks-settings',
    title: 'Permission rules Claude Code skips',
    kind: 'tool-fact',
    claim:
      'A permission rule is `Tool` or `Tool(specifier)` and ends at its closing parenthesis; Claude Code skips a settings-file rule that does not, an `mcp__` rule with parentheses, and an allow rule whose tool-name glob has no literal `mcp__<server>__` prefix, and a rule for a tool name it does not know matches nothing.',
    appliesTo: ['claude-code'],
    sources: [
      cite(
        SKIPPED_ENTRY_PAGES.permissions,
        'supports',
        'Gives the two rule forms, says a settings-file `mcp__` rule with parentheses is skipped, that an unanchored allow glob is skipped, and that a deny or ask rule for an unknown tool gets a startup warning unless the name has `_` or `*` in it or is a removed tool.',
      ),
      cite(SKIPPED_ENTRY_PAGES.tools, 'supports', 'Says the listed tool names are the exact strings used in permission rules, subagent tool lists and hook matchers.'),
    ],
    lastVerified: VERIFIED_1222,
  },
  {
    id: 'ai-config-hooks-settings/hook-names',
    detector: 'ai-config-hooks-settings',
    title: 'Hook events, handler types and tool matchers',
    kind: 'tool-fact',
    claim:
      'Hooks run only under a documented event name, with a handler type of command, http, mcp_tool, prompt or agent; on tool events a matcher of only letters, digits, `_`, `-`, spaces, `,` and `|` is compared with the tool name as an exact string or a list.',
    appliesTo: ['claude-code'],
    sources: [
      cite(SKIPPED_ENTRY_PAGES.hooks, 'supports', 'Lists every hook event, the five handler types, the events whose matcher is a tool name, and how a matcher is read as an exact name, a list or a regular expression.'),
      cite(SKIPPED_ENTRY_PAGES.settings, 'supports', 'Says Claude Code skips an unknown hook event name and keeps the rest of the file in effect.'),
    ],
    lastVerified: VERIFIED_1222,
  },
  {
    id: 'ai-config-rule-activation/claude-rules',
    detector: 'ai-config-rule-activation',
    title: 'What scopes a Claude Code rule file',
    kind: 'tool-fact',
    claim:
      '`paths` is the only frontmatter field Claude Code reads from a `.claude/rules` file: glob patterns relative to the directory that holds the `.claude` folder, where an unclosed `[` makes a pattern match nothing; without `paths`, or when the YAML does not parse, the rule loads in every session.',
    appliesTo: ['claude-code'],
    sources: [
      cite(
        SKIPPED_ENTRY_PAGES.memory,
        'supports',
        'Says any other field is ignored without an error, `paths` takes a YAML list or a comma-separated string, a pattern whose `[` cannot be read as a bracket expression is invalid and matches nothing, and frontmatter that does not parse is ignored.',
      ),
    ],
    lastVerified: VERIFIED_1222,
  },

  // ── ai-config-mcp ───────────────────────────────────────────────────────────
  {
    id: 'ai-config-mcp/file-format',
    detector: 'ai-config-mcp',
    title: 'Project MCP config format',
    kind: 'tool-fact',
    claim:
      'Claude Code reads project MCP servers from `.mcp.json` under a top-level `mcpServers` key, where a stdio server is defined by a `command` (with `args` and `env`) and a remote server by a `url` plus a `type`; an entry with a `url` but no `type` is read as a stdio server and skipped with a configuration error.',
    appliesTo: ['claude-code'],
    sources: [
      cite(
        reread(PAGES.ccMcp),
        'supports',
        'Shows project servers in .mcp.json under a top-level mcpServers key, with command, args and env for stdio servers and a url (with a type) for remote servers.',
      ),
      cite(
        reread(PAGES.ccMcp),
        'supports',
        'Says an entry with a `url` but no `type` is read as a stdio server and skipped with a configuration error, which is why the detector reports it as an info-level, unscored hint rather than a scored warning.',
      ),
    ],
    lastVerified: VERIFIED_1115('#196'),
  },
  {
    id: 'ai-config-mcp/duplicate-names',
    unverified: true,
    detector: 'ai-config-mcp',
    title: 'Duplicate MCP server names',
    kind: 'tool-fact',
    claim: 'When `.mcp.json` defines the same server name twice, JSON parsing keeps only the last definition and silently drops the earlier one.',
    appliesTo: ['claude-code'],
    sources: [
      cite(
        PAGES.rfc8259,
        'context',
        'Says behaviour for non-unique object names is unpredictable and that many implementations report only the last pair, while others reject the text or keep every pair.',
      ),
      cite(
        PAGES.ccMcp,
        'context',
        'Says duplicate server names across scopes resolve to the highest-precedence source, and does not say how a duplicate key inside one .mcp.json file is handled.',
      ),
    ],
    lastVerified: VERIFIED,
  },
  {
    id: 'ai-config-mcp/placeholders-and-paths',
    detector: 'ai-config-mcp',
    title: 'MCP placeholders and local paths',
    kind: 'repo-fact',
    claim:
      'An `env` value in `.mcp.json` that is empty or a placeholder was never filled in, and a local command or script path in it does not exist in the repository.',
    appliesTo: 'all',
    sources: [
      cite(
        PAGES.ccMcp,
        'context',
        'Documents ${VAR} expansion in env values, which is what the detector recommends in place of a placeholder, and says an unset ${VAR} is passed through unexpanded.',
      ),
    ],
    lastVerified: VERIFIED,
  },

  {
    id: 'ai-config-mcp/unpinned-launch',
    detector: 'ai-config-mcp',
    title: 'MCP server launched from an unpinned package or image',
    kind: 'repo-fact',
    claim:
      'A committed MCP config (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.gemini/settings.json` or `.codex/config.toml`) starts a server through a package runner (npx, bunx, pnpm/yarn dlx, npm exec, uvx, uv tool run, pipx run) or a container image (docker/podman run) whose reference names no exact version, commit SHA, version tag or image digest.',
    appliesTo: 'all',
    sources: [],
    lastVerified: { date: '2026-12-07', by: 'agent run 2026-12-07 (issue #280)' },
  },

  // ── ai-config-cursor-rules ──────────────────────────────────────────────────
  {
    id: 'ai-config-cursor-rules/rule-files',
    detector: 'ai-config-cursor-rules',
    title: 'Cursor rule files and frontmatter',
    kind: 'tool-fact',
    claim: 'Cursor project rules are `.mdc` files under `.cursor/rules/` whose frontmatter holds `description`, `globs` and `alwaysApply`.',
    appliesTo: ['cursor'],
    sources: [
      cite(
        PAGES.cursorRules,
        'supports',
        'Says project rules live in .cursor/rules, must use the .mdc extension, may sit in subfolders and carry description, globs and alwaysApply frontmatter.',
      ),
    ],
    lastVerified: VERIFIED,
  },
  {
    id: 'ai-config-cursor-rules/no-trigger',
    detector: 'ai-config-cursor-rules',
    title: 'Cursor rule with no trigger',
    kind: 'tool-fact',
    claim: 'A Cursor rule with no `description`, no `globs` and `alwaysApply` false is a manual rule that Cursor includes only when it is @-mentioned in chat.',
    appliesTo: ['cursor'],
    sources: [
      cite(
        { ...PAGES.cursorRules, readOn: '2026-11-15' },
        'supports',
        'Lists alwaysApply false with neither globs nor a description as included only when you @-mention the rule in chat (Apply Manually).',
      ),
    ],
    lastVerified: { date: '2026-11-15', by: 'agent run 2026-11-15 (issue #178)' },
  },
  {
    id: 'ai-config-cursor-rules/glob-semantics',
    detector: 'ai-config-cursor-rules',
    title: 'Cursor rule glob matching',
    kind: 'tool-fact',
    claim:
      'Cursor documents a slashless glob such as `*.ts` as matching .ts files in the root only (`**/*.ts` matches any directory), and a rule whose `globs` match no file is auto-attached to nothing.',
    appliesTo: ['cursor'],
    sources: [
      cite(
        { ...PAGES.cursorRules, readOn: '2026-11-15' },
        'supports',
        'Documents `*.ts` as all .ts files in the root and `**/*.ts` as all .ts files in any directory.',
      ),
      cite({ ...PAGES.cursorRules, readOn: '2026-11-15' }, 'supports', 'Lists a rule with globs as applied when a file matches the specified pattern.'),
    ],
    lastVerified: { date: '2026-11-15', by: 'agent run 2026-11-15 (issue #197)' },
  },

  // ── ai-config-copilot-instructions ──────────────────────────────────────────
  {
    id: 'ai-config-copilot-instructions/path-specific-files',
    detector: 'ai-config-copilot-instructions',
    title: 'Copilot path-specific instruction files',
    kind: 'tool-fact',
    claim:
      'Copilot reads path-specific instructions only from files under `.github/instructions/` (subdirectories allowed) whose name ends with `.instructions.md` and that scope themselves with an `applyTo` frontmatter glob, while `.github/copilot-instructions.md` is repository-wide and has no `applyTo`.',
    appliesTo: ['copilot'],
    sources: [
      cite(
        { ...PAGES.ghRepoInstructions, readOn: '2026-11-15' },
        'supports',
        'Says a path-specific file name must end with .instructions.md, may sit in subdirectories of .github/instructions, uses an applyTo frontmatter keyword, and that .github/copilot-instructions.md is repository-wide without applyTo.',
      ),
      cite(
        { ...PAGES.vscodeInstructionsRef, readOn: '2026-11-15' },
        'supports',
        'Places project instructions at .github/instructions/**/*.instructions.md with an optional YAML header and says copilot-instructions.md does not require frontmatter.',
      ),
    ],
    lastVerified: { date: '2026-11-15', by: 'agent run 2026-11-15 (issue #198)' },
  },
  {
    id: 'ai-config-copilot-instructions/apply-to-default',
    detector: 'ai-config-copilot-instructions',
    title: 'Copilot instructions without applyTo',
    kind: 'tool-fact',
    claim: 'In VS Code a path-specific Copilot instructions file with neither `description` nor `applyTo` is left available for manual attachment rather than applied automatically, and `applyTo` has no default pattern.',
    appliesTo: ['copilot'],
    sources: [
      cite(
        { ...PAGES.vscodeInstructionsRef, readOn: '2026-11-15' },
        'supports',
        'Says that in Local sessions a file omitting both description and applyTo is left available for manual attachment rather than automatic activation, and that there is no default pattern.',
      ),
      cite({ ...PAGES.ghRepoInstructions, readOn: '2026-11-15' }, 'context', 'Does not say what happens when applyTo is omitted.'),
    ],
    caveat: 'Stated for VS Code Local sessions; other Copilot surfaces may treat a file without applyTo differently, so the finding is informational.',
    lastVerified: { date: '2026-11-15', by: 'agent run 2026-11-15 (issue #179)' },
  },
  {
    id: 'ai-config-copilot-instructions/glob-semantics',
    detector: 'ai-config-copilot-instructions',
    title: 'Copilot applyTo glob matching',
    kind: 'tool-fact',
    claim: 'An `applyTo` glob such as `*.py` without a slash matches only the current (root) directory, `**` or `**/*` matches all files, and a glob that matches no file never applies.',
    appliesTo: ['copilot'],
    sources: [
      cite(
        { ...PAGES.ghRepoInstructions, readOn: '2026-11-15' },
        'supports',
        'Gives `*.py` as matching the .py files in the current directory only, `**/*.py` as matching recursively, and `**` or `**/*` as matching all files in all directories.',
      ),
      cite(
        { ...PAGES.vscodeInstructionsRef, readOn: '2026-11-15' },
        'supports',
        'Says patterns are relative to the project root and that `*.py` matches only root-level files.',
      ),
    ],
    lastVerified: { date: '2026-11-15', by: 'agent run 2026-11-15 (issue #180)' },
  },

  // ── ai-config-windsurf-rules ────────────────────────────────────────────────
  {
    id: 'ai-config-windsurf-rules/legacy-always-on',
    unverified: true,
    detector: 'ai-config-windsurf-rules',
    title: 'Windsurf legacy rules file',
    kind: 'tool-fact',
    claim: '`.windsurfrules` is Windsurf\'s legacy workspace-wide rules file and every rule in it is fed to the model on every request.',
    appliesTo: ['windsurf'],
    sources: [
      cite(
        PAGES.windsurfRules,
        'context',
        'Says the legacy .windsurf/rules/*.md, .windsurf/global_rules.md and .windsurfrules files are imported by default and names global_rules.md as always-on, but does not describe .windsurfrules as always-on, and the page has moved to docs.devin.ai with .devin/rules as the primary location.',
      ),
    ],
    lastVerified: VERIFIED,
  },
  {
    id: 'ai-config-windsurf-rules/scoped-rules',
    unverified: true,
    detector: 'ai-config-windsurf-rules',
    title: 'Windsurf scoped rule files',
    kind: 'tool-fact',
    claim: 'Windsurf supports scoped rule files in `.windsurf/rules/*.md` that activate by glob, manually or by model decision.',
    appliesTo: ['windsurf'],
    sources: [
      cite(
        PAGES.windsurfRules,
        'context',
        'Documents Devin Local, not Windsurf: lists always_on, glob, model_decision and manual triggers for rule files with globs set in frontmatter, and says legacy .windsurf/rules/*.md files are still imported.',
      ),
    ],
    lastVerified: VERIFIED,
  },
  {
    id: 'ai-config-windsurf-rules/language-scoping',
    unverified: true,
    detector: 'ai-config-windsurf-rules',
    title: 'Language-specific rules belong in scoped files',
    kind: 'opinion',
    claim:
      'An always-on rules file with headings for two or more distinct languages or frameworks mixes rule sets that are cheaper as glob-scoped rules.',
    appliesTo: ['windsurf'],
    sources: [
      cite(
        PAGES.windsurfRules,
        'context',
        'Says rules cost tokens on every message and should be short and specific, with a skill preferred for occasional needs, but does not recommend splitting language-specific rules into glob-triggered files.',
      ),
    ],
    thresholds: [unverified('MIN_DISTINCT_TOPICS', 2, 'windsurf-detector.ts:MIN_DISTINCT_TOPICS', 'distinct topics')],
    lastVerified: VERIFIED,
  },

  // ── instruction-file formats (pcic-k1t3.10) ─────────────────────────────────
  // What core discovers as always-loaded instruction prose, and when each tool
  // loads it. Kept under context-bloat, whose cost claim rests on the files a
  // tool loads; cross-tool-parity reads the activation part (rule-activation.ts).
  {
    id: 'context-bloat/codex-agents-override',
    detector: 'context-bloat',
    title: 'Codex reads AGENTS.override.md before AGENTS.md',
    kind: 'tool-fact',
    claim:
      'In each directory from the project root down to the working directory Codex reads AGENTS.override.md if present, otherwise AGENTS.md, at most one file per directory, and concatenates them root first.',
    appliesTo: ['codex'],
    sources: [
      cite(
        PAGES.codexAgentsMd,
        'supports',
        'Says Codex checks AGENTS.override.md, then AGENTS.md, then any project_doc_fallback_filenames in each directory, includes at most one file per directory, concatenates them from the root down and stops at project_doc_max_bytes (32 KiB by default).',
      ),
    ],
    lastVerified: VERIFIED_FORMATS,
  },
  {
    id: 'context-bloat/devin-local-rule-files',
    detector: 'context-bloat',
    title: 'Devin Local (Windsurf) rule files and triggers',
    kind: 'tool-fact',
    claim:
      'Devin Local loads one rule per file from .devin/rules/*.md, imports the legacy .windsurf/rules/*.md and .windsurfrules files by default, treats .devin/global_rules.md, AGENTS.md and AGENT.md as always-on rules, and loads a rule file every session only when its trigger is always_on (glob, model_decision and manual load it conditionally).',
    appliesTo: ['devin-local'],
    sources: [
      cite(
        PAGES.devinCustomizations,
        'supports',
        'Lists .devin/rules/*.md (one rule per file), says the legacy .windsurf/rules/*.md and .windsurfrules files are imported by default, names .devin/global_rules.md, AGENTS.md, AGENTS.local.md and AGENT.md as always-on, and defines the always_on, glob, model_decision and manual triggers; it states no size limit and does not describe subdirectories of the rules directory.',
      ),
    ],
    caveat:
      'docs.windsurf.com redirects to these Devin Local docs, so the record names Devin Local rather than Windsurf; whether a Windsurf build still on its own docs behaves the same is not shown. PromptCI reads only the top level of each rules directory, as the page describes. Because the page states no size limit, the tighter .windsurfrules size thresholds (context-bloat/windsurf-truncation, itself unverified) apply only to the legacy .windsurfrules file; files in .windsurf/rules/ and .devin/ get the generic thresholds.',
    lastVerified: VERIFIED_FORMATS,
  },
  {
    id: 'context-bloat/kiro-steering',
    detector: 'context-bloat',
    title: 'Kiro steering files and inclusion modes',
    kind: 'tool-fact',
    claim:
      'Kiro reads workspace steering files from .kiro/steering/ and loads one into every interaction unless its frontmatter inclusion is fileMatch, manual or auto (always is the default with no frontmatter).',
    appliesTo: ['kiro'],
    sources: [
      cite(
        PAGES.kiroSteering,
        'supports',
        'Says workspace steering files live under .kiro/steering/, that inclusion always (the default) loads a file into every interaction, fileMatch loads it for files matching fileMatchPattern, manual on a #steering-file-name mention and auto when the request matches its description, and that AGENTS.md is always included.',
      ),
    ],
    lastVerified: VERIFIED_FORMATS,
  },
  {
    id: 'context-bloat/roo-code-rules',
    detector: 'context-bloat',
    title: 'Roo Code rule directories and mode rules',
    kind: 'tool-fact',
    claim:
      'Roo Code reads workspace rules recursively from .roo/rules/ (falling back to a .roorules file), mode-specific rules from .roo/rules-<mode>/ or .roorules-<mode> that apply only in that mode, and AGENTS.md (or AGENT.md) by default.',
    appliesTo: ['roo-code'],
    sources: [
      cite(
        PAGES.rooInstructions,
        'supports',
        'Lists .roo/rules/ with .roorules as its fallback, .roo/rules-{modeSlug}/ with .roorules-{modeSlug} as its fallback, says files in rule directories are read recursively and sorted by name, that mode-specific instructions apply only to that mode, and that AGENTS.md (AGENT.md as a fallback) loads by default.',
      ),
    ],
    caveat:
      'The page gives .md and .txt as examples of rule files without listing every accepted extension; PromptCI reads .md, .txt and the Cursor-style .mdc files some repositories keep there.',
    lastVerified: VERIFIED_FORMATS,
  },
  {
    id: 'context-bloat/amazon-q-rules',
    detector: 'context-bloat',
    title: 'Amazon Q Developer project rules',
    kind: 'tool-fact',
    claim:
      'Amazon Q Developer reads Markdown project rules from .amazonq/rules in the project root and uses them as context in every chat in that project.',
    appliesTo: ['amazon-q'],
    sources: [
      cite(
        PAGES.amazonQRules,
        'supports',
        'Says project rules are Markdown files in {{project-root}}/.amazonq/rules and that Amazon Q uses them as context automatically whenever a developer chats within the project; a person can toggle a rule off for one chat session.',
      ),
    ],
    lastVerified: VERIFIED_FORMATS,
  },
  {
    id: 'context-bloat/junie-guidelines',
    detector: 'context-bloat',
    title: 'Junie guideline files',
    kind: 'tool-fact',
    claim:
      'Junie reads project guidelines from .junie/AGENTS.md, else the root AGENTS.md together with .junie/playbook.md and .junie/rules/*.md, else the legacy .junie/guidelines.md file or .junie/guidelines/ folder, and adds them to every task.',
    appliesTo: ['junie'],
    sources: [
      cite(
        PAGES.junieGuidelines,
        'supports',
        'Lists the three steps in that discovery order, calls .junie/guidelines.md and .junie/guidelines/ the legacy format that is still supported, and says Junie adds the guidelines to every task it works on.',
      ),
    ],
    caveat:
      'The page does not say whether the files of a later step are read when an earlier one exists, so PromptCI scans every one it finds.',
    lastVerified: VERIFIED_FORMATS,
  },

  // ── effective-context (pcic-k1t3.2, pcic-k1t3.4) ─────────────────────────────
  // The loader findings and format migrations. Each row of the loader table
  // (loader-table.ts) carries its own sources too; these records are the claims
  // the findings themselves depend on.
  {
    id: 'effective-context/claude-agents-md',
    detector: 'effective-context',
    title: 'Claude Code reads AGENTS.md only without a CLAUDE.md',
    kind: 'tool-fact',
    claim: 'By default Claude Code reads AGENTS.md only when there is no CLAUDE.md in the working directory or above it, unless a CLAUDE.md imports it.',
    appliesTo: ['claude-code'],
    sources: [
      cite(
        { url: 'https://code.claude.com/docs/en/memory', title: 'Claude Code: Memory', readOn: READ_1208 },
        'supports',
        'Says Claude reads AGENTS.md only when you have no CLAUDE.md in your working directory or above it, and that an @AGENTS.md import in a CLAUDE.md loads it.',
      ),
    ],
    caveat: 'A project-instructions setting can load both files; the scan cannot see it, so the finding is info and worded as likely.',
    lastVerified: VERIFIED_1208,
  },
  {
    id: 'effective-context/cursor-md-rules',
    detector: 'effective-context',
    title: 'Cursor project rules need the .mdc extension',
    kind: 'tool-fact',
    claim: "A plain .md file in .cursor/rules is ignored by Cursor's rules system, which loads project rules only from .mdc files.",
    appliesTo: ['cursor'],
    sources: [
      cite(
        { url: 'https://docs.grok.com/build/agents-window/rules', title: 'Rules (cursor.com/docs/rules redirects here; Grok Build docs)', readOn: READ_1208 },
        'supports',
        'Says project rules must use the .mdc extension and a plain .md file in .cursor/rules is ignored by the rules system, while the Terminal UI reads .md rules.',
      ),
    ],
    caveat: 'cursor.com/docs/rules now redirects to docs.grok.com, a Grok Build-branded page; the Terminal UI exception is part of the finding text.',
    lastVerified: VERIFIED_1208,
  },
  {
    id: 'effective-context/junie-guidelines',
    detector: 'effective-context',
    title: 'Junie falls back to its legacy guidelines',
    kind: 'tool-fact',
    claim: 'Junie looks for .junie/AGENTS.md, then the root AGENTS.md, and reads the legacy .junie/guidelines.md only as the last step of that lookup.',
    appliesTo: ['junie'],
    sources: [
      cite(
        PAGES.junieGuidelines,
        'supports',
        'Gives the lookup order .junie/AGENTS.md, the root AGENTS.md, then the legacy .junie/guidelines.md file or folder, which it calls still supported.',
      ),
    ],
    caveat: 'The page gives an order, not an explicit "only when the earlier files are missing", so the finding says the guidelines may not reach Junie and is info.',
    lastVerified: VERIFIED_1208,
  },
  {
    id: 'effective-context/format-migrations',
    detector: 'effective-context',
    title: 'Format migrations: .cursorrules, .md rules, Junie guidelines, a CLAUDE.md copy',
    kind: 'tool-fact',
    claim:
      "Cursor's current rules documentation describes project rules only as .mdc files under .cursor/rules, Junie reads .junie/AGENTS.md first, and Claude Code reads AGENTS.md when no CLAUDE.md exists, so each migration keeps the same text loaded.",
    appliesTo: ['cursor', 'junie', 'claude-code'],
    sources: [
      cite(
        { url: 'https://docs.grok.com/build/agents-window/rules', title: 'Rules (cursor.com/docs/rules redirects here; Grok Build docs)', readOn: READ_1208 },
        'supports',
        'Describes project rules as .mdc files in .cursor/rules with description, globs and alwaysApply frontmatter, and does not mention .cursorrules.',
      ),
      cite(
        PAGES.junieGuidelines,
        'supports',
        'Reads .junie/AGENTS.md first and calls .junie/guidelines.md the legacy format.',
      ),
      cite(
        { url: 'https://code.claude.com/docs/en/memory', title: 'Claude Code: Memory', readOn: READ_1208 },
        'supports',
        'Says Claude reads AGENTS.md when there is no CLAUDE.md in the working directory or above it.',
      ),
    ],
    caveat: 'The Cursor page no longer mentions .cursorrules at all, so the migration is offered as info, never as "ignored".',
    lastVerified: VERIFIED_1208,
  },

  // ── skill-supply-chain ──────────────────────────────────────────────────────
  {
    id: 'skill-supply-chain/trust-model',
    detector: 'skill-supply-chain',
    title: 'A skill is untrusted code',
    kind: 'tool-fact',
    claim:
      "An installed Agent Skill is instructions plus bundled scripts that the agent loads on demand and runs with the user's own permissions, so a third-party skill is untrusted code.",
    appliesTo: ['claude-code', 'codex'],
    sources: [
      cite(
        PAGES.skillsOverview,
        'supports',
        "Says to use skills only from trusted sources, that a malicious skill can direct Claude to call tools or run code, and that in Claude Code skills have the same network access as any other program on the user's computer.",
      ),
      cite(
        PAGES.ccSkills,
        'supports',
        'Warns that a project skill can grant itself broad tool access through allowed-tools even in an untrusted folder so repository skills need review, but does not state in so many words that scripts run with user permissions.',
      ),
      cite(PAGES.agentSkillsSpec, 'context', 'Defines scripts/ as executable code agents can run and says the SKILL.md body loads when the skill activates.'),
      cite(
        PAGES.codexSkills,
        'context',
        'Says Codex loads the full SKILL.md only when it uses the skill and that scripts are optional, and says nothing about approval or sandboxing of skill scripts.',
      ),
    ],
    lastVerified: VERIFIED,
  },
  {
    id: 'skill-supply-chain/code-abuse-patterns',
    unverified: true,
    detector: 'skill-supply-chain',
    title: 'Code patterns typical of a malicious or fragile skill',
    kind: 'opinion',
    claim:
      'Piping fetched content into a shell or eval, decoding then executing a payload, reading credential stores next to network calls and installing unpinned remote dependencies are characteristic of a malicious or fragile skill.',
    appliesTo: ['claude-code', 'codex'],
    sources: [
      cite(
        PAGES.skillsOverview,
        'context',
        'Tells reviewers to look for unexpected network calls and file access, and says skills that fetch external URLs pose particular risk and can be compromised if their dependencies change; it names no specific pipe-to-shell or encoding pattern.',
      ),
    ],
    lastVerified: VERIFIED,
  },
  {
    id: 'skill-supply-chain/hidden-and-injected-text',
    detector: 'skill-supply-chain',
    title: 'Hidden and injected text in a skill',
    kind: 'tool-fact',
    claim:
      'An agent reads a skill\'s raw text including HTML comments, hidden-element markup and invisible Unicode characters that rendered Markdown hides from a human reviewer, so such text can carry instructions.',
    appliesTo: ['claude-code', 'codex'],
    sources: [],
    unverified: true,
    thresholds: [unverified('BLOB_RE minimum run', 200, 'skill-supply-chain.ts:BLOB_RE', 'base64 characters')],
    lastVerified: VERIFIED,
  },
  {
    id: 'instruction-hidden-text/hidden-and-injected-text',
    detector: 'instruction-hidden-text',
    title: 'Hidden and injected text in an instruction file',
    kind: 'tool-fact',
    claim:
      'An agent reads an instruction file\'s raw text, including invisible Unicode characters (tag characters, bidi controls, zero-width characters) that rendered Markdown hides from a human reviewer, so such characters, and prompt-injection override or concealment phrasing, can carry instructions into every session that loads the file.',
    appliesTo: 'all',
    sources: [],
    unverified: true,
    lastVerified: { date: '2026-12-07', by: 'agent run 2026-12-07 (issue #279)' },
  },
  {
    id: 'skill-supply-chain/permission-bypass-flags',
    detector: 'skill-supply-chain',
    title: 'Flags that switch off agent permission prompts',
    kind: 'tool-fact',
    claim:
      '`--dangerously-skip-permissions`, `bypassPermissions`, `--dangerously-bypass-approvals-and-sandbox`, `--yolo` and `--allow-all-tools` each switch off an AI coding tool permission prompts or sandbox.',
    appliesTo: ['claude-code', 'codex', 'gemini-cli', 'copilot'],
    sources: [
      cite(
        PAGES.ccCli,
        'supports',
        'Describes --dangerously-skip-permissions as skipping permission prompts and equivalent to --permission-mode bypassPermissions.',
      ),
      cite(
        PAGES.codexCli,
        'supports',
        'Lists --dangerously-bypass-approvals-and-sandbox with the alias --yolo as running every command without approvals or sandboxing, for use only in a hardened environment.',
      ),
      cite(
        PAGES.geminiCli,
        'supports',
        'Lists --yolo as a deprecated auto-approve flag replaced by --approval-mode=yolo, a newer spelling the detector flag list does not match.',
      ),
      cite(
        PAGES.copilotCli,
        'supports',
        'Says --allow-all-tools grants blanket tool permissions without a model safety review or approval prompts; --yolo appears only as a slash-command alias in the part of the page read.',
      ),
    ],
    caveat:
      'geminicli.com carries a banner (read 2026-11-14): Gemini CLI was replaced by Antigravity CLI on June 18th, 2026 for unpaid-tier and Google One users, and it has not been optimized for Gemini 4 Argon; a claim about gemini-cli may not hold for the replacement.',
    lastVerified: VERIFIED,
  },
  {
    id: 'skill-supply-chain/bundle-completeness',
    detector: 'skill-supply-chain',
    title: 'Skill content the scan could not review',
    kind: 'repo-fact',
    claim:
      'Skill content past the scan caps, such as binaries, archives, oversized files and bundles of more than 200 files, was not inspected, and a SKILL.md that runs a script found nowhere cannot be reviewed.',
    appliesTo: 'all',
    sources: [],
    thresholds: [
      unverified('MAX_BUNDLED_FILES_PER_SKILL', 200, 'discovery.ts:MAX_BUNDLED_FILES_PER_SKILL', 'files'),
      unverified('MAX_SCAN_BYTES', 20 * 1024 * 1024, 'skill-supply-chain.ts:MAX_SCAN_BYTES', 'bytes'),
      unverified('MAX_SCAN_FILES', 2000, 'skill-supply-chain.ts:MAX_SCAN_FILES', 'files'),
      unverified('MAX_SCAN_LINES', 3_000_000, 'skill-supply-chain.ts:MAX_SCAN_LINES', 'lines'),
      unverified('MAX_FILE_SIZE', 500 * 1024, 'discovery.ts:MAX_FILE_SIZE', 'bytes'),
      unverified('oversized file head and tail window', 500 * 1024, 'skill-supply-chain.ts:loadDocs (MAX_FILE_SIZE)', 'bytes'),
      unverified('BINARY_CHECK_BYTES', 512, 'discovery.ts:BINARY_CHECK_BYTES', 'bytes'),
      unverified('MAX_SCAN_WINDOW', 2000, 'skill-supply-chain.ts:MAX_SCAN_WINDOW', 'characters'),
      unverified('WINDOW_OVERLAP', 600, 'skill-supply-chain.ts:WINDOW_OVERLAP', 'characters'),
      unverified('MAX_HITS_PER_RULE_FILE', 25, 'skill-supply-chain.ts:MAX_HITS_PER_RULE_FILE', 'hits'),
      unverified('MAX_EVIDENCE', 5, 'skill-supply-chain.ts:MAX_EVIDENCE', 'evidence lines'),
      unverified('MAX_FS_CHECKS_PER_DOC', 200, 'skill-supply-chain.ts:MAX_FS_CHECKS_PER_DOC', 'lookups'),
      unverified('MAX_PIPE_HOPS', 16, 'skill-supply-chain.ts:MAX_PIPE_HOPS', 'pipe stages'),
      unverified('MAX_JOINED_LINES', 20, 'skill-supply-chain.ts:MAX_JOINED_LINES', 'lines'),
      unverified('MAX_JOINED_CHARS', 4000, 'skill-supply-chain.ts:MAX_JOINED_CHARS', 'characters'),
      unverified('MAX_LOOP_JOINED_LINES', 200, 'skill-supply-chain.ts:MAX_LOOP_JOINED_LINES', 'lines'),
      unverified('MAX_LOOP_JOINED_CHARS', 20000, 'skill-supply-chain.ts:MAX_LOOP_JOINED_CHARS', 'characters'),
      unverified('MAX_BUNDLE_LISTING', 20_000, 'ai-config.ts:MAX_BUNDLE_LISTING', 'directory entries'),
      unverified('MAX_OVER_CAP_NAMES', 1000, 'ai-config.ts:MAX_OVER_CAP_NAMES', 'file names'),
    ],
    lastVerified: VERIFIED,
  },
];
