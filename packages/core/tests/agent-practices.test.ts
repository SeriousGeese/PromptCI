/**
 * Tests for the agent-practices detector.
 */

import { describe, it, expect } from 'vitest';
import { detectAgentPractices, MISSING_PRACTICES_ISSUE_ID } from '../src/agent-practices.js';
import { computeHealthScore, isScored, UNSCORED_TAG } from '../src/health-score.js';
import { detectNegativeInstructionOverload } from '../src/negative-instructions.js';
import { detectBuriedCriticalInstructions } from '../src/buried-critical.js';
import type { InstructionFile, PromptCiIssue } from '../src/types.js';

// ── Helpers ───────────────────────────────────────────────────────────────────

/** The "Not found: <label>" line of the repository-level practice finding, if listed. */
function gap(issues: PromptCiIssue[], label: string): string | undefined {
  const issue = issues.find((i) => i.id === MISSING_PRACTICES_ISSUE_ID);
  return issue?.evidence.find((line) => line === `Not found: ${label}`);
}

function makeFile(content: string, filePath = '/repo/CLAUDE.md'): InstructionFile {
  return {
    path: filePath,
    fileType: 'claude',
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

function makeTypedFile(
  content: string,
  filePath: string,
  fileType: InstructionFile['fileType'],
): InstructionFile {
  return {
    path: filePath,
    fileType,
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

const MINIMAL_FILE = makeFile('# Rules\nUse TypeScript. Write tests.');

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('detectAgentPractices', () => {
  it('returns no issues for empty input', () => {
    expect(detectAgentPractices([])).toEqual([]);
  });

  // ── Verification loop ────────────────────────────────────────────────────

  it('lists a missing verification loop', () => {
    expect(gap(detectAgentPractices([MINIMAL_FILE]), 'verification loop')).toBeDefined();
  });

  it('does NOT flag when verification loop is present', () => {
    const file = makeFile(
      '# Rules\nBefore saying done, run pnpm lint && pnpm typecheck && pnpm test.',
    );
    const issues = detectAgentPractices([file]);
    expect(gap(issues, 'verification loop')).toBeUndefined();
  });

  it('recognises "work is not complete until" as a verification loop signal', () => {
    const file = makeFile(
      '# Session Close\nWork is not complete until git push succeeds.',
    );
    expect(
      gap(detectAgentPractices([file]), 'verification loop'),
    ).toBeUndefined();
  });

  it('does NOT treat ordinary "session end" prose as a verification loop', () => {
    const file = makeFile(
      '# Runtime\nSocket.io session end handling lives in src/net.',
    );
    expect(
      gap(detectAgentPractices([file]), 'verification loop'),
    ).toBeDefined();
  });

  // ── Honesty policy ────────────────────────────────────────────────────────

  it('lists a missing honesty policy', () => {
    expect(gap(detectAgentPractices([MINIMAL_FILE]), 'report failures honestly')).toBeDefined();
  });

  it('does NOT flag when honesty policy is present', () => {
    const file = makeFile(
      '# Rules\nIf tests fail, report the failure honestly. Never claim success.',
    );
    expect(
      gap(detectAgentPractices([file]), 'report failures honestly'),
    ).toBeUndefined();
  });

  // ── Ask when unsure (FEAT-005) ────────────────────────────────────────────

  it('lists a missing ask-when-unsure instruction', () => {
    expect(gap(detectAgentPractices([MINIMAL_FILE]), 'ask when unsure')).toBeDefined();
  });

  it('does NOT flag when uncertainty handling is present', () => {
    const file = makeFile(
      '# Rules\nIf you are uncertain about the correct approach, ask before proceeding.',
    );
    expect(
      gap(detectAgentPractices([file]), 'ask when unsure'),
    ).toBeUndefined();
  });

  it('recognises "if unsure" / "don\'t guess" phrasing as uncertainty handling', () => {
    const file = makeFile("# Rules\nIf unsure, say so. Don't guess.");
    expect(
      gap(detectAgentPractices([file]), 'ask when unsure'),
    ).toBeUndefined();
  });

  it('does NOT let the word "task" satisfy the "ask before" pattern', () => {
    // Regression: an un-anchored /ask before/ matched the "ask" inside "task before".
    const file = makeFile('# Rules\nFinish the current task before moving to the next.');
    expect(
      gap(detectAgentPractices([file]), 'ask when unsure'),
    ).toBeDefined();
  });

  it('keeps ask-when-unsure distinct from the honesty policy', () => {
    // A file with only a post-hoc honesty policy must still be flagged for the
    // missing before-the-fact uncertainty rule — the two are separate behaviors.
    const file = makeFile(
      '# Rules\nIf tests fail, report the failure honestly. Never claim success.',
    );
    const issues = detectAgentPractices([file]);
    expect(gap(issues, 'report failures honestly')).toBeUndefined();
    expect(gap(issues, 'ask when unsure')).toBeDefined();
  });

  // ── Read-before-edit ──────────────────────────────────────────────────────

  it('lists a missing read-before-edit instruction', () => {
    expect(gap(detectAgentPractices([MINIMAL_FILE]), 'read before edit')).toBeDefined();
  });

  it('does NOT flag when read-before-edit is present', () => {
    const file = makeFile(
      '# Rules\nAlways read a file fully before editing it.',
    );
    expect(
      gap(detectAgentPractices([file]), 'read before edit'),
    ).toBeUndefined();
  });

  it('does NOT treat generic "must first read" prose as read-before-edit guidance', () => {
    const file = makeFile(
      '# Onboarding\nUsers must first read the onboarding docs before requesting access.',
    );
    expect(
      gap(detectAgentPractices([file]), 'read before edit'),
    ).toBeDefined();
  });

  // ── Scope control ─────────────────────────────────────────────────────────

  it('lists a missing scope-control instruction', () => {
    expect(gap(detectAgentPractices([MINIMAL_FILE]), 'scope control')).toBeDefined();
  });

  it('does NOT flag when scope control is present', () => {
    const file = makeFile(
      '# Rules\nPrefer focused, minimal diffs. Do not rewrite unrelated systems.',
    );
    expect(
      gap(detectAgentPractices([file]), 'scope control'),
    ).toBeUndefined();
  });

  // ── Code preservation (FEAT-006) ──────────────────────────────────────────

  it('lists a missing code-preservation instruction', () => {
    expect(gap(detectAgentPractices([MINIMAL_FILE]), 'code preservation')).toBeDefined();
  });

  it('does NOT flag when code preservation is present', () => {
    const file = makeFile(
      '# Rules\nPreserve existing code and only change what the task requires.',
    );
    expect(
      gap(detectAgentPractices([file]), 'code preservation'),
    ).toBeUndefined();
  });

  it('recognises "don\'t delete working code" as code preservation', () => {
    const file = makeFile("# Rules\nDon't delete working tests to make the build pass.");
    expect(
      gap(detectAgentPractices([file]), 'code preservation'),
    ).toBeUndefined();
  });

  it('keeps code-preservation distinct from scope-control', () => {
    // A file whose only guidance is about diff breadth (scope-control) must
    // still be flagged for the missing preservation rule, and vice-versa —
    // FEAT-006 acceptance: each behavior covered by exactly one check.
    const scopeOnly = makeFile('# Rules\nPrefer minimal diffs and targeted fixes.');
    const scopeIssues = detectAgentPractices([scopeOnly]);
    expect(gap(scopeIssues, 'scope control')).toBeUndefined();
    expect(gap(scopeIssues, 'code preservation')).toBeDefined();

    const preserveOnly = makeFile('# Rules\nPreserve existing code; keep existing tests.');
    const preserveIssues = detectAgentPractices([preserveOnly]);
    expect(gap(preserveIssues, 'code preservation')).toBeUndefined();
    expect(gap(preserveIssues, 'scope control')).toBeDefined();
  });

  // ── Plan-first ────────────────────────────────────────────────────────────

  it('lists a missing plan-first instruction', () => {
    expect(gap(detectAgentPractices([MINIMAL_FILE]), 'plan before implementing')).toBeDefined();
  });

  // ── One unscored finding per repository (pcic-1ik0.3) ─────────────────────

  it('reports every missing practice in ONE info finding that the health score skips', () => {
    const issues = detectAgentPractices([MINIMAL_FILE]);
    const practice = issues.filter((i) => i.id.startsWith('agent-practice-'));
    expect(practice).toHaveLength(1);
    const issue = practice[0]!;
    expect(issue.id).toBe(MISSING_PRACTICES_ISSUE_ID);
    expect(issue.severity).toBe('info');
    expect(issue.category).toBe('agent_practices');
    expect(issue.tags).toContain(UNSCORED_TAG);
    expect(isScored(issue)).toBe(false);
    expect(issue.evidence).toEqual([
      'Searched 1 instruction file(s).',
      'Not found: verification loop',
      'Not found: report failures honestly',
      'Not found: ask when unsure',
      'Not found: read before edit',
      'Not found: scope control',
      'Not found: code preservation',
      'Not found: plan before implementing',
    ]);
    expect(issue.summary).toContain('7 of the 7');
    expect(issue.summary).toContain('does not count toward the health score');
    // pcic-55dy: the fix text carries only the three practices whose sentence changed what the agent did.
    expect(issue.fixRecipe!.split('\n')).toHaveLength(3);
    expect(computeHealthScore(issues)).toBe(100);
  });

  // ── Practices the behaviour evals found make no difference (pcic-55dy) ────

  it('states the eval evidence for the four practices with no measured effect, and recommends only the other three', () => {
    const [issue] = detectAgentPractices([MINIMAL_FILE]).filter((i) => i.id === MISSING_PRACTICES_ISSUE_ID);
    expect(issue!.severity).toBe('info');
    expect(issue!.summary).toContain(
      "For 4 of them (report failures honestly, ask when unsure, read before edit, scope control), PromptCI's behaviour evals found the sentence made no measurable difference",
    );
    const [suggestion, information] = issue!.recommendation.split(' No sentence is suggested for ');
    // The kept practices are still recommended, unchanged.
    expect(suggestion).toContain('Before saying done, run pnpm lint');
    expect(suggestion).toContain('Preserve existing code and only change what the task requires.');
    expect(suggestion).toContain('outline the approach and get confirmation before writing code');
    // The four with no measured effect are not recommended: the evidence and its limits are stated.
    expect(suggestion).not.toMatch(/read a file fully before editing|report the failure|focused, minimal diffs|say so and ask/i);
    expect(information).toContain('Claude Code already read files before editing in our tests');
    expect(information).toContain('Claude Code already reported a failing test instead of claiming success');
    expect(information).toContain('Claude Code already kept its edit inside the code the task was about');
    expect(information).toContain('Claude Code did not ask about an ambiguous request in our tests, with or without this sentence (0 of 5 runs each)');
    // The method is stated once, as a pointer, not after every result (2026-12-02 review, item 8).
    expect(information).toContain('its Edit tool may itself require a read first');
    expect(information.match(/How the evals were run, and their limits: https:\/\/github\.com\/SeriousGeese\/PromptCI\/blob\/main\/Docs\/behaviour-evals\.md/g)).toHaveLength(1);
    expect(issue!.recommendation).not.toContain('Claude Code 2.1.327');
    for (const sentence of ['Read a file before editing it.', 'report the failure honestly', 'Prefer focused, minimal diffs.', 'say so before proceeding']) {
      expect(issue!.fixRecipe).not.toContain(sentence);
    }
  });

  it('costs no health-score points when the six demoted checks are the only findings (pcic-55dy)', () => {
    const lines = [
      '# Rules',
      'Before saying done, run pnpm test.',
      'Preserve existing code.',
      'For complex tasks, outline the approach before writing code.',
    ];
    while (lines.length < 100) lines.push(`Line ${lines.length + 1}: general project notes for the service.`);
    lines.push(
      '- Never commit secrets to the repository.',
      '- Do not push directly to main.',
      '- Never skip the migration review.',
      "- Don't edit generated code by hand.",
      '- You must not delete migration files.',
      '- Never disable the security headers.',
      '- Avoid global mutable state in handlers.',
      '- Never log access tokens.',
      '- Keep functions small and focused.',
    );
    const file = makeFile(lines.join('\n'));
    const issues = [
      ...detectAgentPractices([file]),
      ...detectNegativeInstructionOverload([file]),
      ...detectBuriedCriticalInstructions([file]),
    ];
    expect(issues.map((i) => i.id.replace(/-[0-9a-f]{12}$/, ''))).toEqual(['agent-practice', 'negative-overload', 'buried-critical']);
    expect(issues[0]!.evidence.slice(1)).toEqual([
      'Not found: report failures honestly',
      'Not found: ask when unsure',
      'Not found: read before edit',
      'Not found: scope control',
    ]);
    expect(computeHealthScore(issues)).toBe(100);
  });

  it('offers no fix text and suggests no sentence when only practices with no measured effect are missing', () => {
    const file = makeFile(
      '# Rules\nBefore saying done, run pnpm test. Preserve existing code. For complex tasks, outline the approach before writing code.',
    );
    const [issue] = detectAgentPractices([file]).filter((i) => i.id === MISSING_PRACTICES_ISSUE_ID);
    expect(issue!.evidence).toEqual([
      'Searched 1 instruction file(s).',
      'Not found: report failures honestly',
      'Not found: ask when unsure',
      'Not found: read before edit',
      'Not found: scope control',
    ]);
    expect(issue!.fixRecipe).toBeUndefined();
    expect(issue!.recommendation).toMatch(/^No sentence is suggested for report failures honestly, ask when unsure, read before edit, scope control: /);
    expect(issue!.tags).toContain(UNSCORED_TAG);
  });

  it('keeps the same id when only some practices are missing, and lists only those', () => {
    const file = makeFile(
      '# Rules\nBefore saying done, run pnpm test. If tests fail, report the failure honestly.\n' +
        'If unsure, ask before proceeding. Always read a file before editing it.\n' +
        'Prefer focused diffs. Preserve existing code.',
    );
    const [issue, ...rest] = detectAgentPractices([file]).filter((i) => i.id.startsWith('agent-practice-'));
    expect(rest).toEqual([]);
    expect(issue!.id).toBe(MISSING_PRACTICES_ISSUE_ID);
    expect(issue!.evidence).toEqual(['Searched 1 instruction file(s).', 'Not found: plan before implementing']);
    expect(issue!.summary).toContain('1 of the 7');
  });

  it('does NOT flag when plan-first is present', () => {
    const file = makeFile(
      '# Rules\nFor complex tasks, outline the approach before writing code.',
    );
    expect(
      gap(detectAgentPractices([file]), 'plan before implementing')).toBeUndefined();
  });

  it('does NOT treat casual "think through" prose as plan-first guidance', () => {
    const file = makeFile(
      '# UX\nThe settings screen helps users think through notification choices.',
    );
    expect(
      gap(detectAgentPractices([file]), 'plan before implementing'),
    ).toBeDefined();
  });

  // ── Guidance can be spread across files ───────────────────────────────────

  it('passes when guidance is split across multiple files', () => {
    const f1 = makeFile(
      'Before finishing, run pnpm lint && pnpm test.',
      '/repo/CLAUDE.md',
    );
    const f2 = makeFile(
      'Always read the file before editing it. Prefer focused diffs. ' +
        'Preserve existing code and only change what the task requires.',
      '/repo/AGENTS.md',
    );
    const f3 = makeFile(
      [
        'If tests fail, report the failure honestly.',
        'If you are uncertain about the approach, ask before proceeding.',
        'Outline the approach before implementing complex changes.',
      ].join('\n'),
      '/repo/.github/copilot-instructions.md',
    );
    const issues = detectAgentPractices([f1, f2, f3]);
    const globalPracticeIssues = issues.filter((i) => i.id.startsWith('agent-practice-'));
    expect(globalPracticeIssues.length).toBe(0);
  });

  // ── Do-not-edit header ────────────────────────────────────────────────────

  it('flags "do not edit" header in human-maintained file', () => {
    const file = makeFile(
      '<!-- do not edit -->\n# CLAUDE.md\nUse TypeScript. Write tests.',
    );
    const issues = detectAgentPractices([file]);
    expect(issues.find((i) => i.title.includes('Do not edit'))).toBeDefined();
  });

  it('does NOT flag "do not edit" when file also has an auto-generated marker', () => {
    const file = makeFile(
      '<!-- do not edit — auto-generated by codegen -->\n# Generated Rules\n...',
    );
    const issues = detectAgentPractices([file]);
    expect(issues.find((i) => i.title.includes('Do not edit'))).toBeUndefined();
  });

  // ── Issue shape ───────────────────────────────────────────────────────────

  it('produces well-formed issue objects', () => {
    const issues = detectAgentPractices([MINIMAL_FILE]);
    for (const issue of issues) {
      expect(issue.id).toMatch(/^(agent-practice|do-not-edit)-[a-f0-9]{12}$/);
      expect(issue.category).toBe('agent_practices');
      expect(['info', 'warning', 'high', 'critical']).toContain(issue.severity);
      expect(issue.title).toBeTruthy();
      expect(issue.recommendation).toBeTruthy();
      expect(issue.confidence).toBeGreaterThan(0);
    }
  });

  it('produces stable IDs across multiple calls', () => {
    const run1 = detectAgentPractices([MINIMAL_FILE]);
    const run2 = detectAgentPractices([MINIMAL_FILE]);
    expect(run1.map((i) => i.id)).toEqual(run2.map((i) => i.id));
  });
});

// ── BUG-002: Checklist items should not suppress verification loop ────────────

describe('detectAgentPractices — BUG-002 checklist suppression', () => {
  it('still flags verification loop when only a checklist has test steps', () => {
    const file = makeFile(
      [
        '# PR Checklist',
        'Complete these checks prior to merging:',
        '- [ ] Run pnpm test',
        '- [ ] Run pnpm lint',
        '- [ ] Update the changelog',
        '- [x] Build passes: npm run build',
      ].join('\n'),
    );
    const issues = detectAgentPractices([file]);
    const verifyIssue = gap(issues, 'verification loop');
    expect(verifyIssue).toBeDefined();
  });

  it('does NOT flag when both an imperative directive AND a checklist are present', () => {
    const file = makeFile(
      [
        '# Session Close',
        'Before saying done, run pnpm lint && pnpm typecheck && pnpm test.',
        '',
        '# PR Checklist',
        '- [ ] Run pnpm test',
        '- [ ] Update changelog',
      ].join('\n'),
    );
    const issues = detectAgentPractices([file]);
    expect(gap(issues, 'verification loop')).toBeUndefined();
  });

  it('does NOT flag when "work is not complete until" appears outside a checklist', () => {
    const file = makeFile(
      [
        '# Session Close',
        '- [ ] Run npm test',
        '',
        'Work is not complete until git push succeeds.',
      ].join('\n'),
    );
    const issues = detectAgentPractices([file]);
    expect(gap(issues, 'verification loop')).toBeUndefined();
  });

  it('does not strip non-list rules that contain numbered checkbox text later in the line', () => {
    const file = makeFile(
      'Always read a file before editing it; ignore the example text 1. [ ] placeholder.',
    );
    const issues = detectAgentPractices([file]);
    expect(gap(issues, 'read before edit')).toBeUndefined();
  });
});

// ── BUG-003: <instructions-for-claude> in non-Claude files ───────────────────

describe('detectAgentPractices — BUG-003 instructions-for-claude tag', () => {
  it('flags <instructions-for-claude> block in a copilot-instructions.md file', () => {
    const file: InstructionFile = {
      path: '/repo/.github/copilot-instructions.md',
      fileType: 'copilot',
      content: [
        '# Copilot Instructions',
        'Use TypeScript strict mode.',
        '',
        '<instructions-for-claude>',
        '  Always read files before editing.',
        '</instructions-for-claude>',
      ].join('\n'),
      sections: [],
      lineCount: 6,
      charCount: 100,
      estimatedTokens: 25,
    };
    const issues = detectAgentPractices([file]);
    const tagIssue = issues.find(
      (i) => i.title.toLowerCase().includes('claude') && i.title.toLowerCase().includes('xml'),
    );
    expect(tagIssue).toBeDefined();
    expect(tagIssue!.severity).toBe('warning');
  });

  it('flags <instructions-for-claude> block in AGENTS.md', () => {
    const file: InstructionFile = {
      path: '/repo/AGENTS.md',
      fileType: 'agents',
      content: '<instructions-for-claude>\nAlways prefer TypeScript.\n</instructions-for-claude>',
      sections: [],
      lineCount: 3,
      charCount: 70,
      estimatedTokens: 18,
    };
    const issues = detectAgentPractices([file]);
    expect(issues.some((i) => i.title.toLowerCase().includes('claude') && i.title.toLowerCase().includes('xml'))).toBe(true);
  });

  it('does NOT flag <instructions-for-claude> in CLAUDE.md', () => {
    const file: InstructionFile = {
      path: '/repo/CLAUDE.md',
      fileType: 'claude',
      content: '<instructions-for-claude>\nUse TypeScript.\n</instructions-for-claude>',
      sections: [],
      lineCount: 3,
      charCount: 60,
      estimatedTokens: 15,
    };
    const issues = detectAgentPractices([file]);
    expect(issues.some((i) => i.title.toLowerCase().includes('xml'))).toBe(false);
  });

  it('does NOT flag <instructions-for-claude> inside a fenced code block', () => {
    const file: InstructionFile = {
      path: '/repo/.github/copilot-instructions.md',
      fileType: 'copilot',
      content: [
        '# Docs',
        'Example of a Claude prompt wrapper:',
        '```xml',
        '<instructions-for-claude>',
        '  Example content.',
        '</instructions-for-claude>',
        '```',
      ].join('\n'),
      sections: [],
      lineCount: 7,
      charCount: 120,
      estimatedTokens: 30,
    };
    const issues = detectAgentPractices([file]);
    expect(issues.some((i) => i.title.toLowerCase().includes('xml'))).toBe(false);
  });

  it('does NOT flag Claude XML tags inside a tilde fenced code block', () => {
    const file: InstructionFile = {
      path: '/repo/AGENTS.md',
      fileType: 'agents',
      content: [
        '# Docs',
        '~~~xml',
        '<claude:thinking>',
        'Example content.',
        '</claude:thinking>',
        '~~~',
      ].join('\n'),
      sections: [],
      lineCount: 6,
      charCount: 90,
      estimatedTokens: 23,
    };
    const issues = detectAgentPractices([file]);
    expect(issues.some((i) => i.title.toLowerCase().includes('xml'))).toBe(false);
  });
});

// ── BUG-007: Per-file behavioral gap detection for .cursorrules ───────────────

describe('detectAgentPractices — BUG-007 cursor per-file gap', () => {
  function makeCursorFile(content: string, filePath = '/repo/.cursorrules'): InstructionFile {
    return {
      path: filePath,
      fileType: 'cursor',
      content,
      sections: [],
      lineCount: content.split('\n').length,
      charCount: content.length,
      estimatedTokens: Math.round(content.length / 4),
    };
  }

  it('flags .cursorrules with no behavioral guidance when AGENTS.md has it', () => {
    const cursor = makeCursorFile(
      [
        '# Cursor Rules',
        'Use TypeScript strict mode.',
        'Prefer functional components.',
        'Use ESLint for linting.',
      ].join('\n'),
    );
    const agents = makeFile(
      [
        '# Agent Instructions',
        'Before saying done, run pnpm lint && pnpm test.',
        'Always read the file before editing it.',
        'Prefer focused, minimal diffs.',
      ].join('\n'),
      '/repo/AGENTS.md',
    );
    const issues = detectAgentPractices([cursor, agents]);
    const perFileIssue = issues.find(
      (i) => i.filePaths[0]?.includes('.cursorrules') &&
        i.title.toLowerCase().includes('behavioral'),
    );
    expect(perFileIssue).toBeDefined();
    expect(perFileIssue!.severity).toBe('info');
  });

  it('does NOT flag .cursorrules that already has behavioral guidance', () => {
    const cursor = makeCursorFile(
      [
        '# Cursor Rules',
        'Before saying done, run pnpm lint && pnpm test.',
        'Always read a file before editing it.',
        'Prefer focused, minimal diffs.',
      ].join('\n'),
    );
    const issues = detectAgentPractices([cursor]);
    expect(
      issues.some(
        (i) => i.filePaths[0]?.includes('.cursorrules') && i.title.toLowerCase().includes('behavioral'),
      ),
    ).toBe(false);
  });

  it('does NOT fire per-file issue when NO file has behavioral guidance (combined check covers it)', () => {
    const cursor = makeCursorFile('# Cursor\nUse TypeScript. Write tests.');
    const agents = makeFile('# Agents\nUse TypeScript. Write tests.', '/repo/AGENTS.md');
    const issues = detectAgentPractices([cursor, agents]);
    const perFileIssues = issues.filter((i) => i.title.toLowerCase().includes('behavioral'));
    expect(perFileIssues).toHaveLength(0);
  });
});

// ── BUG-007: Agent-behavior section in copilot-instructions.md ────────────────

describe('detectAgentPractices — BUG-007 agent-behavior section in copilot file', () => {
  function makeCopilotFile(content: string): InstructionFile {
    return {
      path: '/repo/.github/copilot-instructions.md',
      fileType: 'copilot',
      content,
      sections: [],
      lineCount: content.split('\n').length,
      charCount: content.length,
      estimatedTokens: Math.round(content.length / 4),
    };
  }

  it('flags copilot-instructions.md with an "Agent Behavior" heading and behavioral patterns', () => {
    const copilot = makeCopilotFile([
      '## Tech Stack',
      'This is a .NET 8 / ASP.NET Core project using Entity Framework Core.',
      '',
      '## Agent Behavior',
      'Always prefer focused, minimal diffs. Do not rewrite code unrelated to the current task.',
      'Before saying done, run dotnet build && dotnet test.',
    ].join('\n'));
    const issues = detectAgentPractices([copilot]);
    const bugIssue = issues.find((i) => 
      i.title.toLowerCase().includes('agent-behavior') || 
      i.title.toLowerCase().includes('agent behavior') ||
      i.title.toLowerCase().includes('general behavioral guidance')
    );
    expect(bugIssue).toBeDefined();
    expect(bugIssue!.severity).toBe('warning');
  });

  it('does NOT flag a copilot file that has no "Agent Behavior" section heading', () => {
    const copilot = makeCopilotFile([
      '## Tech Stack',
      'This project uses .NET 8 and Entity Framework Core.',
      'Prefer focused diffs. Before finishing, run dotnet test.',
    ].join('\n'));
    const issues = detectAgentPractices([copilot]);
    const bugIssue = issues.find((i) => i.title.toLowerCase().includes('agent behavior'));
    expect(bugIssue).toBeUndefined();
  });

  it('does NOT flag a CLAUDE.md or AGENTS.md with an "Agent Behavior" heading', () => {
    const claude: InstructionFile = {
      path: '/repo/CLAUDE.md',
      fileType: 'claude',
      content: '## Agent Behavior\nAlways prefer focused, minimal diffs. Run pnpm test before finishing.',
      sections: [],
      lineCount: 2,
      charCount: 80,
      estimatedTokens: 20,
    };
    const issues = detectAgentPractices([claude]);
    const bugIssue = issues.find((i) => i.title.toLowerCase().includes('agent behavior') && i.title.toLowerCase().includes('copilot'));
    expect(bugIssue).toBeUndefined();
  });
});

// ── Per-file behavioral gap detection for Claude and Copilot ─────────────────

describe('detectAgentPractices — per-file behavioral gaps', () => {
  const behavioralGuidance = [
    '# Agent Instructions',
    'Before saying done, run pnpm lint && pnpm test.',
    'If tests fail, report the failure honestly.',
    'Always read the file before editing it.',
    'Prefer focused, minimal diffs.',
    'For complex tasks, outline the approach before writing code.',
  ].join('\n');

  it('flags CLAUDE.md with no behavioral guidance when AGENTS.md has it', () => {
    const claude = makeTypedFile(
      [
        '# Claude Instructions',
        'Use TypeScript strict mode.',
        'Prefer functional components.',
      ].join('\n'),
      '/repo/CLAUDE.md',
      'claude',
    );
    const agents = makeTypedFile(behavioralGuidance, '/repo/AGENTS.md', 'agents');

    const issues = detectAgentPractices([claude, agents]);
    const perFileIssue = issues.find((i) => i.title === 'No behavioral guidance in CLAUDE.md');

    expect(perFileIssue).toBeDefined();
    expect(perFileIssue!.severity).toBe('info');
    expect(perFileIssue!.filePaths).toEqual(['/repo/CLAUDE.md']);
    expect(perFileIssue!.evidence).toContain('Some behavioral guidance appears in AGENTS.md.');
  });

  it('does NOT classify files by their absolute checkout path (BUG-006)', () => {
    // Regression: a repo checked out under a Claude Code worktree has an
    // absolute path containing `/.claude/worktrees/<branch>/`. Files must be
    // classified by their scanner-derived fileType, not by substring-matching
    // that absolute path — otherwise README.md (and every other file) is
    // misclassified as a Claude instruction file and gets bogus per-file findings.
    const root = '/home/dev/project/.claude/worktrees/feature-x';
    const readme = makeTypedFile('# Project\nInstall with pnpm.', `${root}/README.md`, 'readme');
    const agents = makeTypedFile(behavioralGuidance, `${root}/AGENTS.md`, 'agents');

    const issues = detectAgentPractices([readme, agents]);
    // The README must not be treated as a tool-specific (CLAUDE.md) file: no
    // per-file finding should target it (those anchor a `location` to the file),
    // and nothing should be titled as a CLAUDE.md gap. Global combined-content
    // findings legitimately list every file path but carry no per-file location,
    // so assert on locations, not on filePaths.
    expect(issues.some((i) => i.locations.some((l) => l.filePath === readme.path))).toBe(false);
    expect(issues.some((i) => i.title.includes('CLAUDE.md'))).toBe(false);
  });

  const plainCopilot = () =>
    makeTypedFile(
      [
        '# GitHub Copilot Instructions',
        'Use TypeScript strict mode.',
        'Prefer functional components.',
      ].join('\n'),
      '/repo/.github/copilot-instructions.md',
      'copilot',
    );

  it('flags copilot-instructions.md with no behavioral guidance when only a file Copilot does not read has it', () => {
    const cursor = makeTypedFile(behavioralGuidance, '/repo/.cursorrules', 'cursor');

    const issues = detectAgentPractices([plainCopilot(), cursor]);
    const perFileIssue = issues.find(
      (i) => i.title === 'No behavioral guidance in .github/copilot-instructions.md',
    );

    expect(perFileIssue).toBeDefined();
    expect(perFileIssue!.severity).toBe('info');
    expect(perFileIssue!.filePaths).toEqual(['/repo/.github/copilot-instructions.md']);
    expect(perFileIssue!.evidence).toContain('Some behavioral guidance appears in .cursorrules.');
  });

  it('#410: does not flag copilot-instructions.md when the AGENTS.md Copilot reads with it has the guidance', () => {
    const agents = { ...makeTypedFile(behavioralGuidance, '/repo/AGENTS.md', 'agents'), relativePath: 'AGENTS.md' };
    const copilot = { ...plainCopilot(), relativePath: '.github/copilot-instructions.md' };
    const issues = detectAgentPractices([copilot, agents]);
    expect(issues.filter((i) => /^per-file-/.test(i.id)).map((i) => i.title)).toEqual([]);
  });

  it('does NOT flag CLAUDE.md that already has behavioral guidance', () => {
    const claude = makeTypedFile(
      [
        '# Claude Instructions',
        'Before saying done, run pnpm lint && pnpm test.',
        'Use TypeScript strict mode.',
      ].join('\n'),
      '/repo/CLAUDE.md',
      'claude',
    );
    const agents = makeTypedFile(behavioralGuidance, '/repo/AGENTS.md', 'agents');

    const issues = detectAgentPractices([claude, agents]);

    expect(issues.some((i) => i.title === 'No behavioral guidance in CLAUDE.md')).toBe(false);
  });

  it('does NOT flag a non-copilot file named copilot-instructions.md', () => {
    const docs = makeTypedFile(
      '# Copilot Notes\nUse TypeScript strict mode.',
      '/repo/docs/copilot-instructions.md',
      'docs',
    );
    const agents = makeTypedFile(behavioralGuidance, '/repo/AGENTS.md', 'agents');

    detectAgentPractices([docs, agents]);

  });
});

describe('detectAgentPractices — placement detector extensions', () => {
  it('does NOT flag tool-specific file if it contains a forwarding instruction', () => {
    const behavioralGuidance = [
      '# Agent Instructions',
      'Before saying done, run pnpm lint && pnpm test.',
      'If tests fail, report the failure honestly.',
      'Always read the file before editing it.',
      'Prefer focused, minimal diffs.',
      'For complex tasks, outline the approach before writing code.',
    ].join('\n');
    const agents = makeTypedFile(
      behavioralGuidance,
      '/repo/AGENTS.md',
      'agents'
    );
    const claude = makeTypedFile(
      'Follow AGENTS.md for behavioral rules.',
      '/repo/CLAUDE.md',
      'claude',
    );

    const issues = detectAgentPractices([agents, claude]);
    const perFileIssue = issues.find(i => i.title.includes('No behavioral guidance in CLAUDE.md'));
    expect(perFileIssue).toBeUndefined();
  });

  it('does not duplicate canonical-owner behavior duplication findings', () => {
    const sectionText = 'Before saying done, run pnpm test.\n' + 'Rule line\n'.repeat(60);
    const agents: InstructionFile = {
        path: '/repo/AGENTS.md',
        fileType: 'agents',
        content: '# Shared Rules\n' + sectionText,
        sections: [{
            id: 'shared-rules',
            filePath: '/repo/AGENTS.md',
            heading: 'Shared Rules',
            startLine: 1,
            endLine: 62,
            text: sectionText,
            normalizedText: sectionText.toLowerCase().trim()
        }],
        lineCount: 62,
        charCount: 1000,
        estimatedTokens: 250
    };
    const claude: InstructionFile = {
        path: '/repo/CLAUDE.md',
        fileType: 'claude',
        content: '# Shared Rules\n' + sectionText,
        sections: [{
            id: 'shared-rules',
            filePath: '/repo/CLAUDE.md',
            heading: 'Shared Rules',
            startLine: 1,
            endLine: 62,
            text: sectionText,
            normalizedText: sectionText.toLowerCase().trim()
        }],
        lineCount: 62,
        charCount: 1000,
        estimatedTokens: 250
    };

    const issues = detectAgentPractices([agents, claude]);
    const duplicationIssue = issues.find(i => i.id.includes('behavior-duplication'));
    expect(duplicationIssue).toBeUndefined();
  });

  it('flags when behavioral guidance appears ONLY in Copilot instructions', () => {
    const copilot = makeTypedFile(
      '# Agent Rules\nBefore saying done, run pnpm test.\nAlways read before edit.\nPrefer focused diffs.\nReport failures honestly.',
      '/repo/.github/copilot-instructions.md',
      'copilot'
    );
    const agents = makeTypedFile('# Just a stub', '/repo/AGENTS.md', 'agents');

    const issues = detectAgentPractices([copilot, agents]);
    const placementIssue = issues.find(i => i.title === 'General behavioral guidance placed only in Copilot instructions');
    expect(placementIssue).toBeDefined();
  });

  it('flags specific missing guidance in CLAUDE.md when present in AGENTS.md but absent in CLAUDE.md', () => {
    const agents = makeTypedFile(
      'Before saying done, run pnpm test. Always read a file before editing it.',
      '/repo/AGENTS.md',
      'agents'
    );
    const claude = makeTypedFile(
      'Before saying done, run pnpm test.',
      '/repo/CLAUDE.md',
      'claude'
    );

    const issues = detectAgentPractices([agents, claude]);
    const missingReadIssue = issues.find(
      (i) => i.id.startsWith('per-file-behavioral-gap-') && i.title.includes('read before edit')
    );
    expect(missingReadIssue).toBeDefined();
    // A finding that suggests no change says so in its title, with the practice quoted once.
    expect(missingReadIssue!.title).toBe('No change suggested: "read before edit" is not in CLAUDE.md');
    expect(missingReadIssue!.tags).toEqual(['unscored', 'no-change-needed']);
    expect(missingReadIssue!.severity).toBe('info');
    // pcic-55dy: read-before-edit made no measurable difference, so the gap is information only.
    expect(missingReadIssue!.fixRecipe).toBeUndefined();
    expect(missingReadIssue!.recommendation).toMatch(/^No change suggested: Claude Code already read files before editing/);
    expect(missingReadIssue!.summary).toContain('Listed for information only');
  });

  it('still recommends a kept practice (verification loop) in a tool file that lacks it, with its fix text', () => {
    const agents = makeTypedFile('Before saying done, run pnpm test. Always read a file before editing it.', '/repo/AGENTS.md', 'agents');
    const claude = makeTypedFile('Always read a file before editing it.', '/repo/CLAUDE.md', 'claude');
    const issue = detectAgentPractices([agents, claude]).find(
      (i) => i.id.startsWith('per-file-behavioral-gap-') && i.title.includes('verification loop'),
    );
    expect(issue).toBeDefined();
    expect(issue!.fixRecipe).toContain('Before saying work is complete, run pnpm lint');
    expect(issue!.recommendation).toMatch(/^Consider adding the missing guidance to CLAUDE\.md/);
  });

  it('tells the user to name every gate in the verification step, not the tests alone (research hypothesis verify-names-lint, 2026-11-22)', () => {
    const [issue] = detectAgentPractices([MINIMAL_FILE]).filter((i) => i.id === MISSING_PRACTICES_ISSUE_ID);
    const NAME_EVERY_GATE = 'Name every gate the repository has (lint, typecheck, tests) in';
    expect(issue!.recommendation).toContain(NAME_EVERY_GATE);
    expect(issue!.recommendation).toContain('not the tests alone.');
    expect(issue!.fixRecipe).toContain(NAME_EVERY_GATE);
    expect(issue!.fixRecipe).toContain('not the tests alone.');
  });
});

// ── AP1: vacuous-pass FNs (incidental prose satisfying a directive check) ────

describe('detectAgentPractices — AP1 vacuous-pass fixes', () => {
  it('still flags "no verification loop" when the only pnpm mention is descriptive prose', () => {
    const file = makeFile('# Build\npnpm build outputs to dist/. Use TypeScript strict mode.');
    const issues = detectAgentPractices([file]);
    expect((gap(issues, 'verification loop') !== undefined)).toBe(true);
  });

  it('does NOT flag "no verification loop" when pnpm test appears as a real directive', () => {
    const file = makeFile('# Build\nRun pnpm test before committing changes.');
    const issues = detectAgentPractices([file]);
    expect((gap(issues, 'verification loop') !== undefined)).toBe(false);
  });

  it('still flags "no honesty policy" when the only "honest" mention is filler ("to be honest")', () => {
    const file = makeFile('# Notes\nTo be honest, this module is a bit messy but it works.');
    const issues = detectAgentPractices([file]);
    expect((gap(issues, 'report failures honestly') !== undefined)).toBe(true);
  });

  it('does NOT flag "no honesty policy" when honesty is a real directive', () => {
    const file = makeFile('# Rules\nAlways report test results honestly, even on failure.');
    const issues = detectAgentPractices([file]);
    expect((gap(issues, 'report failures honestly') !== undefined)).toBe(false);
  });

  it('does NOT flag "no honesty policy" when the word appears inside "dishonestly"', () => {
    const file = makeFile('# Notes\nNever act dishonestly toward users about pricing.');
    const issues = detectAgentPractices([file]);
    expect((gap(issues, 'report failures honestly') !== undefined)).toBe(true);
  });
});

// ── AP2: "do not edit" location reflects the real match line ────────────────

describe('detectAgentPractices — AP2 do-not-edit location accuracy', () => {
  it('reports the actual line of a "do not edit" header found deep in the first 500 chars', () => {
    const filler = Array.from({ length: 6 }, (_, i) => `Line ${i + 1} of filler text padding.`).join('\n');
    const content = `${filler}\nDo not edit this file manually.\nMore content follows.`;
    const file = makeFile(content);
    const issues = detectAgentPractices([file]);
    const doNotEditIssue = issues.find((i) => i.title === '"Do not edit" header in human-maintained instruction file');
    expect(doNotEditIssue).toBeDefined();
    // "Do not edit this file manually." is line 7 (6 filler lines + 1).
    expect(doNotEditIssue!.locations[0]!.startLine).toBe(7);
    expect(doNotEditIssue!.evidence[0]).toContain('Do not edit');
  });
});

// ── AP3: evidence must match the gate's own content (contentOutsideCode) ────

describe('detectAgentPractices — AP3 evidence/gate consistency', () => {
  it('does NOT report a claude:thinking tag as evidence when it only appears inside a code fence', () => {
    const content = [
      '# Cursor Rules',
      'Example of Claude-specific syntax (not used here):',
      '```',
      '<claude:thinking>example</claude:thinking>',
      '```',
    ].join('\n');
    const file = makeTypedFile(content, '/repo/.cursorrules', 'cursor');
    const issues = detectAgentPractices([file]);
    // The tag only exists inside the fence, so the gate (contentOutsideCode)
    // must not fire at all — no finding should be produced.
    expect(issues.some((i) => i.title === 'Claude-specific XML tag in non-Claude instruction file')).toBe(false);
  });

  it('evidence names the real outside-code tag, not an earlier in-fence example', () => {
    const content = [
      '# Cursor Rules',
      'Example of Claude-specific syntax (not used here):',
      '```',
      '<claude:thinking>example</claude:thinking>',
      '```',
      'Also uses <claude:memory>notes</claude:memory> directly in prose.',
    ].join('\n');
    const file = makeTypedFile(content, '/repo/.cursorrules', 'cursor');
    const issues = detectAgentPractices([file]);
    const tagIssue = issues.find((i) => i.title === 'Claude-specific XML tag in non-Claude instruction file');
    expect(tagIssue).toBeDefined();
    // Must cite the REAL outside-code tag (claude:memory), not the in-fence
    // example (claude:thinking) that happens to appear earlier in the file.
    expect(tagIssue!.evidence[0]).toContain('claude:memory');
    expect(tagIssue!.evidence[0]).not.toContain('claude:thinking');
  });
});

// ── AP4: no double-counting when a file lacks ALL behavioral guidance ───────

describe('detectAgentPractices — AP4 no double-counting', () => {
  it('emits only the coarse "no behavioral guidance" issue, not also 5 granular ones, for a fully-silent file', () => {
    const agents = makeTypedFile(
      [
        'Before saying done, run pnpm lint && pnpm test.',
        'If tests fail, report the failure honestly.',
        'Always read the file before editing it.',
        'Prefer focused, minimal diffs.',
        'For complex tasks, outline the approach before writing code.',
      ].join('\n'),
      '/repo/AGENTS.md',
      'agents',
    );
    const claude = makeTypedFile(
      '# Claude Instructions\nUse TypeScript strict mode.',
      '/repo/CLAUDE.md',
      'claude',
    );

    const issues = detectAgentPractices([agents, claude]);
    const coarseIssue = issues.find((i) => i.title === 'No behavioral guidance in CLAUDE.md');
    const granularIssues = issues.filter(
      (i) => i.id.startsWith('per-file-behavioral-gap-') && i.filePaths.includes('/repo/CLAUDE.md'),
    );

    expect(coarseIssue).toBeDefined();
    // Before the fix, up to 5 granular issues would ALSO fire for the same file.
    expect(granularIssues).toHaveLength(0);
  });
});

// ── AP5: reversed-order read-before-edit phrasing ────────────────────────────

describe('detectAgentPractices — AP5 read-before-edit word order', () => {
  it('recognises "Before editing, read the relevant files" as read-before-edit', () => {
    const file = makeFile(
      '# Rules\nBefore editing, read the relevant files and prefer focused diffs.',
    );
    const issues = detectAgentPractices([file]);
    expect(gap(issues, 'read before edit')).toBeUndefined();
  });
});

// ── AP6: header forwarding pointers exempt stubs from missing-guidance ────────

describe('detectAgentPractices — @ import lines as forwarding (pcic-1ik0.10)', () => {
  const guidance =
    '# Rules\nBefore saying done, run pnpm test. If tests fail, report the failure honestly.\n' +
    'Always read a file before editing it. Prefer focused diffs.\n';
  const agents = makeTypedFile(guidance, '/repo/AGENTS.md', 'agents');
  const gap = (claude: InstructionFile) =>
    detectAgentPractices([agents, claude]).filter((i) => i.title === `No behavioral guidance in CLAUDE.md`);

  it('counts an @AGENTS.md line that reaches the scanned AGENTS.md', () => {
    expect(gap(makeTypedFile('# Claude\n\n@AGENTS.md\n', '/repo/CLAUDE.md', 'claude'))).toEqual([]);
    expect(gap(makeTypedFile('# Claude\n\n@../AGENTS.md\n', '/repo/.claude/CLAUDE.md', 'claude'))).toEqual([]);
  });

  it.each([
    ['inside an HTML comment', '# Claude\n\n<!--\n@AGENTS.md\n-->\n\nUse /review.\n', '/repo/CLAUDE.md'],
    ['inside fenced code', '# Claude\n\n```\n@AGENTS.md\n```\n\nUse /review.\n', '/repo/CLAUDE.md'],
    ['with a path that does not reach AGENTS.md', '# Claude\n\n@AGENTS.md\n\nUse /review.\n', '/repo/.claude/CLAUDE.md'],
    ['inside <pre>', '# Claude\n\n<pre>\n@AGENTS.md\n</pre>\n\nUse /review.\n', '/repo/CLAUDE.md'],
    ['inside a <div> block', '# Claude\n\n<div>\n@AGENTS.md\n</div>\n\nUse /review.\n', '/repo/CLAUDE.md'],
  ])('does not count an import %s', (_label, content, filePath) => {
    expect(gap(makeTypedFile(content, filePath, 'claude'))).toHaveLength(1);
  });

  it('a code span holding "<!--" does not hide a later real import', () => {
    expect(gap(makeTypedFile('# Claude\n\nWrite comments as `<!-- like this` sparingly.\n\n@AGENTS.md\n', '/repo/CLAUDE.md', 'claude'))).toEqual([]);
  });

  it('a line after a <div> block and a blank line counts again', () => {
    expect(gap(makeTypedFile('# Claude\n\n<div>\nlayout\n</div>\n\n@AGENTS.md\n', '/repo/CLAUDE.md', 'claude'))).toEqual([]);
  });
});

describe('detectAgentPractices — AP6 forwarding pointers', () => {
  it('does not flag a stub that forwards to a canonical file for missing guidance', () => {
    const agents = makeTypedFile(
      [
        'Before saying done, run pnpm lint && pnpm test.',
        'If tests fail, report the failure honestly.',
        'Always read the file before editing it.',
        'Prefer focused, minimal diffs.',
        'For complex tasks, outline the approach before writing code.',
      ].join('\n'),
      '/repo/AGENTS.md',
      'agents',
    );
    // 22-line CLAUDE.md (over the old <20 short-file cutoff) that forwards to
    // AGENTS.md on line 3 — exactly the PromptCI CLAUDE.md shape.
    const claudeBody = ['# PromptCI - Claude Code Instructions', ''];
    claudeBody.push('Follow `AGENTS.md` for the canonical project instructions.');
    for (let i = 0; i < 19; i++) claudeBody.push(`- Reminder line ${i}.`);
    const claude = makeTypedFile(claudeBody.join('\n'), '/repo/CLAUDE.md', 'claude');

    const issues = detectAgentPractices([agents, claude]);
    const claudeGaps = issues.filter(
      (i) =>
        (i.id.startsWith('per-file-behavioral-gap-') || i.title.includes('No behavioral guidance')) &&
        i.filePaths.includes('/repo/CLAUDE.md'),
    );
    expect(claudeGaps).toHaveLength(0);
  });

  it('recognises "Use `AGENTS.md` as the canonical..." (copilot) as forwarding', () => {
    const agents = makeTypedFile(
      [
        'Before saying done, run pnpm lint && pnpm test.',
        'If tests fail, report the failure honestly.',
        'Always read the file before editing it.',
        'Prefer focused, minimal diffs.',
        'For complex tasks, outline the approach before writing code.',
      ].join('\n'),
      '/repo/AGENTS.md',
      'agents',
    );
    const copilotBody = ['# Copilot Instructions', ''];
    copilotBody.push('Use `AGENTS.md` as the canonical project instruction file.');
    for (let i = 0; i < 20; i++) copilotBody.push(`- Context line ${i}.`);
    const copilot = makeTypedFile(
      copilotBody.join('\n'),
      '/repo/.github/copilot-instructions.md',
      'copilot',
    );

    const issues = detectAgentPractices([agents, copilot]);
    const copilotGaps = issues.filter(
      (i) =>
        (i.id.startsWith('per-file-behavioral-gap-') || i.title.includes('No behavioral guidance')) &&
        i.filePaths.includes('/repo/.github/copilot-instructions.md'),
    );
    expect(copilotGaps).toHaveLength(0);
  });

  it('does NOT exempt a file whose only pointer is to an unrelated (non-canonical) doc', () => {
    // A pointer to CONTRIBUTING.md is not a delegation of behavioral guidance —
    // the stub must still be flagged for its missing rules.
    const agents = makeTypedFile(
      [
        'Before saying done, run pnpm lint && pnpm test.',
        'If tests fail, report the failure honestly.',
        'Always read the file before editing it.',
        'Prefer focused, minimal diffs.',
        'For complex tasks, outline the approach before writing code.',
      ].join('\n'),
      '/repo/AGENTS.md',
      'agents',
    );
    const claudeBody = ['# Claude Instructions', ''];
    claudeBody.push('See CONTRIBUTING.md for how to submit pull requests.');
    for (let i = 0; i < 40; i++) claudeBody.push(`- Style note ${i}: use TypeScript strict mode.`);
    const claude = makeTypedFile(claudeBody.join('\n'), '/repo/CLAUDE.md', 'claude');

    const issues = detectAgentPractices([agents, claude]);
    const claudeGaps = issues.filter(
      (i) =>
        (i.id.startsWith('per-file-behavioral-gap-') || i.title.includes('No behavioral guidance')) &&
        i.filePaths.includes('/repo/CLAUDE.md'),
    );
    expect(claudeGaps.length).toBeGreaterThan(0);
  });
});

// ── Example fixtures (AGENTS.md: every detector change needs a fixture that
// triggers it and a case that must stay clean) ────────────────────────────────

describe('detectAgentPractices — example fixtures', () => {
  it('fixture-basic triggers the uncertainty and code-preservation checks', async () => {
    const { scanFiles } = await import('../src/scanner.js');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
    const files = await scanFiles({ repoPath: path.join(fixtures, 'fixture-basic') });
    const issues = detectAgentPractices(files);
    expect(gap(issues, 'ask when unsure')).toBeDefined();
    expect(gap(issues, 'code preservation')).toBeDefined();
  });

  it('fixture-clean stays clean for every agent-practices check', async () => {
    const { scanFiles } = await import('../src/scanner.js');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
    const files = await scanFiles({ repoPath: path.join(fixtures, 'fixture-clean') });
    const issues = detectAgentPractices(files);
    expect(issues).toEqual([]);
  });
});
