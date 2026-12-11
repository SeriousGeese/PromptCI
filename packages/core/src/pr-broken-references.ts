/**
 * Broken references for the instruction-change gate (#397): what a pull request breaks
 * in instruction files it may not even touch.
 *
 * A full scan's dead-reference check asks "does this path exist?", which the text rarely
 * answers (relative to what? made by a script? an example?). A pull request answers it:
 * when it deletes or renames a file, or removes a package script, Makefile target or
 * justfile recipe, and an instruction file on the head ref still points at it, the change
 * itself is the evidence that the reference broke. Only references that resolved on the
 * base ref and do not on the head ref are reported; one already broken on the base is not
 * this change's doing.
 *
 * References are read with the dead-reference detector's extraction (`collectRefs`: links,
 * reference-style definitions, `@path` imports, code spans, layout bullets) and, in a
 * SKILL.md, the skills detector's (`extractFileRefs`, resolved from the skill directory,
 * the plugin root and the repository root). Commands are read with the command-validity
 * detector's extraction (`extractCommands`: shell fences, code spans, "run pnpm x" prose).
 * A reference resolves the way those detectors resolve it: from the instruction file's
 * directory, then the repository root (an import line only from its own directory), and a
 * bare file name in a code span by that name anywhere. It counts as broken by the change
 * only when the path it resolved to is one the change deletes or renames and no other way
 * of resolving it holds on the head ref.
 *
 * Pure: the caller passes the deleted and renamed paths, the head tree's path list and the
 * manifests; nothing is read from disk, and there is no clock or network.
 *
 * Known limits (worded cautiously in every finding):
 *  - without `headPaths`, a bare file name and a directory reference are not checked, and a
 *    file reference counts only when every place it could resolve was deleted or renamed;
 *  - `.gitignore` rules are not read: a reference resolves only through committed paths;
 *  - a directory the change empties is seen only through the files it deletes or renames;
 *  - an instruction file the change moves is read at its new path, so its own relative links
 *    are judged from there (a link that moved with it still resolves);
 *  - a package script is matched by name against the manifest in the command's directory,
 *    the instruction file's directory or any directory above it; commands that pick a
 *    package (`--filter`, `-w`, `-C`, `yarn workspace`) are not read, nor `npm test`-style
 *    built-in forms, nor `pyproject.toml` scripts;
 *  - a Makefile with `include` or computed targets, and a justfile with `import` or `mod`,
 *    are not read for removed targets.
 */

import * as path from 'node:path';
import type { FixEdit, FileType } from './types.js';
import { collectRefs, SKIP_SOURCE_BACKTICK_FILE_TYPES, isRuntimeRooted } from './dead-references.js';
import { extractFileRefs, resolutionCandidates } from './skills-detector.js';
import { extractCommands, BUILTINS_BY_TOOL, BUN_BUILTINS } from './command-validity.js';
import { parseMakefileTargets, makefileDefines } from './makefile.js';
import type { MakefileFacts } from './makefile.js';
import { importingToolFor } from './mirror-import.js';
import { deriveFileType } from './scanner.js';
import { scanFencedLines } from './markdown-fences.js';
import { htmlCommentLines, indentedCodeLines } from './sample-text.js';
import { isAbsoluteAnywhere } from './repo-tree.js';
import { hasTemplateSegment } from './reference-context.js';

/** One file's text at one ref (the gate's `GateFile`). */
type TextFile = { path: string; content: string };
type Gap = { path?: string; reason: string };

/** How a reference is written. Links, live `@path` imports and a skill's own bundled files are followed by tools; the rest (an `@path` mention in a file no tool imports from, a code span, a layout entry) are prose. */
export type BrokenReferenceForm = 'link' | 'import' | 'skill-file' | 'mention' | 'code-span' | 'layout';

export type BrokenReference = {
  /** The instruction file on the head ref that makes the reference. */
  path: string;
  /** Its first line there. */
  line: number;
  /** The reference as written (raw repository text: escape it before rendering). */
  reference: string;
  form: BrokenReferenceForm;
  /** The reference names a directory (or an extension-less path). */
  directory?: true;
  /** The path the reference resolved to on the base ref, which the change deletes or renames. */
  target: string;
  change: 'deleted' | 'renamed';
  /** For a rename: where the target went. */
  newPath?: string;
  /** Every occurrence is sample text (a code fence, an indented block or an HTML comment). */
  inExample?: true;
  /** For a rename: rewrites of every occurrence in this file, when each one can be rewritten exactly. */
  fixEdits?: FixEdit[];
};

export type RemovedCommandTool = 'npm' | 'pnpm' | 'yarn' | 'bun' | 'make' | 'just';

export type RemovedCommand = {
  /** The instruction file on the head ref that names the command. */
  path: string;
  line: number;
  /** The command segment as written (raw repository text: escape it before rendering). */
  command: string;
  tool: RemovedCommandTool;
  /** The script, target or recipe name. */
  name: string;
  /** The manifest that defined it on the base ref and no longer does. */
  manifest: string;
  /** From a shell code fence (a line meant to be run), not a code span or a prose mention. */
  fenced: boolean;
  /** Inside an HTML comment or an indented block. */
  inExample?: true;
};

export type BrokenReferencesInput = {
  /** Head text of every instruction file to read. */
  files: readonly TextFile[];
  /** Which of them are skill files (SKILL.md and the files bundled with it). */
  isSkill: (path: string) => boolean;
  deleted: readonly string[];
  renamed: ReadonlyArray<{ from: string; to: string }>;
  headPaths?: readonly string[];
  manifests?: { base: readonly TextFile[]; head: readonly TextFile[] };
  incomplete: Gap[];
};

/** Past this many head paths the tree is not indexed, and the path half is reported as incomplete. */
export const MAX_HEAD_PATHS = 500_000;
/** Past this many deleted plus renamed paths, the path half is reported as incomplete. */
export const MAX_GONE_PATHS = 50_000;

const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const clean = (p: string) => p.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');

/** `base` joined with `ref`, normalized, or undefined when it climbs out of the repository or names the root. */
function joinWithin(base: string, ref: string): string | undefined {
  const joined = path.posix.normalize(path.posix.join(base || '.', ref)).replace(/\/+$/, '');
  if (joined === '.' || joined === '' || joined === '..' || joined.startsWith('../')) return undefined;
  return joined;
}

type Gone = { change: 'deleted' | 'renamed'; to?: string };

type HeadIndex = { files: Set<string>; dirs: Set<string>; names: Set<string>; list: readonly string[] };

function indexHead(paths: readonly string[]): HeadIndex {
  const files = new Set<string>();
  const dirs = new Set<string>();
  const names = new Set<string>();
  for (const raw of paths) {
    const p = clean(raw);
    files.add(p);
    names.add(p.slice(p.lastIndexOf('/') + 1));
    for (let at = p.indexOf('/'); at !== -1; at = p.indexOf('/', at + 1)) dirs.add(p.slice(0, at));
  }
  return { files, dirs, names, list: [...files] };
}

/** Per line (1-based index - 1): inside a code fence, an indented code block or an HTML comment. */
function exampleLines(content: string): boolean[] {
  const fences = scanFencedLines(content);
  const indented = indentedCodeLines(content);
  const comments = htmlCommentLines(content);
  return fences.map((f, i) => f.inFence || indented[i] === true || comments[i] === true);
}

/** Exactly one occurrence of `needle` in `hay`. */
const once = (hay: string, needle: string) => {
  const first = hay.indexOf(needle);
  return first !== -1 && hay.indexOf(needle, first + 1) === -1;
};

/** A path that can go into a link target or a code span as written: no space, bracket, backtick or angle bracket. */
const PLAIN_PATH_RE = /^[^\s()<>`[\]]+$/;

type Occurrence = {
  file: string;
  fileDir: string;
  line: number;
  /** The reference, fragment and title stripped. */
  ref: string;
  form: BrokenReferenceForm;
  /** Candidates in lookup order; empty for a bare name (looked up by name). */
  candidates: string[];
  bareName: boolean;
  directory: boolean;
  /** Code span or layout path: may also resolve as a suffix of a longer path (a package-relative path). */
  prose: boolean;
  inExample: boolean;
  /** Text on the line that is the reference, and how to rewrite it for a new path; undefined when it cannot be rewritten. */
  rewrite?: (to: string) => { find: string; replace: string } | undefined;
};

/** The written form of `newRef` for a reference that resolved through `hit` from `fileDir`. */
function writtenFor(written: string, hit: string, fileDir: string, to: string, bareName: boolean, directory: boolean): string {
  if (bareName) return to.slice(to.lastIndexOf('/') + 1);
  const viaFileDir = fileDir !== '' && joinWithin(fileDir, written) === hit;
  let out = viaFileDir ? path.posix.relative(fileDir, to) : to;
  if (written.startsWith('./') && !out.startsWith('.')) out = `./${out}`;
  if (directory && written.endsWith('/')) out = `${out}/`;
  return out;
}

function occurrencesIn(file: TextFile, isSkill: boolean): Occurrence[] {
  const out: Occurrence[] = [];
  const fileDir = path.posix.dirname(file.path) === '.' ? '' : path.posix.dirname(file.path);
  const lines = file.content.split('\n');
  const example = exampleLines(file.content);
  const lineAt = (n: number) => (lines[n - 1] ?? '').replace(/\r$/, '');

  if (isSkill && /(?:^|\/)SKILL\.md$/.test(file.path)) {
    for (const { ref, line } of extractFileRefs(file.content)) {
      if (isRuntimeRooted(ref) || /^\/?\.git\//.test(ref) || hasTemplateSegment(ref)) continue;
      const raw = resolutionCandidates(fileDir || '.', ref);
      if (!raw) continue;
      const candidates = [...new Set(raw.map((c) => joinWithin('', c.replace(/^\//, ''))).filter((c): c is string => c !== undefined))];
      const text = lineAt(line);
      const asLink = text.includes(`](${ref}`) || text.includes(`](<${ref}`);
      const local = candidates[0] !== undefined && fileDir !== '' && candidates[0].startsWith(`${fileDir}/`);
      out.push({
        file: file.path,
        fileDir,
        line,
        ref,
        form: local ? 'skill-file' : asLink ? 'link' : 'code-span',
        candidates,
        bareName: false,
        directory: false,
        prose: !asLink,
        inExample: example[line - 1] === true,
        rewrite: (fresh) => {
          if (!PLAIN_PATH_RE.test(fresh)) return undefined;
          for (const [find, replace] of [
            [`](${ref})`, `](${fresh})`],
            [`](${ref}#`, `](${fresh}#`],
            [`\`${ref}\``, `\`${fresh}\``],
          ] as const) {
            if (once(text, find)) return { find, replace };
          }
          return undefined;
        },
      });
    }
    return out;
  }

  const fileType: FileType = deriveFileType(file.path);
  const refs = collectRefs(file.content, {
    skipSourceBackticks: SKIP_SOURCE_BACKTICK_FILE_TYPES.has(fileType),
    importFile: importingToolFor(file.path) !== undefined,
  });
  for (const r of refs) {
    const ref = r.ref.replace(/\\/g, '/');
    if (!ref || isRuntimeRooted(ref) || isAbsoluteAnywhere(ref) || ref.startsWith('~') || hasTemplateSegment(ref)) continue;
    const directory = r.kind === 'rootedPath' || r.kind === 'linkPath';
    const bareName = r.codeSpan === true && !ref.includes('/');
    const bases = r.importLine ? [fileDir] : [fileDir, ''];
    const candidates = bareName ? [] : [...new Set(bases.map((b) => joinWithin(b, ref)).filter((c): c is string => c !== undefined))];
    if (!bareName && candidates.length === 0) continue;
    const form: BrokenReferenceForm =
      // A directory code span (`src/api/`) carries no codeSpan flag; its evidence is the span.
      r.importLine ? 'import' : r.atRef ? 'mention' : r.codeSpan || r.evidence.startsWith('`') ? 'code-span' : r.linkRaw !== undefined || r.evidence.startsWith('[') ? 'link' : 'layout';
    const text = lineAt(r.line);
    const inExample = r.inCodeContext === true || example[r.line - 1] === true;
    let rewrite: Occurrence['rewrite'];
    if (form === 'link' && r.linkRaw !== undefined) {
      const raw = r.linkRaw;
      const hash = raw.indexOf('#');
      const target = hash === -1 ? raw : raw.slice(0, hash);
      const fragment = hash === -1 ? '' : raw.slice(hash);
      // Only a plain target the reference is exactly (no title, no angle brackets).
      if (target === r.ref && PLAIN_PATH_RE.test(raw)) {
        rewrite = (fresh) => (PLAIN_PATH_RE.test(fresh) && once(text, `](${raw})`) ? { find: `](${raw})`, replace: `](${fresh}${fragment})` } : undefined);
      }
    } else if (form === 'code-span') {
      const written = r.evidence.slice(1, -1);
      const at = written.startsWith('@') ? '@' : '';
      if (written.slice(at.length) === r.ref) {
        rewrite = (fresh) => (PLAIN_PATH_RE.test(fresh) && once(text, `\`${written}\``) ? { find: `\`${written}\``, replace: `\`${at}${fresh}\`` } : undefined);
      }
    } else if (form === 'import' || form === 'mention') {
      const find = `@${r.ref}`;
      rewrite = (fresh) => {
        if (!PLAIN_PATH_RE.test(fresh) || !once(text, find)) return undefined;
        // The next character must end the path: `@docs/a.md` is not `@docs/a.md.bak`.
        const after = text[text.indexOf(find) + find.length];
        return after === undefined || /[\s,;:)\]'"`]/.test(after) ? { find, replace: `@${fresh}` } : undefined;
      };
    }
    out.push({ file: file.path, fileDir, line: r.line, ref, form, candidates, bareName, directory, prose: form === 'mention' || form === 'code-span' || form === 'layout', inExample, rewrite });
  }
  return out;
}

type Hit = { target: string; gone: Gone; newPath?: string };

/**
 * What the reference resolved to on the base ref among the paths the change removes, when
 * it no longer resolves on the head ref; undefined when it still resolves, or never
 * resolved to a removed path.
 */
/** The removed paths, sorted, with the directories above them and their file names, for lookups instead of scans. */
type GoneIndex = { list: readonly string[]; dirs: Set<string>; byName: Map<string, string[]> };

function indexGone(gone: Map<string, Gone>): GoneIndex {
  const list = [...gone.keys()].sort();
  const dirs = new Set<string>();
  const byName = new Map<string, string[]>();
  for (const p of list) {
    for (let at = p.indexOf('/'); at !== -1; at = p.indexOf('/', at + 1)) dirs.add(p.slice(0, at));
    const name = p.slice(p.lastIndexOf('/') + 1);
    byName.set(name, [...(byName.get(name) ?? []), p]);
  }
  return { list, dirs, byName };
}

function judge(o: Occurrence, gone: Map<string, Gone>, removed: GoneIndex, head: HeadIndex | undefined): Hit | undefined {
  if (o.bareName) {
    if (!head) return undefined;
    const name = o.ref;
    const hits = removed.byName.get(name) ?? [];
    if (hits.length === 0 || head.names.has(name)) return undefined;
    const target = hits[0]!;
    const g = gone.get(target)!;
    // A bare name points at that name wherever it is: the fix names the new file only when one file went.
    return { target, gone: g, ...(hits.length === 1 && g.to ? { newPath: g.to } : {}) };
  }
  if (o.directory) {
    if (!head) return undefined;
    // Cheap test first: only a directory something was removed from can have broken.
    const unders = o.candidates.map((cand) => (removed.dirs.has(cand) ? removed.list.filter((g) => g.startsWith(`${cand}/`)) : []));
    if (unders.every((u) => u.length === 0)) return undefined;
    for (const cand of o.candidates) {
      if (head.dirs.has(cand) || head.files.has(cand)) return undefined;
      // `src/lib/db` names `src/lib/db.ts` (a module path).
      if (!o.ref.endsWith('/') && head.list.some((p) => p.startsWith(`${cand}.`) && !p.slice(cand.length + 1).includes('/'))) return undefined;
    }
    for (const [i, cand] of o.candidates.entries()) {
      const under = unders[i]!;
      if (under.length === 0) continue;
      // Renamed as a whole when every file under it went to one new directory, keeping its place below it.
      const moved = under.map((g) => {
        const to = gone.get(g)!.to;
        const rest = g.slice(cand.length);
        return to !== undefined && to.endsWith(rest) ? to.slice(0, to.length - rest.length) : undefined;
      });
      const newDir = moved.every((m) => m !== undefined && m === moved[0]) ? moved[0] : undefined;
      return { target: cand, gone: newDir ? { change: 'renamed', to: newDir } : { change: 'deleted' }, ...(newDir ? { newPath: newDir } : {}) };
    }
    return undefined;
  }
  const hit = o.candidates.find((c) => gone.has(c));
  if (hit === undefined) return undefined;
  if (head) {
    if (o.candidates.some((c) => head.files.has(c))) return undefined;
    // A code-span path written relative to a package (`cli/parser.py` for `pkg/src/cli/parser.py`): the scan resolves it as a suffix.
    if (o.prose && o.ref.replace(/^\.\//, '').includes('/')) {
      const suffix = `/${o.ref.replace(/^\.\//, '')}`;
      if (head.list.some((p) => p.endsWith(suffix))) return undefined;
    }
  } else if (!o.candidates.every((c) => gone.has(c))) {
    // No head listing: another candidate may still exist, so only a reference with nowhere else to go counts.
    return undefined;
  }
  const g = gone.get(hit)!;
  return { target: hit, gone: g, ...(g.to ? { newPath: g.to } : {}) };
}

/** References on the head ref to paths the change deletes or renames. */
export function brokenReferences(input: BrokenReferencesInput): BrokenReference[] {
  const gone = new Map<string, Gone>();
  for (const p of input.deleted) gone.set(clean(p), { change: 'deleted' });
  for (const r of input.renamed) gone.set(clean(r.from), { change: 'renamed', to: clean(r.to) });
  if (gone.size === 0) return [];
  if (gone.size > MAX_GONE_PATHS) {
    input.incomplete.push({ reason: `The change deletes or renames ${gone.size} paths, over ${MAX_GONE_PATHS}, so references to them were not checked` });
    return [];
  }
  if (input.headPaths && input.headPaths.length > MAX_HEAD_PATHS) {
    input.incomplete.push({ reason: `The head tree lists ${input.headPaths.length} paths, over ${MAX_HEAD_PATHS}, so references to deleted or renamed files were not checked` });
    return [];
  }
  // A renamed path's new name, and anything the head lists, is there: the head listing wins over the change lists.
  const head = input.headPaths ? indexHead(input.headPaths) : undefined;
  if (head) for (const p of [...gone.keys()]) if (head.files.has(p)) gone.delete(p);
  const removed = indexGone(gone);

  const groups = new Map<string, { first: BrokenReference; edits: FixEdit[]; editable: boolean; example: boolean }>();
  for (const file of [...input.files].sort((a, b) => byString(a.path, b.path))) {
    for (const o of occurrencesIn(file, input.isSkill(file.path))) {
      const hit = judge(o, gone, removed, head);
      if (!hit) continue;
      // One finding per file, reference, form and target: a link and a code span to the same file block differently.
      const key = `${o.file}\u0000${o.ref}\u0000${o.form}\u0000${hit.target}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          first: {
            path: o.file,
            line: o.line,
            reference: o.ref,
            form: o.form,
            ...(o.directory ? { directory: true as const } : {}),
            target: hit.target,
            change: hit.gone.change,
            ...(hit.newPath ? { newPath: hit.newPath } : {}),
          },
          edits: [],
          editable: hit.newPath !== undefined,
          example: true,
        };
        groups.set(key, group);
      }
      if (o.line < group.first.line) group.first.line = o.line;
      group.example &&= o.inExample;
      // Sample text is reported but never rewritten: editing an example changes what it says.
      if (group.editable && hit.newPath !== undefined && !o.inExample && o.rewrite) {
        const fresh = writtenFor(o.ref, hit.target, o.fileDir, hit.newPath, o.bareName, o.directory);
        const edit = o.rewrite(fresh);
        if (edit && edit.find !== edit.replace) {
          if (!group.edits.some((e) => e.line === o.line && e.find === edit.find)) group.edits.push({ filePath: o.file, line: o.line, ...edit });
        } else group.editable = false;
      } else group.editable = false;
    }
  }
  const out: BrokenReference[] = [];
  for (const g of groups.values()) {
    out.push({
      ...g.first,
      ...(g.example ? { inExample: true as const } : {}),
      ...(g.editable && g.edits.length > 0 ? { fixEdits: g.edits.sort((a, b) => a.line - b.line) } : {}),
    });
  }
  return out.sort((a, b) => byString(a.path, b.path) || a.line - b.line || byString(a.reference, b.reference));
}

// ── Removed commands ──────────────────────────────────────────────────────────

type ManifestKind = 'scripts' | 'make' | 'just';

const MANIFEST_RE = /(?:^|\/)(package\.json|GNUmakefile|makefile|Makefile|justfile|Justfile|\.justfile)$/;

/** Which kind of manifest a path is, if any. */
export function manifestKind(p: string): ManifestKind | undefined {
  const name = MANIFEST_RE.exec(p)?.[1];
  if (name === undefined) return undefined;
  return name === 'package.json' ? 'scripts' : /akefile$/.test(name) ? 'make' : 'just';
}

type Names = { kind: ManifestKind; names: Set<string>; make?: MakefileFacts };

/** The justfile recipes and aliases a justfile defines, or undefined when it imports more (`import`, `mod`). */
function justRecipes(content: string): Set<string> | undefined {
  const names = new Set<string>();
  for (const raw of content.split(/\r?\n/)) {
    if (/^(?:import|mod)\b/.test(raw)) return undefined;
    const alias = /^alias\s+([A-Za-z_][\w-]*)\s*:=/.exec(raw);
    if (alias) {
      names.add(alias[1]!);
      continue;
    }
    // `name arg="x":`, `@name:`; not `x := y` (an assignment).
    const recipe = /^@?([A-Za-z_][\w-]*)\b[^:\n]*?:(?!=)/.exec(raw);
    if (recipe && !/^(?:set|export)\b/.test(raw)) names.add(recipe[1]!);
  }
  return names;
}

/** The names a manifest defines; a string says why it could not be read. */
function namesOf(p: string, content: string): Names | string {
  const kind = manifestKind(p)!;
  if (kind === 'scripts') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content.replace(/^\uFEFF/, ''));
    } catch {
      return `${p} is not valid JSON, so its removed scripts were not checked`;
    }
    const scripts = (parsed as { scripts?: unknown } | null)?.scripts;
    return { kind, names: new Set(scripts && typeof scripts === 'object' && !Array.isArray(scripts) ? Object.keys(scripts) : []) };
  }
  if (kind === 'make') {
    const facts = parseMakefileTargets(content, p);
    // Targets it cannot list (an include, a computed name) may still be defined: nothing to compare.
    return facts.unverifiable ? '' : { kind, names: new Set(facts.targets), make: facts };
  }
  const recipes = justRecipes(content);
  return recipes ? { kind, names: recipes } : '';
}

type Removed = { manifest: string; dir: string; kind: ManifestKind; name: string };

const TOOL_KIND: Record<RemovedCommandTool, ManifestKind> = { npm: 'scripts', pnpm: 'scripts', yarn: 'scripts', bun: 'scripts', make: 'make', just: 'just' };

/** Options that send a command to another directory, file or package: not read. */
const ELSEWHERE_RE =
  /^(?:-C.*|-f.*|-w|-F|-r|-d|-g|--(?:workspaces?|prefix|dir|directory|cwd|filter|recursive|file|makefile|justfile|working-directory|global|global-dir)(?:=.*)?)$/;

const TRAILING_RE = /["'`)\]},.;:!?]+$/;

/** The tool and the names a command runs, when it is one this check reads. */
function commandNames(text: string): { tool: RemovedCommandTool; names: string[] } | undefined {
  const parts = text.trim().split(/\s+/);
  while (parts.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(parts[0]!)) parts.shift();
  const tool = parts[0] as RemovedCommandTool;
  if (!['npm', 'pnpm', 'yarn', 'bun', 'make', 'just'].includes(tool)) return undefined;
  if (parts.some((p, i) => i > 0 && ELSEWHERE_RE.test(p))) return undefined;
  const args = parts.slice(1).filter((p) => !p.startsWith('-'));
  const name = (token: string | undefined) => {
    const n = (token ?? '').replace(TRAILING_RE, '').replace(/^["'`(]+/, '');
    return /^[\w:.@/+-]+$/.test(n) && !/[<>{}$*?]/.test(n) ? n : undefined;
  };
  if (tool === 'make') {
    const targets = args.filter((a) => !a.includes('=')).map(name).filter((n): n is string => n !== undefined);
    return targets.length > 0 ? { tool, names: targets } : undefined;
  }
  const sub = args[0];
  if (sub === undefined) return undefined;
  if (tool === 'just') {
    const n = name(sub);
    return n ? { tool, names: [n] } : undefined;
  }
  if (tool === 'yarn' && sub === 'workspace') return undefined;
  let n: string | undefined;
  if (sub === 'run' || sub === 'run-script') n = name(args[1]);
  else if (tool === 'npm') return undefined; // A bare `npm <x>` is an npm command (the detector's rule).
  else if (tool === 'bun' ? BUN_BUILTINS.has(sub) : BUILTINS_BY_TOOL[tool].has(sub)) return undefined;
  else n = name(sub);
  // `bun run ./x.ts` runs a file.
  if (n === undefined || (tool === 'bun' && (n.includes('/') || /\.[cm]?[jt]sx?$/.test(n)))) return undefined;
  return { tool, names: [n] };
}

/** Directories a command may run in: its `cd`, or the instruction file's directory and every one above it. */
function commandDirs(cwd: string | undefined, fileDir: string): string[] {
  if (cwd !== undefined && cwd !== '.') return [cwd];
  const dirs = ['.'];
  if (fileDir !== '') {
    const parts = fileDir.split('/');
    for (let i = 1; i <= parts.length; i++) dirs.push(parts.slice(0, i).join('/'));
  }
  return dirs;
}

/** Commands on the head ref that run a script, target or recipe the change removes. */
export function removedCommands(input: BrokenReferencesInput): RemovedCommand[] {
  const manifests = input.manifests;
  if (!manifests) return [];
  const gone = new Set([...input.deleted, ...input.renamed.map((r) => r.from)].map(clean));
  const headBy = new Map<string, string>();
  for (const f of manifests.head) if (manifestKind(clean(f.path))) headBy.set(clean(f.path), f.content);
  const read = (p: string, content: string): Names | undefined => {
    const n = namesOf(p, content);
    if (typeof n === 'string') {
      if (n !== '') input.incomplete.push({ path: p, reason: n });
      return undefined;
    }
    return n;
  };

  const removed: Removed[] = [];
  for (const f of manifests.base) {
    const p = clean(f.path);
    if (!manifestKind(p)) continue;
    const before = read(p, f.content);
    if (!before) continue;
    const headText = headBy.get(p);
    if (headText === undefined && !gone.has(p)) {
      input.incomplete.push({ path: p, reason: `${p} has base text but no head text and is not deleted or renamed, so its removed scripts were not checked` });
      continue;
    }
    const after = headText === undefined ? { kind: before.kind, names: new Set<string>() } : read(p, headText);
    if (!after) continue;
    const dir = path.posix.dirname(p);
    for (const name of [...before.names].sort()) if (!after.names.has(name)) removed.push({ manifest: p, dir, kind: before.kind, name });
  }
  if (removed.length === 0) return [];

  // Still defined somewhere on the head ref: another package, another Makefile, a pattern rule.
  const headNames: Names[] = [];
  for (const [p, content] of headBy) {
    const n = namesOf(p, content);
    if (typeof n !== 'string') headNames.push(n);
  }
  const stillDefined = (kind: ManifestKind, name: string) =>
    headNames.some((h) => h.kind === kind && (h.names.has(name) || (h.make !== undefined && makefileDefines(h.make, name))));

  const out: RemovedCommand[] = [];
  const seen = new Set<string>();
  for (const file of [...input.files].sort((a, b) => byString(a.path, b.path))) {
    const fileDir = path.posix.dirname(file.path) === '.' ? '' : path.posix.dirname(file.path);
    const indented = indentedCodeLines(file.content);
    const comments = htmlCommentLines(file.content);
    for (const cmd of extractCommands(file.content)) {
      if (cmd.cwd === null) continue;
      const parsed = commandNames(cmd.text);
      if (!parsed) continue;
      const dirs = new Set(commandDirs(cmd.cwd, fileDir));
      for (const name of parsed.names) {
        const hit = removed.find((r) => r.kind === TOOL_KIND[parsed.tool] && r.name === name && dirs.has(r.dir));
        if (!hit || stillDefined(hit.kind, name)) continue;
        const key = `${file.path}\u0000${parsed.tool}\u0000${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const example = comments[cmd.line - 1] === true || (!cmd.fenced && indented[cmd.line - 1] === true);
        out.push({
          path: file.path,
          line: cmd.line,
          command: cmd.text,
          tool: parsed.tool,
          name,
          manifest: hit.manifest,
          fenced: cmd.fenced === true,
          ...(example ? { inExample: true as const } : {}),
        });
      }
    }
  }
  return out.sort((a, b) => byString(a.path, b.path) || a.line - b.line || byString(a.name, b.name));
}
