#!/usr/bin/env node
// Recall benchmark: scan the seeded-defect cases in benchmarks/recall/cases/ with a
// built @promptci/core and report how many the scanner catches. See benchmarks/recall/README.md.
//
//   pnpm bench:recall [--area a,b] [--case <area/name>,...] [--core <worktree|dist dir|index.js>]
//                     [--json <file>] [--update [--accept-regressions]] [--keep]
//
// Each case is written into a fresh temp directory at run time (never into this
// repository), scanned under default configuration, scanned again with every opt-in
// check on (shown, not counted), and its clean twin is scanned too. Exit 1 when a
// result disagrees with the committed expectation; --update rewrites the expectations
// but refuses a caught -> known-miss regression unless --accept-regressions is given.
// Offline and deterministic.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveCore } from '../benchmarks/precision/checkout.mjs';
import {
  AREAS,
  NOT_FIELD_RECALL,
  evaluateCase,
  loadCases,
  makeRunRoot,
  mismatches,
  renderMarkdown,
  summarize,
  updateCaseFile,
} from '../benchmarks/recall/lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BENCH = path.join(ROOT, 'benchmarks', 'recall');

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--area') opts.areas = val().split(',');
    else if (a === '--case') opts.cases = val().split(',');
    else if (a === '--core') opts.core = val();
    else if (a === '--json') opts.json = val();
    else if (a === '--update') opts.update = true;
    else if (a === '--accept-regressions') opts.acceptRegressions = true;
    else if (a === '--keep') opts.keep = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (opts.acceptRegressions && !opts.update) throw new Error('--accept-regressions only goes with --update');
  for (const area of opts.areas ?? []) if (!AREAS.includes(area)) throw new Error(`unknown area ${area} (${AREAS.join(', ')})`);
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 13).join('\n') + '\n');
    return 0;
  }
  const all = loadCases(BENCH);
  const cases = all.filter((c) => (!opts.areas || opts.areas.includes(c.area)) && (!opts.cases || opts.cases.includes(c.id)));
  for (const id of opts.cases ?? []) if (!all.some((c) => c.id === id)) throw new Error(`unknown case ${id}`);
  if (!cases.length) throw new Error('no cases selected');

  const core = resolveCore(opts.core ?? ROOT);
  const api = await import(pathToFileURL(core.entry).href);
  const root = makeRunRoot();
  const results = [];
  try {
    for (const c of cases) {
      const result = await evaluateCase(api, c, root);
      results.push(result);
      process.stderr.write(`${c.id}: ${result.outcome}${result.twin.length ? ' (twin reported)' : ''}\n`);
    }
  } finally {
    if (opts.keep) process.stderr.write(`cases kept in ${root}\n`);
    else fs.rmSync(root, { recursive: true, force: true });
  }

  process.stdout.write(renderMarkdown({ core: `@promptci/core ${core.version}`, results }) + '\n');
  if (opts.json) {
    const doc = { note: NOT_FIELD_RECALL, core: core.version, summary: summarize(results), results };
    fs.writeFileSync(opts.json, JSON.stringify(doc, null, 2) + '\n');
  }

  if (opts.update) {
    let changed = 0;
    let refused = 0;
    for (const r of results) {
      const { changes, refused: why } = updateCaseFile(cases.find((c) => c.id === r.id).file, r, {
        acceptRegressions: opts.acceptRegressions,
      });
      if (why) {
        refused++;
        process.stderr.write(`--update: ${r.id}: refused: ${why}\n`);
        continue;
      }
      if (!changes.length) continue;
      changed++;
      // A `caught -> known-miss` flip (only with --accept-regressions) is printed so a reviewer sees it.
      process.stderr.write(`--update: ${r.id}: ${changes.join('; ')}\n`);
    }
    process.stderr.write(`--update: ${changed} case file(s) rewritten${refused ? `, ${refused} regression(s) refused` : ''}\n`);
    // A reported clean twin is never blessed by --update, and a refused regression is not recorded: both fail.
    const left = results.filter((r) => r.twinExpect === 'clean' && r.twin.length);
    return left.length || refused ? 1 : 0;
  }
  return results.some((r) => mismatches(r).length) ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`bench:recall: ${err.message}\n`);
    process.exit(2);
  },
);
