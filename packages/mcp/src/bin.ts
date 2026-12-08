#!/usr/bin/env node
/**
 * `promptci-mcp [--root <dir>]`: serve the PromptCI MCP tools over stdio for the
 * repository at `<dir>` (default: the working directory).
 */

import * as fs from 'node:fs';
import { parseArgs, USAGE } from './args.js';
import { serve } from './server.js';

// As in the CLI: esbuild inlines package.json into the CJS bundle at build time.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { version } = require('../package.json') as { version: string };

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2), process.cwd());
  if ('help' in parsed) return void process.stdout.write(USAGE);
  if ('version' in parsed) return void process.stdout.write(`${version}\n`);
  if ('error' in parsed) {
    process.stderr.write(`promptci-mcp: ${parsed.error}\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  if (!fs.existsSync(parsed.root) || !fs.statSync(parsed.root).isDirectory()) {
    process.stderr.write(`promptci-mcp: not a directory: ${parsed.root}\n`);
    process.exitCode = 2;
    return;
  }
  // stdout carries only protocol messages: anything else logged goes to stderr.
  console.log = (...args: unknown[]) => console.error(...args);
  console.info = console.log;
  console.warn = console.log;
  await serve(process.stdin, process.stdout, parsed.root, version);
}

void main();
