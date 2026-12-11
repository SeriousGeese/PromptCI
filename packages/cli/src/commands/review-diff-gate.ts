/**
 * #397: the instruction-change gate's broken-references section for `review-diff`.
 *
 * Builds the gate's input from two checkouts and git: the paths the change deletes and
 * renames (`git diff --name-status -M`), the head tree's path list, the instruction files
 * on each side (changed ones as base and head, the rest as unchanged) and the manifests
 * (base text of the changed ones, head text of every one). Only the broken-references and
 * removed-commands findings are returned; the rest of the gate is for the PR review App.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { diffInstructionChanges, selectScanPaths, GATE_MAX_FILE_BYTES } from '@promptci/core';
import type { GateFile, InstructionChangeFinding } from '@promptci/core';

const MANIFEST_RE = /(?:^|\/)(?:package\.json|GNUmakefile|makefile|Makefile|justfile|Justfile|\.justfile)$/;
const CONTINUE_RULE_RE = /(?:^|\/)\.continue\/rules\/(?:[^/]+\/)*[^/]+\.(?:md|mdc)$/i;
/** Head manifests read past this many are dropped (a script still defined in one of them could then read as removed). */
const MAX_HEAD_MANIFESTS = 5_000;

function gitZ(args: string[], cwd: string): string[] {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    .split('\0')
    .filter((s) => s !== '');
}

/** A file's text, or why it was not read: a link (its target may sit outside the checkout), over the size cap, or unreadable. */
async function readCapped(root: string, rel: string): Promise<{ text: string } | { skipped: string }> {
  const abs = path.join(root, ...rel.split('/'));
  try {
    const stat = await fs.lstat(abs);
    if (stat.isSymbolicLink()) return { skipped: 'it is a symbolic link, which is not followed' };
    if (!stat.isFile()) return { skipped: 'it is not a regular file' };
    if (stat.size > GATE_MAX_FILE_BYTES) return { skipped: `it is over ${GATE_MAX_FILE_BYTES} bytes` };
    return { text: await fs.readFile(abs, 'utf8') };
  } catch (err) {
    return { skipped: `it could not be read (${err instanceof Error ? err.message.split('\n')[0] : String(err)})` };
  }
}

export type BrokenReferenceCheck = { findings: InstructionChangeFinding[] };

/**
 * A part of the check that could not run. Listed for a reviewer and, like a file the scans
 * cannot read, not a regression: only a check that could not run at all fails the run
 * (see `brokenReferencesFailed`).
 */
function gap(where: string, why: string): InstructionChangeFinding {
  return {
    id: `incomplete:broken-references:${where}`,
    kind: 'incomplete',
    severity: 'warning',
    blocking: false,
    title: 'Part of this change could not be checked for broken references',
    path: where,
    detail: `${where} was not read, so references in it to deleted or renamed files and removed scripts were not checked: ${why}.`,
  };
}

/** The finding for a broken-references check that could not run at all: blocking, so the run fails closed. */
export function brokenReferencesFailed(why: string): InstructionChangeFinding {
  return {
    id: 'incomplete:broken-references',
    kind: 'incomplete',
    severity: 'warning',
    blocking: true,
    title: 'References to deleted or renamed files could not be checked',
    path: '',
    detail: `The broken-references check did not run (${why}), so this change was not checked for references it breaks.`,
  };
}

/**
 * The broken-references findings between `baseCommit` (checked out at `baseRoot`) and the
 * head: `headCommit` checked out at `headRoot`, or the working tree at `headRoot` when
 * `headCommit` is undefined.
 */
export async function checkBrokenReferences(
  repoRoot: string,
  baseCommit: string,
  headCommit: string | undefined,
  baseRoot: string,
  headRoot: string,
): Promise<BrokenReferenceCheck> {
  const status = gitZ(['diff', '--name-status', '-M', '-z', baseCommit, ...(headCommit ? [headCommit] : []), '--'], repoRoot);
  const deleted: string[] = [];
  const renamed: Array<{ from: string; to: string }> = [];
  const changed = new Set<string>();
  for (let i = 0; i < status.length; ) {
    const code = status[i]!;
    if (code.startsWith('R') || code.startsWith('C')) {
      const from = status[i + 1]!;
      const to = status[i + 2]!;
      if (code.startsWith('R')) {
        renamed.push({ from, to });
        changed.add(from);
      }
      changed.add(to);
      i += 3;
    } else {
      const p = status[i + 1]!;
      if (code === 'D') deleted.push(p);
      changed.add(p);
      i += 2;
    }
  }
  const deletedSet = new Set(deleted);
  const gaps: InstructionChangeFinding[] = [];
  const basePaths = gitZ(['ls-tree', '-r', '-z', '--name-only', '--full-tree', baseCommit], repoRoot);
  const headPaths = headCommit
    ? gitZ(['ls-tree', '-r', '-z', '--name-only', '--full-tree', headCommit], repoRoot)
    : gitZ(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], repoRoot).filter((p) => !deletedSet.has(p));
  const headSet = new Set(headPaths);
  const baseSet = new Set(basePaths);

  const all = [...new Set([...basePaths, ...headPaths])];
  const classes = selectScanPaths(all);
  const isMarkdown = (p: string) => /\.(?:md|mdc|markdown)$/i.test(p);
  const prose = new Set([
    ...classes.instructionFiles,
    ...classes.skillFiles.filter(isMarkdown),
    ...classes.aiConfigFiles.filter(isMarkdown),
    ...all.filter((p) => CONTINUE_RULE_RE.test(p)),
  ]);

  const base: GateFile[] = [];
  const head: GateFile[] = [];
  const unchanged: GateFile[] = [];
  for (const p of [...prose].sort()) {
    const b = baseSet.has(p) ? await readCapped(baseRoot, p) : undefined;
    const h = headSet.has(p) ? await readCapped(headRoot, p) : undefined;
    // Only the head side carries references; a base file that was not read just counts as changed.
    if (h && 'skipped' in h) gaps.push(gap(p, h.skipped));
    const bt = b && 'text' in b ? b.text : undefined;
    const ht = h && 'text' in h ? h.text : undefined;
    if (bt !== undefined && ht !== undefined && bt === ht) unchanged.push({ path: p, content: ht });
    else {
      if (bt !== undefined) base.push({ path: p, content: bt });
      if (ht !== undefined) head.push({ path: p, content: ht });
    }
  }
  const manifests = { base: [] as GateFile[], head: [] as GateFile[] };
  const headManifests = headPaths.filter((x) => MANIFEST_RE.test(x) && !/(?:^|\/)node_modules\//.test(x)).sort();
  if (headManifests.length > MAX_HEAD_MANIFESTS) {
    gaps.push(gap(headManifests[MAX_HEAD_MANIFESTS]!, `only the first ${MAX_HEAD_MANIFESTS} manifests are read, so a script defined past them could read as removed`));
  }
  for (const p of headManifests.slice(0, MAX_HEAD_MANIFESTS)) {
    const h = await readCapped(headRoot, p);
    if ('text' in h) manifests.head.push({ path: p, content: h.text });
    else if (changed.has(p)) gaps.push(gap(p, h.skipped));
  }
  for (const p of [...changed].filter((x) => MANIFEST_RE.test(x) && baseSet.has(x)).sort()) {
    const b = await readCapped(baseRoot, p);
    if ('text' in b) manifests.base.push({ path: p, content: b.text });
    else gaps.push(gap(p, b.skipped));
  }

  const report = diffInstructionChanges({ base, head, unchanged, deleted, renamed, headPaths, manifests });
  return {
    findings: [
      ...report.findings.filter((f) => f.kind === 'broken-reference' || f.kind === 'removed-command'),
      // The gate's own gaps in this section (a manifest that is not valid JSON, a cap): listed, not a regression.
      ...report.findings
        .filter((f) => f.kind === 'incomplete' && /broken references|removed scripts|deleted or renamed|scripts were removed/.test(f.detail))
        .map((f) => ({ ...f, blocking: false })),
      ...gaps,
    ],
  };
}
