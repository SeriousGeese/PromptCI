/**
 * #410: detectors migrated onto the load model learn what an agent reads, and where a file's
 * text comes from, only from load-model.ts. Their source is parsed with the TypeScript compiler
 * (so strings and comments are never mistaken for code) and checked for lookups of their own;
 * detectors are pure functions of their inputs, so that is enough. Add a module when it migrates.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

/** Detector modules that read files, links and load sets through the load model only. */
const MIGRATED = ['agent-practices.ts', 'context-bloat.ts', 'duplicates.ts', 'effective-context.ts'];

/** Modules a migrated detector must not import: the filesystem. */
const FORBIDDEN_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);
/** Read-layer helpers that only scanner.ts and repo-tree.ts call. */
const FORBIDDEN_CALLS = new Set(['readLinkStub', 'linkStubTarget', 'gitSymlinks']);
/** Link fields read through isLinkedName / textSource / resolveLoaded instead. */
const FORBIDDEN_FIELDS = new Set(['aliasOf', 'realRelativePath']);

/** Every own lookup in `source`, as `line: what`. */
function violations(fileName: string, source: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const at = (node: ts.Node, what: string) => out.push(`${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: ${what}`);
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (FORBIDDEN_MODULES.has(node.moduleSpecifier.text)) at(node, `imports ${node.moduleSpecifier.text}`);
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteral(arg) && FORBIDDEN_MODULES.has(arg.text)) at(node, `requires ${arg.text}`);
    } else if (ts.isIdentifier(node) && FORBIDDEN_CALLS.has(node.text)) {
      at(node, `uses ${node.text}`);
    } else if (ts.isPropertyAccessExpression(node) && FORBIDDEN_FIELDS.has(node.name.text)) {
      at(node, `reads .${node.name.text}`);
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && FORBIDDEN_FIELDS.has(node.argumentExpression.text)) {
      at(node, `reads ['${node.argumentExpression.text}']`);
    } else if (ts.isBindingElement(node) && FORBIDDEN_FIELDS.has((node.propertyName ?? node.name).getText(sf))) {
      at(node, `destructures ${(node.propertyName ?? node.name).getText(sf)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe('migrated detectors read through the load model (#410)', () => {
  for (const module of MIGRATED) {
    it(`${module} does no file, link or alias lookups of its own`, () => {
      expect(violations(module, fs.readFileSync(path.join(SRC, module), 'utf8'))).toEqual([]);
    });
  }

  it('flags code, never comments or strings', () => {
    expect(violations('x.ts', "import * as fs from 'node:fs';\nconst a = f.aliasOf;\nconst { realRelativePath } = f;\nreadLinkStub(p);")).toEqual([
      "1: imports node:fs",
      '2: reads .aliasOf',
      '3: destructures realRelativePath',
      '4: uses readLinkStub',
    ]);
    const quiet = [
      "// f.aliasOf",
      "/* f.aliasOf */",
      "const s = 'scoped `.windsurf/rules/*.md` files'; const t = 'see https://x//y f.aliasOf';",
      'const after = 1;',
    ].join('\n');
    expect(violations('y.ts', quiet)).toEqual([]);
    expect(violations('z.ts', "const s = 'a/*.md';\nconst b = g.aliasOf;")).toEqual(['2: reads .aliasOf']);
  });
});
