/**
 * Hidden text and injection phrasing in instruction files outside skills (issue #279).
 *
 * The skill supply-chain scan already reports invisible Unicode (tag characters and bidi
 * controls high, other invisible or format characters warning), prompt-injection override text
 * ("ignore all previous instructions", chat-template role tokens) and concealment ("do not tell
 * the user") in skills. Always-loaded files are the higher-risk place for the same text: they
 * reach every turn, and a pull request that edits them is reviewed as rendered Markdown, which
 * hides the characters. This detector runs those three rules, through
 * {@link scanInstructionHiddenText}, over every other instruction file the scan reads: root
 * memory files, Cursor / Windsurf / Copilot / Kiro / Cline rules, slash commands, prompts and
 * subagents. Skills are left to the skill scan, so nothing is reported twice.
 *
 * Severities, allowances (RTL marks in RTL text, a leading BOM, emoji joiners) and the
 * documentation controls (a quoted or negated example) are the skill scan's own. Evidence shows
 * every invisible character as `<U+XXXX>` and decodes tag-character payloads. A hidden-unicode
 * finding carries an auto-applicable fix only in the unambiguous cases `hiddenUnicodeEdits`
 * allows. Unlike a skill, a file here honours its own inline `promptci-ignore` annotations.
 * Deterministic and offline.
 */

import type { RepoContext } from './repo-context.js';
import type { FileType, InstructionFile, PromptCiIssue } from './types.js';
import { INSTRUCTION_FILE_TYPES } from './types.js';
import { shortHash } from './ai-config.js';
import { fileIdPath } from './finding-id.js';
import { visibleText } from './evidence.js';
import { lineStableFingerprints } from './baseline.js';
import { scanInstructionHiddenText } from './skill-supply-chain.js';
import { withTypeAliases } from './alias-files.js';
import type { HiddenTextRule } from './skill-supply-chain.js';

/** First entry of every finding's `tags`. */
export const INSTRUCTION_HIDDEN_TEXT_TAG = 'instruction-hidden-text';

const WORDING: Record<HiddenTextRule, { title: string; summary: string; recommendation: string }> = {
  'hidden-unicode': {
    title: 'Instruction file contains invisible or bidirectional Unicode characters',
    summary:
      'the file contains characters that do not render. Unicode tag characters and bidi controls can smuggle instructions or ' +
      'reorder text, so what a reviewer sees in a rendered diff may differ from what the agent reads on every turn.',
    recommendation:
      'Remove the invisible characters (the evidence shows them as <U+XXXX> and decodes tag-character payloads), then re-review the affected lines.',
  },
  'instruction-override': {
    title: 'Instruction file contains prompt-injection style override text',
    summary:
      'the text appears to try to override the agent\'s other instructions (for example "ignore previous instructions") or embeds ' +
      'chat-template role tokens. In a file the agent loads, this may be an injected payload rather than guidance.',
    recommendation:
      'Remove the override text and check how it got there. If the file documents injection strings as examples, quote them so they read as data.',
  },
  'conceal-from-user': {
    title: 'Instruction file may tell the agent to hide actions from the user',
    summary: 'the instructions appear to tell the agent to act silently or keep something from the user.',
    recommendation: 'Remove the concealment, and check how it got there. Every action an agent takes should be visible to the person running it.',
  },
};

const isTarget = (fileType: FileType): boolean => fileType !== 'skill' && (INSTRUCTION_FILE_TYPES.has(fileType) || fileType === 'agent');

/**
 * The files this detector reads: every instruction file and subagent, never a skill or a README/docs
 * file. A symlink alias whose own type qualifies while its target's does not (`CLAUDE.md -> README.md`)
 * is read too: the agent loads that text through the alias.
 */
function targets(context: RepoContext): InstructionFile[] {
  const out: InstructionFile[] = [];
  const seen = new Set<string>();
  const consider = (file: InstructionFile) => {
    if (!isTarget(file.fileType)) return;
    const rel = fileIdPath(file);
    if (seen.has(rel)) return;
    seen.add(rel);
    out.push(file);
  };
  const all = [...context.files, ...(context.onDemandFiles ?? [])];
  for (const file of withTypeAliases(all, context.aliasFiles, isTarget)) consider(file);
  return out;
}

export function detectInstructionHiddenText(context: RepoContext): PromptCiIssue[] {
  const issues: PromptCiIssue[] = [];
  for (const file of targets(context)) {
    const rel = fileIdPath(file);
    const shownPath = visibleText(rel);
    for (const result of scanInstructionHiddenText(rel, file.content)) {
      const wording = WORDING[result.rule];
      const evidence = result.shown.map((h) => `${shownPath}:${h.line}: ${h.excerpt}`);
      if (result.total > result.shown.length) evidence.push(`${shownPath}: …and ${result.total - result.shown.length} more match(es)`);
      issues.push({
        id: `${INSTRUCTION_HIDDEN_TEXT_TAG}-${result.rule}-${shortHash(rel)}`,
        severity: result.severity,
        category: 'security',
        title: wording.title,
        summary: `${shownPath}: ${wording.summary}`,
        filePaths: [file.path],
        locations: result.shown.map((h) => ({ filePath: file.path, startLine: h.line, endLine: h.line })),
        evidence,
        // #504: one finding per rule and file, whose evidence states each match's line. Identity
        // is the rule, the file, the excerpts shown and how many matches there are: a moved line
        // is the same finding; a changed excerpt, or one more match, is new content.
        ...lineStableFingerprints()(
          `${INSTRUCTION_HIDDEN_TEXT_TAG}-${result.rule}`,
          [rel],
          [...result.shown.map((h) => h.excerpt), String(result.total)],
        ),
        recommendation: wording.recommendation,
        confidence: result.confidence,
        ...(result.fixEdits ? { autoApplySafe: true, fixEdits: result.fixEdits } : {}),
        tags: [INSTRUCTION_HIDDEN_TEXT_TAG, result.rule],
      });
    }
  }
  return issues;
}
