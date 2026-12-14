import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { SCHEMA_BASE_URL } from './schema-url.js';

/** The address VS Code has to trust before it loads a `$schema` from the site. */
const TRUSTED_ADDRESS = `${new URL(SCHEMA_BASE_URL).origin}/`;

/**
 * The VS Code setting that trusts the schema address. The value is an object:
 * VS Code ignores the address when it is written as a list.
 */
export const VSCODE_TRUST_SETTING = `"json.schemaDownload.trustedDomains": { "${TRUSTED_ADDRESS}": true }`;

/** The address set to `true`, on a line that is not commented out. */
const TRUSTED_ENTRY = new RegExp(
  `^(?!\\s*//).*"${TRUSTED_ADDRESS.replaceAll('.', '\\.')}"\\s*:\\s*true\\b`,
  'm',
);

/**
 * Whether the repository's own `.vscode/settings.json` already trusts the address.
 * The file is JSON with comments, so it is searched rather than parsed. A user's
 * personal settings are not read: the hint stays for someone who trusted it there.
 */
export async function workspaceTrustsSchemas(dir: string): Promise<boolean> {
  try {
    const settings = await fs.readFile(path.join(dir, '.vscode', 'settings.json'), 'utf-8');
    return TRUSTED_ENTRY.test(settings);
  } catch {
    return false;
  }
}
