/**
 * #105: the export surface of the built package's root entry (`@promptci/core`, i.e. dist/index.js and
 * dist/index.d.ts) is pinned twice:
 *
 * - a file snapshot of every export name and kind (value or type), so adding, removing or renaming an
 *   export shows up as a reviewed diff in __snapshots__/public-api.txt;
 * - Docs/core-api.md, whose "Supported exports" and "Internal exports" tables must list exactly the
 *   same names with the same kinds, so the docs cannot fall behind the snapshot.
 *
 * Like cli-e2e.test.ts, the build is bootstrapped only when dist is missing; run `pnpm build` after
 * changing exports. A dist that disagrees with src/index.ts fails with a message saying so.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const CORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(CORE, '../..');
const DIST_DTS = path.join(CORE, 'dist/index.d.ts');
const DIST_JS = path.join(CORE, 'dist/index.js');
const DOC = path.join(ROOT, 'Docs/core-api.md');

type Kind = 'value' | 'type';

/** Every export of a module entry, with whether it exists at runtime, sorted by name. */
function exportsOf(entry: string): Map<string, Kind> {
  const program = ts.createProgram([entry], {
    noEmit: true,
    skipLibCheck: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
  });
  const checker = program.getTypeChecker();
  const moduleSymbol = checker.getSymbolAtLocation(program.getSourceFile(entry)!)!;
  const out = new Map<string, Kind>();
  for (const s of checker.getExportsOfModule(moduleSymbol)) {
    const target = s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
    out.set(s.name, target.flags & ts.SymbolFlags.Value ? 'value' : 'type');
  }
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** `| \`name\` | kind | ... |` rows of one `## ` section of Docs/core-api.md. */
function docTable(doc: string, heading: string): Map<string, Kind> {
  const start = doc.indexOf(`\n## ${heading}\n`);
  expect(start, `Docs/core-api.md has no "## ${heading}" section`).toBeGreaterThanOrEqual(0);
  const rest = doc.slice(start + heading.length + 5);
  const end = rest.search(/\n## /);
  const section = end < 0 ? rest : rest.slice(0, end);
  const rows = new Map<string, Kind>();
  for (const m of section.matchAll(/^\| `([A-Za-z_$][\w$]*)` \| (value|type) \|/gm)) {
    expect(rows.has(m[1]!), `${m[1]} is listed twice under "${heading}"`).toBe(false);
    rows.set(m[1]!, m[2] as Kind);
  }
  return rows;
}

let built: Map<string, Kind>;

beforeAll(() => {
  if (!fs.existsSync(DIST_DTS) || !fs.existsSync(DIST_JS)) {
    execSync('pnpm --filter @promptci/core build', { cwd: ROOT, stdio: 'pipe' });
  }
  built = exportsOf(DIST_DTS);
}, 120_000);

describe('@promptci/core public API (#105)', () => {
  it('the build is current: dist exports what src/index.ts exports', () => {
    const source = exportsOf(path.join(CORE, 'src/index.ts'));
    expect([...built], 'dist/index.d.ts is stale: run `pnpm build`').toEqual([...source]);
  });

  it('the runtime entry exports exactly the value names of the type entry', async () => {
    const runtime = Object.keys(await import(pathToFileURL(DIST_JS).href)).sort();
    const values = [...built].filter(([, kind]) => kind === 'value').map(([name]) => name);
    expect(runtime).toEqual(values);
  });

  it('matches the export snapshot', async () => {
    const lines = [...built].map(([name, kind]) => `${kind} ${name}`);
    await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot('./__snapshots__/public-api.txt');
  });

  it('Docs/core-api.md lists every export once, as supported or internal, with its kind', () => {
    const doc = fs.readFileSync(DOC, 'utf8');
    const supported = docTable(doc, 'Supported exports');
    const internal = docTable(doc, 'Internal exports');
    const both = [...supported.keys()].filter((name) => internal.has(name));
    expect(both, 'listed as both supported and internal').toEqual([]);
    const documented = new Map([...supported, ...internal]);
    const missing = [...built.keys()].filter((name) => !documented.has(name));
    expect(missing, 'exported but not in Docs/core-api.md: add each to a table').toEqual([]);
    const gone = [...documented.keys()].filter((name) => !built.has(name));
    expect(gone, 'in Docs/core-api.md but no longer exported: remove it and note it in CHANGELOG.md').toEqual([]);
    const wrongKind = [...documented].filter(([name, kind]) => built.get(name) !== kind).map(([name]) => name);
    expect(wrongKind, 'kind in Docs/core-api.md differs from the build').toEqual([]);
  });

  it('every supported export the CLI and the dashboard import is in the supported table', () => {
    const supported = docTable(fs.readFileSync(DOC, 'utf8'), 'Supported exports');
    // The private dashboard's imports (promptci-cloud), contract in practice.
    const dashboard = [
      'scan', 'applyFixRecipe', 'isRepairable', 'isOptInRecipe', 'planMirrorImport', 'generateMarkdownReport',
      'computeHealthScore', 'selectTopFixes', 'UNSCORED_TAG', 'detectInlineSecrets', 'provenanceFor',
      'provenanceStatus', 'CHECK_PROVENANCE', 'CheckProvenance', 'ProvenanceStatus', 'selectScanPaths',
      'PROMPTCI_GITIGNORE_BLOCK', 'readPythonVersion', 'readPythonLibraryVersion', 'ManifestVersionReading',
      'readNodeEngineVersion', 'readJsLibraryVersion', 'isBelowFloor', 'subsetImportCaveat',
      'IssueCategory', 'IssueSeverity', 'FileChange', 'PromptCiIssue', 'ScanReport',
    ];
    // The CLI's imports, read from its source so a new one cannot skip this list.
    const cli: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts')) {
          for (const m of fs.readFileSync(p, 'utf8').matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'@promptci\/core'/g)) {
            for (const part of m[1]!.split(',')) {
              const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!.trim();
              if (name) cli.push(name);
            }
          }
        }
      }
    };
    walk(path.join(ROOT, 'packages/cli/src'));
    expect(cli.length).toBeGreaterThan(10);
    const notSupported = [...new Set([...dashboard, ...cli])].filter((name) => !supported.has(name)).sort();
    expect(notSupported, 'imported by a consumer but not in the supported table').toEqual([]);
  });
});
