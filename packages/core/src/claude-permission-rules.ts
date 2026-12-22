/**
 * Permission rules in a Claude Code settings file that may never apply.
 *
 * `permissions.allow`, `deny` and `ask` list rules of the form `Tool` or `Tool(specifier)`. Claude
 * Code skips one it cannot read and keeps the rest of the file, so a broken rule changes nothing
 * and is easy to miss: the command still prompts, or, for a deny rule, is not denied.
 *
 *  - malformed: text after the closing `)`, no closing `)`, no tool name, parentheses on an `mcp__`
 *    rule (skipped in a settings file), or an allow rule whose tool name is a glob without a
 *    literal `mcp__<server>__` in front.
 *  - unknown tool: a name no Claude Code tool has (`Shell(rm -rf *)`; the shell tool is `Bash`).
 *    As in Claude Code's own startup check, a name with `_` or `*` in it is not judged, and
 *    neither is a tool that has been removed.
 *
 * Parentheses inside a specifier are allowed (`Edit(./Finance (2024)/**)`), so only the ends of a
 * rule are read. Unscored hints: no labelled repository has one yet.
 */

import type { PromptCiIssue } from './types.js';
import { aiConfigIssue, lineOf, shortHash } from './ai-config.js';
import { KNOWN_TOOLS, likelyTool } from './claude-tools.js';
import { UNSCORED_TAG } from './health-score.js';

const LISTS = ['allow', 'deny', 'ask'] as const;
type RuleList = (typeof LISTS)[number];

/** Permission-rule names with no row in the tools reference: `Cd(~/code/**)` (permissions docs). */
const RULE_ONLY_NAMES: ReadonlySet<string> = new Set(['Cd']);
/** Findings of one kind per settings file; a generated list of broken rules needs no more. */
const MAX_PER_KIND = 20;

/** What is wrong with the shape of `rule`, or undefined when Claude Code can read it. */
function malformed(rule: string, list: RuleList): string | undefined {
  const text = rule.trim();
  if (text === '') return 'the rule is empty';
  const open = text.indexOf('(');
  const name = (open === -1 ? text : text.slice(0, open)).trim();
  if (open === -1 && text.includes(')')) return 'it has a closing `)` and no opening `(`';
  if (name === '') return 'it names no tool before the `(`';
  if (open !== -1 && !text.endsWith(')')) {
    return text.includes(')') ? 'it has text after the closing `)`' : 'its `(` is never closed';
  }
  if (open !== -1 && name.startsWith('mcp__')) return 'Claude Code skips an `mcp__` rule with parentheses in a settings file';
  if (list === 'allow' && name.includes('*') && !/^mcp__[^*]+?__/.test(name)) {
    return 'an allow rule accepts a `*` in the tool name only after a literal `mcp__<server>__`';
  }
  return undefined;
}

/** What a rule that does not apply means for the list it is in. */
const EFFECT: Readonly<Record<RuleList, string>> = {
  allow: 'what it was meant to allow may still ask for approval',
  deny: 'what it was meant to deny may not be denied',
  ask: 'what it was meant to hold for approval may not ask',
};

/** The permission-rule findings of one parsed settings file. */
export function permissionRuleIssues(filePath: string, raw: string, settings: Record<string, unknown>): PromptCiIssue[] {
  const permissions = settings.permissions;
  if (typeof permissions !== 'object' || permissions === null || Array.isArray(permissions)) return [];
  const issues: PromptCiIssue[] = [];
  const counts = { malformed: 0, 'unknown-tool': 0 };
  const report = (kind: keyof typeof counts, list: RuleList, rule: string, fields: { title: string; why: string; fix: string }): void => {
    if (++counts[kind] > MAX_PER_KIND) return;
    const line = lineOf(raw, JSON.stringify(rule));
    issues.push(aiConfigIssue({
      id: `ai-config-permission-${kind}-${shortHash(`${filePath}|${list}|${rule}`)}`,
      title: fields.title,
      summary: `The ${list} rule \`${rule.slice(0, 120)}\` in ${filePath} may have no effect: ${fields.why}. ${EFFECT[list][0]!.toUpperCase()}${EFFECT[list].slice(1)}.`,
      filePaths: [filePath],
      locations: [{ filePath, startLine: line, endLine: line }],
      evidence: [`permissions.${list}: ${JSON.stringify(rule).slice(0, 160)}`],
      recommendation: fields.fix,
      confidence: 0.7,
      tags: [UNSCORED_TAG],
    }));
  };

  for (const list of LISTS) {
    const rules = (permissions as Record<string, unknown>)[list];
    if (!Array.isArray(rules)) continue;
    const seen = new Set<string>();
    for (const rule of rules) {
      if (typeof rule !== 'string' || seen.has(rule)) continue;
      seen.add(rule);
      const problem = malformed(rule, list);
      if (problem !== undefined) {
        report('malformed', list, rule, {
          title: 'Claude Code may skip a permission rule it cannot read',
          why: problem,
          fix: 'Write the rule as `Tool` or `Tool(specifier)`, ending at the closing `)`: `Bash(npm run lint --fix)`, `mcp__github__create_issue`.',
        });
        continue;
      }
      const name = rule.split('(', 1)[0]!.trim();
      if (/[_*]/.test(name) || KNOWN_TOOLS.has(name) || RULE_ONLY_NAMES.has(name)) continue;
      const meant = likelyTool(name);
      report('unknown-tool', list, rule, {
        title: 'A permission rule names a tool Claude Code may not have',
        why: `\`${name.slice(0, 60)}\` is not in the Claude Code tools reference`,
        fix: meant !== undefined
          ? `Use the tool's exact name, \`${meant}\`.`
          : 'Use the exact tool name from the Claude Code tools reference; a shell command goes inside `Bash(...)`, such as `Bash(npm test)`.',
      });
    }
  }
  return issues;
}
