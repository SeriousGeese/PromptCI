// #395: dead references (instruction files and skills), command validity and the
// outdated-content check are unscored hints, at `warning` or below, until each is
// about 80% right on repositories it was not tuned on.
import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan } from '../src/scan.js';
import { computeHealthScore, isScored, selectTopFixes, UNSCORED_TAG } from '../src/health-score.js';
import type { PromptCiIssue } from '../src/types.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-unscored-395-'));
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const FAMILIES: Record<string, RegExp> = {
  'dead reference': /^dead-ref-/,
  'skill dead reference': /^ai-config-skill-dead-ref-/,
  'command validity': /^cmd-validity-/,
  'outdated content': /^stale-/,
};
const inFamily = (issue: PromptCiIssue): boolean => Object.values(FAMILIES).some((re) => re.test(issue.id));

const FILES = {
  'package.json': JSON.stringify({ name: 'demo', scripts: { build: 'tsc', test: 'vitest' } }),
  'CLAUDE.md': [
    '# Project',
    '',
    'Read the [design notes](docs/design-notes.md) before changing the parser.',
    '',
    'Run `npm run lint:strict` before you commit.',
    '',
    '## Workarounds',
    '',
    'Temporary workaround until the 2019 migration lands: pin the old client.',
    '',
  ].join('\n'),
  '.claude/skills/report/SKILL.md': [
    '---',
    'name: report',
    'description: Build the weekly status report when asked',
    '---',
    'Run [the generator](scripts/generate-report.py) and attach the output.',
  ].join('\n'),
  // A scored finding from another check: its frontmatter block is never closed.
  '.claude/skills/broken/SKILL.md': ['---', 'name: broken', 'description: Fill and read PDF forms when asked', 'body'].join('\n'),
};

describe('path and command checks are unscored hints (#395)', () => {
  it('tags each family unscored, keeps it at warning or below, and leaves the score to the other checks', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: repo(FILES) });
    for (const [name, re] of Object.entries(FAMILIES)) {
      const found = report.issues.filter((i) => re.test(i.id));
      expect(found.length, `${name}: a finding`).toBeGreaterThan(0);
      for (const issue of found) {
        expect(issue.tags, `${name}: ${issue.id}`).toContain(UNSCORED_TAG);
        expect(isScored(issue)).toBe(false);
        expect(['info', 'warning']).toContain(issue.severity);
      }
    }
    // The score is what the other checks alone give.
    expect(report.healthScore).toBe(computeHealthScore(report.issues.filter((i) => !inFamily(i))));
    // A scored finding ranks before every hint in top fixes, though the hints are warnings too.
    const first = selectTopFixes(report.issues)[0]!;
    expect(report.issues.find((i) => i.title === first.title && isScored(i))).toBeDefined();
    expect(report.issues.some((i) => inFamily(i) && i.title === first.title)).toBe(false);
  });

  it('tags the working-directory note and the unparsable-manifest finding too', async () => {
    const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples/fixture-cmd-build-output');
    const note = (await scan({ checks: DEAD_REF_CHECKS, repoPath: fixture })).issues
      .filter((i) => i.title.startsWith('Command may need a working directory'));
    const unparsable = (await scan({
      checks: DEAD_REF_CHECKS,
      repoPath: repo({
        'package.json': JSON.stringify({ name: 'demo', scripts: { build: 'tsc' } }),
        'site/package.json': '{ "scripts": { "dev": ',
        'CLAUDE.md': '## Site (from `site/`)\n\n```sh\nnpm run dev\n```\n',
      }),
    })).issues.filter((i) => i.title.startsWith('Could not parse'));
    expect(note.length).toBeGreaterThan(0);
    expect(unparsable).toHaveLength(1);
    for (const issue of [...note, ...unparsable]) expect(isScored(issue)).toBe(false);
  });

  it('reports the manifest checks as hints too: they read prose as a claim about the repository', async () => {
    const report = await scan({
      checks: DEAD_REF_CHECKS,
      repoPath: repo({
        'package.json': JSON.stringify({ name: 'demo', engines: { node: '>=22' }, scripts: { test: 'vitest' } }),
        'CLAUDE.md': '# Project\n\nThis project requires Node.js 16.\n',
      }),
    });
    const manifest = report.issues.filter((i) => i.category === 'stale_instruction' && !i.id.startsWith('stale-'));
    expect(manifest.length).toBeGreaterThan(0);
    for (const issue of manifest) expect(isScored(issue)).toBe(false);
  });

  it('keeps the skill frontmatter check scored', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: repo(FILES) });
    const frontmatter = report.issues.filter((i) => i.id.startsWith('ai-config-skill-') && i.title.includes('not closed'));
    expect(frontmatter).toHaveLength(1);
    expect(isScored(frontmatter[0]!)).toBe(true);
    expect(report.healthScore).toBeLessThan(100);
  });
});
