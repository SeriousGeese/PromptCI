// Scores the sentence-role classifier against hand labels.
//
// Usage: node Docs/research/sentence-roles/eval-roles.mjs [gold.json|val.json] [--cache <dir>] [--offline] [--show]
//
// The label files hold no third-party text: each record names a sentence by repository, file, line
// and a hash of its position, plus a short hash of its text. The sentences are read at run time from
// pinned clones of the repositories in repos.json, the same clones and cache the precision benchmark
// uses (benchmarks/precision). A label that no longer finds its sentence, or finds different text, is
// drift: the run lists every such label and exits non-zero rather than scoring a different sample.
// Run `pnpm build` first: this reads packages/core/dist.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defaultCacheDir, ensureClone } from '../../../benchmarks/precision/checkout.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const args = process.argv.slice(2);
const FLAGS = new Set(['--offline', '--show']);
let labels = 'gold.json';
let cacheArg;
const flags = new Set();
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--cache') {
    cacheArg = args[++i];
    if (cacheArg === undefined || cacheArg.startsWith('--')) usage('--cache needs a directory');
  } else if (FLAGS.has(a)) flags.add(a);
  else if (a.startsWith('--')) usage(`unknown option ${a}`);
  else if (a !== path.basename(a)) usage(`${a}: give the label file's name, not a path`);
  else labels = a;
}
const show = flags.has('--show');
const cacheDir = defaultCacheDir(cacheArg);

function usage(message) {
  console.error(`${message}\nusage: node eval-roles.mjs [gold.json|val.json] [--cache <dir>] [--offline] [--show]`);
  process.exit(2);
}

// The position hash is sha1(`${file}:${start}${seed}`); each sample was drawn with its own seed.
const SEEDS = { 'gold.json': '', 'val.json': 'v2' };
if (!(labels in SEEDS)) usage(`unknown label file ${labels}: expected ${Object.keys(SEEDS).join(' or ')}`);
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

const { sentenceRoles } = await import(pathToFileURL(path.join(root, 'packages/core/dist/sentence-roles.js')).href);
const gold = JSON.parse(fs.readFileSync(path.join(here, labels), 'utf8'));
const repos = JSON.parse(fs.readFileSync(path.join(here, 'repos.json'), 'utf8'));

// Every record must be well formed and unique before anything is scored.
const KEYS = ['file', 'gold', 'h', 'kind', 'line', 'set', 't'];
const seen = new Set();
const malformed = [];
for (const [i, g] of gold.entries()) {
  const keys = Object.keys(g ?? {}).sort().join(',');
  const ok =
    keys === KEYS.join(',') &&
    /^[0-9a-f]{40}$/.test(g.h) &&
    /^[0-9a-f]{12}$/.test(g.t) &&
    Number.isInteger(g.line) &&
    /^[A-Za-z0-9_.-]+(?:\/[^/\\]+)+$/.test(g.file) &&
    !g.file.split('/').some((part) => part === '..' || part === '.');
  const key = `${g?.set}|${g?.file}|${g?.line}|${g?.h}`;
  if (!ok) malformed.push(`record ${i}: expected keys ${KEYS.join(', ')} with a 40-hex h, 12-hex t and a relative file`);
  else if (seen.has(key)) malformed.push(`record ${i}: duplicate of ${g.set}/${g.file}:${g.line}`);
  seen.add(key);
}
if (malformed.length) {
  console.error(`${labels}: ${malformed.length} malformed records:`);
  for (const m of malformed) console.error(`  ${m}`);
  process.exit(1);
}

const clones = new Map();
function cloneOf(set, name) {
  const key = `${set}/${name}`;
  if (!clones.has(key)) {
    const repo = repos.find((r) => r.set === set && r.name === name);
    if (!repo) throw new Error(`${key}: not in repos.json`);
    clones.set(key, ensureClone(repo, cacheDir, flags.has('--offline')));
  }
  return clones.get(key);
}

const layers = new Map();
function rolesOf(g) {
  // A label's file starts with its repository's name, which is also the clone's directory: the
  // path inside the clone is the rest.
  const [name, ...rest] = g.file.split('/');
  const clone = cloneOf(g.set, name);
  const file = path.resolve(clone, ...rest);
  if (path.relative(clone, file).startsWith('..')) throw new Error('path leaves its clone');
  if (!layers.has(file)) layers.set(file, fs.existsSync(file) ? sentenceRoles(fs.readFileSync(file, 'utf8')) : null);
  return layers.get(file);
}

let tp = 0, fp = 0, fn = 0, tn = 0, polOk = 0, polN = 0, condOk = 0, condN = 0;
const errs = [];
const drift = [];
for (const g of gold) {
  let layer;
  try {
    layer = rolesOf(g);
  } catch (err) {
    drift.push(`${g.set}/${g.file}:${g.line} ${err.message}`);
    continue;
  }
  const s = layer?.sentences.find((x) => x.startLine === g.line && sha1(`${g.file}:${x.start}${SEEDS[labels]}`) === g.h);
  if (!s) {
    drift.push(`${g.set}/${g.file}:${g.line} ${layer ? 'no sentence at the labelled position' : 'file missing'}`);
    continue;
  }
  if (sha1(s.text).slice(0, 12) !== g.t) {
    drift.push(`${g.set}/${g.file}:${g.line} sentence text changed`);
    continue;
  }
  const goldRule = g.gold.startsWith('D') || g.gold.startsWith('C');
  const rule = s.role === 'directive' || s.role === 'conditional';
  if (goldRule && rule) {
    tp++;
    polN++;
    if (g.gold.endsWith('-') === (s.directive.polarity === 'dont')) polOk++;
    else errs.push(['POLARITY', g.gold, s.directive.polarity, s.text]);
  } else if (rule) {
    fp++;
    errs.push(['FP', g.gold, s.role, s.reason, s.text]);
  } else if (goldRule) {
    fn++;
    errs.push(['FN', g.gold, s.role, s.reason, s.text]);
  } else tn++;
  if (g.gold.startsWith('C')) {
    condN++;
    if (s.role === 'conditional') condOk++;
  }
}
if (drift.length) {
  console.error(`${drift.length} of ${gold.length} labels no longer match their sentence (the sentence layer or a clone changed):`);
  for (const d of drift) console.error(`  ${d}`);
  process.exit(1);
}
const pct = (x) => (100 * x).toFixed(1);
console.log(
  `${labels}: rule detection: precision ${pct(tp / (tp + fp))}% recall ${pct(tp / (tp + fn))}% ` +
    `(tp ${tp} fp ${fp} fn ${fn} tn ${tn}); polarity ${polOk}/${polN}; conditional ${condOk}/${condN}`,
);
if (show) for (const e of errs) console.log(e.map((x) => String(x).slice(0, 150)).join(' | '));
