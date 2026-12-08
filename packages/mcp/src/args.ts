import * as path from 'node:path';

export const USAGE =
  'Usage: promptci-mcp [--root <dir>]\n\nServe PromptCI (scan, check_command, effective_context) as a read-only MCP server over stdio.\n';

export type ParsedArgs = { root: string } | { help: true } | { version: true } | { error: string };

/** The command line of `promptci-mcp`; `--root` is resolved against `cwd`. */
export function parseArgs(argv: string[], cwd: string): ParsedArgs {
  let root = path.resolve(cwd);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '-h' || arg === '--help') return { help: true };
    if (arg === '-v' || arg === '--version') return { version: true };
    if (arg === '--root') {
      const next = argv[++i];
      if (next === undefined || next === '') return { error: '--root needs a directory' };
      root = path.resolve(cwd, next);
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (value === '') return { error: '--root needs a directory' };
      root = path.resolve(cwd, value);
    } else return { error: `unknown argument: ${arg}` };
  }
  return { root };
}
