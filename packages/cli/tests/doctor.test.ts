import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { runDoctor, MIN_NODE_VERSION, meetsMinNodeVersion } from '../src/commands/doctor.js';

async function makeTempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'promptci-doctor-test-'));
}

describe('promptci doctor CLI command', () => {
  let tmpDir: string;
  let stdoutOutput: string;
  let stderrOutput: string;
  let exitCode: number | undefined;
  let originalVersions: typeof process.versions;

  beforeEach(async () => {
    tmpDir = await makeTempDir();
    stdoutOutput = '';
    stderrOutput = '';
    exitCode = undefined;
    originalVersions = { ...process.versions };

    vi.spyOn(process, 'exit').mockImplementation((code?: number | string) => {
      exitCode = typeof code === 'number' ? code : 0;
      throw new Error(`process.exit(${code})`);
    });

    vi.spyOn(console, 'log').mockImplementation((...msg) => {
      stdoutOutput += msg.join(' ') + '\n';
    });

    vi.spyOn(console, 'error').mockImplementation((...msg) => {
      stderrOutput += msg.join(' ') + '\n';
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    Object.defineProperty(process, 'versions', {
      value: originalVersions,
      configurable: true,
    });
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('passes cleanly when Node version, config, and gitignore are configured', async () => {
    // 1. Set up Node version to 22
    Object.defineProperty(process, 'versions', {
      value: { node: '22.12.0' },
      configurable: true,
    });

    // 2. Set up valid config
    const configDir = path.join(tmpDir, '.promptci');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'config.json'),
      JSON.stringify({ severityThreshold: 'warning', projectType: 'typescript' }),
      'utf-8'
    );

    // 3. Set up gitignore containing .promptci/
    await fs.writeFile(path.join(tmpDir, '.gitignore'), 'node_modules/\n.promptci/\n', 'utf-8');

    await runDoctor({ scanPath: tmpDir });

    expect(stdoutOutput).toContain(`Node.js version >= ${MIN_NODE_VERSION}`);
    // doctor reports the RUNNING CLI version (from its own package.json), not
    // whatever a globally-linked `promptci` on PATH resolves to.
    expect(stdoutOutput).toMatch(/PromptCI CLI version \(running\): \d+\.\d+\.\d+/);
    expect(stdoutOutput).toContain('Config file schema: Valid configuration file found');
    expect(stdoutOutput).toContain('Gitignore protection: .promptci/ is ignored in .gitignore');
    expect(stdoutOutput).toContain('Diagnostics passed: Local setup is healthy!');
  });

  it('suggests a $schema line for a valid config without one, and still passes (#461)', async () => {
    Object.defineProperty(process, 'versions', { value: { node: '22.12.0' }, configurable: true });
    const configDir = path.join(tmpDir, '.promptci');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(path.join(configDir, 'config.json'), JSON.stringify({ projectType: 'typescript' }), 'utf-8');
    await fs.writeFile(path.join(tmpDir, '.gitignore'), '.promptci/\n', 'utf-8');

    await runDoctor({ scanPath: tmpDir });

    expect(stdoutOutput).toMatch(
      /Editor support: add "\$schema": "https:\/\/promptci\.seriousgeese\.dev\/schemas\/\d+\.\d+\.\d+\/config\.schema\.json" to \.promptci\/config\.json/,
    );
    expect(stdoutOutput).toContain('Diagnostics passed: Local setup is healthy!');
  });

  it('says nothing about $schema when the config has one, or when there is no config (#461)', async () => {
    Object.defineProperty(process, 'versions', { value: { node: '22.12.0' }, configurable: true });
    await fs.writeFile(path.join(tmpDir, '.gitignore'), '.promptci/\n', 'utf-8');

    await runDoctor({ scanPath: tmpDir });
    expect(stdoutOutput).not.toContain('Editor support');

    const configDir = path.join(tmpDir, '.promptci');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'config.json'),
      JSON.stringify({ $schema: 'https://promptci.seriousgeese.dev/schemas/config.schema.json', projectType: 'typescript' }),
      'utf-8',
    );
    await runDoctor({ scanPath: tmpDir });
    expect(stdoutOutput).toContain('Config file schema: Valid configuration file found');
    expect(stdoutOutput).not.toContain('Editor support');
  });

  describe('VS Code schema trust hint (#465)', () => {
    const SETTING = '"json.schemaDownload.trustedDomains": { "https://promptci.seriousgeese.dev/": true }';
    const OURS = 'https://promptci.seriousgeese.dev/schemas/0.5.3/config.schema.json';

    async function doctorOutput(config: object | null, vscodeSettings?: string): Promise<string> {
      Object.defineProperty(process, 'versions', { value: { node: '22.12.0' }, configurable: true });
      await fs.writeFile(path.join(tmpDir, '.gitignore'), '.promptci/\n', 'utf-8');
      if (config) {
        await fs.mkdir(path.join(tmpDir, '.promptci'), { recursive: true });
        await fs.writeFile(path.join(tmpDir, '.promptci', 'config.json'), JSON.stringify(config), 'utf-8');
      }
      if (vscodeSettings !== undefined) {
        await fs.mkdir(path.join(tmpDir, '.vscode'), { recursive: true });
        await fs.writeFile(path.join(tmpDir, '.vscode', 'settings.json'), vscodeSettings, 'utf-8');
      }
      await runDoctor({ scanPath: tmpDir });
      expect(stdoutOutput).toContain('Diagnostics passed: Local setup is healthy!');
      return stdoutOutput;
    }

    it('prints the setting for a config that uses our schema address', async () => {
      expect(await doctorOutput({ $schema: OURS })).toContain(SETTING);
    });

    it('prints the setting beside the suggestion to add $schema', async () => {
      const output = await doctorOutput({ projectType: 'typescript' });
      expect(output).toContain('Editor support');
      expect(output).toContain(SETTING);
    });

    it('is silent with no config, and for a schema from somewhere else', async () => {
      expect(await doctorOutput(null)).not.toContain('VS Code');
      expect(await doctorOutput({ $schema: './config.schema.json' })).not.toContain('VS Code');
    });

    it('is silent when .vscode/settings.json, comments included, trusts the address', async () => {
      const output = await doctorOutput({ $schema: OURS }, `{\n  // schemas\n  ${SETTING},\n}\n`);
      expect(output).not.toContain('VS Code');
    });

    it('still prints when the only entry is commented out, and not when a live one follows it', async () => {
      expect(await doctorOutput({ $schema: OURS }, `{\n  // ${SETTING}\n}\n`)).toContain(SETTING);
      stdoutOutput = '';
      expect(await doctorOutput({ $schema: OURS }, `{\n  // ${SETTING}\n  ${SETTING}\n}\n`)).not.toContain('VS Code');
    });

    it.each([
      ['a list, which VS Code ignores', '["https://promptci.seriousgeese.dev/"]'],
      ['false', '{ "https://promptci.seriousgeese.dev/": false }'],
      ['another address', '{ "https://example.com/": true }'],
    ])('still prints when the setting is %s', async (_label, value) => {
      const output = await doctorOutput({ $schema: OURS }, `{ "json.schemaDownload.trustedDomains": ${value} }`);
      expect(output).toContain(SETTING);
    });
  });

  it('doctor performs no network requests', async () => {
    Object.defineProperty(process, 'versions', {
      value: { node: '22.12.0' },
      configurable: true,
    });
    await fs.writeFile(path.join(tmpDir, '.gitignore'), '.promptci/\n', 'utf-8');

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await runDoctor({ scanPath: tmpDir });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(stdoutOutput).toContain('Diagnostics passed: Local setup is healthy!');
  });

  it.each(['21.7.3', '22.11.0'])(`fails if Node.js version is < ${MIN_NODE_VERSION} (%s)`, async (node) => {
    Object.defineProperty(process, 'versions', {
      value: { node },
      configurable: true,
    });

    // Valid config
    const configDir = path.join(tmpDir, '.promptci');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'config.json'),
      JSON.stringify({ severityThreshold: 'warning' }),
      'utf-8'
    );
    await fs.writeFile(path.join(tmpDir, '.gitignore'), '.promptci/\n', 'utf-8');

    let errorThrown = false;
    try {
      await runDoctor({ scanPath: tmpDir });
    } catch {
      errorThrown = true;
    }

    expect(errorThrown).toBe(true);
    expect(exitCode).toBe(1);
    expect(stdoutOutput).toContain('Node.js version is too old');
    expect(stderrOutput).toContain('Diagnostics failed: Critical configuration issues detected.');
  });

  it('fails if .promptci/config.json is invalid JSON', async () => {
    Object.defineProperty(process, 'versions', {
      value: { node: '22.12.0' },
      configurable: true,
    });

    // Invalid config file
    const configDir = path.join(tmpDir, '.promptci');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(path.join(configDir, 'config.json'), '{ invalid json }', 'utf-8');
    await fs.writeFile(path.join(tmpDir, '.gitignore'), '.promptci/\n', 'utf-8');

    let errorThrown = false;
    try {
      await runDoctor({ scanPath: tmpDir });
    } catch {
      errorThrown = true;
    }

    expect(errorThrown).toBe(true);
    expect(exitCode).toBe(1);
    expect(stdoutOutput).toContain('Config file schema: Invalid configuration');
    expect(stderrOutput).toContain('Diagnostics failed: Critical configuration issues detected.');
  });

  it('fails if .promptci/ is not ignored in .gitignore', async () => {
    Object.defineProperty(process, 'versions', {
      value: { node: '22.12.0' },
      configurable: true,
    });

    // Valid config but gitignore is empty
    const configDir = path.join(tmpDir, '.promptci');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'config.json'),
      JSON.stringify({ severityThreshold: 'warning' }),
      'utf-8'
    );
    await fs.writeFile(path.join(tmpDir, '.gitignore'), 'node_modules/\n', 'utf-8');

    let errorThrown = false;
    try {
      await runDoctor({ scanPath: tmpDir });
    } catch {
      errorThrown = true;
    }

    expect(errorThrown).toBe(true);
    expect(exitCode).toBe(1);
    expect(stdoutOutput).toContain('Gitignore protection: .promptci/ is not ignored in .gitignore');
  });

  it('passes if .gitignore ignores .promptci in different valid patterns', async () => {
    Object.defineProperty(process, 'versions', {
      value: { node: '22.12.0' },
      configurable: true,
    });

    const configDir = path.join(tmpDir, '.promptci');
    await fs.mkdir(configDir, { recursive: true });
    await fs.writeFile(
      path.join(configDir, 'config.json'),
      JSON.stringify({ severityThreshold: 'warning' }),
      'utf-8'
    );

    // Test with /.promptci (without trailing slash, absolute from root)
    await fs.writeFile(path.join(tmpDir, '.gitignore'), '/.promptci\n', 'utf-8');

    await runDoctor({ scanPath: tmpDir });

    expect(stdoutOutput).toContain('Gitignore protection: .promptci/ is ignored in .gitignore');
  });

  // BUG-17.2: a directory with no .gitignore was a *critical* failure, so
  // `promptci doctor` exited 1 in any non-git directory.
  it('does not fail diagnostics in a directory with no .gitignore', async () => {
    Object.defineProperty(process, 'versions', {
      value: { node: '22.12.0' },
      configurable: true,
    });

    await runDoctor({ scanPath: tmpDir });

    expect(exitCode).toBeUndefined();
    expect(stdoutOutput).toContain('Not a git repository');
    expect(stdoutOutput).toContain('Diagnostics passed: Local setup is healthy!');
  });

  it('warns (but does not fail) in a git repo with no .gitignore', async () => {
    Object.defineProperty(process, 'versions', {
      value: { node: '22.12.0' },
      configurable: true,
    });
    await fs.mkdir(path.join(tmpDir, '.git'), { recursive: true });

    await runDoctor({ scanPath: tmpDir });

    expect(exitCode).toBeUndefined();
    expect(stdoutOutput).toContain('No .gitignore file found');
    expect(stdoutOutput).toContain('Diagnostics passed: Local setup is healthy!');
  });

  // BUG-17.3: doctor green-lit Node 20/21 while every package declares >=22.
  it('keeps the Node floor in sync with package.json engines', async () => {
    const pkg = JSON.parse(
      await fs.readFile(new URL('../package.json', import.meta.url), 'utf-8'),
    ) as { engines?: { node?: string } };
    expect(pkg.engines?.node).toBe(`>=${MIN_NODE_VERSION}`);
  });

  it('compares Node versions on major and minor', () => {
    expect(meetsMinNodeVersion('22.12.0')).toBe(true);
    expect(meetsMinNodeVersion('v22.12.0')).toBe(true);
    expect(meetsMinNodeVersion('22.22.1')).toBe(true);
    expect(meetsMinNodeVersion('24.0.0')).toBe(true);
    expect(meetsMinNodeVersion('22.11.9')).toBe(false);
    expect(meetsMinNodeVersion('22.2.0')).toBe(false);
    expect(meetsMinNodeVersion('21.99.0')).toBe(false);
  });
});
