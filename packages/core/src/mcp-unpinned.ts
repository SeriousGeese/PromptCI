/**
 * Unpinned MCP server launches (issue #280).
 *
 * A committed MCP config that starts a server through a package runner or a
 * container image with no pinned version (`npx -y some-mcp@latest`, `npx some-mcp`,
 * `uvx pkg`, `docker run image:latest`, a git URL with no commit or tag) runs
 * whatever that reference resolves to on the day each session starts.
 *
 * Read here: `.mcp.json` and `.cursor/mcp.json` (`mcpServers`), `.vscode/mcp.json`
 * (`servers`), `.gemini/settings.json` (`mcpServers`) and `.codex/config.toml`
 * (`[mcp_servers.<name>]` tables). Only the local file is parsed: no registry
 * lookup, no PATH lookup, no network. A reference counts as pinned when it names
 * an exact version (`pkg@1.2.3`, `pkg==1.2.3`), a commit SHA or version tag for a
 * git source, or a digest or explicit tag for an image. A reference built from a
 * variable (`${VERSION}`) is not judged.
 *
 * Hostile input: every loop is bounded by the token or line count of one file,
 * and each file is read once with a byte cap. Deterministic and offline.
 */

import { gitSourceRef, isPinnedRef } from './skill-supply-chain.js';

/** The MCP config files the unpinned-launch rule reads, and where each keeps its servers. */
export const MCP_CONFIG_FILES: ReadonlyArray<{ path: string; format: 'json' | 'toml'; key: string }> = [
  { path: '.mcp.json', format: 'json', key: 'mcpServers' },
  { path: '.cursor/mcp.json', format: 'json', key: 'mcpServers' },
  { path: '.vscode/mcp.json', format: 'json', key: 'servers' },
  { path: '.gemini/settings.json', format: 'json', key: 'mcpServers' },
  { path: '.codex/config.toml', format: 'toml', key: 'mcp_servers' },
];

/** One stdio server as its config file defines it. */
export type McpLaunch = { name: string; command: string; args: string[]; line: number };

/** Why a launch reference is not pinned. */
export type UnpinnedLaunch = {
  /** `npx`, `uvx`, `docker`, … */
  runner: string;
  /** The package spec or image reference that was judged. */
  reference: string;
  reason: string;
};

const MAX_ARGS = 200;
const EXACT_SEMVER_RE = /^v?\d{1,10}\.\d{1,10}\.\d{1,10}(?:[-+][0-9A-Za-z.-]{1,100})?$/;
const EXACT_PEP440_RE = /^\d{1,10}(?:\.\d{1,10}){0,4}(?:(?:a|b|rc|\.post|\.dev)\d{1,10})?$/;

// ── Package specs ─────────────────────────────────────────────────────────────

function isLocalSpec(spec: string): boolean {
  return /^(?:\.{1,2}[\\/]|\/|~[\\/]|[A-Za-z]:[\\/]|file:)/.test(spec) || spec === '.';
}

function isGitSpec(spec: string): boolean {
  return /^(?:git\+|git:|github:|gitlab:|bitbucket:)/i.test(spec) || /^https?:\/\/[^\s]*\.git(?:[#@].*)?$/i.test(spec);
}

/** Why a git source is unpinned, or undefined when it names a commit or a version tag. */
function unpinnedGit(spec: string): string | undefined {
  return isPinnedRef(gitSourceRef(spec)) ? undefined : 'a git source with no commit SHA or version tag';
}

/** An npm package spec (`name`, `@scope/name@1.2.3`, `name@latest`, `github:o/r`). */
export function unpinnedNpmSpec(spec: string): string | undefined {
  if (isLocalSpec(spec)) return undefined;
  if (isGitSpec(spec)) return unpinnedGit(spec);
  if (/^https?:\/\//i.test(spec)) return /\d+\.\d+\.\d+/.test(spec) ? undefined : 'a tarball URL with no version';
  // `owner/repo` is a GitHub shorthand for npm.
  if (/^[A-Za-z0-9][\w.-]{0,100}\/[\w.-]{1,100}(?:#.{0,100})?$/.test(spec)) return unpinnedGit(`github:${spec}`);
  const at = spec.indexOf('@', spec.startsWith('@') ? 1 : 0);
  if (at < 0) return 'no version';
  const version = spec.slice(at + 1);
  // `name@npm:other@1.2.3` installs the aliased package: judge that spec.
  if (/^npm:/i.test(version)) return version.length > 4 ? unpinnedNpmSpec(version.slice(4)) : 'no version';
  if (EXACT_SEMVER_RE.test(version)) return undefined;
  if (/^(?:latest|next|canary|beta|alpha|main|master|head)$/i.test(version)) return `the moving tag @${version}`;
  return `the range or tag @${version}, not an exact version`;
}

/** A Python requirement as uvx / pipx take it (`pkg`, `pkg==1.2.3`, `pkg@1.2.3`, `git+https://…@sha`). */
export function unpinnedPythonSpec(spec: string): string | undefined {
  if (isLocalSpec(spec)) return undefined;
  const direct = /^[\w.[\],-]{1,200}\s*@\s*(\S.*)$/.exec(spec);
  const source = direct && /^(?:git\+|https?:)/i.test(direct[1]!) ? direct[1]! : spec;
  if (isGitSpec(source)) return unpinnedGit(source);
  if (/^https?:\/\//i.test(source)) return /\d+\.\d+/.test(source) ? undefined : 'an archive URL with no version';
  const eq = /^[\w.[\],-]{1,200}\s*(===?)\s*([^\s,;]{1,100})$/.exec(spec);
  if (eq) {
    // PEP 440: `==1.0.*` is a prefix match (a range); `===` compares the literal string.
    if (eq[1] === '==' && eq[2]!.includes('*')) return `the wildcard version ==${eq[2]}`;
    return undefined;
  }
  const at = /^[\w.[\],-]{1,200}@([^\s]{1,100})$/.exec(spec);
  if (at) {
    const version = at[1]!;
    if (EXACT_PEP440_RE.test(version) || EXACT_SEMVER_RE.test(version)) return undefined;
    return `the moving version @${version}`;
  }
  if (/[<>~!=]/.test(spec)) return 'a version range, not an exact version';
  return 'no version';
}

/** A container image reference (`image`, `image:latest`, `ghcr.io/o/i:1.2`, `image@sha256:…`). */
export function unpinnedImage(image: string): string | undefined {
  if (/@sha256:[0-9a-f]{64}$/i.test(image)) return undefined;
  const lastSegment = image.slice(image.lastIndexOf('/') + 1);
  const colon = lastSegment.lastIndexOf(':');
  if (colon < 0) return 'no tag or digest, so the runtime pulls :latest';
  const tag = lastSegment.slice(colon + 1);
  if (tag === '' || tag.toLowerCase() === 'latest') return 'the moving tag :latest';
  return undefined;
}

// ── Runners ───────────────────────────────────────────────────────────────────

type Parsed = { positional: string[]; values: Map<string, string>; firstAt: number };

/**
 * Split argv into positionals and the values of `valueFlags`. `--flag=value` is one token.
 * Parsing stops at the first positional when `stopAtFirst` is set (what follows is the
 * server's own argv), and at `--`.
 */
function parseArgv(args: string[], valueFlags: ReadonlySet<string>, stopAtFirst: boolean): Parsed {
  const positional: string[] = [];
  const values = new Map<string, string>();
  let firstAt = -1;
  for (let i = 0; i < args.length && i < MAX_ARGS; i++) {
    const a = args[i]!;
    if (a === '--') {
      if (positional.length === 0 && i + 1 < args.length) { positional.push(args[i + 1]!); firstAt = i + 1; }
      break;
    }
    if (a.startsWith('-') && a.length > 1) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        if (!values.has(a.slice(0, eq))) values.set(a.slice(0, eq), a.slice(eq + 1));
        continue;
      }
      if (valueFlags.has(a) && i + 1 < args.length) {
        if (!values.has(a)) values.set(a, args[i + 1]!);
        i++;
      }
      continue;
    }
    if (positional.length === 0) firstAt = i;
    positional.push(a);
    if (stopAtFirst) break;
  }
  return { positional, values, firstAt };
}

/**
 * The argv after a runner's own global options (`pnpm --silent dlx`, `docker -H host run`):
 * leading flags are skipped, with the value of each flag in `valueFlags`.
 */
function afterGlobals(args: string[], valueFlags: ReadonlySet<string>): string[] {
  let i = 0;
  while (i < args.length && i < MAX_ARGS && args[i]!.startsWith('-') && args[i] !== '--') {
    i += !args[i]!.includes('=') && valueFlags.has(args[i]!) ? 2 : 1;
  }
  return args.slice(i);
}

const NPX_VALUE_FLAGS = new Set(['-p', '--package', '-c', '--call', '--registry', '--cache', '--userconfig', '-w', '--workspace']);
const UVX_VALUE_FLAGS = new Set([
  '--from', '--with', '-w', '--with-editable', '--with-requirements', '-p', '--python', '--index', '--index-url', '-i',
  '--extra-index-url', '--default-index', '-f', '--find-links', '-c', '--constraints', '--overrides', '--directory', '--project',
  '--cache-dir', '--config-file', '--color', '--python-preference',
]);
const PIPX_VALUE_FLAGS = new Set(['--spec', '--python', '--index-url', '-i', '--pip-args']);
const DOCKER_VALUE_FLAGS = new Set([
  '-e', '--env', '--env-file', '-v', '--volume', '--mount', '--name', '--network', '--net', '-p', '--publish', '-w', '--workdir',
  '-u', '--user', '--entrypoint', '--platform', '--pull', '-l', '--label', '--label-file', '-m', '--memory', '--cpus', '--add-host',
  '--cap-add', '--cap-drop', '--device', '--dns', '-h', '--hostname', '--ipc', '--log-driver', '--log-opt', '--restart', '--runtime',
  '--security-opt', '--shm-size', '--tmpfs', '--ulimit', '--gpus', '--expose', '--group-add', '--cidfile', '--pid', '--userns',
  '--stop-signal', '--stop-timeout', '--health-cmd', '--memory-swap', '--cpu-shares', '-c', '--cpuset-cpus', '--volumes-from',
  '--link', '--mac-address', '--ip', '--ip6', '--network-alias', '--attach', '-a', '--sysctl', '--storage-opt',
  '--cgroupns', '--cgroup-parent', '--pids-limit', '--isolation', '--domainname', '--dns-search', '--dns-option', '--dns-opt',
  '--cpu-quota', '--cpu-period', '--cpu-rt-period', '--cpu-rt-runtime', '--cpuset-mems', '--cpu-count', '--cpu-percent',
  '--oom-score-adj', '--annotation', '--detach-keys', '--blkio-weight', '--blkio-weight-device', '--device-read-bps',
  '--device-write-bps', '--device-read-iops', '--device-write-iops', '--device-cgroup-rule', '--kernel-memory',
  '--memory-reservation', '--memory-swappiness', '--uts', '--volume-driver', '--link-local-ip', '--health-interval',
  '--health-retries', '--health-timeout', '--health-start-period', '--health-start-interval', '--io-maxbandwidth',
  '--io-maxiops', '--pod', '--arch', '--os', '--variant', '--secret', '--systemd', '--umask', '--hooks-dir', '--uidmap',
  '--gidmap', '--subuidname', '--subgidname', '--requires', '--rootfs', '--authfile', '--cert-dir', '--creds',
  '--decryption-key', '--init-path', '--preserve-fds', '--sdnotify', '--seccomp-policy', '--timeout', '--tz', '--chrootdirs',
  '--passwd-entry', '--group-entry', '--pidfile', '--image-volume', '--personality', '--retry', '--retry-delay',
]);
/** `docker run` flags that take no value: anything else unknown before the image may be eating it. */
const DOCKER_BOOL_FLAGS = new Set([
  '-i', '--interactive', '-t', '--tty', '-it', '-ti', '-d', '--detach', '--rm', '--init', '--privileged', '--read-only',
  '-P', '--publish-all', '--no-healthcheck', '--oom-kill-disable', '--sig-proxy', '-q', '--quiet', '--replace', '--no-hosts',
  '--disable-content-trust', '--use-api-socket', '--read-only-tmpfs', '--http-proxy', '--tls-verify', '--env-host',
]);
/** A flag before the image that might take a value: not `--`, not `--flag=value`, not a known boolean or boolean bundle (`-dit`). */
function isUnknownDockerFlag(arg: string): boolean {
  if (!arg.startsWith('-') || arg === '--' || arg.includes('=')) return false;
  return !DOCKER_BOOL_FLAGS.has(arg) && !/^-[itdqP]+$/.test(arg);
}
const DOCKER_GLOBAL_VALUE_FLAGS = new Set([
  '-H', '--host', '--context', '-c', '--config', '-l', '--log-level', '--tlscacert', '--tlscert', '--tlskey', '--url',
  '--connection', '--root', '--runroot', '--cgroup-manager', '--storage-driver', '--identity', '--module',
]);
const NPM_GLOBAL_VALUE_FLAGS = new Set([
  '-C', '--dir', '--prefix', '--filter', '-F', '--workspace', '-w', '--registry', '--userconfig', '--cache', '--loglevel',
  '--reporter', '--cwd',
]);
const UV_GLOBAL_VALUE_FLAGS = new Set(['--directory', '--project', '--cache-dir', '--config-file', '--color', '--python-preference']);

/** The basename of a command without a Windows extension, lower-cased. */
function commandName(command: string): string {
  const base = command.replace(/\\/g, '/').split('/').pop() ?? command;
  return base.replace(/\.(?:cmd|exe|bat|ps1)$/i, '').toLowerCase();
}

/** `cmd /c npx …` and `sh -c "npx …"` launch the inner command. */
function unwrap(command: string, args: string[]): { command: string; args: string[] } {
  const name = commandName(command);
  if (name === 'cmd' && args.length >= 2 && /^\/c$/i.test(args[0]!)) return { command: args[1]!, args: args.slice(2) };
  if ((name === 'sh' || name === 'bash') && args[0] === '-c' && args.length === 2 && !/[;&|`$]/.test(args[1]!)) {
    const words = args[1]!.trim().split(/\s+/);
    return { command: words[0] ?? '', args: words.slice(1) };
  }
  return { command, args };
}

function judgeNpm(runner: string, args: string[]): UnpinnedLaunch | undefined {
  const { positional, values } = parseArgv(args, NPX_VALUE_FLAGS, true);
  if (values.has('-c') || values.has('--call')) return undefined;
  const spec = values.get('--package') ?? values.get('-p') ?? positional[0];
  if (!spec || spec.includes('$')) return undefined;
  const reason = unpinnedNpmSpec(spec);
  return reason ? { runner, reference: spec, reason } : undefined;
}

function judgePython(runner: string, args: string[], valueFlags: ReadonlySet<string>, fromFlag: string): UnpinnedLaunch | undefined {
  const { positional, values } = parseArgv(args, valueFlags, true);
  const spec = values.get(fromFlag) ?? positional[0];
  if (!spec || spec.includes('$')) return undefined;
  const reason = unpinnedPythonSpec(spec);
  return reason ? { runner, reference: spec, reason } : undefined;
}

/** A published-port spec (`8080:80`, `127.0.0.1:8080:80`, `[::1]:53:53/udp`, `8000-8010:80-90`), never an image. */
const PORT_SPEC_RE =
  /^(?:(?:\d{1,3}\.){3}\d{1,3}:|\[[0-9a-f:]{2,39}\]:)?\d{1,5}(?:-\d{1,5})?(?::\d{1,5}(?:-\d{1,5})?)?(?:\/(?:tcp|udp|sctp))?$/i;

function judgeDocker(runner: string, args: string[]): UnpinnedLaunch | undefined {
  let rest = afterGlobals(args, DOCKER_GLOBAL_VALUE_FLAGS);
  if (rest[0] === 'container') rest = rest.slice(1);
  if (rest[0] !== 'run') return undefined;
  const runArgs = rest.slice(1);
  const { positional, firstAt } = parseArgv(runArgs, DOCKER_VALUE_FLAGS, true);
  let image = positional[0];
  if (!image || image.includes('$')) return undefined;
  // After a flag this rule does not know, a bare word (or a port spec) may be that flag's value, not
  // the image. When it is the last argument, or a path follows (the container's command), it is the
  // image; when an image-like word follows instead, that word is the image.
  const before = runArgs[firstAt - 1];
  if (before && isUnknownDockerFlag(before) && (!/[/:@]/.test(image) || PORT_SPEC_RE.test(image))) {
    const next = runArgs[firstAt + 1];
    if (next === undefined || /^[/.]/.test(next)) {
      if (PORT_SPEC_RE.test(image)) return undefined;
    } else {
      if (next.startsWith('-') || !/[/:@]/.test(next) || next.includes('$') || PORT_SPEC_RE.test(next)) return undefined;
      image = next;
    }
  }
  if (PORT_SPEC_RE.test(image)) return undefined;
  const reason = unpinnedImage(image);
  return reason ? { runner, reference: image, reason } : undefined;
}

/**
 * Judge one stdio launch. Returns why its package or image is not pinned, or
 * undefined when it is pinned, local, built from a variable, or not launched
 * through a runner this rule knows.
 */
export function judgeLaunch(command: string, args: string[]): UnpinnedLaunch | undefined {
  const inner = unwrap(command, args);
  const name = commandName(inner.command);
  const a = inner.args;
  switch (name) {
    case 'npx':
    case 'bunx':
    case 'pnpx':
      return judgeNpm(name, a);
    case 'npm': {
      const g = afterGlobals(a, NPM_GLOBAL_VALUE_FLAGS);
      return g[0] === 'exec' || g[0] === 'x' ? judgeNpm('npm exec', g.slice(1)) : undefined;
    }
    case 'pnpm':
    case 'yarn': {
      const g = afterGlobals(a, NPM_GLOBAL_VALUE_FLAGS);
      return g[0] === 'dlx' ? judgeNpm(`${name} dlx`, g.slice(1)) : undefined;
    }
    case 'bun': {
      const g = afterGlobals(a, NPM_GLOBAL_VALUE_FLAGS);
      return g[0] === 'x' ? judgeNpm('bun x', g.slice(1)) : undefined;
    }
    case 'uvx':
      return judgePython('uvx', a, UVX_VALUE_FLAGS, '--from');
    case 'uv': {
      const g = afterGlobals(a, UV_GLOBAL_VALUE_FLAGS);
      return g[0] === 'tool' && g[1] === 'run' ? judgePython('uv tool run', g.slice(2), UVX_VALUE_FLAGS, '--from') : undefined;
    }
    case 'pipx':
      return a[0] === 'run' ? judgePython('pipx run', a.slice(1), PIPX_VALUE_FLAGS, '--spec') : undefined;
    case 'docker':
    case 'podman':
      return judgeDocker(name, a);
    default:
      return undefined;
  }
}

// ── Config readers ────────────────────────────────────────────────────────────

/** Remove `//` and `/* *\/` comments and trailing commas outside strings (VS Code reads JSONC). */
export function stripJsonc(raw: string): string {
  let out = '';
  let inStr = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (inStr) {
      out += c;
      if (c === '\\' && i + 1 < raw.length) { out += raw[++i]!; continue; }
      if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && raw[i + 1] === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && raw[i + 1] === '*') {
      const end = raw.indexOf('*/', i + 2);
      const stop = end < 0 ? raw.length : end + 2;
      out += raw.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop - 1;
      continue;
    }
    out += c;
  }
  return dropTrailingCommas(out);
}

/** Remove a comma that only whitespace separates from `}` or `]`, outside strings. */
function dropTrailingCommas(text: string): string {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inStr) {
      out += c;
      if (c === '\\' && i + 1 < text.length) { out += text[++i]!; continue; }
      if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += c;
  }
  return out;
}

/**
 * The line of each key of the top-level `container` object, read in one pass over the
 * comment-free text (which keeps every newline), so a key nested inside an earlier server
 * (`"env": { "git": … }`) or a value that names a server never moves its line.
 */
function serverKeyLines(raw: string, container: string): Map<string, number> {
  const text = stripJsonc(raw);
  const lines = new Map<string, number>();
  let depth = 0;
  let line = 1;
  let inContainer = false;
  let pendingContainer = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\n') { line++; continue; }
    if (c === '"') {
      pendingContainer = false;
      const startLine = line;
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        if (text[j] === '\\') j++;
        else if (text[j] === '\n') line++;
        j++;
      }
      const token = text.slice(i, j + 1);
      i = j;
      let k = j + 1;
      while (k < text.length && /[ \t\r]/.test(text[k]!)) k++;
      if (text[k] !== ':') continue;
      let key: string;
      try { key = JSON.parse(token) as string; } catch { continue; }
      if (depth === 1 && key === container) pendingContainer = true;
      else if (depth === 2 && inContainer && !lines.has(key)) lines.set(key, startLine);
      continue;
    }
    if (c === '{' || c === '[') {
      depth++;
      if (pendingContainer && depth === 2 && c === '{') inContainer = true;
      pendingContainer = false;
    } else if (c === '}' || c === ']') {
      if (depth === 2 && inContainer) return lines;
      depth--;
    } else if (!/\s/.test(c) && c !== ':') {
      pendingContainer = false;
    }
  }
  return lines;
}

/** Stdio launches in a JSON MCP config; undefined when the file does not parse. */
export function jsonLaunches(raw: string, key: string): McpLaunch[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    try {
      parsed = JSON.parse(stripJsonc(raw));
    } catch {
      return undefined;
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return [];
  const servers = (parsed as Record<string, unknown>)[key];
  if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) return [];
  const out: McpLaunch[] = [];
  const keyLines = serverKeyLines(raw, key);
  for (const [name, def] of Object.entries(servers as Record<string, unknown>)) {
    if (typeof def !== 'object' || def === null || Array.isArray(def)) continue;
    const d = def as Record<string, unknown>;
    if (typeof d.command !== 'string') continue;
    // A remote entry (`type: "http"`, `"sse"`, …) connects to its `url`; a stray `command` on it is never run.
    if (typeof d.type === 'string' && d.type.toLowerCase() !== 'stdio') continue;
    const args = Array.isArray(d.args) ? d.args.filter((x): x is string => typeof x === 'string') : [];
    out.push({ name, command: d.command, args, line: keyLines.get(name) ?? 1 });
  }
  return out;
}

const TOML_STRING_RE = /"((?:[^"\\\n]|\\.){0,2000})"|'([^'\n]{0,2000})'/g;

function tomlStrings(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(TOML_STRING_RE)) {
    out.push(m[1] !== undefined ? m[1].replace(/\\(["\\])/g, '$1') : m[2]!);
    if (out.length >= MAX_ARGS) break;
  }
  return out;
}

/** Drop a `#` comment that is not inside a string. */
export function tomlCode(line: string): string {
  let inStr: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (inStr) {
      if (c === '\\' && inStr === '"') { i++; continue; }
      if (c === inStr) inStr = null;
    } else if (c === '"' || c === "'") inStr = c;
    else if (c === '#') return line.slice(0, i);
  }
  return line;
}

function unquoteTomlKey(key: string): string {
  const k = key.trim();
  return /^["'].*["']$/.test(k) ? k.slice(1, -1) : k;
}

/**
 * Stdio launches in a Codex `config.toml`: `[mcp_servers.<name>]` tables with
 * `command` and `args` keys (an `args` array may span lines), and inline tables
 * `<name> = { command = "…", args = [ … ] }` under `[mcp_servers]`.
 */
export function tomlLaunches(raw: string): McpLaunch[] {
  const lines = raw.split(/\r?\n/);
  const out: McpLaunch[] = [];
  let current: McpLaunch | undefined;
  let inServersTable = false;
  const flush = () => {
    if (current && current.command) out.push(current);
    current = undefined;
  };
  for (let i = 0; i < lines.length; i++) {
    const code = tomlCode(lines[i]!).trim();
    if (code === '') continue;
    const header = /^\[\s*([^\]]+?)\s*\]$/.exec(code);
    if (header && !code.startsWith('[[')) {
      flush();
      const path = header[1]!;
      inServersTable = path === 'mcp_servers';
      const m = /^mcp_servers\.("[^"]+"|'[^']+'|[\w-]+)$/.exec(path);
      if (m) current = { name: unquoteTomlKey(m[1]!), command: '', args: [], line: i + 1 };
      continue;
    }
    if (code.startsWith('[')) { flush(); inServersTable = false; continue; }
    const kv = /^("[^"]+"|'[^']+'|[\w.-]+)\s*=\s*(.*)$/.exec(code);
    if (!kv) continue;
    const key = unquoteTomlKey(kv[1]!);
    let value = kv[2]!;
    const startLine = i + 1;
    if (value.startsWith('[') || value.startsWith('{')) {
      // Gather a multi-line array or inline table up to its closing bracket.
      const open = value[0]!;
      const close = open === '[' ? ']' : '}';
      let depth = 0;
      const balance = (s: string) => {
        for (const c of s.replace(TOML_STRING_RE, '')) {
          if (c === open) depth++;
          else if (c === close) depth--;
        }
      };
      balance(value);
      while (depth > 0 && i + 1 < lines.length && value.length < 20_000) {
        const next = tomlCode(lines[++i]!);
        value += ' ' + next;
        balance(next);
      }
    }
    if (current) {
      if (key === 'command') current.command = tomlStrings(value)[0] ?? '';
      else if (key === 'args') current.args = tomlStrings(value);
      continue;
    }
    if (inServersTable && value.startsWith('{')) {
      const cmd = /\bcommand\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/.exec(value);
      const argsMatch = /\bargs\s*=\s*\[([^\]]*)\]/.exec(value);
      if (cmd) {
        out.push({
          name: key,
          command: tomlStrings(cmd[1]!)[0] ?? '',
          args: argsMatch ? tomlStrings(argsMatch[1]!) : [],
          line: startLine,
        });
      }
    }
  }
  flush();
  return out;
}
