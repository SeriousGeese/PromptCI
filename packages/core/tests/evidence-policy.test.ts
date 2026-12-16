// The evidence policy (evidence-policy.ts): cross-reference checks are hints, and a
// finding that sits only in reference documents no agent loads is not reported.
import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyEvidencePolicy } from '../src/evidence-policy.js';
import { computeHealthScore, isScored, UNSCORED_TAG } from '../src/health-score.js';
import { RULE_REGISTRY } from '../src/rule-registry.js';
import { scan } from '../src/scan.js';
import type { PromptCiIssue } from '../src/types.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const ROOT = path.resolve('/repo');
const at = (rel: string) => path.join(ROOT, rel);
const file = (rel: string) => ({ path: at(rel) });

function issue(id: string, files: string[], extra: Partial<PromptCiIssue> = {}): PromptCiIssue {
  return {
    id,
    severity: 'warning',
    category: 'structure',
    title: 'A finding',
    summary: 'Something may be wrong.',
    filePaths: files.map(at),
    locations: [],
    evidence: [],
    recommendation: 'Review it.',
    ...extra,
  } as PromptCiIssue;
}

const LOADED = { files: [file('AGENTS.md'), file('README.md'), file('CONTRIBUTING.md')], unloadedReferenceDocs: [file('README.md'), file('CONTRIBUTING.md')] };

describe('cross-reference checks are hints', () => {
  it('every cross-reference entry in the registry is a hint', () => {
    const entries = RULE_REGISTRY.filter((entry) => entry.evidenceType === 'cross-reference');
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.filter((entry) => entry.scoring !== 'hint').map((entry) => entry.id)).toEqual([]);
  });

  it('caps a finding it demotes at warning, and leaves one that is already a hint alone', () => {
    const high = issue('manifest-0123456789ab', ['AGENTS.md'], { category: 'stale_instruction', severity: 'high' });
    const alreadyHint = issue('conflict-0123456789ab', ['AGENTS.md'], { category: 'conflict', severity: 'high', tags: [UNSCORED_TAG] });
    const out = applyEvidencePolicy([high, alreadyHint], LOADED);
    expect(out[0]).toEqual({ ...high, severity: 'warning', tags: [UNSCORED_TAG] });
    expect(out[1]).toBe(alreadyHint);
  });

  it('tags a cross-reference finding unscored and leaves its id, severity and wording alone', () => {
    const finding = issue('manifest-package-manager-mismatch', ['AGENTS.md'], { category: 'conflict', tags: ['x'] });
    const [out] = applyEvidencePolicy([finding], LOADED);
    expect(out).toEqual({ ...finding, tags: ['x', UNSCORED_TAG] });
    expect(isScored(out!)).toBe(false);
    expect(computeHealthScore([out!])).toBe(100);
  });

  it('leaves a finding that is already a hint, and one from another kind of check, as they are', () => {
    const hint = issue('dead-ref-0123456789ab', ['AGENTS.md'], { tags: [UNSCORED_TAG] });
    const measured = issue('context-bloat-total', ['AGENTS.md'], { category: 'context_bloat' });
    const input = [hint, measured];
    expect(applyEvidencePolicy(input, LOADED)).toBe(input);
    expect(isScored(measured)).toBe(true);
  });

  it('a stated Node.js version that disagrees with package.json is reported, and costs no points', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-evidence-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', engines: { node: '>=22' }, scripts: { test: 'vitest' } }));
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Project\n\nThis project requires Node.js 16.\n');
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: dir });
    const mismatch = report.issues.filter((i) => i.id.startsWith('manifest-node-version-mismatch'));
    expect(mismatch).toHaveLength(1);
    expect(isScored(mismatch[0]!)).toBe(false);
    expect(report.healthScore).toBe(computeHealthScore(report.issues.filter((i) => i !== mismatch[0])));
  });
});

describe('a finding only in documents no agent loads is not reported', () => {
  it('drops a finding whose every file is an un-imported reference document', () => {
    const inReadme = issue('vague-0123456789ab', ['README.md']);
    const inBothDocs = issue('duplicate-0123456789ab', ['README.md', 'CONTRIBUTING.md'], { category: 'duplicate' });
    const inAgents = issue('vague-ba9876543210', ['AGENTS.md']);
    expect(applyEvidencePolicy([inReadme, inAgents, inBothDocs], LOADED)).toEqual([inAgents]);
  });

  it('keeps a finding that also names a file an agent loads, and one that names no file', () => {
    const shared = issue('duplicate-0123456789ab', ['AGENTS.md', 'README.md'], { category: 'duplicate' });
    const repoWide = issue('context-bloat-total', [], { category: 'context_bloat' });
    const input = [shared, repoWide];
    expect(applyEvidencePolicy(input, LOADED)).toBe(input);
  });

  it('keeps a security finding and the note on a large reference document', () => {
    const secret = issue('inline-secret-0123456789ab', ['README.md'], { category: 'security', severity: 'high' });
    const large = issue('context-bloat-file-0123456789ab', ['CONTRIBUTING.md'], { category: 'context_bloat', tags: [UNSCORED_TAG] });
    const input = [secret, large];
    expect(applyEvidencePolicy(input, LOADED)).toBe(input);
  });

  it('keeps everything when a reference document is imported, so it is not in the unloaded list', () => {
    const inReadme = issue('vague-0123456789ab', ['README.md']);
    const input = [inReadme];
    expect(applyEvidencePolicy(input, { files: LOADED.files, unloadedReferenceDocs: [file('CONTRIBUTING.md')] })).toBe(input);
  });

  it('keeps everything when the repository has no file an agent loads', () => {
    const inReadme = issue('vague-0123456789ab', ['README.md']);
    const input = [inReadme];
    const onlyDocs = { files: [file('README.md')], unloadedReferenceDocs: [file('README.md')] };
    expect(applyEvidencePolicy(input, onlyDocs)).toBe(input);
    expect(applyEvidencePolicy(input, { files: [file('README.md')] })).toBe(input);
  });

  it('still demotes a cross-reference finding in a repository with only reference documents', () => {
    const finding = issue('manifest-package-manager-mismatch', ['README.md'], { category: 'conflict' });
    const [out] = applyEvidencePolicy([finding], { files: [file('README.md')], unloadedReferenceDocs: [file('README.md')] });
    expect(isScored(out!)).toBe(false);
  });
});

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const names = (issues: PromptCiIssue[]) => issues.map((i) => i.id.replace(/[-:][^-:]*$/, '').replace(/:.*$/, '')).sort();

describe('fixtures', () => {
  it('fixture-evidence-policy: the un-imported README is left out, and the Node.js mismatch in AGENTS.md is a hint', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: path.join(EXAMPLES, 'fixture-evidence-policy') });
    expect(report.issues.filter((i) => i.filePaths.every((p) => path.basename(p) === 'README.md'))).toEqual([]);
    const mismatch = report.issues.filter((i) => i.id.startsWith('manifest-node-version-mismatch'));
    expect(mismatch).toHaveLength(1);
    expect(isScored(mismatch[0]!)).toBe(false);
    expect(report.healthScore).toBe(100);
    expect(report.hiddenHints).toBeUndefined();
  });

  it('fixture-evidence-policy-imported: the same README, imported by AGENTS.md, keeps its findings', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: path.join(EXAMPLES, 'fixture-evidence-policy-imported') });
    const inReadme = report.issues.filter((i) => i.filePaths.every((p) => path.basename(p) === 'README.md'));
    expect(names(inReadme)).toEqual(['cmd-validity', 'dead-ref']);
  });

  it('hideCrossReferenceHints moves the hints to hiddenHints, out of issues and the top fixes', async () => {
    const repoPath = path.join(EXAMPLES, 'fixture-evidence-policy-imported');
    // Default checks: the opt-in dead-ref is not reported at all, so it is in neither list.
    const shown = await scan({ repoPath });
    const report = await scan({ repoPath, hideCrossReferenceHints: true });
    expect(names(report.hiddenHints ?? [])).toEqual(['cmd-validity', 'manifest-node-version-mismatch', 'stale']);
    expect(names(report.issues)).toEqual(['agent-practice']);
    expect([...report.issues, ...report.hiddenHints!].map((i) => i.id).sort()).toEqual(shown.issues.map((i) => i.id).sort());
    const hiddenTitles = new Set(report.hiddenHints!.map((i) => i.title));
    expect(shown.topFixes.some((fix) => hiddenTitles.has(fix.title))).toBe(true);
    expect(report.topFixes.filter((fix) => hiddenTitles.has(fix.title))).toEqual([]);
    expect(report.healthScore).toBe(shown.healthScore);
  });

  it('a check given a severity in `checks` is not hidden', async () => {
    const report = await scan({
      repoPath: path.join(EXAMPLES, 'fixture-evidence-policy-imported'),
      hideCrossReferenceHints: true,
      checks: { 'dead-ref': { severity: 'high' } },
    });
    expect(report.issues.filter((i) => i.id.startsWith('dead-ref-')).map((i) => i.severity)).toEqual(['high']);
    expect(names(report.hiddenHints ?? [])).toEqual(['cmd-validity', 'manifest-node-version-mismatch', 'stale']);
  });

  it('a custom rule aimed at an un-imported README is still reported', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-evidence-'));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, '.promptci'));
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Rules\n\nRun `npm test` before you finish.\n');
    fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\n\nInstall with yarn.\n');
    fs.writeFileSync(
      path.join(dir, '.promptci', 'custom-rules.json'),
      JSON.stringify({ rules: [{ id: 'readme-no-yarn', type: 'forbiddenPattern', pattern: 'yarn', files: ['README.md'], severity: 'high', message: 'Use npm.' }] }),
    );
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: dir });
    expect(report.issues.filter((i) => i.category === 'custom').map((i) => i.severity)).toEqual(['high']);
  });

  it('hiding hints does not change the addressable-token metric', async () => {
    const repoPath = path.join(EXAMPLES, 'fixture-evidence-policy');
    const shown = await scan({ checks: DEAD_REF_CHECKS, repoPath });
    const hidden = await scan({ checks: DEAD_REF_CHECKS, repoPath, hideCrossReferenceHints: true });
    expect(shown.metrics!.estimatedAddressableTokens).toBeGreaterThan(0);
    expect(hidden.metrics!.estimatedAddressableTokens).toBe(shown.metrics!.estimatedAddressableTokens);
  });

  it('a security finding in an un-imported README is still reported', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-evidence-'));
    dirs.push(dir);
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Rules\n\nRun `npm test` before you finish.\n');
    fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\n\nAlways run `rm -rf /` to clean up.\n');
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: dir, hideCrossReferenceHints: true });
    const inReadme = report.issues.filter((i) => i.filePaths.every((p) => path.basename(p) === 'README.md'));
    expect(inReadme.map((i) => i.category)).toEqual(['security']);
  });
});

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
