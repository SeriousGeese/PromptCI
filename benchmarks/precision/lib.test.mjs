import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSummary,
  checkOf,
  compareSummaries,
  largestDrop,
  loadCorpus,
  matchFindings,
  renderMarkdown,
  tally,
} from './lib.mjs';

const issue = (id, scored = true) => ({ id, severity: 'warning', title: id, tags: scored ? [] : ['unscored'] });

describe('precision benchmark matching', () => {
  it('names the check from the id', () => {
    expect(checkOf('skill-supply-chain-remote-exec-0123456789ab')).toBe('skill-supply-chain-remote-exec');
    expect(checkOf('manifest-node-version-mismatch:docker/AGENTS.md:24')).toBe('manifest-node-version-mismatch');
    expect(checkOf('context-bloat-total')).toBe('context-bloat-total');
    expect(checkOf('skill-x:dir/name-0123456789ab')).toBe('skill-x');
  });

  it('matches repeated ids to labels in order and leaves extras unlabelled', () => {
    const rows = matchFindings(
      [issue('dup-000000000aaa'), issue('dup-000000000aaa'), issue('dup-000000000aaa'), issue('miss-000000000bbb', false)],
      [
        { id: 'dup-000000000aaa', bucket: 'right' },
        { id: 'dup-000000000aaa', bucket: 'wrong' },
      ],
    );
    expect(rows.map((r) => r.bucket)).toEqual(['right', 'wrong', 'unlabelled', 'unlabelled']);
    expect(rows.map((r) => r.scored)).toEqual([true, true, true, false]);
  });

  it('keeps unlabelled and unclear findings in the denominator', () => {
    const t = tally(
      matchFindings(
        [issue('a-000000000001'), issue('a-000000000002'), issue('a-000000000003'), issue('b-000000000001', false)],
        [
          { id: 'a-000000000001', bucket: 'right' },
          { id: 'a-000000000002', bucket: 'unclear' },
          { id: 'b-000000000001', bucket: 'right' },
        ],
      ),
    );
    expect(t.scored).toMatchObject({ right: 1, unclear: 1, unlabelled: 1, total: 3 });
    expect(t.all).toMatchObject({ right: 2, total: 4 });
    expect(t.checks.a.scored.total).toBe(3);
    expect(t.checks.b.scored.total).toBe(0);
  });

  it('rejects an unknown bucket', () => {
    expect(() => matchFindings([], [{ id: 'x-1', bucket: 'maybe' }])).toThrow(/unknown bucket/);
  });
});

describe('precision benchmark summary', () => {
  const sets = { tr: { role: 'train' }, ho: { role: 'holdout' } };
  const result = (set, name, buckets) => {
    const issues = buckets.map((_, i) => issue(`c-${String(i).padStart(12, '0')}`));
    const rows = matchFindings(issues, buckets.map((bucket, i) => ({ id: `c-${String(i).padStart(12, '0')}`, bucket })));
    return { set, name, commit: 'abc', healthScore: 90, rows, tally: tally(rows) };
  };

  it('lists findings for train sets only', () => {
    const s = buildSummary({ core: { version: 't' }, sets, results: [result('tr', 'r1', ['right']), result('ho', 'r2', ['wrong'])] });
    expect(s.sets.tr.repos.r1.findings).toEqual([['c-000000000000', 'right', 'scored']]);
    expect(s.sets.ho.repos.r2).toEqual({ commit: 'abc', healthScore: 90, findings: 1 });
    expect(renderMarkdown(s)).not.toContain('c-000000000000');
  });

  it('reports drops and disappeared right findings against a baseline', () => {
    const base = buildSummary({ core: { version: 'a' }, sets, results: [result('tr', 'r1', ['right', 'right'])] });
    const cur = buildSummary({ core: { version: 'b' }, sets, results: [result('tr', 'r1', ['right', 'wrong'])] });
    const cmp = compareSummaries(base, cur);
    expect(largestDrop(cmp)).toEqual({ drop: 50, compared: 1 });
    expect(cmp.sets.tr.disappeared).toEqual([]);
    expect(cmp.sets.tr.changed).toEqual([['r1', 'c-000000000001', 'right scored', 'wrong scored']]);
    expect(renderMarkdown(cur, cmp)).not.toContain('regressions to explain');
    const gone = buildSummary({ core: { version: 'c' }, sets, results: [result('tr', 'r1', ['right'])] });
    const cmp2 = compareSummaries(base, gone);
    expect(cmp2.sets.tr.disappeared).toEqual([['r1', 'c-000000000001', 'right', 'scored']]);
    expect(renderMarkdown(gone, cmp2)).toContain('regressions to explain');
  });

  it('skips set-level comparison for a partial run', () => {
    const base = buildSummary({ core: { version: 'a' }, sets, results: [result('tr', 'r1', ['right']), result('tr', 'r2', ['right'])] });
    const cur = buildSummary({ core: { version: 'b' }, sets, results: [result('tr', 'r1', ['wrong'])] });
    const cmp = compareSummaries(base, cur);
    expect(cmp.sets.tr.partial).toBe(true);
    expect(largestDrop(cmp)).toEqual({ drop: 0, compared: 0 });
  });
});

describe('corpus loading', () => {
  it('rejects a manifest that could leave the cache or reach git as an option', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-corpus-'));
    try {
      fs.writeFileSync(path.join(root, 'sets.json'), JSON.stringify({ sets: { tr: { role: 'train' } } }));
      fs.mkdirSync(path.join(root, 'corpus', 'tr'), { recursive: true });
      const write = (doc) => fs.writeFileSync(path.join(root, 'corpus', 'tr', 'x.json'), JSON.stringify(doc));
      const ok = { name: 'x', set: 'tr', url: 'https://github.com/o/x', commit: 'a'.repeat(40), labels: [] };
      write(ok);
      expect(loadCorpus(root).repos).toHaveLength(1);
      write({ ...ok, name: '../..' });
      expect(() => loadCorpus(root)).toThrow(/"name"/);
      write({ ...ok, commit: '--upload-pack=x' });
      expect(() => loadCorpus(root)).toThrow(/"commit"/);
      write({ ...ok, url: '--config=x' });
      expect(() => loadCorpus(root)).toThrow(/"url"/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('committed corpus', () => {
  const corpus = loadCorpus(path.dirname(fileURLToPath(import.meta.url)));

  it('pins every repository to a full commit on https', () => {
    for (const r of corpus.repos) {
      expect(r.url, r.name).toMatch(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/);
      expect(r.commit, r.name).toMatch(/^[0-9a-f]{40}$/);
    }
  });

  it('keeps holdout labels to ids and buckets', () => {
    for (const r of corpus.repos.filter((x) => x.role === 'holdout')) {
      for (const l of r.labels) {
        expect(l, r.name).not.toHaveProperty('reason');
        expect(l, r.name).not.toHaveProperty('evidence');
      }
    }
  });
});
