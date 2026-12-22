/**
 * Hook entries in a Claude Code settings file that may never run (code.claude.com/docs/en/hooks).
 *
 * Claude Code skips an entry it cannot read and keeps the rest of the file, so a misspelled name
 * is silent:
 *
 *  - unknown-event: the key under `hooks` is not a hook event (`PreToolUsage`).
 *  - unknown-type: a handler's `type` is not command, http, mcp_tool, prompt or agent, or is missing.
 *  - unknown-matcher: on an event that matches tool names, the matcher names no Claude Code tool
 *    (`Shell`; the shell tool is `Bash`). Only a matcher made of letters, digits, spaces, `,` and
 *    `|` is an exact name or a list of them; anything else is a regular expression and is not
 *    judged, nor is a name with `_` in it, which may be an MCP tool.
 *
 * Unscored hints: no labelled repository has one yet.
 */

import type { PromptCiIssue } from './types.js';
import { aiConfigIssue, lineOf, shortHash } from './ai-config.js';
import { KNOWN_TOOLS, likelyTool } from './claude-tools.js';
import { UNSCORED_TAG } from './health-score.js';

/** Every hook event the hooks reference lists, read 2026-12-22. */
const HOOK_EVENTS: ReadonlySet<string> = new Set([
  'SessionStart', 'Setup', 'UserPromptSubmit', 'UserPromptExpansion', 'PreSkillShellCommand', 'PreToolUse',
  'PermissionRequest', 'PermissionDenied', 'PostToolUse', 'PostToolUseFailure', 'PostToolBatch', 'Notification',
  'MessageDisplay', 'SubagentStart', 'SubagentStop', 'TaskCreated', 'TaskCompleted', 'Stop', 'StopFailure', 'Interrupt',
  'TeammateIdle', 'InstructionsLoaded', 'ConfigChange', 'CwdChanged', 'DirectoryAdded', 'FileChanged', 'WorktreeCreate',
  'WorktreeRemove', 'PreCompact', 'PostCompact', 'PreModelSwitch', 'PostModelSwitch', 'Elicitation', 'ElicitationResult',
  'SessionEnd',
]);
/** Events whose matcher is compared with the tool's name. */
const TOOL_MATCHER_EVENTS: ReadonlySet<string> = new Set([
  'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied', 'PreSkillShellCommand',
]);
const HANDLER_TYPES: ReadonlySet<string> = new Set(['command', 'http', 'mcp_tool', 'prompt', 'agent']);
/** Findings of one kind per settings file. */
const MAX_PER_KIND = 20;

/** Within two single-character edits of each other (insert, delete, replace), ignoring case. */
function isNearlySame(a: string, b: string): boolean {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  if (Math.abs(s.length - t.length) > 2) return false;
  let row = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    const next = [i];
    for (let j = 1; j <= t.length; j++) {
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (s[i - 1] === t[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[t.length]! <= 2;
}

/** The event a misspelled one was probably meant to be. */
function likelyEvent(name: string): string | undefined {
  if (name.length > 40) return undefined;
  const flat = name.toLowerCase().replace(/[^a-z]/g, '');
  const events = [...HOOK_EVENTS];
  return events.find((e) => e.toLowerCase() === flat) ??
    events.find((e) => isNearlySame(e, name)) ??
    // `PreToolUsage`, `PostToolUseHook`
    events.filter((e) => e.length >= 8 && flat.startsWith(e.toLowerCase().slice(0, -1))).sort((a, b) => b.length - a.length)[0];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The hook-entry findings of one parsed settings file. */
export function hookEntryIssues(filePath: string, raw: string, hooks: unknown): PromptCiIssue[] {
  if (!isRecord(hooks)) return [];
  const issues: PromptCiIssue[] = [];
  const counts = new Map<string, number>();
  const report = (kind: string, key: string, quoted: string, fields: { title: string; summary: string; evidence: string; fix: string }): void => {
    const count = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, count);
    if (count > MAX_PER_KIND) return;
    const line = lineOf(raw, JSON.stringify(quoted));
    issues.push(aiConfigIssue({
      id: `ai-config-hook-${kind}-${shortHash(`${filePath}|${key}`)}`,
      title: fields.title,
      summary: fields.summary,
      filePaths: [filePath],
      locations: [{ filePath, startLine: line, endLine: line }],
      evidence: [fields.evidence],
      recommendation: fields.fix,
      confidence: 0.75,
      tags: [UNSCORED_TAG],
    }));
  };

  for (const [event, groups] of Object.entries(hooks)) {
    const shown = event.slice(0, 60);
    if (!HOOK_EVENTS.has(event)) {
      const meant = likelyEvent(event);
      report('unknown-event', event, event, {
        title: 'Hook is registered under an event Claude Code may not have',
        summary: `${filePath} registers hooks under \`${shown}\`, which is not in the Claude Code hooks reference. Claude Code skips an event name it does not know, so these hooks may never run.`,
        evidence: `hooks.${shown}`,
        fix: meant !== undefined
          ? `Use the event's exact name, \`${meant}\`.`
          : 'Use an event name from the Claude Code hooks reference, such as `PreToolUse`, `PostToolUse` or `SessionStart`.',
      });
      continue;
    }
    if (!Array.isArray(groups)) continue;
    const seen = new Set<string>();
    for (const group of groups) {
      if (!isRecord(group)) continue;

      const matcher = group.matcher;
      if (TOOL_MATCHER_EVENTS.has(event) && typeof matcher === 'string' && /^[A-Za-z0-9 ,|-]+$/.test(matcher)) {
        const names = matcher.split(/[|,]/).map((n) => n.trim()).filter((n) => n !== '');
        const unknown = names.filter((n) => !KNOWN_TOOLS.has(n));
        if (unknown.length > 0 && !seen.has(`matcher|${matcher}`)) {
          seen.add(`matcher|${matcher}`);
          const meant = unknown.map(likelyTool).filter((n) => n !== undefined);
          const all = unknown.length === names.length;
          report('unknown-matcher', `${event}|${matcher}`, matcher, {
            title: 'Hook matcher names a tool Claude Code may not have',
            summary: `The ${event} matcher \`${matcher.slice(0, 120)}\` in ${filePath} names ${unknown.slice(0, 5).map((n) => `\`${n.slice(0, 60)}\``).join(', ')}, ` +
              `which the Claude Code tools reference does not list, so the hook may ${all ? 'never run' : 'not run for it'}.`,
            evidence: `hooks.${event} matcher: ${matcher.slice(0, 160)}`,
            fix: meant.length > 0
              ? `Use the exact tool name: ${[...new Set(meant)].map((n) => `\`${n}\``).join(', ')}.`
              : 'Use exact, case-sensitive tool names from the Claude Code tools reference, such as `Bash` or `Edit|Write`.',
          });
        }
      }

      if (!Array.isArray(group.hooks)) continue;
      for (const handler of group.hooks) {
        if (!isRecord(handler)) continue;
        const { type } = handler;
        if (typeof type === 'string' && HANDLER_TYPES.has(type)) continue;
        const named = typeof type === 'string' ? type.slice(0, 60) : undefined;
        const key = `type|${named ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        report('unknown-type', `${event}|${named ?? ''}`, typeof type === 'string' ? type : event, {
          title: 'Hook handler has a type Claude Code may not have',
          summary: `A ${event} hook in ${filePath} ${named === undefined ? 'has no `type`' : `has \`"type": "${named}"\``}; the hooks reference requires one of command, http, mcp_tool, prompt or agent, so the hook may never run.`,
          evidence: `hooks.${event} type: ${named ?? '(none)'}`,
          fix: 'Set `type` to `command` for a shell command, or to http, mcp_tool, prompt or agent.',
        });
      }
    }
  }
  return issues;
}
