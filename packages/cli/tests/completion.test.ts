/**
 * `promptci completion <shell>` (#467).
 *
 * The coverage test walks the REAL program exported by cli.ts with Commander's
 * raw API (not the generator's own walker), so a command or flag added later is
 * checked without touching this file. Syntax and behaviour checks run each
 * script through its shell when that shell is on PATH and are reported as
 * skipped, with the reason, when it is not. CI sets PROMPTCI_REQUIRE_SHELLS so a
 * shell missing there fails instead of skipping.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Command, Option } from 'commander';
import { spawnSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { program } from '../src/cli.js';
import {
  COMPLETION_SHELLS,
  PROFILE_LINES,
  buildCompletionTree,
  generateCompletion,
  registerCompletionCommand,
  type CompletionShell,
} from '../src/commands/completion.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../dist/cli.cjs');
const PROJECT_ROOT = path.resolve(__dirname, '../../..');

// ── The tree, read independently of the generator ────────────────────────────

interface Registered {
  path: string;
  /** Subcommand spellings (name and aliases) reachable from this command. */
  subcommands: string[];
  /** Every option spelling, short and long. */
  options: string[];
}

function registered(cmd: Command, parents: string[] = []): Registered[] {
  const here = [...parents, cmd.name()];
  const visible = cmd.commands.filter((c) => !(c as unknown as { _hidden: boolean })._hidden);
  return [
    {
      path: here.join(' '),
      subcommands: visible.flatMap((c) => [c.name(), ...c.aliases()]),
      options: cmd.options
        .filter((o) => !o.hidden)
        .flatMap((o) => [o.short, o.long])
        .filter((n): n is string => typeof n === 'string'),
    },
    ...visible.flatMap((c) => registered(c, here)),
  ];
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Per shell: does the script offer `word` when the cursor is inside command `path`? */
const OFFERS: Record<CompletionShell, (script: string, cmdPath: string, word: string) => boolean> = {
  bash: (script, cmdPath, word) => {
    const line = new RegExp(`^ +'${escapeRegExp(cmdPath)}'\\) words='(.*)' ;;$`, 'm').exec(script);
    return line !== null && line[1].split(' ').includes(word);
  },
  zsh: (script, cmdPath, word) => {
    const fn = `_${cmdPath.replace(/[^A-Za-z0-9_]/g, '_')}`;
    const body = new RegExp(`^${fn}\\(\\) \\{\\n([\\s\\S]*?)\\n\\}$`, 'm').exec(script)?.[1];
    if (body === undefined) return false;
    const w = escapeRegExp(word);
    // A subcommand in the _describe list, or an option spec (with its exclusion group).
    return new RegExp(`^ +'${w}:`, 'm').test(body) || new RegExp(`^ +'(\\([^)]*\\))?${w}[=+\\[']`, 'm').test(body);
  },
  fish: (script, cmdPath, word) => {
    const lines = script.split('\n').filter((l) => l.includes(`-n '__promptci_at \\'${cmdPath}\\''`));
    const flag = word.startsWith('--') ? `-l '${word.slice(2)}'` : word.startsWith('-') ? `-s '${word.slice(1)}'` : null;
    return lines.some((l) => `${l} `.includes(flag === null ? ` -a '${word}' ` : ` ${flag} `));
  },
  powershell: (script, cmdPath, word) => {
    const block = new RegExp(`^ {12}'${escapeRegExp(cmdPath)}' \\{\\n([\\s\\S]*?)\\n {12}\\}$`, 'm').exec(script)?.[1];
    return block !== undefined && block.includes(`::new('${word}', '${word}', `);
  },
};

/** Per shell: does the script offer `value` after option `flag` of command `path`? */
const OFFERS_VALUE: Record<CompletionShell, (script: string, cmdPath: string, flag: string, value: string) => boolean> = {
  bash: (script, cmdPath, flag, value) => {
    const line = script.split('\n').find((l) => l.includes(`'${cmdPath} ${flag}'`) && l.includes(`) words='`));
    return line !== undefined && /\) words='(.*)' ;;$/.exec(line)![1].split(' ').includes(value);
  },
  zsh: (script, cmdPath, flag, value) => {
    const fn = `_${cmdPath.replace(/[^A-Za-z0-9_]/g, '_')}`;
    const body = new RegExp(`^${fn}\\(\\) \\{\\n([\\s\\S]*?)\\n\\}$`, 'm').exec(script)?.[1] ?? '';
    const spec = new RegExp(`^ +'(\\([^)]*\\))?${escapeRegExp(flag)}[=+].*:\\(([^)]*)\\)'`, 'm').exec(body);
    return spec !== null && spec[2].split(' ').includes(value);
  },
  fish: (script, cmdPath, flag, value) => {
    const line = script
      .split('\n')
      .find((l) => l.includes(`-n '__promptci_at \\'${cmdPath}\\''`) && l.includes(` -l '${flag.slice(2)}' `));
    const list = line === undefined ? null : / -x -a '([^']*)' /.exec(line);
    return list !== null && list[1].split(' ').includes(value);
  },
  powershell: (script, cmdPath, flag, value) => OFFERS.powershell(script, `${cmdPath} ${flag}`, value),
};

describe('completion scripts cover the real command tree', () => {
  const tree = registered(program);

  // Every option in the real tree that declares fixed values with .choices().
  const withChoices = (cmd: Command, parents: string[] = []): Array<{ path: string; flag: string; values: string[] }> => {
    const here = [...parents, cmd.name()];
    return [
      ...cmd.options
        .filter((o) => !o.hidden && o.long && o.argChoices)
        .map((o) => ({ path: here.join(' '), flag: o.long!, values: [...o.argChoices!] })),
      ...cmd.commands.flatMap((c) => withChoices(c, here)),
    ];
  };

  it('the severity and format options declare their fixed values', () => {
    const severities = ['info', 'warning', 'high', 'critical'];
    expect(withChoices(program)).toEqual([
      { path: 'promptci scan', flag: '--format', values: ['json', 'sarif'] },
      { path: 'promptci scan', flag: '--fail-on', values: severities },
      { path: 'promptci scan', flag: '--fail-on-new', values: severities },
      { path: 'promptci review-diff', flag: '--fail-on', values: severities },
      { path: 'promptci diff', flag: '--fail-on', values: ['lost', 'weakened', 'moved', 'reworded'] },
      { path: 'promptci context optimize', flag: '--keep', values: ['blocks', 'sentences'] },
    ]);
  });

  for (const shell of COMPLETION_SHELLS) {
    it(`${shell}: every fixed value of every option that declares choices is completed`, () => {
      const script = generateCompletion(program, shell);
      const missing: string[] = [];
      for (const option of withChoices(program)) {
        for (const value of option.values) {
          if (!OFFERS_VALUE[shell](script, option.path, option.flag, value)) {
            missing.push(`${option.path} ${option.flag} ${value}`);
          }
        }
        expect(OFFERS_VALUE[shell](script, option.path, option.flag, 'no-such-value')).toBe(false);
      }
      expect(missing).toEqual([]);
    });
  }

  it('reads a non-trivial tree from the real program', () => {
    const paths = tree.map((n) => n.path);
    expect(paths).toContain('promptci scan');
    expect(paths).toContain('promptci context analyze');
    expect(paths).toContain('promptci completion');
    expect(tree.find((n) => n.path === 'promptci scan')!.options).toContain('--fail-on');
    expect(tree.find((n) => n.path === 'promptci')!.options).toEqual(['-v', '--version']);
  });

  for (const shell of COMPLETION_SHELLS) {
    it(`${shell}: every registered command and option is completed where it is valid`, () => {
      const script = generateCompletion(program, shell);
      const missing: string[] = [];
      for (const node of tree) {
        for (const word of [...node.subcommands, ...node.options]) {
          if (!OFFERS[shell](script, node.path, word)) missing.push(`${node.path} ${word}`);
        }
      }
      expect(missing).toEqual([]);
    });

    it(`${shell}: completes the help flag, the help command and the shell names`, () => {
      const script = generateCompletion(program, shell);
      expect(OFFERS[shell](script, 'promptci scan', '--help')).toBe(true);
      expect(OFFERS[shell](script, 'promptci context', 'help')).toBe(true);
      if (shell !== 'zsh') {
        for (const name of COMPLETION_SHELLS) expect(OFFERS[shell](script, 'promptci completion', name)).toBe(true);
      } else {
        expect(script).toContain(`':shell:(bash zsh fish powershell)'`);
      }
    });

    it(`${shell}: output is deterministic`, () => {
      expect(generateCompletion(program, shell)).toBe(generateCompletion(program, shell));
    });
  }

  it('the coverage check itself fails for a word the script does not offer', () => {
    for (const shell of COMPLETION_SHELLS) {
      const script = generateCompletion(program, shell);
      expect(OFFERS[shell](script, 'promptci scan', '--no-such-flag')).toBe(false);
      // --write belongs to `context optimize`, not to `scan`.
      expect(OFFERS[shell](script, 'promptci scan', '--write')).toBe(false);
      expect(OFFERS[shell](script, 'promptci', 'analyze')).toBe(false);
    }
  });
});

// ── A synthetic tree for what the real one does not (yet) exercise ───────────

function hostileProgram(): Command {
  const p = new Command();
  p.name('promptci').description('root').version('1.0.0', '-v, --version', 'print version');
  p.command('lint')
    .alias('l')
    .description(`it's "quoted" [bracketed]: a $HOME \`tick\` \\ back {brace} (paren) 100%; and | more`)
    .addOption(new Option('-s, --severity <level>', `level: one of [a|b]; don't`).choices(['info', 'warning', 'high']))
    .option('--out <file>', 'where to write: "path"')
    .option('--no-color', 'plain output')
    .addOption(new Option('--secret', 'not shown').hideHelp())
    .argument('[target...]', 'what to lint');
  p.command('internal', { hidden: true }).description('not shown').option('--deep', 'x');
  const nested = p.command('group').description('a group');
  nested.command('leaf').description('').option('--flag');
  registerCompletionCommand(p);
  return p;
}

describe('completion generator', () => {
  it('skips hidden commands and options, the way --help does', () => {
    const tree = buildCompletionTree(hostileProgram());
    expect(tree.subcommands.map((s) => s.path.join(' '))).toEqual([
      'promptci lint',
      'promptci group',
      'promptci completion',
      'promptci help',
    ]);
    const lint = tree.subcommands[0];
    expect(lint.aliases).toEqual(['l']);
    expect(lint.options.flatMap((o) => o.names)).toEqual(['-s', '--severity', '--out', '--no-color', '-h', '--help']);
    for (const shell of COMPLETION_SHELLS) {
      const script = generateCompletion(hostileProgram(), shell);
      expect(script).not.toContain('internal');
      expect(script).not.toContain('secret');
      expect(script).not.toContain('--deep');
    }
  });

  it('completes aliases and the fixed choices an option declares', () => {
    const p = hostileProgram();
    for (const shell of COMPLETION_SHELLS) {
      const script = generateCompletion(p, shell);
      expect(OFFERS[shell](script, 'promptci', 'l')).toBe(true);
      expect(OFFERS[shell](script, 'promptci lint', '--no-color')).toBe(true);
      expect(OFFERS[shell](script, 'promptci group leaf', '--flag')).toBe(true);
    }
    expect(generateCompletion(p, 'bash')).toContain(`'promptci lint -s'|'promptci lint --severity') words='info warning high' ;;`);
    expect(generateCompletion(p, 'zsh')).toContain(`:level:(info warning high)'`);
    expect(generateCompletion(p, 'fish')).toContain(`-s 's' -l 'severity' -x -a 'info warning high'`);
    expect(generateCompletion(p, 'powershell')).toContain(`'promptci lint --severity' {`);
  });

  it('prints one profile line per shell in --help', () => {
    const help = hostileProgram().commands.find((c) => c.name() === 'completion')!;
    let text = '';
    help.configureOutput({ writeOut: (s) => (text += s) });
    help.outputHelp();
    for (const shell of COMPLETION_SHELLS) expect(text).toContain(PROFILE_LINES[shell].line);
  });

  it('documents the same profile lines in Docs/cli-reference.md', () => {
    const docs = fs.readFileSync(path.join(PROJECT_ROOT, 'Docs', 'cli-reference.md'), 'utf8');
    for (const shell of COMPLETION_SHELLS) expect(docs).toContain(PROFILE_LINES[shell].line);
  });
});

// ── Real shells ──────────────────────────────────────────────────────────────

const BINARIES: Record<CompletionShell, string> = { bash: 'bash', zsh: 'zsh', fish: 'fish', powershell: 'pwsh' };

function onPath(binary: string): boolean {
  const probe = spawnSync(binary, binary === 'pwsh' ? ['-NoProfile', '-Command', 'exit 0'] : ['-c', 'exit 0'], {
    stdio: 'ignore',
    timeout: 60_000,
  });
  return probe.status === 0;
}

const AVAILABLE = Object.fromEntries(COMPLETION_SHELLS.map((s) => [s, onPath(BINARIES[s])])) as Record<
  CompletionShell,
  boolean
>;
const skipNote = (shell: CompletionShell): string =>
  AVAILABLE[shell] ? '' : ` [SKIPPED: ${BINARIES[shell]} is not on PATH]`;

const PWSH_PARSE =
  '$e = $null; ' +
  '[void][System.Management.Automation.Language.Parser]::ParseFile($env:PROMPTCI_COMPLETION_FILE, [ref]$null, [ref]$e); ' +
  'if ($e.Count -gt 0) { $e | ForEach-Object { [Console]::Error.WriteLine($_.ToString()) }; exit 1 }';

function run(shell: CompletionShell, args: string[], file: string) {
  const r = spawnSync(BINARIES[shell], args, {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, PROMPTCI_COMPLETION_FILE: file },
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

// pwsh takes over a second to start, and one test starts it several times.
const SHELL_TEST_TIMEOUT_MS = 120_000;

const syntaxArgs = (shell: CompletionShell, file: string): string[] =>
  shell === 'powershell' ? ['-NoProfile', '-NonInteractive', '-Command', PWSH_PARSE] : ['-n', file];

describe('completion scripts in their shells', () => {
  let scratch: string;
  const write = (name: string, content: string): string => {
    const file = path.join(scratch, name);
    fs.writeFileSync(file, content);
    return file;
  };

  beforeAll(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-completion-'));
    return () => fs.rmSync(scratch, { recursive: true, force: true });
  });

  it('every shell named in PROMPTCI_REQUIRE_SHELLS is available (CI must not skip)', () => {
    const required = (process.env.PROMPTCI_REQUIRE_SHELLS ?? '').split(',').filter(Boolean);
    for (const name of required) expect(COMPLETION_SHELLS).toContain(name);
    expect(required.filter((name) => !AVAILABLE[name as CompletionShell])).toEqual([]);
  });

  for (const shell of COMPLETION_SHELLS) {
    const ext = shell === 'powershell' ? 'ps1' : shell;

    it.skipIf(!AVAILABLE[shell])(`${shell}: the real script passes the syntax check${skipNote(shell)}`, () => {
      const file = write(`real.${ext}`, generateCompletion(program, shell));
      const r = run(shell, syntaxArgs(shell, file), file);
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
    }, SHELL_TEST_TIMEOUT_MS);

    it.skipIf(!AVAILABLE[shell])(
      `${shell}: descriptions full of quotes, brackets and colons still parse${skipNote(shell)}`,
      () => {
        const file = write(`hostile.${ext}`, generateCompletion(hostileProgram(), shell));
        const r = run(shell, syntaxArgs(shell, file), file);
        expect(r.stderr).toBe('');
        expect(r.status).toBe(0);
      },
      SHELL_TEST_TIMEOUT_MS,
    );

    it.skipIf(!AVAILABLE[shell])(`${shell}: a syntax error is caught (positive control)${skipNote(shell)}`, () => {
      const broken = shell === 'powershell' ? 'switch ($x) {\n' : shell === 'fish' ? 'function f\n' : 'f() {\n';
      const file = write(`broken.${ext}`, broken);
      expect(run(shell, syntaxArgs(shell, file), file).status).not.toBe(0);
    }, SHELL_TEST_TIMEOUT_MS);
  }

  // Behaviour, not just syntax: what the shell offers for a command line. zsh has
  // no non-interactive way to ask, so it is covered by the checks above only.
  const CASES: Array<{ line: string; program: 'real' | 'hostile'; expected: string[]; absent?: string[] }> = [
    { line: 'promptci sc', program: 'real', expected: ['scan', 'score'] },
    { line: 'promptci context ', program: 'real', expected: ['analyze', 'optimize'], absent: ['scan'] },
    { line: 'promptci context optimize --w', program: 'real', expected: ['--write'] },
    // `scan` after --label is that option's value, not the subcommand.
    { line: 'promptci badge --label scan --o', program: 'real', expected: ['--output'], absent: ['--json'] },
    { line: 'promptci completion ', program: 'real', expected: [...COMPLETION_SHELLS] },
    { line: 'promptci scan --format ', program: 'real', expected: ['json', 'sarif'], absent: ['--json'] },
    { line: 'promptci scan --fail-on-new w', program: 'real', expected: ['warning'], absent: ['info'] },
    {
      line: 'promptci review-diff --fail-on ',
      program: 'real',
      expected: ['info', 'warning', 'high', 'critical'],
      absent: ['--json'],
    },
    { line: 'promptci lint --severity ', program: 'hostile', expected: ['info', 'warning', 'high'], absent: ['--out'] },
    { line: 'promptci l --no', program: 'hostile', expected: ['--no-color'] },
  ];
  const ASK: Partial<Record<CompletionShell, (file: string, line: string) => string[]>> = {
    bash: (file, line) => [
      '-c',
      'source "$1"; read -r -a COMP_WORDS <<< "$2"; [[ $2 == *" " ]] && COMP_WORDS+=(""); ' +
        'COMP_CWORD=$((${#COMP_WORDS[@]} - 1)); _promptci; printf "%s\\n" "${COMPREPLY[@]}"',
      'bash',
      file,
      line,
    ],
    fish: (file, line) => ['-c', 'source $argv[1]; complete -C $argv[2] | string replace -r "\\t.*" ""', file, line],
    powershell: (file, line) => [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `. $env:PROMPTCI_COMPLETION_FILE; function promptci {}; $l = '${line}'; ` +
        '(TabExpansion2 -inputScript $l -cursorColumn $l.Length).CompletionMatches | ForEach-Object CompletionText',
    ],
  };

  for (const shell of ['bash', 'fish', 'powershell'] as const) {
    it.skipIf(!AVAILABLE[shell])(`${shell}: offers the right words for a command line${skipNote(shell)}`, () => {
      const ext = shell === 'powershell' ? 'ps1' : shell;
      const files = {
        real: write(`ask-real.${ext}`, generateCompletion(program, shell)),
        hostile: write(`ask-hostile.${ext}`, generateCompletion(hostileProgram(), shell)),
      };
      for (const c of CASES) {
        const r = run(shell, ASK[shell]!(files[c.program], c.line), files[c.program]);
        const offered = r.stdout.split(/\r?\n/).filter(Boolean);
        expect(r.stderr, c.line).toBe('');
        expect(offered, c.line).toEqual(expect.arrayContaining(c.expected));
        for (const word of c.absent ?? []) expect(offered, c.line).not.toContain(word);
      }
    }, SHELL_TEST_TIMEOUT_MS);
  }
});

// ── The compiled binary ──────────────────────────────────────────────────────

// Same guard as score.test.ts and report.test.ts: every network, write and
// process-spawn entry point throws, with an empty HOME and a fake TTY so the
// once-a-day update probe WOULD fire if `completion` were not offline.
const GUARD_SOURCE = `
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dns = require('node:dns');
const cp = require('node:child_process');
const report = (what) => {
  process.stderr.write('GUARD VIOLATION: ' + what + '\\n');
  throw new Error('GUARD VIOLATION: ' + what);
};
const block = (obj, names, label) => {
  for (const n of names) {
    if (typeof obj[n] === 'function') obj[n] = () => report(label + '.' + n);
  }
};
const WRITES = ['writeFile', 'appendFile', 'mkdir', 'rename', 'copyFile', 'cp', 'rm', 'rmdir', 'unlink', 'truncate', 'symlink', 'link'];
block(fs, [...WRITES, ...WRITES.map((n) => n + 'Sync'), 'createWriteStream', 'writeSync', 'mkdtemp', 'mkdtempSync'], 'fs');
block(fs.promises, [...WRITES, 'mkdtemp'], 'fs.promises');
block(http, ['request', 'get'], 'http');
block(https, ['request', 'get'], 'https');
block(net, ['connect', 'createConnection'], 'net');
block(dns, ['lookup', 'resolve'], 'dns');
block(dns.promises, ['lookup', 'resolve'], 'dns.promises');
block(cp, ['spawn', 'exec', 'execFile', 'fork', 'spawnSync', 'execSync', 'execFileSync'], 'child_process');
globalThis.fetch = () => report('fetch');
process.stdout.isTTY = true;
process.stderr.isTTY = true;
`;

describe('promptci completion (compiled binary)', () => {
  let scratch: string;
  let guardPath: string;
  let home: string;

  beforeAll(() => {
    if (!fs.existsSync(CLI_PATH)) {
      execSync('pnpm --filter @promptci/core build && pnpm --filter @promptci/cli build', {
        cwd: PROJECT_ROOT,
        stdio: 'pipe',
      });
    }
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-completion-guard-'));
    guardPath = path.join(scratch, 'guard.cjs');
    fs.writeFileSync(guardPath, GUARD_SOURCE);
    home = path.join(scratch, 'home');
    fs.mkdirSync(home);
    return () => fs.rmSync(scratch, { recursive: true, force: true });
  });

  function cli(args: string[]) {
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.CI;
    delete env.NO_UPDATE_NOTIFIER;
    delete env.PROMPTCI_NO_UPDATE_NOTIFIER;
    const r = spawnSync('node', ['--require', guardPath, CLI_PATH, ...args], {
      cwd: scratch,
      env,
      encoding: 'utf8',
      timeout: 30_000,
    });
    return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  }

  for (const shell of COMPLETION_SHELLS) {
    it(`${shell}: prints the script generated from the tree, with no network and no writes`, () => {
      const { status, stdout, stderr } = cli(['completion', shell]);
      expect(stderr).toBe('');
      expect(status).toBe(0);
      expect(stdout).toBe(generateCompletion(program, shell));
      expect(fs.readdirSync(home)).toEqual([]);
    });
  }

  it('positive control: the same guard trips on a command that probes for updates', () => {
    expect(cli(['doctor']).stderr).toContain('GUARD VIOLATION');
  });

  it('exits 1 for an unknown shell and lists the supported ones', () => {
    const { status, stdout, stderr } = cli(['completion', 'tcsh']);
    expect(status).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain("'tcsh'");
    for (const shell of COMPLETION_SHELLS) expect(stderr).toContain(shell);
  });

  it('exits 1 when no shell is named', () => {
    const { status, stderr } = cli(['completion']);
    expect(status).toBe(1);
    expect(stderr).toContain("missing required argument 'shell'");
  });
});
