/**
 * #492: a finding whose evidence states a measurement (a file's size, a count, a
 * similarity) keeps its fingerprint when the measurement changes and the finding does
 * not. Its fingerprint is a key naming what it is about (the file and the threshold tier
 * it is past), and the fingerprint releases up to 0.5.2 wrote stays accepted, so a
 * baseline committed before the change still matches.
 *
 * `fixtures/baselines-0.5.1-measured-findings.json` was written by `@promptci/core` 0.5.1
 * (built from the v0.5.1 tag) with `createBaseline` over a scan of each fixture it names,
 * with the options recorded beside it.
 */

import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan } from '../src/scan.js';
import {
  assertValidBaseline,
  computeFingerprint,
  createBaseline,
  earlierFingerprints,
  filterNewIssues,
  measurementFingerprint,
} from '../src/baseline.js';
import { computeTrend, generateJsonReport } from '../src/report.js';
import type { PromptCiIssue, ScanInput } from '../src/types.js';
import { expectGroupKeepsIdentity, writeFiles } from './grouped-identity-helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(__dirname, '../../../examples');

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
});

function repoFrom(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-stable-fp-'));
  roots.push(root);
  writeFiles(root, files);
  return root;
}

/** Instruction text of at least `chars` characters, every line different. */
function prose(title: string, chars: number): string {
  let text = `# ${title}\n\n`;
  for (let n = 1; text.length < chars; n++) {
    text += `Worker ${n} of the ${title} service reads queue ${n} and writes its result to table ${n} of the reporting store.\n\n`;
  }
  return text;
}

/** #492's keys. #504's line-number keys set `fingerprintKeySupersedesContent` too (line-stable-fingerprints.test.ts). */
const MEASUREMENT_KEY_RE = /^(?:context-bloat-|custom-rule-required-|missing-context:|subagent-dup-prompt:|security-pack-unignored-dirs:)/;
const isMeasured = (issue: PromptCiIssue): boolean =>
  issue.fingerprintKeySupersedesContent === true && MEASUREMENT_KEY_RE.test(issue.fingerprintKey ?? '');

const keyStarts = (prefix: string) => (issue: PromptCiIssue) => issue.fingerprintKey?.startsWith(prefix) === true;

describe('a size finding keeps its fingerprint while the file stays past the same threshold', () => {
  it('an instruction file past the warning threshold grows, then shrinks', async () => {
    const root = repoFrom({ 'AGENTS.md': prose('Billing', 9_000) });
    const first = await scan({ repoPath: root });
    const baseline = createBaseline(first.issues, root);
    const finding = first.issues.filter(keyStarts('context-bloat-file:'));
    expect(finding.map((i) => [i.title, i.fingerprintKey])).toEqual([
      ['Instruction file may be too large', 'context-bloat-file:AGENTS.md:warning'],
    ]);

    await expectGroupKeepsIdentity(root, { 'AGENTS.md': prose('Billing', 12_000) }, keyStarts('context-bloat-file:'));
    await expectGroupKeepsIdentity(root, { 'AGENTS.md': prose('Billing', 8_500) }, keyStarts('context-bloat-file:'));

    // The baseline written before both edits still matches the finding.
    const last = await scan({ repoPath: root });
    const sized = last.issues.filter(keyStarts('context-bloat-file:'));
    expect(sized).toHaveLength(1);
    expect(sized[0]!.evidence).not.toEqual(finding[0]!.evidence);
    expect(computeFingerprint(sized[0]!, root)).toBe(computeFingerprint(finding[0]!, root));
    expect(filterNewIssues(sized, baseline, root).newIssues).toEqual([]);
  });

  it('a reference document nothing imports grows', async () => {
    const root = repoFrom({ 'AGENTS.md': '# Rules\n\nRun `npm test` before you finish.\n', 'README.md': prose('Gadget', 16_000) });
    const before = await scan({ repoPath: root });
    expect(before.issues.filter(keyStarts('context-bloat-file:')).map((i) => [i.title, i.fingerprintKey])).toEqual([
      ['Reference document is large', 'context-bloat-file:README.md:reference'],
    ]);
    await expectGroupKeepsIdentity(root, { 'README.md': prose('Gadget', 18_500) }, keyStarts('context-bloat-file:'));
  });

  it('the always-loaded total and the Codex chain limit', async () => {
    const root = repoFrom({ 'AGENTS.md': prose('Ledger', 34_000) });
    const before = await scan({ repoPath: root });
    expect(before.issues.filter(isMeasured).map((i) => i.fingerprintKey).sort()).toEqual([
      'context-bloat-codex-limit:AGENTS.md',
      'context-bloat-file:AGENTS.md:high',
      'context-bloat-total:warning',
    ]);
    await expectGroupKeepsIdentity(root, { 'AGENTS.md': prose('Ledger', 36_000) }, keyStarts('context-bloat-total:'));
    await expectGroupKeepsIdentity(root, { 'AGENTS.md': prose('Ledger', 38_000) }, keyStarts('context-bloat-codex-limit:'));
    await expectGroupKeepsIdentity(root, { 'AGENTS.md': prose('Ledger', 40_000) }, keyStarts('context-bloat-file:'));
  });

  it('a file that crosses into the next threshold tier reads as new', async () => {
    const root = repoFrom({ 'AGENTS.md': prose('Billing', 9_000) });
    const before = await scan({ repoPath: root });
    writeFiles(root, { 'AGENTS.md': prose('Billing', 21_000) });
    const after = await scan({ repoPath: root });
    const { newIssues } = filterNewIssues(after.issues, createBaseline(before.issues, root), root);
    expect(newIssues.filter(keyStarts('context-bloat-file:')).map((i) => [i.title, i.severity, i.fingerprintKey])).toEqual([
      ['Instruction file is very large', 'high', 'context-bloat-file:AGENTS.md:high'],
    ]);
  });
});

describe('the other findings whose evidence states a count or a similarity', () => {
  it('a required custom rule, when another instruction file is checked', async () => {
    const rules = {
      rules: [
        { id: 'require-license', type: 'absentPattern', pattern: 'SPDX-License-Identifier', message: 'Name the license' },
        { id: 'require-setup', type: 'requiredSection', heading: 'Setup', message: 'Add a Setup section' },
      ],
    };
    const files = { 'AGENTS.md': '# Rules\n\nRun `npm test` before you finish.\n', '.promptci/custom-rules.json': JSON.stringify(rules) };
    for (const prefix of ['custom-rule-required-pattern:', 'custom-rule-required-section:']) {
      const root = repoFrom(files);
      await expectGroupKeepsIdentity(root, { 'CLAUDE.md': '# Claude\n\nKeep changes small.\n' }, keyStarts(prefix));
    }
  });

  it('the environment-variable list, when one more name is mentioned', async () => {
    const text = (names: string[]) => `# Rules\n\nThe service reads ${names.map((n) => `\`${n}\``).join(', ')} at start.\n`;
    const root = repoFrom({ 'AGENTS.md': text(['GADGET_HOME', 'GADGET_CACHE_DIR', 'GADGET_LOG_LEVEL']) });
    await expectGroupKeepsIdentity(
      root,
      { 'AGENTS.md': text(['GADGET_PORT', 'GADGET_HOME', 'GADGET_CACHE_DIR', 'GADGET_LOG_LEVEL', 'GADGET_REGION']) },
      keyStarts('missing-context:env-var-list'),
    );
  });

  it('two subagents with near-identical prompts, when the similarity changes', async () => {
    const agent = (name: string, last: string) =>
      `---\nname: ${name}\ndescription: Reviews ${name} changes when asked.\n---\n\n` +
      Array.from({ length: 9 }, (_, n) => `Check rule ${n + 1} of the review list before you answer.`).join('\n') +
      `\n${last}\n`;
    const root = repoFrom({
      'AGENTS.md': '# Rules\n\nRun `npm test` before you finish.\n',
      '.claude/agents/api-reviewer.md': agent('api-reviewer', 'Report API findings first.'),
      '.claude/agents/web-reviewer.md': agent('web-reviewer', 'Report web findings first.'),
    });
    await expectGroupKeepsIdentity(
      root,
      { '.claude/agents/web-reviewer.md': agent('web-reviewer', 'Report API findings first.') },
      keyStarts('subagent-dup-prompt:'),
    );
  });
});

// The file is named for 0.5.1, the build that wrote it; 0.5.2 writes the same fingerprints for these findings.
describe('a baseline written by 0.5.1 still matches', () => {
  const recorded = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'fixtures/baselines-0.5.1-measured-findings.json'), 'utf8'),
  ) as Record<string, { options: Partial<ScanInput>; baseline: unknown }>;

  /** The findings each fixture must contribute, so the file keeps covering every keyed check. */
  const EXPECTED: Record<string, string[]> = {
    'fixture-reworded-findings': [
      'context-bloat-copilot-lines:.github/copilot-instructions.md',
      'context-bloat-file:.github/copilot-instructions.md:warning',
      'context-bloat-file:AGENTS.md:warning',
      'context-bloat-readme-dominates:README.md',
      'context-bloat-total:warning',
    ],
    'fixture-codex-doc-limit': [
      'context-bloat-codex-limit:packages/api/AGENTS.md',
      'context-bloat-file:AGENTS.md:warning',
      'context-bloat-file:packages/api/AGENTS.md:warning',
      'context-bloat-total:warning',
    ],
    'fixture-custom-rules': ['custom-rule-required-pattern:require-license', 'custom-rule-required-section:require-setup-section'],
    'fixture-heuristic-hints': ['missing-context:env-var-list'],
    'fixture-deliberate-dirs': ['security-pack-unignored-dirs:build|coverage'],
    'fixture-tracked-build-dir': ['security-pack-unignored-dirs:coverage|dist'],
  };

  for (const [fixture, { options, baseline }] of Object.entries(recorded)) {
    it(`${fixture}: every measured finding is baselined through its earlier fingerprint`, async () => {
      assertValidBaseline(baseline);
      const repoPath = path.join(EXAMPLES, fixture);
      const report = await scan({ ...options, repoPath });
      const measured = report.issues.filter(isMeasured);
      expect(measured.map((i) => i.fingerprintKey).sort()).toEqual(EXPECTED[fixture]);

      const { newIssues } = filterNewIssues(report.issues, baseline, repoPath);
      expect(newIssues.filter(isMeasured).map((i) => `${i.id} ${i.title}`)).toEqual([]);

      // 0.5.1 wrote the content fingerprint, never the key: the match is the earlier one.
      const written = new Set(baseline.map((entry) => entry.fingerprint));
      for (const issue of measured) {
        expect(written.has(computeFingerprint(issue, repoPath)), `${issue.id}: stable fingerprint`).toBe(false);
        expect(earlierFingerprints(issue, repoPath).some((fp) => written.has(fp)), `${issue.id}: earlier fingerprint`).toBe(true);
      }

      // The trend against a report 0.5.1 wrote (no key on these findings): nothing new or resolved.
      const previous = JSON.parse(generateJsonReport(report)) as { issues: Array<Record<string, unknown>> };
      for (const issue of previous.issues) {
        if (issue['fingerprintKeySupersedesContent'] !== true) continue;
        delete issue['fingerprintKey'];
        delete issue['fingerprintKeySupersedesContent'];
      }
      const trend = await computeTrend(report, previous, []);
      expect(trend?.newIssuesCount).toBe(0);
      expect(trend?.resolvedIssuesCount).toBe(0);
    });
  }

  it('covers every fixture it records', () => {
    expect(Object.keys(recorded).sort()).toEqual(Object.keys(EXPECTED).sort());
  });
});

describe('earlierFingerprints', () => {
  const issue: PromptCiIssue = {
    id: 'context-bloat-file-000000000000',
    severity: 'warning',
    category: 'context_bloat',
    title: 'Instruction file may be too large',
    summary: '',
    filePaths: ['AGENTS.md'],
    locations: [],
    evidence: ['9,000 characters, about 2,250 tokens'],
    recommendation: '',
    confidence: 1,
  };

  it('is empty for a finding without a key, and for a grouped finding that never had a content fingerprint accepted', () => {
    expect(earlierFingerprints(issue)).toEqual([]);
    expect(earlierFingerprints({ ...issue, fingerprintKey: 'action-pin:.github/workflows/ci.yml' })).toEqual([]);
  });

  it('is the content fingerprint for a measured finding, which a rise in severity still overrides', () => {
    const keyed = { ...issue, ...measurementFingerprint('context-bloat-file:AGENTS.md:warning') };
    expect(earlierFingerprints(keyed)).toEqual([computeFingerprint(issue)]);
    expect(computeFingerprint(keyed)).not.toBe(computeFingerprint(issue));

    const written = createBaseline([{ ...issue, severity: 'info' }]);
    expect(filterNewIssues([{ ...keyed, severity: 'info' }], written).newIssues).toEqual([]);
    expect(filterNewIssues([keyed], written).newIssues).toEqual([keyed]);
  });
});
