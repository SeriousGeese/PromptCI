/**
 * Tests for the missing-context detector, including BUG-007 fix.
 */

import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { UNSCORED_TAG } from '../src/health-score.js';
import { computeFingerprint } from '../src/baseline.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';
import { detectMissingContext } from '../src/missing-context.js';
import { scan } from '../src/scan.js';
import type { InstructionFile } from '../src/types.js';

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeFile(content: string, filePath = '/repo/CLAUDE.md'): InstructionFile {
  return {
    path: filePath,
    fileType: 'claude',
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

// ── BUG-007: Credential surface check ────────────────────────────────────────

describe('detectMissingContext — BUG-007 credential surface check', () => {
  it('flags a credentials section that omits scope, validation, and expiry', () => {
    const file = makeFile(
      '# Credentials\n' +
      'GitHub and GitLab OAuth tokens are stored in ~/.config/graft/config.yaml, ' +
      'masked with internal/config/mask.go. Never log token values.',
    );
    const issues = detectMissingContext([file], 'unknown');
    const surfaceIssue = issues.find((i) =>
      i.title.toLowerCase().includes('credential') && i.title.toLowerCase().includes('scope'),
    );
    expect(surfaceIssue).toBeDefined();
    expect(surfaceIssue!.severity).toBe('warning');
    expect(surfaceIssue!.category).toBe('missing_context');
  });

  it('does NOT flag when scopes are documented alongside credentials', () => {
    const file = makeFile(
      '# Credentials\n' +
      'GitHub tokens require the `repo` scope. Tokens are validated on first use ' +
      'by calling /user. Token expiry is handled by re-prompting the user.',
    );
    const issues = detectMissingContext([file], 'unknown');
    expect(
      issues.some((i) => i.title.toLowerCase().includes('credential') && i.title.toLowerCase().includes('scope')),
    ).toBe(false);
  });

  it('does NOT flag when validation is mentioned alongside credentials', () => {
    const file = makeFile(
      '# Auth\nPersonal access tokens are verified by calling the GitHub API /user endpoint on first use.',
    );
    const issues = detectMissingContext([file], 'unknown');
    expect(
      issues.some((i) => i.title.toLowerCase().includes('credential') && i.title.toLowerCase().includes('scope')),
    ).toBe(false);
  });

  it('does NOT flag when no credential section exists', () => {
    const file = makeFile(
      '# Style\nUse TypeScript strict mode. Run pnpm test before committing.',
    );
    const issues = detectMissingContext([file], 'unknown');
    expect(
      issues.some((i) => i.title.toLowerCase().includes('credential')),
    ).toBe(false);
  });

  it('does NOT treat the name "Pat" as a personal access token section', () => {
    const file = makeFile(
      '# Credits\nThanks to Pat for the setup guide. Run pnpm test before committing.',
    );
    const issues = detectMissingContext([file], 'unknown');
    expect(
      issues.some((i) => i.title.toLowerCase().includes('credential') && i.title.toLowerCase().includes('scope')),
    ).toBe(false);
  });

  it('does NOT flag when expiry handling is documented', () => {
    const file = makeFile(
      '# Credentials\n' +
      'OAuth tokens expire after 8 hours. When a token expires, the CLI re-prompts ' +
      'for authentication. GitHub tokens are stored in the OS keychain.',
    );
    const issues = detectMissingContext([file], 'unknown');
    expect(
      issues.some((i) => i.title.toLowerCase().includes('credential') && i.title.toLowerCase().includes('scope')),
    ).toBe(false);
  });
});

// ── #608: a credential section documents a credential the project uses ───────

describe('detectMissingContext — #608 credential section needs a documented credential', () => {
  const surface = (content: string, filePath?: string) =>
    detectMissingContext([makeFile(content, filePath)], 'unknown').filter((i) =>
      i.title.startsWith('Credential section missing'),
    );

  it('is silent on the plain prohibition from the issue', () => {
    expect(surface('Never commit secrets. Do not hardcode API keys or tokens.')).toEqual([]);
  });

  it.each([
    ['a never rule', 'Never log access tokens.'],
    ['an avoid rule', 'Avoid putting API keys in the client bundle.'],
    ['a description of the product', '# Architecture\n\nThe app supports OAuth login.'],
    ['a heading alone', '# API keys and OAuth tokens\n\nRun pnpm test before committing.'],
    ['a fenced example', 'Run pnpm test.\n\n```sh\n# store the GitHub token in the keychain\n```\n'],
    ['a labelled example', 'Example: Store the GitHub token in the keychain.'],
    [
      'a table of variables',
      '| Variable | Purpose |\n| --- | --- |\n| `GITHUB_TOKEN` | the api key for the GitHub API |\n',
    ],
    [
      'the rule as a list under Security',
      '## Security\n\n- Never commit secrets.\n- Do not hardcode API keys or tokens.\n- Never print access tokens.\n',
    ],
  ])('is silent on %s', (_name, content) => {
    expect(surface(content)).toEqual([]);
  });

  it('is silent when a prohibition is in one file and nothing documents a credential in the other', () => {
    const files = [
      makeFile('Do not hardcode API keys.', '/repo/CLAUDE.md'),
      makeFile('Run pnpm test before committing.', '/repo/AGENTS.md'),
    ];
    expect(detectMissingContext(files, 'unknown').filter((i) => i.title.startsWith('Credential section'))).toEqual([]);
  });

  it('judges each file on its own: a scope in one file silences a credential documented in the other', () => {
    const files = [
      makeFile('Store the GitHub token in the system keychain.', '/repo/CLAUDE.md'),
      makeFile('The token needs the `repo` scope.', '/repo/AGENTS.md'),
    ];
    expect(detectMissingContext(files, 'unknown').filter((i) => i.title.startsWith('Credential section'))).toEqual([]);
  });

  // Generic verbs and a bare "token" under a heading are not a credential section.
  it.each([
    ['## Token budget\n\nKeep responses under 4000 tokens.\n'],
    ['## Design tokens\n\nDesign tokens are stored in tokens.css.\n'],
    ['## Authentication\n\nThe app stores session tokens in Redis.\n'],
    ['## Secrets\n\nNever print tokens. Keep tokens out of logs.\n'],
    ['## Secrets\n\nNever commit credentials. Keep credentials out of logs.\n'],
    ['## Tokens\n\nThe token is set.\n'],
  ])('is silent on a bare token under a heading: %j', (content) => {
    expect(surface(content)).toEqual([]);
  });

  // A prohibition phrased positively, and a verb whose object is not a credential.
  it.each([
    'Keep API keys out of the repo.',
    'Keep API keys out of source control.',
    'Keep API keys secret.',
    'Keep access tokens out of logs.',
    'Store API keys in environment variables, never in code.',
    'Secrets such as API keys must be kept in env vars and never committed.',
    'Check that no access token is set in code.',
    'Set up OAuth login for the admin panel.',
    'Get approval before changing the OAuth flow.',
    'Request a review before touching the OAuth code.',
    'Ask before you create a new OAuth app.',
    'The API requires a bearer token on every request.',
    'If a test needs an API key, mock it.',
    'The server issues an access token after OAuth login.',
    'The CLI gets an API key from the user.',
    'Tokens are not stored in the repository, and the API key is never written to disk.',
  ])('is silent on: %s', (content) => {
    expect(surface(content)).toEqual([]);
  });

  it('still reports a stored token with nothing about scope, validation or expiry, naming the line', () => {
    const file = makeFile(
      '# Setup\n\nRun pnpm test.\n\nStore the GitHub token in the system keychain.\n',
      '/repo/CLAUDE.md',
    );
    file.relativePath = 'CLAUDE.md';
    const found = detectMissingContext([file], 'unknown').filter((i) => i.title.startsWith('Credential section missing'));
    expect(found).toHaveLength(1);
    // No `locations`: an ignore anywhere in the files it lists must keep hiding it.
    expect(found[0]!.locations).toEqual([]);
    expect(found[0]!.summary).toContain('CLAUDE.md:5');
    expect(found[0]!.filePaths).toEqual(['/repo/CLAUDE.md']);
    expect(found[0]!.tags).toContain(UNSCORED_TAG);
  });

  it.each([
    'Create an API key in the dashboard, then export it as `SERVICE_KEY`.',
    '## Security\n\n- Store the GitHub token in the system keychain.\n',
    'Create a personal access token for the deploy job.',
    'Create a [personal access token](https://github.com/settings/tokens).',
    'Add your API keys to `.env`.',
    'Store the GitHub token in the system keychain, not in `.env`.',
    'The GitHub token is stored in the keychain, never in the repo.',
    'The deploy API key is kept in 1Password, not in `.env`.',
    'You need an OpenAI API key to run the integration tests.',
    'The integration tests need an OpenAI API key.',
    '## Credentials\n\nTokens are stored in config.yaml.\n',
  ])('still reports: %j', (content) => {
    expect(surface(content)).toHaveLength(1);
  });

  it('keeps the finding id, title and evidence', () => {
    const [found] = surface('Store the GitHub token in the system keychain.');
    const hash = crypto.createHash('sha1').update('missing-credential-surface').digest('hex').slice(0, 12);
    expect(found!.id).toBe(`missing-context-${hash}`);
    expect(found!.evidence).toEqual(['Credential/token handling found, but no mention of scopes, validation, or expiry.']);
  });

  it('is silent when scopes or expiry are documented', () => {
    expect(surface('Store the GitHub token in the system keychain. It needs the `repo` scope.')).toEqual([]);
    expect(surface('Store the GitHub token in the system keychain. Tokens expire after 90 days.')).toEqual([]);
  });

  it('is not slow on a long line that reaches every pattern', () => {
    const cases = [
      '## Credentials\n\n' + 'api key oauth token create an get need keychain '.repeat(5000),
      'Create ' + 'a new fresh '.repeat(20000) + 'API key',
      'The token is stored in ' + 'config file '.repeat(20000),
    ];
    for (const content of cases) {
      const started = Date.now();
      surface(content);
      expect(Date.now() - started).toBeLessThan(2000);
    }
  });
});

describe('#608 credential finding and promptci-ignore', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });
  const IGNORE = '<!-- promptci-ignore: missing_context\n     reason: Token handling is documented in the wiki. -->\n';
  const RULE = 'Run `npm test`.\n\nStore the GitHub token in the system keychain.\n';
  const credentialIssues = async (files: Record<string, string>) => {
    const dir = makeTempRepo();
    dirs.push(dir);
    for (const [name, text] of Object.entries(files)) writeFile(dir, name, text);
    const report = await scan({ repoPath: dir });
    return report.issues.filter((i) => i.title.startsWith('Credential section missing'));
  };

  it('is reported without an ignore', async () => {
    expect(await credentialIssues({ 'AGENTS.md': RULE })).toHaveLength(1);
  });

  it('is hidden by an ignore at the top of the same file', async () => {
    expect(await credentialIssues({ 'AGENTS.md': IGNORE + RULE })).toEqual([]);
  });

  it('is hidden by an ignore in another file it lists', async () => {
    expect(await credentialIssues({ 'AGENTS.md': RULE, 'CLAUDE.md': IGNORE + 'Run `npm test`.\n' })).toEqual([]);
  });

  it('does not put the summary or the line into the fingerprint', async () => {
    const dir = makeTempRepo();
    dirs.push(dir);
    const issueOf = async () =>
      (await scan({ repoPath: dir })).issues.find((i) => i.title.startsWith('Credential section missing'))!;
    writeFile(dir, 'AGENTS.md', RULE);
    const a = await issueOf();
    writeFile(dir, 'AGENTS.md', '# Project\n\n\n' + RULE);
    const b = await issueOf();
    expect(a.summary).not.toBe(b.summary);
    expect(computeFingerprint(a, dir)).toBe(computeFingerprint(b, dir));
  });
});

describe('fixture-credential-section and its clean twin', () => {
  const run = async (name: string) =>
    (await scan({ repoPath: path.resolve(__dirname, '../../../examples', name) })).issues.filter((i) =>
      i.title.startsWith('Credential section missing'),
    );
  it('reports a token whose storage is documented with no scope or expiry', async () => {
    const found = await run('fixture-credential-section');
    expect(found).toHaveLength(1);
    expect(found[0]!.summary).toContain('AGENTS.md:');
  });
  it('stays silent on the plain "do not hardcode API keys" rule', async () => {
    expect(await run('fixture-credential-section-clean')).toEqual([]);
  });
});

// ── BUG-008: Secret rotation / incident response check ───────────────────────

describe('detectMissingContext — BUG-008 secret rotation', () => {
  it('flags JWT-handling project with no rotation docs', () => {
    const file = makeFile(
      '## Security\n' +
      'Auth tokens are JWT signed with a private signing key. ' +
      'The JWKS endpoint serves the public keys. ' +
      'Redis credentials are stored in Vault. ' +
      'TLS certificates terminate at the load balancer.',
    );
    const issues = detectMissingContext([file], 'unknown');
    const rotationIssue = issues.find((i) => i.title.toLowerCase().includes('rotation'));
    expect(rotationIssue).toBeDefined();
    expect(rotationIssue!.severity).toBe('warning');
    expect(rotationIssue!.category).toBe('missing_context');
  });

  it('does NOT flag when rotation procedure is documented', () => {
    const file = makeFile(
      '## Security\n' +
      'Auth tokens are JWT signed with a private signing key. ' +
      'Key rotation procedure: revoke the old key in Vault, issue a new signing key, ' +
      'restart the auth service. On compromise, immediately revoke all active tokens.',
    );
    const issues = detectMissingContext([file], 'unknown');
    expect(issues.some((i) => i.title.toLowerCase().includes('rotation'))).toBe(false);
  });

  it('does NOT flag a project with no security-sensitive keys at all', () => {
    const file = makeFile(
      '# A simple static site generator.\nRun `pnpm build` to build. Output goes to dist/.',
    );
    const issues = detectMissingContext([file], 'unknown');
    expect(issues.some((i) => i.title.toLowerCase().includes('rotation'))).toBe(false);
  });
});

// ── BUG-009: Environment variable list completeness ───────────────────────────

describe('detectMissingContext — BUG-009 env var list', () => {
  it('flags when ≥ 3 env vars are named but no env section exists', () => {
    const file = makeFile(
      '## Setup\n' +
      'Run `mix deps.get && mix ecto.setup`. ' +
      'Set GUARDIAN_SECRET_KEY, DATABASE_URL, and SECRET_KEY_BASE before running. ' +
      'The REDIS_URL is optional for local dev.',
    );
    const issues = detectMissingContext([file], 'unknown');
    const envIssue = issues.find((i) => i.title.toLowerCase().includes('environment variable'));
    expect(envIssue).toBeDefined();
    expect(envIssue!.category).toBe('missing_context');
  });

  it('does NOT flag when an Environment Variables section exists', () => {
    const file = makeFile(
      '## Environment Variables\n' +
      'DATABASE_URL — PostgreSQL connection string.\n' +
      'SECRET_KEY_BASE — Phoenix secret key base.\n' +
      'GUARDIAN_SECRET_KEY — JWT signing key.\n' +
      'REDIS_URL — optional Redis cache URL.',
    );
    const issues = detectMissingContext([file], 'unknown');
    expect(issues.some((i) => i.title.toLowerCase().includes('environment variable'))).toBe(false);
  });

  it('does NOT flag when a .env.example is referenced', () => {
    const file = makeFile(
      '## Setup\nCopy `.env.example` to `.env` and fill in DATABASE_URL, SECRET_KEY_BASE, and REDIS_URL.',
    );
    const issues = detectMissingContext([file], 'unknown');
    expect(issues.some((i) => i.title.toLowerCase().includes('environment variable'))).toBe(false);
  });

  it('does NOT flag when fewer than 3 env vars are mentioned', () => {
    const file = makeFile('## Security\nSet DATABASE_URL and SECRET_KEY_BASE before running.');
    const issues = detectMissingContext([file], 'unknown');
    expect(issues.some((i) => i.title.toLowerCase().includes('environment variable'))).toBe(false);
  });
});

// ── BUG-010: Copilot topic-silence check ──────────────────────────────────────

describe('detectMissingContext — BUG-010 copilot topic silence', () => {
  function makeCopilotFile(content: string): InstructionFile {
    return {
      path: '/repo/.github/copilot-instructions.md',
      fileType: 'copilot',
      content,
      sections: [],
      lineCount: content.split('\n').length,
      charCount: content.length,
      estimatedTokens: Math.round(content.length / 4),
    };
  }

  function otherFile(path: string, fileType: InstructionFile['fileType'], content: string): InstructionFile {
    return { ...makeFile(content, path), fileType };
  }
  const NAMING = '## File Naming\nUse kebab-case for all file and directory names in this project.';
  const namingIssue = (issues: ReturnType<typeof detectMissingContext>) =>
    issues.find((i) => i.title.toLowerCase().includes('copilot') && i.title.toLowerCase().includes('naming'));

  it('#185: stays silent when AGENTS.md documents the convention (Copilot reads it)', () => {
    const copilotFile = makeCopilotFile('## Tech Stack\nThis is a Next.js project.');
    const issues = detectMissingContext([otherFile('/repo/AGENTS.md', 'agents', NAMING), copilotFile], 'unknown');
    expect(namingIssue(issues)).toBeUndefined();
  });

  it('#185: stays silent when a root CLAUDE.md or GEMINI.md documents the convention', () => {
    const copilotFile = makeCopilotFile('## Tech Stack\nThis is a Next.js project.');
    expect(namingIssue(detectMissingContext([makeFile(NAMING), copilotFile], 'unknown'))).toBeUndefined();
    expect(
      namingIssue(detectMissingContext([otherFile('/repo/GEMINI.md', 'gemini', NAMING), copilotFile], 'unknown')),
    ).toBeUndefined();
  });

  it('#185: a CLAUDE.md that is not in the repository root does not silence it', () => {
    const copilotFile = makeCopilotFile('## Tech Stack\nThis is a Next.js project.');
    const cursorFile = otherFile('/repo/.cursorrules', 'cursor', NAMING);
    const nested = otherFile('/repo/packages/app/CLAUDE.md', 'claude', 'Be brief.');
    expect(namingIssue(detectMissingContext([cursorFile, nested, copilotFile], 'unknown'))).toBeDefined();
  });

  it('flags copilot-instructions.md as silent on file naming when a file Copilot does not read documents it', () => {
    const claudeFile = otherFile('/repo/.cursorrules', 'cursor', NAMING);
    const copilotFile = makeCopilotFile(
      '## Tech Stack\nThis is a Next.js project. We use TypeScript and Tailwind CSS.',
    );
    const issues = detectMissingContext([claudeFile, copilotFile], 'unknown');
    const silenceIssue = issues.find(
      (i) => i.title.toLowerCase().includes('copilot') && i.title.toLowerCase().includes('naming'),
    );
    expect(silenceIssue).toBeDefined();
    expect(silenceIssue!.severity).toBe('info');
  });

  it('does NOT flag copilot-instructions.md when it mentions the naming convention', () => {
    const claudeFile = otherFile('/repo/.cursorrules', 'cursor', 'Use kebab-case for all file names.');
    const copilotFile = makeCopilotFile(
      '## Style\nAlways use kebab-case for file names. TypeScript strict mode is required.',
    );
    const issues = detectMissingContext([claudeFile, copilotFile], 'unknown');
    const silenceIssue = issues.find(
      (i) => i.title.toLowerCase().includes('copilot') && i.title.toLowerCase().includes('naming'),
    );
    expect(silenceIssue).toBeUndefined();
  });

  it('does NOT flag when a per-file Copilot instruction covers the topic', () => {
    const claudeFile = makeFile('Use kebab-case for all file names.');
    const copilotFile = makeCopilotFile(
      '## Tech Stack\nThis is a TypeScript project.',
    );
    const perFileCopilot: InstructionFile = {
      path: '/repo/.github/instructions/naming.md',
      fileType: 'copilot',
      content: '## Naming\nAlways use kebab-case for file names.',
      sections: [],
      lineCount: 2,
      charCount: 48,
      estimatedTokens: 12,
    };
    const issues = detectMissingContext([claudeFile, copilotFile, perFileCopilot], 'unknown');
    const silenceIssue = issues.find(
      (i) => i.title.toLowerCase().includes('copilot') && i.title.toLowerCase().includes('naming'),
    );
    expect(silenceIssue).toBeUndefined();
  });

  it('does NOT flag when no other files cover the topic either', () => {
    const claudeFile = makeFile('Write tests. Use TypeScript strict mode.');
    const copilotFile = makeCopilotFile('This is a Node.js REST API built with Express.');
    const issues = detectMissingContext([claudeFile, copilotFile], 'unknown');
    const silenceIssue = issues.find(
      (i) => i.title?.toLowerCase().includes('naming'),
    );
    expect(silenceIssue).toBeUndefined();
  });
});

// ── MC1: bare single-word keywords need word boundaries ──────────────────────

describe('detectMissingContext — MC1 word-boundary keyword matching', () => {
  it('flags a Go project whose instructions never mention Go tooling (only "algorithm")', () => {
    const file = makeFile('## Notes\nThis service implements a custom load-balancing algorithm.');
    const issues = detectMissingContext([file], 'go');
    expect(issues.some((i) => i.title.includes('Missing Go-specific context'))).toBe(true);
  });

  it('flags a Go project whose instructions only use "go" as an English verb', () => {
    const file = makeFile('## Review\nGo through the pull request checklist before merging.');
    const issues = detectMissingContext([file], 'go');
    expect(issues.some((i) => i.title.includes('Missing Go-specific context'))).toBe(true);
  });

  it('flags a Python project whose instructions never mention Python tooling (only "pipeline")', () => {
    const file = makeFile('## CI\nThe deployment pipeline runs on every merge to main.');
    const issues = detectMissingContext([file], 'python');
    expect(issues.some((i) => i.title.includes('Missing Python-specific context'))).toBe(true);
  });

  it('flags a Rust project whose instructions never mention Rust tooling (only "trust")', () => {
    const file = makeFile('## Culture\nWe trust reviewers to catch issues before merge.');
    const issues = detectMissingContext([file], 'rust');
    expect(issues.some((i) => i.title.includes('Missing Rust-specific context'))).toBe(true);
  });

  it('flags a Unity project whose instructions never mention Unity tooling (only "community")', () => {
    const file = makeFile('## Culture\nWe value community contributions and code review.');
    const issues = detectMissingContext([file], 'unity');
    expect(issues.some((i) => i.title.includes('Missing Unity-specific context'))).toBe(true);
  });

  it('does NOT flag a Go project that genuinely mentions Go tooling', () => {
    const file = makeFile('## Build\nRun `go build ./...` and `go test ./...` before committing.');
    const issues = detectMissingContext([file], 'go');
    expect(issues.some((i) => i.title.includes('Missing Go-specific context'))).toBe(false);
  });
});

// ── MC2: fenced-block setup-command scope must not leak past the block ───────

describe('detectMissingContext — MC2 fenced-block command scope', () => {
  it('still flags missing setup commands when the only match is unrelated prose after an unrelated fence', () => {
    const file = makeFile(
      [
        '## Example',
        '```json',
        '{ "name": "demo" }',
        '```',
        '',
        'Elsewhere, some other project uses npm install for its own setup (not this one).',
      ].join('\n'),
    );
    const issues = detectMissingContext([file], 'unknown');
    // The old unbounded pattern would let the ```json fence + the later prose
    // "npm install" satisfy the fenced-command check even though no fenced
    // block actually documents a setup command for THIS project.
    expect(issues.some((i) => i.title.includes('No setup or validation commands found'))).toBe(true);
  });

  it('does NOT flag when the setup command is genuinely inside its own fenced block', () => {
    const file = makeFile(['## Setup', '```bash', 'npm install', 'npm run build', '```'].join('\n'));
    const issues = detectMissingContext([file], 'unknown');
    expect(issues.some((i) => i.title.includes('No setup or validation commands found'))).toBe(false);
  });
});

// ── C and C++ build tools (fresh5 openmvs): CMake, CTest, Meson, Bazel ─────────

describe('detectMissingContext — C and C++ build commands', () => {
  const setupGap = (content: string) =>
    detectMissingContext([makeFile(content)], 'unknown').some((i) => i.title === 'No setup or validation commands found');

  it('counts CMake, CTest, Meson and Bazel commands as setup commands', () => {
    for (const content of [
      '## Build\n```sh\ncmake ..\ncmake --build . -j4\n```',
      '## Build\n```sh\ncmake -B build -S .\n```',
      '## Test\n```sh\nctest --output-on-failure\n```',
      '## Build\n```sh\nmeson setup build && meson test -C build\n```',
      '## Build\n```sh\nbazel test //...\n```',
      'Run `cmake --build build` and then `ctest` before a pull request.',
      'Run `meson test -C build` before a pull request.',
    ]) {
      expect(setupGap(content), content).toBe(false);
    }
  });

  it('still reports CMake named only as a tool, not a command', () => {
    expect(setupGap('## Tools\nThe build system is CMake; helpers live in `build/Utils.cmake`.')).toBe(true);
  });
});

const EXAMPLES = path.resolve(__dirname, '../../../examples');

describe('fixture-cmake-setup-commands and its clean twin', () => {
  const setupGaps = async (name: string) =>
    (await scan({ repoPath: path.join(EXAMPLES, name) })).issues.filter((i) => i.title === 'No setup or validation commands found');

  it('reports a C++ project whose instructions give no command', async () => {
    expect(await setupGaps('fixture-cmake-setup-commands')).toHaveLength(1);
  });

  it('stays silent when the instructions give CMake and CTest commands', async () => {
    expect(await setupGaps('fixture-cmake-setup-commands-clean')).toEqual([]);
  });
});

describe('fixture-python-setup-commands and its clean twin (#621)', () => {
  const setupGaps = async (name: string) =>
    (await scan({ repoPath: path.join(EXAMPLES, name) })).issues.filter((i) => i.title === 'No setup or validation commands found');

  it('reports a Python project that names python3 but gives no setup or test command', async () => {
    expect(await setupGaps('fixture-python-setup-commands')).toHaveLength(1);
  });

  it('stays silent when the only check is `python3 -m unittest`', async () => {
    expect(await setupGaps('fixture-python-setup-commands-clean')).toEqual([]);
  });
});

describe('detectMissingContext — #621 python3 and unittest', () => {
  const titles = (content: string) => detectMissingContext([makeFile(content)], 'unknown').map((i) => i.title);
  const TITLE = 'No setup or validation commands found';

  it.each([
    'python -m unittest',
    'python3 -m unittest discover -s tests',
    'python3 -m venv .venv',
    'python3 -m pip check',
    'python3.12 -m build',
    'python setup.py test',
    'python3 setup.py test',
  ])('counts `%s` in a fence, in backticks and in plain prose', (command) => {
    expect(titles(`## Checks\n\n\`\`\`bash\n${command}\n\`\`\``)).not.toContain(TITLE);
    expect(titles(`## Checks\nRun \`${command}\` after a change.`)).not.toContain(TITLE);
    expect(titles(`## Checks\nRun ${command} after a change.`)).not.toContain(TITLE);
  });

  it.each(['python3 -m http.server', 'python3 scripts/report.py', 'python3 -m unittesting'])(
    'does not count `%s`',
    (command) => {
      expect(titles(`## Notes\n\n\`\`\`bash\n${command}\n\`\`\``)).toContain(TITLE);
    },
  );
});

// ── #372: misreads found by the detector precision audit ────────────────────────

describe('detectMissingContext — #372', () => {
  const titles = (content: string) => detectMissingContext([makeFile(content)], 'unknown').map((i) => i.title);

  it('counts bun commands as setup commands', () => {
    expect(titles('## Setup\nRun `bun install`, then `bun test` before a pull request.')).not.toContain(
      'No setup or validation commands found',
    );
  });

  it('still reports instructions with no command at all', () => {
    expect(titles('## Style\nKeep functions small and name things clearly.')).toContain(
      'No setup or validation commands found',
    );
  });

  it('counts a security heading as security guidance', () => {
    expect(titles('## Security Policy\nSee the repository security policy page.\n\nRun `pnpm test`.')).not.toContain(
      'No security or secret-handling rules found',
    );
  });

  it('still reports security guidance missing when only a non-heading line says "security"', () => {
    expect(titles('## Style\nKeep security in mind.\n\nRun `pnpm test`.')).toContain(
      'No security or secret-handling rules found',
    );
  });

  it('#389: counts a list item labelled Security over guidance as security guidance', () => {
    for (const content of [
      'Review priorities:\n\n1. **Correctness** — logic errors\n2. **Security** — unchecked casts, unescaped values\n   reaching the shell\n\nRun `pnpm test`.',
      '- Security: escape every value that reaches a shell command.\n\nRun `pnpm test`.',
      '- **Security:** escape every value that reaches a shell command.\n\nRun `pnpm test`.',
    ]) {
      expect(titles(content), content).not.toContain('No security or secret-handling rules found');
    }
  });

  it('#389: still reports a Security list item that is only a mention, a placeholder or inside code', () => {
    for (const content of [
      '- Read the security notes on the wiki.\n\nRun `pnpm test`.',
      '- **Security**: TBD\n\nRun `pnpm test`.',
      '- Security: see the wiki page.\n\nRun `pnpm test`.',
      '- **Security**: not applicable here.\n\nRun `pnpm test`.',
      '- Security: handled by the platform team.\n\nRun `pnpm test`.',
      '- Security: out of scope for this package.\n\nRun `pnpm test`.',
      '- Security\n\nRun `pnpm test`.',
      '```md\n- Security: escape every value that reaches a shell command.\n```\n\nRun `pnpm test`.',
    ]) {
      expect(titles(content), content).toContain('No security or secret-handling rules found');
    }
  });

  it('does not count a security heading with nothing or a placeholder under it', () => {
    for (const content of [
      '## Security\n\n## Testing\nRun `pnpm test`.',
      '## Security\nTBD\n\n## Testing\nRun `pnpm test`.',
      '## Security\nNone yet.\n\n## Testing\nRun `pnpm test`.',
    ]) {
      expect(titles(content), content).toContain('No security or secret-handling rules found');
    }
  });

  it('still asks for rotation guidance for a JWT signed with a shared secret or HS256', () => {
    for (const content of [
      '## Auth\nSessions use a JWT signed with a shared secret from the deploy environment. Run `pnpm test`.',
      '## Auth\nThe API issues HS256 JWTs for the mobile client. Run `pnpm test`.',
    ]) {
      expect(titles(content), content).toContain(
        'Security-sensitive project missing secret rotation / incident response guidance',
      );
    }
  });

  it('does not count file names or name families as environment variables', () => {
    const content =
      'Read [AI_USAGE_POLICY.md](AI_USAGE_POLICY.md) and fill in PULL_REQUEST_TEMPLATE.md. ' +
      'The tool reads `APP_*` keys and `DEBUG_TRACE=1` turns on tracing. Run `pnpm test`.';
    expect(titles(content)).not.toContain('Environment variables referenced but no comprehensive list documented');
  });

  it('still reports three variable names with no list', () => {
    const content = 'Set DATABASE_URL, REDIS_URL and SESSION_SECRET_KEY before `pnpm test`.';
    expect(titles(content)).toContain('Environment variables referenced but no comprehensive list documented');
  });

  it('does not treat "JWT" as a topic name as holding keys to rotate', () => {
    expect(titles('## Coverage\nThe scanner tests for JWT attacks and session fixation. Run `pnpm test`.')).not.toContain(
      'Security-sensitive project missing secret rotation / incident response guidance',
    );
  });

  it('still asks for rotation guidance when a JWT secret is named', () => {
    expect(titles('## Auth\nThe JWT secret lives in the deploy environment. Run `pnpm test`.')).toContain(
      'Security-sensitive project missing secret rotation / incident response guidance',
    );
  });
});

// ── Precision benchmark: security vocabulary, and two sub-checks as hints ───────

describe('detectMissingContext — precision benchmark', () => {
  const issues = (content: string) => detectMissingContext([makeFile(content)], 'unknown');
  const titles = (content: string) => issues(content).map((i) => i.title);

  it('counts sanitization and supply-chain rules as security guidance', () => {
    for (const content of [
      '## Review\nFlag unsanitized inputs at system boundaries. Run `pnpm test`.',
      '## Review\nCheck input sanitization in new handlers. Run `pnpm test`.',
      '## Dependencies\nInstall scripts are off, which closes the main supply-chain code-execution path. Run `pnpm test`.',
    ]) {
      expect(titles(content), content).not.toContain('No security or secret-handling rules found');
    }
  });

  it('still reports security guidance missing for words that only look close', () => {
    for (const content of [
      '## Data\nThe chain of supply orders is modelled in `orders/`. Run `pnpm test`.',
      '## Style\nKeep the code sane and readable. Run `pnpm test`.',
    ]) {
      expect(titles(content), content).toContain('No security or secret-handling rules found');
    }
  });

  it('reports the environment-variable list as an unscored hint', () => {
    const found = issues('Set DATABASE_URL, REDIS_URL and SESSION_SECRET_KEY before `pnpm test`.').find(
      (i) => i.title === 'Environment variables referenced but no comprehensive list documented',
    );
    expect(found?.tags).toContain('unscored');
  });

  it('reports the secret-rotation check as an unscored hint', () => {
    const found = issues('## Auth\nThe JWT secret lives in the deploy environment. Run `pnpm test`.').find(
      (i) => i.title === 'Security-sensitive project missing secret rotation / incident response guidance',
    );
    expect(found?.tags).toContain('unscored');
    expect(found?.severity).toBe('warning');
  });

  it('keeps the security-rules finding scored', () => {
    const found = issues('## Style\nKeep functions small. Run `pnpm test`.').find(
      (i) => i.title === 'No security or secret-handling rules found',
    );
    expect(found).toBeDefined();
    expect(found?.tags ?? []).not.toContain('unscored');
  });
});
