/**
 * Findings 0.5.1 reported and 0.5.2 lost: rules the sentence-role layer read as descriptions, and
 * "be careful with X" read as naming a hazard. The precision benchmark checks whether a reported
 * finding is right, not whether one went missing, so these cases are pinned here.
 *
 * `fixtures/vague-baselines-0.5.1.json` was written by the published `@promptci/core` 0.5.1:
 * `createBaseline` over a scan of each case's files.
 */

import { afterAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scan } from '../src/scan.js';
import { assertValidBaseline, filterNewIssues } from '../src/baseline.js';
import { sentenceRoles } from '../src/sentence-roles.js';
import type { PromptCiIssue } from '../src/types.js';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

async function scanFiles(files: Record<string, string>): Promise<{ dir: string; issues: PromptCiIssue[] }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-recall-'));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return { dir, issues: (await scan({ repoPath: dir })).issues };
}

const first = (text: string) => sentenceRoles(`- ${text}\n`).sentences[0]!;

describe('rules read as rules', () => {
  it.each([
    ['Always indent with tabs.', 'indent'],
    ['Always merge pull requests with a merge commit.', 'merge'],
    ['Merge pull requests with a merge commit.', 'merge'],
    ['Write idiomatic Go code.', 'write'],
    ['Submit unit tests for your changes.', 'submit'],
    ['Include code comments.', 'include'],
    ['Keep status updates under 5 words.', 'keep'],
    ['Put API calls in `src/api`.', 'put'],
    ['Keep action-only work in `action()`.', 'keep'],
    ['Search live GitHub for existing work.', 'search'],
    ['Configure the client in one place.', 'configure'],
    ['Always cover: happy path, validation failure.', 'cover'],
    ['Please index new tables.', 'index'],
    ['Always hash passwords.', 'hash'],
    ['Place test files next to the source.', 'place'],
  ])('"%s"', (text, verb) => {
    expect(first(text)).toMatchObject({ role: 'directive', directive: { polarity: 'do', verb } });
  });

  it.each([
    'Quote stripping uses the language helper.',
    'Test location mirrors source.',
    'Test files live in `tests/`.',
    'Read paths use views.',
    'Test data lives in `fixtures/`.',
    'List recovery stops before the enclosing boundary.',
    'Lint does not enforce it.',
    'Test criteria apply to every PR.',
    'Trigger children become the label.',
    'Download links expire after an hour.',
    'Stop remains resumable in the same chat.',
    'React and the UI layer.',
    'Express for the HTTP layer.',
    'Please note that only labelled issues are open.',
    'Always available offline.',
  ])('leaves "%s" a description', (text) => {
    expect(first(text).role).toBe('description');
  });
});

describe('opposite rules conflict when one side carries more words', () => {
  it.each([
    ['Always indent with tabs.', 'Never indent with tabs; indent with four spaces.'],
    [
      'Always merge pull requests with a merge commit.',
      'Never merge pull requests with a merge commit: the repository settings allow squash merging only, so the merge-commit option is disabled.',
    ],
  ])('"%s"', async (always, never) => {
    const { issues } = await scanFiles({
      'CLAUDE.md': `# CLAUDE.md\n\nA CLI.\n\n## Rules\n\n- ${always}\n- Keep functions short.\n`,
      'AGENTS.md': `# AGENTS.md\n\n## Rules\n\n- ${never}\n- Keep functions short.\n`,
    });
    const conflicts = issues.filter((i) => i.category === 'conflict');
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.evidence.join('\n')).toContain(always);
  });
});

describe('"be careful" is vague unless it names the hazard', () => {
  const vague = async (line: string) =>
    (await scanFiles({ 'AGENTS.md': `# Agents\n\n## Data\n\n${line}\n` })).issues.some((i) => i.category === 'vague_guidance');

  it.each([
    'Be careful with the database.',
    'Be careful around the payment code.',
    'Be careful with the database as usual.',
    'Be careful when editing config.',
  ])('flags "%s"', async (line) => {
    expect(await vague(line)).toBe(true);
  });

  it.each([
    'Be careful not to index past the end.',
    'Be careful about leaking access tokens.',
    'Be careful with operations like indexing which may panic if the indexes are out of bounds.',
    'Be careful with the cache: it is shared between requests.',
  ])('leaves "%s" alone', async (line) => {
    expect(await vague(line)).toBe(false);
  });
});

describe('a baseline written by 0.5.1 still matches vague findings', () => {
  const cases = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'fixtures/vague-baselines-0.5.1.json'), 'utf8'),
  ) as Array<{ name: string; files: Record<string, string>; baseline: unknown }>;

  it.each(cases)('$name', async ({ files, baseline }) => {
    assertValidBaseline(baseline);
    const { dir, issues } = await scanFiles(files);
    const found = issues.filter((i) => i.category === 'vague_guidance');
    expect(found).toHaveLength(1);
    // Each case's shown evidence differs from 0.5.1's, so the match comes from the basis.
    expect(found[0]!.fingerprintBasis).toBeDefined();
    expect(filterNewIssues(found, baseline, dir).newIssues).toEqual([]);
  });
});
