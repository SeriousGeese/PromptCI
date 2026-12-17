// Seeded-defect recall benchmark: case loading, materialising, scanning and reporting.
// See benchmarks/recall/README.md. Every function that scans takes the @promptci/core
// module as `api`, so the runner (built core) and the test (core source through the
// vitest alias) share one definition of a catch.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The areas of #606, in report order. A case's area is the directory it lives in. */
export const AREAS = [
  'imports',
  'rules-globs',
  'hooks-settings',
  'permissions',
  'subagents',
  'commands',
  'skills',
  'plugins',
  'mcp',
  'commands-scripts',
  'config-contradictions',
  'text-contradictions',
  'secrets-hidden-text',
  'other-language',
];

export const EXPECTATIONS = ['caught', 'known-miss'];
export const TWIN_EXPECTATIONS = ['clean', 'known-false-alarm'];

export const NOT_FIELD_RECALL =
  'A seeded catch rate is not field recall: these cases are small, single-defect repositories written ' +
  'for this benchmark, so the rate says which documented defects the scanner can see, not what share of ' +
  'problems in real repositories it finds.';

const CASE_KEYS = new Set(['area', 'defect', 'source', 'catch', 'recall', 'expect', 'twinExpect', 'twinNote', 'files', 'twin']);

/** Rejects a path that is absolute, climbs out, or uses backslashes. */
function checkRelPath(caseId, p) {
  if (!p || path.isAbsolute(p) || p.includes('\\') || p.split('/').some((seg) => seg === '..' || seg === '')) {
    throw new Error(`${caseId}: file path "${p}" must be relative, forward-slashed and stay inside the case`);
  }
}

/** Validates one parsed case file and returns it with its id. */
export function validateCase(id, raw) {
  const fail = (msg) => {
    throw new Error(`${id}: ${msg}`);
  };
  for (const key of Object.keys(raw)) if (!CASE_KEYS.has(key)) fail(`unknown key "${key}"`);
  const area = id.split('/')[0];
  if (raw.area !== area) fail(`area "${raw.area}" does not match its directory "${area}"`);
  if (!AREAS.includes(area)) fail(`unknown area "${area}"`);
  if (typeof raw.defect !== 'string' || !raw.defect.trim()) fail('needs a "defect" description');
  const src = raw.source;
  if (!src || typeof src !== 'object') fail('needs a "source"');
  if (!src.url && !src.sides && !src.check) {
    fail('"source" needs a vendor "url", the case\'s own two "sides", or the "check" whose claim it tests');
  }
  // A case sourced only from a check's own claim measures that check against itself: it may
  // guard a twin false alarm, but it never counts toward the catch rate.
  if (raw.recall !== undefined && raw.recall !== false) fail('"recall" may only be false');
  if (!src.url && !src.sides && raw.recall !== false) fail('a case sourced only from a "check" needs "recall": false');
  if (src.url && !/^https:\/\//.test(src.url)) fail('"source.url" must be https');
  if (src.sides && (!Array.isArray(src.sides) || src.sides.length < 2)) fail('"source.sides" needs at least two quotes');
  if (!raw.catch || !Array.isArray(raw.catch.prefixes) || !raw.catch.prefixes.length) fail('needs "catch.prefixes"');
  if (raw.catch.file !== undefined && !Object.hasOwn(raw.files ?? {}, raw.catch.file)) {
    fail(`"catch.file" "${raw.catch.file}" must be one of the seeded files`);
  }
  if (!EXPECTATIONS.includes(raw.expect)) fail(`"expect" must be one of ${EXPECTATIONS.join(', ')}`);
  if (raw.twinExpect !== undefined && !TWIN_EXPECTATIONS.includes(raw.twinExpect)) {
    fail(`"twinExpect" must be one of ${TWIN_EXPECTATIONS.join(', ')}`);
  }
  if (raw.twinExpect === 'known-false-alarm' && !raw.twinNote) fail('a known false alarm on the twin needs a "twinNote"');
  if (!raw.files || typeof raw.files !== 'object' || !Object.keys(raw.files).length) fail('needs "files"');
  if (!raw.twin || typeof raw.twin !== 'object' || !Object.keys(raw.twin).length) fail('needs a "twin" with the fix');
  for (const [p, content] of Object.entries(raw.files)) {
    checkRelPath(id, p);
    if (typeof content !== 'string') fail(`file "${p}" must be a string`);
  }
  for (const [p, content] of Object.entries(raw.twin)) {
    checkRelPath(id, p);
    if (content !== null && typeof content !== 'string') fail(`twin file "${p}" must be a string or null (deleted)`);
  }
  return { id, ...raw, twinExpect: raw.twinExpect ?? 'clean' };
}

/** Every case under `dir`/cases, sorted by id (`<area>/<name>`). */
export function loadCases(dir) {
  const casesDir = path.join(dir, 'cases');
  const cases = [];
  for (const area of fs.readdirSync(casesDir).sort()) {
    const areaDir = path.join(casesDir, area);
    if (!fs.statSync(areaDir).isDirectory()) continue;
    for (const file of fs.readdirSync(areaDir).sort()) {
      if (!file.endsWith('.json')) continue;
      const id = `${area}/${file.slice(0, -'.json'.length)}`;
      const raw = JSON.parse(fs.readFileSync(path.join(areaDir, file), 'utf8'));
      cases.push({ ...validateCase(id, raw), file: path.join(areaDir, file) });
    }
  }
  return cases;
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** `n` characters of `alphabet`, derived from the case id and a label: deterministic, never committed. */
function derived(seed, alphabet, n) {
  let out = '';
  for (let block = 0; out.length < n; block++) {
    const bytes = createHash('sha256').update(`${seed}#${block}`).digest();
    for (const b of bytes) {
      if (out.length >= n) break;
      out += alphabet[b % alphabet.length];
    }
  }
  return out;
}

/**
 * Placeholders expanded when a case is written out, so the committed JSON holds no
 * credential-shaped string and no invisible character:
 *   {{fake:aws-access-key-id}}  AKIA + 16 base32 characters (the shape AWS documents)
 *   {{fake:github-pat}}         ghp_ + 36 alphanumerics (GitHub's classic token prefix)
 *   {{zwsp}}                    U+200B ZERO WIDTH SPACE
 *   {{tags:text}}               `text` written in Unicode tag characters (U+E0020-U+E007E), invisible
 */
export function expandPlaceholders(caseId, content) {
  return content.replace(/\{\{(fake:[a-z-]+|zwsp|tags:[^}]*)\}\}/g, (_m, token) => {
    if (token === 'zwsp') return '\u200B';
    if (token.startsWith('tags:')) {
      return [...token.slice(5)].map((ch) => String.fromCodePoint(0xe0000 + ch.charCodeAt(0))).join('');
    }
    const kind = token.slice(5);
    if (kind === 'aws-access-key-id') return 'AKIA' + derived(`${caseId}:${kind}`, BASE32, 16);
    if (kind === 'github-pat') return 'ghp_' + derived(`${caseId}:${kind}`, ALNUM, 36);
    throw new Error(`${caseId}: unknown placeholder {{${token}}}`);
  });
}

/** The seeded files, or the twin's: the seeded files with the twin's changes applied. */
export function variantFiles(c, variant) {
  if (variant === 'seeded') return { ...c.files };
  const files = { ...c.files };
  for (const [p, content] of Object.entries(c.twin)) {
    if (content === null) delete files[p];
    else files[p] = content;
  }
  return files;
}

/** Writes a variant under `root` and returns the repository directory. */
export function materialize(c, variant, root) {
  const repo = path.join(root, c.id.replace(/[^a-z0-9-]/gi, '_'), variant, 'repo');
  fs.rmSync(repo, { recursive: true, force: true });
  for (const [rel, content] of Object.entries(variantFiles(c, variant))) {
    const target = path.join(repo, ...rel.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, expandPlaceholders(c.id, content));
  }
  fs.mkdirSync(repo, { recursive: true });
  return repo;
}

/** A private temp directory for one run, outside this repository. */
export function makeRunRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-recall-'));
}

/** `checks` turning every opt-in check of this core on at its default severity. */
export function allOptInChecks(api) {
  const checks = {};
  for (const rule of api.RULE_REGISTRY) {
    if (rule.optIn === true) checks[rule.id] = { severity: rule.defaultSeverity === 'varies' ? 'warning' : rule.defaultSeverity };
  }
  return checks;
}

/**
 * Splits catch prefixes by the check that could emit them. A prefix matches a RULE_REGISTRY
 * entry when, without its trailing `-` or `:`, it is that id, or it starts that id. It is
 * `registered` when a default-on check matches, `optIn` when only opt-in checks match, and
 * `unregistered` when none does: a guess at a check that does not exist yet. If that check
 * later ships under another id, the case must be renamed or it stays a known miss.
 */
export function prefixRegistry(api, prefixes) {
  const out = { registered: [], optIn: [], unregistered: [] };
  for (const prefix of prefixes) {
    const id = prefix.replace(/[-:]$/, '');
    const rules = api.RULE_REGISTRY.filter((rule) => rule.id === id || rule.id.startsWith(prefix));
    if (rules.some((rule) => rule.optIn !== true)) out.registered.push(prefix);
    else if (rules.length) out.optIn.push(prefix);
    else out.unregistered.push(prefix);
  }
  return out;
}

/** How a missed case stands against the registry: a default-on check, only an opt-in one, or none. */
function checkStatus({ registered, optIn }) {
  if (registered.length) return 'default';
  return optIn.length ? 'opt-in' : 'none';
}

function norm(p) {
  return String(p).split(path.sep).join('/').replace(/^\.\//, '');
}

/**
 * The findings that count as this case's catch. `anyFile` drops the `catch.file` filter: the
 * twin is checked that way, so a catch-prefix finding on any file of the twin is a false alarm.
 */
export function matchingFindings(c, issues, { anyFile = false } = {}) {
  return issues
    .filter((issue) => c.catch.prefixes.some((prefix) => issue.id.startsWith(prefix)))
    .filter((issue) => {
      if (anyFile || !c.catch.file) return true;
      const files = [...(issue.filePaths ?? []), ...(issue.locations ?? []).map((l) => l.filePath)].map(norm);
      return files.some((f) => f === c.catch.file || f.endsWith(`/${c.catch.file}`));
    })
    .map((issue) => ({ id: issue.id, severity: issue.severity, scored: !(issue.tags ?? []).includes('unscored') }));
}

/**
 * Scans one case: the seeded files under default configuration, the seeded files with
 * every opt-in check on (shown, never counted), and the twin under default configuration.
 */
export async function evaluateCase(api, c, root, { optIn = true } = {}) {
  const seededDir = materialize(c, 'seeded', root);
  const twinDir = materialize(c, 'twin', root);
  const seeded = matchingFindings(c, (await api.scan({ repoPath: seededDir })).issues);
  const twin = matchingFindings(c, (await api.scan({ repoPath: twinDir })).issues, { anyFile: true });
  let optInOnly = [];
  if (optIn && !seeded.length) {
    const withOptIn = matchingFindings(c, (await api.scan({ repoPath: seededDir, checks: allOptInChecks(api) })).issues);
    optInOnly = withOptIn.filter((f) => !seeded.some((s) => s.id === f.id));
  }
  const outcome = seeded.some((f) => f.scored) ? 'scored' : seeded.length ? 'hint' : optInOnly.length ? 'opt-in' : 'missed';
  // The CLI sets cross-reference hints aside unless `crossReferenceHints` is on; note catches it would not print.
  let cliHidden = false;
  if (optIn && seeded.length) {
    cliHidden = !matchingFindings(c, (await api.scan({ repoPath: seededDir, hideCrossReferenceHints: true })).issues).length;
  }
  const counted = c.recall !== false;
  const registry = prefixRegistry(api, c.catch.prefixes);
  return {
    id: c.id,
    area: c.area,
    defect: c.defect,
    counted,
    expect: c.expect,
    twinExpect: c.twinExpect,
    seeded,
    optInOnly,
    twin,
    outcome,
    cliHidden,
    check: checkStatus(registry),
    unregisteredPrefixes: registry.unregistered,
  };
}

export function isCaught(result) {
  return result.outcome === 'scored' || result.outcome === 'hint';
}

/** Ways a result disagrees with its committed expectations; empty when it matches. */
export function mismatches(result) {
  const out = [];
  if (result.expect === 'caught' && !isCaught(result)) out.push('expected caught, but the scanner missed it');
  if (result.expect === 'known-miss' && isCaught(result)) {
    out.push(`listed as a known miss, but now caught (${result.seeded.map((f) => f.id).join(', ')}): run with --update`);
  }
  if (result.twinExpect === 'clean' && result.twin.length) {
    out.push(`the clean twin is reported (${result.twin.map((f) => f.id).join(', ')})`);
  }
  if (result.twinExpect === 'known-false-alarm' && !result.twin.length) {
    out.push('the twin is listed as a known false alarm but is now clean: run with --update');
  }
  return out;
}

/**
 * Rewrites a case file's expectation from a result. Never marks a twin as a false
 * alarm (that is a hand-written, reviewed entry); only clears one that went away.
 * Returns `{ changes, refused }`: the changes made, one line each
 * (`expect: known-miss -> caught`), empty when the file is unchanged. A `caught ->
 * known-miss` flip is a regression: it is refused (the file is left alone and `refused`
 * says why) unless `acceptRegressions` is set.
 */
export function updateCaseFile(file, result, { acceptRegressions = false } = {}) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const changes = [];
  const expectNow = isCaught(result) ? 'caught' : 'known-miss';
  if (raw.expect === 'caught' && expectNow === 'known-miss' && !acceptRegressions) {
    return { changes, refused: 'expect: caught -> known-miss is a regression; pass --accept-regressions to record it' };
  }
  if (raw.expect !== expectNow) changes.push(`expect: ${raw.expect} -> ${expectNow}`);
  raw.expect = expectNow;
  if (raw.twinExpect === 'known-false-alarm' && !result.twin.length) {
    changes.push('twinExpect: known-false-alarm -> clean');
    delete raw.twinExpect;
    delete raw.twinNote;
  }
  if (changes.length) fs.writeFileSync(file, serializeCase(raw));
  return { changes, refused: null };
}

const KEY_ORDER = ['area', 'defect', 'source', 'catch', 'recall', 'expect', 'twinExpect', 'twinNote', 'files', 'twin'];

/** A case as committed: fixed key order, two-space indent, trailing newline. */
export function serializeCase(raw) {
  const ordered = {};
  for (const key of KEY_ORDER) if (raw[key] !== undefined) ordered[key] = raw[key];
  return JSON.stringify(ordered, null, 2) + '\n';
}

function pct(n, d) {
  return d ? `${((100 * n) / d).toFixed(0)}%` : '-';
}

function tallyOf(results) {
  const t = {
    cases: results.length,
    caught: 0,
    cliShown: 0,
    scored: 0,
    hint: 0,
    optIn: 0,
    missed: 0,
    missedCheckExists: 0,
    missedOptInCheck: 0,
    missedNoCheck: 0,
  };
  for (const r of results) {
    if (r.outcome === 'scored') t.scored++;
    else if (r.outcome === 'hint') t.hint++;
    else {
      t.missed++;
      if (r.outcome === 'opt-in') t.optIn++;
      if (r.check === 'default') t.missedCheckExists++;
      else if (r.check === 'opt-in') t.missedOptInCheck++;
      else t.missedNoCheck++;
    }
    if (isCaught(r) && !r.cliHidden) t.cliShown++;
  }
  t.caught = t.scored + t.hint;
  return t;
}

/**
 * Overall and per-area counts over the counted cases. A catch by an opt-in check only is a
 * miss, counted again in `optIn`. Cases with `recall: false` are left out (`uncounted`).
 */
export function summarize(results) {
  const counted = results.filter((r) => r.counted !== false);
  const areas = {};
  for (const area of AREAS) {
    const rows = counted.filter((r) => r.area === area);
    if (rows.length) areas[area] = tallyOf(rows);
  }
  return { overall: tallyOf(counted), areas, uncounted: results.length - counted.length };
}

export function renderMarkdown({ core, results: all }) {
  const { overall, areas, uncounted } = summarize(all);
  const results = all.filter((r) => r.counted !== false);
  const lines = [];
  lines.push('# Recall benchmark: seeded defects', '');
  lines.push(`> ${NOT_FIELD_RECALL}`, '');
  lines.push(`Core: ${core}. Default scan configuration; opt-in checks are tried separately and do not count.`, '');
  lines.push(
    `**Caught ${overall.caught} of ${overall.cases} (${pct(overall.caught, overall.cases)}); ` +
      `the CLI shows ${overall.cliShown} of ${overall.cases} (${pct(overall.cliShown, overall.cases)})**: ` +
      `${overall.scored} scored, ${overall.hint} as hints only. ` +
      `Missed: ${overall.missed} (${overall.missedCheckExists} where a default check exists but missed it, ` +
      `${overall.missedOptInCheck} that only an opt-in check covers, ${overall.missedNoCheck} with no such check yet); ` +
      `an opt-in check would catch ${overall.optIn} of them.` +
      (uncounted ? ` ${uncounted} case(s) test a check's own claim and are not counted.` : ''),
    '',
  );
  if (overall.caught > overall.cliShown) {
    lines.push(
      `${overall.caught - overall.cliShown} of the catches are cross-reference hints the CLI does not print unless ` +
        '`crossReferenceHints` is on (marked "CLI hides").',
      '',
    );
  }
  lines.push(
    '| Area | Cases | Caught | CLI shows | Scored | Hint | Missed | Missed, default check exists | Missed, opt-in check only | Missed, no check yet | Opt-in would catch |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  );
  for (const [area, t] of Object.entries(areas)) {
    lines.push(
      `| ${area} | ${t.cases} | ${t.caught} (${pct(t.caught, t.cases)}) | ${t.cliShown} (${pct(t.cliShown, t.cases)}) | ` +
        `${t.scored} | ${t.hint} | ${t.missed} | ${t.missedCheckExists} | ${t.missedOptInCheck} | ${t.missedNoCheck} | ${t.optIn} |`,
    );
  }
  lines.push('');
  const section = (title, rows, fmt) => {
    if (!rows.length) return;
    lines.push(`## ${title}`, '');
    for (const r of rows) lines.push(fmt(r));
    lines.push('');
  };
  section('Caught', results.filter(isCaught), (r) => `- \`${r.id}\` (${r.outcome}${r.cliHidden ? ', CLI hides' : ''}): ${r.seeded.map((f) => f.id).join(', ')}`);
  section('Caught only by an opt-in check (not counted)', results.filter((r) => r.outcome === 'opt-in'), (r) => `- \`${r.id}\`: ${r.optInOnly.map((f) => f.id).join(', ')}`);
  const missed = (check) => results.filter((r) => !isCaught(r) && (r.check ?? 'none') === check);
  section('Missed: a default check exists but missed it', missed('default'), (r) => `- \`${r.id}\`: ${r.defect}`);
  section('Missed: only an opt-in check covers it', missed('opt-in'), (r) => `- \`${r.id}\`: ${r.defect}`);
  section('Missed: no such check yet', missed('none'), (r) => `- \`${r.id}\`: ${r.defect}`);
  const guessed = [...new Set(all.flatMap((r) => r.unregisteredPrefixes ?? []))].sort();
  section('Catch prefixes that match no registry entry', guessed, (p) => {
    const ids = all.filter((r) => (r.unregisteredPrefixes ?? []).includes(p)).map((r) => `\`${r.id}\``);
    return `- \`${p}\`: ${ids.join(', ')}`;
  });
  section('Twins with a known false alarm', all.filter((r) => r.twinExpect === 'known-false-alarm'), (r) => `- \`${r.id}\`: ${r.twin.map((f) => f.id).join(', ') || 'now clean'}`);
  const bad = all.map((r) => [r, mismatches(r)]).filter(([, m]) => m.length);
  section('Expectation mismatches', bad, ([r, m]) => `- \`${r.id}\`: ${m.join('; ')}`);
  return lines.join('\n');
}
