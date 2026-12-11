/**
 * #389: file names compared with the case the repository records.
 *
 * fast-glob answers a pattern with no wildcard (`TOOLS.md`,
 * `.github/copilot-instructions.md`) by a stat of that exact path, and returns
 * the path as the PATTERN spells it. On a case-insensitive filesystem (Windows,
 * default macOS) that stat also succeeds for `tools.md`, so a lowercase user
 * guide was scanned as the `TOOLS.md` persona file, while a Linux checkout of
 * the same repository never saw it. The tools that read these files name them
 * with exact case, and git records one spelling, so a discovered path is kept
 * only when every segment of it appears with that spelling in its directory's
 * listing. The listing is the filesystem's own record of the name: on a
 * case-sensitive filesystem the check never removes anything.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

/** Per-call memo: directory (absolute) -> its entry names, or null when it cannot be listed. */
export type ListingCache = Map<string, ReadonlySet<string> | null>;

function namesIn(dir: string, cache: ListingCache): ReadonlySet<string> | null {
  let names = cache.get(dir);
  if (names === undefined) {
    try {
      names = new Set(fs.readdirSync(dir));
    } catch {
      names = null;
    }
    cache.set(dir, names);
  }
  return names;
}

/** Whether `names` holds `segment` once both are in Unicode composed form (only checked for a non-ASCII name). */
function hasComposed(names: ReadonlySet<string>, segment: string): boolean {
  if (/^[\x20-\x7e]*$/.test(segment)) return false;
  const wanted = segment.normalize('NFC');
  for (const name of names) if (name.normalize('NFC') === wanted) return true;
  return false;
}

/**
 * True when every segment of the repo-relative `relPath` is listed with exactly
 * that spelling in its parent directory under `root`. A directory that cannot be
 * listed gives no evidence either way, so the path is kept.
 */
export function hasExactCase(root: string, relPath: string, cache: ListingCache = new Map()): boolean {
  let dir = root;
  for (const segment of relPath.split(/[\\/]/)) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return true;
    const names = namesIn(dir, cache);
    // macOS may list a name decomposed (NFD): compare composed forms before calling it a miss.
    if (names !== null && !names.has(segment) && !hasComposed(names, segment)) return false;
    dir = path.join(dir, segment);
  }
  return true;
}
