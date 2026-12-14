import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { loadConfig } from '../config.js';
import { errorDetail, isMissingPathError, requireDirectoryOrExit } from '../lib/directory.js';
import { SCHEMA_BASE_URL, SCHEMA_KEY, configSchemaUrl } from '../lib/schema-url.js';
import { VSCODE_TRUST_SETTING, workspaceTrustsSchemas } from '../lib/vscode-schema-trust.js';

export type DoctorOptions = {
  scanPath?: string;
};

/**
 * Must match `engines.node` in packages/cli/package.json — doctor previously
 * green-lit Node 20/21, which pnpm then refuses to install under.
 * `doctor.test.ts` asserts the two stay in sync. 22.12 is the first Node 22
 * that loads JSON modules without an ExperimentalWarning; `@promptci/core`
 * imports its data tables as JSON modules (#463).
 */
export const MIN_NODE_VERSION = '22.12';

/** Whether a Node version string (`22.12.0`, `v24.1.0`) is at least {@link MIN_NODE_VERSION}. */
export function meetsMinNodeVersion(version: string): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const [minMajor, minMinor] = MIN_NODE_VERSION.split('.').map((n) => parseInt(n, 10));
  return major > minMajor! || (major === minMajor && minor >= minMinor!);
}

/**
 * Whether something is at `p`. Only a missing path counts as absent; any other
 * failure (EACCES, EIO, ...) is returned so the caller reports it instead of
 * mistaking an unreadable path for a missing one.
 */
async function probePath(p: string): Promise<'present' | 'absent' | { error: unknown }> {
  try {
    await fs.access(p);
    return 'present';
  } catch (err) {
    return isMissingPathError(err) ? 'absent' : { error: err };
  }
}

export async function runDoctor(options: DoctorOptions): Promise<void> {
  const rawPath = options.scanPath ?? process.cwd();
  const resolvedPath = path.resolve(rawPath);

  // Validate scanPath path is directory
  await requireDirectoryOrExit(resolvedPath);

  let criticalFailure = false;

  // 1. Node.js version check
  const isNodeOk = meetsMinNodeVersion(process.versions.node);

  // 2. Report the RUNNING CLI version — the one executing this doctor command.
  // esbuild inlines this package.json at build time (same single source of truth
  // as `promptci --version`), so it is the true version regardless of what a
  // globally-linked `promptci` on PATH resolves to. The old code shelled out to
  // `promptci --version`, which reported the GLOBAL link's version — misleading
  // whenever you run a locally-built or `npx`'d CLI that differs from the global.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const runningVersion = (require('../../package.json') as { version: string }).version;

  // Then note how any globally-linked `promptci` relates to this build.
  //   null  → not linked; true → linked and matching; false → linked but different.
  let globalLinkMatches: boolean | null;
  let globalLinkedVersion = '';
  try {
    globalLinkedVersion = execSync('promptci --version', {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    globalLinkMatches = globalLinkedVersion === runningVersion;
  } catch {
    globalLinkMatches = null;
  }

  // 3. Config schema validation
  let configOk = true;
  let configMsg: string;
  const configPath = path.join(resolvedPath, '.promptci', 'config.json');
  let configAccessError: unknown = null;
  try {
    // R_OK: loadConfig treats an unreadable file as absent, so check readability here.
    await fs.access(configPath, fs.constants.R_OK);
  } catch (err) {
    configAccessError = err;
  }
  // #461: a valid config with no `$schema` line gets a suggestion, never a failure.
  let configLacksSchema = false;
  // VS Code loads that schema only once its address is trusted, so say how.
  let needsVsCodeTrust = false;
  if (configAccessError === null) {
    try {
      await loadConfig(resolvedPath);
      configMsg = 'Valid configuration file found';
      try {
        const parsed: unknown = JSON.parse(await fs.readFile(configPath, 'utf-8'));
        if (typeof parsed === 'object' && parsed !== null) {
          const schema = (parsed as Record<string, unknown>)[SCHEMA_KEY];
          configLacksSchema = !(SCHEMA_KEY in parsed);
          const usesOurSchema = typeof schema === 'string' && schema.startsWith(`${SCHEMA_BASE_URL}/`);
          needsVsCodeTrust = (configLacksSchema || usesOurSchema) && !(await workspaceTrustsSchemas(resolvedPath));
        }
      } catch {
        // loadConfig did not read this file (it resolves outside the scan path): nothing to suggest.
      }
    } catch (err: unknown) {
      configOk = false;
      configMsg = `Invalid configuration: ${err instanceof Error ? err.message : String(err)}`;
    }
  } else if (isMissingPathError(configAccessError)) {
    configMsg = 'No configuration file found (using default rules)';
  } else {
    configOk = false;
    configMsg = `Cannot read ${configPath}: ${errorDetail(configAccessError)}`;
  }

  // 4. Gitignore ignore check.
  // Three outcomes, only one of which is a real misconfiguration:
  //   - not a git repo         → skip; there is nothing to ignore
  //   - git repo, no .gitignore → advisory; `promptci init` offers to add one
  //   - .gitignore without the rule → failure; reports would be committed
  // An unreadable .gitignore or .git (EACCES, EIO, ...) is a failure too: the
  // check could not run, and it must not pass as "no .gitignore".
  type GitignoreState = 'ok' | 'missing-rule' | 'no-gitignore' | 'not-a-repo' | 'unreadable';
  let gitignoreState: GitignoreState;
  let gitignoreMsg: string;
  const gitignorePath = path.join(resolvedPath, '.gitignore');
  try {
    const content = await fs.readFile(gitignorePath, 'utf-8');
    const lines = content.split(/\r?\n/);
    const hasIgnore = lines.some(l => {
      const clean = l.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '');
      return (
        clean === '.promptci' ||
        clean.startsWith('.promptci/') ||
        clean.endsWith('/.promptci') ||
        clean.includes('/.promptci/')
      );
    });
    if (hasIgnore) {
      gitignoreState = 'ok';
      gitignoreMsg = '.promptci/ is ignored in .gitignore';
    } else {
      gitignoreState = 'missing-rule';
      gitignoreMsg = '.promptci/ is not ignored in .gitignore';
    }
  } catch (err) {
    const gitDir = path.join(resolvedPath, '.git');
    const git = isMissingPathError(err) ? await probePath(gitDir) : null;
    if (git === null) {
      gitignoreState = 'unreadable';
      gitignoreMsg = `Cannot read ${gitignorePath}: ${errorDetail(err)}`;
    } else if (git === 'present') {
      gitignoreState = 'no-gitignore';
      gitignoreMsg = 'No .gitignore file found (run "promptci init" to add the .promptci/ rules)';
    } else if (git === 'absent') {
      gitignoreState = 'not-a-repo';
      gitignoreMsg = 'Not a git repository — .promptci/ ignore check skipped';
    } else {
      gitignoreState = 'unreadable';
      gitignoreMsg = `Cannot check for ${gitDir}: ${errorDetail(git.error)}`;
    }
  }

  console.log('PromptCI System Diagnostics (Doctor)');
  console.log('--------------------------------------------------');

  // Print results
  if (isNodeOk) {
    console.log(`\x1b[32m[✓]\x1b[0m Node.js version >= ${MIN_NODE_VERSION} (${process.version})`);
  } else {
    console.log(
      `\x1b[31m[✗]\x1b[0m Node.js version is too old (${process.version}). ` +
        `Upgrade to Node ${MIN_NODE_VERSION} or later`,
    );
    criticalFailure = true;
  }

  console.log(`\x1b[32m[✓]\x1b[0m PromptCI CLI version (running): ${runningVersion}`);
  if (globalLinkMatches === true) {
    console.log(`\x1b[32m[✓]\x1b[0m Global \`promptci\` is linked and matches (${globalLinkedVersion})`);
  } else if (globalLinkMatches === false) {
    console.log(
      `\x1b[33m[!]\x1b[0m Global \`promptci\` on PATH is a different version (${globalLinkedVersion}); ` +
        `it will not match this build`,
    );
  } else {
    console.log(
      `\x1b[33m[!]\x1b[0m Global \`promptci\` is not linked (run npm link -g or pnpm link -g if desired)`,
    );
  }

  if (configOk) {
    console.log(`\x1b[32m[✓]\x1b[0m Config file schema: ${configMsg}`);
    if (configLacksSchema) {
      console.log(
        `\x1b[36m[i]\x1b[0m Editor support: add "${SCHEMA_KEY}": "${configSchemaUrl(runningVersion)}" ` +
          `to .promptci/config.json for completion and typo checks`,
      );
    }
    if (needsVsCodeTrust) {
      console.log(
        `\x1b[36m[i]\x1b[0m VS Code: to load the config's schema, add this to .vscode/settings.json or your user settings: ` +
          VSCODE_TRUST_SETTING,
      );
    }
  } else {
    console.log(`\x1b[31m[✗]\x1b[0m Config file schema: ${configMsg}`);
    criticalFailure = true;
  }

  if (gitignoreState === 'ok') {
    console.log(`\x1b[32m[✓]\x1b[0m Gitignore protection: ${gitignoreMsg}`);
  } else if (gitignoreState === 'missing-rule' || gitignoreState === 'unreadable') {
    console.log(`\x1b[31m[✗]\x1b[0m Gitignore protection: ${gitignoreMsg}`);
    criticalFailure = true;
  } else if (gitignoreState === 'no-gitignore') {
    console.log(`\x1b[33m[!]\x1b[0m Gitignore protection: ${gitignoreMsg}`);
  } else {
    console.log(`\x1b[36m[i]\x1b[0m Gitignore protection: ${gitignoreMsg}`);
  }

  console.log('--------------------------------------------------');
  if (criticalFailure) {
    console.error('\x1b[31mDiagnostics failed: Critical configuration issues detected.\x1b[0m');
    process.exit(1);
  } else {
    console.log('\x1b[32mDiagnostics passed: Local setup is healthy!\x1b[0m');
  }
}
