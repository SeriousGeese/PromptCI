import type { InstructionFile } from './types.js';
import type { RepoContext } from './repo-context.js';
import type { PackageManagerHit } from './manifest-fix-edits.js';

/**
 * The mentions of another package manager that manifest-consistency's
 * "package manager mismatch" finding counts against a file. Shared with
 * command-validity's CI contradiction (#399), which stands down for a manager this
 * finding already reports in that file, so one mismatch is never reported twice.
 */

/**
 * Returns true when a line (the one holding a match) reads as a negation or
 * advisory non-use (e.g. "do not use npm", "avoid npm", "don't use npm").
 * Used to avoid false-positives on correct guidance.
 */
export function isNegationContext(line: string): boolean {
  return /\b(?:do\s+not|don'?t|avoid|never|instead\s+of|not\s+use|refrain\s+from)\b/i.test(line);
}

/**
 * `test` applied to the line (without its "\n") holding an offset of `content`, each line tested
 * at most once. Testing the line afresh at every match was quadratic on a long line holding
 * thousands of matches, the shape a hostile instruction file takes.
 */
export function lineTester(content: string, test: (line: string) => boolean): (index: number) => boolean {
  const starts = [0];
  for (let at = content.indexOf('\n'); at !== -1; at = content.indexOf('\n', at + 1)) starts.push(at + 1);
  const memo = new Map<number, boolean>();
  return (index) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= index) lo = mid;
      else hi = mid - 1;
    }
    let result = memo.get(lo);
    if (result === undefined) {
      const end = lo + 1 < starts.length ? starts[lo + 1]! - 1 : content.length;
      result = test(content.slice(starts[lo], end));
      memo.set(lo, result);
    }
    return result;
  };
}

/** {@link isNegationContext} for the line holding each offset of `content`. */
export function negationTester(content: string): (index: number) => boolean {
  return lineTester(content, isNegationContext);
}

const MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const;

/**
 * The packages this repository publishes: the names its own manifests (the root's and each
 * workspace's) declare, less those marked `"private": true`, which are never published, so an
 * install of one (`yarn add @acme/utils` to link a sibling) is a contributor's command.
 */
export function ownPackageNames(context: RepoContext): ReadonlySet<string> {
  const names = new Set<string>();
  for (const ws of context.workspaces ?? []) if (ws.name && ws.private !== true) names.add(ws.name);
  return names;
}

/**
 * `name` from a registry spec: `pkg`, `pkg@1`, `@scope/pkg`, `@scope/pkg@^2`, with prose
 * punctuation around it dropped. Undefined for a spec that installs something else under the
 * name: an alias (`pkg@npm:other`), a URL, git or file spec.
 */
function specName(token: string): string | undefined {
  const spec = token.replace(/^[("'[]+/, '').replace(/[.,;:)"'\]]+$/, '');
  const at = spec.indexOf('@', spec.startsWith('@') ? 1 : 0);
  const name = at === -1 ? spec : spec.slice(0, at);
  if (at !== -1 && /[:/]/.test(spec.slice(at + 1))) return undefined;
  return name;
}

/**
 * #410: `npm install @scope/pkg` where every package named is one this repository
 * publishes is how a user of the published package installs it (a package README
 * says this), not a command for working in the repository: a workspace cannot add
 * itself as a dependency. A bare install, or one naming any other package, counts.
 */
function installsOnlyOwnPackages(content: string, from: number, own: ReadonlySet<string>): boolean {
  if (own.size === 0) return false;
  const rest = /^[^\n`;|&]*/.exec(content.slice(from, from + 400))![0];
  const specs = rest.split(/\s+/).filter((t) => t !== '' && !t.startsWith('-'));
  return specs.length > 0 && specs.every((t) => {
    const name = specName(t);
    return name !== undefined && own.has(name);
  });
}

/**
 * Every command-like mention in `content` of a package manager other than `preferred` that counts
 * against it. `own` (from {@link ownPackageNames}) leaves out installs of this repository's own packages.
 */
export function packageManagerHits(
  file: InstructionFile,
  content: string,
  preferred: string,
  own: ReadonlySet<string> = new Set(),
): PackageManagerHit[] {
  const hits: PackageManagerHit[] = [];
  const negated = negationTester(content);
  const installsPnpm = lineTester(content, (line) => /\bnpm\s+(?:install|i)\s+-g\s+pnpm\b/i.test(line));
  for (const name of MANAGERS) {
    if (name === preferred) continue;
    // Match commands like "npm install", "yarn add", "bun run"
    const re = new RegExp(`\\b${name}\\s+(install|add|run|exec|dlx|i)\\b`, 'gi');
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      if (preferred === 'pnpm' && installsPnpm(match.index)) continue;
      const verb = match[1]!.toLowerCase();
      const installs = verb === 'install' || verb === 'add' || verb === 'i';
      if (installs && installsOnlyOwnPackages(content, match.index + match[0].length, own)) continue;
      if (!negated(match.index)) hits.push({ file, index: match.index, text: match[0] });
    }
  }
  return hits;
}
