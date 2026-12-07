import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { InstructionFile, PromptCiIssue } from './types.js';
import { snippet } from './evidence.js';
import { fileIdPath } from './finding-id.js';
import { importingToolFor } from './mirror-import.js';
import { agentList, agentsReading, buildLoadModel, coLoaded } from './load-model.js';
import type { LoadModel } from './load-model.js';
import { UNSCORED_TAG } from './health-score.js';

/**
 * Canonical Owner and Forwarding Detector.
 */

const AUTHORITY_PHRASES = [
  /canonical\s+(?:source\s+of\s+truth|instruction|guidance)/i,
  /authoritative\s+(?:source|instruction|guidance)/i,
  /primary\s+(?:source\s+of\s+truth|instruction|guidance)/i,
  /source\s+of\s+truth\s+for\s+all\s+agents/i,
  /master\s+instruction\s+file/i,
];

const NAMED_INSTRUCTION_FILE_RE = /\b(AGENTS|CLAUDE)\.md\b/gi;

/**
 * The text of the first phrase in which `file` claims authority FOR ITSELF,
 * or undefined. A line like "`AGENTS.md` is the single source of truth for all
 * agents" inside GEMINI.md or CLAUDE.md is a forwarding pointer — it hands
 * authority to another file — so it is skipped, and the search continues over
 * EVERY occurrence of every phrase: a delegation line cannot hide a genuine
 * self-claim further down. Only the line holding a phrase is checked, so an
 * unrelated mention elsewhere cannot cancel a real claim.
 *
 * Patterns are tried in AUTHORITY_PHRASES order and occurrences in document
 * order, so a file with no delegation lines yields the same evidence text as
 * before (baseline fingerprints hash evidence).
 */
function authorityClaim(file: InstructionFile): string | undefined {
  const own = path.basename(file.path).toLowerCase();
  for (const phrase of AUTHORITY_PHRASES) {
    for (const m of file.content.matchAll(new RegExp(phrase.source, 'gi'))) {
      const lineStart = file.content.lastIndexOf('\n', m.index) + 1;
      const lineEnd = file.content.indexOf('\n', m.index + m[0].length);
      const line = file.content.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
      const named = [...line.matchAll(NAMED_INSTRUCTION_FILE_RE)].map((n) => `${n[1]!.toLowerCase()}.md`);
      const delegates = named.length > 0 && named.every((n) => n !== own);
      if (!delegates) return m[0];
    }
  }
  return undefined;
}

/**
 * How a tool-specific file can get the canonical file's rules without a copy
 * (pcic-kvv3.12). CLAUDE.md loads an `@path` import with the file; any tool
 * reads a symlinked file as its own. A sentence such as "Follow AGENTS.md" is
 * not recommended: Claude Code's memory docs say it works only if Claude
 * decides to open the file.
 */
function sharedRulesAdvice(file: InstructionFile, canonical: InstructionFile): string {
  const canonicalLabel = path.basename(canonical.path);
  const importPath =
    path.posix.relative(path.posix.dirname(fileIdPath(file)), fileIdPath(canonical)) || canonicalLabel;
  const name = path.basename(file.path);
  const symlink = `or, if ${name} would hold nothing else, make it a symlink to ${canonicalLabel}`;
  if (importingToolFor(file.path) === 'claude-code') {
    return (
      `and putting \`@${importPath}\` on a line of its own in ${name} (Claude Code loads an imported ` +
      `file along with the file that imports it); ${symlink}. A sentence such as "Follow ${canonicalLabel}" works only ` +
      'if the agent decides to open the file.'
    );
  }
  return (
    `if the tool that reads ${name} also reads ${canonicalLabel} (several do); ${symlink}. ` +
    `A sentence such as "Follow ${canonicalLabel}" works only if the agent decides to open the file.`
  );
}

export function detectCanonicalOwner(files: InstructionFile[], model: LoadModel = buildLoadModel(files)): PromptCiIssue[] {
  if (files.length === 0) return [];

  const issues: PromptCiIssue[] = [];
  const claims = new Map<InstructionFile, string>();
  for (const file of files) {
    const claim = authorityClaim(file);
    if (claim !== undefined) claims.set(file, claim);
  }
  const filesWithAuthority: InstructionFile[] = [...claims.keys()];

  function issueId(name: string): string {
    const hash = crypto.createHash('sha1').update(name).digest('hex').slice(0, 12);
    return `canonical-${name}-${hash}`;
  }

  if (filesWithAuthority.length > 1) {
    // #270: two tools' own files each claiming to be canonical is drift between
    // tools, not a precedence question any one agent faces, when no agent loads two
    // of them together. The fallback model (no agent's own file) cannot show that.
    const apart = !model.fallback && !filesWithAuthority.some((a, i) => filesWithAuthority.slice(i + 1).some((b) => coLoaded(model, a, b)));
    const readers = filesWithAuthority.map((f) => `${path.basename(f.path)}: ${agentList(agentsReading(model, f)) || 'no agent on its own'}`);
    issues.push({
      id: issueId('ambiguous-authority'),
      severity: apart ? 'info' : 'warning',
      ...(apart ? { tags: [UNSCORED_TAG] } : {}),
      category: 'structure',
      title: 'Ambiguous authority: multiple files claim to be canonical',
      summary:
        `Multiple files (${filesWithAuthority.map((f) => path.basename(f.path)).join(', ')}) ` +
        `claim to be the "canonical" or "authoritative" source of truth. ` +
        (apart
          ? `No single agent loads two of them together (${readers.join('; ')}), so no agent has to choose between them; ` +
            'the risk is that the copies drift apart.'
          : `This leads to confusion about which instructions take precedence.`),
      filePaths: filesWithAuthority.map((f) => f.path),
      locations: filesWithAuthority.map((f) => ({ filePath: f.path })),
      // CO1: evidence is the SAME whole-content match the gate used (not a
      // line-by-line re-scan: `\s` in the phrases matches newlines, so a
      // phrase wrapped across two lines has no single line containing it).
      // It quotes the genuine self-claim, never a skipped delegation line.
      // Authority phrases are short fixed strings — well under the shared
      // snippet's default clip — so this only collapses whitespace + trims.
      evidence: filesWithAuthority.map((f) => `${path.basename(f.path)}: "${snippet(claims.get(f)!)}"`),
      // pcic-kvv3.12: recommend what the tools load, not a prose pointer.
      recommendation:
        'Designate ONE file (usually AGENTS.md) as the canonical source, and keep only tool-specific reminders in the ' +
        'others. A CLAUDE.md can load it with an `@AGENTS.md` import line, and a file that would hold nothing else can ' +
        'be a symlink to it; a sentence such as "Follow AGENTS.md" works only if the agent decides to open the file.',
      confidence: 0.9,
    });
  }

  const agentsFile = files.find((f) => path.basename(f.path).toLowerCase() === 'agents.md');
  const primaryCanonical = agentsFile || filesWithAuthority[0];

  if (primaryCanonical) {
    const getSectionBody = (text: string): string => {
      const lines = text.split('\n');
      if (lines.length > 0 && lines[0]!.trim().startsWith('#')) {
        return lines.slice(1).join('\n').trim();
      }
      return text.trim();
    };

    for (const file of files) {
      if (file === primaryCanonical) continue;
      
      // BUG-006: classify by the scanner-computed fileType (derived from the
      // repo-RELATIVE path) plus the location-independent basename — never by a
      // directory substring of the ABSOLUTE path. Matching `/.claude/` against
      // the absolute path let the checkout location leak in, so a repo checked
      // out under a Claude Code worktree (`.../.claude/worktrees/<branch>/`)
      // treated every file as tool-specific. deriveFileType already maps the
      // in-repo `.claude/`, `.cursor/rules/`, and `.github/instructions/`
      // directories, so fileType is the authoritative signal.
      const baseName = path.basename(file.path).toLowerCase();
      const isToolSpecific =
        file.fileType === 'claude' ||
        file.fileType === 'cursor' ||
        file.fileType === 'windsurf' ||
        file.fileType === 'copilot' ||
        file.fileType === 'gemini' ||
        file.fileType === 'cline' ||
        file.fileType === 'kiro' ||
        file.fileType === 'roo' ||
        file.fileType === 'amazonq' ||
        file.fileType === 'junie' ||
        baseName === 'claude.md' ||
        baseName === '.cursorrules' ||
        baseName === '.windsurfrules';

      if (!isToolSpecific) continue;

      if (file.lineCount > 50) {
        for (const section of file.sections) {
          if (section.endLine - section.startLine > 50) {
            const isDuplicate = primaryCanonical.sections.some(
              (s) => {
                const sBody = getSectionBody(s.text).toLowerCase().replace(/\s+/g, ' ').trim();
                const sectBody = getSectionBody(section.text).toLowerCase().replace(/\s+/g, ' ').trim();
                return (
                  sBody === sectBody ||
                  (sBody.length > 500 && sBody.slice(0, 500) === sectBody.slice(0, 500))
                );
              }
            );

            if (isDuplicate) {
              // CO2 / B1: agent-practices.ts independently derives an id from
              // the exact same `behavior-duplication:${filePath}` hash input
              // for a conceptually similar finding — the two detectors
              // collide on id for the same file. Namespaced per-detector
              // (mirroring the fix on the agent-practices.ts side) so ids
              // stay distinct even for the same file path; the public id
              // PREFIX is unchanged.
              const hash = crypto.createHash('sha1').update(`canonical-owner:behavior-duplication:${fileIdPath(file)}`).digest('hex').slice(0, 12);
              const canonicalLabel = path.basename(primaryCanonical.path);
              const duplicateTokens = Math.round(section.text.length / 4);
              // #270: only copies one agent loads together cost tokens per session.
              const together = model.fallback || coLoaded(model, file, primaryCanonical);
              issues.push({
                id: `behavior-duplication-${hash}`,
                severity: 'info',
                category: 'duplicate',
                title: 'Large duplicated behavior in tool-specific file',
                summary:
                  `The ${baseName} contains a large section (> 50 lines) that appears to be ` +
                  `duplicated from ${canonicalLabel}. This can lead to instruction drift.`,
                filePaths: [file.path, primaryCanonical.path],
                locations: [{ filePath: file.path, startLine: section.startLine, endLine: section.endLine }],
                evidence: [
                  `Section "${section.heading ?? 'Untitled'}" is near-identical to one in ${canonicalLabel}`,
                  `Duplicate size: ~${duplicateTokens} tokens`,
                ],
                // pcic-kvv3.12: recommend what the tools load, not a prose
                // pointer. Claude Code's memory docs say a sentence telling
                // Claude to read AGENTS.md works only if Claude decides to open
                // the file; an @ import or a symlink is the documented way (#184).
                recommendation:
                  (together
                    ? `Consider keeping the shared rules only in ${canonicalLabel} to save ~${duplicateTokens} tokens per session, `
                    : `No agent loads both files, so this saves no tokens per session; to stop the copies drifting apart, ` +
                      `consider keeping the shared rules only in ${canonicalLabel}, `) +
                  sharedRulesAdvice(file, primaryCanonical),
                confidence: 0.8,
              });
              break;
            }
          }
        }
      }
    }
  }

  return issues;
}
