/**
 * Built-in data tables.
 *
 * The lists the detectors look things up in (deprecated packages, vague phrases,
 * credential shapes and the like) live as JSON under `./data/`, one file per
 * table, so the data is separate from detector code. Each file is
 * `{ table, description, entries }`; an entry is an object with one stable key
 * field, or a bare string that is its own key. Order is kept: several detectors
 * report the first entry that matches.
 *
 * The files are imported statically, so a bundler inlines them and the compiled
 * package loads them as modules: nothing here reads a file, the network or the
 * clock at scan time. A pattern is stored as a source string with its flags and
 * compiled once, when the detector that owns it loads.
 *
 * The shapes are declared in data-table-extensions.ts. data-tables.test.ts checks
 * the built-in tables against them, not at run time; entries a user adds (#464)
 * are checked against the same shapes at run time.
 * Docs/architecture.md lists the tables.
 */

import aliasLikeImportNames from './data/alias-like-import-names.json' with { type: 'json' };
import binProviders from './data/bin-providers.json' with { type: 'json' };
import boilerplateHeadings from './data/boilerplate-headings.json' with { type: 'json' };
import ciServiceSynonyms from './data/ci-service-synonyms.json' with { type: 'json' };
import claudeCodeTools from './data/claude-code-tools.json' with { type: 'json' };
import competingTechnologies from './data/competing-technologies.json' with { type: 'json' };
import credentialVendorDomains from './data/credential-vendor-domains.json' with { type: 'json' };
import deprecatedPackages from './data/deprecated-packages.json' with { type: 'json' };
import destructiveCommands from './data/destructive-commands.json' with { type: 'json' };
import genericBareFilenames from './data/generic-bare-filenames.json' with { type: 'json' };
import gitignoredCredentialPaths from './data/gitignored-credential-paths.json' with { type: 'json' };
import oldVersionPatterns from './data/old-version-patterns.json' with { type: 'json' };
import packageManagerBuiltins from './data/package-manager-builtins.json' with { type: 'json' };
import placeholderPackageNames from './data/placeholder-package-names.json' with { type: 'json' };
import placeholderPackageScopes from './data/placeholder-package-scopes.json' with { type: 'json' };
import placeholderPasswords from './data/placeholder-passwords.json' with { type: 'json' };
import secretShapes from './data/secret-shapes.json' with { type: 'json' };
import vaguePhrases from './data/vague-phrases.json' with { type: 'json' };

/** A regular expression stored as data: its source and its flags, both explicit. */
export type TablePattern = { pattern: string; flags: string };

/** Compiles a stored pattern. Call it at module load, once per entry. */
export function compileTablePattern(entry: TablePattern): RegExp {
  return new RegExp(entry.pattern, entry.flags);
}

/** Fields any object entry may carry besides its own: `note` is for maintainers and is never read. */
type Note = { note?: string };

export type DeprecatedPackageEntry = Note & {
  /** Key: the npm package name. */
  name: string;
  /** What the maintainers say, cautiously worded. */
  status: string;
  replacement: string;
  /** A bare code span of the name counts as a mention. False for a name that is also an ordinary word. */
  distinctive: boolean;
  /** Also a command-line tool, so `npx name ...` counts as a mention. */
  command: boolean;
};

export type OldVersionPatternEntry = Note & TablePattern & {
  /** Key: what the finding calls the version range. */
  label: string;
};

export type VaguePhraseEntry = Note & {
  /** Key: the phrase, lower case. */
  phrase: string;
  signal: 'high' | 'soft';
};

export type SecretShapeEntry = Note & TablePattern & {
  /** Key. Two shapes may share a `kind`. */
  id: string;
  /** What the finding calls the credential. */
  kind: string;
  /** Characters of the fixed prefix. Absent where inline-secrets.ts computes it. */
  prefix?: number;
  /** The fewest distinct characters the random part must hold, when not the default. */
  minDistinct?: number;
};

export type GitignoredCredentialPathEntry = Note & TablePattern & {
  /** Key. */
  id: string;
};

export type CiServiceSynonymEntry = Note & TablePattern & {
  /** Key. */
  id: string;
  /** Words that count as mentioning the service. */
  terms: readonly string[];
};

export type DestructiveCommandEntry = Note & TablePattern & {
  /** Key: the command as the finding names it. */
  name: string;
};

export type CompetingTechnologyEntry = Note & {
  /** Key: `termA` and `termB` together. */
  termA: string;
  termB: string;
  /** What the two compete over, as the finding words it. */
  dimension: string;
};

export type BinProviderEntry = Note & {
  /** Key: the binary name. */
  bin: string;
  /** Packages that install it. */
  packages: readonly string[];
};

export type PackageManagerBuiltinsEntry = Note & {
  /** Key. */
  tool: 'pnpm' | 'npm' | 'yarn' | 'bun';
  commands: readonly string[];
};

export type CredentialVendorDomainsEntry = Note & {
  /** Key: the service. */
  id: string;
  /** Upper-case environment-variable name prefixes of the service's own credentials (`AWS_`). */
  prefixes: readonly string[];
  /** Lower-case domains of the service; a host matches one or any subdomain of one. */
  domains: readonly string[];
};

export type ClaudeCodeToolEntry = Note & {
  /** Key: the tool name. */
  name: string;
  status: 'current' | 'legacy';
};

/** One built-in table: its entries and the field that keys them (`null` when entries are bare strings). */
export type DataTable<T> = {
  /** The table's name, which is also its file name under `data/` without `.json`. */
  name: string;
  description: string;
  /** The field or fields that identify an entry, or `null` for a list of strings. */
  key: readonly string[] | null;
  entries: readonly T[];
};

function table<T>(file: { table: string; description: string; entries: readonly unknown[] }, key: readonly string[] | null): DataTable<T> {
  return { name: file.table, description: file.description, key, entries: file.entries as readonly T[] };
}

export const DEPRECATED_PACKAGES_TABLE = table<DeprecatedPackageEntry>(deprecatedPackages, ['name']);
export const OLD_VERSION_PATTERNS_TABLE = table<OldVersionPatternEntry>(oldVersionPatterns, ['label']);
export const VAGUE_PHRASES_TABLE = table<VaguePhraseEntry>(vaguePhrases, ['phrase']);
export const SECRET_SHAPES_TABLE = table<SecretShapeEntry>(secretShapes, ['id']);
export const GITIGNORED_CREDENTIAL_PATHS_TABLE = table<GitignoredCredentialPathEntry>(gitignoredCredentialPaths, ['id']);
export const CI_SERVICE_SYNONYMS_TABLE = table<CiServiceSynonymEntry>(ciServiceSynonyms, ['id']);
export const DESTRUCTIVE_COMMANDS_TABLE = table<DestructiveCommandEntry>(destructiveCommands, ['name']);
export const COMPETING_TECHNOLOGIES_TABLE = table<CompetingTechnologyEntry>(competingTechnologies, ['termA', 'termB']);
export const CREDENTIAL_VENDOR_DOMAINS_TABLE = table<CredentialVendorDomainsEntry>(credentialVendorDomains, ['id']);
export const BIN_PROVIDERS_TABLE = table<BinProviderEntry>(binProviders, ['bin']);
export const PACKAGE_MANAGER_BUILTINS_TABLE = table<PackageManagerBuiltinsEntry>(packageManagerBuiltins, ['tool']);
export const CLAUDE_CODE_TOOLS_TABLE = table<ClaudeCodeToolEntry>(claudeCodeTools, ['name']);
export const PLACEHOLDER_PASSWORDS_TABLE = table<string>(placeholderPasswords, null);
export const GENERIC_BARE_FILENAMES_TABLE = table<string>(genericBareFilenames, null);
export const BOILERPLATE_HEADINGS_TABLE = table<string>(boilerplateHeadings, null);
export const PLACEHOLDER_PACKAGE_NAMES_TABLE = table<string>(placeholderPackageNames, null);
export const PLACEHOLDER_PACKAGE_SCOPES_TABLE = table<string>(placeholderPackageScopes, null);
export const ALIAS_LIKE_IMPORT_NAMES_TABLE = table<string>(aliasLikeImportNames, null);

/** Every built-in table, in name order. */
export const DATA_TABLES: readonly DataTable<unknown>[] = [
  ALIAS_LIKE_IMPORT_NAMES_TABLE,
  BIN_PROVIDERS_TABLE,
  BOILERPLATE_HEADINGS_TABLE,
  CI_SERVICE_SYNONYMS_TABLE,
  CLAUDE_CODE_TOOLS_TABLE,
  COMPETING_TECHNOLOGIES_TABLE,
  CREDENTIAL_VENDOR_DOMAINS_TABLE,
  DEPRECATED_PACKAGES_TABLE,
  DESTRUCTIVE_COMMANDS_TABLE,
  GENERIC_BARE_FILENAMES_TABLE,
  GITIGNORED_CREDENTIAL_PATHS_TABLE,
  OLD_VERSION_PATTERNS_TABLE,
  PACKAGE_MANAGER_BUILTINS_TABLE,
  PLACEHOLDER_PACKAGE_NAMES_TABLE,
  PLACEHOLDER_PACKAGE_SCOPES_TABLE,
  PLACEHOLDER_PASSWORDS_TABLE,
  SECRET_SHAPES_TABLE,
  VAGUE_PHRASES_TABLE,
];
