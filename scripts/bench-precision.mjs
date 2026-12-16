#!/usr/bin/env node
// Precision benchmark: scan the labelled corpus in benchmarks/precision/ with a
// built @promptci/core and report right / wrong / off-topic / unlabelled per
// set and per check. See benchmarks/precision/README.md.
//
//   pnpm bench:precision [--set audit,fresh] [--role train|holdout] [--repo name]
//                        [--core <worktree|dist dir|index.js>] [--cache <dir>]
//                        [--offline] [--json <file>] [--baseline <file>|--no-baseline]
//                        [--fail-on-drop <points>] [--write-baseline <file>]
//                        [--scoring binary,weighted,weighted-scored|all] [--weights <file>]
//                        [--write-weights <file>] [--opt-in <check ids>]
//
// Clones happen at run time into a cache outside the repository (shallow, at the
// pinned commit). Scanning goes through the core API, which writes nothing into
// the clones. After the clones exist, a run is offline and deterministic.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildSummary,
  compareSummaries,
  largestDrop,
  loadCorpus,
  matchFindings,
  renderMarkdown,
  tally,
} from '../benchmarks/precision/lib.mjs';
import {
  parseScoring,
  renderScoring,
  serializeWeights,
  trainCounts,
  variantPoints,
  weightsDocument,
} from '../benchmarks/precision/weights.mjs';
import { defaultCacheDir, ensureClone, resolveCore } from '../benchmarks/precision/checkout.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BENCH = path.join(ROOT, 'benchmarks', 'precision');
const DEFAULT_BASELINE = path.join(BENCH, 'baseline-v0.5.1.json');
const DEFAULT_WEIGHTS = path.join(BENCH, 'weights-v0.5.1.json');

function parseArgs(argv) {
  const opts = { baseline: DEFAULT_BASELINE, weights: DEFAULT_WEIGHTS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--set') opts.sets = val().split(',');
    else if (a === '--role') opts.role = val();
    else if (a === '--repo') opts.repos = val().split(',');
    else if (a === '--core') opts.core = val();
    else if (a === '--cache') opts.cache = val();
    else if (a === '--offline') opts.offline = true;
    else if (a === '--json') opts.json = val();
    else if (a === '--baseline') opts.baseline = val();
    else if (a === '--no-baseline') opts.baseline = null;
    else if (a === '--fail-on-drop') opts.failOnDrop = Number(val());
    else if (a === '--write-baseline') opts.writeBaseline = val();
    else if (a === '--label') opts.label = val();
    else if (a === '--scoring') opts.scoring = parseScoring(val());
    else if (a === '--weights') opts.weights = val();
    else if (a === '--write-weights') opts.writeWeights = val();
    else if (a === '--opt-in') opts.optIn = val().split(',');
    else if (a === '-h' || a === '--help') opts.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (opts.role && !['train', 'holdout'].includes(opts.role)) throw new Error('--role is train or holdout');
  if (opts.failOnDrop !== undefined && !(opts.failOnDrop >= 0)) throw new Error('--fail-on-drop needs a number of points');
  return opts;
}

/** `checks` that turn on each named opt-in check at its default severity. */
function optInChecks(registry, ids) {
  const checks = {};
  for (const id of ids) {
    const rule = registry.find((entry) => entry.id === id);
    if (!rule || rule.optIn !== true) {
      const optIn = registry.filter((entry) => entry.optIn === true).map((entry) => entry.id);
      throw new Error(`--opt-in: "${id}" is not an opt-in check of this core (${optIn.join(', ') || 'none'})`);
    }
    checks[id] = { severity: rule.defaultSeverity === 'varies' ? 'warning' : rule.defaultSeverity };
  }
  return checks;
}

function selectRepos(corpus, opts) {
  return corpus.repos.filter(
    (r) =>
      (!opts.sets || opts.sets.includes(r.set)) &&
      (!opts.role || r.role === opts.role) &&
      (!opts.repos || opts.repos.includes(r.name)),
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 15).join('\n') + '\n');
    return 0;
  }
  const corpus = loadCorpus(BENCH);
  if (opts.sets) for (const s of opts.sets) if (!corpus.sets[s]) throw new Error(`unknown set ${s}`);
  const repos = selectRepos(corpus, opts);
  if (!repos.length) throw new Error('no repositories selected');
  if (opts.writeBaseline && repos.length !== corpus.repos.length) {
    throw new Error('--write-baseline needs the whole corpus: drop --set, --role and --repo');
  }
  if (opts.optIn && (opts.writeBaseline || opts.writeWeights)) {
    throw new Error('--opt-in measures checks a default scan does not run: it cannot write a baseline or weights');
  }
  const trainRepos = corpus.repos.filter((r) => r.role === 'train');
  if (opts.writeWeights && trainRepos.some((r) => !repos.includes(r))) {
    throw new Error('--write-weights needs every train set in full: drop --set, --role holdout and --repo');
  }
  // Read before scanning, so a missing file fails fast.
  const weights = opts.scoring ? JSON.parse(fs.readFileSync(opts.weights, 'utf8')) : null;
  const cacheDir = defaultCacheDir(opts.cache);
  const core = resolveCore(opts.core ?? ROOT);
  const api = await import(pathToFileURL(core.entry).href);
  // Opt-in checks (registry `optIn`) report nothing by default; --opt-in asks for them at their default severity.
  const checks = opts.optIn ? optInChecks(api.RULE_REGISTRY, opts.optIn) : undefined;

  const results = [];
  for (const repo of repos) {
    const dir = ensureClone(repo, cacheDir, opts.offline);
    const report = await api.scan({ repoPath: dir, ...(checks ? { checks } : {}) });
    const rows = matchFindings(report.issues, repo.labels);
    results.push({ set: repo.set, name: repo.name, commit: repo.commit, healthScore: report.healthScore, rows, tally: tally(rows) });
    process.stderr.write(`${repo.set}/${repo.name}: ${report.issues.length} findings\n`);
  }

  const summary = buildSummary({ core: { version: core.version, ...(opts.label ? { label: opts.label } : {}) }, results, sets: corpus.sets });
  let comparison = null;
  if (opts.baseline && !opts.writeBaseline) {
    if (fs.existsSync(opts.baseline)) comparison = compareSummaries(JSON.parse(fs.readFileSync(opts.baseline, 'utf8')), summary);
    else if (opts.baseline !== DEFAULT_BASELINE) throw new Error(`baseline ${opts.baseline} not found`);
  }
  process.stdout.write(renderMarkdown(summary, comparison));
  if (opts.scoring) {
    const bySet = {};
    for (const r of results) (bySet[r.set] ??= []).push(...r.rows);
    const points = Object.fromEntries(
      Object.keys(corpus.sets)
        .filter((set) => bySet[set])
        .map((set) => [set, { role: corpus.sets[set].role, points: variantPoints(bySet[set], opts.scoring, weights) }]),
    );
    process.stdout.write(renderScoring(points, opts.scoring, path.relative(ROOT, opts.weights).split(path.sep).join('/')));
  }
  if (opts.writeWeights) {
    const source = `${summary.core.label ?? `@promptci/core ${summary.core.version}`}, train sets`;
    fs.writeFileSync(opts.writeWeights, serializeWeights(weightsDocument(trainCounts(summary), source)));
  }
  const json = JSON.stringify(summary, null, 2) + '\n';
  if (opts.json) fs.writeFileSync(opts.json, json);
  if (opts.writeBaseline) fs.writeFileSync(opts.writeBaseline, json);

  if (opts.failOnDrop !== undefined) {
    if (!comparison) throw new Error('--fail-on-drop needs a baseline');
    const { drop, compared } = largestDrop(comparison);
    if (!compared) throw new Error('--fail-on-drop compares whole sets: no set was run in full');
    if (drop > opts.failOnDrop) {
      process.stderr.write(`scored precision dropped ${drop.toFixed(1)} points (limit ${opts.failOnDrop})\n`);
      return 1;
    }
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`bench:precision: ${err.message}\n`);
    process.exit(2);
  },
);
