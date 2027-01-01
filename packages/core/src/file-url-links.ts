/**
 * `file://` links to files this repository holds.
 *
 * An editor or an agent writes `[x](file:///Users/ana/shop/src/x.ts)`, and the
 * link opens on one computer only. Where the part of the address after the
 * checkout folder is a file or directory in the repository, the relative link
 * is known, so one finding per instruction file carries the edit for every such
 * link. The moved-link recipe in dead-references.ts reads the last path segment
 * alone: it repairs a link only when that name is unique in the repository, has
 * an extension on its list and is not a directory, which left most of a file's
 * links broken.
 *
 * Nothing says where the checkout folder ends, so it is worked out and then
 * corroborated. A link is rewritten only when one of these holds:
 *
 *  - The address is a repository path as written (`file:///.github/x.md`), and
 *    does not start in a system directory such as `/etc`.
 *  - Two or more different links in the file share a checkout folder, and more
 *    of the links under it exist here than do not.
 *  - No folder is shared: the link's label spells the same path, or the
 *    repository holds one file of that name.
 *
 * A link into ANOTHER repository can match by coincidence (`README.md` exists in
 * both). So where the corroborated checkout folders of one file have different
 * names, nothing in that file is rewritten here; and a link under a
 * corroborated folder that does not exist from there is stale, never matched by
 * a shorter tail of its path. Anything left over goes on to the dead-reference
 * check unchanged. No lookup depends on where the scanned checkout is.
 */

import * as path from 'node:path';
import type { FixEdit } from './types.js';
import type { IgnoreVerdict } from './gitignore.js';
import type { RepoTree } from './repo-tree.js';
import { countOccurrences } from './line-edits.js';

/** One inline link, as the dead-reference check reads it. */
export type InlineLink = { line: number; lineText: string; label: string; linkRaw: string };

export type FileUrlContext = {
  tree: RepoTree;
  isIgnored: (rel: string) => IgnoreVerdict;
  /** The repo-relative path of the one file carrying this name, when exactly one does. */
  onlyFileNamed: (name: string) => string | undefined;
};

/**
 * Most edits one finding carries: the hosted service drops a longer list whole. A file with more
 * gets the first ones; the scan after that fix reports the next.
 */
export const MAX_FILE_URL_EDITS = 50;

/** Most links read in one file: far more than any real one has, and a bound on the lookups. */
const MAX_LINKS = 2000;

/** Longest edit side: the hosted service refuses a finding that carries a longer one. */
const MAX_EDIT_TEXT = 2000;

/** Longest address read, in segments. A real path is far shorter; this bounds the lookups. */
const MAX_SEGMENTS = 40;

/** First segments of an absolute path on a computer, never a directory at a repository's root here. */
const SYSTEM_ROOTS: ReadonlySet<string> = new Set([
  'applications', 'bin', 'dev', 'etc', 'home', 'lib', 'library', 'mnt', 'opt', 'private', 'proc', 'root',
  'sbin', 'srv', 'sys', 'tmp', 'users', 'usr', 'var', 'volumes', 'windows',
]);

/** The path segments of a `file://` target, without its drive and fragment, or `undefined`. */
export function fileUrlSegments(linkRaw: string): string[] | undefined {
  if (!/^file:\/\//i.test(linkRaw) || /[()[\]\s`<>?]/.test(linkRaw)) return undefined;
  const hash = linkRaw.indexOf('#');
  let address = linkRaw.slice('file://'.length, hash === -1 ? undefined : hash);
  try {
    address = decodeURIComponent(address);
  } catch {
    return undefined; // a stray `%`: not an address this can read
  }
  // An encoded control character (`%00`) is in no real path.
  if (/\p{Cc}/u.test(address)) return undefined;
  const segments = address.replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.');
  if (/^[a-z]:$/i.test(segments[0] ?? '')) segments.shift();
  if (segments.length === 0 || segments.length > MAX_SEGMENTS || segments.includes('..')) return undefined;
  return segments;
}

type Match = { rel: string; isDir: boolean };
type Parsed = InlineLink & { segments: string[] };
/** A checkout folder: `prefix` of an address, whose rest is read from `base`. */
type Checkout = { base: string; prefix: string[]; hits: number };

const startsWith = (segments: readonly string[], prefix: readonly string[]): boolean =>
  segments.length > prefix.length && prefix.every((s, i) => segments[i] === s);

/** What the repository holds at `segments` under `base` (repo-relative, '' for the root), when it is not ignored. */
function held(ctx: FileUrlContext, base: string, segments: readonly string[]): Match | undefined {
  const rel = path.posix.join(base, ...segments);
  const found = ctx.tree.lookup(path.resolve(ctx.tree.root, rel));
  if (found.state !== 'found') return undefined;
  // Only a positive "not ignored" counts: a file that is local state is in one checkout.
  if (ctx.isIgnored(found.isDir ? `${rel}/__promptci_dir_probe__` : rel) !== false) return undefined;
  return { rel, isDir: found.isDir };
}

/** The checkout folders two or more different links agree on, most links first, then the shortest. */
function agreedCheckouts(ctx: FileUrlContext, bases: readonly string[], links: readonly Parsed[]): Checkout[] {
  const targets = [...new Map(links.map((l) => [l.segments.join('/'), l.segments])).values()];
  const under = new Map<string, number>();
  for (const segments of targets) {
    for (let cut = 1; cut < segments.length; cut++) {
      const prefix = segments.slice(0, cut).join('/');
      under.set(prefix, (under.get(prefix) ?? 0) + 1);
    }
  }
  const byKey = new Map<string, Checkout>();
  for (const base of bases) {
    for (const segments of targets) {
      for (let cut = 1; cut < segments.length; cut++) {
        if (!held(ctx, base, segments.slice(cut))) continue;
        const prefix = segments.slice(0, cut);
        const key = `${base}\u0000${prefix.join('/')}`;
        const entry = byKey.get(key);
        if (entry) entry.hits++;
        else byKey.set(key, { base, prefix, hits: 1 });
      }
    }
  }
  return [...byKey.values()]
    .filter(({ prefix, hits }) => hits >= 2 && hits * 2 > under.get(prefix.join('/'))!)
    .sort((a, b) => b.hits - a.hits || a.prefix.length - b.prefix.length);
}

/** The relative target for `link`, or `undefined` when it cannot be written plainly. */
function relativeTarget(filePath: string, fileDir: string, link: InlineLink, match: Match): string | undefined {
  const relative = path.posix.relative(fileDir, match.rel);
  // The directory holding the file; or a path that needs escaping in a link.
  if (!relative || /[()[\]\s`#%<>?\\]/.test(relative)) return undefined;
  // A file cannot be the fix for a link inside itself.
  if (path.posix.join(fileDir, path.basename(filePath)) === match.rel) return undefined;
  const hash = link.linkRaw.indexOf('#');
  const address = hash === -1 ? link.linkRaw : link.linkRaw.slice(0, hash);
  const slash = match.isDir && address.endsWith('/') ? '/' : '';
  return `${relative.startsWith('.') ? relative : `./${relative}`}${slash}${hash === -1 ? '' : link.linkRaw.slice(hash)}`;
}

/**
 * The edits for one line: one per link, or a single edit from the first to the last of them when an
 * address is on the line more than once, since an edit's text must occur exactly once there. An
 * address that is also on the line as sample text (`total` counts the links that may be rewritten)
 * is left alone.
 */
function lineEdits(filePath: string, line: number, lineText: string, targets: ReadonlyMap<string, string>, total: ReadonlyMap<string, number>): FixEdit[] {
  // Each address is looked for in the whole line, so a line of thousands would be slow.
  if (targets.size > MAX_FILE_URL_EDITS) return [];
  const spans = [...targets].map(([linkRaw, target]) => ({ find: `](${linkRaw})`, replace: `](${target})`, linkRaw }));
  const fits = (text: string): boolean => text.length <= MAX_EDIT_TEXT;
  const usable = spans.filter(({ find, replace, linkRaw }) => fits(find) && fits(replace) && countOccurrences(lineText, find) === total.get(linkRaw));
  if (usable.every(({ linkRaw }) => total.get(linkRaw) === 1)) {
    return usable.map(({ find, replace }) => ({ filePath, line, find, replace }));
  }
  const start = Math.min(...usable.map(({ find }) => lineText.indexOf(find)));
  const end = Math.max(...usable.map(({ find }) => lineText.lastIndexOf(find) + find.length));
  const find = lineText.slice(start, end);
  const replace = usable.reduce((text, s) => text.split(s.find).join(s.replace), find);
  return fits(find) && fits(replace) && countOccurrences(lineText, find) === 1 ? [{ filePath, line, find, replace }] : [];
}

/** What {@link fileUrlLinkEdits} repaired: the edits, and the links they cover. */
export type FileUrlRepair = { edits: FixEdit[]; links: InlineLink[] };

/** The edits for every `file://` link of one instruction file whose relative form is known. */
export function fileUrlLinkEdits(filePath: string, links: readonly InlineLink[], ctx: FileUrlContext): FileUrlRepair {
  const none: FileUrlRepair = { edits: [], links: [] };
  const parsed: Parsed[] = [];
  for (const link of links.slice(0, MAX_LINKS)) {
    const segments = fileUrlSegments(link.linkRaw);
    if (segments) parsed.push({ ...link, segments });
  }
  if (parsed.length === 0) return none;
  const fileDir = path.relative(ctx.tree.root, path.dirname(filePath)).split(path.sep).join('/');
  if (fileDir === '..' || fileDir.startsWith('../') || path.isAbsolute(fileDir)) return none;
  const bases = fileDir === '' ? [''] : ['', fileDir];

  const asWritten = (segments: readonly string[]): Match | undefined =>
    SYSTEM_ROOTS.has(segments[0]!.toLowerCase()) ? undefined : bases.map((base) => held(ctx, base, segments)).find(Boolean);

  const agreed = agreedCheckouts(ctx, bases, parsed.filter((l) => !asWritten(l.segments)));
  const best = agreed[0];
  const folderName = (c: Checkout): string => c.prefix[c.prefix.length - 1]!.toLowerCase();
  const nested = (a: Checkout, b: Checkout): boolean =>
    a.prefix.join('/') === b.prefix.join('/') || startsWith(a.prefix, b.prefix) || startsWith(b.prefix, a.prefix);
  // Two checkouts of different names: one of them is another repository, and nothing says which.
  const otherRepository =
    best !== undefined && agreed.some((c) => !nested(c, best) && folderName(c) !== folderName(best));
  if (otherRepository) return none;
  const checkouts = best === undefined ? [] : agreed.filter((c) => c === best || folderName(c) === folderName(best));

  const alone = ({ segments, label }: Parsed): Match | undefined => {
    for (let cut = 1; cut < segments.length; cut++) {
      const tail = segments.slice(cut);
      const match = held(ctx, '', tail);
      if (!match) continue;
      // Beside an agreed checkout, a folder of another name is another repository.
      if (best !== undefined) return segments[cut - 1]!.toLowerCase() === folderName(best) ? match : undefined;
      const written = label.replace(/[`*]/g, '').trim().replace(/^\.?\//, '').replace(/\/$/, '');
      const labelled = tail.length > 1 && written === tail.join('/');
      const named = !match.isDir && ctx.onlyFileNamed(tail[tail.length - 1]!) === match.rel;
      return labelled || named ? match : undefined;
    }
    return undefined;
  };

  const byLine = new Map<number, { text: string; targets: Map<string, string>; total: Map<string, number> }>();
  for (const link of parsed) {
    let entry = byLine.get(link.line);
    if (!entry) byLine.set(link.line, (entry = { text: link.lineText, targets: new Map(), total: new Map() }));
    entry.total.set(link.linkRaw, (entry.total.get(link.linkRaw) ?? 0) + 1);
    if (entry.targets.has(link.linkRaw)) continue;
    let match = asWritten(link.segments);
    if (!match) {
      const under = checkouts.filter((c) => startsWith(link.segments, c.prefix));
      match = under.length > 0
        ? under.map((c) => held(ctx, c.base, link.segments.slice(c.prefix.length))).find(Boolean)
        : alone(link);
    }
    const target = match && relativeTarget(filePath, fileDir, link, match);
    if (target !== undefined) entry.targets.set(link.linkRaw, target);
  }
  const edits = [...byLine]
    .flatMap(([line, { text, targets, total }]) => (targets.size === 0 ? [] : lineEdits(filePath, line, text, targets, total)))
    .slice(0, MAX_FILE_URL_EDITS);
  const edited = (link: InlineLink): boolean => edits.some((e) => e.line === link.line && e.find.includes(`](${link.linkRaw})`) && !e.replace.includes(`](${link.linkRaw})`));
  return { edits, links: parsed.filter(edited) };
}
