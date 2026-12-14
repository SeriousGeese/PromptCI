/**
 * Linked skills (#533): a SKILL.md an agent reaches only through a committed link.
 *
 * Discovery lists files without following links, so two shapes were never read:
 *
 *  - a linked skill DIRECTORY (`.claude/skills/x -> ../../shared/x`);
 *  - a linked SKILL.md outside the scanner's own patterns
 *    (`.agents/skills/x/SKILL.md -> ../../../docs/x.md`, a plugin's `skills/`).
 *
 * This walk follows such links at the skill locations ({@link SKILL_GLOBS}) through the scan's
 * {@link RepoTree}, so a real link and the stub a checkout without link support writes for it
 * read alike, and a link whose target leaves the repository is never followed.
 *
 * One text is judged once (#524, #529): a link whose target is a SKILL.md discovery already
 * lists adds nothing, and of several links to one file the first in path order stands for it.
 *
 * Nested skill locations (#550, #551): `pkg/.claude/skills/` and `pkg/.agents/skills/` are
 * walked too ({@link discoverNestedSkills}). A nested skill, a link or an ordinary file, is
 * counted in the listing of an agent working inside `pkg`. Since #553 it is judged as well, under
 * the same judge-once rule: discovery lists the ordinary files with the root's skills and gives
 * the nested links to {@link discoverLinkedSkills} after the root's.
 *
 * Deterministic and bounded: no clock, no network, a fixed visit budget and depth.
 */

import micromatch from 'micromatch';
import { DISCOVERY_IGNORE_DIRS, NESTED_MEMORY_IGNORE_DIRS, SCAN_IGNORE_DIRS, SKILL_GLOBS } from './discovery.js';
import type { RepoTree, TreeEntry } from './repo-tree.js';

/** A skill reached through a link, under the name an agent opens it by. */
export type LinkedSkill = {
  /** The SKILL.md path as the agent sees it, through the link (repo-relative, forward slashes). */
  path: string;
  /** The file that holds the text. */
  source: string;
  /**
   * The real directory the skill's bundled files are in: the link's target for a linked
   * directory, the link's own directory for a linked SKILL.md.
   */
  bundleDir: string;
};

/** Directory entries looked at before the walk stops. */
const MAX_VISITS = 20_000;
/** Directory levels a `**` segment descends. */
const MAX_DEPTH = 8;
/** Links crossed on one path: a chain longer than this is a cycle or a maze, not a skill. */
const MAX_LINKS_PER_PATH = 4;

/** Directories below the root looked into for a nested skill location before that walk stops. */
const MAX_NESTED_DIRS = 20_000;

const IGNORED_DIRS: ReadonlySet<string> = new Set(DISCOVERY_IGNORE_DIRS);

/**
 * The skill locations looked for below the root (#550): the two the load model lists for a
 * working directory inside a package (load-model.ts `listingOwners`) and whose agents follow a
 * linked skill folder, Claude Code and Codex.
 */
export const NESTED_SKILL_LINK_GLOBS: readonly string[] = ['.claude/skills/*/SKILL.md', '.agents/skills/*/SKILL.md'];

/**
 * Directory names the walk for nested skill locations does not enter: the ones the scan's walk
 * for nested memory files skips (dependency and build trees, fixtures, examples, vendored code),
 * so a location is looked for only where a working directory of the load model can be.
 */
const NESTED_SKIP_DIRS: ReadonlySet<string> = new Set([...DISCOVERY_IGNORE_DIRS, ...SCAN_IGNORE_DIRS, ...NESTED_MEMORY_IGNORE_DIRS]);

function join(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`;
}

/** True when `rel` or any ancestor directory matches an `exclude` pattern (glob-ignore semantics). */
function isExcluded(rel: string, exclude: readonly string[]): boolean {
  if (exclude.length === 0) return false;
  const parts = rel.split('/');
  const candidates = [rel];
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    candidates.push(dir, `${dir}/`);
  }
  return candidates.some((c) => micromatch.isMatch(c, [...exclude], { dot: true }));
}

/** The walk that follows links from a skill location's pattern, and what it has found. */
function linkWalk(tree: RepoTree): {
  found: Map<string, LinkedSkill>;
  /** Each SKILL.md the walk reached that is an ordinary file, crossing no link (#551). */
  plain: Set<string>;
  visit: (nameDir: string, realDir: string, segments: readonly string[], links: number, depth: number) => void;
} {
  const found = new Map<string, LinkedSkill>();
  const plain = new Set<string>();
  let visits = 0;

  /** Where the entry `name` of the real directory `realDir` leads when it is a link, else undefined. */
  const linkLanding = (realDir: string, name: string, entry: TreeEntry): { rel: string; isDir: boolean } | undefined => {
    if (entry.isDirectory() && !entry.isSymbolicLink()) return undefined;
    const own = join(realDir, name);
    const landing = tree.lookup(own, { followLinkedFile: true });
    if (landing.state !== 'found') return undefined;
    const rel = tree.relative(landing.path);
    if (rel === own) return undefined; // an ordinary file
    return { rel: rel === '.' ? '' : rel, isDir: landing.isDir };
  };

  const visit = (nameDir: string, realDir: string, segments: readonly string[], links: number, depth: number): void => {
    if (visits > MAX_VISITS) return;
    const listing = tree.entries(realDir === '' ? '.' : realDir);
    if (typeof listing === 'string') return;
    const [segment, ...rest] = segments as [string, ...string[]];

    if (rest.length === 0) {
      // The file itself: `SKILL.md`, a link or reached through one.
      const entry = listing.get(segment);
      if (!entry) return;
      visits++;
      const namePath = join(nameDir, segment);
      const landing = linkLanding(realDir, segment, entry);
      if (landing !== undefined) {
        if (!landing.isDir) found.set(namePath, { path: namePath, source: landing.rel, bundleDir: realDir });
      } else if (links > 0 && !entry.isDirectory()) {
        found.set(namePath, { path: namePath, source: join(realDir, segment), bundleDir: realDir });
      } else if (!entry.isDirectory()) {
        plain.add(namePath);
      }
      return;
    }

    const step = (name: string, entry: TreeEntry, next: readonly string[], nextDepth: number): void => {
      if (++visits > MAX_VISITS || IGNORED_DIRS.has(name)) return;
      const landing = linkLanding(realDir, name, entry);
      if (landing === undefined) {
        if (entry.isDirectory()) visit(join(nameDir, name), join(realDir, name), next, links, nextDepth);
        return;
      }
      if (!landing.isDir || links >= MAX_LINKS_PER_PATH) return;
      // A link into a dependency or build tree is a vendored copy, as for a listed skill.
      if (landing.rel.split('/').some((part) => IGNORED_DIRS.has(part))) return;
      visit(join(nameDir, name), landing.rel, next, links + 1, nextDepth);
    };

    if (segment === '**') {
      visit(nameDir, realDir, rest, links, depth); // `**` matching no directory
      if (depth >= MAX_DEPTH) return;
      for (const name of [...listing.keys()].sort()) step(name, listing.get(name)!, segments, depth + 1);
    } else if (segment === '*') {
      for (const name of [...listing.keys()].sort()) step(name, listing.get(name)!, rest, depth);
    } else {
      const entry = listing.get(segment);
      if (entry) step(segment, entry, rest, depth);
    }
  };

  return { found, plain, visit };
}

/** The links found that the scan policy keeps, in path order. */
function keptLinks(
  found: ReadonlyMap<string, LinkedSkill>,
  policy: { include?: readonly string[]; exclude?: readonly string[] },
): LinkedSkill[] {
  const exclude = policy.exclude ?? [];
  const include = policy.include && policy.include.length > 0 ? [...policy.include] : undefined;
  const out: LinkedSkill[] = [];
  for (const namePath of [...found.keys()].sort()) {
    const skill = found.get(namePath)!;
    if (isExcluded(skill.path, exclude) || isExcluded(skill.source, exclude)) continue;
    if (include && !micromatch.isMatch(skill.path, include, { dot: true })) continue;
    if (skill.source.split('/').some((part) => IGNORED_DIRS.has(part))) continue;
    out.push(skill);
  }
  return out;
}

/**
 * Every skill link at the repository root's skill locations, in path order: each name an agent
 * may open a skill by that is a link or is reached through one, with the file that holds the
 * text. Nothing is left out for being a second name of a skill, so the load model can count the
 * names an agent lists (#545). `exclude` drops a link whose name or source it matches;
 * `include`, when set, bounds the link names.
 */
export function discoverSkillLinks(
  tree: RepoTree,
  policy: { include?: readonly string[]; exclude?: readonly string[] } = {},
): LinkedSkill[] {
  const walk = linkWalk(tree);
  for (const glob of SKILL_GLOBS) walk.visit('', '', glob.split('/'), 0, 0);
  return keptLinks(walk.found, policy);
}

/** What the walk for skill locations below the root finds (#550, #551). */
export type NestedSkills = {
  /** Each skill that is a link or is reached through one, in path order (#550). */
  links: LinkedSkill[];
  /** Each SKILL.md that is an ordinary file, in path order (#551). */
  skills: string[];
};

/**
 * Every skill at a skill location below the root (`pkg/.claude/skills/x`,
 * `pkg/.agents/skills/x`), in path order: the links (#550) and the ordinary files (#551). None
 * is among {@link discoverSkillLinks}'s, which are the root's. The load model counts each, and
 * discovery (ai-config.ts) has each judged once (#553).
 *
 * The directories are walked level by level from the root, in name order, so the locations
 * nearest the root are found first when a very large tree reaches {@link MAX_NESTED_DIRS}. The
 * walk enters ordinary directories only: never a link, a dot-directory or a
 * {@link NESTED_SKIP_DIRS} name, and never an excluded one. At each directory the same link
 * walk as the root's runs from {@link NESTED_SKILL_LINK_GLOBS}, under its own visit budget, so
 * a link is followed inside the repository only and not into a dependency or build tree.
 */
export function discoverNestedSkills(
  tree: RepoTree,
  policy: { include?: readonly string[]; exclude?: readonly string[] } = {},
): NestedSkills {
  const walk = linkWalk(tree);
  const exclude = policy.exclude ?? [];
  const globs = NESTED_SKILL_LINK_GLOBS.map((glob) => glob.split('/'));
  let dirs = 0;
  let frontier: string[] = [''];
  for (let depth = 1; depth <= MAX_DEPTH && frontier.length > 0 && dirs < MAX_NESTED_DIRS; depth++) {
    const next: string[] = [];
    for (const dir of frontier) {
      const listing = tree.entries(dir === '' ? '.' : dir);
      if (typeof listing === 'string') continue;
      for (const name of [...listing.keys()].sort()) {
        const entry = listing.get(name)!;
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        if (name.startsWith('.') || NESTED_SKIP_DIRS.has(name)) continue;
        if (dirs >= MAX_NESTED_DIRS) break;
        dirs++;
        const rel = join(dir, name);
        if (isExcluded(rel, exclude)) continue;
        for (const segments of globs) walk.visit(rel, rel, segments, 0, 0);
        next.push(rel);
      }
    }
    frontier = next;
  }
  const include = policy.include && policy.include.length > 0 ? [...policy.include] : undefined;
  const skills = [...walk.plain]
    .filter((rel) => !isExcluded(rel, exclude) && (!include || micromatch.isMatch(rel, include, { dot: true })))
    .sort();
  return { links: keptLinks(walk.found, policy), skills };
}

/** The skill links of {@link discoverNestedSkills} (#550). */
export function discoverNestedSkillLinks(
  tree: RepoTree,
  policy: { include?: readonly string[]; exclude?: readonly string[] } = {},
): LinkedSkill[] {
  return discoverNestedSkills(tree, policy).links;
}

/**
 * The linked skills of a repository that are judged, in path order.
 *
 * `listed` is every SKILL.md discovery already lists (`AiConfigFiles.allSkills`): a link to one
 * of them is left out, and so is a second link to one file. `links` is the result of
 * {@link discoverSkillLinks}, passed in when the caller already has it.
 */
export function discoverLinkedSkills(
  tree: RepoTree,
  listed: readonly string[],
  policy: { include?: readonly string[]; exclude?: readonly string[] } = {},
  links: readonly LinkedSkill[] = discoverSkillLinks(tree, policy),
): LinkedSkill[] {
  const judged = new Set(listed);
  const out: LinkedSkill[] = [];
  for (const skill of links) {
    // One text is judged once: a listed skill, or an earlier link to the same file, stands for it.
    if (judged.has(skill.path) || judged.has(skill.source)) continue;
    judged.add(skill.path);
    judged.add(skill.source);
    out.push(skill);
  }
  return out;
}
