/**
 * The directive inventory of a directory on disk, and the check that a set of proposed file
 * changes keeps every directive (#623). `promptci diff` reads two trees with the first;
 * `promptci fix` and `promptci context optimize --write` run the second on their own output before
 * they write it.
 */

import * as path from 'node:path';
import type { InstructionFile, ScanInput } from './types.js';
import type { FileChange } from './fix-engine.js';
import { buildRepoContext } from './repo-context.js';
import { MAX_FILE_SIZE, deriveFileType, isBinaryText, parseSections, withContent } from './scanner.js';
import { selectScanPaths } from './discovery.js';
import { fileIdPath } from './finding-id.js';
import type { Directive } from './directives.js';
import { buildDirectiveInventory, diffDirectiveInventories } from './directive-inventory.js';
import type { DirectiveChange, DirectiveDiff, DirectiveDiffOptions, DirectiveInventory, InventoryDirective } from './directive-inventory.js';

/** Files an instruction file may point at for more rules: the pointer extensions of the inventory. */
const DOCUMENT = /\.(?:md|mdc|markdown|txt)$/i;

type Source = Pick<ScanInput, 'repoPath' | 'projectType' | 'include' | 'exclude'>;

/**
 * Whether `rel`, a changed file's path relative to the scan root, is outside that root. Such a
 * file's new text is no part of the comparison, unless the inventory already holds the file.
 *
 * `paths` is the platform's path module; a test passes `path.win32` to ask about Windows paths.
 */
export function isOutsideRoot(rel: string, paths: Pick<typeof path, 'isAbsolute'> = path): boolean {
  // On Windows a file on another drive or on a network share has no path relative to the root:
  // `path.relative` gives its whole path back, which starts with no `..`.
  return rel.startsWith('..') || paths.isAbsolute(rel);
}

/** The directive inventory of the directory `input.repoPath`, read with the scan's own discovery. */
export async function readDirectiveInventory(input: Source): Promise<DirectiveInventory> {
  return (await inventories(input, undefined)).before;
}

/**
 * Compare the directory as it is with the directory as `changes` would leave it. Nothing is
 * written: the changed text is laid over the files read from disk.
 */
export async function diffDirectivesForChanges(input: Source, changes: readonly FileChange[], options: DirectiveDiffOptions = {}): Promise<DirectiveDiff> {
  const { before, after } = await inventories(input, changes);
  return diffDirectiveInventories(before, after!, options);
}

/** What {@link checkDirectivesKept} found. A caller that writes the changes should refuse when `lost` or `incomplete` is not empty. */
export interface DirectiveCheck {
  /** Directives an agent can reach now and could reach by no text that reads like them after. */
  lost: DirectiveChange[];
  /** Directives that stay reachable, but leave the files loaded on every turn. */
  moved: DirectiveChange[];
  /** Why the comparison is not whole, when it is not: nothing is then known to be kept. */
  incomplete: string[];
}

/**
 * Whether `changes` keep every directive: the ones they would lose, the ones they would move out
 * of the always-loaded files, and whether the comparison could be completed.
 *
 * A command that the changes replace where it stands is not counted as lost: the same file and
 * heading hold as many commands as before, and the one in its position is new. That is a
 * correction a fix makes on purpose (`pip install -r requirements.txt` to `poetry install`), not a
 * rule that left the agent's reach. `promptci diff` does report it as lost, because there the edit
 * is not known to be a correction.
 */
export async function checkDirectivesKept(input: Source, changes: readonly FileChange[], options: DirectiveDiffOptions = {}): Promise<DirectiveCheck> {
  // A change to no file that can hold a directive (`.gitignore`, a manifest) loses none.
  const root = path.resolve(input.repoPath);
  const rels = changes.map((c) => path.relative(root, path.resolve(c.filePath)).replace(/\\/g, '/'));
  const picked = selectScanPaths(rels);
  const scanned = new Set([...picked.instructionFiles, ...picked.skillFiles, ...picked.aiConfigFiles]);
  if (!rels.some((rel) => scanned.has(rel) || DOCUMENT.test(rel))) return { lost: [], moved: [], incomplete: [] };
  const { before, after } = await inventories(input, changes);
  const diff = diffDirectiveInventories(before, after!, options);
  const added = new Set((diff.added ?? []).map((a) => `${a.file}\n${a.line}`));
  const commandsAt = (inventory: DirectiveInventory, file: string, heading: string | null): InventoryDirective[] =>
    inventory.directives.filter((d) => d.kind === 'command' && d.file === file && d.heading === heading);
  const lost = diff.directives.filter((d) => {
    if (d.status !== 'lost') return false;
    if (d.before.kind !== 'command') return true;
    const was = commandsAt(before, d.before.file, d.before.heading);
    const now = commandsAt(after!, d.before.file, d.before.heading);
    const replacement = now[was.findIndex((c) => c.line === d.before.line)];
    return !(was.length === now.length && replacement !== undefined && added.has(`${replacement.file}\n${replacement.line}`));
  });
  const moved = diff.directives.filter((d) => d.status !== 'lost' && d.changes.includes('moved'));
  return { lost, moved, incomplete: diff.incomplete };
}


/** How many of the files that could not be read a note names. */
const MAX_UNREADABLE_SHOWN = 5;

/** A path is repository text: on one line, and no longer than a path needs to be. */
function pathShown(file: string): string {
  // eslint-disable-next-line no-control-regex
  return file.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').slice(0, 200);
}

function unreadableNote(files: readonly string[]): string {
  const one = files.length === 1;
  return (
    `${files.length} instruction file${one ? '' : 's'} could not be read (permission denied), so ${one ? 'its' : 'their'} rules are not in the comparison: ` +
    files.slice(0, MAX_UNREADABLE_SHOWN).map(pathShown).join(', ') +
    (files.length > MAX_UNREADABLE_SHOWN ? ` and ${files.length - MAX_UNREADABLE_SHOWN} more` : '')
  );
}

async function inventories(
  input: Source,
  changes: readonly FileChange[] | undefined,
): Promise<{ before: DirectiveInventory; after?: DirectiveInventory }> {
  // History is for the dead-reference checks; an inventory reads only the files' text.
  const context = await buildRepoContext({ ...input, gitHistory: false });
  const root = context.repoRoot;
  const scanned = [...context.files, ...context.onDemandFiles];
  const aliases = context.aliasFiles ?? [];
  const external = [...(context.loadExtras?.external ?? [])];
  const listed = context.loadExtras?.listed;
  // Files that are there and that the system would not let the scan read. Their rules are in
  // neither inventory, so a comparison cannot tell such a file from one with no rules (#624).
  const refused = new Set(context.unreadableFiles ?? []);
  const fromDisk = (rel: string): string | undefined => {
    // Through the scan's tree: inside the root only, and a link reads as the file it links to.
    const read = context.tree?.readText(rel, { maxBytes: MAX_FILE_SIZE });
    // A document an instruction file points to. Only a refusal by the system counts: a link that
    // loops is unreadable too, and it holds no rules to miss.
    if (read?.state === 'unreadable' && !refused.has(rel)) {
      const reason = context.tree?.unreadable.get(rel);
      if (reason === 'EACCES' || reason === 'EPERM') refused.add(rel);
    }
    return read?.state === 'found' && !isBinaryText(read.content) ? read.content : undefined;
  };
  // Most files are the same before and after an edit: each is parsed once.
  const cache = new Map<string, Directive[]>();
  const before = buildDirectiveInventory({ files: scanned, aliases, extras: { external, ...(listed ? { listed } : {}) }, read: fromDisk, cache });
  if (!changes) {
    // Only for a directory read as it is. With `changes`, both sides lack the same files, so the
    // comparison of the two is as whole as it was, and a rule kept only there reads as lost.
    // Added to the inventory in place: the diff knows an inventory by the object it is.
    if (refused.size > 0) before.incomplete.push(unreadableNote([...refused].sort()));
    return { before };
  }

  const relOf = (abs: string): string => path.relative(root, path.resolve(abs)).replace(/\\/g, '/');
  const byRel = new Map<string, FileChange>();
  for (const change of changes) byRel.set(relOf(change.filePath), change);
  const held = new Set<string>();
  /** `list` with each changed file's new text, and without the deleted ones. `realOf` names the file an entry's text lives in. */
  const laidOver = (list: readonly InstructionFile[], realOf: (f: InstructionFile) => string): InstructionFile[] => {
    const out: InstructionFile[] = [];
    for (const f of list) {
      held.add(fileIdPath(f));
      const change = byRel.get(fileIdPath(f)) ?? byRel.get(realOf(f));
      if (!change) out.push(f);
      else if (!change.delete) out.push(withContent(f, change.newContent));
    }
    return out;
  };
  const files = laidOver(scanned, (f) => fileIdPath(f));
  const afterAliases = laidOver(aliases, (f) => f.aliasOf ?? fileIdPath(f));
  const afterExternal = laidOver(external, (f) => fileIdPath(f));

  // A file the changes create: an instruction file if the scan would read it under that name,
  // otherwise a document that an instruction file may point at.
  const documents = new Map<string, string | undefined>();
  for (const [rel, change] of byRel) {
    if (held.has(rel) || isOutsideRoot(rel)) continue;
    if (change.delete) {
      documents.set(rel, undefined);
      continue;
    }
    const picked = selectScanPaths([rel], { ...(input.include ? { include: input.include } : {}), ...(input.exclude ? { exclude: input.exclude } : {}) });
    if (picked.instructionFiles.includes(rel)) {
      const abs = path.resolve(root, rel);
      files.push({
        path: abs,
        relativePath: rel,
        fileType: deriveFileType(rel),
        content: change.newContent,
        sections: parseSections(change.newContent, abs, rel),
        lineCount: change.newContent.split('\n').length,
        charCount: change.newContent.length,
        estimatedTokens: Math.round(change.newContent.length / 4),
      });
    } else {
      documents.set(rel, change.newContent);
    }
  }
  const after = buildDirectiveInventory({
    files,
    aliases: afterAliases,
    extras: { external: afterExternal, ...(listed ? { listed } : {}) },
    read: (rel) => (documents.has(rel) ? documents.get(rel) : fromDisk(rel)),
    cache,
  });
  return { before, after };
}
