/**
 * Does git say a path is a symlink?
 *
 * A checkout without symlink support (Windows without `core.symlinks`) writes a
 * committed link as a small regular file holding the target path. The scanner
 * only treats such a file as a link when the repository's index, read in full,
 * records the path with mode 120000 (#379). Nothing else counts: a missing,
 * split or unrecognised index, a repository whose index does not list the path
 * (a scan directory inside some other repository), or a config with
 * `core.symlinks = false` makes no file a link, so a hand-written one-line file
 * (a `TODO` SKILL.md, a pointer file) is never mistaken for one.
 *
 * Read-only, no git binary, no network.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

const MAX_INDEX_BYTES = 128 * 1024 * 1024;
const MAX_INDEX_ENTRIES = 2_000_000;
const MAX_PARENT_LEVELS = 24;

type GitLocation = { workTree: string; gitDir: string };

/** The repository (work tree and the git dir holding its index) containing `start`, or undefined. */
function findGit(start: string): GitLocation | undefined {
  let dir = path.resolve(start);
  for (let level = 0; level < MAX_PARENT_LEVELS; level++) {
    const dotGit = path.join(dir, '.git');
    try {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) return { workTree: dir, gitDir: dotGit };
      if (stat.isFile() && stat.size < 4096) {
        // A linked worktree or submodule: `.git` is a file `gitdir: <path>`, which holds its own index.
        const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1];
        if (pointer) return { workTree: dir, gitDir: path.resolve(dir, pointer) };
      }
    } catch {
      // no `.git` here: keep climbing
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/**
 * The paths a git index records with mode 120000, or undefined when the index is
 * not one this reader fully understands. Versions 2, 3 and 4 (prefix-compressed
 * names) are read. A split index (the `link` extension: most entries live in a
 * shared index this file does not hold), a truncated file or another version
 * answers undefined. Sparse-directory entries (mode 040000) are not links.
 */
export function symlinkPathsInIndex(index: Buffer): Set<string> | undefined {
  if (index.length < 12 || index.toString('latin1', 0, 4) !== 'DIRC') return undefined;
  const version = index.readUInt32BE(4);
  if (version !== 2 && version !== 3 && version !== 4) return undefined;
  const count = index.readUInt32BE(8);
  if (count > MAX_INDEX_ENTRIES) return undefined;
  const links = new Set<string>();
  let previous: Buffer = Buffer.alloc(0);
  let offset = 12;
  for (let n = 0; n < count; n++) {
    if (offset + 62 > index.length) return undefined;
    const mode = index.readUInt32BE(offset + 24);
    const flags = index.readUInt16BE(offset + 60);
    const extended = version >= 3 && (flags & 0x4000) !== 0;
    const fixed = extended ? 64 : 62;
    let name: Buffer;
    if (version === 4) {
      // A varint (git's offset encoding): how many bytes to drop from the end of
      // the previous name; then the rest of this name, NUL-terminated, unpadded.
      let pos = offset + fixed;
      if (pos >= index.length) return undefined;
      let byte = index[pos++]!;
      let strip = byte & 0x7f;
      while (byte & 0x80) {
        if (pos >= index.length || strip > 0xffffff) return undefined;
        byte = index[pos++]!;
        strip = ((strip + 1) << 7) | (byte & 0x7f);
      }
      if (strip > previous.length) return undefined;
      const nul = index.indexOf(0, pos);
      if (nul < 0) return undefined;
      name = Buffer.concat([previous.subarray(0, previous.length - strip), index.subarray(pos, nul)]);
      offset = nul + 1;
    } else {
      let nameLength = flags & 0x0fff;
      if (nameLength === 0x0fff) {
        const nul = index.indexOf(0, offset + fixed);
        if (nul < 0) return undefined;
        nameLength = nul - (offset + fixed);
      }
      if (offset + fixed + nameLength > index.length) return undefined;
      name = index.subarray(offset + fixed, offset + fixed + nameLength);
      offset += Math.ceil((fixed + nameLength + 1) / 8) * 8;
    }
    if ((mode & 0o170000) === 0o120000) links.add(name.toString('utf8'));
    previous = name;
  }
  // Extensions: a 4-byte signature and a 4-byte size each, then the trailing hash.
  while (offset + 8 <= index.length) {
    const signature = index.toString('latin1', offset, offset + 4);
    const size = index.readUInt32BE(offset + 4);
    if (!/^[A-Za-z]{4}$/.test(signature) || offset + 8 + size > index.length) break;
    if (signature === 'link') return undefined;
    offset += 8 + size;
  }
  return links;
}

/**
 * Longest file (bytes) read as a possible link stub: a target path of at most
 * 260 characters (MAX_PATH) plus a BOM and line ending.
 */
const MAX_STUB_BYTES = 280;

/**
 * The target a link stub on disk names, or undefined when the file does not
 * have a stub's shape: at most {@link MAX_STUB_BYTES} bytes, one line, a
 * relative path with no whitespace, backslash, drive or leading slash. Only the
 * shape is checked here; whether git says the path is a link is the oracle's
 * question, and whether the target exists is the caller's.
 */
export function readLinkStub(absPath: string): string | undefined {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_STUB_BYTES) return undefined;
    return linkStubTarget(fs.readFileSync(absPath, 'utf8'));
  } catch {
    return undefined;
  }
}

/** {@link readLinkStub} over text already read. */
export function linkStubTarget(content: string): string | undefined {
  const text = content.replace(/^\u{FEFF}/u, '').trim();
  if (text === '' || text.length > 260 || /\s/.test(text)) return undefined;
  if (text.startsWith('/') || /^[A-Za-z]:/.test(text) || text.includes('\\')) return undefined;
  return text;
}

export type GitSymlinkOracle = {
  /** Whether git's index records the file at `scanRelativePath` (relative to the scan root, POSIX) as a symlink. */
  isSymlink(scanRelativePath: string): boolean;
};

/** Built lazily by the caller: nothing is read until the first question, and the index once. */
export function createGitSymlinkOracle(scanRoot: string): GitSymlinkOracle {
  let loaded: { git: GitLocation; links: Set<string> } | null | undefined;

  const load = () => {
    if (loaded !== undefined) return loaded;
    loaded = null;
    const git = findGit(scanRoot);
    if (!git) return loaded;
    try {
      const indexPath = path.join(git.gitDir, 'index');
      if (fs.statSync(indexPath).size > MAX_INDEX_BYTES) return loaded;
      const links = symlinkPathsInIndex(fs.readFileSync(indexPath));
      if (links) loaded = { git, links };
    } catch {
      // no readable index: nothing is a link
    }
    return loaded;
  };

  return {
    isSymlink(scanRelativePath) {
      const state = load();
      if (!state) return false;
      const gitRelative = path.relative(state.git.workTree, path.resolve(scanRoot, scanRelativePath)).split(path.sep).join('/');
      return state.links.has(gitRelative);
    },
  };
}
