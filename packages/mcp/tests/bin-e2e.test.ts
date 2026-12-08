/**
 * The bundled promptci-mcp binary over real stdio. Builds dist/ once when it is
 * missing (as cli-e2e does); run `pnpm build` after changing the server.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.resolve(__dirname, '../dist/promptci-mcp.cjs');
const PROJECT_ROOT = path.resolve(__dirname, '../../..');
let repo: string;

beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-mcp-e2e-'));
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { test: 'vitest run' } }));
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), '# Guide\n\nRun `pnpm test`.\n');
  if (fs.existsSync(BIN)) return;
  execSync('pnpm --filter @promptci/core build && pnpm --filter @promptci/mcp build', { cwd: PROJECT_ROOT, stdio: 'pipe' });
}, 120_000);

afterAll(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

function run(args: string[], input = ''): { status: number; stdout: string; stderr: string } {
  const r = spawnSync('node', [BIN, ...args], { input, encoding: 'utf8', timeout: 60_000 });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

describe('promptci-mcp binary', () => {
  it('serves initialize and a tool call over stdio, and writes nothing else to stdout', () => {
    const input = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'check_command', arguments: { command: 'pnpm run missing-script' } } },
    ]
      .map((m) => JSON.stringify(m))
      .join('\n');
    const r = run(['--root', repo], `${input}\n`);
    expect(r.status).toBe(0);
    const lines = r.stdout.trim().split('\n').map((l) => JSON.parse(l) as { id: number; result: Record<string, unknown> });
    expect(lines.map((l) => l.id)).toEqual([1, 2]);
    const version = (JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')) as { version: string }).version;
    expect(lines[0]!.result.serverInfo).toMatchObject({ name: 'promptci', version });
    expect(lines[1]!.result.structuredContent).toMatchObject({ status: 'missing' });
  });

  it('starts with a node shebang, so the npm bin runs it directly', () => {
    expect(fs.readFileSync(BIN, 'utf8').split('\n')[0]).toBe('#!/usr/bin/env node');
  });

  it('exits 2 on a bad argument or a root that is not a directory', () => {
    expect(run(['--nope']).status).toBe(2);
    expect(run(['--root', path.join(repo, 'AGENTS.md')]).status).toBe(2);
  });
});
