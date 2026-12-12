/**
 * #410, #441: detectors learn what an agent reads, and where a file's text comes from, only from
 * load-model.ts. Each module's source is parsed with the TypeScript compiler (so strings and
 * comments are never mistaken for code) and checked for lookups of its own; detectors are pure
 * functions of their inputs, so that is enough.
 *
 * Every module detectors.ts registers is in exactly one list below: MIGRATED (no lookups of its
 * own), EXCEPTIONS (the lookups it is allowed, and why) or NOT_DETECTORS. A new detector module
 * fails the test until it is listed; move a module to MIGRATED when its last lookup goes.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

/** Detector modules that read files, links and load sets through the load model only. */
const MIGRATED = [
  'action-pinning.ts',
  'agent-permissions.ts',
  'agent-practices.ts',
  'buried-critical.ts',
  'canonical-owner.ts',
  'ci-alignment.ts',
  'command-validity.ts',
  'conflicts.ts',
  'context-bloat.ts',
  'cross-tool-parity.ts',
  'duplicates.ts',
  'effective-context.ts',
  'framework-packs.ts',
  'frameworks/go.ts',
  'frameworks/nextjs.ts',
  'frameworks/python.ts',
  'frameworks/typescript.ts',
  'frameworks/unity.ts',
  'inline-secrets.ts',
  'instruction-hidden-text.ts',
  'manifest-consistency.ts',
  'missing-context.ts',
  'negative-instructions.ts',
  'prompt-cache.ts',
  'rule-activation-detector.ts',
  'security-pack.ts',
  'stale-instructions.ts',
  'vague-guidance.ts',
  'windsurf-detector.ts',
  'within-section-dedup.ts',
];

type Exception = {
  /** The only kinds of lookup the module may do itself; anything else fails. */
  allows: string[];
  /** One line: what it reads and why that is not the load model's to answer. */
  reason: string;
};

/** Reads no instruction file itself: what it reads is repository data the load model does not carry. */
const LEGITIMATE: Record<string, Exception> = {
  'custom-rules.ts': {
    allows: ['imports node:fs/promises'],
    reason: 'loadCustomRules reads the `.promptci/custom-rules.json` config before the scan; runCustomRules matches the files it is given.',
  },
  'dependency-staleness.ts': {
    allows: ['imports node:fs'],
    reason: 'reads package manifests, tsconfig/jsconfig, deno.json and pnpm-workspace.yaml inside the root to learn declared dependencies.',
  },
  'frameworks/dotnet.ts': { allows: ['uses readTextWithinRoot'], reason: 'reads `.csproj` project files for the target framework.' },
  'frameworks/jvm.ts': { allows: ['uses readTextWithinRoot'], reason: 'reads pom.xml and Gradle build files for the Java version.' },
  'frameworks/php.ts': { allows: ['uses readTextWithinRoot'], reason: 'reads composer.json for the PHP version and framework.' },
  'frameworks/ruby.ts': { allows: ['uses readTextWithinRoot'], reason: 'reads `.ruby-version` and the Gemfile.' },
  'frameworks/rust.ts': { allows: ['uses readTextWithinRoot'], reason: 'reads Cargo.toml for the minimum Rust version.' },
  'hooks-settings-detector.ts': {
    allows: ['uses readTextWithinRoot'],
    reason: 'reads Claude Code settings JSON (`.claude/settings.json`): configuration, not instruction text.',
  },
  'mcp-config-detector.ts': {
    allows: ['uses readTextWithinRoot'],
    reason: 'reads MCP server JSON (`.mcp.json`): configuration, not instruction text.',
  },
};

/**
 * Known gaps: these read instruction text, or a link field, outside the load model. Each move
 * may change finding ids (a scanned file is size-capped, exclude-filtered and read through link
 * stubs; a direct read is not), so each is its own PR measured with `pnpm bench:precision`.
 */
const KNOWN_GAPS: Record<string, Exception> = {
  // TODO(#441 follow-up): judge the scanned copilot instruction files, and ask isLinkedName.
  'copilot-instructions-detector.ts': {
    allows: ['reads .aliasOf', 'uses readTextWithinRoot'],
    reason: 'reads `.github/instructions/*.instructions.md` from disk by path, and skips aliases by reading `aliasOf`.',
  },
  // TODO(#441 follow-up): judge the scanned `.mdc` rule files.
  'cursor-rules-detector.ts': {
    allows: ['uses readTextWithinRoot'],
    reason: 'reads `.cursor/rules/*.mdc` from disk by path instead of the scanned rule files.',
  },
  // TODO(#411): owned by the repository-map epic; ask textSource for the directory the text was written from.
  'dead-references.ts': {
    allows: ['reads .realRelativePath'],
    reason: 'resolves references from the real directory of a link scanned under its own name (#411).',
  },
  // TODO(#441 follow-up): take SKILL.md from the scan; the bundle walk itself can stay.
  'skill-supply-chain.ts': {
    allows: ['imports node:fs'],
    reason: 'reads every file in a skill bundle by byte range under a per-scan budget (scripts and binaries, but SKILL.md too).',
  },
  // TODO(#441 follow-up): judge the scanned SKILL.md files (context.onDemandFiles).
  'skills-detector.ts': {
    allows: ['uses readTextWithinRoot'],
    reason: 'reads each SKILL.md from disk by path instead of the scanned skill files.',
  },
  // TODO(#441 follow-up): judge the scanned subagent files (context.onDemandFiles).
  'subagents-detector.ts': {
    allows: ['uses readTextWithinRoot'],
    reason: 'reads `.claude/agents/*.md` from disk by path instead of the scanned agent files.',
  },
};

const EXCEPTIONS: Record<string, Exception> = { ...LEGITIMATE, ...KNOWN_GAPS };

/** Imported by detectors.ts without being a detector. */
const NOT_DETECTORS: Record<string, string> = {
  'alias-files.ts': 'the alias helper the load model and the per-file detectors share; it defines what `aliasOf` means.',
  'git-history.ts': 'read layer: runs `git log` for the rename notes on dead-reference findings.',
  'load-model.ts': 'the load model itself.',
  'repo-context.ts': 'the read layer that builds the context detectors receive.',
  'types.ts': 'type and constant declarations.',
};

/** Modules whose imports are detectors too: the framework packs run through one dispatcher. */
const DISPATCHERS = ['detectors.ts', 'framework-packs.ts'];

/** Modules a detector must not import: the filesystem. */
const FORBIDDEN_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);
/** Read-layer helpers that only scanner.ts and repo-tree.ts call. */
const FORBIDDEN_CALLS = new Set(['readLinkStub', 'linkStubTarget', 'gitSymlinks']);
/** Reads a file's text from disk by path (ai-config.ts), past the scan and the load model. */
FORBIDDEN_CALLS.add('readTextWithinRoot');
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

/** Source modules (relative to src/) that `module` imports, in order. */
function importedModules(module: string): string[] {
  const sf = ts.createSourceFile(module, fs.readFileSync(path.join(SRC, module), 'utf8'), ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const spec = statement.moduleSpecifier.text;
    if (spec.startsWith('./')) out.push(path.posix.join(path.posix.dirname(module), spec).replace(/\.js$/, '.ts'));
  }
  return out;
}

/** Every module detectors.ts runs, the dispatchers aside. */
function registeredModules(): string[] {
  const all = new Set(DISPATCHERS.flatMap(importedModules));
  all.delete('detectors.ts');
  return [...all].sort();
}

const read = (module: string): string => fs.readFileSync(path.join(SRC, module), 'utf8');
/** The distinct kinds of lookup in a module, without line numbers. */
const kinds = (module: string): string[] => [...new Set(violations(module, read(module)).map((v) => v.replace(/^\d+: /, '')))].sort();

describe('detectors read through the load model (#410, #441)', () => {
  it('lists every module detectors.ts registers exactly once', () => {
    const listed = [...MIGRATED, ...Object.keys(LEGITIMATE), ...Object.keys(KNOWN_GAPS), ...Object.keys(NOT_DETECTORS)];
    expect(listed.filter((module, i) => listed.indexOf(module) !== i)).toEqual([]);
    expect([...listed].sort()).toEqual(registeredModules());
    expect(registeredModules().length).toBeGreaterThan(40);
  });

  for (const module of MIGRATED) {
    it(`${module} does no file, link or alias lookups of its own`, () => {
      expect(violations(module, read(module))).toEqual([]);
    });
  }

  for (const [module, exception] of Object.entries(EXCEPTIONS)) {
    // An exception covers the lookups named, no others; one that no longer applies moves to MIGRATED.
    it(`${module} does only the lookups its exception names`, () => {
      expect(exception.reason).not.toBe('');
      expect(kinds(module)).toEqual([...exception.allows].sort());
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
