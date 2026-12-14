import * as path from 'node:path';
import { RepoTree } from './repo-tree.js';
import type { InstructionFile, ProjectType } from './types.js';

/**
 * pcic-e6xa: the project-type probe reads fixed root names, so it goes through
 * the tree like every other existence check — nothing outside the scan root is
 * touched (a `Cargo.toml` or `Assets` committed as a link out of the
 * repository used to decide the project type, and so the framework pack that
 * runs), names match with exact case on every platform, and a caller's file
 * inventory answers it when the repository is not on disk (pcic-csf).
 */
function fileNames(tree: RepoTree, dir: string): ReadonlySet<string> {
  const entries = tree.entries(dir);
  if (typeof entries === 'string') return new Set();
  const names = new Set<string>();
  for (const entry of entries.values()) if (!entry.isDirectory()) names.add(entry.name);
  return names;
}

function hasNextConfig(names: ReadonlySet<string>): boolean {
  return [...names].some((name) => name.startsWith('next.config.'));
}

/** A package.json larger than this is not read: no hand-written manifest comes near it. */
const MAX_MANIFEST_BYTES = 1024 * 1024;

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

/**
 * The dependency tables of the package.json at `manifestPath`. A manifest that
 * is absent, unread (outside the root, unreadable, never fetched, too large)
 * or not a JSON object declares nothing.
 */
function declaredDependencies(tree: RepoTree, manifestPath: string): ReadonlySet<string> {
  const names = new Set<string>();
  const read = tree.readText(manifestPath, { maxBytes: MAX_MANIFEST_BYTES });
  if (read.state !== 'found') return names;
  let manifest: unknown;
  try {
    manifest = JSON.parse(read.content);
  } catch {
    return names;
  }
  if (typeof manifest !== 'object' || manifest === null) return names;
  for (const field of DEPENDENCY_FIELDS) {
    const deps = (manifest as Record<string, unknown>)[field];
    if (typeof deps !== 'object' || deps === null) continue;
    for (const name of Object.keys(deps)) names.add(name);
  }
  return names;
}

/**
 * #556: whether the package.json at `manifestPath` declares the `next` package.
 * A manifest that declares nothing makes the caller fall through to the next
 * project type and not guess Next.js.
 */
function declaresNext(tree: RepoTree, manifestPath: string): boolean {
  return declaredDependencies(tree, manifestPath).has('next');
}

/** `tsconfig.json`, and the split forms kept beside or instead of it (`tsconfig.base.json`, `tsconfig.build.json`). */
const TSCONFIG_RE = /^tsconfig(?:\.[A-Za-z0-9_-]+)*\.json$/;

/** A TypeScript source file name: `.ts`, `.tsx`, `.mts`, `.cts`. */
const TS_SOURCE_RE = /\.(?:ts|tsx|mts|cts)$/;

/**
 * Detect the primary project type for a repo at repoRoot.
 * Detection order: nextjs → unity → dotnet → typescript → python → go → rust → unknown,
 * where a package.json with no TypeScript evidence beside it yields to a Python, Go
 * or Rust root marker (#567).
 *
 * Unity/.NET probes run before the package.json→typescript branch: Unity and .NET
 * repos commonly carry a root package.json for JS tooling (husky, prettier), so the
 * bare-package.json check must not shadow their more specific markers. This matches
 * the unity-before-typescript ordering in detectProjectTypeFromContent.
 */
export async function detectProjectType(
  repoRoot: string,
  tree: RepoTree = new RepoTree(repoRoot),
): Promise<ProjectType> {
  const root = path.resolve(repoRoot);
  const exists = (...parts: string[]): boolean => tree.exists(path.join(root, ...parts));
  const dirExists = (...parts: string[]): boolean => tree.isDir(path.join(root, ...parts));
  const rootNames = fileNames(tree, tree.root);

  // ── Next.js ──────────────────────────────────────────────────────────────
  // next.config.* exists, OR a package.json declares `next` beside an app/ or
  // pages/ directory. The directory alone is not evidence (#556): a Vite or
  // webpack site, a documentation site and a Go project with npm packaging all
  // keep a `pages/` or `app/` next to a root package.json.
  if (hasNextConfig(rootNames)) return 'nextjs';

  const hasPkgJson = exists('package.json');
  const rootDeps = hasPkgJson ? declaredDependencies(tree, path.join(root, 'package.json')) : new Set<string>();
  if (hasPkgJson) {
    const rootDeclaresNext = rootDeps.has('next');
    for (const dir of ['app', 'pages']) {
      if (!dirExists(dir)) continue;
      if (rootDeclaresNext) return 'nextjs';
      // The Next.js project may be the directory itself: `app/` holding its own
      // package.json or next.config.* under a root that only carries tooling.
      if (declaresNext(tree, path.join(root, dir, 'package.json'))) return 'nextjs';
      if (hasNextConfig(fileNames(tree, path.join(root, dir)))) return 'nextjs';
    }
  }

  // ── Unity ────────────────────────────────────────────────────────────────
  // Assets/ directory AND ProjectSettings/ProjectVersion.txt both exist.
  // Checked before the package.json→typescript branch so a Unity repo with a
  // root package.json is not misclassified as typescript.
  const hasAssets = dirExists('Assets');
  const hasProjectVersion = exists('ProjectSettings', 'ProjectVersion.txt');
  if (hasAssets && hasProjectVersion) return 'unity';

  // ── .NET ─────────────────────────────────────────────────────────────────
  // any .sln or .csproj file at repo root level. Also checked before the
  // typescript branch for the same reason (JS tooling drops a package.json).
  if ([...rootNames].some((name) => name.endsWith('.sln') || name.endsWith('.csproj'))) return 'dotnet';

  // ── Other languages' root markers ────────────────────────────────────────
  const isPython =
    exists('pyproject.toml') ||
    exists('requirements.txt') ||
    exists('Pipfile') ||
    exists('environment.yml') ||
    exists('setup.py');
  const otherLanguage: ProjectType | undefined = isPython
    ? 'python'
    : exists('go.mod')
      ? 'go'
      : exists('Cargo.toml')
        ? 'rust'
        : undefined;

  // ── TypeScript ───────────────────────────────────────────────────────────
  // package.json or tsconfig.json present. A package.json alone does not
  // outrank another language's root marker (#567): a Go, Rust or Python
  // project keeps one to publish its binary on npm or to run JS tooling. Beside
  // such a marker it needs evidence of TypeScript: a root tsconfig, a
  // `typescript` dependency, or TypeScript sources at the root or directly in
  // src/.
  const hasTsConfig = exists('tsconfig.json');
  if (hasPkgJson || hasTsConfig) {
    const hasTypeScriptEvidence = (): boolean =>
      hasTsConfig ||
      rootDeps.has('typescript') ||
      [...rootNames].some((name) => TSCONFIG_RE.test(name) || TS_SOURCE_RE.test(name)) ||
      [...fileNames(tree, path.join(root, 'src'))].some((name) => TS_SOURCE_RE.test(name));
    if (!otherLanguage || hasTypeScriptEvidence()) return 'typescript';
  }
  if (otherLanguage) return otherLanguage;

  return 'unknown';
}

/**
 * Content-based project type detection — used as a fallback when the file-system
 * scan returns 'unknown' (e.g. repos that only contain instruction files, no source).
 * Checks the combined content of all scanned instruction files for strong signals.
 *
 * Detection order: nextjs → unity → dotnet → typescript → python → go → rust → unknown
 *
 * .NET is checked before typescript for the same reason as in the file-system
 * probe above: .NET repos commonly mention JS tooling (pnpm, npm run, jest) in
 * their instructions, so the broader typescript signals must not shadow the
 * more specific .NET ones.
 */
export function detectProjectTypeFromContent(files: InstructionFile[]): ProjectType {
  const combined = files.map((f) => f.content).join('\n');

  if (/\bnext\.?js\b|\bapp\s+router\b|\bpages?\s+router\b|\bnext\s+build\b|\bnext\s+dev\b/i.test(combined)) {
    return 'nextjs';
  }
  if ((/\bunity\b/i.test(combined) && /\b(lts|editor|hub|engine)\b/i.test(combined)) || /\bmonobehaviour\b|\bunityengine\b|\bgameobject\b|\bprefab\b|\bscriptableobject\b/i.test(combined)) {
    return 'unity';
  }
  if (/\bdotnet\b|\.sln\b|\.csproj\b|\bxunit\b|\bnunit\b|\bmstest\b/i.test(combined)) {
    return 'dotnet';
  }
  if (/\btypescript\b|\btsconfig\b|\btsc\s|\bpnpm\b|\bnpm\s+run\b|\bvitest\b|\bjest\b/i.test(combined)) {
    return 'typescript';
  }
  if (/\bpython\b|\bpip\b|\bpoetry\b|\bvenv\b|\bpytest\b|\bpyproject\.toml\b/i.test(combined)) {
    return 'python';
  }
  if (/\bgo\.mod\b|\bgo\s+(build|test|run|get|mod)\b|\bgolang\b/i.test(combined)) {
    return 'go';
  }
  if (/\bcargo\.toml\b|\bcargo\s+(build|test|run|clippy|fmt)\b|\brustc\b/i.test(combined)) {
    return 'rust';
  }

  return 'unknown';
}
