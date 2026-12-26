import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { defaultCacheDir } from './checkout.mjs';
import {
  buildSummary,
  checkOf,
  compareSummaries,
  judgedShare,
  largestDrop,
  largestRepo,
  loadCorpus,
  matchFindings,
  perRepoAverage,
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

  it('puts the per-repo average and largest-repo share beside the pooled figures', () => {
    const s = buildSummary({
      core: { version: 't' },
      sets,
      results: [
        result('tr', 'big', ['right', 'wrong', 'wrong', 'wrong']),
        result('tr', 'small', ['right']),
        result('tr', 'murky', ['unclear']),
        result('ho', 'hidden-big', ['wrong', 'wrong', 'off_topic']),
        result('ho', 'hidden-small', ['right']),
      ],
    });
    expect(s.sets.tr.scored).toMatchObject({ right: 2, total: 6 });
    expect(s.sets.tr.perRepoAverage.scored).toEqual({ precision: 0.625, repos: 2, excluded: 1 });
    expect(s.sets.tr.perRepoAverage.all).toEqual({ precision: 0.625, repos: 2, excluded: 1 });
    expect(s.sets.tr.largestRepo).toEqual({ name: 'big', findings: 4, share: 4 / 6 });
    expect(s.sets.ho.perRepoAverage.scored).toEqual({ precision: 0.5, repos: 2, excluded: 0 });
    expect(s.sets.ho.largestRepo).toEqual({ findings: 3, share: 0.75 });
    expect(s.sets.ho.repos['hidden-big']).toEqual({ commit: 'abc', healthScore: 90, findings: 3 });
    const md = renderMarkdown(s);
    expect(md).toContain('| tr | train | 2/6 (33%) | 63% (2 repos, 1 not judged) |');
    expect(md).toContain('| big: 4/6 (67%) |');
    expect(md).toContain('| ho | holdout | 1/4 (25%) | 50% (2 repos) |');
    expect(md).toContain('| 3/4 (75%) |');
    expect(md).not.toContain('hidden-');
  });

  it('still compares with a baseline written before the per-repo fields existed', () => {
    const base = buildSummary({ core: { version: 'a' }, sets, results: [result('tr', 'r1', ['right', 'right'])] });
    for (const s of Object.values(base.sets)) {
      delete s.perRepoAverage;
      delete s.largestRepo;
    }
    const cur = buildSummary({ core: { version: 'b' }, sets, results: [result('tr', 'r1', ['right', 'wrong'])] });
    const cmp = compareSummaries(base, cur);
    expect(largestDrop(cmp)).toEqual({ drop: 50, compared: 1 });
    expect(renderMarkdown(cur, cmp)).toContain('1/2 (50%) (baseline 100%) | 50% (1 repo) |');
    expect(renderMarkdown(base)).toContain('| tr | train | 2/2 (100%) | — |');
  });

  it('compares a set promoted from holdout to train against a baseline that kept only its counts', () => {
    const base = buildSummary({ core: { version: 'a' }, sets, results: [result('ho', 'r1', ['right', 'right'])] });
    const promoted = { tr: { role: 'train' }, ho: { role: 'train' } };
    const cur = buildSummary({ core: { version: 'b' }, sets: promoted, results: [result('ho', 'r1', ['right', 'wrong'])] });
    const cmp = compareSummaries(base, cur);
    expect(cmp.sets.ho.disappeared).toEqual([]);
    expect(cmp.sets.ho.appeared).toEqual([]);
    expect(largestDrop(cmp)).toEqual({ drop: 50, compared: 1 });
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

describe('precision benchmark per-repo average', () => {
  const counts = (o) => ({ right: 0, wrong: 0, off_topic: 0, unclear: 0, unlabelled: 0, total: 0, ...o });

  it('takes right / judged, leaving unclear and unlabelled out of the denominator', () => {
    expect(judgedShare(counts({ right: 1, wrong: 1, off_topic: 2, unclear: 3, unlabelled: 4, total: 11 }))).toBe(0.25);
    expect(judgedShare(counts({ unclear: 2, unlabelled: 1, total: 3 }))).toBeNull();
    expect(judgedShare(counts({}))).toBeNull();
  });

  it('weights every judged repository equally and counts the ones left out', () => {
    const m = perRepoAverage([
      counts({ right: 1, wrong: 3, total: 4 }),
      counts({ right: 1, total: 1 }),
      counts({ unclear: 2, total: 2 }),
      counts({}),
    ]);
    expect(m).toEqual({ precision: 0.625, repos: 2, excluded: 2 });
    expect(perRepoAverage([])).toEqual({ precision: null, repos: 0, excluded: 0 });
    expect(perRepoAverage([counts({ unlabelled: 1, total: 1 })])).toEqual({ precision: null, repos: 0, excluded: 1 });
  });

  it('finds the largest repository and names it only when asked', () => {
    const r = (name, total) => ({ name, tally: { all: counts({ total }) } });
    expect(largestRepo([r('a', 1), r('b', 3), r('c', 3), r('d', 1)], true)).toEqual({ name: 'b', findings: 3, share: 0.375 });
    expect(largestRepo([r('a', 1), r('b', 3)], false)).toEqual({ findings: 3, share: 0.75 });
    expect(largestRepo([r('a', 0)], true)).toEqual({ name: 'a', findings: 0, share: null });
    expect(largestRepo([], true)).toBeNull();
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

describe('clone cache location', () => {
  const keys = ['PROMPTCI_BENCH_CACHE', 'XDG_CACHE_HOME', 'LOCALAPPDATA'];
  const withEnv = (env, fn) => {
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    for (const k of keys) delete process.env[k];
    Object.assign(process.env, env);
    try {
      return fn();
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  };
  const abs = (...p) => path.resolve(path.sep, ...p);

  it('takes --cache first, then $PROMPTCI_BENCH_CACHE', () => {
    withEnv({ PROMPTCI_BENCH_CACHE: abs('env-cache') }, () => {
      expect(defaultCacheDir(abs('arg-cache'))).toBe(abs('arg-cache'));
      expect(defaultCacheDir()).toBe(abs('env-cache'));
    });
  });

  it('defaults to a per-user cache on disk, never the system temp dir', () => {
    // Tens of thousands of files per corpus set: a tmpfs /tmp runs out of inodes.
    withEnv({ XDG_CACHE_HOME: abs('xdg') }, () => {
      expect(defaultCacheDir()).toBe(path.join(abs('xdg'), 'promptci-bench'));
    });
    withEnv({ XDG_CACHE_HOME: 'relative/ignored' }, () => {
      const dir = defaultCacheDir();
      expect(dir.startsWith(os.tmpdir())).toBe(false);
      expect(dir).toBe(
        process.platform === 'win32' && process.env.LOCALAPPDATA
          ? path.join(process.env.LOCALAPPDATA, 'promptci-bench')
          : path.join(os.homedir(), '.cache', 'promptci-bench'),
      );
    });
  });
});
