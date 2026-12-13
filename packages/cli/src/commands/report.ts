import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { resolveReadableWithinRoot } from '@promptci/core';
import { checkDirectory, errorDetail, isMissingPathError } from '../lib/directory.js';

/**
 * `promptci report <finding-id>`: turn a finding the user believes is wrong
 * into a prefilled GitHub issue on SeriousGeese/PromptCI.
 *
 * Telemetry-free by construction: the command reads the last scan's
 * report.json (it does not rescan), builds a URL, prints it and, with
 * `--open`, hands it to the OS browser opener. It makes no network request;
 * nothing leaves the machine unless the user submits the form, which they can
 * edit first. The URL carries the finding's id, category, title, severity,
 * repo-relative location, the quoted instruction line and the CLI version —
 * never the report's absolute `repoPath`.
 */

export const ISSUE_REPO_URL = 'https://github.com/SeriousGeese/PromptCI';
/** The false-positive issue form whose fields the URL prefills (by field id). */
export const ISSUE_TEMPLATE = '01-false-positive.yml';
export const DEFAULT_REPORT_PATH = path.join('.promptci', 'report.json');
/**
 * Upper bound for the whole encoded URL. GitHub accepts about 8 KB, but the
 * Windows shell opener and some browsers cut a URL at 2,083 characters, so
 * `--open` would silently lose fields past that.
 */
export const MAX_URL_LENGTH = 2000;

const FIELD_CAPS = { title: 200, line: 500, id: 120, short: 40 } as const;
const TRUNCATED = ' …[truncated]';

/** The finding fields the command reads from report.json, validated. */
export type ReportedFinding = {
  id: string;
  category: string;
  severity: string;
  title: string;
  location?: { filePath: string; startLine?: number; endLine?: number };
  evidence?: string;
};

export type ReportIssueInput = {
  finding: ReportedFinding;
  /** The instruction line the finding points at, or its first evidence line. */
  quotedLine?: string;
  /** The running CLI's version; `check-versions` keeps the bundled core equal to it. */
  version: string;
};

export type ReportOptions = {
  findingId: string;
  scanPath?: string;
  /** report.json to read, relative to scanPath (default: .promptci/report.json). */
  report?: string;
  open?: boolean;
  version: string;
  /** Test seam: replaces the OS browser opener. */
  opener?: (url: string) => Promise<void>;
  /** Test seam: where the URL and notes are written (default: process.stdout / process.stderr). */
  out?: (text: string) => void;
  err?: (text: string) => void;
};

export type ReportResult = { url: string; finding: ReportedFinding; matches: number };

/** Truncate to at most `max` code points (never splitting a surrogate pair), marking the cut. */
export function capText(text: string, max: number): string {
  const points = Array.from(text);
  if (points.length <= max) return text;
  const keep = Math.max(0, max - Array.from(TRUNCATED).length);
  return points.slice(0, keep).join('') + TRUNCATED;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Validate one raw report.json issue into the fields this command uses; null when it is malformed. */
export function toReportedFinding(raw: unknown): ReportedFinding | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  const category = str(r.category);
  const severity = str(r.severity);
  const title = str(r.title);
  if (!id || !category || !severity || !title) return null;
  const finding: ReportedFinding = { id, category, severity, title };
  const loc = Array.isArray(r.locations) ? (r.locations[0] as Record<string, unknown> | undefined) : undefined;
  const filePath = loc && typeof loc === 'object' ? str(loc.filePath) : undefined;
  if (filePath) {
    const startLine = positiveInt(loc?.startLine);
    const endLine = positiveInt(loc?.endLine);
    finding.location = { filePath };
    if (startLine) {
      finding.location.startLine = startLine;
      if (endLine && endLine > startLine) finding.location.endLine = endLine;
    }
  }
  const evidence = Array.isArray(r.evidence) ? str(r.evidence[0]) : undefined;
  if (evidence) finding.evidence = evidence;
  return finding;
}

/** True for a location path that is absolute or climbs out of the scan root. */
function leavesRoot(filePath: string): boolean {
  return path.isAbsolute(filePath) || path.win32.isAbsolute(filePath) || /(^|[\\/])\.\.([\\/]|$)/.test(filePath);
}

function formatLocation(loc: ReportedFinding['location']): string {
  if (!loc) return '(no location)';
  // report.json keeps an absolute path for a location outside the scanned
  // directory; it can name the user's home directory, so it never goes out.
  if (leavesRoot(loc.filePath)) return '(outside the scanned directory)';
  return loc.startLine ? `${loc.filePath}:${loc.startLine}` : loc.filePath;
}

/**
 * A token-shaped run (24+ characters of key alphabet, mixing letters and
 * digits) is masked to its first 4 characters. A line quoted from disk is
 * unredacted, unlike the evidence the secret detector writes, and a wrongly
 * flagged line can still sit next to a real credential.
 */
export function maskTokens(line: string): string {
  return line.replace(/[A-Za-z0-9_\-+/=]{24,}/g, (run) =>
    /[A-Za-z]/.test(run) && /[0-9]/.test(run) ? `${run.slice(0, 4)}…[masked]` : run,
  );
}

function buildUrl(input: ReportIssueInput, quoted: string | undefined, titleCap: number, idCap: number): string {
  const { finding } = input;
  const id = capText(finding.id, idCap);
  const version = capText(input.version, FIELD_CAPS.short);
  const findingText = [
    `id: ${id}`,
    `check (category): ${capText(finding.category, FIELD_CAPS.short)}`,
    `severity: ${capText(finding.severity, FIELD_CAPS.short)}`,
    `title: ${capText(finding.title, titleCap)}`,
    `location: ${formatLocation(finding.location)}`,
  ].join('\n');
  const params = new URLSearchParams();
  params.set('template', ISSUE_TEMPLATE);
  params.set('title', `[FP] ${id}: ${capText(finding.title, titleCap)}`);
  params.set('issue-id', id);
  // The form's `category` dropdown does not take a URL prefill (verified on
  // github.com), so the category travels in the `finding` text instead.
  params.set('finding', findingText);
  if (quoted) params.set('source', quoted);
  params.set('version', version);
  // URLSearchParams encodes a space as '+', which GitHub's form prefill reads
  // as a literal plus; percent-encode it instead.
  return `${ISSUE_REPO_URL}/issues/new?${params.toString().replace(/\+/g, '%20')}`;
}

/**
 * The prefilled new-issue URL for one finding. Fields are capped and the whole
 * URL is kept under MAX_URL_LENGTH by shortening the raw text before encoding,
 * so a cut never lands inside a %XX escape or a surrogate pair.
 */
export function buildReportIssueUrl(input: ReportIssueInput): string {
  let lineCap: number = FIELD_CAPS.line;
  let titleCap: number = FIELD_CAPS.title;
  let idCap: number = FIELD_CAPS.id;
  for (;;) {
    const quoted = input.quotedLine && lineCap > 0 ? capText(input.quotedLine, lineCap) : undefined;
    const url = buildUrl(input, quoted, titleCap, idCap);
    if (url.length <= MAX_URL_LENGTH) return url;
    if (lineCap > 0) lineCap = lineCap > 40 ? Math.floor(lineCap / 2) : 0;
    else if (titleCap > 20) titleCap = Math.floor(titleCap / 2);
    else if (idCap > 20) idCap = Math.floor(idCap / 2);
    // Every field is now capped short as text (at most a few hundred encoded
    // characters even in 4-byte UTF-8), so this is unreachable in practice.
    else return url;
  }
}

/** Lines of a located range searched for the evidence text. */
const MAX_RANGE_LINES = 200;

/**
 * The instruction line a finding points at, read from the scan root. When the
 * location is a range (a whole section) and the finding's first evidence line
 * occurs verbatim on one of its lines, that line is quoted, since the range's
 * first line is usually just the heading; otherwise the start line is. A
 * location that leaves the root (`..`, absolute, or a symlink out) is never
 * read; the caller falls back to the finding's first evidence line. A read
 * failure other than a missing file is passed to `warn` before that fallback.
 */
export async function readQuotedLine(
  scanRoot: string,
  finding: ReportedFinding,
  warn: (text: string) => void = () => {},
): Promise<string | undefined> {
  const loc = finding.location;
  // A security finding's evidence is already redacted by its detector; the
  // raw line would carry the secret itself.
  if (finding.category === 'security') return undefined;
  if (!loc?.startLine || leavesRoot(loc.filePath)) return undefined;
  const target = resolveReadableWithinRoot(scanRoot, path.resolve(scanRoot, loc.filePath));
  if (target === null) return undefined;
  try {
    const content = await fs.readFile(target, 'utf-8');
    const lines = content.split(/\r?\n/);
    const evidence = finding.evidence?.trim();
    if (loc.endLine && evidence) {
      const last = Math.min(loc.endLine, loc.startLine + MAX_RANGE_LINES - 1);
      for (let n = loc.startLine; n <= last; n++) {
        if (lines[n - 1]?.includes(evidence)) return maskTokens(lines[n - 1].trim());
      }
    }
    const line = lines[loc.startLine - 1]?.trim();
    return line ? maskTokens(line) : undefined;
  } catch (e) {
    if (!isMissingPathError(e)) {
      warn(`Note: could not read ${loc.filePath} (${errorDetail(e)}); quoting the finding's evidence instead.\n`);
    }
    return undefined;
  }
}

async function readReportIssues(reportPath: string): Promise<{ issues: unknown[]; suppressed: unknown[]; hidden: unknown[] }> {
  let raw: string;
  try {
    raw = await fs.readFile(reportPath, 'utf-8');
  } catch (err) {
    if (isMissingPathError(err)) {
      throw new Error(`report file not found: "${reportPath}". Run "promptci scan" first, or pass --report <file>.`, {
        cause: err,
      });
    }
    throw new Error(`cannot read report file "${reportPath}": ${errorDetail(err)}`, { cause: err });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `report file "${reportPath}" is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  const obj = (parsed ?? {}) as { issues?: unknown; suppressedIssues?: unknown; hiddenHints?: unknown };
  if (!Array.isArray(obj.issues)) throw new Error(`report file "${reportPath}" has no "issues" array.`);
  return {
    issues: obj.issues,
    suppressed: Array.isArray(obj.suppressedIssues) ? obj.suppressedIssues : [],
    hidden: Array.isArray(obj.hiddenHints) ? obj.hiddenHints : [],
  };
}

/**
 * Open `url` in the default browser without a shell, so `&` and `%` in the
 * query reach the browser intact. Resolves once the opener has started; a
 * missing opener rejects and the caller keeps the printed URL.
 */
export function openInBrowser(url: string): Promise<void> {
  const [cmd, args] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

export async function runReport(options: ReportOptions): Promise<ReportResult> {
  const out = options.out ?? ((text: string) => process.stdout.write(text));
  const err = options.err ?? ((text: string) => process.stderr.write(text));
  const scanRoot = path.resolve(options.scanPath ?? process.cwd());
  const dirError = await checkDirectory(scanRoot);
  if (dirError !== null) throw new Error(dirError);

  const reportPath = path.resolve(scanRoot, options.report ?? DEFAULT_REPORT_PATH);
  const { issues, suppressed, hidden } = await readReportIssues(reportPath);

  // Several findings can share an id (one duplicate reported per heading and
  // per body); the first is the one reported. Suppressed findings count too:
  // a suppression can itself be the symptom of a wrong finding. So do the
  // cross-reference hints a scan set aside (`hiddenHints`).
  const matching = [...issues, ...suppressed, ...hidden]
    .map(toReportedFinding)
    .filter((f): f is ReportedFinding => f !== null && f.id === options.findingId);
  const finding = matching[0];
  if (!finding) {
    throw new Error(
      `no finding with id "${options.findingId}" in "${reportPath}". ` +
        'Ids are the `id` fields in that file; run "promptci scan" again if the report is stale.',
    );
  }
  if (matching.length > 1) {
    err(`Note: ${matching.length} findings share id "${finding.id}"; reporting the first ("${finding.title}").\n`);
  }

  const quotedLine = (await readQuotedLine(scanRoot, finding, err)) ?? finding.evidence;
  const url = buildReportIssueUrl({ finding, quotedLine, version: options.version });

  out(
    `Prefilled issue for ${finding.id} (nothing has been sent; review and edit the form before submitting):\n\n${url}\n`,
  );
  if (options.open) {
    try {
      await (options.opener ?? openInBrowser)(url);
    } catch (e) {
      err(`Could not open a browser (${errorDetail(e)}); open the URL above instead.\n`);
    }
  }
  return { url, finding, matches: matching.length };
}
