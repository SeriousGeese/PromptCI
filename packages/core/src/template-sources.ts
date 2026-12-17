/**
 * Per-tool copies rendered from a template in the same repository.
 *
 * A repository that ships an instruction generator (an `init` command that writes the same rule
 * into `.claude/rules/`, `.cursor/rules/` and so on) often commits its own rendered copies next to
 * the template they came from. The copies match each other because the generator writes them, no
 * agent loads two of them, and the place to change the text is the template: reporting the copies
 * as duplicates asks the user to consolidate files their own tool regenerates.
 *
 * The check is evidence-based: a copy counts as rendered only when a file with the same stem under
 * a `template/` or `templates/` directory of the repository holds its text. A hand-kept per-tool
 * mirror has no such source and is still reported.
 */

import * as path from 'node:path';
import type { RepoTree } from './repo-tree.js';

/** Directory names never searched for templates: dependencies, build output, VCS data. */
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'out', 'target', 'coverage', '__pycache__']);
const TEMPLATE_DIR_RE = /^templates?$/i;
/** Bounds on the walk, so a huge repository costs a bounded number of directory reads. */
const MAX_DIRS = 4000;
const MAX_DEPTH = 8;
/** Templates larger than this are not read. */
const MAX_TEMPLATE_BYTES = 512 * 1024;

/** The stem two copies of one rule share: `f2s-task` for `f2s-task.md`, `.mdc` and `.prompt.md`. */
export function ruleStem(filePath: string): string {
  return path.posix
    .basename(filePath.replace(/\\/g, '/'))
    .toLowerCase()
    .replace(/\.(prompt|instructions)\.md$/, '')
    .replace(/\.(md|mdc|markdown|txt)$/, '');
}

/**
 * Text without a leading YAML front matter block. Generators rewrite front matter per tool
 * (`globs` for Cursor, `paths` for Claude Code), so it is no evidence either way.
 */
export function withoutFrontMatter(text: string): string {
  const m = /^\uFEFF?---[^\S\r\n]*\r?\n/.exec(text);
  if (m === null) return text;
  const end = /\r?\n---[^\S\r\n]*(?:\r?\n|$)/.exec(text.slice(m[0].length - 1));
  return end === null ? text : text.slice(m[0].length - 1 + end.index + end[0].length);
}

/** Repo-relative paths of files under template directories, by {@link ruleStem}. */
export type TemplateIndex = ReadonlyMap<string, readonly string[]>;

/**
 * Every file under a `template/` or `templates/` directory, found by a bounded breadth-first walk
 * that skips dot directories and dependency or build folders.
 */
export function indexTemplates(tree: RepoTree): TemplateIndex {
  const index = new Map<string, string[]>();
  const queue: Array<{ rel: string; depth: number; inTemplate: boolean }> = [{ rel: '', depth: 0, inTemplate: false }];
  let visited = 0;
  while (queue.length > 0 && visited < MAX_DIRS) {
    const { rel, depth, inTemplate } = queue.shift()!;
    visited++;
    const listing = tree.entries(rel === '' ? '.' : rel);
    if (typeof listing === 'string') continue;
    for (const [name, entry] of [...listing].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      const child = rel === '' ? name : `${rel}/${name}`;
      if (entry.isDirectory()) {
        if (name.startsWith('.') || SKIP_DIRS.has(name) || depth + 1 > MAX_DEPTH) continue;
        queue.push({ rel: child, depth: depth + 1, inTemplate: inTemplate || TEMPLATE_DIR_RE.test(name) });
      } else if (inTemplate && entry.isFile()) {
        const stem = ruleStem(name);
        const list = index.get(stem) ?? [];
        list.push(child);
        index.set(stem, list);
      }
    }
  }
  return index;
}

/** Share of a copy's sections a template must hold for the copy to count as rendered from it. */
export const RENDERED_SHARE = 0.8;

/**
 * True when a template file with the same stem as `relPath` (and not `relPath` itself) holds at
 * least {@link RENDERED_SHARE} of `texts`, the copy's sections, once normalised with `normalize`.
 * A share rather than all of them, because generators rewrite a little per tool (front matter
 * keys, a file extension in a link) and a committed copy can trail its template by an edit.
 */
export function renderedFromTemplate(
  tree: RepoTree,
  templates: TemplateIndex,
  relPath: string,
  texts: readonly string[],
  normalize: (text: string) => string,
  cache: Map<string, string | null>,
): boolean {
  const wanted = texts.filter((t) => t.length > 0);
  if (wanted.length === 0) return false;
  const candidates = templates.get(ruleStem(relPath)) ?? [];
  for (const candidate of candidates) {
    if (candidate === relPath) continue;
    let body = cache.get(candidate);
    if (body === undefined) {
      const read = tree.readText(candidate, { maxBytes: MAX_TEMPLATE_BYTES });
      body = read.state === 'found' ? normalize(withoutFrontMatter(read.content)) : null;
      cache.set(candidate, body);
    }
    if (body === null) continue;
    const held = wanted.filter((t) => body!.includes(t)).length;
    if (held / wanted.length >= RENDERED_SHARE) return true;
  }
  return false;
}
