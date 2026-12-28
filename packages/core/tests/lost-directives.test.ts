/**
 * The possible-lost-rule check (#624): with a directive comparison, a rule the base had and no
 * agent can reach now is a scored finding, so deleting instructions no longer raises the score.
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { diffDirectiveInventories } from '../src/directive-inventory.js';
import type { DirectiveChange, DirectiveDiff, DirectivePlace } from '../src/directive-inventory.js';
import { readDirectiveInventory } from '../src/directive-check.js';
import { namesCommand } from '../src/directives.js';
import { computeHealthScore, isScored, scorePoints, LOST_COMMAND_TAG, LOST_DIRECTIVE_TAG, LOST_PROHIBITION_TAG } from '../src/health-score.js';
import { detectLostDirectives } from '../src/lost-directives.js';
import type { RepoContext } from '../src/repo-context.js';
import { generateJsonReport, generateMarkdownReport, SCORE_SCOPE } from '../src/report.js';
import { findRule } from '../src/rule-registry.js';
import { scan } from '../src/scan.js';
import type { DirectiveComparisonInput, PromptCiIssue, ScanReport } from '../src/types.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const fixture = (name: string): string => path.join(EXAMPLES, `fixture-${name}`);

async function comparison(baseDir: string, headDir: string): Promise<DirectiveComparisonInput> {
  const diff = diffDirectiveInventories(await readDirectiveInventory({ repoPath: baseDir }), await readDirectiveInventory({ repoPath: headDir }));
  return { base: 'the base', diff };
}

/** A scan of `headDir`, alone or against `baseDir`. */
async function scanned(headDir: string, baseDir?: string, extra: Partial<Parameters<typeof scan>[0]> = {}): Promise<ScanReport> {
  return scan({
    repoPath: headDir,
    gitHistory: false,
    ...(baseDir ? { directiveComparison: await comparison(baseDir, headDir) } : {}),
    ...extra,
  });
}

const lostOf = (report: ScanReport): PromptCiIssue[] => report.issues.filter((issue) => issue.id.startsWith('lost-directive-'));

// ── A hand-built comparison ───────────────────────────────────────────────────

function place(overrides: Partial<DirectivePlace> = {}): DirectivePlace {
  return { file: 'AGENTS.md', line: 3, heading: 'Rules', kind: 'must', strength: 'strong', text: 'Keep handlers small.', reach: [], ...overrides };
}

function lost(before: Partial<DirectivePlace> = {}, extra: Partial<DirectiveChange> = {}): DirectiveChange {
  return {
    status: 'lost',
    changes: ['lost'],
    before: place(before),
    agents: [{ agent: 'codex', before: 'always', after: 'not_loaded', status: 'lost' }],
    reason: 'No directive on the head side reads like it.',
    ...extra,
  };
}

function diffOf(directives: DirectiveChange[], incomplete: string[] = []): DirectiveDiff {
  const count = (status: DirectiveChange['status']): number => directives.filter((d) => d.status === status).length;
  return {
    agents: ['codex'],
    summary: { unchanged: count('unchanged'), reworded: count('reworded'), moved: count('moved'), weakened: count('weakened'), lost: count('lost'), added: 0 },
    directives,
    added: [],
    incomplete,
  };
}

function contextOf(diff: DirectiveDiff, files: string[] = ['AGENTS.md']): RepoContext {
  return {
    repoRoot: '/repo',
    files: files.map((rel) => ({ path: `/repo/${rel}`, relativePath: rel, fileType: 'agents', content: '', sections: [], lineCount: 0, charCount: 0, estimatedTokens: 0 })),
    onDemandFiles: [],
    directiveComparison: { base: 'main (1a2b3c4d)', diff },
  } as unknown as RepoContext;
}

describe('the possible-lost-rule check', () => {
  describe('on the fixtures', () => {
    it('reports nothing and changes no score without a comparison', async () => {
      const report = await scanned(fixture('score-deleted-rules'));
      expect(lostOf(report)).toEqual([]);
      expect(report.directiveComparison).toBeUndefined();
      expect(report.healthScore).toBe(100);
    });

    it('deleting rules raises the score without a base and lowers it with one', async () => {
      const base = await scanned(fixture('score-deleted-rules-base'));
      const alone = await scanned(fixture('score-deleted-rules'));
      const compared = await scanned(fixture('score-deleted-rules'), fixture('score-deleted-rules-base'));

      // The base states three rules twice, which is a duplicate finding. The edit deletes both copies.
      expect(base.healthScore).toBe(97);
      expect(alone.healthScore).toBe(100);
      expect(compared.healthScore).toBe(85);
      expect(compared.healthScore).toBeLessThan(base.healthScore);

      expect(lostOf(compared).map((issue) => [issue.title, issue.tags])).toEqual([
        ['Possible lost rule: "Never push to `main`: open a pull request and wait for the checks."', [LOST_DIRECTIVE_TAG, LOST_PROHIBITION_TAG]],
        ['Possible lost rule: "You must run `pnpm test` and fix every failure it reports."', [LOST_DIRECTIVE_TAG, LOST_COMMAND_TAG]],
        ['Possible lost rule: "Keep handlers free of database calls: go through `src/store/`."', [LOST_DIRECTIVE_TAG]],
      ]);
      expect(compared.directiveComparison).toEqual({ base: 'the base', lost: 3, weakened: 0, moved: 0, reworded: 0, unchanged: 4 });
      // Everything else the scan found is the same with and without the base.
      expect(compared.issues.filter((issue) => !issue.id.startsWith('lost-directive-'))).toEqual(alone.issues);
    });

    it('words a finding cautiously, names the rule and where it was, and is a warning', async () => {
      const [finding] = lostOf(await scanned(fixture('directive-diff-lost'), fixture('directive-diff-base')));
      expect(finding).toMatchObject({
        severity: 'warning',
        category: 'missing_context',
        title: 'Possible lost rule: "Never commit secrets or `.env` files."',
        filePaths: [path.join(fixture('directive-diff-lost'), 'AGENTS.md')],
        locations: [],
        confidence: 0.75,
        tags: [LOST_DIRECTIVE_TAG, LOST_PROHIBITION_TAG],
      });
      expect(finding!.id).toMatch(/^lost-directive-[0-9a-f]{12}$/);
      expect(finding!.summary).toContain('has this prohibition at AGENTS.md:8, and it may be lost');
      expect(finding!.summary).toContain('is a heuristic');
      expect(finding!.evidence).toContain('In the base (the base): AGENTS.md:8, under "Rules"');
      expect(finding!.evidence).toContain('"Never commit secrets or `.env` files."');
      expect(finding!.recommendation).toContain(`<!-- promptci-ignore: finding/${finding!.id} reason: <why the rule was removed> -->`);
      // No token figure: the finding covers no text of the file as it is.
      expect(finding!.estimatedTokens).toBeUndefined();
      expect(isScored(finding!)).toBe(true);
      expect(findRule(finding!.id)).toMatchObject({ id: 'lost-directive', defaultSeverity: 'warning', scoring: 'scored', categories: ['missing_context'] });
    });

    it.each([
      ['directive-diff-moved', { lost: 0, weakened: 0, moved: 3, reworded: 0, unchanged: 3 }],
      ['directive-diff-reworded', { lost: 0, weakened: 0, moved: 0, reworded: 2, unchanged: 4 }],
      ['directive-diff-weakened', { lost: 0, weakened: 2, moved: 0, reworded: 0, unchanged: 4 }],
    ])('stays clean on %s: no finding, the same score, the counts in the report', async (name, counts) => {
      const alone = await scanned(fixture(name));
      const compared = await scanned(fixture(name), fixture('directive-diff-base'));
      expect(lostOf(compared)).toEqual([]);
      expect(compared.issues).toEqual(alone.issues);
      expect(compared.healthScore).toBe(alone.healthScore);
      expect(compared.directiveComparison).toEqual({ base: 'the base', ...counts });
    });

    it('gives the same findings every time, wherever the directory is', async () => {
      const first = await scanned(fixture('score-deleted-rules'), fixture('score-deleted-rules-base'));
      const second = await scanned(fixture('score-deleted-rules'), fixture('score-deleted-rules-base'));
      expect(second.issues).toEqual(first.issues);

      const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-lost-'));
      try {
        await fs.cp(fixture('score-deleted-rules'), path.join(tmp, 'head'), { recursive: true });
        const moved = await scanned(path.join(tmp, 'head'), fixture('score-deleted-rules-base'));
        expect(lostOf(moved).map((issue) => issue.id)).toEqual(lostOf(first).map((issue) => issue.id));
      } finally {
        await fs.rm(tmp, { recursive: true, force: true });
      }
    });
  });

  describe('the score', () => {
    const issue = (tags: string[]): PromptCiIssue => ({ ...detectLostDirectives(contextOf(diffOf([lost()])))[0]!, tags });

    it('takes 3 points for an ordinary rule and 6 for a command or a prohibition', () => {
      expect(scorePoints(issue([LOST_DIRECTIVE_TAG]))).toBe(3);
      expect(scorePoints(issue([LOST_DIRECTIVE_TAG, LOST_COMMAND_TAG]))).toBe(6);
      expect(scorePoints(issue([LOST_DIRECTIVE_TAG, LOST_PROHIBITION_TAG]))).toBe(6);
      // A prohibition that names a command counts double once, not four times.
      expect(scorePoints(issue([LOST_DIRECTIVE_TAG, LOST_COMMAND_TAG, LOST_PROHIBITION_TAG]))).toBe(6);
      expect(computeHealthScore([issue([LOST_DIRECTIVE_TAG])])).toBe(97);
      expect(computeHealthScore([issue([LOST_DIRECTIVE_TAG, LOST_PROHIBITION_TAG])])).toBe(94);
    });

    it('leaves the points of every other finding as they were', () => {
      expect(scorePoints({ severity: 'warning', confidence: 0.8 })).toBeCloseTo(3.2);
      expect(scorePoints({ severity: 'high', confidence: 1, tags: ['supply-chain'] })).toBe(10);
    });

    it('stops at 40 points, however many rules are lost', () => {
      const many = detectLostDirectives(contextOf(diffOf(Array.from({ length: 200 }, (_, i) => lost({ kind: 'must_not', text: `Never do thing ${i}.`, line: i + 1 })))));
      expect(many).toHaveLength(200);
      expect(computeHealthScore(many)).toBe(60);
      // The cap is its own: other findings still count.
      expect(computeHealthScore([...many, { ...many[0]!, id: 'x', category: 'conflict', severity: 'high', confidence: 1, tags: [] }])).toBe(50);
    });
  });

  describe('which rules weigh more', () => {
    it.each([
      [{ kind: 'command', text: 'pnpm build' }, [LOST_DIRECTIVE_TAG, LOST_COMMAND_TAG]],
      [{ kind: 'must', text: 'Run `pnpm test` before you push.' }, [LOST_DIRECTIVE_TAG, LOST_COMMAND_TAG]],
      [{ kind: 'sequence', text: 'After editing the schema, run `./scripts/migrate.sh`.' }, [LOST_DIRECTIVE_TAG, LOST_COMMAND_TAG]],
      [{ kind: 'must_not', text: 'Never edit generated files.' }, [LOST_DIRECTIVE_TAG, LOST_PROHIBITION_TAG]],
      [{ kind: 'should_not', text: 'Avoid default exports.' }, [LOST_DIRECTIVE_TAG, LOST_PROHIBITION_TAG]],
      [{ kind: 'must_not', text: 'Never run `git push --force`.' }, [LOST_DIRECTIVE_TAG, LOST_COMMAND_TAG, LOST_PROHIBITION_TAG]],
      // A path, a flag or a name in a code span is not a command.
      [{ kind: 'must', text: 'Put components in `src/components/`.' }, [LOST_DIRECTIVE_TAG]],
      [{ kind: 'must', text: 'Use `strict` mode and the `--frozen-lockfile` flag.' }, [LOST_DIRECTIVE_TAG]],
      [{ kind: 'should', text: 'Prefer small functions.' }, [LOST_DIRECTIVE_TAG]],
    ] as Array<[Partial<DirectivePlace>, string[]]>)('%j', (before, tags) => {
      expect(detectLostDirectives(contextOf(diffOf([lost(before)])))[0]!.tags).toEqual(tags);
    });

    it('namesCommand reads a command in a code span, and only there', () => {
      expect(namesCommand({ kind: 'must', text: 'Run `pnpm test` before you push.' })).toBe(true);
      expect(namesCommand({ kind: 'must', text: 'Run pnpm test before you push.' })).toBe(false);
      expect(namesCommand({ kind: 'must', text: 'Keep `README.md` current.' })).toBe(false);
      expect(namesCommand({ kind: 'command', text: 'anything at all' })).toBe(true);
    });
  });

  describe('what it reports', () => {
    it('only the lost directives, in the order of the comparison', () => {
      const diff = diffOf([
        lost({ text: 'Never commit secrets.', kind: 'must_not', line: 4 }),
        lost({ text: 'Keep handlers small.', line: 9 }),
        { ...lost({ text: 'Use pnpm.' }), status: 'weakened', changes: ['weakened'] },
        { ...lost({ text: 'Run the linter.' }), status: 'moved', changes: ['moved'] },
        { ...lost({ text: 'Write tests.' }), status: 'reworded', changes: ['reworded'] },
        { ...lost({ text: 'Stay on main.' }), status: 'unchanged', changes: [] },
      ]);
      expect(detectLostDirectives(contextOf(diff)).map((issue) => issue.title)).toEqual([
        'Possible lost rule: "Never commit secrets."',
        'Possible lost rule: "Keep handlers small."',
      ]);
    });

    it('nothing without a comparison', () => {
      const context = contextOf(diffOf([lost()]));
      delete (context as { directiveComparison?: unknown }).directiveComparison;
      expect(detectLostDirectives(context)).toEqual([]);
    });

    it('one finding for a rule the base stated in several places, naming each', () => {
      const [finding, ...rest] = detectLostDirectives(contextOf(diffOf([lost({}, { beforeCopies: [{ file: 'CLAUDE.md', line: 7 }] })]), ['AGENTS.md', 'CLAUDE.md']));
      expect(rest).toEqual([]);
      expect(finding!.filePaths).toEqual(['/repo/AGENTS.md', '/repo/CLAUDE.md']);
      expect(finding!.summary).toContain('at AGENTS.md:3, CLAUDE.md:7');
    });

    it('reports the same words in the same file once, and never cuts a character in half', () => {
      const twice = detectLostDirectives(contextOf(diffOf([lost({ line: 3 }), lost({ line: 9, text: 'KEEP  handlers small.' })])));
      expect(twice).toHaveLength(1);
      expect(new Set(twice.map((issue) => issue.id)).size).toBe(1);

      const [emoji] = detectLostDirectives(contextOf(diffOf([lost({ text: `Never ${'🪿'.repeat(200)}` })])));
      expect(emoji!.title).toBe(`Possible lost rule: "Never ${'🪿'.repeat(73)}…"`);
      expect(emoji!.title.isWellFormed()).toBe(true);
    });

    it('names the first five places of a rule the base states in many', () => {
      const beforeCopies = Array.from({ length: 5000 }, (_, i) => ({ file: `packages/p${i}/AGENTS.md`, line: 3 }));
      const [finding] = detectLostDirectives(contextOf(diffOf([lost({}, { beforeCopies })])));
      expect(finding!.summary).toContain('at AGENTS.md:3, packages/p0/AGENTS.md:3, packages/p1/AGENTS.md:3, packages/p2/AGENTS.md:3, packages/p3/AGENTS.md:3 and 4996 more, and it may be lost');
      expect(finding!.summary.length).toBeLessThan(600);
    });

    it('says on each finding that an incomplete comparison may not have reached the rule', () => {
      const [whole] = detectLostDirectives(contextOf(diffOf([lost()])));
      expect(whole!.evidence.join('\n')).not.toContain('incomplete');
      const [partial] = detectLostDirectives(contextOf(diffOf([lost()], ['More than 1000 documents are named by the instruction files; the rest were not read.'])));
      expect(partial!.evidence).toContain(
        'The comparison is incomplete, so this may be a rule it did not reach: More than 1000 documents are named by the instruction files; the rest were not read.',
      );
    });

    it('an id that follows the file and the words, not the line', () => {
      const id = (before: Partial<DirectivePlace>): string => detectLostDirectives(contextOf(diffOf([lost(before)])))[0]!.id;
      expect(id({ line: 90 })).toBe(id({ line: 3 }));
      expect(id({ text: 'Keep   handlers\tsmall.' })).toBe(id({}));
      expect(id({ text: 'Keep handlers tiny.' })).not.toBe(id({}));
      expect(id({ file: 'docs/rules.md' })).not.toBe(id({}));
    });

    it('lists a rule whose file is gone against the instruction files at the scan root', () => {
      const [finding] = detectLostDirectives(contextOf(diffOf([lost({ file: 'docs/rules.md' })]), ['CLAUDE.md', 'AGENTS.md', 'services/api/AGENTS.md']));
      expect(finding!.filePaths).toEqual(['/repo/AGENTS.md', '/repo/CLAUDE.md']);
      expect(finding!.evidence).toContain('docs/rules.md is not a file this scan reads now, so this finding is listed against the instruction files at the scan root.');
      expect(finding!.recommendation).toContain('to AGENTS.md.');
    });

    it('lists it against the path it had when no instruction file is left', () => {
      const [finding] = detectLostDirectives(contextOf(diffOf([lost()]), []));
      expect(finding!.filePaths).toEqual([path.resolve('/repo', 'AGENTS.md')]);
      expect(finding!.recommendation).toContain('defer the `lost-directive` check in `.promptci/config.json` with a reason');
    });

    it('says which agents lost a rule that is still written in a file they do not load', () => {
      const after = place({ file: 'docs/notes.md', line: 12 });
      const [finding] = detectLostDirectives(
        contextOf(diffOf([lost({}, { after, reason: 'Codex could reach it before. The closest text now, at docs/notes.md:12, is in a file not loaded for Codex.' })])),
      );
      expect(finding!.summary).toContain('the closest text now, at docs/notes.md:12, is in a file Codex no longer loads.');
      expect(finding!.evidence).toContain('Could reach it before and cannot now: Codex');
    });

    it('keeps repository text on one line and to a length', () => {
      const [finding] = detectLostDirectives(contextOf(diffOf([lost({ text: `Keep\u001b[31m handlers\n\nsmall${'!'.repeat(1000)}`, heading: 'Rules\r\nmore' })])));
      for (const text of [finding!.title, finding!.summary, ...finding!.evidence]) {
        // eslint-disable-next-line no-control-regex
        expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
      }
      expect(finding!.title.length).toBeLessThan(110);
      expect(finding!.evidence[1]!.length).toBeLessThan(310);
    });

    it.each([
      ['many code spans', 'never \u2028 `pnpm x` '.repeat(40_000)],
      ['backticks alone', '`'.repeat(600_000)],
      ['spans that never close', '`pnpm '.repeat(100_000)],
      ['control characters', '\u0000\u2028 '.repeat(200_000)],
    ])('reads a very long rule in one pass: %s', (_name, text) => {
      const started = performance.now();
      const found = detectLostDirectives(contextOf(diffOf(Array.from({ length: 10 }, (_, i) => lost({ text: `${i} ${text}`, heading: text })))));
      expect(found).toHaveLength(10);
      expect(performance.now() - started).toBeLessThan(2000);
    });
  });

  describe('an intentional removal', () => {
    let tmp: string;
    beforeEach(async () => {
      tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-lost-'));
      await fs.cp(fixture('directive-diff-lost'), tmp, { recursive: true });
    });
    afterEach(async () => {
      await fs.rm(tmp, { recursive: true, force: true });
    });

    const annotate = async (file: string, note: string): Promise<void> => {
      await fs.appendFile(path.join(tmp, file), `\n${note}\n`);
    };

    it('is accepted with an inline ignore that names the finding and gives a reason', async () => {
      const before = await scanned(tmp, fixture('directive-diff-base'));
      const [finding] = lostOf(before);
      await annotate('AGENTS.md', `<!-- promptci-ignore: finding/${finding!.id} reason: Secret scanning in CI enforces this now. -->`);

      const after = await scanned(tmp, fixture('directive-diff-base'));
      expect(lostOf(after)).toEqual([]);
      expect(after.suppressedIssues?.map((issue) => issue.id)).toEqual([finding!.id]);
      expect(after.healthScore).toBe(before.healthScore + 6);
      // The comparison still counts it: the report says what was compared, not what was accepted.
      expect(after.directiveComparison?.lost).toBe(1);
    });

    it('is not accepted without a reason', async () => {
      const [finding] = lostOf(await scanned(tmp, fixture('directive-diff-base')));
      await annotate('AGENTS.md', `<!-- promptci-ignore: finding/${finding!.id} -->`);
      const after = await scanned(tmp, fixture('directive-diff-base'));
      expect(lostOf(after).map((issue) => issue.id)).toEqual([finding!.id]);
      expect(after.issues.some((issue) => issue.id.startsWith('suppression-invalid-'))).toBe(true);
    });

    it('is accepted from a root instruction file when the file the rule was in is gone', async () => {
      const base = path.join(tmp, 'base');
      const head = path.join(tmp, 'head');
      await fs.mkdir(path.join(base, 'docs'), { recursive: true });
      await fs.mkdir(head);
      await fs.writeFile(path.join(base, 'AGENTS.md'), '# Agents\n\nThe rules are in [docs/rules.md](docs/rules.md).\n');
      await fs.writeFile(path.join(base, 'docs', 'rules.md'), '# Rules\n\n- Never deploy on a Friday.\n');
      await fs.writeFile(path.join(head, 'AGENTS.md'), '# Agents\n\nNothing to add.\n');

      const before = await scanned(head, base);
      const [finding] = lostOf(before);
      expect(finding!.title).toBe('Possible lost rule: "Never deploy on a Friday."');
      expect(finding!.filePaths).toEqual([path.join(head, 'AGENTS.md')]);

      await fs.appendFile(path.join(head, 'AGENTS.md'), `\n<!-- promptci-ignore: finding/${finding!.id} reason: The release train replaced the Friday rule. -->\n`);
      const after = await scanned(head, base);
      expect(lostOf(after)).toEqual([]);
      expect(after.suppressedIssues?.map((issue) => issue.id)).toEqual([finding!.id]);
    });

    it('reports a rule in a document that agents stopped loading, which other findings there are not', async () => {
      // The base reaches README.md through a link. The edit drops the link and leaves the README as
      // it is, so its rule sits in a document no agent loads: the scan sets findings in such a
      // document aside, and this one must not go with them.
      const base = path.join(tmp, 'base');
      const head = path.join(tmp, 'head');
      const readme = '# Harbourline\n\n## Rules\n\n- Never deploy on a Friday.\n';
      await fs.mkdir(base);
      await fs.mkdir(head);
      await fs.writeFile(path.join(base, 'AGENTS.md'), '# Agents\n\n- Use `pnpm` for every install.\n\nThe deploy rules are in [the readme](README.md).\n');
      await fs.writeFile(path.join(base, 'README.md'), readme);
      await fs.writeFile(path.join(head, 'AGENTS.md'), '# Agents\n\n- Use `pnpm` for every install.\n');
      await fs.writeFile(path.join(head, 'README.md'), readme);

      const report = await scanned(head, base);
      const [finding] = lostOf(report);
      expect(finding?.title).toBe('Possible lost rule: "Never deploy on a Friday."');
      expect(finding!.filePaths).toEqual([path.join(head, 'README.md')]);

      // The note that accepts it can go in that document.
      await fs.appendFile(path.join(head, 'README.md'), `\n<!-- promptci-ignore: finding/${finding!.id} reason: Deploys are gated by the release train now. -->\n`);
      const after = await scanned(head, base);
      expect(lostOf(after)).toEqual([]);
      expect(after.suppressedIssues?.map((issue) => issue.id)).toEqual([finding!.id]);
    });

    it('can be turned off, deferred with a reason, or given another severity in `checks`', async () => {
      const off = await scanned(tmp, fixture('directive-diff-base'), { checks: { 'lost-directive': 'off' } });
      expect(lostOf(off)).toEqual([]);
      expect(off.healthScore).toBe(99);

      const deferred = await scanned(tmp, fixture('directive-diff-base'), {
        asOf: '2027-01-01',
        checks: { 'lost-directive': { defer: { until: '2027-01-31', reason: 'The rules are being rewritten this month.' } } },
      });
      expect(lostOf(deferred)).toEqual([]);
      expect(deferred.checks?.deferred?.[0]).toMatchObject({ id: 'lost-directive', reason: 'The rules are being rewritten this month.' });

      const high = await scanned(tmp, fixture('directive-diff-base'), { checks: { 'lost-directive': { severity: 'high' } } });
      expect(lostOf(high).map((issue) => issue.severity)).toEqual(['high']);
    });

    it('is in the baseline like any finding, by the rule and not its line', async () => {
      const { createBaseline } = await import('../src/baseline.js');
      const first = await scanned(tmp, fixture('directive-diff-base'));
      const baseline = createBaseline(first.issues, tmp);
      const again = await scanned(tmp, fixture('directive-diff-base'), { baseline });
      expect(again.newIssues).toEqual([]);
      expect(again.baselinedIssues?.some((issue) => issue.id.startsWith('lost-directive-'))).toBe(true);
      // The baseline is for --fail-on-new. It does not give the points back.
      expect(again.healthScore).toBe(first.healthScore);
    });
  });

  describe('the report', () => {
    it('says what the score measures, with and without a base', async () => {
      const alone = await scanned(fixture('score-deleted-rules'));
      const compared = await scanned(fixture('score-deleted-rules'), fixture('score-deleted-rules-base'));
      expect(SCORE_SCOPE).toBe(
        'The score measures the hygiene of the instruction files (conflicts, duplicates, size, broken configuration), not how well agents follow them.',
      );
      const aloneMd = generateMarkdownReport(alone);
      expect(aloneMd).toContain(SCORE_SCOPE);
      expect(aloneMd).toContain('This scan had no base to compare with, so a rule removed since an earlier revision does not lower it');
      const comparedMd = generateMarkdownReport(compared);
      expect(comparedMd).toContain(SCORE_SCOPE);
      expect(comparedMd).toContain(
        'Compared with `the base`: 3 possible lost rules, each a finding that lowers the score unless it is suppressed with a reason. Not scored: 0 weakened, 0 moved, 0 reworded; `promptci diff` lists them.',
      );
      expect(JSON.parse(generateJsonReport(compared)).directiveComparison).toEqual({ base: 'the base', lost: 3, weakened: 0, moved: 0, reworded: 0, unchanged: 4 });
      expect(JSON.parse(generateJsonReport(alone)).directiveComparison).toBeUndefined();
    });

    it('says when the comparison is incomplete', async () => {
      const diff = diffOf([lost()], ['The comparison stopped after 10 pairs of directives.']);
      const report = await scan({ repoPath: fixture('directive-diff-lost'), gitHistory: false, directiveComparison: { base: 'main', diff } });
      expect(report.directiveComparison).toEqual({ base: 'main', lost: 1, weakened: 0, moved: 0, reworded: 0, unchanged: 0, incomplete: ['The comparison stopped after 10 pairs of directives.'] });
      expect(generateMarkdownReport(report)).toContain(
        'The comparison is incomplete, so a rule it did not reach is not known to be kept: The comparison stopped after 10 pairs of directives.',
      );
    });
  });
});
