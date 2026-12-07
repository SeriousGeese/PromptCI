import * as fs from 'node:fs/promises';

/**
 * Check that `resolvedPath` is an existing directory. Returns null when it is,
 * otherwise the user-facing error message (without an "Error: " prefix).
 *
 * Only a missing path (ENOENT, or ENOTDIR when a parent component is a file)
 * is reported as "does not exist"; any other stat failure (EACCES, EPERM, EIO,
 * ...) is reported with its real code and message so it is not mistaken for a
 * typo in the path.
 */
export async function checkDirectory(resolvedPath: string): Promise<string | null> {
  let stat;
  try {
    stat = await fs.stat(resolvedPath);
  } catch (err) {
    return describeStatError(err, resolvedPath);
  }
  if (!stat.isDirectory()) return `"${resolvedPath}" is not a directory.`;
  return null;
}

export function describeStatError(err: unknown, resolvedPath: string): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return `path does not exist: "${resolvedPath}"`;
  }
  const message = err instanceof Error ? err.message : String(err);
  // Node's errno messages already start with the code ("EACCES: permission denied, stat '...'").
  const detail = typeof code === 'string' && code && !message.startsWith(code) ? `${code}: ${message}` : message;
  return `cannot access "${resolvedPath}": ${detail}`;
}

/** CLI form: print the error and exit 1 unless `resolvedPath` is a directory. */
export async function requireDirectoryOrExit(resolvedPath: string): Promise<void> {
  const error = await checkDirectory(resolvedPath);
  if (error !== null) {
    console.error(`Error: ${error}`);
    process.exit(1);
  }
}
