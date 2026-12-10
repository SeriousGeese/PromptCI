/**
 * #370: "Missing .promptci/ ignore in .gitignore" is reported only where a `.promptci/`
 * directory exists in the scanned tree. A repository that has never run PromptCI has
 * nothing of PromptCI's to commit, so a missing entry says nothing about it.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { scan } from '../src/scan.js';

const TRIGGER = path.resolve(__dirname, '../../../examples/fixture-promptci-gitignore');
const CLEAN = path.resolve(__dirname, '../../../examples/fixture-promptci-gitignore-clean');
const ID = 'security-pack-no-promptci-gitignore';

describe('fixture-promptci-gitignore and its clean twin', () => {
  it('reports the missing entry where a .promptci/ directory exists', async () => {
    const report = await scan({ repoPath: TRIGGER });
    const issue = report.issues.find((i) => i.id === ID);
    expect(issue).toBeDefined();
    expect(issue!.severity).toBe('info');
    expect(issue!.fixRecipe).toContain('**/.promptci/*');
  });

  it('reports nothing where there is no .promptci/ directory', async () => {
    const report = await scan({ repoPath: CLEAN });
    expect(report.issues.some((i) => i.id === ID)).toBe(false);
  });
});
