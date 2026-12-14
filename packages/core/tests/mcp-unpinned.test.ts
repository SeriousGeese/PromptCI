import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectMcpConfig } from '../src/mcp-config-detector.js';
import { judgeLaunch, jsonLaunches, stripJsonc, tomlLaunches, unpinnedImage, unpinnedNpmSpec, unpinnedPythonSpec } from '../src/mcp-unpinned.js';
import { buildRepoContext } from '../src/repo-context.js';
import { makeTempRepo, writeFile, ctx } from './ai-config-helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(__dirname, '../../../examples');
const SHA = '0123456789abcdef0123456789abcdef01234567';
const DIGEST = `sha256:${'ab'.repeat(32)}`;
const TITLE = 'MCP server launched from an unpinned package or image';

const cleanups: string[] = [];
afterEach(() => {
  for (const dir of cleanups.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function repo(files: Record<string, string>): string {
  const dir = makeTempRepo();
  cleanups.push(dir);
  for (const [rel, body] of Object.entries(files)) writeFile(dir, rel, body);
  return dir;
}
const unpinned = (issues: ReturnType<typeof detectMcpConfig>) => issues.filter((i) => i.title === TITLE);
const mcp = (servers: Record<string, unknown>) => JSON.stringify({ mcpServers: servers }, null, 2);

describe('judgeLaunch', () => {
  it.each([
    ['npx', ['-y', 'some-mcp@latest']],
    ['npx', ['some-mcp']],
    ['npx', ['-y', '@acme/mcp']],
    ['npx', ['-y', '@acme/mcp@^1.2.0']],
    ['npx', ['--package', 'some-mcp', 'some-cmd']],
    ['npx', ['-y', 'github:acme/mcp']],
    ['npx.cmd', ['-y', 'some-mcp']],
    ['/usr/local/bin/npx', ['-y', 'some-mcp']],
    ['cmd', ['/c', 'npx', '-y', 'some-mcp']],
    ['bunx', ['some-mcp']],
    ['pnpm', ['dlx', 'some-mcp@next']],
    ['yarn', ['dlx', 'some-mcp']],
    ['npm', ['exec', '--', 'some-mcp']],
    ['uvx', ['mcp-server-fetch']],
    ['uvx', ['--python', '3.12', 'mcp-server-fetch']],
    ['uvx', ['mcp-server-fetch>=1.0']],
    ['uvx', ['--from', 'git+https://github.com/acme/mcp', 'mcp']],
    ['uvx', ['--from', 'git+https://github.com/acme/mcp@main', 'mcp']],
    ['uv', ['tool', 'run', 'mcp-server-fetch']],
    ['pipx', ['run', 'mcp-server-fetch']],
    ['docker', ['run', '-i', '--rm', 'acme/mcp']],
    ['docker', ['run', '-i', '--rm', '-e', 'TOKEN', '-v', '/a:/b', 'acme/mcp:latest']],
    ['docker', ['container', 'run', '--env=A=1', 'ghcr.io/acme/mcp']],
    ['podman', ['run', 'localhost:5000/mcp']],
    ['sh', ['-c', 'npx -y some-mcp']],
  ])('flags %s %j', (command, args) => {
    expect(judgeLaunch(command, args)).toBeDefined();
  });

  it.each([
    ['npx', ['-y', 'some-mcp@1.2.3']],
    ['npx', ['-y', '@acme/mcp@0.4.0-beta.1', '--stdio']],
    ['npx', ['-y', `git+https://github.com/acme/mcp.git#${SHA}`]],
    ['npx', ['-y', 'github:acme/mcp#v1.2.0']],
    ['npx', ['-y', './local-server']],
    ['npx', ['-y', 'some-mcp@${VERSION}']],
    ['uvx', ['mcp-server-fetch==2025.4.7']],
    ['uvx', ['mcp-server-fetch@1.2.3']],
    ['uvx', ['--from', `git+https://github.com/acme/mcp@${SHA}`, 'mcp']],
    ['pipx', ['run', '--spec', 'mcp==1.0', 'mcp']],
    ['docker', ['run', '-i', '--rm', `acme/mcp@${DIGEST}`]],
    ['docker', ['run', '-i', '--rm', 'acme/mcp:1.4.2']],
    ['docker', ['run', 'localhost:5000/mcp:2.0']],
    ['docker', ['compose', 'up']],
    ['node', ['./servers/local.js']],
    ['python', ['-m', 'mcp_server']],
    ['npm', ['run', 'mcp']],
  ])('passes %s %j', (command, args) => {
    expect(judgeLaunch(command, args)).toBeUndefined();
  });
});

describe('spec judges', () => {
  it('reads npm, Python and image references', () => {
    expect(unpinnedNpmSpec('pkg@latest')).toContain('@latest');
    expect(unpinnedNpmSpec('@s/pkg@2.0.0')).toBeUndefined();
    expect(unpinnedPythonSpec('pkg ~= 1.0')).toContain('range');
    expect(unpinnedPythonSpec('pkg===1.0')).toBeUndefined();
    expect(unpinnedPythonSpec('pkg==1.0.*')).toContain('wildcard');
    expect(unpinnedPythonSpec('pkg == 2.*')).toContain('wildcard');
    expect(unpinnedPythonSpec('pkg===1.0.*')).toBeUndefined();
    expect(unpinnedPythonSpec('pkg==1.0.3')).toBeUndefined();
    expect(unpinnedImage('img')).toContain('no tag');
    expect(unpinnedImage('reg:5000/img')).toContain('no tag');
    expect(unpinnedImage('img:')).toContain(':latest');
  });
});

describe('config readers', () => {
  it('reads JSONC with comments and trailing commas', () => {
    const raw = '{\n  // c\n  "servers": {\n    /* block */ "a": { "command": "npx", "args": ["x"], },\n  },\n}\n';
    expect(jsonLaunches(raw, 'servers')).toEqual([{ name: 'a', command: 'npx', args: ['x'], line: 4 }]);
  });

  it('skips remote entries even when they carry a command (only stdio servers are launched)', () => {
    const raw = JSON.stringify({ mcpServers: {
      remote: { type: 'http', url: 'https://x.example/mcp', command: 'npx', args: ['a'] },
      sse: { type: 'SSE', url: 'https://x.example/sse', command: 'npx', args: ['b'] },
      local: { type: 'stdio', command: 'npx', args: ['c'] },
      untyped: { command: 'npx', args: ['d'] },
    } });
    expect(jsonLaunches(raw, 'mcpServers')!.map((l) => l.name)).toEqual(['local', 'untyped']);
  });

  it('returns undefined for JSON that does not parse even as JSONC', () => {
    expect(jsonLaunches('{ "mcpServers": ', 'mcpServers')).toBeUndefined();
  });

  it('places a server on its key line, not on an earlier value that names it', () => {
    const raw = [
      '{',
      '  "note": "git",',
      '  "mcpServers": {',
      '    "other": { "command": "npx", "args": ["git"] },',
      '    "git" : { "command": "uvx", "args": ["mcp-server-git"] }',
      '  }',
      '}',
    ].join('\n');
    expect(jsonLaunches(raw, 'mcpServers')!.map((l) => [l.name, l.line])).toEqual([
      ['other', 4],
      ['git', 5],
    ]);
  });

  it('reads Codex tables, multi-line arrays, quoted names, comments and inline tables', () => {
    const raw = [
      'model = "gpt-5"',
      '[mcp_servers.one]',
      'command = "npx" # comment',
      'args = ["-y", "a@latest"]',
      '[mcp_servers."two.dotted"]',
      "command = 'uvx'",
      'args = [',
      '  "--from", # the source',
      '  "b",',
      ']',
      '[mcp_servers.one.env]',
      'X = "1"',
      '[mcp_servers]',
      'three = { command = "docker", args = ["run", "img"] }',
      '[profiles.x]',
      'command = "ignored"',
    ].join('\n');
    expect(tomlLaunches(raw)).toEqual([
      { name: 'one', command: 'npx', args: ['-y', 'a@latest'], line: 2 },
      { name: 'two.dotted', command: 'uvx', args: ['--from', 'b'], line: 5 },
      { name: 'three', command: 'docker', args: ['run', 'img'], line: 14 },
    ]);
  });
});

describe('detectMcpConfig: unpinned launches (#280)', () => {
  it('reports a security warning for .mcp.json, with the server line', async () => {
    const dir = repo({
      '.mcp.json': [
        '{',
        '  "mcpServers": {',
        '    "ok": { "command": "npx", "args": ["-y", "ok@1.0.0"] },',
        '    "bad": { "command": "npx", "args": ["-y", "some-mcp@latest"] }',
        '  }',
        '}',
      ].join('\n'),
    });
    const [issue, ...rest] = unpinned(detectMcpConfig(await ctx(dir)));
    expect(rest).toEqual([]);
    expect(issue).toMatchObject({ severity: 'warning', category: 'security' });
    expect(issue!.summary).toContain('"bad"');
    expect(issue!.evidence).toContain('Reference: some-mcp@latest');
    expect(issue!.locations[0]!.startLine).toBe(4);
    expect(path.isAbsolute(issue!.filePaths[0]!)).toBe(true);
  });

  it('reads the Cursor, VS Code, Gemini and Codex configs too', async () => {
    const dir = repo({
      '.cursor/mcp.json': mcp({ c: { command: 'npx', args: ['c'] } }),
      '.vscode/mcp.json': JSON.stringify({ servers: { v: { type: 'stdio', command: 'uvx', args: ['v'] } } }),
      '.gemini/settings.json': mcp({ g: { command: 'docker', args: ['run', 'g'] } }),
      '.codex/config.toml': '[mcp_servers.x]\ncommand = "npx"\nargs = ["x@latest"]\n',
    });
    const files = unpinned(detectMcpConfig(await ctx(dir))).map((i) => path.relative(dir, i.filePaths[0]!)).sort();
    expect(files).toEqual(['.codex/config.toml', '.cursor/mcp.json', '.gemini/settings.json', '.vscode/mcp.json'].map((p) => p.split('/').join(path.sep)));
  });

  it('says when a non-.mcp.json config does not parse (unscored info), instead of skipping it silently', async () => {
    const dir = repo({ '.cursor/mcp.json': '{ "mcpServers": ', '.mcp.json': '{ "mcpServers": ' });
    const issues = detectMcpConfig(await ctx(dir));
    const unparsed = issues.filter((i) => i.title.startsWith('MCP config could not be parsed'));
    expect(unparsed.map((i) => path.relative(dir, i.filePaths[0]!))).toEqual([path.join('.cursor', 'mcp.json')]);
    expect(unparsed[0]).toMatchObject({ severity: 'info', tags: ['unscored'] });
    // .mcp.json keeps its existing high invalid-JSON finding.
    expect(issues.some((i) => i.title === 'MCP config is not valid JSON')).toBe(true);
  });

  it('honours exclude for .mcp.json and the other configs', async () => {
    const dir = repo({
      '.mcp.json': mcp({ a: { command: 'npx', args: ['a'] } }),
      '.cursor/mcp.json': mcp({ c: { command: 'npx', args: ['c'] } }),
    });
    const context = await ctx(dir, { exclude: ['.mcp.json', '.cursor'] });
    expect(unpinned(detectMcpConfig(context))).toEqual([]);
  });

  it('gives stable ids per file and server', async () => {
    const dir = repo({ '.mcp.json': mcp({ a: { command: 'npx', args: ['a'] } }) });
    const first = unpinned(detectMcpConfig(await ctx(dir)))[0]!.id;
    expect(unpinned(detectMcpConfig(await ctx(dir)))[0]!.id).toBe(first);
  });

  it('fixture-mcp-unpinned reports every server; the clean twin reports none', async () => {
    const bad = unpinned(detectMcpConfig(await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-mcp-unpinned') })));
    expect(bad.map((i) => /server "([^"]+)"/.exec(i.summary)![1]).sort()).toEqual(
      ['docker-command-after-image', 'docker-latest', 'docker-untagged', 'fetch', 'github', 'npx-bare', 'npx-git', 'npx-latest', 'pnpm-global-flag', 'uvx-bare'],
    );
    const clean = detectMcpConfig(await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-mcp-unpinned-clean') }));
    expect(clean).toEqual([]);
  });
});

describe('review follow-ups (#302)', () => {
  const ref = (cmd: string, args: string[]) => judgeLaunch(cmd, args)?.reference;

  it('skips the values of docker run flags it previously did not know', () => {
    expect(ref('docker', ['run', '-i', '--rm', '--cgroupns', 'host', 'img:1'])).toBeUndefined();
    expect(ref('docker', ['run', '-i', '--rm', '--cgroupns', 'host', 'img'])).toBe('img');
    expect(ref('docker', ['run', '--pids-limit', '100', '--dns-search', 'corp', 'mcp/github'])).toBe('mcp/github');
    expect(ref('podman', ['run', '--pod', 'p1', '--annotation', 'a=b', 'ghcr.io/o/i:latest'])).toBe('ghcr.io/o/i:latest');
  });

  it('does not take a bare word after an unknown docker flag as the image unless nothing else can be', () => {
    expect(ref('docker', ['run', '--some-new-flag', 'value', 'img'])).toBeUndefined();
    expect(ref('docker', ['run', '--some-new-flag', 'value', 'acme/img'])).toBe('acme/img');
    expect(ref('docker', ['run', '--some-new-flag', 'value', 'acme/img:1.0'])).toBeUndefined();
    expect(ref('docker', ['run', '--rm', 'alpine'])).toBe('alpine');
    expect(ref('docker', ['run', '--some-new-flag', 'mcp/server'])).toBe('mcp/server');
  });

  it('judges the image after boolean bundles, an unknown boolean flag last, and the -- separator', () => {
    expect(ref('docker', ['run', '-dit', 'alpine'])).toBe('alpine');
    expect(ref('docker', ['run', '-iP', '--rm', 'alpine'])).toBe('alpine');
    expect(ref('docker', ['run', '--rm', '-i', '--some-newbool', 'alpine'])).toBe('alpine');
    expect(ref('docker', ['run', '--', 'alpine'])).toBe('alpine');
    expect(ref('docker', ['run', '-i', '--', 'unpinned-image', 'serve'])).toBe('unpinned-image');
  });

  it('reads past runner global flags before the subcommand', () => {
    expect(ref('pnpm', ['--silent', 'dlx', 'pkg'])).toBe('pkg');
    expect(ref('pnpm', ['--dir', 'tools', 'dlx', 'pkg@latest'])).toBe('pkg@latest');
    expect(ref('npm', ['--yes', 'exec', 'pkg'])).toBe('pkg');
    expect(ref('yarn', ['--silent', 'dlx', 'pkg@1.2.3'])).toBeUndefined();
    expect(ref('docker', ['-H', 'unix:///run/d.sock', 'run', 'img'])).toBe('img');
    expect(ref('uv', ['--quiet', 'tool', 'run', 'mcp-server-git'])).toBe('mcp-server-git');
  });

  it('judges the aliased spec of an npm alias', () => {
    expect(unpinnedNpmSpec('pkg@npm:other@1.0.0')).toBeUndefined();
    expect(unpinnedNpmSpec('@s/pkg@npm:@s/other@2.1.0')).toBeUndefined();
    expect(unpinnedNpmSpec('pkg@npm:other')).toBe('no version');
    expect(unpinnedNpmSpec('pkg@npm:other@^1')).toContain('range');
  });

  it('places a server on its own key line when an earlier server has an inner key of the same name', () => {
    const raw = [
      '{',
      '  "mcpServers": {',
      '    "a": { "command": "npx", "args": ["a@1.0.0"], "env": { "b": "1" } },',
      '    "b": { "command": "npx", "args": ["b"] }',
      '  }',
      '}',
    ].join('\n');
    expect(jsonLaunches(raw, 'mcpServers')!.map((l) => [l.name, l.line])).toEqual([['a', 3], ['b', 4]]);
    const jsonc = ['{', '  // "b": no', '  "servers": {', '    /* "b" */', '    "b": { "command": "npx", "args": ["b"] },', '  },', '}'].join('\n');
    expect(jsonLaunches(jsonc, 'servers')!.map((l) => [l.name, l.line])).toEqual([['b', 5]]);
  });

  it('leaves commas inside strings alone when it drops trailing commas', () => {
    expect(JSON.parse(stripJsonc('{ "a": ", }", "b": [1, 2,], }'))).toEqual({ a: ', }', b: [1, 2] });
    expect(JSON.parse(stripJsonc('{ "a": "x\\",]", }'))).toEqual({ a: 'x",]' });
  });
});

describe('docker image reference after an unknown flag (#307)', () => {
  const ref = (args: string[]) => judgeLaunch('docker', args)?.reference;

  it('keeps the first bare word as the image when a path (the container command) follows it', () => {
    expect(ref(['run', '--newbool', 'alpine', '/bin/sh'])).toBe('alpine');
    expect(ref(['run', '--newbool', 'alpine', './serve.sh', '--stdio'])).toBe('alpine');
    expect(ref(['run', '--newbool', 'acme/mcp:1.0', '/bin/sh'])).toBeUndefined();
  });

  it('never takes a port spec as the image', () => {
    expect(ref(['run', '--unknown', '8080:80', 'mcp/x'])).toBe('mcp/x');
    expect(ref(['run', '--unknown', '127.0.0.1:8080:80', 'mcp/x:latest'])).toBe('mcp/x:latest');
    expect(ref(['run', '--unknown', '8080:80/tcp', 'mcp/x:2.1.0'])).toBeUndefined();
    expect(ref(['run', '--unknown', '8080:80'])).toBeUndefined();
    expect(ref(['run', '--unknown', 'value', '8080:80'])).toBeUndefined();
  });

  it('keeps the earlier behaviour for the other shapes', () => {
    expect(ref(['run', '--newbool', 'alpine'])).toBe('alpine');
    expect(ref(['run', '--some-new-flag', 'value', 'acme/img'])).toBe('acme/img');
    expect(ref(['run', '--some-new-flag', 'value', 'img'])).toBeUndefined();
    expect(ref(['run', '-p', '8080:80', 'alpine'])).toBe('alpine');
    expect(ref(['run', 'localhost:5000/mcp'])).toBe('localhost:5000/mcp');
  });
});

