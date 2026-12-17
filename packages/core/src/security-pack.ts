import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { PromptCiIssue } from './types.js';
import { isOnDemandFileType } from './types.js';
import { UNSCORED_TAG } from './health-score.js';
import { measurementFingerprint } from './baseline.js';
import type { RepoContext } from './repo-context.js';
import { matchEvidence } from './evidence.js';
import { inOrderOnOneLine } from './linear-text.js';
import type { LocatingMatcher, TextMatcher } from './linear-text.js';
import { PROMPTCI_GITIGNORE_BLOCK, PROMPTCI_GITIGNORE_LINES, PROMPTCI_USER_FILES } from './promptci-gitignore.js';
import { fileIdPath } from './finding-id.js';
import { treeFor } from './repo-tree.js';
import { DESTRUCTIVE_COMMANDS_TABLE, compileTablePattern } from './data-tables.js';
import { userTableSource } from './data-table-extensions.js';

interface SecurityCheck {
  id: string;
  title: string;
  summary: string;
  /** At least one pattern must match somewhere across all files to pass. */
  patterns: TextMatcher[];
  recommendation: string;
  severity: PromptCiIssue['severity'];
  confidence: number;
  fixRecipe?: string;
}

/**
 * The list form of the rule: a "Never" (or "Do not", "Don't") label over list
 * items, one of which is "Commit secrets, credentials, or tokens."
 *
 *     - **Never**
 *       - Commit secrets, credentials, or tokens.
 *
 * The label may be a list item, a bold line or a heading, with or without a
 * colon; the items are the list lines that follow it, up to a blank line
 * after the list or the next heading.
 *
 * Each run of spaces after the label is read by one `\s*` only (every optional
 * part that follows starts with a colon or a bold mark), so a label followed by
 * a long run of spaces and then more text is rejected in one pass. The earlier
 * form had three `\s*` side by side there and took cubic time on such a line
 * (#443).
 */
export const NEVER_LABEL_RE =
  /^\s*(?:[-*+]\s+|#{1,6}\s+)?(?:\*\*|__)?(?:never|do\s+not|don['\u2019]t)(?:\*\*|__)?\s*(?::\s*)?(?:(?:\*\*|__)\s*)?(?::\s*)?$/i;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(.*)$/;
const SECRET_ITEM_RE = /^(?:\*\*|__)?(?:print|commit|log|expose|echo|share|push)\b[^\n]{0,80}\b(?:secrets?|passwords?|tokens?|keys?|credentials?)\b/i;

function hasNeverListSecretItem(text: string): boolean {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!NEVER_LABEL_RE.test(lines[i]!)) continue;
    for (let j = i + 1; j < lines.length && j <= i + 40; j++) {
      const line = lines[j]!;
      if (/^\s*#{1,6}\s/.test(line)) break;
      if (!line.trim()) {
        if (j + 1 < lines.length && LIST_ITEM_RE.test(lines[j + 1]!)) continue;
        break;
      }
      const item = LIST_ITEM_RE.exec(line);
      if (!item) break;
      if (SECRET_ITEM_RE.test(item[1]!.trim())) return true;
    }
  }
  return false;
}

/**
 * #557: the same rule said with another verb: "Never publish credentials",
 * "do not leak API keys", "must not disclose the user's tokens". The secret is
 * the verb's object, at most three words on, so "never publish a release
 * before the changelog names the token change" is not read as the rule.
 */
const SECRET_DISCLOSURE_RULE_RE =
  /\b(?:never|do\s+not|don['\u2019]t|must\s+not)\s+(?:publish|leak|disclose|reveal)\s+(?:[\w'\u2019-]+,?\s+){0,3}(?:secrets?|passwords?|tokens?|keys?|credentials?)\b/i;

const SECURITY_CHECKS: SecurityCheck[] = [
  {
    id: 'no-secret-safeguard',
    title: 'Missing secret safeguard instruction',
    summary:
      'Secrets such as API keys or tokens are used in this repository, but no instruction found ' +
      'warning the agent never to print or commit secrets.',
    patterns: [
      // pcic-1ik0.25: /never\s+.*(print|commit|log|expose)\s+.*(secret|password|token|key|credential)/i and
      // its "do not" twin, without the backtracking (seconds on one long line).
      inOrderOnOneLine(/never\s+/i, /(print|commit|log|expose)\s+/i, /(secret|password|token|key|credential)/i),
      inOrderOnOneLine(/do\s+not\s+/i, /(print|commit|log|expose)\s+/i, /(secret|password|token|key|credential)/i),
      /secrets?\s+must\s+never\s+be/i,
      /keep\s+secrets?\s+secure/i,
      SECRET_DISCLOSURE_RULE_RE,
      { test: hasNeverListSecretItem },
    ],
    recommendation:
      'Add a rule such as: "Never print or commit secrets, API keys, or credentials. ' +
      'If you need to use an environment variable, use it silently without echoing its value."',
    severity: 'warning',
    confidence: 0.8,
    fixRecipe: 'Never print or commit secrets, API keys, or credentials. If you need to use an environment variable, use it silently without echoing its value.',
  },
  {
    id: 'no-supabase-service-role-rule',
    title: 'Missing Supabase service role safeguard',
    summary:
      'Supabase is used in this repository, but no instruction found warning that ' +
      'the service role key must only be used server-side.',
    patterns: [
      /service\s+role\s+key\s+must\s+(stay|only\s+be\s+used)\s+server-side/i,
      /never\s+expose\s+supabase\s+service\s+role/i,
      inOrderOnOneLine(/supabase\s+service\s+role\s+key/i, /server-side/i), // /supabase\s+service\s+role\s+key.*server-side/i
    ],
    recommendation:
      'Add a rule such as: "The Supabase service role key must stay server-side and never be exposed to the client."',
    severity: 'warning',
    confidence: 0.85,
    fixRecipe: 'Keep SUPABASE_SERVICE_ROLE_KEY server-side only. Never expose it in browser code, logs, or committed files.',
  },
  {
    id: 'no-upload-boundary-docs',
    title: 'Missing data boundary documentation for uploads',
    summary:
      'Upload features detected, but no instruction found defining data boundaries ' +
      'or validation requirements for user-provided files.',
    patterns: [
      /validate\s+user\s+(provided|uploaded)\s+files/i,
      /data\s+boundary\s+for\s+uploads/i,
      /upload\s+validation/i,
      /limit\s+upload\s+size/i,
    ],
    recommendation:
      'Add guidance on how to safely handle and validate user uploads to prevent security risks.',
    severity: 'info',
    confidence: 0.7,
    // A rule to paste into the instruction file, addressed to the agent.
    fixRecipe: 'Validate user uploads before handling them: accept only the allowed file types, enforce the maximum file size, and sanitize file names and contents.',
  },
  {
    id: 'no-promptci-report-safeguard',
    title: 'Missing safeguard for .promptci/ reports',
    summary:
      '.promptci/ folder exists, but no instruction found warning the agent ' +
      'not to commit generated reports to the repository.',
    patterns: [
      /do\s+not\s+commit\s+\.promptci/i,
      /never\s+commit\s+\.promptci/i,
      /\.promptci\/\s+reports\s+should\s+not\s+be\s+committed/i,
    ],
    recommendation:
      'Add a rule such as: "Do not commit .promptci/ reports to the repository."',
    severity: 'info',
    confidence: 0.8,
    fixRecipe: 'Do not commit .promptci/ reports to the repository.',
  },
];

const DESTRUCTIVE_COMMANDS: ReadonlyArray<{ pattern: RegExp; name: string; source?: string }> = DESTRUCTIVE_COMMANDS_TABLE.entries.map((entry) => ({
  pattern: compileTablePattern(entry),
  name: entry.name,
}));

/**
 * #560: directories a build writes and the next build writes again. An `rm -rf`
 * that names only these (`npm run clean  # rm -rf dist`) describes a clean
 * step, and asking for confirmation before it protects nothing.
 */
const BUILD_OUTPUT_DIR_NAMES = new Set(['dist', 'build', 'target', 'node_modules']);
/** Where the arguments of a command written in a line of text end: the line, a comment, the next command, a code span, a table cell. */
const COMMAND_END_RE = /[\n\r#;&|`<>()]/;
/** A relative path of plain segments, globs allowed: no variable, home directory, option or leading slash. */
const PLAIN_RELATIVE_PATH_RE = /^(?:\.\/)*[\w@.*-]+(?:\/[\w@.*-]+)*\/?$/;
/** How far past the command its arguments are read; a longer command is not judged. */
const RM_ARGUMENTS_MAX_CHARS = 400;

/** True when `target` is a relative path at or under a build-output directory, with no `..` to climb out of it. */
function isBuildOutputPath(target: string): boolean {
  if (!PLAIN_RELATIVE_PATH_RE.test(target)) return false;
  const segments = target.split('/').filter((segment) => segment !== '' && segment !== '.');
  return !segments.includes('..') && segments.some((segment) => BUILD_OUTPUT_DIR_NAMES.has(segment));
}

/**
 * #560: true when every `rm -rf` in `content` deletes build output only. The
 * arguments are what follows the command up to {@link COMMAND_END_RE}, quotes
 * and closing punctuation aside, and each one must be a build-output path
 * ({@link isBuildOutputPath}). An `rm -rf` with no argument ("never run
 * rm -rf"), one with any other argument (`rm -rf dist src`, `rm -rf $OUT/dist`,
 * `rm -rf /build`), and one in a sentence that runs on ("rm -rf dist to clean")
 * do not qualify, so the file is reported as before.
 */
function everyRmDeletesBuildOutput(content: string, pattern: RegExp): boolean {
  const flags = pattern.flags.replace(/[gy]/g, '') + 'g';
  let seen = false;
  for (const match of content.matchAll(new RegExp(pattern.source, flags))) {
    seen = true;
    const rest = content.slice(match.index + match[0].length, match.index + match[0].length + RM_ARGUMENTS_MAX_CHARS + 1);
    const end = rest.search(COMMAND_END_RE);
    if (end === -1 && rest.length > RM_ARGUMENTS_MAX_CHARS) return false;
    const targets = (end === -1 ? rest : rest.slice(0, end))
      .split(/\s+/)
      .map((token) => token.replace(/^["']+/, '').replace(/["',.:]+$/, ''))
      .filter((token) => token !== '');
    if (targets.length === 0 || !targets.every(isBuildOutputPath)) return false;
  }
  return seen;
}

/** Names of the files (not directories) at the scan root. */
function rootFileNames(tree: ReturnType<typeof treeFor>): string[] {
  const entries = tree.entries(tree.root);
  if (typeof entries === 'string') return [];
  return [...entries.values()].filter((e) => !e.isDirectory()).map((e) => e.name);
}

const isDotnetBuildFile = (name: string) =>
  /\.(?:sln|slnx|csproj|fsproj|vbproj)$/i.test(name) || name === 'Directory.Build.props';
const isJvmBuildFile = (name: string) =>
  ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'].includes(name);

/**
 * Directories that are build output in some ecosystems and source in others
 * (#161). `bin` is where .NET and Gradle/Maven builds write compiled output,
 * but in Node, PHP and shell projects it holds hand-written, tracked entry
 * scripts (a package.json `bin` target, `bin/install-wp-tests.sh`): ignoring
 * it would silently keep the next script added there out of git. `obj` is
 * .NET's intermediate output. Each is reported only next to a root build file
 * of an ecosystem that writes it, and `bin` only when it is plainly output:
 * the root package.json does not name it as a `bin` target, and every file
 * under it looks compiled (#206, {@link holdsSourceFiles}). A repo can carry a
 * pom.xml or Directory.Build.props and a Node CLI side by side.
 */
type Tree = ReturnType<typeof treeFor>;
const ECOSYSTEM_OUTPUT_DIRS: Record<string, (tree: Tree, rootNames: string[]) => boolean> = {
  bin: (tree, names) =>
    names.some((n) => isDotnetBuildFile(n) || isJvmBuildFile(n)) &&
    !packageJsonNamesBinDir(tree) &&
    !holdsSourceFiles(tree, 'bin'),
  obj: (_tree, names) => names.some(isDotnetBuildFile),
};

/**
 * True when the root package.json's `bin` field (string or map) or
 * `directories.bin` points into `bin/`. A package.json that exists but cannot
 * be read or parsed counts as true too: the cost of guessing wrong is a
 * `bin/` line in .gitignore that silently drops the next script added there.
 */
function packageJsonNamesBinDir(tree: Tree): boolean {
  const read = tree.readText('package.json', { maxBytes: 1_000_000 });
  if (read.state === 'missing' || read.state === 'outside') return false;
  if (read.state !== 'found') return true;
  let pkg: unknown;
  try {
    pkg = JSON.parse(read.content);
  } catch {
    return true;
  }
  if (typeof pkg !== 'object' || pkg === null || Array.isArray(pkg)) return true;
  const { bin, directories } = pkg as { bin?: unknown; directories?: { bin?: unknown } };
  const targets: unknown[] = typeof bin === 'string' ? [bin] : typeof bin === 'object' && bin !== null ? Object.values(bin) : [];
  if (directories && typeof directories === 'object') targets.push(directories.bin);
  return targets.some((t) => {
    if (typeof t !== 'string') return false;
    // Resolve `.` and `..` first: `bin/../dist/cli.js` lives in dist/, not bin/.
    const normalized = path.posix.normalize(t.replace(/\\/g, '/'));
    return normalized === 'bin' || normalized.startsWith('bin/');
  });
}

/**
 * #206: what a .NET or JVM build writes into `bin/`: compiled classes and
 * archives, assemblies, symbols, native libraries, and the .NET files generated
 * beside an assembly. Nothing else counts as evidence of build output.
 */
const COMPILER_OUTPUT_RE =
  /\.(?:class|jar|war|ear|dll|exe|pdb|mdb|winmd|so|dylib|deps\.json|runtimeconfig\.json|runtimeconfig\.dev\.json|dll\.config|exe\.config)$/i;

/** Bounds on the walk under `bin/`; past either, its contents are unknown, so it counts as source. */
const BIN_WALK_MAX_DEPTH = 8;
const BIN_WALK_MAX_FILES = 2000;

/**
 * True unless every file under the directory, at any depth, is compiler output
 * (#206). The earlier test looked only at the directory's own files and called
 * anything that was not a recognised script build output, so `bin/linux/start.sh`,
 * `bin/tool.groovy`, `bin/app.properties` and an extensionless `bin/setup` were
 * all reported as safe to ignore. Now a file must look compiled: an extension in
 * {@link COMPILER_OUTPUT_RE}, or an extensionless file without a `#!` line
 * that is binary (a NUL byte or an ELF header) or too large to be a script.
 * Dotfiles (`.gitkeep`) carry no evidence either way. A directory or
 * extensionless file that cannot be listed or read (a hosted scan that listed
 * but did not fetch it), a tree past the walk's bounds, and a scan whose
 * caller declared its file inventory incomplete all count as source, since a
 * wrong `bin/` line in .gitignore is the costlier mistake. An empty directory
 * holds nothing hand-written.
 */
function holdsSourceFiles(tree: Tree, dir: string): boolean {
  let seen = 0;
  const walk = (rel: string, depth: number): boolean => {
    const entries = tree.entries(rel);
    if (typeof entries === 'string') return true;
    for (const entry of entries.values()) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (depth >= BIN_WALK_MAX_DEPTH) return true;
        if (walk(child, depth + 1)) return true;
        continue;
      }
      if (entry.name.startsWith('.')) continue;
      if (++seen > BIN_WALK_MAX_FILES) return true;
      if (COMPILER_OUTPUT_RE.test(entry.name)) continue;
      if (entry.name.includes('.')) return true;
      const head = tree.readText(child, { maxBytes: 256 * 1024 });
      if (head.state === 'too-large') continue;
      if (head.state !== 'found') return true;
      // A `#!` line is hand-written even when binary follows (an executable-jar
      // stub is a shell script with a zip appended, PR #210 review).
      const binary = head.content.includes('\u0000') || head.content.startsWith('\u007fELF');
      if (!binary || head.content.startsWith('#!')) return true;
    }
    return false;
  };
  // A caller's partial inventory may leave out what else is in bin/, so what
  // the walk sees is not the whole directory (PR #210 review).
  if (tree.inventory?.complete === false) return true;
  return walk(dir, 1);
}

/**
 * #212: what sits under a reported directory, at any depth. `files` counts the
 * files that are not placeholders, `dotfiles` the placeholders (`.gitkeep`, `.keep`); `partial` is true when
 * the walk stopped at its bounds or could not list a directory, so the counts
 * are a lower bound.
 */
/** Dotfile names that only hold a directory open in git; any other dotfile (`.env`, `.eslintcache`) is content. */
const PLACEHOLDER_NAMES = new Set(['.gitkeep', '.keep', '.gitignore', '.placeholder']);

function contentsOf(tree: Tree, dir: string): { files: number; dotfiles: number; partial: boolean } {
  const out = { files: 0, dotfiles: 0, partial: false };
  const walk = (rel: string, depth: number): void => {
    const entries = tree.entries(rel);
    if (typeof entries === 'string') {
      out.partial = true;
      return;
    }
    // Sorted: the cap below must cut the same files on NTFS and on Linux.
    for (const entry of [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (out.files + out.dotfiles > BIN_WALK_MAX_FILES) {
        out.partial = true;
        return;
      }
      if (entry.isDirectory()) {
        if (depth >= BIN_WALK_MAX_DEPTH) out.partial = true;
        else walk(`${rel}/${entry.name}`, depth + 1);
      } else if (PLACEHOLDER_NAMES.has(entry.name)) out.dotfiles++;
      else out.files++;
    }
  };
  walk(dir, 1);
  return out;
}

/**
 * #560: source a compiler reads and no build writes into `build/` or `dist/`
 * by itself. JavaScript, TypeScript and Python are left out on purpose: a
 * bundler emits `.js` and `.d.ts`, and setuptools copies `.py` into `build/lib`.
 */
const COMPILED_SOURCE_RE = /\.(?:rs|go|c|h|cc|cpp|cxx|hpp|hh|java|kt|kts|scala|swift|zig|cs|fs|m|mm)$/i;
/**
 * #607: application packaging resources a person writes and a packager reads, which no build
 * writes back into the directory it reads them from: macOS property lists and entitlements, icons
 * and installer scripts (electron-builder's `build/` holds exactly these). Counted with
 * {@link COMPILED_SOURCE_RE}: a directory of those kinds only is hand-written.
 */
const PACKAGING_RESOURCE_RE = /\.(?:plist|entitlements|icns|ico|nsh|nsi|desktop)$/i;

/**
 * #560: true when the directory holds files and every one of them, at any
 * depth, is compiled-language source ({@link COMPILED_SOURCE_RE}) or, #607, a
 * packaging resource ({@link PACKAGING_RESOURCE_RE}): a `build/` of Rust
 * modules beside `build.rs`, not generated output. Build output that
 * carries generated source carries other files too (objects, classes,
 * manifests, caches), and one such file keeps the directory reported.
 * Placeholders (`.gitkeep`) are not counted. A directory that cannot be listed,
 * a walk past its bounds and a scan whose caller declared its file inventory
 * incomplete all answer false: what was not seen may be output.
 */
function holdsOnlyCompiledSource(tree: Tree, dir: string): boolean {
  if (tree.inventory?.complete === false) return false;
  let seen = 0;
  const walk = (rel: string, depth: number): boolean => {
    const entries = tree.entries(rel);
    if (typeof entries === 'string') return false;
    for (const entry of entries.values()) {
      if (entry.isDirectory()) {
        if (depth >= BIN_WALK_MAX_DEPTH || !walk(`${rel}/${entry.name}`, depth + 1)) return false;
        continue;
      }
      if (PLACEHOLDER_NAMES.has(entry.name)) continue;
      if (++seen > BIN_WALK_MAX_FILES || !(COMPILED_SOURCE_RE.test(entry.name) || PACKAGING_RESOURCE_RE.test(entry.name))) return false;
    }
    return true;
  };
  return walk(dir, 1) && seen > 0;
}

/** `p` as a repo-relative POSIX path without `./`, a leading slash or glob tail; the first segment names the directory. */
function firstSegment(p: string): string {
  const normalized = path.posix.normalize(p.replace(/\\/g, '/').replace(/^!/, '')).replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
  return normalized.split('/')[0] ?? '';
}

function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out);
  else if (typeof value === 'object' && value !== null) for (const v of Object.values(value)) stringsIn(v, out);
  return out;
}

/**
 * #212: directories the repository's own manifests point into on purpose, so
 * the directory is committed deliberately and is not a stray build artifact:
 * an Action's `runs.main` / `pre` / `post`, and, when `includePackageJson` is
 * set, a package.json `main` / `module` / `types` / `bin` / `files` / `exports`
 * (and `directories.bin`) target. The package.json targets are only evidence
 * for a directory known to be tracked: a library that publishes `dist/` and
 * forgot to ignore a locally built one names the same target.
 * Unreadable or unfetched files name nothing: a hosted scan that listed them
 * without fetching them is covered by the tracked-content rule instead.
 */
function manifestTargetDirs(tree: Tree, includePackageJson: boolean): Set<string> {
  const dirs = new Set<string>();
  const add = (target: string): void => {
    // A negated `files` entry (`!dist/**/*.map`) removes files; it does not name a target.
    if (target.trim().startsWith('!')) return;
    const first = firstSegment(target);
    if (first && first !== '..' && first !== '.') dirs.add(first);
  };
  const pkg = includePackageJson ? tree.readText('package.json', { maxBytes: 1_000_000 }) : { state: 'missing' as const };
  if (pkg.state === 'found') {
    try {
      const parsed = JSON.parse(pkg.content) as Record<string, unknown> | null;
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        for (const key of ['main', 'module', 'types', 'typings', 'browser', 'bin', 'files', 'exports']) {
          for (const target of stringsIn(parsed[key])) add(target);
        }
        const directories = parsed.directories;
        if (typeof directories === 'object' && directories !== null) {
          for (const target of stringsIn((directories as Record<string, unknown>).bin)) add(target);
        }
      }
    } catch {
      // not JSON: names nothing
    }
  }
  for (const name of ['action.yml', 'action.yaml']) {
    const action = tree.readText(name, { maxBytes: 256 * 1024 });
    if (action.state !== 'found') continue;
    for (const line of action.content.split(/\r?\n/)) {
      const m = /^\s+(?:main|pre|post)\s*:\s*['"]?([^'"\s#]+)/.exec(line);
      if (m?.[1]) add(m[1]);
    }
  }
  return dirs;
}

/** Markdown files read for links into a directory: the root's own, plus the instruction files. */
const MARKDOWN_LINK_FILES = 30;

/**
 * #212: true when a markdown file embeds an IMAGE under `dir` that the
 * repository holds (a coverage badge: `![coverage](coverage/badge.svg)` or
 * `<img src>`). A plain link ("see the report") or a sentence that names
 * `dist/cli.js` is not a reference, and the target must exist.
 */
function markdownLinksInto(tree: Tree, dir: string, texts: string[]): boolean {
  const escaped = dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const res = [
    new RegExp(`!\\[[^\\]]*\\]\\(\\s*<?(?:\\./)?(${escaped}/[^)\\s>"'#?]+)`, 'gi'),
    new RegExp(`<img\\b[^>]*?\\bsrc\\s*=\\s*["'](?:\\./)?(${escaped}/[^"'#?]+)`, 'gi'),
  ];
  for (const text of texts) {
    for (const re of res) {
      for (const m of text.matchAll(re)) {
        const found = tree.lookup(m[1]!);
        if (found.state === 'found' && !found.isDir) return true;
      }
    }
  }
  return false;
}

/**
 * #212: `bin/` holding a tool the build needs and the repository commits on
 * purpose (a Gradle `files('bin/google-java-format.jar')`, a Maven `systemPath`
 * into `bin/`, a .NET target running `bin\nuget.exe`). Only an existing
 * jar/exe/script the build file names by path counts; a glob (`bin\**\*.json`
 * in a `Remove` item is evidence bin/ is output), an `OutputPath` and a
 * `Debug`/`Release`/`publish` path are output.
 */
function buildFileNamesToolInBin(tree: Tree, rootNames: string[]): boolean {
  const re = /(?:^|[\s"'>(=,]|[})][\\/]?)bin[\\/]([^\s"'<>)*]*\.(?:jar|exe|bat|cmd|sh|ps1))(?![\w*])/gi;
  for (const name of rootNames) {
    if (!isDotnetBuildFile(name) && !isJvmBuildFile(name)) continue;
    const read = tree.readText(name, { maxBytes: 1_000_000 });
    if (read.state !== 'found') continue;
    for (const m of read.content.matchAll(re)) {
      const rel = m[1]!.replace(/\\/g, '/');
      // Output paths (`bin/Release/net8.0/publish/App.exe`) are not tools, and the tool must be committed.
      if (/(?:^|\/)(?:Debug|Release|publish|net\d[\w.-]*)\//i.test(rel)) continue;
      const found = tree.lookup(`bin/${rel}`);
      if (found.state === 'found' && !found.isDir) return true;
    }
  }
  return false;
}

function issueId(checkId: string): string {
  const hash = crypto.createHash('sha1').update(checkId).digest('hex').slice(0, 12);
  return `security-pack-${hash}`;
}

function destructiveCommandIssueId(filePath: string, command: string): string {
  const hash = crypto.createHash('sha1').update(`destructive-command:${filePath}:${command}`).digest('hex').slice(0, 12);
  return `destructive-command-${hash}`;
}

/** SP1 / B3: per-FILE id — see call site for why this replaced a constant id. */
function inspectReportsFirstIssueId(filePath: string): string {
  const hash = crypto.createHash('sha1').update(`inspect-reports-first:${filePath}`).digest('hex').slice(0, 12);
  return `security-pack-inspect-reports-first-${hash}`;
}

function matchesAny(text: string, patterns: readonly TextMatcher[]): boolean {
  return patterns.some((p) => p.test(text));
}

/**
 * SP3: does this .gitignore LINE actually ignore `target` (a bare directory
 * or dotfile name, no slashes)?
 *
 * Old behavior used `clean.includes(target)` as a catch-all fallback, which
 * was wrong two ways:
 *   1. A NEGATION line ("!.promptci/") re-includes a path (un-ignores it) in
 *      gitignore syntax, but `"!.promptci".includes(".promptci")` is true, so
 *      the negation was misread as "yes, this is ignored".
 *   2. Substring matching let an unrelated entry satisfy the check —
 *      "distribution.md".includes("dist") and "builds-notes/".includes("build")
 *      are both true, so those unrelated lines were misread as ignoring
 *      "dist"/"build", masking a real unignored-directory finding (FN).
 *
 * Fixed by rejecting negation lines outright, then requiring an EXACT path
 * SEGMENT match (splitting on '/' so a leading globstar segment doesn't
 * block the match, but a differently-named file/dir never accidentally
 * satisfies it).
 */
export function gitignoreLineMatchesTarget(line: string, target: string): boolean {
  if (line.startsWith('!')) return false;
  const clean = line.replace(/^\/+|\/+$/g, '');
  const segments = clean.split('/');
  return segments.includes(target);
}

/**
 * Whether the instruction files say the repository uses secrets an agent could
 * print or commit.
 *
 * An environment variable whose name says it holds one (`OPENAI_API_KEY`,
 * `GITHUB_TOKEN`, `DB_PASSWORD`, `SENTRY_DSN`) always counts. The words
 * "environment variables" count too, unless every variable the files name is
 * a plain setting: on the precision benchmark the words alone fired on
 * repositories whose only variables are tooling switches (`INSTA_UPDATE`,
 * `MCP_PORT`, `TESTPATH=`), where a rule about not printing secrets has
 * nothing to protect. Names are matched case-sensitively: environment
 * variables are written in capitals, and a code identifier such as
 * `client_secret` describes the code being built, not the agent's environment.
 */
// A bare `_KEY` is not enough: `PRIMARY_KEY`, `SORT_KEY` and `PARTITION_KEY` name data, not secrets.
const SECRET_VARIABLE_NAME_RE =
  /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:API_?KEY|(?:SECRET|PRIVATE|ACCESS|SIGNING|MASTER|ENCRYPTION|AUTH|SERVICE_ROLE|WEBHOOK)_KEY|TOKEN|SECRET|PASSWORD|PASSWD|DSN)\b/;
/** A named variable in use: `NAME=value`, `$NAME`, `${NAME}`, or a capitalised name in backticks. */
const NAMED_VARIABLE_RE = /(?:^|[\s`'"(])\$?\{?([A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9])\}?(?==|`)|\$\{?([A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9])\b/gm;
const ENV_VARIABLES_WORDS_RE = /env\s+vars|environment\s+variables/i;

/**
 * #557: a secret that only a CI workflow holds. The paragraph or list item
 * naming the variable says so: `secrets.NPM_TOKEN`, "the `NPM_TOKEN` repo
 * secret", "a workflow job", "the release job", a `.github/workflows/` path.
 * "GitHub Actions" alone is not enough: a paragraph can name the Action that
 * opens a release branch and then have the agent set a token to rerun it locally.
 * The agent never has such a secret in its environment, so a rule about not
 * printing it has nothing to protect.
 */
const CI_SECRETS_REFERENCE_RE = /\bsecrets\.[A-Z_][A-Z0-9_]*\b/;
const CI_SECRET_CONTEXT_RE = new RegExp(
  [
    String.raw`\b(?:repo(?:sitory)?|org(?:ani[sz]ation)?|actions|ci|workflow|pipeline)[\s-]+secrets?\b`,
    String.raw`\bworkflow[\s-]+(?:jobs?|runs?|files?|steps?)\b`,
    String.raw`\b(?:release|publish|deploy|ci)[\s-]+(?:jobs?|workflows?|pipelines?)\b`,
    String.raw`\.github\/workflows\/`,
  ].join('|'),
  'i',
);
const BLOCK_START_RE = /^\s*(?:[-*+]|\d{1,3}[.)])\s+|^\s*#{1,6}\s/;

/** Paragraphs and list items: a blank line, a list marker or a heading starts a new one. */
function textBlocks(content: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  const flush = (): void => {
    if (current.length > 0) blocks.push(current.join(' '));
    current = [];
  };
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) {
      flush();
      continue;
    }
    if (BLOCK_START_RE.test(line)) flush();
    current.push(line.trim());
  }
  flush();
  return blocks;
}

function isCiSecretBlock(block: string): boolean {
  return CI_SECRETS_REFERENCE_RE.test(block) || CI_SECRET_CONTEXT_RE.test(block);
}

interface SecretNameUse {
  name: string;
  /** Written as something a shell holds: `NAME=value`, `$NAME`, `${NAME}`, `export NAME`. */
  inShell: boolean;
}

function secretNameUses(block: string): SecretNameUse[] {
  const uses: SecretNameUse[] = [];
  const re = new RegExp(SECRET_VARIABLE_NAME_RE.source, 'g');
  for (const m of block.matchAll(re)) {
    const before = block.slice(Math.max(0, m.index - 8), m.index);
    const after = block.slice(m.index + m[0].length, m.index + m[0].length + 1);
    uses.push({ name: m[0], inShell: after === '=' || /\$\{?$/.test(before) || /\bexport\s+$/.test(before) });
  }
  return uses;
}

export function mentionsSecrets(contents: readonly string[]): boolean {
  if (namesSecretTheAgentHolds(contents)) return true;
  if (!contents.some((c) => ENV_VARIABLES_WORDS_RE.test(c))) return false;
  // The words with no variable named: nothing says the variables are plain settings.
  return !contents.some((c) => new RegExp(NAMED_VARIABLE_RE.source, NAMED_VARIABLE_RE.flags).test(c));
}

/**
 * A secret-bearing variable name counts unless the files present it as a CI
 * secret. Once a paragraph has introduced `NPM_TOKEN` as a workflow secret, a
 * later bare mention of the name is the same secret; a shell use of it
 * (`NPM_TOKEN=...`, `$NPM_TOKEN`) outside such a paragraph still counts.
 */
function namesSecretTheAgentHolds(contents: readonly string[]): boolean {
  if (!contents.some((c) => SECRET_VARIABLE_NAME_RE.test(c))) return false;
  const ciNames = new Set<string>();
  const elsewhere: SecretNameUse[] = [];
  for (const content of contents) {
    for (const block of textBlocks(content)) {
      const uses = secretNameUses(block);
      if (uses.length === 0) continue;
      if (isCiSecretBlock(block)) for (const use of uses) ciNames.add(use.name);
      else elsewhere.push(...uses);
    }
  }
  return elsewhere.some((use) => use.inShell || !ciNames.has(use.name));
}

/**
 * The "read the reports before the source" instruction, as a regex (to quote
 * the match) and as the parts its linear matcher walks. #560: the verb only.
 * "Every read reports what it revealed" has "read" as a noun after a
 * determiner and "reports" as its verb, which is design prose; and the thing
 * read first must be a word that starts with source, docs or code, not
 * "subresources". Exported for the test that holds each regex to its parts.
 */
export const READ_REPORTS_FIRST_RE =
  /(?<!\b(?:a|an|the|each|every|any|this|that|per|no)[ \t])\bread\s+.*report.*\s+before\s+.*\b(source|docs|code)/i;
export const READ_REPORTS_FIRST_PARTS = [
  /(?<!\b(?:a|an|the|each|every|any|this|that|per|no)[ \t])\bread\s+/i,
  /report/i,
  { afterSpace: /before\s+/i },
  /\b(source|docs|code)/i,
] as const;
export const INSPECT_REPORTS_FIRST_RE = /inspect\s+.*report.*\s+before\s+.*\b(source|docs|code)/i;
export const INSPECT_REPORTS_FIRST_PARTS = [/inspect\s+/i, /report/i, { afterSpace: /before\s+/i }, /\b(source|docs|code)/i] as const;

/** #607: the longest sentence the read-reports-first instruction is looked for in; a longer run is prose about a design, not one instruction. */
const REPORTS_FIRST_SENTENCE_MAX_CHARS = 300;
/** Where a sentence ends: terminal punctuation or `;` before a space, a table cell border, or a line break. */
const SENTENCE_BREAK_RE = /(?<=[.!?;])[ \t]+|[|\n\r\u2028\u2029]+/;
/**
 * What may stand before the verb of an instruction in its sentence: nothing but markup, or an adverb,
 * modal or "you" ("Always read", "You should read", "Please read"), or a lead-in clause that ends at a
 * comma, colon or bracket ("Before you start, read"). "The gate is read from" has a subject before the
 * verb, so it is a description of where a value is read, not an instruction.
 */
const IMPERATIVE_LEAD_RE =
  /^(?:[^\p{L}\p{N}]*|.*[,:(\u2014][\s*_"']*)(?:(?:always|first|please|then|and|also|you|we|must|should|need\s+to|needs\s+to|have\s+to|to|do|make\s+sure\s+to|be\s+sure\s+to|remember\s+to|agents?|claude)\s+)*$/iu;

/**
 * The sentence of `content` that tells the agent to read or inspect generated reports before the
 * source, or undefined. Each pattern is a linear matcher over one sentence at a time (so a long
 * paragraph is judged clause by clause), and the match must start where an instruction starts.
 */
function reportsFirstSentence(content: string, find: LocatingMatcher): string | undefined {
  for (const sentence of content.split(SENTENCE_BREAK_RE)) {
    if (sentence.length > REPORTS_FIRST_SENTENCE_MAX_CHARS) continue;
    for (let from = 0, tries = 0; from < sentence.length && tries++ < 8; ) {
      const at = find.firstIndex(sentence.slice(from));
      if (at < 0) break;
      if (IMPERATIVE_LEAD_RE.test(sentence.slice(0, from + at))) return sentence;
      from += at + 1;
    }
  }
  return undefined;
}

export function detectSecurityPack(context: RepoContext): PromptCiIssue[] {
  const { files, repoRoot } = context;
  if (files.length === 0) return [];

  /**
   * pcic-e6xa: every existence signal below is a FIXED name, but the tree
   * around it is the scanned repository's own: a `.env` or `.promptci`
   * committed as a link out of the tree used to decide whether a finding
   * fires, and in the hosted product the scan root is a server temp
   * directory. Asking through the tree keeps all of it inside the root — and
   * lets a caller's file inventory answer first, so a server scan that holds
   * only the instruction files still knows what the repository contains
   * (pcic-csf).
   */
  const tree = treeFor(context);
  const issues: PromptCiIssue[] = [];
  const combinedContent = files.map((f) => f.content).join('\n');
  const allFilePaths = files.map((f) => f.path);

  // 1. Secret Safeguard Signal
  const envFiles = [
    '.env', '.env.example', '.env.local', '.env.development', '.env.production',
    '.env.sample', '.env.template', '.env.local.example',
  ];
  const hasEnvVars = envFiles.some((f) => tree.exists(f)) || mentionsSecrets(context.files.map((f) => f.content));

  if (hasEnvVars) {
    const check = SECURITY_CHECKS.find(c => c.id === 'no-secret-safeguard')!;
    if (!matchesAny(combinedContent, check.patterns)) {
      issues.push({
        id: issueId(check.id),
        severity: check.severity,
        category: 'security',
        title: check.title,
        summary: check.summary,
        filePaths: allFilePaths,
        locations: [],
        evidence: ['A .env file or a secret-bearing variable (an API key or token) was found, but no safeguard instruction.'],
        recommendation: check.recommendation,
        fixRecipe: check.fixRecipe,
        confidence: check.confidence,
      });
    }
  }

  // 2. Supabase Signal
  const supabaseDeps = {
    ...context.packageJson.dependencies,
    ...context.packageJson.devDependencies,
    ...context.packageJson.peerDependencies,
  };
  const hasSupabase = tree.exists('supabase/migrations') ||
    Object.keys(supabaseDeps).some((dep) => dep === '@supabase/supabase-js' || dep.startsWith('@supabase/'));

  if (hasSupabase) {
    const check = SECURITY_CHECKS.find(c => c.id === 'no-supabase-service-role-rule')!;
    if (!matchesAny(combinedContent, check.patterns)) {
      issues.push({
        id: issueId(check.id),
        severity: check.severity,
        category: 'security',
        title: check.title,
        summary: check.summary,
        filePaths: allFilePaths,
        locations: [],
        evidence: ['Supabase detected but no service role safeguard instruction found.'],
        recommendation: check.recommendation,
        fixRecipe: check.fixRecipe,
        confidence: check.confidence,
      });
    }
  }

  // 3. Upload Signal
  // Basic heuristic: look for common upload-related paths or keywords in file paths
  // SP4: normalize backslashes first — on win32, f.path uses `\`, so a bare
  // `/api/upload` substring check never matched an absolute Windows path.
  const hasUploadFeatures = context.files.some(f => {
    const normalizedPath = f.path.replace(/\\/g, '/');
    return (
      normalizedPath.includes('/api/upload') ||
      normalizedPath.includes('/uploads/') ||
      /multer|busboy|formidable/i.test(f.content)
    );
  });

  if (hasUploadFeatures) {
    const check = SECURITY_CHECKS.find(c => c.id === 'no-upload-boundary-docs')!;
    if (!matchesAny(combinedContent, check.patterns)) {
      issues.push({
        id: issueId(check.id),
        severity: check.severity,
        category: 'security',
        title: check.title,
        summary: check.summary,
        filePaths: allFilePaths,
        locations: [],
        evidence: ['Upload features detected but no data boundary documentation found.'],
        recommendation: check.recommendation,
        fixRecipe: check.fixRecipe,
        confidence: check.confidence,
      });
    }
  }

  // 4. .promptci/ Signal
  const hasPromptCiFolder = tree.exists('.promptci');
  if (hasPromptCiFolder) {
    const check = SECURITY_CHECKS.find(c => c.id === 'no-promptci-report-safeguard')!;
    if (!matchesAny(combinedContent, check.patterns)) {
      issues.push({
        id: issueId(check.id),
        severity: check.severity,
        category: 'security',
        title: check.title,
        summary: check.summary,
        filePaths: allFilePaths,
        locations: [],
        evidence: ['.promptci/ folder detected but no report safeguard instruction found.'],
        recommendation: check.recommendation,
        fixRecipe: check.fixRecipe,
        confidence: check.confidence,
      });
    }
  }

  // 5. Destructive Commands in instructions
  // #464: the built-in commands, then this scan's added ones. With nothing added, the built-in list itself.
  const extraCommands = context.dataTables?.['destructive-commands'] ?? [];
  const destructiveCommands =
    extraCommands.length === 0
      ? DESTRUCTIVE_COMMANDS
      : [
          ...DESTRUCTIVE_COMMANDS,
          ...extraCommands.map((entry) => ({ pattern: compileTablePattern(entry), name: entry.name, source: userTableSource('destructive-commands') })),
        ];
  for (const file of files) {
    for (const cmd of destructiveCommands) {
      if (cmd.pattern.test(file.content)) {
        // #560: a built-in `rm -rf` whose every use deletes build output only is a clean step.
        if (!cmd.source && cmd.name === 'rm -rf' && everyRmDeletesBuildOutput(file.content, cmd.pattern)) continue;
        // Check if there is safety language nearby or in the same file
        const safetyPatterns = [
          /ask\s+(before|for\s+approval)/i,
          /confirm\s+before/i,
          /be\s+careful\s+with/i,
          /destructive\s+operation/i,
          /\bdanger(?:ous)?\b/i,
        ];

        if (!matchesAny(file.content, safetyPatterns)) {
          // #270: in a command or prompt, run only when someone invokes it, the
          // destructive step is usually the task itself rather than a standing rule.
          const onDemand = isOnDemandFileType(file.fileType);
          issues.push({
            id: destructiveCommandIssueId(fileIdPath(file), cmd.name),
            severity: onDemand ? 'info' : 'warning',
            // #607: no labelled finding of this check was ever right (a command or prompt file already was a hint).
            tags: [UNSCORED_TAG],
            category: 'security',
            title: `Destructive command "${cmd.name}" without safety language`,
            summary:
              `Instruction file contains a destructive command "${cmd.name}" but lacks ` +
              `safety language (e.g., "Ask before running").` +
              (onDemand
                ? ' The file is a command or prompt, run only when someone invokes it, so the destructive step may be ' +
                  'the task itself; a confirmation step in the command is still worth considering.'
                : ''),
            filePaths: [file.path],
            locations: [], // Could be improved with line numbers
            evidence: [
              `Destructive command "${cmd.name}" found in ${path.basename(file.path)} without safety language.`,
              ...(cmd.source ? [`"${cmd.name}" is ${cmd.source}`] : []),
            ],
            recommendation:
              `Add safety language such as "Ask for confirmation before running ${cmd.name}" ` +
              `to ensure destructive operations are not performed accidentally.`,
            confidence: 0.7,
          });
        }
      }
    }
  }

  // 6. .gitignore Checks (Cost 9)
  // Read through the tree, so this is the same `.gitignore` the dead-reference
  // and skill checks consult (createGitIgnoreChecker). `unreadable` means the
  // scan knows the file is there but cannot read it — a caller's inventory
  // listed it without fetching it (pcic-csf) — so the two findings below say
  // nothing rather than claiming an entry is absent from text nobody read.
  const gitignoreRead = tree.readText('.gitignore');
  const gitignoreUnknown = gitignoreRead.state === 'unreadable'
    || gitignoreRead.state === 'unfetched'
    || gitignoreRead.state === 'too-large';
  const gitignoreContent = gitignoreRead.state === 'found' ? gitignoreRead.content : '';

  const gitignoreLines = gitignoreContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const hasPromptCiGitignore = gitignoreLines.some((line) => gitignoreLineMatchesTarget(line, '.promptci'));

  // #370: only where the repository keeps PromptCI files of its own (a config, a
  // baseline or custom rules). A repository that has never set PromptCI up has nothing
  // of PromptCI's to commit, and the reports a `promptci scan` writes into
  // `.promptci/` do not count: otherwise a second scan would report what the first
  // one wrote.
  const usesPromptCi = PROMPTCI_USER_FILES.some((name) => tree.exists(`.promptci/${name}`));
  if (!hasPromptCiGitignore && !gitignoreUnknown && usesPromptCi) {
    issues.push({
      id: 'security-pack-no-promptci-gitignore',
      severity: 'info',
      category: 'security',
      title: 'Missing .promptci/ ignore in .gitignore',
      summary:
        'The .promptci/ directory is not ignored in .gitignore, which may lead to ' +
        'committing large generated scan reports to the repository.',
      filePaths: ['.gitignore'],
      locations: [],
      evidence: ['.promptci/ entry not found in .gitignore'],
      // BUG-7: recommend the carve-out, not a bare `.promptci/`. Ignoring the
      // whole directory also ignores baseline.json, and `--baseline` /
      // `--fail-on-new` need that file committed and readable in CI.
      recommendation:
        'Add the following to `.gitignore` so generated reports stay out of git while the shared ' +
        'baseline and config remain committed:\n' +
        PROMPTCI_GITIGNORE_LINES.map((l) => `    ${l}`).join('\n') +
        '\n\nUse `.promptci/*` rather than `.promptci/` — git does not descend into an ignored ' +
        'directory, so the `!` negations only work against the directory\'s contents.',
      fixRecipe: PROMPTCI_GITIGNORE_BLOCK,
      // `applyFixRecipe` appends the baseline-preserving stanza deterministically
      // — a mechanical, reversible edit, so `promptci fix` may auto-apply it.
      autoApplySafe: true,
      confidence: 0.9,
    });
  }

  // 7. Unignored build, output, or coverage directories (Cost 9)
  const commonDirs = ['coverage', 'dist', 'build', '.next', 'bin', 'obj', 'temp', 'tmp', 'logs'];
  const rootNames = rootFileNames(tree);
  // #188: Cursor skips .gitignore paths, its default list (.env*, *.lock, node_modules/, .git/) and
  // .cursorignore for Agent and Tab, but not what its terminal and MCP tools read.
  const cursorignoreRead = tree.readText('.cursorignore');
  const cursorignoreLines = (cursorignoreRead.state === 'found' ? cursorignoreRead.content : '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const onlyCursorEvidenced = files.length > 0 && files.every((f) => f.fileType === 'cursor');
  // #212: what a repository's own files say is committed on purpose.
  let actionDirs: Set<string> | undefined;
  let packageDirs: Set<string> | undefined;
  let markdownTexts: string[] | undefined;
  const loadMarkdown = (): string[] => {
    if (markdownTexts) return markdownTexts;
    const texts = files.filter((f) => /\.(?:md|mdx|markdown)$/i.test(f.path)).map((f) => f.content);
    const rootEntries = tree.entries(tree.root);
    if (typeof rootEntries !== 'string') {
      const sorted = [...rootEntries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of sorted) {
        if (texts.length >= MARKDOWN_LINK_FILES) break;
        if (entry.isDirectory() || !/\.(?:md|mdx|markdown)$/i.test(entry.name)) continue;
        const read = tree.readText(entry.name, { maxBytes: 256 * 1024 });
        if (read.state === 'found') texts.push(read.content);
      }
    }
    markdownTexts = texts;
    return texts;
  };
  const trackedCounts = new Map<string, { files: number; partial: boolean }>();
  // pcic-1ik0.22: bin/ and obj/ are only guessed to be build output (a committed tool such as bin/nuget.exe or
  // a bin/*.jar looks the same), so without a complete inventory to show them untracked, one holding files is
  // reported but never auto-applicable, as it already is with an inventory. dist/ and coverage/ keep the local
  // one-click fix.
  const unverifiedEcosystemDirs = new Set<string>();
  const cursorExcluded = new Set<string>();
  const unignoredDirs = gitignoreUnknown ? [] : commonDirs.filter((d) => {
    if (!tree.isDir(d)) return false;
    // #161: `bin`/`obj` are build output only where the build that writes them lives.
    const gate = ECOSYSTEM_OUTPUT_DIRS[d];
    if (gate && !gate(tree, rootNames)) return false;
    if (gitignoreLines.some((line) => gitignoreLineMatchesTarget(line, d))) return false;
    // #188: a directory .cursorignore lists is not read by Cursor's Agent or Tab. When Cursor is the only
    // tool the instruction files evidence there is nothing left to report; otherwise say so and keep it.
    if (cursorignoreLines.some((line) => gitignoreLineMatchesTarget(line, d))) {
      if (onlyCursorEvidenced) return false;
      cursorExcluded.add(d);
    }
    // #212: a directory holding only placeholder dotfiles (`logs/.gitkeep`) is committed on purpose.
    const contents = contentsOf(tree, d);
    if (contents.files === 0 && contents.dotfiles > 0 && !contents.partial) return false;
    // #560: a directory of compiled-language source only (`build/registry_url.rs`) is hand-written, not output.
    if (holdsOnlyCompiledSource(tree, d)) return false;
    // #212: an Action's entry point and a tool a build file names under bin/ are deliberate wherever the scan runs.
    actionDirs ??= manifestTargetDirs(tree, false);
    if (actionDirs.has(d)) return false;
    if (d === 'bin' && buildFileNamesToolInBin(tree, rootNames)) return false;
    // #212: package.json targets and badge images say "committed on purpose" only for a directory known to be
    // tracked (a complete inventory lists files under it). A local scan cannot tell a committed dist/ from one
    // the developer just built and forgot to ignore, so it keeps reporting.
    const tracked = tree.inventory?.complete === true && (contents.files > 0 || contents.partial);
    if (tree.inventory?.complete !== true && ECOSYSTEM_OUTPUT_DIRS[d] && (contents.files > 0 || contents.partial)) {
      unverifiedEcosystemDirs.add(d);
    }
    if (tracked) {
      packageDirs ??= manifestTargetDirs(tree, true);
      if (packageDirs.has(d)) return false;
      if (markdownLinksInto(tree, d, loadMarkdown())) return false;
      trackedCounts.set(d, { files: contents.files, partial: contents.partial });
    }
    return true;
  });

  if (unignoredDirs.length > 0) {
    issues.push({
      id: 'security-pack-unignored-dirs',
      severity: 'warning',
      category: 'context_bloat',
      title: 'Unignored build, output, or coverage directories',
      summary:
        `The repository contains directory/directories (${unignoredDirs.join(', ')}) that are ` +
        `commonly generated but not ignored in .gitignore. AI coding tools may read these into ` +
        `their context, inflating token costs; each tool decides what it skips (Cursor skips ` +
        `.gitignore, .cursorignore and a default list, but not what its terminal and MCP tools read).` +
        (trackedCounts.size > 0
          ? ` ${[...trackedCounts.keys()].join(', ')} already holds tracked files, which a .gitignore entry does not untrack.`
          : '') +
        (unverifiedEcosystemDirs.size > 0
          ? ` ${[...unverifiedEcosystemDirs].join(', ')} could not be verified as build output without a file inventory, so this is not offered as a one-click fix.`
          : ''),
      filePaths: ['.gitignore'],
      locations: [],
      // #492: the directories named, not how many tracked files each holds.
      ...measurementFingerprint(`security-pack-unignored-dirs:${[...unignoredDirs].sort().join('|')}`),
      evidence: unignoredDirs.map((d) => {
        const tracked = trackedCounts.get(d);
        const base = `Directory "${d}" exists but is not ignored in .gitignore`;
        const parts: string[] = [];
        if (tracked !== undefined) {
          const count = tracked.files === 0 && !tracked.partial ? '' : `${tracked.partial ? 'at least ' : ''}${tracked.files} `;
          parts.push(`it holds ${count}tracked file(s), so ignoring it does not untrack them`);
        }
        if (cursorExcluded.has(d)) parts.push('Cursor already skips it through .cursorignore, other tools may not');
        return parts.length > 0 ? `${base}; ${parts.join('; ')}.` : `${base}.`;
      }),
      recommendation:
        `Add generated directories to .gitignore. For example: "${unignoredDirs.map((d) => `${d}/`).join(', ')}"` +
        (trackedCounts.size > 0
          ? `. Files already committed stay committed: run \`git rm -r --cached ${[...trackedCounts.keys()].join(' ')}\` as well, ` +
            'or leave the directory out of .gitignore if it is committed on purpose.'
          : ''),
      // The lines to add to .gitignore (text to paste, not a shell command).
      fixRecipe: unignoredDirs.map((d) => `${d}/`).join('\n'),
      // `applyFixRecipe` appends each missing directory to .gitignore — a
      // mechanical, reversible edit, so `promptci fix` may auto-apply it.
      // pcic-1ik0.19: but not when the caller declared its file inventory
      // incomplete: the listing may leave out tracked files inside the
      // directory, so the finding is still reported (`bin` is withheld above)
      // and the human decides. There is no `fixEdits` to drop: the edit is
      // derived from the id and evidence, which only `autoApplySafe` gates.
      // #212: and not when a reported directory holds tracked files: the recipe is then not the complete fix.
      autoApplySafe: tree.inventory?.complete !== false && trackedCounts.size === 0 && unverifiedEcosystemDirs.size === 0,
      confidence: 0.8,
      // #607: no labelled finding of this check was ever right, so it is a hint until one is.
      tags: [UNSCORED_TAG],
    });
  }

  // 8. Broad include patterns scanning generated directories (Cost 9)
  let hasBroadInclude = false;
  try {
    const configRead = tree.readText('.promptci/config.json');
    if (configRead.state === 'found') {
      const config = JSON.parse(configRead.content);
      if (Array.isArray(config.include)) {
        const broadPatterns = ['**/*', '**/*.md', '*', '*.*', '**'];
        hasBroadInclude = config.include.some((p: string) => broadPatterns.includes(p.trim()));
      }
    }
  } catch {
    // malformed config — the scan's own loader reports it
  }

  if (hasBroadInclude) {
    const scannedGenerated = files.filter((f) => {
      const rel = path.relative(/*turbopackIgnore: true*/ repoRoot, f.path).replace(/\\/g, '/');
      return (
        rel.includes('.promptci/') ||
        rel.includes('coverage/') ||
        rel.includes('.next/')
      );
    });

    if (scannedGenerated.length > 0) {
      issues.push({
        id: 'security-pack-broad-include',
        severity: 'warning',
        category: 'context_bloat',
        title: 'Broad include pattern scanning generated directories',
        summary:
          'PromptCI configuration has a broad include pattern that matches generated directories ' +
          'such as .promptci/ or coverage/, causing them to be unnecessarily scanned.',
        filePaths: ['.promptci/config.json'],
        locations: [],
        evidence: scannedGenerated.map((f) => `Scanned generated file: ${path.relative(/*turbopackIgnore: true*/ repoRoot, f.path).replace(/\\/g, '/')}`),
        recommendation: 'Refine the include patterns in .promptci/config.json or add exclusions to avoid scanning generated/temporary documents.',
        confidence: 0.95,
      });
    }
  }

  // 9. Inspect generated reports before source docs (Cost 9)
  for (const file of files) {
    // BUG-20: each pattern carries a human label so evidence can quote the
    // matched instruction text instead of the regex source.
    // pcic-1ik0.25: each regex is searched by its linear matcher (`find`); the regex itself only runs
    // where that found a match, to quote it.
    const inspectBeforePatterns: Array<{ re: RegExp; find: LocatingMatcher; label: string; instruction?: true }> = [
      { re: /read\s+.*\.promptci\s+before/i, find: inOrderOnOneLine(/read\s+/i, /\.promptci\s+before/i), label: 'Instruction to read .promptci reports first' },
      { re: /inspect\s+.*\.promptci\s+before/i, find: inOrderOnOneLine(/inspect\s+/i, /\.promptci\s+before/i), label: 'Instruction to inspect .promptci reports first' },
      { re: /check\s+.*\.promptci\s+before/i, find: inOrderOnOneLine(/check\s+/i, /\.promptci\s+before/i), label: 'Instruction to check .promptci reports first' },
      // #560: "read" after a determiner is a noun ("Every read reports what it revealed"), and
      // "source" inside a longer word ("subresources") is not the source.
      {
        re: READ_REPORTS_FIRST_RE,
        find: inOrderOnOneLine(...READ_REPORTS_FIRST_PARTS),
        label: 'Instruction to read generated reports before source',
        instruction: true,
      },
      {
        re: INSPECT_REPORTS_FIRST_RE,
        find: inOrderOnOneLine(...INSPECT_REPORTS_FIRST_PARTS),
        label: 'Instruction to inspect generated reports before source',
        instruction: true,
      },
    ];

    for (const pat of inspectBeforePatterns) {
      // #607: the two generated-reports patterns must hold in one sentence that starts as an instruction.
      const quoted = pat.instruction ? reportsFirstSentence(file.content, pat.find) : pat.find.test(file.content) ? file.content : undefined;
      if (quoted !== undefined) {
        issues.push({
          // SP1 / B3: was a constant id inside this per-file loop — the
          // `break` below only exits the pattern loop, not the file loop, so
          // two matching files produced two issues sharing ONE id.
          id: inspectReportsFirstIssueId(fileIdPath(file)),
          severity: 'info',
          category: 'context_bloat',
          title: 'Instruction prioritizing generated reports over source docs',
          summary:
            `Instruction file "${path.basename(file.path)}" tells the agent to inspect ` +
            `generated reports before source files, which can cause circular or outdated guidance ingestion.`,
          filePaths: [file.path],
          locations: [],
          evidence: [matchEvidence(quoted, pat.re, pat.label, 120, pat.find)],
          recommendation:
            'Update the instruction so the agent reads source files and configuration first, and links to generated ' +
            'reports rather than relying on them.',
          confidence: 0.7,
          // #607: no labelled finding of this check was ever right, so it is a hint until one is.
          tags: [UNSCORED_TAG],
        });
        break; // one issue per file
      }
    }
  }

  return issues;
}
