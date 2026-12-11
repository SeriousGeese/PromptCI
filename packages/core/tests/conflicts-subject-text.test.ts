/**
 * The directive-conflict detector: subjects shown as written, and rules that agree are
 * not reported (2026-12-02 scan review, items 4 and 5).
 */

import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { detectConflicts } from '../src/conflicts.js';
import { scan } from '../src/scan.js';
import type { InstructionFile, InstructionSection } from '../src/types.js';

function file(filePath: string, text: string): InstructionFile {
  const section: InstructionSection = {
    id: `${filePath}:1`,
    filePath,
    startLine: 1,
    endLine: text.split('\n').length,
    text,
    normalizedText: text.toLowerCase(),
  };
  return {
    path: filePath,
    fileType: 'agents',
    content: text,
    sections: [section],
    lineCount: text.split('\n').length,
    charCount: text.length,
    estimatedTokens: Math.round(text.length / 4),
  };
}

describe('conflict titles keep the subject as written', () => {
  it('keeps a colon inside a command: npm run db:migrate, not "npm run db"', () => {
    const issues = detectConflicts([
      file('/repo/AGENTS.md', 'Always run `npm run db:migrate` before seeding.'),
      file('/repo/CLAUDE.md', 'Never run `npm run db:migrate` in production.'),
    ]);
    // One finding per directive pair that matches (unchanged by this fix); every one names the command whole.
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) {
      expect(issue.title).toBe('Possible conflicting instruction: npm run db:migrate');
      expect(issue.summary).toContain('"npm run db:migrate"');
    }
  });

  it('keeps a hyphen inside a word: drizzle-kit, not "drizzlekit"', () => {
    const issues = detectConflicts([
      file('/repo/AGENTS.md', 'Always use `npx drizzle-kit push` for schema changes.'),
      file('/repo/CLAUDE.md', 'Never use `npx drizzle-kit push`.'),
    ]);
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) expect(issue.title).toBe('Possible conflicting instruction: npx drizzle-kit push');
  });

  it('keeps the finding id derived from the normalised subject', () => {
    // The id hashes the normalised subject, so showing it as written changes no id.
    const [a] = detectConflicts([
      file('/repo/AGENTS.md', 'Always run `npm run db:migrate` before seeding.'),
      file('/repo/CLAUDE.md', 'Never run `npm run db:migrate` in production.'),
    ]);
    expect(a!.id).toMatch(/^conflict-[0-9a-f]{12}$/);
    expect(a!.summary).not.toMatch(/review these together|\u2014/);
  });
});

describe('rules that agree are not reported as conflicts', () => {
  it('two different commands that share their first words (npm run db:migrate vs npm run dev)', () => {
    const issues = detectConflicts([
      file('/repo/AGENTS.md', 'Always run `npm run db:migrate` before seeding.'),
      file('/repo/.github/copilot-instructions.md', 'Use `npm run dev:authoring`, never `npm run dev`, when authoring.'),
    ]);
    expect(issues).toEqual([]);
  });

  it('a command and a longer command that normalise alike (npm run dev:authoring vs npm run dev)', () => {
    const issues = detectConflicts([
      file('/repo/AGENTS.md', 'Use `npm run dev:authoring` for authoring.'),
      file('/repo/CLAUDE.md', 'Never run `npm run dev` while authoring.'),
    ]);
    expect(issues).toEqual([]);
  });

  it('two files that both forbid the same command', () => {
    const issues = detectConflicts([
      file('/repo/AGENTS.md', 'Never use bare `npx drizzle-kit migrate` against a real DB.'),
      file('/repo/CLAUDE.md', 'Do not use bare `npx drizzle-kit migrate` against a real DB.'),
    ]);
    expect(issues).toEqual([]);
  });

  it('still reports a real conflict on one command', () => {
    const issues = detectConflicts([
      file('/repo/AGENTS.md', 'Always use `npm run dev` for local work.'),
      file('/repo/CLAUDE.md', 'Never use `npm run dev` for local work.'),
    ]);
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) expect(issue.title).toBe('Possible conflicting instruction: npm run dev');
  });

  it('MUST NOT fire: a tool, and a prohibition of one of its subcommands (#412)', () => {
    expect(
      detectConflicts([
        file('/repo/AGENTS.md', 'We use `make` to manage most commands.'),
        file('/repo/CLAUDE.md', 'Avoid `make test` locally; CI runs it.'),
      ]),
    ).toEqual([]);
  });

  it('MUST fire: one command, and the same command with arguments', () => {
    const issues = detectConflicts([
      file('/repo/AGENTS.md', 'Always use `pnpm install`.'),
      file('/repo/CLAUDE.md', 'Never use `pnpm install --frozen-lockfile` outside CI.'),
    ]);
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) expect(issue.title).toBe('Possible conflicting instruction: pnpm install');
  });

  it('MUST fire: opposite directions on a shared multi-word prose subject, neither inside the other', () => {
    // "repository pattern helpers" against "repository pattern wrappers": 2 of 4 words shared.
    // (The same sentences with "the repository pattern" were not reported by 0.4.17 either:
    // "the" ends the subject before it starts.)
    const issues = detectConflicts([
      file('/repo/AGENTS.md', 'Always use repository pattern helpers for data access.'),
      file('/repo/CLAUDE.md', 'Never use repository pattern wrappers in the API layer.'),
    ]);
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) {
      expect(issue.title).toBe('Possible conflicting instruction: repository pattern helpers');
      expect(issue.confidence).toBe(0.5);
    }
  });

  it('fixture-conflicts-agreeing: a full scan reports no conflict', async () => {
    const repoPath = path.resolve(__dirname, '../../../examples/fixture-conflicts-agreeing');
    const report = await scan({ repoPath });
    expect(report.issues.filter((i) => i.category === 'conflict')).toEqual([]);
  });
});
