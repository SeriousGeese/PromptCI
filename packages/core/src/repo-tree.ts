/**
 * A containment-safe view of the scanned repository, for detectors that check
 * whether a path an instruction file names exists (pcic-xhzb, pcic-x1vl).
 *
 * Instruction files are untrusted input. In the hosted product the scan root
 * is a server temp directory, so an existence check on a path the text names
 * (`../../etc/x`, `/etc/x`, `C:\x`, or a committed link out of the tree) would
 * tell whoever wrote the scanned repository whether a server path exists.
 * Every such check goes through {@link RepoTree}, which never touches a path
 * outside the root.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IssueCategory, PromptCiIssue } from './types.js';
import { isWithinRoot, realPath, realPathWithinRoot } from './path-containment.js';
import { PathInventory, buildInventory } from './known-paths.js';
import type { KnownPaths } from './known-paths.js';
import { createGitSymlinkOracle, readLinkStub } from './git-symlinks.js';
import type { GitSymlinkOracle } from './git-symlinks.js';

/**
 * True for a path that is absolute on ANY platform: POSIX (`/x`), Windows drive
 * or UNC (`C:\x`, `\\host\share`), or drive-relative (`C:x`, which Windows
 * resolves against that drive's working directory and Linux reads as a file
 * name). Detectors skip these before any lookup, so a Windows and a Linux scan
 * agree, the verdict never depends on where the repository is checked out, and
 * a Windows scan never opens an SMB connection for `\\host\…`.
 */
export function isAbsoluteAnywhere(p: string): boolean {
  return path.posix.isAbsolute(p) || path.win32.isAbsolute(p) || /^[A-Za-z]:/.test(p);
}

/** What the repository holds at a path. */
export type Lookup =
  | { state: 'found'; path: string; isDir: boolean }
  | { state: 'missing' }
  /** The path, or a link on the way to it, leads outside the scan root. */
  | { state: 'outside' }
  /** A directory on the way could not be listed: neither present nor absent. */
  | { state: 'unreadable' };

/**
 * One directory entry, as much of `fs.Dirent` as a detector needs. A real
 * `fs.Dirent` satisfies it; so does an entry synthesized from a
 * {@link PathInventory} (pcic-csf), which never stands for a symlink.
 */
export type TreeEntry = {
  name: string;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
};

type Listing = Map<string, TreeEntry> | 'missing' | 'unreadable';

/**
 * What {@link RepoTree.readText} found. See its doc comment for why
 * `unreadable` and `unfetched` are different answers.
 */
export type ReadResult =
  | { state: 'found'; content: string }
  | { state: 'missing' | 'outside' | 'unreadable' | 'unfetched' | 'too-large' };

/** Entries made from a caller's inventory: nothing on disk stands behind them. */
const INVENTORY_ENTRIES = new WeakSet<TreeEntry>();

/** A {@link TreeEntry} for an inventory entry: a plain file or directory, never a link. */
function inventoryEntry(name: string, kind: 'file' | 'dir'): TreeEntry {
  const entry: TreeEntry = {
    name,
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'dir',
    isSymbolicLink: () => false,
  };
  INVENTORY_ENTRIES.add(entry);
  return entry;
}

/**
 * The slice of fast-glob's `FileSystemAdapter` {@link RepoTree.walkFs} supplies.
 * Declared structurally on purpose: fast-glob is an implementation detail of
 * this package, and naming its type here would put it in the published
 * declarations of everything that touches a tree.
 */
export type WalkFsAdapter = {
  readdirSync: (dir: string, options?: { withFileTypes: true }) => never;
};

/** How a {@link RepoTree} answers existence questions. */
export type RepoTreeOptions = {
  /**
   * pcic-csf: the repo-relative POSIX paths the repository holds. Consulted
   * before the filesystem by every existence check a scan makes.
   */
  knownPaths?: KnownPaths;
  /**
   * True when `knownPaths` is the WHOLE repository, so a path it does not list
   * is genuinely absent and the filesystem is never consulted. False (the
   * default) treats it as a partial view: an unlisted path is still looked for
   * on disk.
   */
  knownPathsComplete?: boolean;
};

/** The `code` of a filesystem error (`EACCES`, `ENOENT`, …), when it has one. */
export function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Links followed for one lookup before it gives up (a cycle, or a chain no real tree has). */
const MAX_LINK_HOPS = 40;

/**
 * pcic-xhzb: the only way a detector asks the filesystem about a path an
 * instruction file names (dead references; command validity since pcic-x1vl).
 *
 * - Contained. A path is looked up by listing the directories from the scan
 *   root down to it, so nothing outside the root is ever listed, stat'ed or
 *   opened. A committed link is read (`readlink`, a property of the link,
 *   which lives in the tree) and followed only while its target stays inside
 *   the root; a link out of the tree makes the lookup `outside` without
 *   touching what it points at. A hosted scan runs against a server temp
 *   directory, and an existence check outside it would tell whoever wrote the
 *   scanned repository whether a server path exists.
 * - Exact case. A segment matches a directory entry of exactly that name, so
 *   `Deploy_PR.yml` does not resolve to `deploy_pr.yml` on a case-insensitive
 *   filesystem (Windows, macOS). The result is the same on every platform, and
 *   the same as on Linux and GitHub, where the reference is broken.
 * - Honest about failure. A directory that cannot be listed makes the lookup
 *   `unreadable`, never `missing`, and is recorded so the scan can say so.
 *
 * Listings are cached for the scan, so each directory is read at most once.
 */
export class RepoTree {
  readonly root: string;
  /** The root's real path, when it differs (a root under a symlink, like macOS `/var`). */
  private readonly realRoot: string | undefined;
  private readonly listings = new Map<string, Listing>();
  /**
   * pcic-csf: the caller's inventory of the repository, when one was given.
   * Consulted before the filesystem; see {@link PathInventory}.
   */
  readonly inventory: PathInventory | undefined;
  /** What could not be read, as shown in the report (`dir/` or a link's path) → why. */
  readonly unreadable = new Map<string, string>();
  /** Which plain files git records as symlinks; built on the first file a lookup could follow. */
  private symlinks: GitSymlinkOracle | undefined;

  constructor(repoRoot: string, options: RepoTreeOptions = {}) {
    this.root = path.resolve(repoRoot);
    const real = realPath(this.root);
    this.realRoot = real !== null && real !== this.root ? real : undefined;
    this.inventory = buildInventory(options.knownPaths, options.knownPathsComplete);
  }

  /** Forward-slash path relative to the root (`.` for the root itself); never absolute. */
  relative(abs: string): string {
    return path.relative(this.root, abs).split(path.sep).join('/') || '.';
  }

  /** {@link relative} in the inventory's own spelling: `''` for the root, never `.`. */
  private relativePosix(abs: string): string {
    const rel = this.relative(abs);
    return rel === '.' ? '' : rel;
  }

  /** Record what could not be read: a directory (shown as `dir/`) or a link (shown as its path). */
  noteUnreadable(p: string, reason: string, kind: 'dir' | 'link' = 'dir'): void {
    const abs = path.resolve(this.root, p);
    // Only in-root names are ever recorded: the report must not carry a server path.
    if (!isWithinRoot(this.root, abs)) return;
    const rel = this.relative(abs);
    const shown = kind === 'link' ? rel : rel === '.' ? './' : `${rel}/`;
    if (!this.unreadable.has(shown)) this.unreadable.set(shown, reason);
  }

  /** The entries of an in-root directory on the filesystem, by exact name. */
  private listFs(dir: string, note: boolean): Listing {
    try {
      return new Map<string, TreeEntry>(fs.readdirSync(dir, { withFileTypes: true }).map((d) => [d.name, d]));
    } catch (err) {
      const code = errorCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
      if (note) this.noteUnreadable(dir, code ?? 'error');
      return 'unreadable';
    }
  }

  /**
   * The entries of an in-root directory, by exact name.
   *
   * pcic-csf: with an inventory, its listing is authoritative when it is
   * complete; otherwise the two are merged, so a path the caller named is
   * found even though the scan root holds only the instruction files. A
   * directory the inventory describes is never reported as unreadable, since
   * nothing had to be read to answer.
   *
   * On a name they both carry the inventory wins — EXCEPT when what is on disk
   * is a symlink. An inventory entry is a plain file or directory, so letting
   * one shadow a real link would hide it from {@link lookup}'s containment
   * check and the subsequent read would follow it wherever it points. The link
   * wins, and `lookup` judges it as it judges any other.
   */
  private list(dir: string): Listing {
    let listing = this.listings.get(dir);
    if (listing !== undefined) return listing;
    const inventoryChildren = this.inventory?.children(this.relativePosix(dir));
    const fromInventory = inventoryChildren === undefined
      ? undefined
      : new Map<string, TreeEntry>([...inventoryChildren].map(([name, kind]) => [name, inventoryEntry(name, kind)]));
    if (this.inventory !== undefined && this.inventory.complete) {
      listing = fromInventory ?? 'missing';
    } else {
      const onDisk = this.listFs(dir, fromInventory === undefined);
      if (fromInventory === undefined) listing = onDisk;
      else if (typeof onDisk === 'string') listing = fromInventory;
      else {
        const merged = new Map<string, TreeEntry>([...onDisk, ...fromInventory]);
        for (const [name, entry] of onDisk) if (entry.isSymbolicLink()) merged.set(name, entry);
        listing = merged;
      }
    }
    this.listings.set(dir, listing);
    return listing;
  }

  /** In-root equivalent of a link target written against the root's real path. */
  private fromRealRoot(p: string): string {
    if (this.realRoot === undefined || isWithinRoot(this.root, p) || !isWithinRoot(this.realRoot, p)) return p;
    return path.join(this.root, path.relative(this.realRoot, p));
  }

  /**
   * Where a link's target lands inside the root, or `null` when following it
   * would leave the root.
   *
   * pcic-e6xa: a RELATIVE target is resolved segment by segment against the
   * link's own directory and refused the moment it climbs above the root —
   * even when a later segment names the root's own directory again
   * (`x -> ../<root dir name>/y`). Resolving such a link lexically lands back
   * inside the root, so the old containment check passed it and the verdict
   * came to depend on the name of the directory the scan runs in: whoever
   * wrote the scanned repository could learn it, and a hosted scan's temp
   * directory name is not theirs to learn. An ABSOLUTE target cannot climb, so
   * it keeps the plain containment check (plus the root's real path, for a root
   * that itself sits under a link, like macOS `/var`) — a Windows junction's
   * target, which is always absolute, resolves this way.
   *
   * A Windows drive or UNC target (`C:\x`, `\\host\share\x`) read on POSIX, and
   * a drive-RELATIVE one (`C:x`) anywhere, are outside full stop: neither is
   * absolute to `path` there, so `path.resolve` would join it to the process's
   * working directory and the verdict would depend on where the scan was
   * started from — which could be the root itself.
   */
  private linkTargetWithinRoot(linkDir: string, link: string): string | null {
    const windowsRooted = /^[A-Za-z]:/.test(link) || link.startsWith('\\\\');
    if (windowsRooted && !path.isAbsolute(link)) return null;
    if (path.isAbsolute(link)) {
      const absolute = this.fromRealRoot(path.resolve(link));
      return isWithinRoot(this.root, absolute) ? absolute : null;
    }
    const parts = path.relative(this.root, linkDir).split(path.sep).filter(Boolean);
    if (parts.includes('..') || path.isAbsolute(parts.join(path.sep))) return null;
    for (const segment of link.split(/[\\/]/)) {
      if (segment === '' || segment === '.') continue;
      if (segment !== '..') parts.push(segment);
      else if (parts.pop() === undefined) return null; // climbed above the root
    }
    return path.join(this.root, ...parts);
  }

  /**
   * The target of a link stub: a regular file on disk that git records as a
   * symlink (see git-symlinks.ts), which a checkout without symlink support
   * (Windows without `core.symlinks`) writes in place of the link. A path
   * through it is followed exactly like the link it stands for, so a path
   * through a linked directory (`skills/x -> ../../.agents/skills/x`) resolves
   * on that checkout as it does on Linux. The file's shape is checked first
   * (one small in-root file), so git's metadata is read only for a file that
   * looks like a stub. An entry from a caller's inventory is never a stub.
   */
  private linkStub(entry: TreeEntry, entryPath: string, finalIn?: string): string | undefined {
    if (INVENTORY_ENTRIES.has(entry) || typeof entry.isFile !== 'function' || !entry.isFile()) return undefined;
    const target = readLinkStub(entryPath);
    if (target === undefined) return undefined;
    // A file at the END of a path (#410) is asked about only when its text names something in
    // the root, or a place outside it (refused as a link would be): an ordinary one-line file
    // (a compact package.json) never reaches git's metadata, which may sit above the root.
    if (finalIn !== undefined) {
      const landing = this.linkTargetWithinRoot(finalIn, target);
      if (landing !== null && this.lookup(path.relative(this.root, landing)).state === 'missing') return undefined;
    }
    return this.gitSymlinks().isSymlink(this.relative(entryPath)) ? target : undefined;
  }

  /** Which plain files git's index records as symlinks, read once for the whole scan (git-symlinks.ts). */
  gitSymlinks(): GitSymlinkOracle {
    return (this.symlinks ??= createGitSymlinkOracle(this.root));
  }

  /**
   * Where `candidate` leads inside the root. A link stub in the middle of the
   * path is always followed. One at the END is followed only with
   * `followLinkedFile` (#410): a reader wants the linked file's text, as a
   * checkout with link support gives it, while an existence check is answered
   * the same either way (the stub is a file too).
   */
  lookup(candidate: string, options: { followLinkedFile?: boolean } = {}): Lookup {
    let target = path.resolve(this.root, candidate);
    let lastLink = '';
    for (let hop = 0; hop <= MAX_LINK_HOPS; hop++) {
      // Lexical containment first: `..`, absolute, other-drive and UNC paths stop here.
      if (!isWithinRoot(this.root, target)) return { state: 'outside' };
      const parts = path.relative(this.root, target).split(path.sep).filter(Boolean);
      let dir = this.root;
      let isDir = true;
      let next: string | undefined;
      for (let i = 0; i < parts.length; i++) {
        if (!isDir) return { state: 'missing' }; // a file in the middle of a path
        const listing = this.list(dir);
        if (listing === 'missing') return { state: 'missing' };
        if (listing === 'unreadable') return { state: 'unreadable' };
        const name = parts[i]!;
        const entry = listing.get(name);
        if (!entry) return { state: 'missing' };
        const entryPath = path.join(dir, name);
        // A committed link checked out without symlink support is a small file holding its target.
        // Only asked where the path goes on below the file, which would otherwise be missing.
        const last = i === parts.length - 1;
        const stub = (!last || options.followLinkedFile === true) && !entry.isSymbolicLink()
          ? this.linkStub(entry, entryPath, last ? dir : undefined)
          : undefined;
        if (entry.isSymbolicLink() || stub !== undefined) {
          let link: string;
          try {
            link = stub ?? fs.readlinkSync(entryPath);
          } catch (err) {
            this.noteUnreadable(entryPath, errorCode(err) ?? 'unreadable link', 'link');
            return { state: 'unreadable' };
          }
          lastLink = entryPath;
          // Resolved against the link's own directory and refused if it leaves
          // the root (pcic-e6xa), then re-walked from the root: the containment
          // check above runs again before anything under the target is touched.
          const landing = this.linkTargetWithinRoot(dir, link);
          if (landing === null) return { state: 'outside' };
          next = path.join(landing, ...parts.slice(i + 1));
          break;
        }
        isDir = entry.isDirectory();
        dir = entryPath;
      }
      if (next === undefined) return { state: 'found', path: dir, isDir };
      target = next;
    }
    // More links than the kernel itself follows (Linux MAXSYMLINKS): a cycle.
    this.noteUnreadable(lastLink, 'symlink loop', 'link');
    return { state: 'unreadable' };
  }

  isDir(candidate: string): boolean {
    const found = this.lookup(candidate);
    return found.state === 'found' && found.isDir;
  }

  /**
   * pcic-e6xa: the one way a detector asks whether a FIXED name exists
   * (`.env`, `supabase/migrations`, `Cargo.toml`, `requirements.txt`,
   * `.clinerules`). The name is not user input, but the tree around it is: a
   * committed link out of the repository made the answer depend on a path
   * outside the scan root, and a hosted scan's root is a server temp
   * directory. Going through {@link lookup} keeps every such check inside the
   * root — and lets a caller's inventory answer it (pcic-csf).
   *
   * `candidate` may be repo-relative or absolute inside the root. Anything
   * outside, or under a directory that could not be listed, reads as absent:
   * these checks are signals ("does this repo use Supabase?"), and the honest
   * answer when the scan cannot look is the one that adds no finding.
   */
  exists(candidate: string): boolean {
    return this.lookup(candidate).state === 'found';
  }

  /** {@link exists}, restricted to a regular file (or a link to one inside the root). */
  isFile(candidate: string): boolean {
    const found = this.lookup(candidate);
    return found.state === 'found' && !found.isDir;
  }

  /**
   * The text of an in-root file, or why there is none to read. The only way a
   * detector reads a file it located through this tree.
   *
   * `missing` and `outside` come from {@link lookup}, so a path the walk judged
   * out of the root is never opened. The read is ALSO containment-checked
   * against the file actually on disk, which `lookup` alone cannot guarantee:
   * an inventory entry is a plain file (pcic-csf), so with a complete inventory
   * no directory is listed and a real symlink sitting at that path is never
   * seen — opening it by name would follow it wherever it points. The same
   * check that governs every other read in the scan
   * ({@link realPathWithinRoot}) runs here, so an in-repo link stays readable
   * and one leaving the repository reads as `outside`.
   *
   * The two "cannot read" states are kept apart on purpose:
   *  - `unreadable` — the file is on disk and the scan failed to read it
   *    (permissions, a cycle, an unlistable parent). Recorded in
   *    {@link unreadable} so the scan can name it, and callers may raise a
   *    "check incomplete" warning.
   *  - `unfetched` — a caller's inventory says the repository has it but its
   *    bytes were never fetched. Nothing failed and there is nothing to name,
   *    so callers stay SILENT: no finding, and no warning either.
   *
   * Neither may be read as "absent": that is what keeps a hosted scan from
   * reporting a file it never downloaded as missing.
   *
   * A link stub (a committed symlink checked out as a small file holding its
   * target, see git-symlinks.ts) reads as the file it links to, exactly like
   * the link on a checkout with link support (#410).
   */
  readText(candidate: string, options: { maxBytes?: number } = {}): ReadResult {
    // #410: the read layer. A file git records as a link reads as the file it links to on every
    // checkout, so no caller ever sees a link stub's text.
    const found = this.lookup(candidate, { followLinkedFile: true });
    if (found.state !== 'found') return { state: found.state };
    if (found.isDir) return { state: 'missing' };
    // The path `lookup` settled on may still BE a link on disk (see above).
    if (!realPathWithinRoot(this.root, found.path)) return { state: 'outside' };
    try {
      if (options.maxBytes !== undefined) {
        const stat = fs.statSync(found.path);
        if (!stat.isFile()) return { state: 'missing' };
        if (stat.size > options.maxBytes) return { state: 'too-large' };
      }
      return { state: 'found', content: fs.readFileSync(found.path, 'utf8') };
    } catch (err) {
      const code = errorCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        // Listed by the inventory but not on disk: known to exist, never fetched.
        return { state: this.inventory !== undefined ? 'unfetched' : 'missing' };
      }
      this.noteUnreadable(found.path, code ?? 'error', 'link');
      return { state: 'unreadable' };
    }
  }

  /**
   * An extension-less module path names the file that carries the extension:
   * `src/lib/db` is `src/lib/db.ts`. True when the directory holds `<name>.*`.
   */
  hasStemSibling(candidate: string): boolean {
    const dir = this.lookup(path.dirname(candidate));
    if (dir.state !== 'found' || !dir.isDir) return false;
    const listing = this.list(dir.path);
    if (typeof listing === 'string') return false;
    const prefix = `${path.basename(candidate)}.`;
    for (const name of listing.keys()) if (name.startsWith(prefix)) return true;
    return false;
  }

  /**
   * pcic-x1vl: the entries of the in-root directory at `candidate`, by exact
   * name, or why there are none to give (a file counts as `missing`).
   */
  entries(candidate: string): ReadonlyMap<string, TreeEntry> | 'missing' | 'outside' | 'unreadable' {
    const dir = this.lookup(candidate);
    if (dir.state !== 'found') return dir.state;
    if (!dir.isDir) return 'missing';
    return this.list(dir.path);
  }

  /**
   * fast-glob's directory reads, routed through this tree so a directory the
   * walk cannot list is recorded instead of silently dropping out of the
   * result — and so a caller's inventory is what the walk sees (pcic-csf),
   * which is the whole repository rather than the handful of files a hosted
   * scan fetched. The walk itself (`cwd` = root, links not followed) never
   * leaves the root.
   */
  walkFs(onError: () => void): WalkFsAdapter {
    const readdirSync = (dir: string, options?: { withFileTypes: true }): unknown => {
      const listing = this.list(dir);
      if (listing === 'missing') {
        throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${dir}'`), { code: 'ENOENT' });
      }
      if (listing === 'unreadable') {
        onError();
        throw Object.assign(new Error(`EACCES: permission denied, scandir '${dir}'`), { code: 'EACCES' });
      }
      const entries = [...listing.values()];
      return options ? entries : entries.map((entry) => entry.name);
    };
    return { readdirSync: readdirSync as WalkFsAdapter['readdirSync'] };
  }
}

/**
 * The scan's {@link RepoTree}: the one built while the context was assembled,
 * so every detector shares its directory cache and its inventory (pcic-csf).
 *
 * Hand-built contexts (tests, older callers) carry no tree, and get a plain
 * filesystem-backed one over the same root — the behavior before pcic-e6xa
 * routed these checks through the tree, minus the out-of-root access.
 */
export function treeFor(context: { repoRoot: string; tree?: RepoTree }): RepoTree {
  return context.tree ?? new RepoTree(context.repoRoot);
}

/** A reference left unchecked because part of the tree could not be read, aggregated per evidence line. */
export type UncheckedRef = { filePaths: Set<string>; fileLines: Map<string, number>; evidence: string };

/** Evidence lines listed per kind before the rest is summarised. */
const MAX_INCOMPLETE_EVIDENCE = 10;

/**
 * pcic-xhzb: a directory the scan could not list is named, never turned into
 * findings. Without this, an unreadable directory emptied the name index (or
 * part of it) and every bare name filed there was reported as broken, with no
 * sign the scan had failed. The gap is a `warning`, the severity of the
 * findings it stands in for, so a `--fail-on warning` gate that a broken
 * reference would have tripped is not passed silently by a scan that could
 * not look (the supply-chain scan's `unscanned-files` likewise warns about
 * content it could not read). Paths are repo-relative, so a hosted scan never
 * shows its temp dir. Shared by the detectors that use {@link RepoTree}
 * (pcic-x1vl), each with its own wording.
 */
export function incompleteCheckIssue(
  tree: RepoTree,
  refs: UncheckedRef[],
  text: {
    id: string;
    category: IssueCategory;
    title: string;
    /** What was left unchecked, singular (`reference`, `command`). */
    unit: string;
    /** Sentence saying the outcome is unknown, without the final period. */
    unknown: string;
    /** The finding kind that was not reported (`broken-reference`). */
    finding: string;
  },
): PromptCiIssue {
  const capped = (lines: string[], noun: string): string[] =>
    lines.length > MAX_INCOMPLETE_EVIDENCE
      ? [...lines.slice(0, MAX_INCOMPLETE_EVIDENCE), `…and ${lines.length - MAX_INCOMPLETE_EVIDENCE} more ${noun}`]
      : lines;
  const dirs = [...tree.unreadable].sort(([a], [b]) => a.localeCompare(b));
  const dirLines = dirs.map(([shown, reason]) => `Could not read: ${shown} (${reason})`);
  const filePaths = [...new Set(refs.flatMap((r) => [...r.filePaths]))];
  const firstLine = new Map<string, number>();
  for (const r of refs) {
    for (const [fp, line] of r.fileLines) {
      const seen = firstLine.get(fp);
      if (seen === undefined || line < seen) firstLine.set(fp, line);
    }
  }
  return {
    id: text.id,
    severity: 'warning',
    category: text.category,
    title: text.title,
    summary:
      `${refs.length} ${text.unit}(s) were not checked because part of the repository could not be read ` +
      `(${dirs.length} location${dirs.length === 1 ? '' : 's'}). ${text.unknown}; ` +
      `no ${text.finding} finding was reported for them.`,
    filePaths,
    locations: filePaths.map((fp) => {
      const startLine = firstLine.get(fp);
      return startLine !== undefined ? { filePath: fp, startLine } : { filePath: fp };
    }),
    evidence: [...capped(dirLines, 'locations'), ...capped(refs.map((r) => r.evidence), `${text.unit}s`)],
    recommendation:
      'Make the listed locations readable by the user running the scan (or fix the symlink), then scan again to ' +
      `check these ${text.unit}s.`,
    confidence: 0.8,
  };
}
