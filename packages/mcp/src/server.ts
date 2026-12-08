/**
 * @promptci/mcp: a read-only Model Context Protocol server over stdio (pcic-k1t3.9).
 *
 * Three tools, all read-only and deterministic (no model call, no network):
 *  - `scan`: PromptCI's findings for the repository (or a directory in it);
 *  - `check_command`: whether a command an agent is about to run exists in this
 *    repository (a package script, a make target, a file it names);
 *  - `effective_context`: what each agent loads every turn, and what it ignores.
 *
 * The transport is newline-delimited JSON-RPC 2.0 on stdin/stdout, hand-rolled so the
 * package has no runtime dependency beyond the bundled core. Every path a tool takes
 * is resolved inside the root the server was started in (`--root <dir>`, default the
 * working directory) and refused if it leaves it, through `..` or a link.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { checkCommand, scan } from '@promptci/core';
import type { PromptCiIssue, ScanReport } from '@promptci/core';

export const SERVER_NAME = 'promptci';
/** Where the checks are documented. */
export const SITE_URL = 'https://promptci.seriousgeese.dev';
/** Protocol revisions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
/** At most this many findings in one `scan` result; the rest are counted. */
export const MAX_FINDINGS = 200;
/** A request line longer than this is refused unread. */
export const MAX_MESSAGE_BYTES = 1024 * 1024;

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonRpcId = string | number | null;
type Request = { jsonrpc: '2.0'; id?: JsonRpcId; method: string; params?: unknown };
export type Response = { jsonrpc: '2.0'; id: JsonRpcId; result?: Json; error?: { code: number; message: string } };

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const SEVERITIES = ['info', 'warning', 'high', 'critical'] as const;

export const TOOLS = [
  {
    name: 'scan',
    title: 'Scan instruction files',
    description:
      "Run PromptCI on this repository's AI instruction files (CLAUDE.md, AGENTS.md, Cursor rules, Copilot instructions, skills, MCP config) " +
      'and return the health score and findings: conflicts, stale or broken commands, duplicated text, context bloat, risky config. ' +
      'Read-only and deterministic.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'A directory inside the repository to scan. Defaults to the repository root.' },
        minSeverity: { type: 'string', enum: [...SEVERITIES], description: 'Leave out findings below this severity. Defaults to info.' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Scan instruction files', ...READ_ONLY },
  },
  {
    name: 'check_command',
    title: 'Check a command',
    description:
      'Check whether a shell command exists in this repository before running it: a package.json script (npm, pnpm, yarn, bun), ' +
      'a make target, or a file it runs. Returns ok, missing, wrong-directory or unchecked, with what was found. Runs nothing. ' +
      'ok means nothing it checks appears missing; paths outside the repository and system commands are not checked.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'One command line, for example `pnpm run test:unit` or `make lint`.' },
        cwd: { type: 'string', description: 'The directory, inside the repository, it would run in. Defaults to the repository root.' },
      },
      required: ['command'],
      additionalProperties: false,
    },
    annotations: { title: 'Check a command', ...READ_ONLY },
  },
  {
    name: 'effective_context',
    title: 'Show effective context per agent',
    description:
      'For each coding agent (Claude Code, Codex, Cursor, Copilot, Gemini CLI and others), list the instruction files it loads on every ' +
      'turn in each working directory, the tokens that costs, and the files it will not load, with the reason from the dated loader table.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'A directory inside the repository. Defaults to the repository root.' },
        agent: { type: 'string', description: 'Only this agent (for example claude-code, codex, cursor).' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Show effective context per agent', ...READ_ONLY },
  },
] as const;

/** A tool failure the caller can act on: reported as a tool error, not a protocol error. */
export class ToolError extends Error {}

/** `requested` resolved inside `root`; throws when it leaves the root (by `..` or a link), is missing, or is not a directory. */
export function resolveInside(root: string, requested: unknown): string {
  if (requested !== undefined && typeof requested !== 'string') throw new ToolError('path must be a string');
  const realRoot = fs.realpathSync(root);
  const target = path.resolve(realRoot, requested ?? '.');
  let real: string;
  try {
    real = fs.realpathSync(target);
  } catch {
    throw new ToolError(`no such directory: ${requested ?? '.'}`);
  }
  const rel = path.relative(realRoot, real);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new ToolError(`path is outside the repository: ${requested}`);
  if (!fs.statSync(real).isDirectory()) throw new ToolError(`not a directory: ${requested}`);
  return real;
}

const toPosix = (p: string) => p.split(path.sep).join('/');

function findingOut(issue: PromptCiIssue, dir: string): Json {
  const loc = issue.locations[0];
  return {
    id: issue.id,
    severity: issue.severity,
    category: issue.category,
    title: issue.title,
    summary: issue.summary,
    recommendation: issue.recommendation,
    file: loc ? toPosix(path.isAbsolute(loc.filePath) ? path.relative(dir, loc.filePath) : loc.filePath) : null,
    line: loc?.startLine ?? null,
  };
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  if (v !== undefined && typeof v !== 'string') throw new ToolError(`${key} must be a string`);
  return v;
}

async function runScan(root: string, args: Record<string, unknown>): Promise<Json> {
  const dir = resolveInside(root, stringArg(args, 'path'));
  const min = stringArg(args, 'minSeverity') ?? 'info';
  const rank = SEVERITIES.indexOf(min as (typeof SEVERITIES)[number]);
  if (rank < 0) throw new ToolError(`minSeverity must be one of ${SEVERITIES.join(', ')}`);
  const report: ScanReport = await scan({ repoPath: dir });
  const kept = report.issues.filter((i) => SEVERITIES.indexOf(i.severity) >= rank);
  return {
    healthScore: report.healthScore,
    files: report.filesScanned.map((f) => f.relativePath ?? toPosix(path.relative(dir, f.path))),
    findings: kept.slice(0, MAX_FINDINGS).map((i) => findingOut(i, dir)),
    omitted: Math.max(0, kept.length - MAX_FINDINGS),
    docs: `${SITE_URL}/docs/checks`,
  };
}

async function runCheckCommand(root: string, args: Record<string, unknown>): Promise<Json> {
  const command = stringArg(args, 'command');
  if (command === undefined || command.trim() === '') throw new ToolError('command must be a non-empty string');
  const realRoot = fs.realpathSync(root);
  const dir = resolveInside(realRoot, stringArg(args, 'cwd'));
  try {
    const result = await checkCommand({ repoPath: realRoot, command, cwd: toPosix(path.relative(realRoot, dir)) || '.' });
    return result as unknown as Json;
  } catch (err) {
    if (err instanceof TypeError) throw new ToolError(err.message);
    throw err;
  }
}

async function runEffectiveContext(root: string, args: Record<string, unknown>): Promise<Json> {
  const dir = resolveInside(root, stringArg(args, 'path'));
  const agent = stringArg(args, 'agent');
  const report = await scan({ repoPath: dir });
  const ec = report.effectiveContext;
  if (!ec) return { agents: [], unavailable: 'this scan did not build a load model' };
  const agents = agent === undefined ? ec.agents : ec.agents.filter((a) => a.agent === agent);
  if (agent !== undefined && agents.length === 0) throw new ToolError(`unknown agent: ${agent}; one of ${ec.agents.map((a) => a.agent).join(', ')}`);
  return { ...ec, agents } as unknown as Json;
}

const HANDLERS: Record<string, (root: string, args: Record<string, unknown>) => Promise<Json>> = {
  scan: runScan,
  check_command: runCheckCommand,
  effective_context: runEffectiveContext,
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One message's response, or undefined for a notification. Never throws. */
export async function handle(message: unknown, root: string, version: string): Promise<Response | undefined> {
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    const id = isObject(message) && (typeof message.id === 'string' || typeof message.id === 'number') ? message.id : null;
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } };
  }
  const req = message as Request;
  const isNotification = !('id' in message);
  const id: JsonRpcId = typeof req.id === 'string' || typeof req.id === 'number' ? req.id : null;
  // MCP request ids are strings or numbers; null or anything else is an invalid request.
  if (!isNotification && id === null) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: id must be a string or number' } };
  const ok = (result: Json): Response | undefined => (isNotification ? undefined : { jsonrpc: '2.0', id, result });
  const fail = (code: number, msg: string): Response | undefined => (isNotification ? undefined : { jsonrpc: '2.0', id, error: { code, message: msg } });
  const known = ['initialize', 'ping', 'tools/list', 'tools/call'].includes(req.method);
  if (known && req.params !== undefined && !isObject(req.params)) return fail(-32602, 'params must be an object');
  const params = (isObject(req.params) ? req.params : {}) as Record<string, unknown>;

  switch (req.method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : undefined;
      const protocolVersion = asked && (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return ok({
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, title: 'PromptCI', version },
        instructions:
          'PromptCI checks AI instruction files without calling a model. Use check_command before running a repository command you ' +
          'read in an instruction file, scan to review instruction health, and effective_context to see what each agent loads.',
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS as unknown as Json });
    case 'tools/call': {
      const name = params.name;
      const handler = typeof name === 'string' && Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : undefined;
      if (!handler) return fail(-32602, `Unknown tool: ${String(name)}`);
      const args = params.arguments ?? {};
      if (!isObject(args)) return fail(-32602, 'arguments must be an object');
      const tool = TOOLS.find((t) => t.name === name)!;
      const allowed: readonly string[] = Object.keys(tool.inputSchema.properties);
      const unknown = Object.keys(args).filter((k) => !allowed.includes(k));
      if (unknown.length > 0) {
        return ok({ content: [{ type: 'text', text: `unknown argument${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}; expected ${allowed.join(', ')}` }], isError: true });
      }
      try {
        const result = await handler(root, args);
        return ok({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result, isError: false });
      } catch (err) {
        const text = err instanceof ToolError ? err.message : `PromptCI failed: ${err instanceof Error ? err.message : String(err)}`;
        return ok({ content: [{ type: 'text', text }], isError: true });
      }
    }
    default:
      // Notifications (initialized, cancelled, …) need no answer; an unknown request gets one.
      return fail(-32601, `Method not found: ${req.method}`);
  }
}

/** Serve on the given streams until input ends. Responses are written in request order. */
export function serve(input: Readable, output: Writable, root: string, version: string): Promise<void> {
  return new Promise((resolve) => {
    let buffer = '';
    let skipping = false;
    let queue: Promise<void> = Promise.resolve();
    const send = (r: Response | Response[] | undefined) => {
      if (r === undefined || (Array.isArray(r) && r.length === 0)) return;
      output.write(`${JSON.stringify(r)}\n`);
    };
    const onLine = (line: string) => {
      if (line.trim() === '') return;
      queue = queue.then(async () => {
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
          return;
        }
        if (Array.isArray(message)) {
          if (message.length === 0) return send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
          const out: Response[] = [];
          for (const m of message) {
            const r = await handle(m, root, version);
            if (r) out.push(r);
          }
          send(out);
        } else send(await handle(message, root, version));
      });
    };
    input.setEncoding?.('utf8');
    input.on('data', (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (skipping) skipping = false;
        else onLine(line);
      }
      if (buffer.length > MAX_MESSAGE_BYTES) {
        // Too long to be a request: refuse it and drop the rest of the line.
        buffer = '';
        if (!skipping) send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `Request longer than ${MAX_MESSAGE_BYTES} bytes` } });
        skipping = true;
      }
    });
    input.on('end', () => {
      if (!skipping && buffer.trim() !== '') onLine(buffer);
      void queue.then(() => resolve());
    });
  });
}
