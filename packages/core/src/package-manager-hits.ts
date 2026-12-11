import type { InstructionFile } from './types.js';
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

/** Every command-like mention in `content` of a package manager other than `preferred` that counts against it. */
export function packageManagerHits(file: InstructionFile, content: string, preferred: string): PackageManagerHit[] {
  const hits: PackageManagerHit[] = [];
  const negated = negationTester(content);
  const installsPnpm = lineTester(content, (line) => /\bnpm\s+(?:install|i)\s+-g\s+pnpm\b/i.test(line));
  for (const name of MANAGERS) {
    if (name === preferred) continue;
    // Match commands like "npm install", "yarn add", "bun run"
    const re = new RegExp(`\\b${name}\\s+(?:install|add|run|exec|dlx|i)\\b`, 'gi');
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      if (preferred === 'pnpm' && installsPnpm(match.index)) continue;
      if (!negated(match.index)) hits.push({ file, index: match.index, text: match[0] });
    }
  }
  return hits;
}
