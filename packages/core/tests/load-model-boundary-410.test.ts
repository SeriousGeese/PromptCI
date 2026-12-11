/**
 * #410: detectors migrated onto the load model learn what an agent reads, and where a file's
 * text comes from, only from load-model.ts. A lint-style scan of their source is enough, since
 * detectors are pure functions of their inputs. Add a module here when it migrates.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

/** Detector modules that read files, links and load sets through the load model only. */
const MIGRATED = ['agent-practices.ts', 'context-bloat.ts', 'duplicates.ts', 'effective-context.ts'];

/** What a migrated module must not do on its own, each with the load-model call to use instead. */
const FORBIDDEN: Array<{ pattern: RegExp; use: string }> = [
  { pattern: /from\s+['"](?:node:)?fs(?:\/promises)?['"]/, use: 'the scan context (no filesystem access in a detector)' },
  { pattern: /\breadLinkStub\b|\blinkStubTarget\b|\bgitSymlinks\b/, use: 'the read layer (scanner.ts, repo-tree.ts)' },
  { pattern: /\.aliasOf\b/, use: 'isLinkedName / textSource / resolveLoaded' },
  { pattern: /\.realRelativePath\b/, use: 'textSource' },
];

/** Lines of `source` outside comments that match `pattern`, as `line: text`. */
function offending(source: string, pattern: RegExp): string[] {
  const out: string[] = [];
  let inBlock = false;
  source.split('\n').forEach((raw, i) => {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end === -1) return;
      line = line.slice(end + 2);
      inBlock = false;
    }
    line = line.replace(/\/\*.*?\*\//g, '');
    const open = line.indexOf('/*');
    if (open !== -1) {
      line = line.slice(0, open);
      inBlock = true;
    }
    line = line.replace(/\/\/.*$/, '');
    if (pattern.test(line)) out.push(`${i + 1}: ${raw.trim()}`);
  });
  return out;
}

describe('migrated detectors read through the load model (#410)', () => {
  for (const module of MIGRATED) {
    it(`${module} does no file, link or alias lookups of its own`, () => {
      const source = fs.readFileSync(path.join(SRC, module), 'utf8');
      for (const { pattern, use } of FORBIDDEN) {
        expect(offending(source, pattern), `${module}: use ${use}`).toEqual([]);
      }
    });
  }

  it('catches a raw lookup outside comments only', () => {
    expect(offending('const a = f.aliasOf;', /\.aliasOf\b/)).toEqual(['1: const a = f.aliasOf;']);
    expect(offending('// f.aliasOf\n/* f.aliasOf */\n/**\n * f.aliasOf\n */\nx();', /\.aliasOf\b/)).toEqual([]);
  });
});
