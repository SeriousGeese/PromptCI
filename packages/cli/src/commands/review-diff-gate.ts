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

async function readCapped(root: string, rel: string): Promise<string | undefined> {
  const abs = path.join(root, ...rel.split('/'));
  try {
    const stat = await fs.lstat(abs);
    // A link is not followed: its target may sit outside the checkout.
    if (!stat.isFile() || stat.size > GATE_MAX_FILE_BYTES) return undefined;
    return await fs.readFile(abs, 'utf8');
  } catch {
    return undefined;
  }
}

export type BrokenReferenceCheck = { findings: InstructionChangeFinding[] };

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
  const basePaths = gitZ(['ls-tree', '-r', '-z', '--name-only', '--full-tree', baseCommit], repoRoot);
  const headPaths = headCommit
    ? gitZ(['ls-tree', '-r', '-z', '--name-only', '--full-tree', headCommit], repoRoot)
    : gitZ(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], repoRoot).filter((p) => !deleted.includes(p));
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
    if (b !== undefined && h !== undefined && b === h) unchanged.push({ path: p, content: h });
    else {
      if (b !== undefined) base.push({ path: p, content: b });
      if (h !== undefined) head.push({ path: p, content: h });
    }
  }
  const manifests = { base: [] as GateFile[], head: [] as GateFile[] };
  for (const p of headPaths.filter((x) => MANIFEST_RE.test(x) && !/(?:^|\/)node_modules\//.test(x)).sort().slice(0, MAX_HEAD_MANIFESTS)) {
    const h = await readCapped(headRoot, p);
    if (h !== undefined) manifests.head.push({ path: p, content: h });
  }
  for (const p of [...changed].filter((x) => MANIFEST_RE.test(x) && baseSet.has(x)).sort()) {
    const b = await readCapped(baseRoot, p);
    if (b !== undefined) manifests.base.push({ path: p, content: b });
  }

  const report = diffInstructionChanges({ base, head, unchanged, deleted, renamed, headPaths, manifests });
  return {
    findings: report.findings.filter(
      (f) => f.kind === 'broken-reference' || f.kind === 'removed-command' || (f.kind === 'incomplete' && /broken references|removed scripts|deleted or renamed|scripts were removed/.test(f.detail)),
    ),
  };
}
