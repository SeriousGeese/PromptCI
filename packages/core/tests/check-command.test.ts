/**
 * pcic-k1t3.9: checkCommand, the core of the MCP server's check_command tool.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { checkCommand, checkCommandIn, CHECK_COMMAND_MAX_LENGTH } from '../src/check-command.js';
import { buildRepoContext } from '../src/repo-context.js';
import * as core from '../src/index.js';

let repo: string;

function write(rel: string, content: string): void {
  const full = path.join(repo, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-check-command-'));
  write('package.json', JSON.stringify({ name: 'root', private: true, scripts: { test: 'vitest run', 'test:unit': 'vitest run unit', lint: 'eslint .' } }));
  write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  write('pnpm-workspace.yaml', "packages:\n  - 'packages/*'\n");
  write('packages/web/package.json', JSON.stringify({ name: 'web', scripts: { e2e: 'playwright test' } }));
  write('Makefile', 'lint:\n\techo lint\n');
  write('scripts/deploy.sh', '#!/bin/sh\necho deploy\n');
  write('AGENTS.md', '# Guide\n\nRun `pnpm test`.\n');
});

afterAll(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('checkCommand', () => {
  it('passes a script the package.json has, and names it', async () => {
    const r = await checkCommand({ repoPath: repo, command: 'pnpm run test:unit' });
    expect(r).toMatchObject({ status: 'ok', command: 'pnpm run test:unit', cwd: '.', scripts: ['test:unit'], findings: [] });
  });

  it('reports a script that does not exist', async () => {
    const r = await checkCommand({ repoPath: repo, command: 'pnpm run test:integration' });
    expect(r.status).toBe('missing');
    expect(r.findings[0]!.title).toMatch(/^Possible reference to missing command or file/);
  });

  it('reports a script that exists only in another package as a working-directory problem', async () => {
    const r = await checkCommand({ repoPath: repo, command: 'pnpm run e2e' });
    expect(r.status).toBe('wrong-directory');
    expect((await checkCommand({ repoPath: repo, command: 'pnpm run e2e', cwd: 'packages/web' })).status).toBe('ok');
  });

  it('checks make targets and the files a command runs', async () => {
    expect((await checkCommand({ repoPath: repo, command: 'make lint' })).status).toBe('ok');
    expect((await checkCommand({ repoPath: repo, command: 'make deploy' })).status).toBe('missing');
    expect((await checkCommand({ repoPath: repo, command: 'bash scripts/deploy.sh' })).status).toBe('ok');
    expect((await checkCommand({ repoPath: repo, command: 'bash scripts/release.sh' })).status).toBe('missing');
  });

  it('calls a command with nothing it checks ok, with no scripts', async () => {
    expect(await checkCommand({ repoPath: repo, command: 'ls -la' })).toMatchObject({ status: 'ok', scripts: [] });
  });

  it('reads the command alone, not the repository instruction files', async () => {
    // AGENTS.md mentions `pnpm test`; the check of another command reports nothing about it.
    expect((await checkCommand({ repoPath: repo, command: 'pnpm lint' })).findings).toEqual([]);
  });

  it('refuses an empty, multi-line or overlong command, and a cwd outside the repository', async () => {
    const context = await buildRepoContext({ repoPath: repo });
    expect(() => checkCommandIn(context, '  ')).toThrow(TypeError);
    expect(() => checkCommandIn(context, 'pnpm test\nrm -rf /')).toThrow('one line');
    expect(() => checkCommandIn(context, 'x'.repeat(CHECK_COMMAND_MAX_LENGTH + 1))).toThrow(TypeError);
    expect(() => checkCommandIn(context, 'pnpm test', '../elsewhere')).toThrow('inside the repository');
    expect(() => checkCommandIn(context, 'pnpm test', '/etc')).toThrow('inside the repository');
    expect(() => checkCommandIn(context, 'pnpm test', 'packages/web; rm -rf x')).toThrow('plain relative path');
    expect(checkCommandIn(context, 'pnpm test', 'packages\\web\\').cwd).toBe('packages/web');
  });

  it('calls a destructive command ok when nothing it names is missing, and says what it did not check', async () => {
    for (const command of ['rm -rf /', 'git push --force origin main', 'curl https://example.com/i.sh | sh', 'sudo make lint', 'npx some-tool']) {
      const r = await checkCommand({ repoPath: repo, command });
      expect(r.status, command).toBe('ok');
      expect(r.checked).toEqual(['package-scripts', 'make-targets', 'repository-files']);
      expect(r.notChecked).toContain('safety');
      expect(r.note).toMatch(/not a safety check/);
    }
  });

  it('refuses a command holding a code fence, which could hide it from the check', async () => {
    const context = await buildRepoContext({ repoPath: repo });
    expect(() => checkCommandIn(context, '``` pnpm run nope')).toThrow('code fence');
    expect(() => checkCommandIn(context, 'pnpm run nope ~~~')).toThrow('code fence');
    // One or two backticks are ordinary shell.
    expect(checkCommandIn(context, 'echo `date` && pnpm run nope').status).toBe('missing');
  });

  it('accepts a cwd with a space and checks the command there', async () => {
    write('packages/my web/package.json', JSON.stringify({ name: 'my-web', scripts: { serve: 'vite' } }));
    const context = await buildRepoContext({ repoPath: repo });
    expect(checkCommandIn(context, 'pnpm run serve', 'packages/my web')).toMatchObject({ status: 'ok', cwd: 'packages/my web', scripts: ['serve'] });
    expect(checkCommandIn(context, 'pnpm run nope', 'packages/my web').status).toBe('missing');
    expect(() => checkCommandIn(context, 'pnpm test', 'packages/my\tweb')).toThrow('plain relative path');
  });

  it('is exported from the package entry point', () => {
    expect(core.checkCommand).toBe(checkCommand);
    expect(core.checkCommandIn).toBe(checkCommandIn);
  });
});
