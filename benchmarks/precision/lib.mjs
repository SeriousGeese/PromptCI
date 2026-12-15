// Pure helpers for the precision benchmark: load the corpus, match a scan's
// findings to labels, tally, compare and render. No I/O beyond reading the
// corpus files, no network, no clock: the same scans give the same report.
import fs from 'node:fs';
import path from 'node:path';
import { SEVERITY_POINTS } from './weights.mjs';

export const BUCKETS = ['right', 'wrong', 'off_topic', 'unclear', 'unlabelled'];
const LABEL_BUCKETS = new Set(['right', 'wrong', 'off_topic', 'unclear']);

/**
 * The check a finding id belongs to: the id without its trailing 12-hex hash
 * (`dead-ref-0123456789ab`), or without its `:location` suffix
 * (`manifest-node-version-mismatch:AGENTS.md:24`). Ids with neither are one
 * finding per repository (`context-bloat-total`) and name the check themselves.
 */
export function checkOf(id) {
  const colon = id.indexOf(':');
  if (colon > 0) return id.slice(0, colon);
  const hashed = /^(.+)-[0-9a-f]{12}$/.exec(id);
  return hashed ? hashed[1] : id;
}

/** Code-point order: the same on every machine, unlike localeCompare. */
export function byCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A finding counts toward the health score unless the scanner tagged it `unscored`. */
export function isScored(issue) {
  return !(issue.tags ?? []).includes('unscored');
}

/**
 * The fields the runner hands to the filesystem and git: a name that is the
 * file's stem and a plain path segment, an https GitHub URL, a full commit sha.
 * Checked on every load, not only in tests, so a bad corpus file cannot point
 * the runner outside its cache or pass options to git.
 */
function checkManifest(doc, set, file) {
  const where = `corpus/${set}/${file}`;
  if (doc.set !== set) throw new Error(`${where}: "set" is ${JSON.stringify(doc.set)}, expected "${set}"`);
  if (typeof doc.name !== 'string' || !/^[\w.-]+$/.test(doc.name) || /^\.+$/.test(doc.name) || `${doc.name}.json` !== file) {
    throw new Error(`${where}: "name" must be the file name without .json (letters, digits, . _ -)`);
  }
  if (typeof doc.url !== 'string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(doc.url)) {
    throw new Error(`${where}: "url" must be https://github.com/<owner>/<repo>`);
  }
  if (typeof doc.commit !== 'string' || !/^[0-9a-f]{40}$/.test(doc.commit)) throw new Error(`${where}: "commit" must be a 40-character sha`);
  if (!Array.isArray(doc.labels)) throw new Error(`${where}: "labels" must be an array`);
}

/**
 * Loads `sets.json` and every `corpus/<set>/<repo>.json` under `root`.
 * Returns repos sorted by set (in sets.json order) then name.
 */
export function loadCorpus(root) {
  const sets = JSON.parse(fs.readFileSync(path.join(root, 'sets.json'), 'utf8')).sets;
  for (const set of Object.keys(sets)) {
    if (!/^[\w-]+$/.test(set)) throw new Error(`sets.json: set name ${JSON.stringify(set)} must be letters, digits, _ or -`);
    if (!['train', 'holdout'].includes(sets[set].role)) throw new Error(`sets.json: ${set} needs "role": "train" or "holdout"`);
  }
  const repos = [];
  for (const [set, meta] of Object.entries(sets)) {
    const dir = path.join(root, 'corpus', set);
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      const doc = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      checkManifest(doc, set, file);
      repos.push({ ...doc, role: meta.role });
    }
  }
  return { sets, repos };
}

/**
 * Matches a scan's findings to labels by id. Ids can repeat within one scan
 * (the same check firing on identical text); repeated ids take labels in order.
 * A finding with no label left is `unlabelled`: it is listed, never guessed.
 */
export function matchFindings(issues, labels) {
  const queue = new Map();
  for (const l of labels) {
    if (!LABEL_BUCKETS.has(l.bucket)) throw new Error(`label ${l.id}: unknown bucket ${JSON.stringify(l.bucket)}`);
    if (!queue.has(l.id)) queue.set(l.id, []);
    queue.get(l.id).push(l);
  }
  return issues.map((issue) => {
    const label = queue.get(issue.id)?.shift();
    return {
      id: issue.id,
      check: checkOf(issue.id),
      severity: issue.severity,
      title: issue.title,
      scored: isScored(issue),
      bucket: label ? label.bucket : 'unlabelled',
      // Deduction before category caps, as computeHealthScore takes it.
      points: (SEVERITY_POINTS[issue.severity] ?? 0) * (issue.confidence ?? 1),
    };
  });
}

function emptyCounts() {
  return Object.fromEntries([...BUCKETS, 'total'].map((b) => [b, 0]));
}

function add(counts, bucket) {
  counts[bucket] += 1;
  counts.total += 1;
}

/**
 * Tallies matched rows into scored / all counts, overall and per check.
 * Precision is right / total: unlabelled and unclear findings stay in the
 * denominator, so a new unlabelled finding lowers the number until labelled.
 */
export function tally(rows) {
  const out = { scored: emptyCounts(), all: emptyCounts(), checks: {} };
  for (const r of rows) {
    out.checks[r.check] ??= { scored: emptyCounts(), all: emptyCounts() };
    add(out.all, r.bucket);
    add(out.checks[r.check].all, r.bucket);
    if (r.scored) {
      add(out.scored, r.bucket);
      add(out.checks[r.check].scored, r.bucket);
    }
  }
  out.checks = sortKeys(out.checks);
  return out;
}

/** Sums tallies (e.g. every repository of a set). */
export function mergeTallies(tallies) {
  const out = { scored: emptyCounts(), all: emptyCounts(), checks: {} };
  for (const t of tallies) {
    for (const k of ['scored', 'all']) for (const b of Object.keys(out[k])) out[k][b] += t[k][b];
    for (const [check, c] of Object.entries(t.checks)) {
      out.checks[check] ??= { scored: emptyCounts(), all: emptyCounts() };
      for (const k of ['scored', 'all']) for (const b of Object.keys(c[k])) out.checks[check][k][b] += c[k][b];
    }
  }
  out.checks = sortKeys(out.checks);
  return out;
}

export function precision(counts) {
  return counts.total ? counts.right / counts.total : null;
}

export function pct(counts) {
  const p = precision(counts);
  return p === null ? '—' : `${Math.round(p * 100)}%`;
}

/**
 * Right / judged for one repository, where judged = right + wrong + off-topic
 * (as for the scoring weights): unclear and unlabelled findings are left out.
 * Null when nothing was judged.
 */
export function judgedShare(counts) {
  const judged = counts.right + counts.wrong + counts.off_topic;
  return judged ? counts.right / judged : null;
}

/**
 * The per-repo average (macro-average) of right / judged: each repository
 * counts once, however many findings it has. Repositories with nothing judged
 * are left out of the average and counted in `excluded`.
 */
export function perRepoAverage(countsList) {
  const shares = countsList.map(judgedShare).filter((s) => s !== null);
  return {
    precision: shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : null,
    repos: shares.length,
    excluded: countsList.length - shares.length,
  };
}

/**
 * The repository with the most findings (all findings; ties go to the first
 * by name) and its share of the set's findings. `withName` is false for
 * holdout sets, which report numbers only.
 */
export function largestRepo(results, withName) {
  let top = null;
  let total = 0;
  for (const r of results) {
    total += r.tally.all.total;
    if (
      !top ||
      r.tally.all.total > top.tally.all.total ||
      (r.tally.all.total === top.tally.all.total && byCodePoint(r.name, top.name) < 0)
    ) {
      top = r;
    }
  }
  if (!top) return null;
  const findings = top.tally.all.total;
  return { ...(withName ? { name: top.name } : {}), findings, share: total ? findings / total : null };
}

function sortKeys(obj) {
  return Object.fromEntries(Object.keys(obj).sort(byCodePoint).map((k) => [k, obj[k]]));
}

/**
 * Builds the summary written by `--json` and committed as a baseline. Holdout
 * sets keep counts only: no per-finding rows, so nothing in the report says
 * which holdout finding was judged right or wrong. The per-repo average and
 * largest-repo share are set-level numbers; for holdout sets the largest
 * repository is not named. Older baselines lack both fields, and nothing that
 * reads a baseline needs them.
 */
export function buildSummary({ core, results, sets }) {
  const bySet = {};
  for (const r of results) (bySet[r.set] ??= []).push(r);
  const out = { schemaVersion: 1, core, sets: {} };
  for (const set of Object.keys(sets)) {
    const rs = bySet[set];
    if (!rs) continue;
    const role = sets[set].role;
    const t = mergeTallies(rs.map((r) => r.tally));
    out.sets[set] = {
      role,
      scored: t.scored,
      all: t.all,
      checks: t.checks,
      // Informational beside the pooled figures above: not compared, not gated.
      perRepoAverage: {
        scored: perRepoAverage(rs.map((r) => r.tally.scored)),
        all: perRepoAverage(rs.map((r) => r.tally.all)),
      },
      largestRepo: largestRepo(rs, role !== 'holdout'),
      repos: Object.fromEntries(
        rs.map((r) => [
          r.name,
          role === 'holdout'
            ? { commit: r.commit, healthScore: r.healthScore, findings: r.rows.length }
            : {
                commit: r.commit,
                healthScore: r.healthScore,
                scored: r.tally.scored,
                all: r.tally.all,
                findings: r.rows.map((x) => [x.id, x.bucket, x.scored ? 'scored' : 'unscored']),
              },
        ]),
      ),
    };
  }
  return out;
}

/**
 * Compares a summary with a baseline summary: per set and per check, the change
 * in scored precision; for train sets also the findings that appeared or went
 * away (a `right` finding that went away is a regression to explain).
 */
export function compareSummaries(base, cur) {
  const sets = {};
  for (const [set, c] of Object.entries(cur.sets)) {
    const b = base.sets?.[set];
    if (!b) continue;
    // A run over only some of a set's repositories cannot be compared at set
    // level; it still gets the per-finding diff below.
    const partial = Object.keys(c.repos).sort(byCodePoint).join() !== Object.keys(b.repos ?? {}).sort(byCodePoint).join();
    const entry = {
      role: c.role,
      partial,
      scored: { before: b.scored, after: c.scored },
      checks: {},
      appeared: [],
      disappeared: [],
      changed: [],
    };
    for (const check of [...new Set([...Object.keys(b.checks), ...Object.keys(c.checks)])].sort(byCodePoint)) {
      const bs = b.checks[check]?.scored ?? emptyCounts();
      const cs = c.checks[check]?.scored ?? emptyCounts();
      if (!partial && (bs.total || cs.total)) {
        if (bs.total !== cs.total || bs.right !== cs.right) entry.checks[check] = { before: bs, after: cs };
      }
    }
    if (c.role !== 'holdout') {
      for (const [repo, cr] of Object.entries(c.repos)) {
        const br = b.repos?.[repo];
        // A set promoted from holdout keeps a finding count, not a list, in an older baseline.
        if (!Array.isArray(br?.findings) || !Array.isArray(cr.findings)) continue;
        // Pair occurrences of the same id in order. A paired finding is still
        // reported; if its label or scoring changed it is listed as changed,
        // never as gone (a relabel is not a regression).
        const before = new Map();
        for (const f of br.findings) {
          if (!before.has(f[0])) before.set(f[0], []);
          before.get(f[0]).push(f);
        }
        for (const f of cr.findings) {
          const old = before.get(f[0])?.shift();
          if (!old) entry.appeared.push([repo, ...f]);
          else if (old[1] !== f[1] || old[2] !== f[2]) entry.changed.push([repo, f[0], `${old[1]} ${old[2]}`, `${f[1]} ${f[2]}`]);
        }
        for (const rest of before.values()) for (const f of rest) entry.disappeared.push([repo, ...f]);
      }
    }
    sets[set] = entry;
  }
  return { sets };
}

/**
 * The largest drop in scored precision, in percentage points, across the sets
 * run in full, and how many such sets there were. Used by `--fail-on-drop`.
 */
export function largestDrop(comparison) {
  let worst = 0;
  let compared = 0;
  for (const s of Object.values(comparison.sets)) {
    if (s.partial) continue;
    compared++;
    const before = precision(s.scored.before);
    const after = precision(s.scored.after);
    if (before !== null && after !== null) worst = Math.max(worst, (before - after) * 100);
  }
  return { drop: worst, compared };
}

function countsCell(c) {
  return `${c.right}/${c.total} (${pct(c)})`;
}

function perRepoCell(m) {
  if (!m) return '—';
  const p = m.precision === null ? '—' : `${Math.round(m.precision * 100)}%`;
  return `${p} (${m.repos} ${m.repos === 1 ? 'repo' : 'repos'}${m.excluded ? `, ${m.excluded} not judged` : ''})`;
}

function largestCell(l, total) {
  if (!l) return '—';
  const share = l.share === null ? '—' : `${Math.round(l.share * 100)}%`;
  return `${l.name ? `${l.name}: ` : ''}${l.findings}/${total} (${share})`;
}

function detailCell(c) {
  return BUCKETS.filter((b) => b !== 'right' && c[b]).map((b) => `${b.replace('_', '-')} ${c[b]}`).join(', ') || '—';
}

/** Renders the summary (and optional comparison) as Markdown. */
export function renderMarkdown(summary, comparison) {
  const lines = [];
  lines.push(`# Precision benchmark`, '');
  lines.push(`Core: ${summary.core.version}${summary.core.label ? ` (${summary.core.label})` : ''}`, '');
  lines.push('Precision is right / total findings; unlabelled and unclear findings count against it.');
  lines.push('Per-repo avg is each repository\'s right / judged (right + wrong + off-topic), averaged with equal weight; repositories with nothing judged are left out. Largest repo is its share of the set\'s findings.', '');
  lines.push(
    '| Set | Role | Scored right | Scored per-repo avg | Scored other | All right | All per-repo avg | All other | Largest repo |',
    '|---|---|---|---|---|---|---|---|---|',
  );
  for (const [set, s] of Object.entries(summary.sets)) {
    const cmp = comparison?.sets[set];
    const before = cmp && !cmp.partial ? ` (baseline ${pct(cmp.scored.before)})` : '';
    const avg = s.perRepoAverage ?? {};
    lines.push(
      `| ${set} | ${s.role} | ${countsCell(s.scored)}${before} | ${perRepoCell(avg.scored)} | ${detailCell(s.scored)} | ${countsCell(s.all)} | ${perRepoCell(avg.all)} | ${detailCell(s.all)} | ${largestCell(s.largestRepo, s.all.total)} |`,
    );
  }
  for (const [set, s] of Object.entries(summary.sets)) {
    lines.push('', `## ${set} (${s.role}), scored findings by check`, '');
    const checks = Object.entries(s.checks).filter(([, c]) => c.scored.total);
    if (!checks.length) {
      lines.push('No scored findings.');
    } else {
      lines.push('| Check | Scored right | Other | All right |', '|---|---|---|---|');
      for (const [check, c] of checks.sort((a, b) => b[1].scored.total - a[1].scored.total || byCodePoint(a[0], b[0]))) {
        lines.push(`| ${check} | ${countsCell(c.scored)} | ${detailCell(c.scored)} | ${countsCell(c.all)} |`);
      }
    }
    const cmp = comparison?.sets[set];
    if (cmp && Object.keys(cmp.checks).length) {
      lines.push('', 'Changed against the baseline (scored):', '');
      for (const [check, c] of Object.entries(cmp.checks)) lines.push(`- ${check}: ${countsCell(c.before)} → ${countsCell(c.after)}`);
    }
    if (cmp && s.role !== 'holdout') {
      const gone = cmp.disappeared.filter((f) => f[2] === 'right');
      if (gone.length) {
        lines.push('', `Right findings no longer reported (regressions to explain):`, '');
        for (const f of gone) lines.push(`- ${f[0]}: ${f[1]} (${f[3]})`);
      }
      if (cmp.changed.length) {
        lines.push('', 'Findings whose label or scoring changed:', '');
        for (const f of cmp.changed) lines.push(`- ${f[0]}: ${f[1]} (${f[2]} → ${f[3]})`);
      }
      if (cmp.appeared.length) {
        lines.push('', `New findings since the baseline:`, '');
        for (const f of cmp.appeared) lines.push(`- ${f[0]}: ${f[1]} → ${f[2]} (${f[3]})`);
      }
    }
    if (s.role !== 'holdout') {
      const unl = Object.entries(s.repos).flatMap(([repo, r]) => r.findings.filter((f) => f[1] === 'unlabelled').map((f) => [repo, ...f]));
      if (unl.length) {
        lines.push('', 'Unlabelled findings (label these, do not guess):', '');
        for (const f of unl) lines.push(`- ${f[0]}: ${f[1]} (${f[3]})`);
      }
    } else if (s.all.unlabelled) {
      lines.push('', `${s.all.unlabelled} unlabelled finding(s) in this holdout set (not listed: holdout sets report numbers only).`);
    }
  }
  return lines.join('\n') + '\n';
}
