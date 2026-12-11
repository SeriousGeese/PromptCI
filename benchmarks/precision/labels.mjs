// Label-file validation and the labelling brief for the precision benchmark.
// Pure: callers pass parsed corpus documents and scan reports.
import { checkOf } from './lib.mjs';

const BUCKETS = new Set(['right', 'wrong', 'off_topic', 'unclear']);
const FITS = new Set(['ok', 'too_high', 'too_low']);
const ID = /^[a-z][a-z0-9-]*[a-z0-9](?:-[0-9a-f]{12}|:\S+)?$/;
const REPO_KEYS = new Set(['name', 'set', 'url', 'commit', 'labels']);
const LABEL_KEYS = new Set(['id', 'bucket', 'severityFit', 'reason', 'evidence']);
export const MAX_REASON = 200;
// A repository-relative path, optionally `:line` or `:start-end`, optionally
// followed by a space and a short note: `AGENTS.md:12 (the import)`. Or the
// git command that showed it, starting `git `.
const EVIDENCE = /^(?![/\\])[^\s:]+(?::\d+(?:-\d+)?)?(?: \S.*)?$/;

function isEvidence(e) {
  if (typeof e !== 'string') return false;
  // The git command that showed it: `git ls-files -s CLAUDE.md (120000)`.
  if (/^git \S/.test(e)) return true;
  if (!EVIDENCE.test(e)) return false;
  const path = e.split(' ')[0];
  // A bare word ("see") is not a path; `Makefile` is cited as `Makefile:3`.
  return /[./:]/.test(path) && !path.split(/[/\\:]/).includes('..');
}

/**
 * Validates one corpus document. Returns a list of problems (empty when valid).
 * `role` is the set's role from sets.json; `file` names the document in messages.
 *
 * - schema: known keys only, a 40-hex commit, an https GitHub URL, a name matching the file;
 * - every label: a finding-shaped id, a known bucket and severity fit;
 * - train labels: a reason of one short sentence, and evidence for right and wrong;
 * - holdout labels: no reason or evidence (those stay with the labeller).
 */
export function validateDocument(doc, { role, file, name }) {
  const errs = [];
  const at = (msg) => errs.push(`${file}: ${msg}`);
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return [`${file}: not a JSON object`];
  for (const k of Object.keys(doc)) if (!REPO_KEYS.has(k)) at(`unknown key "${k}"`);
  if (name !== undefined && doc.name !== name) at(`"name" is ${JSON.stringify(doc.name)}, expected "${name}" (the file name)`);
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(doc.url ?? '')) at(`"url" must be https://github.com/<owner>/<repo>`);
  if (!/^[0-9a-f]{40}$/.test(doc.commit ?? '')) at(`"commit" must be a full 40-character sha`);
  if (!Array.isArray(doc.labels)) {
    at(`"labels" must be an array`);
    return errs;
  }
  doc.labels.forEach((l, i) => {
    const where = `label ${i}${l && typeof l.id === 'string' ? ` (${l.id})` : ''}`;
    if (typeof l !== 'object' || l === null) return at(`${where}: not an object`);
    for (const k of Object.keys(l)) if (!LABEL_KEYS.has(k)) at(`${where}: unknown key "${k}"`);
    if (!ID.test(l.id ?? '')) at(`${where}: "id" is not a finding id`);
    if (!BUCKETS.has(l.bucket)) at(`${where}: "bucket" must be one of ${[...BUCKETS].join(', ')}`);
    if (l.severityFit === undefined) at(`${where}: "severityFit" is missing`);
    else if (!FITS.has(l.severityFit)) at(`${where}: "severityFit" must be one of ${[...FITS].join(', ')}`);
    if (role === 'holdout') {
      if (l.reason !== undefined || l.evidence !== undefined) at(`${where}: holdout labels carry no reason or evidence`);
      return;
    }
    if (typeof l.reason !== 'string' || !l.reason.trim()) at(`${where}: "reason" is missing`);
    else if (l.reason.length > MAX_REASON) at(`${where}: "reason" is ${l.reason.length} characters (at most ${MAX_REASON}): keep one short sentence`);
    if (l.evidence !== undefined && !(Array.isArray(l.evidence) && l.evidence.every(isEvidence))) {
      at(`${where}: "evidence" must be a list of repository-relative "path:line" strings (a short note may follow a space)`);
    } else if ((l.bucket === 'right' || l.bucket === 'wrong') && !(l.evidence?.length > 0)) {
      at(`${where}: a ${l.bucket} label needs evidence`);
    }
  });
  return errs;
}

/**
 * Checks a document against a scan of its pinned commit: every finding must have
 * a label (an id that repeats needs one label per occurrence). Labels with no
 * finding are stale, which is allowed (an older build reported them) and listed.
 */
export function compareWithScan(doc, issues) {
  const want = new Map();
  for (const i of issues) want.set(i.id, (want.get(i.id) ?? 0) + 1);
  const have = new Map();
  for (const l of doc.labels) have.set(l.id, (have.get(l.id) ?? 0) + 1);
  const missing = [];
  const stale = [];
  for (const [id, n] of want) for (let k = have.get(id) ?? 0; k < n; k++) missing.push(id);
  for (const [id, n] of have) for (let k = want.get(id) ?? 0; k < n; k++) stale.push(id);
  return { missing, stale };
}

/**
 * Repository text (titles, paths) made safe for one Markdown table cell: one
 * line, pipes escaped, no backticks to open a code span.
 */
function cell(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().replace(/`/g, "'").replace(/\|/g, '\\|');
}

function rel(p, root) {
  const norm = (s) => s.replace(/\\/g, '/');
  const r = norm(root).replace(/\/+$/, '');
  const f = norm(p);
  return f.toLowerCase().startsWith(r.toLowerCase() + '/') ? f.slice(r.length + 1) : f;
}

/**
 * The labelling brief for one repository: what to label, how, and where to write
 * it. `issues` are the findings still to label (all of them for a new repository).
 */
export function renderBrief({ repo, role, cloneDir, corpusFile, coreVersion, issues, validateCommand }) {
  const lines = [];
  lines.push(`# Labelling brief: ${repo.set}/${repo.name}`, '');
  lines.push(
    'PromptCI is a deterministic linter for AI coding-agent instruction files (AGENTS.md, CLAUDE.md,',
    'GEMINI.md, Copilot and Cursor rules, skills, MCP and hook config). You are checking whether its',
    'findings are correct on a repository it was not tuned on. You label findings: change nothing',
    'except the `labels` array of the corpus file named below.',
    '',
    '## Inputs',
    '',
    `- Repository: ${repo.url} at \`${repo.commit}\`, checked out read-only at \`${cloneDir.replace(/\\/g, '/')}\`.`,
    '  Never edit, commit, check out, or run its code or tests. Check that a file exists with',
    '  `git -C <checkout> ls-files <path>` (paths are case-sensitive; Windows is not).',
    `- Findings: ${issues.length}, from @promptci/core ${coreVersion}, listed below.`,
    '',
    '## Buckets',
    '',
    '- `right`: the claim is true and it matters to an AI agent working here: it is about text or',
    '  config an agent loads or follows (instruction files, skills, agent, MCP or hook config, or',
    '  commands those files tell the agent to run).',
    '- `wrong`: the claim is false or misread: the "missing" file exists (perhaps at the path the',
    '  text clearly means); the reference is a placeholder, example, glob, URL, model id, argument or',
    '  a file produced at run time; the "duplicate" or "conflict" is not one when you read both',
    '  places; "outdated" text is historical and correct.',
    '- `off_topic`: true, but not about agent instructions or config (CI hygiene, generic repository',
    '  hygiene, a human-facing document no agent loads by default, unless the finding is about it',
    '  being loaded).',
    '- `unclear`: you cannot decide after reading the cited text. Say what would decide it.',
    '',
    'Minor but true is `right` with `severityFit: "too_high"`; plausible is not right until checked.',
    'For aggregate findings (missing practices, negative-instruction ratio, total context size) judge',
    'whether the specific claim holds and whether the text it cites is real instruction text.',
    '',
    '## Each label',
    '',
    '- `id`: the finding id, once per occurrence. An id listed twice below needs two labels; labels',
    '  with the same id are matched to findings in file order, so append new ones after existing ones.',
    '- `bucket`: as above.',
    '- `severityFit`: `ok`, `too_high` or `too_low` (high: an agent will likely go wrong; warning: may',
    '  mislead; info: nice to know).',
  );
  if (role === 'holdout') {
    lines.push(
      '- No `reason` or `evidence` in the committed file: this is a holdout set. Keep your notes',
      '  outside the PromptCI repository.',
    );
  } else {
    lines.push(
      `- \`reason\`: one short, concrete sentence (at most ${MAX_REASON} characters). Do not paste the`,
      "  repository's text: cite it.",
      '- `evidence`: `path:line` locations you checked, at least one for every `right` and `wrong`.',
    );
  }
  lines.push(
    '',
    '## Output',
    '',
    `Add the labels to \`${corpusFile.replace(/\\/g, '/')}\` (its \`labels\` array), then run:`,
    '',
    '```sh',
    validateCommand,
    '```',
    '',
    'It must report no problems and no unlabelled findings.',
    '',
    '## Findings',
    '',
    '| # | Id | Severity | Scored | Title | Where |',
    '|---|---|---|---|---|---|',
  );
  issues.forEach((i, n) => {
    const where = (i.locations?.length
      ? i.locations.slice(0, 3).map((l) => `${rel(l.filePath, cloneDir)}:${l.startLine ?? 1}`)
      : (i.filePaths ?? []).slice(0, 3).map((f) => rel(f, cloneDir))
    ).join(', ');
    const scored = (i.tags ?? []).includes('unscored') ? 'no' : 'yes';
    lines.push(`| ${n + 1} | \`${cell(i.id).replace(/`/g, "'")}\` | ${cell(i.severity)} | ${scored} | ${cell(i.title)} | ${cell(where)} |`);
  });
  lines.push('', `Checks in this list: ${[...new Set(issues.map((i) => checkOf(i.id)))].sort().join(', ') || 'none'}.`);
  return lines.join('\n') + '\n';
}
