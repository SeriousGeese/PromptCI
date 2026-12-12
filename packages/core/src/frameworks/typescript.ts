/**
 * TypeScript framework pack (issue #281). Read from local files only:
 *
 *  1. Missing type-check guidance: the repository uses TypeScript (a root
 *     `tsconfig.json`, or `typescript` in package.json) but no instruction file
 *     mentions `tsc`, a type-check step, or a package script that runs the
 *     compiler. Skipped when CI runs a type-check, because ci-alignment
 *     already reports that gap with the CI command as evidence.
 *  2. Strictness mismatch: instructions describe strict TypeScript (or forbid
 *     `any`) while `tsconfig.json` leaves `strict` off, or say strict mode is off
 *     while it is on. `extends` is followed through relative paths inside the
 *     repository; a base from a package cannot be read, so the setting is then
 *     unknown and nothing is reported. An unset `strict` is on from TypeScript 6
 *     and off before it (#318), so it is judged only when package.json pins
 *     `typescript` to one side of 6.
 *  3. Module-system mismatch: instructions tell the agent to write CommonJS /
 *     `require` while package.json has `"type": "module"`, or to write ES
 *     modules while it has `"type": "commonjs"`. With no `type`, CommonJS
 *     guidance is compared with a tsconfig `module` that emits ES modules
 *     (`es2015` ... `esnext`); ES module syntax under `module: commonjs` is
 *     normal TypeScript and is not judged (#300).
 *     Under `module: node16` / `nodenext`, `.mts` files described as CommonJS
 *     or `.cts` files described as ES modules are reported too: the extension
 *     fixes their format (#300).
 *  4. Import-extension mismatch (#300): instructions say to leave extensions off
 *     imports while `"type": "module"` and node16 / nodenext resolution require
 *     them on relative `import` paths.
 *  Module-system and import-extension claims are judged one match at a time, and
 *  a negation or an exclusion (CSS and JSON imports, config files, `.cts` /
 *  `.mts` files) counts only within the clause of the match (#321).
 *
 * Every finding is worded as a possible mismatch. Deterministic and offline.
 */

import type { RepoContext } from '../repo-context.js';
import type { InstructionFile, PromptCiIssue } from '../types.js';
import { treeFor } from '../repo-tree.js';
import type { RepoTree } from '../repo-tree.js';
import { parseJsonc } from '../dependency-staleness.js';
import { identifyTasksInCommand, TASK_INSTRUCTION_PATTERNS } from '../ci-alignment.js';
import { parseVersionSpec } from '../manifest-versions.js';
import { fileIdPath } from '../finding-id.js';
import { lineStableFingerprints } from '../baseline.js';

const MAX_EXTENDS_HOPS = 5;
const MAX_EVIDENCE = 5;

type Claim = { file: InstructionFile; line: number; text: string };

/** Every line of every file that matches `test`, in file order. */
function claims(files: InstructionFile[], test: (line: string) => boolean): Claim[] {
  const out: Claim[] = [];
  for (const file of files) {
    const lines = file.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i]!;
      if (text.length <= 2000 && test(text)) out.push({ file, line: i + 1, text: text.trim() });
    }
  }
  return out;
}

const evidenceOf = (found: Claim[], root: string) =>
  found.slice(0, MAX_EVIDENCE).map((c) => `${relative(c.file.path, root)}:${c.line}: ${c.text.length > 160 ? `${c.text.slice(0, 160)}…` : c.text}`);

/**
 * #504: `evidenceOf` states each claim's line. Identity is the check, the files, the setting the
 * claims disagree with (`settings`) and the text of the claims shown. Each check reports at most
 * once per scan, so no two findings share a key.
 */
const claimsKey = (check: string, found: Claim[], settings: string[] = []) =>
  lineStableFingerprints()(
    check,
    [...new Set(found.map((c) => fileIdPath(c.file)))],
    [...settings, ...found.slice(0, MAX_EVIDENCE).map((c) => c.text)],
  );

function relative(filePath: string, root: string): string {
  const p = filePath.replace(/\\/g, '/');
  const r = root.replace(/\\/g, '/').replace(/\/$/, '');
  return p.startsWith(`${r}/`) ? p.slice(r.length + 1) : p;
}

/** A negation, or a contrast, governing the text right before a match in the same clause. */
const NEGATED_BEFORE_RE = /\b(?:not?|never|don'?t|do\s+not|avoid|instead\s+of|rather\s+than|no\s+longer|without)\b[^.;:!?\n]{0,40}$/i;

function positive(line: string, re: RegExp): boolean {
  const m = re.exec(line);
  return m !== null && !NEGATED_BEFORE_RE.test(line.slice(0, m.index));
}

// ── 1. Type-check guidance ────────────────────────────────────────────────────

/** A compiler run in a package script: `tsc`, `vue-tsc`, `tsgo`. */
const COMPILER_RE = /(?:^|[\s;&|(])(?:vue-tsc|tsc|tsgo)(?:\s|$)/;

function runScript(pm: string, name: string): string {
  if (pm === 'npm') return name === 'test' ? 'npm test' : `npm run ${name}`;
  if (pm === 'bun') return `bun run ${name}`;
  if (pm === 'yarn') return `yarn ${name}`;
  return `pnpm ${name}`;
}

function scriptMentioned(name: string, files: InstructionFile[]): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b(?:pnpm|npm|yarn|bun)\\s+(?:run\\s+)?${escaped}(?![\\w:-])`, 'i');
  return files.some((f) => re.test(f.content));
}

/** Root package scripts that run the TypeScript compiler, sorted by name. */
function compilerScriptsOf(context: RepoContext): string[] {
  return Object.entries(context.packageJson.scripts)
    .filter(([, cmd]) => typeof cmd === 'string' && COMPILER_RE.test(cmd))
    .map(([name]) => name)
    .sort();
}

function checkTypecheckGuidance(context: RepoContext, hasTsConfig: boolean, compilerScripts: string[]): PromptCiIssue[] {
  const { files, packageJson, workflows } = context;
  // `typescript` as a dependency alone (a typescript-eslint parser peer, say) does not mean the code is type-checked.
  if (!hasTsConfig && compilerScripts.length === 0) return [];
  if (files.some((f) => TASK_INSTRUCTION_PATTERNS.typecheck.test(f.content))) return [];
  if (compilerScripts.some((name) => scriptMentioned(name, files))) return [];
  // ci-alignment reports a CI type-check that no instruction file mentions; one finding is enough.
  if (workflows.commands.some((wc) => identifyTasksInCommand(wc.command).includes('typecheck'))) return [];

  const pm = packageJson.packageManagerName === 'unknown' ? 'npm' : packageJson.packageManagerName;
  const preferred = compilerScripts.find((n) => /type-?check|types|tsc/i.test(n)) ?? compilerScripts[0];
  const command = preferred ? runScript(pm, preferred) : 'npx tsc --noEmit';
  return [{
    id: 'typescript-missing-typecheck-guidance',
    severity: 'warning',
    category: 'missing_context',
    title: 'Missing TypeScript type-check guidance',
    summary:
      'This looks like a TypeScript project, but no instruction file appears to tell the agent to type-check its changes ' +
      `(\`tsc\`, a type-check step${preferred ? `, or \`${command}\`` : ''}). Tests and a bundler can pass while type errors remain.`,
    filePaths: files.map((f) => f.path),
    locations: [],
    evidence: [
      hasTsConfig ? 'tsconfig.json is present at the repository root' : 'package.json has scripts that run the TypeScript compiler',
      ...(compilerScripts.length > 0 ? [`package.json scripts that run the compiler: ${compilerScripts.join(', ')}`] : []),
      'No instruction file mentions tsc, a type-check step or one of those scripts.',
    ],
    recommendation: `Add a type-check step to the verification loop, for example \`${command}\`.`,
    fixRecipe: `Before saying work is complete, run \`${command}\` and fix every type error it reports.`,
    confidence: 0.75,
  }];
}

// ── 2. Strictness ─────────────────────────────────────────────────────────────

type TsOption = { value: boolean | undefined; known: boolean; from?: string };
type TsStringOption = { value: string | undefined; known: boolean; from?: string };

/** A boolean compiler option as tsconfig.json resolves it (see compilerOptionOf). */
function compilerOption(tree: RepoTree, option: string): TsOption {
  return compilerOptionOf(tree, option, (v): v is boolean => typeof v === 'boolean');
}

/** A string compiler option (`module`, `moduleResolution`), lower-cased: TypeScript reads them case-insensitively. */
function stringOption(tree: RepoTree, option: string): TsStringOption {
  const o = compilerOptionOf(tree, option, (v): v is string => typeof v === 'string');
  return o.value === undefined ? o : { ...o, value: o.value.toLowerCase() };
}

/**
 * A compiler option as tsconfig.json resolves it, following `extends` through relative
 * paths. `known` is false when a base could not be read (a package, a missing file, a cycle).
 */
function compilerOptionOf<T>(tree: RepoTree, option: string, is: (v: unknown) => v is T): { value: T | undefined; known: boolean; from?: string } {
  let file = 'tsconfig.json';
  const seen = new Set<string>();
  for (let hop = 0; hop <= MAX_EXTENDS_HOPS; hop++) {
    if (seen.has(file)) return { value: undefined, known: false };
    seen.add(file);
    const read = tree.readText(file, { maxBytes: 1_000_000 });
    if (read.state !== 'found') return { value: undefined, known: false };
    const parsed = parseJsonc(read.content) as { extends?: unknown; compilerOptions?: Record<string, unknown> } | undefined;
    if (!parsed || typeof parsed !== 'object') return { value: undefined, known: false };
    const value = parsed.compilerOptions?.[option];
    if (is(value)) return { value, known: true, from: file };
    // An array `extends` merges its bases in order; any base may set the option, so more than one is not followed.
    if (Array.isArray(parsed.extends) && parsed.extends.length > 1) return { value: undefined, known: false };
    const ext = Array.isArray(parsed.extends) ? parsed.extends[0] : parsed.extends;
    if (ext === undefined) return { value: undefined, known: true };
    if (typeof ext !== 'string' || !/^\.{1,2}\//.test(ext)) return { value: undefined, known: false };
    const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
    const joined = normalize(`${dir}${ext}`);
    if (joined === undefined) return { value: undefined, known: false };
    file = /\.json$/i.test(joined) ? joined : `${joined}.json`;
  }
  return { value: undefined, known: false };
}

/**
 * True when the root tsconfig.json is the config that compiles the code: it is not solution-style
 * (`references`, or an empty `files` list with no `include`), no sibling `tsconfig.*.json` exists,
 * and the repository has no workspace packages.
 */
function singleConfigRepo(context: RepoContext, tree: RepoTree): boolean {
  // `workspaces` lists the root manifest too, so any entry outside '.' is a workspace package.
  if ((context.workspaces ?? []).some((ws) => ws.dir !== '.')) return false;
  const read = tree.readText('tsconfig.json', { maxBytes: 1_000_000 });
  if (read.state !== 'found') return false;
  const parsed = parseJsonc(read.content) as { references?: unknown; files?: unknown; include?: unknown } | undefined;
  if (!parsed) return false;
  if (Array.isArray(parsed.references) || (Array.isArray(parsed.files) && parsed.files.length === 0 && parsed.include === undefined)) return false;
  const entries = tree.entries(tree.root);
  if (typeof entries === 'string') return false;
  return ![...entries.keys()].some((name) => /^tsconfig\..+\.json$/i.test(name));
}

/** Resolve `.` and `..` in a repo-relative POSIX path; undefined when it leaves the root. */
function normalize(p: string): string | undefined {
  const out: string[] = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return undefined;
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}

/**
 * What an unset `strict` means for the TypeScript the project installs (#318): TypeScript 6 made `true` the
 * default, earlier versions default it to `false`. Read from package.json `typescript` (devDependencies, then
 * dependencies): `true` when every version the spec allows is 6 or later, `false` when every one is below 6,
 * undefined when the spec is missing, unreadable (`catalog:`, `workspace:*`, a tag) or spans 6 (`>=5`).
 * An npm alias (`npm:typescript@^6`) and a TypeScript git URL's version tag (`github:microsoft/TypeScript#v6.0.0`)
 * are read as the spec they wrap (#321). A spec whose floor is above its ceiling (`^5, ^6`) is unreadable.
 */
export function unsetStrictDefault(raw: string | undefined): boolean | undefined {
  const spec = unwrapTypeScriptSpec(raw);
  if (spec === undefined) return undefined;
  const floor = parseVersionSpec(spec, 1, 'npm')?.floor;
  if (!floor) return undefined;
  const lowest = floor.version[0]! + (floor.exclusive ? 1 : 0);
  const ceiling = highestMajor(spec);
  if (ceiling !== undefined && ceiling < lowest) return undefined;
  if (lowest >= 6) return true;
  return ceiling !== undefined && ceiling < 6 ? false : undefined;
}

/** The version spec inside an npm alias or a TypeScript git URL's `#v6.0.0` / `#semver:^6` tag; other specs as they are. */
function unwrapTypeScriptSpec(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const spec = raw.trim();
  const alias = /^npm:typescript@(.+)$/i.exec(spec);
  if (alias) return alias[1]!;
  const git = /^(?:git\+)?(?:https?|ssh|git|github):.*\btypescript(?:\.git)?#(?:semver:)?(.+)$/i.exec(spec)
    ?? /^microsoft\/typescript(?:\.git)?#(?:semver:)?(.+)$/i.exec(spec);
  if (git) return git[1]!.replace(/^v(?=\d)/, '');
  return spec;
}

/** The highest major an npm range allows, or undefined when it has no upper bound (`>=5`, `*`) or cannot be read. */
function highestMajor(spec: string): number | undefined {
  let highest = -1;
  for (const alternative of spec.trim().split(/\|\|/)) {
    const normalized = alternative
      .trim()
      .replace(/^(\S+)\s+-\s+(\S+)$/, '>=$1 <=$2')
      .replace(/(>=|<=|>|<|\^|~|=)\s+/g, '$1');
    let ceiling = Infinity;
    // Commas join comparators, as parseVersionSpec reads them (#321).
    for (const comparator of normalized.split(/[\s,]+/).filter((c) => c !== '')) {
      const m = /^(>=|<=|>|<|\^|~|=)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:[-+][0-9A-Za-z.+-]*)?$/.exec(comparator);
      if (!m) return undefined;
      const op = m[1] ?? '';
      if (op === '>' || op === '>=' || !/^\d+$/.test(m[2]!)) continue;
      const major = parseInt(m[2]!, 10);
      // `<6`, `<6.0`, `<6.0.0` stop below 6; `<6.1` lets 6.0 in.
      const below = op === '<' && [m[3], m[4]].every((p) => p === undefined || p === '0');
      ceiling = Math.min(ceiling, below ? major - 1 : major);
    }
    if (ceiling === Infinity) return undefined;
    highest = Math.max(highest, ceiling);
  }
  return highest < 0 ? undefined : highest;
}

/** The line is about TypeScript (not React's StrictMode or JavaScript's "use strict"). */
const TS_CONTEXT_RE = /\b(?:typescript|tsconfig(?:\.json)?|tsc|type-?check(?:ing|er)?|compiler(?:Options)?)\b|\bTS\b/i;
const NOT_TS_STRICT_RE = /\breact\b|StrictMode|["'`]use\s+strict["'`]|strict\s*(?:=|==)|\bstrict(?:ly)?\s+(?:follow|adhere|equal|equality|comparison)/i;
const STRICT_OFF_RE = /"strict"\s*:\s*false|\bstrict`?:?(?:\s+mode)?\s+(?:is\s+|to\s+)?(?:off|false|disabled|not\s+enabled|turned\s+off)\b|\b(?:does\s+not|doesn'?t)\s+(?:have|set|enable|use|turn\s+on)\s+`?strict\b|\b(?:not|isn'?t|is\s+not)\s+(?:in\s+)?strict\b|\bnon-?strict\b|\bloose\s+mode\b/i;
/** Compiler-flavoured strictness only: a bare "strict" also names lint presets (`strict-type-checked`, "the strict config"). */
const STRICT_ON_RE = /"strict"\s*:\s*true|\bstrict\s*:\s*true\b|--strict\b(?!-)|\bstrict\s+(?:mode|typescript|type-?check(?:ing|ed)?|types?|typing|compil(?:er|ation)|ts)\b|\b(?:typescript|ts|tsconfig|compiler)\s+(?:is\s+|in\s+|runs\s+in\s+)?strict\b(?![-\w])|\btsconfig\s+strict\b|\bstrict\s+(?:flag|option|setting)\b|\bstrict\s+(?:is\s+)?(?:true|on|enabled)\b/i;
/**
 * Looser strict claims (#306): a code-marked `strict` ("Enable `strict` in tsconfig.json", "Always keep
 * `strict` on") and "tsconfig.json has strict enabled". The tsconfig bridge allows one verb at most, so a
 * negation ("tsconfig.json does not have strict enabled") is never inside the match. Read only on lines
 * that do not mention linting, so lint presets (`strict-type-checked`, the typescript-eslint strict
 * config) stay out.
 */
const STRICT_ON_LOOSE_RE = /`strict`(?![-\w])|\btsconfig(?:\.json)?\b:?(?:\s+(?:has|sets|enables?|uses|with))?\s+(?:the\s+)?`?strict\b(?![-\w])/i;
/**
 * A `strict` stated as a boolean setting is about the compiler option even with no TypeScript word on the
 * line: "Always keep `strict` on", "strict is true". A code-marked `strict` alone is not ("Use `strict` mode
 * in JavaScript modules", "Enable the `strict` option in the build script").
 */
const STRICT_SETTING_RE = /`strict`\s+(?:is\s+)?(?:on|off|true|false|enabled|disabled)\b|\bstrict\s+is\s+(?:true|false)\b/i;
const NOT_COMPILER_RE = /lint|biome|\bpresets?\b|\bjavascript\b|\bJS\b/i;
const LINT_RE = /lint|biome|\bpresets?\b/i;
/** Forbidding `any`: the word must be code-marked or named as the type, so "do not use any library" is not read. */
const NO_ANY_RE = /\b(?:no|never|avoid|don'?t|do\s+not|ban|forbid|disallow)\b[^.;\n]{0,30}(?:`any`|\bany\s+type\b|\bthe\s+any\b|\bexplicit\s+any\b)|no-explicit-any|noImplicitAny/i;

function checkStrictness(context: RepoContext, tree: RepoTree): PromptCiIssue[] {
  const { files, repoRoot, packageJson } = context;
  if (!tree.isFile('tsconfig.json')) return [];
  const strict = compilerOption(tree, 'strict');
  if (!strict.known) return [];
  // Unset in a root that only points elsewhere (a solution-style config, sibling tsconfig.*.json files,
  // workspace packages): the setting that compiles the code lives in a config this check does not read.
  if (strict.value === undefined && !singleConfigRepo(context, tree)) return [];
  // Unset: on from TypeScript 6, off before it; unknown when the installed version is (#318).
  const tsSpec = packageJson.devDependencies.typescript ?? packageJson.dependencies.typescript;
  const effective = strict.value ?? unsetStrictDefault(tsSpec);
  if (effective === undefined) return [];
  const where = strict.from ? `\`${strict.from}\`` : 'tsconfig.json';

  const strictText = (line: string) =>
    (TS_CONTEXT_RE.test(line) || (STRICT_SETTING_RE.test(line) && !NOT_COMPILER_RE.test(line))) && !NOT_TS_STRICT_RE.test(line);
  const strictOn = (line: string) =>
    positive(line, STRICT_ON_RE) || (!LINT_RE.test(line) && positive(line, STRICT_ON_LOOSE_RE));
  if (effective) {
    const off = claims(files, (l) => strictText(l) && STRICT_OFF_RE.test(l));
    if (off.length === 0) return [];
    const onState = strict.value === true
      ? `sets \`"strict": true\``
      : `leaves \`strict\` unset, which TypeScript 6 and later read as on (package.json: \`typescript\` ${tsSpec})`;
    return [strictnessIssue(off, repoRoot,
      `Instructions say TypeScript strict mode is off, but ${where} ${onState}.`,
      'Update the instructions to say the project compiles with `strict` on, or change the tsconfig if strict mode is meant to be off.')];
  }

  // strict is false, or unset under a TypeScript before 6 (whose default is off).
  const state = strict.value === false
    ? `sets \`"strict": false\``
    : `does not enable \`strict\` (TypeScript before 6 defaults it to off; package.json: \`typescript\` ${tsSpec})`;
  const on = claims(files, (l) => strictText(l) && !STRICT_OFF_RE.test(l) && strictOn(l));
  // Forbidding `any` is enforced by the compiler only under strict / noImplicitAny; a typescript-eslint
  // setup may enforce it instead, so then it is not read as a claim about the compiler.
  const lintEnforced = ['typescript-eslint', '@typescript-eslint/eslint-plugin'].some(
    (d) => d in packageJson.devDependencies || d in packageJson.dependencies);
  const noImplicitAny = compilerOption(tree, 'noImplicitAny');
  const noAny = lintEnforced || noImplicitAny.value === true || !noImplicitAny.known
    ? []
    : claims(files, (l) => NO_ANY_RE.test(l) && !on.some((c) => c.text === l.trim()));
  const found = [...on, ...noAny].sort((a, b) => (a.file.path.localeCompare(b.file.path)) || a.line - b.line);
  if (found.length === 0) return [];
  return [strictnessIssue(found, repoRoot,
    `Instructions describe strict TypeScript${noAny.length > 0 ? ' or forbid `any`' : ''}, but ${where} ${state}, so the compiler will not enforce it.`,
    'Enable `"strict": true` in tsconfig.json, or reword the instructions to match how the project is actually compiled.')];
}

function strictnessIssue(found: Claim[], root: string, summary: string, recommendation: string): PromptCiIssue {
  const paths = [...new Set(found.map((c) => c.file.path))];
  return {
    id: 'typescript-strictness-mismatch',
    severity: 'warning',
    category: 'conflict',
    title: 'Possible TypeScript strictness mismatch',
    summary,
    filePaths: paths,
    locations: found.slice(0, MAX_EVIDENCE).map((c) => ({ filePath: c.file.path, startLine: c.line, endLine: c.line })),
    evidence: evidenceOf(found, root),
    ...claimsKey('typescript-strictness-mismatch', found),
    recommendation,
    confidence: 0.7,
  };
}

// ── 3. Module system ──────────────────────────────────────────────────────────

const VERB = String.raw`(?:use|uses|using|write|writes|written\s+(?:in|as)|is|are|prefer|stick\s+(?:to|with)|keep)`;
const CJS_CLAIM_RE = new RegExp(
  String.raw`\b${VERB}\s+(?:the\s+)?` + '`?' + String.raw`(?:CommonJS|CJS)\b|\b(?:CommonJS|CJS)\s+(?:modules?\s+)?(?:only|everywhere|throughout)\b|\buse\s+` +
    '`?' + String.raw`require(?:\(\))?` + '`?' + String.raw`\s+(?:for|to|instead|rather)\b|\b(?:use|uses|using|via|with|through)\s+` +
    '`?' + String.raw`module\.exports\b|"type"\s*:\s*"commonjs"`,
  'i',
);
const ESM_CLAIM_RE = new RegExp(
  String.raw`\b${VERB}\s+(?:the\s+)?(?:native\s+)?` + '`?' + String.raw`(?:ESM|ES\s+modules?|ECMAScript\s+modules?)\b|\b(?:ESM|ES\s+modules?)[\s-]only\b|"type"\s*:\s*"module"`,
  'i',
);

function packageType(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { type?: unknown };
    return typeof parsed.type === 'string' ? parsed.type : undefined;
  } catch {
    return undefined;
  }
}

/** `module` values whose emitted files are all ES modules. */
const ESM_EMIT_MODULES = new Set(['es2015', 'es6', 'es2020', 'es2022', 'esnext']);
/** `module` values that decide each file's format from its extension and package.json `type`. */
const NODE_MODULES = new Set(['node16', 'node18', 'node20', 'nodenext']);
/**
 * A clause naming a file kind whose format its extension fixes (`.cjs`, `.cts`, `.mjs`, `.mts`) is not about
 * `.js` / `.ts` files; 3b judges `.mts` / `.cts` claims (#321: ".mts files are CommonJS" was reported twice).
 */
const FIXED_EXT_RE = /\.[cm][jt]s\b/i;

/** "`.mts` files use `require`", "use `module.exports` in .mts files": CommonJS in a file kind that is always ESM. */
const MTS_AS_CJS_RE =
  /\.mts\b[^.;\n]{0,30}?\b(?:use|uses|using|are|is|written\s+(?:in|as))\s+(?:the\s+)?`?(?:require\b|module\.exports\b|CommonJS\b|CJS\b)|(?:\brequire(?:\(\))?|\bmodule\.exports|\bCommonJS|\bCJS)`?[^.;\n]{0,20}?\bin\s+(?:the\s+)?(?:`?\.mts`?|\.mts)\b/i;
/** "`.cts` files are ES modules": a file kind that is always CommonJS described as ESM. */
const CTS_AS_ESM_RE = /\.cts`?\s+(?:files?\s+)?(?:are|is)\s+(?:(?:native|real)\s+)?(?:ESM|ES\s+modules?|ECMAScript\s+modules?)\b/i;

/**
 * Guidance to leave extensions off import paths: "omit file extensions in relative imports", "drop the .js
 * extension from imports", "leave off file extensions when importing", "never add .js to imports", "no file
 * extensions in imports", "extensionless imports", "imports without the `.js` suffix". "Extension" must name
 * the import it applies to, so "no file extensions needed for CSS imports" or "don't add file extensions to
 * commit messages" are not read.
 */
const IMPORT_TARGET = String.raw`(?:relative\s+)?(?:imports?|import\s+paths?|import\s+specifiers?|specifiers?)\b`;
const JS_EXT = '`?' + String.raw`\.[jt]s` + '`?';
const OMIT_EXT_RE = new RegExp(
  String.raw`\b(?:omit|drop|leave\s+off|strip|skip)\s+(?:the\s+)?(?:${JS_EXT}\s+)?(?:file\s+)?extensions?\s+(?:(?:from|in|on|of)\s+(?:all\s+|the\s+)?` + IMPORT_TARGET + String.raw`|when\s+importing\b)` +
    String.raw`|\b(?:don'?t|do\s+not|never)\s+(?:add|use|include|write|append)\s+(?:the\s+)?(?:${JS_EXT}\s+)?(?:file\s+)?extensions?\s+(?:to|in|on)\s+(?:the\s+)?` + IMPORT_TARGET +
    String.raw`|\b(?:don'?t|do\s+not|never)\s+(?:add|append)\s+${JS_EXT}\s+(?:to|in|on)\s+(?:the\s+)?` + IMPORT_TARGET +
    String.raw`|\bno\s+(?:file\s+)?extensions?\s+(?:in|on)\s+(?:the\s+)?` + IMPORT_TARGET +
    String.raw`|\bextensionless\s+` + IMPORT_TARGET +
    String.raw`|\b(?:imports?|import\s+paths?|specifiers?)\s+without\s+(?:a\s+|the\s+|file\s+)?(?:` + '`?' + String.raw`\.[jt]s` + '`?' + String.raw`\s+)?(?:extensions?|suffix(?:es)?)\b`,
  'i',
);
/** Imports that are not relative TS/JS modules: stylesheets, JSON, assets, and the fixed-format `.cts` / `.cjs`. */
const NON_MODULE_IMPORT_RE = /\b(?:css|scss|sass|less|json|assets?|images?|svg|png|fonts?)\b|\.c[jt]s\b/i;

/** A negation inside the match itself (".mts files must not use `require`"). */
const NEGATION_RE = /\b(?:not|never|don'?t|doesn'?t|do\s+not|does\s+not|avoid|no\s+longer|cannot|can'?t|mustn'?t|shouldn'?t|won'?t|aren'?t|isn'?t|needn'?t)\b/i;
/** The contractions NEGATED_BEFORE_RE does not list, for the text before a module-system match (#321). */
const CONTRACTION_BEFORE_RE = /\b(?:doesn'?t|does\s+not|won'?t|aren'?t|isn'?t|needn'?t|mustn'?t|shouldn'?t|cannot|can'?t)\b[^.;:!?\n]{0,40}$/i;

/**
 * A boundary that turns from one clause to the next (#332, #343): ", so ...", "... but use CommonJS", "... — use
 * CommonJS", or a comma before a new clause ("We can't use ESM, we use CommonJS"). A negation before such a
 * boundary does not govern the claim after it. A comma in a list (", or using CommonJS") or around an aside
 * ("We won't, for now, use CommonJS") is not a turn, so its negation still applies.
 */
const TURN_TAIL_RE = /^\s*(?:so|hence|therefore|thus|then|instead)\b[^,]*$/i;
/** Where one comma-, dash- or "but"-delimited segment ends: a comma, an em dash, a spaced en dash or hyphen, or "but". */
const SEGMENT_END_RE = /,|\u2014|\s\u2013\s|\s--?\s|\bbut\b/gi;
/**
 * The text between a boundary and a claim when it opens a new clause: an optional conjunction, an optional
 * quote, then up to four plain words ("we", "always", "you must", "source files"), or nothing at all.
 */
const CLAUSE_START_RE = /^\s*(?:(?:and|so|yet|then|instead|rather|hence|thus|therefore)\s*,?\s+)?["'`\u201c]?((?:[a-z][\w'-]{0,30}\s+){0,4})["'`\u201c]?$/i;
/** Words that keep the text after a comma inside the clause before it: lists, conditions, comparisons, prepositions. */
const NOT_A_CLAUSE_START_RE = /\b(?:or|nor|neither|either|if|unless|whether|when|whenever|while|like|as|than|less|let|alone|for|of|from|in|on|at|by|with|without|except|until|because|since|although|though)\b/i;
/** A claim that can open a clause by itself: an imperative ("use CommonJS", "keep CJS"). */
const IMPERATIVE_START_RE = /^(?:use|write|prefer|stick|keep)\b/i;
/** A claim that can follow a subject or adverb: a finite verb or the bare module name ("we use CommonJS", "always CommonJS only"). */
const FINITE_START_RE = /^(?:use|uses|write|writes|prefer|prefers|stick|sticks|keep|keeps|is|are|CommonJS|CJS)\b/i;
/** Any negation, for finding the segment a turn would leave behind. */
const SEGMENT_NEGATION_RE = /\b(?:not?|never|don'?t|doesn'?t|do\s+not|does\s+not|avoid|instead\s+of|rather\s+than|no\s+longer|without|cannot|can'?t|won'?t|aren'?t|isn'?t|needn'?t|mustn'?t|shouldn'?t)\b/gi;
/** A segment that ends on a conjunction or "to" goes on past its boundary ("Never use ESM or, worse, ..."). */
const DANGLING_RE = /\b(?:or|nor|and|to)\s*$/i;

/** True when the last negation in `segment` has words after it, so the negated clause is complete ("We can't use ESM"). */
function completeNegation(segment: string): boolean | undefined {
  let last: RegExpMatchArray | undefined;
  for (const m of segment.matchAll(SEGMENT_NEGATION_RE)) last = m;
  if (!last) return undefined;
  return /\S/.test(segment.slice(last.index! + last[0].length)) && !DANGLING_RE.test(segment);
}

/** The text before a match from the last clause-turning boundary on, or all of it when there is none. */
function sinceTurn(before: string, match: string): string {
  const ends = [...before.matchAll(SEGMENT_END_RE)];
  const last = ends.at(-1);
  if (!last) return before;
  const tail = before.slice(last.index + last[0].length);
  if (TURN_TAIL_RE.test(tail)) return tail;
  const start = CLAUSE_START_RE.exec(tail);
  if (!start || NOT_A_CLAUSE_START_RE.test(tail)) return before;
  if (!(start[1] ? FINITE_START_RE : IMPERATIVE_START_RE).test(match)) return before;
  // The nearest segment with a negation decides: a complete negated clause ends there; asides in between are skipped.
  for (let i = ends.length - 1; i >= 0; i--) {
    const from = i > 0 ? ends[i - 1]!.index + ends[i - 1]![0].length : 0;
    const complete = completeNegation(before.slice(from, ends[i]!.index));
    if (complete !== undefined) return complete ? tail : before;
  }
  return before;
}

/** Where a clause ends: sentence punctuation before a space, a dash aside, or ", but" (#321). */
const CLAUSE_END_RE = /[.;:!?](?=\s|$)|\s[\u2014\u2013]\s|\s--?\s|,?\s+but\b/g;

/** The clause of `line` that holds the span [start, end). */
function clauseAround(line: string, start: number, end: number): string {
  let from = 0;
  let to = line.length;
  for (const m of line.matchAll(CLAUSE_END_RE)) {
    if (m.index + m[0].length <= start) from = m.index + m[0].length;
    else if (m.index >= end) {
      to = m.index;
      break;
    }
  }
  return line.slice(from, to);
}

/**
 * True when some match of `re` on the line is a positive claim (#321): every match is judged, not only the
 * first, so ".mts files must not use require; .mts files are CommonJS" is read on its second clause. A match
 * is rejected when a negation governs the text before it in its clause (a clause-turning boundary ends that
 * reach, #332, #343), when `span` is set and a negation
 * sits inside the match, or when `skip` holds for the match's clause.
 */
function anyClaim(line: string, re: RegExp, opts: { span?: boolean; skip?: (clause: string) => boolean } = {}): boolean {
  const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  for (const m of line.matchAll(global)) {
    const before = sinceTurn(line.slice(0, m.index), m[0]);
    if (NEGATED_BEFORE_RE.test(before) || CONTRACTION_BEFORE_RE.test(before)) continue;
    if (opts.span && NEGATION_RE.test(m[0])) continue;
    if (opts.skip?.(clauseAround(line, m.index, m.index + m[0].length))) continue;
    return true;
  }
  return false;
}

/** Config files, scripts and tooling: without a package.json `type` their `.js` files load as CommonJS whatever tsconfig emits. */
const TOOLING_LINE_RE = /\bconfig(?:uration)?s?\b|\.config\.|\bscripts?\b|\beslint|\bjest\b|\bprettier\b|\bwebpack\b|\bbabel\b|\brollup\b|\btooling\b/i;
/** The compiled code itself: a clause naming it is about it even when it also names config files (#321). */
const SOURCE_TARGET_RE = /\b(?:source|src|application|app|library|lib)\b(?:\s+(?:files?|code))?/i;
/** A clause about tooling only: "Config files like `jest.config.js` use CommonJS", not "... for source files and config files". */
const toolingOnly = (clause: string) => TOOLING_LINE_RE.test(clause) && !SOURCE_TARGET_RE.test(clause);

function moduleIssue(found: Claim[], root: string, summary: string, evidence: string[], recommendation: string, variant = 'format'): PromptCiIssue {
  return {
    id: 'typescript-module-system-mismatch',
    severity: 'warning',
    category: 'conflict',
    title: 'Possible module-system mismatch',
    summary,
    filePaths: [...new Set(found.map((c) => c.file.path))],
    locations: found.slice(0, MAX_EVIDENCE).map((c) => ({ filePath: c.file.path, startLine: c.line, endLine: c.line })),
    evidence: [...evidence, ...evidenceOf(found, root)],
    // The format check (3a) and the `.mts` / `.cts` check (3b) can both report in one scan.
    ...claimsKey(`typescript-module-system-mismatch:${variant}`, found, evidence),
    recommendation,
    confidence: 0.65,
  };
}

function checkModuleSystem(context: RepoContext, tree: RepoTree): PromptCiIssue[] {
  const { files, repoRoot, packageJson } = context;
  const type = packageType(packageJson.raw);
  const hasTsConfig = tree.isFile('tsconfig.json');
  const module = hasTsConfig ? stringOption(tree, 'module') : { value: undefined, known: false };
  const moduleFrom = module.from ? `\`${module.from}\`` : 'tsconfig.json';
  const issues: PromptCiIssue[] = [];

  // 3a. Writing CommonJS / ES modules against the format `.js` / `.ts` files get.
  if (type === 'module') {
    const found = claims(files, (l) => anyClaim(l, CJS_CLAIM_RE, { skip: (c) => FIXED_EXT_RE.test(c) }));
    if (found.length > 0) issues.push(moduleIssue(found, repoRoot,
      'Instructions tell the agent to write CommonJS (`require` / `module.exports`), but package.json sets `"type": "module"`, so `.js` files load as ES modules.',
      [`package.json "type": "${type}"`],
      'Make the instructions match package.json `type` (or change `type` if the instructions are right).'));
  } else if (type === 'commonjs') {
    const found = claims(files, (l) => anyClaim(l, ESM_CLAIM_RE, { skip: (c) => FIXED_EXT_RE.test(c) }));
    if (found.length > 0) issues.push(moduleIssue(found, repoRoot,
      'Instructions tell the agent to write ES modules, but package.json sets `"type": "commonjs"`, so `.js` files load as CommonJS.',
      [`package.json "type": "${type}"`],
      'Make the instructions match package.json `type` (or change `type` if the instructions are right).'));
  } else if (module.value !== undefined && ESM_EMIT_MODULES.has(module.value)) {
    // No package.json `type`: the tsconfig `module` setting decides what the compiler emits. The other
    // direction (ES module syntax under `module: commonjs`) is normal TypeScript and is not judged.
    // A clause about config files or scripts only is about files tsconfig does not compile (`jest.config.js`).
    const found = claims(files, (l) => anyClaim(l, CJS_CLAIM_RE, { skip: (c) => FIXED_EXT_RE.test(c) || toolingOnly(c) }));
    if (found.length > 0) issues.push(moduleIssue(found, repoRoot,
      `Instructions tell the agent to write CommonJS (\`require\` / \`module.exports\`), but ${moduleFrom} sets \`"module": "${module.value}"\`, so the compiler emits ES modules.`,
      [`${module.from ?? 'tsconfig.json'} "module": "${module.value}"`],
      'Make the instructions match the tsconfig `module` setting (or change it if the instructions are right).'));
  }

  // 3b. `.mts` / `.cts` described as the other format. Under node16 / nodenext, `.mts` files are always
  // ES modules and `.cts` files always CommonJS.
  if (module.value !== undefined && NODE_MODULES.has(module.value)) {
    const found = claims(files, (l) => anyClaim(l, MTS_AS_CJS_RE, { span: true }) || anyClaim(l, CTS_AS_ESM_RE, { span: true }));
    if (found.length > 0) issues.push(moduleIssue(found, repoRoot,
      `Instructions describe \`.mts\` files as CommonJS or \`.cts\` files as ES modules, but with \`"module": "${module.value}"\` in ${moduleFrom}, \`.mts\` files are always ES modules and \`.cts\` files always CommonJS.`,
      [`${module.from ?? 'tsconfig.json'} "module": "${module.value}"`],
      'Describe `.mts` files as ES modules and `.cts` files as CommonJS.', 'mts-cts'));
  }

  // 3c. Extensionless relative imports in ES module files under node16 / nodenext resolution.
  if (type === 'module' && hasTsConfig) {
    const resolution = stringOption(tree, 'moduleResolution');
    const effective = resolution.value ?? (module.value === 'nodenext' ? 'nodenext' : module.value !== undefined && NODE_MODULES.has(module.value) ? 'node16' : undefined);
    if (resolution.known && module.known && (effective === 'node16' || effective === 'nodenext')) {
      const found = claims(files, (l) => anyClaim(l, OMIT_EXT_RE, { skip: (c) => NON_MODULE_IMPORT_RE.test(c) || /\brequire\b/i.test(c) }));
      if (found.length > 0) {
        const setting = resolution.value !== undefined ? `"moduleResolution": "${resolution.value}"` : `"module": "${module.value}"`;
        const from = (resolution.value !== undefined ? resolution.from : module.from) ?? 'tsconfig.json';
        issues.push({
          id: 'typescript-import-extension-mismatch',
          severity: 'warning',
          category: 'conflict',
          title: 'Possible import-extension mismatch',
          summary:
            `Instructions tell the agent to leave file extensions off imports, but \`${from}\` sets \`${setting}\` and package.json sets \`"type": "module"\`: ` +
            'under that resolution, relative `import` paths in ES module files need an extension (for example `./util.js`).',
          filePaths: [...new Set(found.map((c) => c.file.path))],
          locations: found.slice(0, MAX_EVIDENCE).map((c) => ({ filePath: c.file.path, startLine: c.line, endLine: c.line })),
          evidence: [`${from} ${setting}`, 'package.json "type": "module"', ...evidenceOf(found, repoRoot)],
          ...claimsKey('typescript-import-extension-mismatch', found, [`${from} ${setting}`]),
          recommendation: 'Tell the agent to write relative imports with the `.js` extension, or switch to `"moduleResolution": "bundler"` if a bundler resolves the imports.',
          confidence: 0.65,
        });
      }
    }
  }
  return issues;
}

// ── Pack ──────────────────────────────────────────────────────────────────────

export function detectTypeScript(context: RepoContext): PromptCiIssue[] {
  const { files, packageJson } = context;
  if (files.length === 0) return [];
  const tree = treeFor(context);
  const hasTsConfig = tree.isFile('tsconfig.json');
  const hasTsDep = (['devDependencies', 'dependencies', 'peerDependencies'] as const).some((k) => 'typescript' in packageJson[k]);
  // A script that runs the compiler is a TypeScript signal even with no tsconfig or dependency (a global `tsc`).
  const compilerScripts = compilerScriptsOf(context);
  if (!hasTsConfig && !hasTsDep && compilerScripts.length === 0) return [];
  return [
    ...checkTypecheckGuidance(context, hasTsConfig, compilerScripts),
    ...checkStrictness(context, tree),
    ...checkModuleSystem(context, tree),
  ];
}
