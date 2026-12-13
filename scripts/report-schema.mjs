#!/usr/bin/env node
// The published JSON Schemas (see SCHEMAS below for the list):
//
//   report.schema.json        report.json (#462), derived from the TypeScript type that
//                             `generateJsonReport` writes (`ScanReportJson` in packages/core/src/types.ts)
//   config.schema.json        .promptci/config.json (#461), built by packages/core/src/config-schema.ts
//   custom-rules.schema.json  .promptci/custom-rules.json (#461), same module
//
//   node scripts/report-schema.mjs                    regenerate every committed schema
//   node scripts/report-schema.mjs --check            fail if a committed schema is stale
//   node scripts/report-schema.mjs --stamp <file>...  write release copies, `$id` named by the CLI version;
//                                                     each file's name picks its schema
//
// A committed schema carries the unversioned `$id` (the address the site serves
// the latest release's schema at), so it does not change on a version bump. The
// copy that ships in the npm packages and on the GitHub release is stamped: its
// `$id` names the release, read from packages/cli/package.json.
//
// Deterministic: no network, no clock. Property order is declaration order,
// `$defs` and enum values are sorted. `--stamp` needs nothing but Node, so the
// release job can run it without installing dependencies. Generating and
// `--check` load TypeScript (for the report type) and packages/core/dist (for the
// config and custom-rules schemas), so they need `pnpm build` first, like
// scripts/detector-catalog.mjs.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE_SRC = path.join(repoRoot, 'packages', 'core', 'src');
const TYPES_PATH = path.join(CORE_SRC, 'types.ts');

/** The type report.json is written as. */
export const REPORT_ROOT_TYPE = 'ScanReportJson';
export const REPORT_SCHEMA_PATH = path.join(repoRoot, 'packages', 'core', 'schema', 'report.schema.json');
export const REPORT_SCHEMA_ASSET_NAME = 'report.schema.json';
export const SCHEMA_BASE_URL = 'https://promptci.seriousgeese.dev/schemas';

const CLI_SCHEMA_DIR = path.join(repoRoot, 'packages', 'cli', 'schema');
const CONFIG_SCHEMA_MODULE = path.join(repoRoot, 'packages', 'core', 'dist', 'config-schema.js');
export const CONFIG_SCHEMA_ASSET_NAME = 'config.schema.json';
export const CONFIG_SCHEMA_PATH = path.join(CLI_SCHEMA_DIR, CONFIG_SCHEMA_ASSET_NAME);
export const CUSTOM_RULES_SCHEMA_ASSET_NAME = 'custom-rules.schema.json';
export const CUSTOM_RULES_SCHEMA_PATH = path.join(CLI_SCHEMA_DIR, CUSTOM_RULES_SCHEMA_ASSET_NAME);

/** `$id` of a schema: the named release, or the latest when no release is given. */
export function schemaId(assetName, release) {
  return release ? `${SCHEMA_BASE_URL}/${release}/${assetName}` : `${SCHEMA_BASE_URL}/${assetName}`;
}

/** `$id` of the report schema. */
export function reportSchemaId(release) {
  return schemaId(REPORT_SCHEMA_ASSET_NAME, release);
}

/** The release copy of a schema: the same document with `$id` naming the release. */
export function stampSchema(assetName, schema, release) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(release)) {
    throw new Error(`report-schema: "${release}" is not a release version`);
  }
  return { ...schema, $id: schemaId(assetName, release) };
}

/** The release copy of the report schema. */
export function stampReportSchema(schema, release) {
  return stampSchema(REPORT_SCHEMA_ASSET_NAME, schema, release);
}

export function serializeSchema(schema) {
  return JSON.stringify(schema, null, 2) + '\n';
}

// Comments in types.ts open with the ticket a field came from ("#270: ...",
// "pcic-k1t3.2: ..."). That prefix means nothing to a reader of the schema.
const TICKET_PREFIX = /^(?:(?:pcic-[\w.]+|#\d+|[A-Z]+-?\d+)(?:,\s*)?)+:\s*/;

function cleanDescription(text) {
  const flat = text
    .replace(/\{@link\s+([^}\s]+)[^}]*\}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(TICKET_PREFIX, '');
  return flat.length > 0 ? flat.charAt(0).toUpperCase() + flat.slice(1) : undefined;
}

/**
 * Build the schema from the TypeScript type. Throws on a type it has no JSON
 * Schema for (`any`, `unknown`, a tuple, a function), so a new field of such a
 * type fails here and in the test instead of being published as "anything".
 */
export async function buildReportSchema() {
  const ts = (await import('typescript')).default;

  const program = ts.createProgram([TYPES_PATH], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: ['node'],
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(TYPES_PATH);
  if (!source) throw new Error(`report-schema: cannot read ${TYPES_PATH}`);

  const moduleSymbol = checker.getSymbolAtLocation(source);
  const rootSymbol = moduleSymbol && checker.getExportsOfModule(moduleSymbol).find((s) => s.name === REPORT_ROOT_TYPE);
  if (!rootSymbol) throw new Error(`report-schema: ${REPORT_ROOT_TYPE} is not exported from types.ts`);
  const rootType = checker.getDeclaredTypeOfSymbol(rootSymbol);

  const defs = new Map();

  const describe = (symbol) => cleanDescription(ts.displayPartsToString(symbol.getDocumentationComment(checker)));

  /** A type alias declared in core's own source (not `Record`, `Pick`, ...) gets a `$defs` entry. */
  function namedAlias(type) {
    const alias = type.aliasSymbol;
    if (!alias || type.aliasTypeArguments?.length) return undefined;
    const declared = alias.declarations?.some((d) => path.resolve(d.getSourceFile().fileName).startsWith(CORE_SRC + path.sep));
    return declared ? alias : undefined;
  }

  function convert(type, where) {
    const alias = namedAlias(type);
    if (alias && type !== rootType) {
      if (!defs.has(alias.name)) {
        defs.set(alias.name, null); // reserved, so a self-reference resolves to the $ref
        const description = describe(alias);
        defs.set(alias.name, { ...(description ? { description } : {}), ...convertStructure(type, alias.name) });
      }
      return { $ref: `#/$defs/${alias.name}` };
    }
    return convertStructure(type, where);
  }

  function convertStructure(type, where) {
    const f = ts.TypeFlags;
    if (type.flags & (f.Any | f.Unknown | f.Never | f.Void | f.Null | f.Undefined | f.ESSymbolLike | f.BigIntLike)) {
      throw new Error(`report-schema: ${where} has type "${checker.typeToString(type)}", which has no JSON Schema here`);
    }
    if (type.flags & f.Boolean) return { type: 'boolean' };
    if (type.flags & f.BooleanLiteral) return { const: checker.typeToString(type) === 'true' };
    if (type.isStringLiteral() || type.isNumberLiteral()) return { const: type.value };
    if (type.flags & f.String) return { type: 'string' };
    if (type.flags & f.Number) return { type: 'number' };
    if (type.isUnion()) return convertUnion(type.types, where);
    if (checker.isTupleType(type)) {
      throw new Error(`report-schema: ${where} is a tuple, which has no JSON Schema here`);
    }
    if (checker.isArrayType(type)) {
      return { type: 'array', items: convert(checker.getTypeArguments(type)[0], `${where}[]`) };
    }
    if (type.flags & (f.Object | f.Intersection)) return convertObject(type, where);
    throw new Error(`report-schema: ${where} has type "${checker.typeToString(type)}", which has no JSON Schema here`);
  }

  function convertUnion(members, where) {
    const f = ts.TypeFlags;
    if (members.every((m) => m.flags & f.BooleanLiteral)) {
      return members.length === 2 ? { type: 'boolean' } : { const: checker.typeToString(members[0]) === 'true' };
    }
    if (members.every((m) => m.isStringLiteral())) {
      return { type: 'string', enum: members.map((m) => m.value).sort() };
    }
    return { anyOf: members.map((m, i) => convert(m, `${where}|${i}`)) };
  }

  function convertObject(type, where) {
    if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) {
      throw new Error(`report-schema: ${where} is a function, which has no JSON Schema here`);
    }
    const properties = {};
    const required = [];
    for (const prop of checker.getPropertiesOfType(type)) {
      const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
      const at = `${where}.${prop.name}`;
      const propType = checker.getTypeOfSymbol(prop);
      let schema;
      if (optional && propType.isUnion()) {
        // An optional property reads as `T | undefined`; JSON has no undefined, the key is absent.
        const present = propType.types.filter((m) => !(m.flags & ts.TypeFlags.Undefined));
        schema = present.length === 1 ? convert(present[0], at) : convertUnion(present, at);
      } else {
        schema = convert(propType, at);
      }
      const description = describe(prop);
      // A sibling of `$ref` is allowed in draft 2020-12, so a described reference keeps its text.
      properties[prop.name] = description ? { description, ...schema } : schema;
      if (!optional) required.push(prop.name);
    }
    const index = checker.getIndexInfosOfType(type).find((info) => info.keyType.flags & ts.TypeFlags.String);
    return {
      type: 'object',
      ...(Object.keys(properties).length > 0 ? { properties } : {}),
      ...(required.length > 0 ? { required } : {}),
      ...(index ? { additionalProperties: convert(index.type, `${where}[key]`) } : {}),
    };
  }

  const root = convertStructure(rootType, REPORT_ROOT_TYPE);
  const sortedDefs = Object.fromEntries([...defs.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: reportSchemaId(),
    title: 'PromptCI scan report',
    description:
      'The JSON report `promptci scan` writes (.promptci/report.json, `--json-output`, or stdout with `--json`). ' +
      'Generated from the ScanReportJson type in @promptci/core. A later release may add properties: ' +
      'this schema does not forbid properties it does not name.',
    ...root,
    $defs: sortedDefs,
  };
}

/** The compiled schema builders for config.json and custom-rules.json (packages/core/src/config-schema.ts). */
async function configSchemaModule() {
  if (!fs.existsSync(CONFIG_SCHEMA_MODULE)) {
    throw new Error(`report-schema: ${path.relative(repoRoot, CONFIG_SCHEMA_MODULE)} is missing. Run \`pnpm build\` first.`);
  }
  return import(pathToFileURL(CONFIG_SCHEMA_MODULE).href);
}

export async function buildConfigSchema() {
  return (await configSchemaModule()).buildConfigSchema(schemaId(CONFIG_SCHEMA_ASSET_NAME));
}

export async function buildCustomRulesSchema() {
  return (await configSchemaModule()).buildCustomRulesSchema(schemaId(CUSTOM_RULES_SCHEMA_ASSET_NAME));
}

/**
 * Every published schema. `asset` is its file name everywhere: in the repository,
 * in the npm package's dist, and on the GitHub release. `source` is what a stale
 * copy is out of date with. A new schema is one more entry here, a `--stamp` in
 * the package build that ships it, and its name in the release job's asset list
 * (.github/workflows/publish.yml).
 */
export const SCHEMAS = [
  { asset: REPORT_SCHEMA_ASSET_NAME, path: REPORT_SCHEMA_PATH, source: REPORT_ROOT_TYPE, build: buildReportSchema },
  { asset: CONFIG_SCHEMA_ASSET_NAME, path: CONFIG_SCHEMA_PATH, source: 'the rule registry and the config loader', build: buildConfigSchema },
  {
    asset: CUSTOM_RULES_SCHEMA_ASSET_NAME,
    path: CUSTOM_RULES_SCHEMA_PATH,
    source: 'the custom-rules validator',
    build: buildCustomRulesSchema,
  },
];

function cliRelease() {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages', 'cli', 'package.json'), 'utf8'));
  return pkg.version;
}

async function main(argv) {
  if (argv[0] === '--stamp') {
    const outs = argv.slice(1);
    if (outs.length === 0) throw new Error('report-schema: --stamp needs an output path');
    const release = cliRelease();
    for (const out of outs) {
      const outPath = path.resolve(out);
      const entry = SCHEMAS.find((s) => s.asset === path.basename(outPath));
      if (!entry) {
        throw new Error(
          `report-schema: --stamp ${out}: the file name must be one of ${SCHEMAS.map((s) => s.asset).join(', ')}`,
        );
      }
      const committed = JSON.parse(fs.readFileSync(entry.path, 'utf8'));
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, serializeSchema(stampSchema(entry.asset, committed, release)));
    }
    return;
  }

  const check = argv[0] === '--check';
  if (!check && argv.length > 0) throw new Error(`report-schema: unknown argument "${argv[0]}"`);
  for (const entry of SCHEMAS) {
    const generated = serializeSchema(await entry.build());
    const relative = path.relative(repoRoot, entry.path);
    if (check) {
      const committed = fs.existsSync(entry.path) ? fs.readFileSync(entry.path, 'utf8') : '';
      if (committed !== generated) {
        console.error(`${relative} is out of date with ${entry.source}. Run \`pnpm report-schema\` and commit the result.`);
        process.exitCode = 1;
      }
      continue;
    }
    fs.mkdirSync(path.dirname(entry.path), { recursive: true });
    fs.writeFileSync(entry.path, generated);
    console.log(`Wrote ${relative}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
