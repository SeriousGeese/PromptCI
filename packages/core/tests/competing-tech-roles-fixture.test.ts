/**
 * #412: a competing-tech mention counts only in a claim sentence, outside code, quotations and
 * links; prohibitions, tables and headings alone do not choose a technology; a file-naming
 * convention must be about files.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { scan } from '../src/scan.js';
import { detectCompetingTechConflicts } from '../src/conflicts.js';
import type { InstructionFile } from '../src/types.js';

const TRIGGER = path.resolve(__dirname, '../../../examples/fixture-competing-tech-roles');
const CLEAN = path.resolve(__dirname, '../../../examples/fixture-competing-tech-roles-clean');
const competing = (issues: Array<{ id: string }>) => issues.filter((i) => i.id.startsWith('competing-tech-'));

const file = (p: string, content: string): InstructionFile =>
  ({ path: p, fileType: 'agents', content, sections: [], lineCount: content.split('\n').length, charCount: content.length, estimatedTokens: 0 }) as InstructionFile;

describe('fixture-competing-tech-roles and its clean twin', () => {
  it('reports two files choosing different state libraries', async () => {
    const found = competing((await scan({ repoPath: TRIGGER })).issues) as Array<{ title: string }>;
    expect(found.map((i) => i.title)).toEqual(['Possible state management library conflict: "redux" vs "zustand"']);
  });

  it('reports nothing for naming of different things, flags, prohibitions and tables', async () => {
    expect(competing((await scan({ repoPath: CLEAN })).issues)).toEqual([]);
  });
});

describe('competing tech per sentence (#412)', () => {
  it('still reads a hard-wrapped rule', () => {
    const issues = detectCompetingTechConflicts([
      file('/repo/AGENTS.md', 'Use\nRedux for all state.\n'),
      file('/repo/web/AGENTS.md', 'We use Zustand for client state.\n'),
    ]);
    expect(issues).toHaveLength(1);
  });

  it('does not count a quoted or linked term', () => {
    const issues = detectCompetingTechConflicts([
      file('/repo/AGENTS.md', 'Use Redux for all state.\n'),
      file('/repo/web/AGENTS.md', 'Read "Why we left Zustand" and [Zustand docs](https://x) for history.\n'),
    ]);
    expect(issues).toEqual([]);
  });

  it('pairs file-naming conventions only when both are about files', () => {
    const apart = detectCompetingTechConflicts([
      file('/repo/AGENTS.md', 'Always use kebab-case for file names.\n'),
      file('/repo/web/AGENTS.md', 'Use PascalCase for class names.\n'),
    ]);
    expect(apart).toEqual([]);
    const clash = detectCompetingTechConflicts([
      file('/repo/AGENTS.md', 'Always use kebab-case for file names.\n'),
      file('/repo/web/AGENTS.md', 'Use PascalCase for component files.\n'),
    ]);
    expect(clash).toHaveLength(1);
  });

  it('reads the positive clause of a prohibition', () => {
    const issues = detectCompetingTechConflicts([
      file('/repo/AGENTS.md', 'Never use Redux; use Zustand for state.\n'),
      file('/repo/web/AGENTS.md', 'Use Redux for state.\n'),
    ]);
    expect(issues).toHaveLength(1);
  });

  it('reads list items under a rule that ends in a colon', () => {
    const issues = detectCompetingTechConflicts([
      file('/repo/AGENTS.md', 'Use these libraries:\n\n- Zustand\n'),
      file('/repo/web/AGENTS.md', 'Use these libraries:\n\n- Redux\n'),
    ]);
    expect(issues).toHaveLength(1);
  });

  it('pairs named and default exports', () => {
    expect(detectCompetingTechConflicts([file('/repo/AGENTS.md', 'Use named exports.\n'), file('/repo/web/AGENTS.md', 'Use default exports.\n')])).toHaveLength(1);
  });

  it('does not read URL paths as file naming', () => {
    const issues = detectCompetingTechConflicts([
      file('/repo/AGENTS.md', 'Use kebab-case for URL paths.\n'),
      file('/repo/web/AGENTS.md', 'Use PascalCase for component files.\n'),
    ]);
    expect(issues).toEqual([]);
  });
});
