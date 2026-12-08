/**
 * pcic-k1t3.9: the @promptci/mcp server, over its JSON-RPC protocol.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { handle, resolveInside, serve, ToolError, TOOLS, MAX_MESSAGE_BYTES, TOOL_TIMEOUT_MS } from '../src/server.js';
import type { Response } from '../src/server.js';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../src/args.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let repo: string;
let outside: string;

function write(rel: string, content: string): void {
  const full = path.join(repo, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-mcp-'));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-mcp-outside-'));
  write('package.json', JSON.stringify({ name: 'demo', private: true, scripts: { test: 'vitest run' } }));
  write('AGENTS.md', '# Guide\n\nRun `pnpm run test:all` before pushing.\n');
  write('CLAUDE.md', '# Claude\n\nSee AGENTS.md.\n');
  write('docs/README.md', '# Docs\n');
});

afterAll(() => {
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const call = (id: number, name: string, args: Record<string, unknown> = {}) => handle({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, repo, '9.9.9');

type ToolResult = { isError: boolean; content: Array<{ type: string; text: string }>; structuredContent?: Record<string, unknown> };
const result = (r: Response | undefined) => r!.result as unknown as ToolResult;

describe('MCP lifecycle', () => {
  it('answers initialize with the protocol version asked for, or its newest', async () => {
    const r = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } }, repo, '9.9.9');
    expect(r).toMatchObject({ id: 1, result: { protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'promptci', version: '9.9.9' } } });
    const newest = await handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, repo, '9.9.9');
    expect((newest!.result as { protocolVersion: string }).protocolVersion).toBe('2025-06-18');
  });

  it('lists three read-only tools', async () => {
    const r = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, repo, '9.9.9');
    const tools = (r!.result as { tools: typeof TOOLS }).tools;
    expect(tools.map((t) => t.name)).toEqual(['scan', 'check_command', 'effective_context']);
    expect(tools.every((t) => t.annotations.readOnlyHint && !t.annotations.destructiveHint && !t.annotations.openWorldHint)).toBe(true);
  });

  it('answers ping, ignores notifications, and reports unknown methods and bad requests', async () => {
    expect(await handle({ jsonrpc: '2.0', id: 4, method: 'ping' }, repo, '1')).toEqual({ jsonrpc: '2.0', id: 4, result: {} });
    expect(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, repo, '1')).toBeUndefined();
    expect(await handle({ jsonrpc: '2.0', method: 'notifications/whatever' }, repo, '1')).toBeUndefined();
    expect((await handle({ jsonrpc: '2.0', id: 5, method: 'resources/list' }, repo, '1'))!.error!.code).toBe(-32601);
    expect((await handle({ id: 6, method: 'ping' }, repo, '1'))!.error).toEqual({ code: -32600, message: 'Invalid Request' });
    expect((await handle({ jsonrpc: '2.0', id: 7, method: 'ping', params: [1] }, repo, '1'))!.error!.code).toBe(-32602);
    expect((await call(8, 'write_file'))!.error!.code).toBe(-32602);
    expect((await call(9, 'toString'))!.error!.code).toBe(-32602);
    expect(await handle({ jsonrpc: '2.0', id: null, method: 'ping' }, repo, '1')).toMatchObject({ id: null, error: { code: -32600 } });
    expect(await handle({ jsonrpc: '2.0', id: { a: 1 }, method: 'ping' }, repo, '1')).toMatchObject({ id: null, error: { code: -32600 } });
    expect((await handle({ jsonrpc: '2.0', id: 10, method: 'resources/list', params: [] }, repo, '1'))!.error!.code).toBe(-32601);
  });

  it('refuses arguments a tool does not declare', async () => {
    const r = result(await call(30, 'scan', { unknownProp: 1 }));
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toBe('unknown argument: unknownProp; expected path, minSeverity');
  });

  it('versions in lockstep with the CLI and core', () => {
    const version = (p: string) => (JSON.parse(fs.readFileSync(path.resolve(__dirname, p), 'utf8')) as { version: string }).version;
    expect(version('../package.json')).toBe(version('../../cli/package.json'));
    expect(version('../package.json')).toBe(version('../../core/package.json'));
  });
});

describe('MCP tools', () => {
  it('scan returns the health score and findings, with repository-relative files', async () => {
    const out = result(await call(10, 'scan')).structuredContent!;
    expect(typeof out.healthScore).toBe('number');
    expect(out.files).toEqual(expect.arrayContaining(['AGENTS.md', 'CLAUDE.md']));
    const findings = out.findings as Array<{ category: string; file: string | null }>;
    expect(findings.some((f) => f.category === 'command_validity' && f.file === 'AGENTS.md')).toBe(true);
    const high = result(await call(11, 'scan', { minSeverity: 'critical' })).structuredContent!;
    expect((high.findings as unknown[]).length).toBeLessThanOrEqual(findings.length);
  });

  it('check_command reports a missing script and passes one that exists', async () => {
    expect(result(await call(12, 'check_command', { command: 'pnpm run test:all' })).structuredContent).toMatchObject({ status: 'missing' });
    expect(result(await call(13, 'check_command', { command: 'pnpm test' })).structuredContent).toMatchObject({ status: 'ok', scripts: ['test'] });
  });

  it('effective_context lists what each agent loads, and filters by agent', async () => {
    const all = result(await call(14, 'effective_context')).structuredContent as { agents: Array<{ agent: string; contexts: unknown[] }> };
    expect(all.agents.length).toBeGreaterThan(1);
    const claude = result(await call(15, 'effective_context', { agent: 'claude-code' })).structuredContent as { agents: Array<{ agent: string }> };
    expect(claude.agents.map((a) => a.agent)).toEqual(['claude-code']);
    expect(result(await call(16, 'effective_context', { agent: 'nope' })).isError).toBe(true);
  });

  it('check_command says ok is not a safety verdict, in the result and the server instructions', async () => {
    const r = result(await call(30, 'check_command', { command: 'rm -rf /' })).structuredContent!;
    expect(r).toMatchObject({ status: 'ok', notChecked: expect.arrayContaining(['safety']) });
    expect(r.note).toMatch(/not a safety check/);
    const init = await handle({ jsonrpc: '2.0', id: 31, method: 'initialize', params: {} }, repo, '1');
    expect((init!.result as { instructions: string }).instructions).toMatch(/NOT a safety check/);
    expect(TOOLS.find((t) => t.name === 'check_command')!.description).toMatch(/NOT a safety check/);
  });

  it('scans from the root and keeps only the findings under a path', async () => {
    write('docs/AGENTS.md', '# Docs guide\n\nRun `pnpm run docs:build`.\n');
    try {
      const all = result(await call(32, 'scan')).structuredContent as { findings: Array<{ file: string | null }>; files: string[]; healthScore: number };
      const docs = result(await call(33, 'scan', { path: 'docs' })).structuredContent as typeof all;
      expect(docs.files).toEqual(['docs/AGENTS.md']);
      expect(docs.findings.length).toBeGreaterThan(0);
      expect(docs.findings.every((f) => f.file?.startsWith('docs/'))).toBe(true);
      expect(docs.healthScore).toBe(all.healthScore);
    } finally {
      fs.rmSync(path.join(repo, 'docs/AGENTS.md'));
    }
  });

  it('effective_context for a subdirectory includes the files above it', async () => {
    const out = result(await call(34, 'effective_context', { path: 'docs', agent: 'claude-code' })).structuredContent as {
      path: string;
      agents: Array<{ contexts: Array<{ cwd: string; files: Array<{ path: string }> }> }>;
    };
    expect(out.path).toBe('docs');
    const files = out.agents[0]!.contexts.flatMap((c) => c.files.map((f) => f.path));
    expect(files).toContain('CLAUDE.md');
  });

  it('reports bad arguments as tool errors, not protocol errors', async () => {
    const bad = result(await call(17, 'scan', { minSeverity: 'loud' }));
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toMatch(/minSeverity must be one of/);
    expect(result(await call(18, 'check_command', {})).isError).toBe(true);
    expect(result(await call(19, 'check_command', { command: 'pnpm test\nrm -rf /' })).content[0]!.text).toBe('command must be one line');
    expect(result(await call(20, 'scan', { path: 42 })).isError).toBe(true);
  });
});

describe('paths stay inside the root', () => {
  it('resolves a directory inside the root, and refuses .., absolute paths and files', () => {
    expect(resolveInside(repo, 'docs')).toBe(fs.realpathSync(path.join(repo, 'docs')));
    expect(resolveInside(repo, undefined)).toBe(fs.realpathSync(repo));
    expect(() => resolveInside(repo, '..')).toThrow(ToolError);
    expect(() => resolveInside(repo, '../..')).toThrow('no such directory in the repository');
    expect(() => resolveInside(repo, outside)).toThrow('no such directory in the repository');
    expect(() => resolveInside(repo, 'AGENTS.md')).toThrow('not a directory');
    expect(() => resolveInside(repo, 'missing')).toThrow('no such directory');
  });

  it('answers a missing path and a path outside the root alike, so nothing outside can be probed', () => {
    const message = (p: string) => {
      try {
        resolveInside(repo, p);
      } catch (e) {
        return (e as Error).message.replace(p, '<p>');
      }
      return 'resolved';
    };
    expect(message(outside)).toBe(message(path.join(outside, 'does-not-exist')));
    expect(message('../no-such-sibling')).toBe(message(path.relative(repo, outside)));
  });

  it('refuses a link that leads out of the root', (ctx) => {
    try {
      fs.symlinkSync(outside, path.join(repo, 'escape'), 'junction');
    } catch {
      ctx.skip(); // no permission to make links here
      return;
    }
    expect(() => resolveInside(repo, 'escape')).toThrow('no such directory in the repository');
  });

  it('refuses a scan or a check outside the root through the tools', async () => {
    expect(result(await call(21, 'scan', { path: '..' })).content[0]!.text).toMatch(/no such directory in the repository/);
    expect(result(await call(22, 'check_command', { command: 'ls', cwd: '../..' })).isError).toBe(true);
  });
});

describe('stdio transport', () => {
  async function exchange(lines: string[]): Promise<unknown[]> {
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (c: Buffer) => (text += c.toString('utf8')));
    const done = serve(input, output, repo, '9.9.9');
    for (const line of lines) input.write(line);
    input.end();
    await done;
    return text.trim() === '' ? [] : text.trim().split('\n').map((l) => JSON.parse(l) as unknown);
  }

  it('answers each line in order, skips notifications, and answers a batch as one array', async () => {
    const out = await exchange([
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n',
      '{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
      '{"jsonrpc":"2.0","id":2,"method":"ping"}\n',
      '[{"jsonrpc":"2.0","id":3,"method":"ping"},{"jsonrpc":"2.0","method":"notifications/initialized"}]\n',
      '{"jsonrpc":"2.0","id":4,"method":"ping"}',
    ]);
    expect(out).toEqual([
      expect.objectContaining({ id: 1 }),
      { jsonrpc: '2.0', id: 2, result: {} },
      [{ jsonrpc: '2.0', id: 3, result: {} }],
      { jsonrpc: '2.0', id: 4, result: {} },
    ]);
  });

  it('answers a ping sent after a scan before the scan, and still answers tool calls in order', async () => {
    const out = await exchange([
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"scan","arguments":{}}}\n',
      '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"check_command","arguments":{"command":"ls"}}}\n',
      '{"jsonrpc":"2.0","id":3,"method":"ping"}\n',
    ]);
    expect(out.map((r) => (r as { id: number }).id)).toEqual([3, 1, 2]);
  });

  it('gives a tool call that runs past the timeout an error result, and moves on', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (c: Buffer) => (text += c.toString('utf8')));
    const done = serve(input, output, repo, '1', { toolTimeoutMs: 1 });
    input.write('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"scan","arguments":{}}}\n');
    input.write('{"jsonrpc":"2.0","id":2,"method":"ping"}\n');
    input.end();
    await done;
    const out = text.trim().split('\n').map((l) => JSON.parse(l) as { id: number; result: { isError?: boolean; content?: Array<{ text: string }> } });
    const scan = out.find((r) => r.id === 1)!;
    expect(scan.result.isError).toBe(true);
    expect(scan.result.content![0]!.text).toMatch(/did not finish within 1 ms/);
    expect(out.find((r) => r.id === 2)!.result).toEqual({});
    expect(TOOL_TIMEOUT_MS).toBe(120_000);
  });

  it('refuses another call to a tool whose timed-out call is still running, until it ends', async () => {
    const running = new Set<string>();
    const call = (id: number, name: string, args: Record<string, unknown> = {}) =>
      handle({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, repo, '1', { toolTimeoutMs: 1, running }) as Promise<{ result: { isError: boolean; content: Array<{ text: string }> } }>;
    const first = await call(1, 'scan');
    expect(first.result.content[0]!.text).toMatch(/did not finish within 1 ms/);
    expect([...running]).toEqual(['scan']);
    const again = await call(2, 'scan');
    expect(again.result.isError).toBe(true);
    expect(again.result.content[0]!.text).toBe('the last scan call timed out and is still running; try again when it finishes');
    // Other tools are not held.
    expect((await call(3, 'check_command', { command: 'ls' })).result.content[0]!.text).not.toMatch(/still running/);
    await expect.poll(() => running.size, { timeout: 30_000 }).toBe(0);
    expect((await call(4, 'scan')).result.content[0]!.text).not.toMatch(/still running/);
  }, 60_000);

  it('joins a message split across chunks, and reads CRLF line endings', async () => {
    const out = await exchange(['{"jsonrpc":"2.0",', '"id":1,"meth', 'od":"ping"}\r\n{"jsonrpc":"2.0","id":2,"method":"ping"}\r', '\n']);
    expect(out).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }, { jsonrpc: '2.0', id: 2, result: {} }]);
  });

  it('refuses id null, and answers nothing to a tools/call sent as a notification', async () => {
    const out = await exchange([
      '{"jsonrpc":"2.0","id":null,"method":"ping"}\n',
      '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"scan","arguments":{}}}\n',
      '{"jsonrpc":"2.0","id":3,"method":"ping"}\n',
    ]);
    expect(out).toEqual([
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: id must be a string or number' } },
      { jsonrpc: '2.0', id: 3, result: {} },
    ]);
  });

  it('keeps serving after a write throws, and ends quietly when the output breaks', async () => {
    const input = new PassThrough();
    const written: string[] = [];
    let calls = 0;
    const output = new PassThrough();
    output.write = ((chunk: string) => {
      calls++;
      if (calls === 1) throw new Error('write failed');
      written.push(chunk);
      return true;
    }) as typeof output.write;
    const done = serve(input, output, repo, '1');
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n{"jsonrpc":"2.0","id":2,"method":"ping"}\n');
    await new Promise((r) => setTimeout(r, 20));
    output.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' }));
    input.write('{"jsonrpc":"2.0","id":3,"method":"ping"}\n');
    input.end();
    await done; // resolves: no crash, no unhandled rejection
    expect(written.map((w) => (JSON.parse(w) as { id: number }).id)).toEqual([2]);
  });

  it('answers a line that is not JSON with a parse error and keeps serving', async () => {
    const out = await exchange(['not json\n', '{"jsonrpc":"2.0","id":9,"method":"ping"}\n']);
    expect(out).toEqual([{ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { jsonrpc: '2.0', id: 9, result: {} }]);
  });

  it('refuses a line longer than the cap without buffering it', async () => {
    const out = await exchange(['{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"', 'a'.repeat(MAX_MESSAGE_BYTES + 10), '"}}\n', '{"jsonrpc":"2.0","id":2,"method":"ping"}\n']);
    expect(out).toEqual([expect.objectContaining({ id: null, error: expect.objectContaining({ code: -32600 }) }), { jsonrpc: '2.0', id: 2, result: {} }]);
  });
});

describe('command line', () => {
  it('reads --root, --help and --version, and refuses anything else', () => {
    expect(parseArgs([], '/work')).toEqual({ root: path.resolve('/work') });
    expect(parseArgs(['--root', 'repo'], '/work')).toEqual({ root: path.resolve('/work', 'repo') });
    expect(parseArgs(['--root=repo'], '/work')).toEqual({ root: path.resolve('/work', 'repo') });
    expect(parseArgs(['--root'], '/work')).toEqual({ error: '--root needs a directory' });
    expect(parseArgs(['-h'], '/work')).toEqual({ help: true });
    expect(parseArgs(['--version'], '/work')).toEqual({ version: true });
    expect(parseArgs(['--write'], '/work')).toEqual({ error: 'unknown argument: --write' });
  });
});
