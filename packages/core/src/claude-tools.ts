/**
 * The Claude Code tool names a config file may use, shared by the subagent, permission-rule and
 * hook-matcher checks: the names are the same strings in all three (code.claude.com/docs/en/tools-reference).
 */

import { CLAUDE_CODE_TOOLS_TABLE } from './data-tables.js';

/** Tool names the Claude Code tools reference lists. */
export const CURRENT_TOOLS: readonly string[] =
  CLAUDE_CODE_TOOLS_TABLE.entries.filter((entry) => entry.status === 'current').map((entry) => entry.name);

/**
 * Names older Claude Code releases used. `Task` is documented as a still-working alias of `Agent`;
 * the rest have been removed or no longer have a row in the tools reference, but exist in real
 * configs, so they are accepted silently rather than reported as typos.
 */
const LEGACY_TOOLS = CLAUDE_CODE_TOOLS_TABLE.entries.filter((entry) => entry.status === 'legacy').map((entry) => entry.name);

/** Every tool name accepted without a finding, current or legacy. */
export const KNOWN_TOOLS: ReadonlySet<string> = new Set([...CURRENT_TOOLS, ...LEGACY_TOOLS]);

const BY_LOWER_CASE: ReadonlyMap<string, string> = new Map(CURRENT_TOOLS.map((name) => [name.toLowerCase(), name]));
/** Names other tools and shells give what Claude Code calls something else. */
const OTHER_NAMES: ReadonlyMap<string, string> = new Map([
  ['shell', 'Bash'], ['terminal', 'Bash'], ['sh', 'Bash'], ['zsh', 'Bash'], ['cmd', 'Bash'], ['command', 'Bash'],
  ['run', 'Bash'], ['execute', 'Bash'], ['fetch', 'WebFetch'], ['search', 'Grep'], ['subagent', 'Agent'],
  ['editfile', 'Edit'], ['writefile', 'Write'], ['readfile', 'Read'], ['find', 'Glob'],
]);

/** The tool an unknown name was probably meant to be: another case of a real name, or a name used elsewhere for it. */
export function likelyTool(name: string): string | undefined {
  const lower = name.toLowerCase();
  return BY_LOWER_CASE.get(lower) ?? OTHER_NAMES.get(lower);
}
