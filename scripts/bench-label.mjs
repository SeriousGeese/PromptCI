#!/usr/bin/env node
// Labelling tools for the precision benchmark (benchmarks/precision/).
//
//   pnpm bench:label validate [--set s] [--repo r] [--scan] [--core <path>] [--cache <dir>] [--offline]
//       Check every corpus file: schema, buckets, reasons, evidence. With --scan, also scan
//       each pinned commit and fail on findings that have no label.
//   pnpm bench:label add --set s --repo name --url https://github.com/o/r --commit <sha>
//       Start a corpus file for a new repository (no labels yet).
//   pnpm bench:label brief --set s --repo name [--all] [--out file] [--core <path>] [--cache <dir>]
//       Scan the pinned commit and write the labelling brief for its unlabelled findings
//       (every finding with --all).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadCorpus } from '../benchmarks/precision/lib.mjs';
import { compareWithScan, renderBrief, validateDocument } from '../benchmarks/precision/labels.mjs';
import { defaultCacheDir, ensureClone, resolveCore } from '../benchmarks/precision/checkout.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BENCH = path.join(ROOT, 'benchmarks', 'precision');

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = { cmd };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const val = () => {
      const v = rest[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--set') opts.sets = val().split(',');
    else if (a === '--repo') opts.repos = val().split(',');
    else if (a === '--scan') opts.scan = true;
    else if (a === '--core') opts.core = val();
    else if (a === '--cache') opts.cache = val();
    else if (a === '--offline') opts.offline = true;
    else if (a === '--all') opts.all = true;
    else if (a === '--out') opts.out = val();
    else if (a === '--url') opts.url = val();
    else if (a === '--commit') opts.commit = val();
    else throw new Error(`unknown option ${a}`);
  }
  return opts;
}

function corpusFile(set, name) {
  return path.join(BENCH, 'corpus', set, `${name}.json`);
}

function readSets() {
  return JSON.parse(fs.readFileSync(path.join(BENCH, 'sets.json'), 'utf8')).sets;
}

async function scanRepo(repo, opts) {
  const core = resolveCore(opts.core ?? ROOT);
  const api = await import(pathToFileURL(core.entry).href);
  const dir = ensureClone(repo, defaultCacheDir(opts.cache), opts.offline);
  const report = await api.scan({ repoPath: dir });
  return { core, dir, issues: report.issues };
}

async function validate(opts) {
  const sets = readSets();
  let problems = 0;
  let files = 0;
  for (const [set, meta] of Object.entries(sets)) {
    if (opts.sets && !opts.sets.includes(set)) continue;
    const dir = path.join(BENCH, 'corpus', set);
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      const name = file.slice(0, -'.json'.length);
      if (opts.repos && !opts.repos.includes(name)) continue;
      files++;
      const rel = `corpus/${set}/${file}`;
      let doc;
      const raw = fs.readFileSync(path.join(dir, file), 'utf8');
      try {
        doc = JSON.parse(raw);
      } catch (e) {
        console.log(`${rel}: not valid JSON (${e.message})`);
        problems++;
        continue;
      }
      const errs = validateDocument(doc, { role: meta.role, file: rel, name });
      if (doc !== null && typeof doc === 'object' && doc.set !== set) errs.push(`${rel}: "set" is ${JSON.stringify(doc.set)}, expected "${set}"`);
      for (const e of errs) console.log(e);
      problems += errs.length;
      if (opts.scan && errs.length) console.log(`${rel}: scan skipped: fix the problems above first`);
      if (opts.scan && !errs.length) {
        const { issues } = await scanRepo({ ...doc, set, name }, opts);
        const { missing, stale } = compareWithScan(doc, issues);
        for (const id of missing) console.log(`${rel}: finding ${id} has no label`);
        problems += missing.length;
        if (stale.length) console.log(`${rel}: ${stale.length} label(s) for findings this build does not report (kept)`);
      }
    }
  }
  if (!files) throw new Error('no corpus files selected');
  console.log(problems ? `${problems} problem(s) in ${files} file(s)` : `${files} file(s) valid`);
  return problems ? 1 : 0;
}

function add(opts) {
  const sets = readSets();
  const set = opts.sets?.[0];
  const name = opts.repos?.[0];
  if (!set || !Object.hasOwn(sets, set)) throw new Error(`--set must name a set in sets.json (${Object.keys(sets).join(', ')})`);
  if (!name || !/^[\w.-]+$/.test(name) || /^\.+$/.test(name)) throw new Error('--repo needs a name (letters, digits, . _ -)');
  const file = corpusFile(set, name);
  if (fs.existsSync(file)) throw new Error(`${path.relative(ROOT, file)} already exists`);
  const doc = { name, set, url: (opts.url ?? '').replace(/\.git$/, ''), commit: opts.commit ?? '', labels: [] };
  const errs = validateDocument(doc, { role: sets[set].role, file: path.relative(ROOT, file), name });
  if (errs.length) throw new Error(errs.join('\n'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  console.log(`wrote ${path.relative(ROOT, file).replace(/\\/g, '/')}; next: pnpm bench:label brief --set ${set} --repo ${name}`);
  return 0;
}

async function brief(opts) {
  const corpus = loadCorpus(BENCH);
  const set = opts.sets?.[0];
  const name = opts.repos?.[0];
  const repo = corpus.repos.find((r) => r.set === set && r.name === name);
  if (!repo) throw new Error(`no corpus file for --set ${set} --repo ${name} (start one with \`pnpm bench:label add\`)`);
  const { core, dir, issues } = await scanRepo(repo, opts);
  let todo = issues;
  if (!opts.all) {
    // Unlabelled occurrences only: an id labelled twice covers its first two findings.
    const left = new Map();
    for (const l of repo.labels) left.set(l.id, (left.get(l.id) ?? 0) + 1);
    todo = issues.filter((i) => {
      const n = left.get(i.id) ?? 0;
      if (n > 0) left.set(i.id, n - 1);
      return n === 0;
    });
  }
  const text = renderBrief({
    repo,
    role: repo.role,
    cloneDir: dir,
    corpusFile: path.relative(ROOT, corpusFile(set, name)),
    coreVersion: core.version,
    issues: todo,
    validateCommand: `pnpm bench:label validate --set ${set} --repo ${name} --scan`,
  });
  if (opts.out) fs.writeFileSync(opts.out, text);
  else process.stdout.write(text);
  return 0;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.cmd === 'validate') return validate(opts);
  if (opts.cmd === 'add') return add(opts);
  if (opts.cmd === 'brief') return brief(opts);
  process.stdout.write(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 12).join('\n') + '\n');
  return opts.cmd && opts.cmd !== '--help' && opts.cmd !== '-h' ? 2 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`bench:label: ${err.message}\n`);
    process.exit(2);
  },
);
