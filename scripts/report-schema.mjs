#!/usr/bin/env node
// The JSON Schema for report.json (#462), derived from the TypeScript type that
// `generateJsonReport` writes (`ScanReportJson` in packages/core/src/types.ts).
//
//   node scripts/report-schema.mjs                 regenerate packages/core/schema/report.schema.json
//   node scripts/report-schema.mjs --check         fail if the committed schema is stale
//   node scripts/report-schema.mjs --stamp <file>  write the release copy, `$id` named by the CLI version
//
// The committed schema carries the unversioned `$id` (the address the site serves
// the latest release's schema at), so it does not change on a version bump. The
// copy that ships in the npm packages and on the GitHub release is stamped: its
// `$id` names the release, read from packages/cli/package.json.
//
// Deterministic: no network, no clock. Property order is declaration order,
// `$defs` and enum values are sorted. `--stamp` needs nothing but Node, so the
// release job can run it without installing dependencies; TypeScript is loaded
// only to generate.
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

/** `$id` of the schema: the named release, or the latest when no release is given. */
export function reportSchemaId(release) {
  return release ? `${SCHEMA_BASE_URL}/${release}/${REPORT_SCHEMA_ASSET_NAME}` : `${SCHEMA_BASE_URL}/${REPORT_SCHEMA_ASSET_NAME}`;
}

/** The release copy of a schema: the same document with `$id` naming the release. */
export function stampReportSchema(schema, release) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(release)) {
    throw new Error(`report-schema: "${release}" is not a release version`);
  }
  return { ...schema, $id: reportSchemaId(release) };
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

function cliRelease() {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages', 'cli', 'package.json'), 'utf8'));
  return pkg.version;
}

async function main(argv) {
  if (argv[0] === '--stamp') {
    const out = argv[1];
    if (!out) throw new Error('report-schema: --stamp needs an output path');
    const committed = JSON.parse(fs.readFileSync(REPORT_SCHEMA_PATH, 'utf8'));
    const outPath = path.resolve(out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, serializeSchema(stampReportSchema(committed, cliRelease())));
    return;
  }

  const generated = serializeSchema(await buildReportSchema());
  const relative = path.relative(repoRoot, REPORT_SCHEMA_PATH);
  if (argv[0] === '--check') {
    const committed = fs.existsSync(REPORT_SCHEMA_PATH) ? fs.readFileSync(REPORT_SCHEMA_PATH, 'utf8') : '';
    if (committed !== generated) {
      console.error(`${relative} is out of date with ${REPORT_ROOT_TYPE}. Run \`pnpm report-schema\` and commit the result.`);
      process.exitCode = 1;
    }
    return;
  }
  if (argv.length > 0) throw new Error(`report-schema: unknown argument "${argv[0]}"`);
  fs.mkdirSync(path.dirname(REPORT_SCHEMA_PATH), { recursive: true });
  fs.writeFileSync(REPORT_SCHEMA_PATH, generated);
  console.log(`Wrote ${relative}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
