/**
 * `promptci completion <shell>` (#467): print a tab-completion script.
 *
 * The script is generated at call time by walking the Commander command tree,
 * so a new command or flag is completed without anyone maintaining a list.
 * Output is static: the shell never calls back into the CLI on tab, and
 * nothing dynamic (finding ids, model names read from config) is completed.
 * Generating it touches neither the network nor the disk.
 */
import { Argument, type Command } from 'commander';

export const COMPLETION_SHELLS = ['bash', 'zsh', 'fish', 'powershell'] as const;
export type CompletionShell = (typeof COMPLETION_SHELLS)[number];

/** The line a user adds to their shell profile, per shell. */
export const PROFILE_LINES: Record<CompletionShell, { file: string; line: string }> = {
  bash: { file: '~/.bashrc', line: 'eval "$(promptci completion bash)"' },
  zsh: { file: '~/.zshrc (after compinit)', line: 'source <(promptci completion zsh)' },
  fish: { file: '~/.config/fish/config.fish', line: 'promptci completion fish | source' },
  powershell: { file: '$PROFILE', line: 'promptci completion powershell | Out-String | Invoke-Expression' },
};

export interface CompletionOption {
  /** Every spelling, short first: `['-v', '--version']`. */
  names: string[];
  description: string;
  /** True when the option requires a value (`--path <dir>`). */
  takesValue: boolean;
  /** The placeholder inside `<...>`, used as the zsh value label. */
  valueName: string;
  /** Fixed values the option declares with `.choices()`; empty when free-form. */
  choices: string[];
}

export interface CompletionArgument {
  name: string;
  required: boolean;
  variadic: boolean;
  choices: string[];
}

export interface CompletionNode {
  /** Canonical names from the root: `['promptci', 'context', 'analyze']`. */
  path: string[];
  aliases: string[];
  description: string;
  options: CompletionOption[];
  args: CompletionArgument[];
  subcommands: CompletionNode[];
}

const oneLine = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();

/**
 * Walk the command tree into a plain model. Visibility comes from Commander's
 * own Help class, so exactly what `--help` lists is completed: hidden commands
 * and options are skipped, and the implicit `help` command and `-h, --help`
 * are included. Order is registration order, which is stable.
 */
export function buildCompletionTree(command: Command, parentPath: string[] = []): CompletionNode {
  const help = command.createHelp();
  const nodePath = [...parentPath, command.name()];
  return {
    path: nodePath,
    aliases: [...command.aliases()],
    description: oneLine(command.description()),
    options: help.visibleOptions(command).map((option) => ({
      names: [option.short, option.long].filter((n): n is string => typeof n === 'string' && n.length > 0),
      description: oneLine(option.description),
      // An optional value (`--flag [value]`) is completed as a bare flag: the
      // word after it may just as well be the next flag or a subcommand.
      takesValue: option.required,
      valueName: /[<[]([^>\]]+)[>\]]/.exec(option.flags)?.[1]?.replace(/\.\.\.$/, '') ?? 'value',
      choices: [...(option.argChoices ?? [])],
    })),
    args: command.registeredArguments.map((arg) => ({
      name: arg.name(),
      required: arg.required,
      variadic: arg.variadic,
      choices: [...(arg.argChoices ?? [])],
    })),
    subcommands: help.visibleCommands(command).map((sub) => buildCompletionTree(sub, nodePath)),
  };
}

function flatten(node: CompletionNode): CompletionNode[] {
  return [node, ...node.subcommands.flatMap(flatten)];
}

const key = (node: CompletionNode): string => node.path.join(' ');
/** A shell-safe identifier for function names: `review-diff` → `review_diff`. */
const ident = (s: string): string => s.replace(/[^A-Za-z0-9_]/g, '_');
const valueOptions = (node: CompletionNode): CompletionOption[] => node.options.filter((o) => o.takesValue);
/** Choices of the first positional argument, completed wherever a word is expected. */
const argChoices = (node: CompletionNode): string[] => node.args[0]?.choices ?? [];

// ── Quoting ──────────────────────────────────────────────────────────────────
// Names and descriptions come from our own tree, but descriptions hold quotes,
// brackets, colons and dollar signs, so every literal is quoted for its shell.

/** POSIX single-quoted literal (bash, zsh). */
const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
/** A word inside a list that the shell splits and expands again (`compgen -W`, fish `-a`, zsh `(a b)`). */
const listWord = (s: string): string => s.replace(/[^A-Za-z0-9_.,:=+/@%-]/g, '\\$&');
/** fish single-quoted literal: only `\` and `'` are special. */
const fishq = (s: string): string => `'${s.replace(/[\\']/g, '\\$&')}'`;
/** PowerShell single-quoted literal; the curly quotes also end a string there. */
const psq = (s: string): string => `'${s.replace(/['‘’‚‛]/g, '$&$&')}'`;
/** Text inside a zsh `_arguments` spec, where `\ [ ] :` are structural. */
const zshSpecText = (s: string): string => s.replace(/[\\[\]:]/g, '\\$&');

// ── bash ─────────────────────────────────────────────────────────────────────

function bashScript(root: CompletionNode): string {
  const nodes = flatten(root);
  const name = root.path[0];
  const fn = `_${ident(name)}`;
  const walk: string[] = [];
  const values: string[] = [];
  const words: string[] = [];
  for (const node of nodes) {
    for (const sub of node.subcommands) {
      const spellings = [sub.path[sub.path.length - 1], ...sub.aliases];
      walk.push(`            ${spellings.map((s) => shq(`${key(node)} ${s}`)).join('|')}) cmd=${shq(key(sub))} ;;`);
    }
    const valued = valueOptions(node).flatMap((o) => o.names);
    if (valued.length > 0) {
      walk.push(`            ${valued.map((n) => shq(`${key(node)} ${n}`)).join('|')}) pending="$word" ;;`);
    }
    for (const option of valueOptions(node)) {
      if (option.choices.length === 0) continue;
      values.push(
        `            ${option.names.map((n) => shq(`${key(node)} ${n}`)).join('|')}) ` +
          `words=${shq(option.choices.map(listWord).join(' '))} ;;`,
      );
    }
    const candidates = [
      ...node.subcommands.flatMap((s) => [s.path[s.path.length - 1], ...s.aliases]),
      ...argChoices(node),
      ...node.options.flatMap((o) => o.names),
    ];
    words.push(`            ${shq(key(node))}) words=${shq(candidates.map(listWord).join(' '))} ;;`);
  }
  return [
    `# bash completion for ${name}. Generated by \`${name} completion bash\`; do not edit.`,
    `${fn}() {`,
    '    local cur word i',
    `    local cmd=${shq(name)} pending='' words=''`,
    '    cur="${COMP_WORDS[COMP_CWORD]}"',
    '    # Find the (sub)command the cursor is in, skipping the values of options.',
    '    for ((i = 1; i < COMP_CWORD; i++)); do',
    '        word="${COMP_WORDS[i]}"',
    `        if [[ $word == '=' ]]; then continue; fi`,
    `        if [[ -n $pending ]]; then pending=''; continue; fi`,
    '        case "$cmd $word" in',
    ...walk,
    '        esac',
    '    done',
    `    if [[ $cur == '=' ]]; then cur=''; fi`,
    '    if [[ -n $pending ]]; then',
    '        # The value of an option: its fixed choices, or file names (the default).',
    '        case "$cmd $pending" in',
    ...values,
    '            *) return ;;',
    '        esac',
    '    else',
    '        case "$cmd" in',
    ...words,
    '        esac',
    '    fi',
    '    COMPREPLY=($(compgen -W "$words" -- "$cur"))',
    '}',
    `complete -o default -F ${fn} ${shq(name)}`,
    '',
  ].join('\n');
}

// ── zsh ──────────────────────────────────────────────────────────────────────

function zshOptionSpecs(option: CompletionOption): string[] {
  const exclusion = option.names.length > 1 ? `(${option.names.join(' ')})` : '';
  return option.names.map((name) => {
    let spec = exclusion + name;
    if (option.takesValue) spec += name.startsWith('--') ? '=' : '+';
    if (option.description) spec += `[${zshSpecText(option.description)}]`;
    if (option.takesValue) {
      const action = option.choices.length > 0 ? `(${option.choices.map(listWord).join(' ')})` : '_files';
      spec += `:${zshSpecText(option.valueName)}:${action}`;
    }
    return shq(spec);
  });
}

function zshArgumentSpec(arg: CompletionArgument): string {
  const lead = arg.variadic ? '*' : '';
  const sep = arg.required || arg.variadic ? ':' : '::';
  const action = arg.choices.length > 0 ? `(${arg.choices.map(listWord).join(' ')})` : '';
  return shq(`${lead}${sep}${zshSpecText(arg.name)}:${action}`);
}

function zshFunction(node: CompletionNode): string[] {
  const fn = `_${node.path.map(ident).join('_')}`;
  const optionSpecs = node.options.flatMap(zshOptionSpecs);
  const call = (specs: string[], flags: string): string[] =>
    specs.length === 0
      ? [`    _arguments${flags}`]
      : [`    _arguments${flags} \\`, ...specs.map((s, i) => `        ${s}${i < specs.length - 1 ? ' \\' : ''}`)];

  if (node.subcommands.length === 0) {
    return [`${fn}() {`, ...call([...optionSpecs, ...node.args.map(zshArgumentSpec)], ''), '}'];
  }
  const describe = node.subcommands.flatMap((sub) =>
    [sub.path[sub.path.length - 1], ...sub.aliases].map(
      (spelling) =>
        `        ${shq(`${spelling.replace(/[\\:]/g, '\\$&')}:${sub.description.replace(/\\/g, '\\\\')}`)}`,
    ),
  );
  const dispatch = node.subcommands.map((sub) => {
    const spellings = [sub.path[sub.path.length - 1], ...sub.aliases].map(shq).join('|');
    return `                ${spellings}) _${sub.path.map(ident).join('_')} ;;`;
  });
  return [
    `${fn}() {`,
    '    local curcontext="$curcontext" state line',
    '    typeset -A opt_args',
    '    local -a subcommands',
    '    subcommands=(',
    ...describe,
    '    )',
    ...call([...optionSpecs, `'1: :->command'`, `'*:: :->args'`], ' -C'),
    '    case $state in',
    `        command) _describe -t commands ${shq(`${key(node)} command`)} subcommands ;;`,
    '        args)',
    '            case $words[1] in',
    ...dispatch,
    '            esac',
    '            ;;',
    '    esac',
    '}',
  ];
}

function zshScript(root: CompletionNode): string {
  const name = root.path[0];
  const fn = `_${ident(name)}`;
  return [
    `#compdef ${name}`,
    `# zsh completion for ${name}. Generated by \`${name} completion zsh\`; do not edit.`,
    ...flatten(root).flatMap((node) => ['', ...zshFunction(node)]),
    '',
    '# Works both autoloaded from $fpath and sourced from ~/.zshrc.',
    `if [ "$funcstack[1]" = ${shq(fn)} ]; then`,
    `    ${fn} "$@"`,
    'else',
    `    compdef ${fn} ${shq(name)}`,
    'fi',
    '',
  ].join('\n');
}

// ── fish ─────────────────────────────────────────────────────────────────────

function fishScript(root: CompletionNode): string {
  const nodes = flatten(root);
  const name = root.path[0];
  const prefix = `__${ident(name)}`;
  const walk: string[] = [];
  const rules: string[] = [];
  for (const node of nodes) {
    const at = `complete -c ${fishq(name)} -n ${fishq(`${prefix}_at ${fishq(key(node))}`)}`;
    for (const sub of node.subcommands) {
      const spellings = [sub.path[sub.path.length - 1], ...sub.aliases];
      walk.push(`            case ${spellings.map((s) => fishq(`${key(node)} ${s}`)).join(' ')}`);
      walk.push(`                set cmd ${fishq(key(sub))}`);
      for (const spelling of spellings) {
        rules.push(`${at} -f -a ${fishq(listWord(spelling))} -d ${fishq(sub.description)}`);
      }
    }
    const valued = valueOptions(node).flatMap((o) => o.names);
    if (valued.length > 0) {
      walk.push(`            case ${valued.map((n) => fishq(`${key(node)} ${n}`)).join(' ')}`);
      walk.push('                set pending 1');
    }
    for (const choice of argChoices(node)) {
      rules.push(`${at} -f -a ${fishq(listWord(choice))}`);
    }
    for (const option of node.options) {
      const flags = option.names.map((n) =>
        n.startsWith('--') ? `-l ${fishq(n.slice(2))}` : `-s ${fishq(n.slice(1))}`,
      );
      // -r: takes a value (file names by default); -x: takes one of -a, no files.
      const value = !option.takesValue
        ? []
        : option.choices.length > 0
          ? ['-x', '-a', fishq(option.choices.map(listWord).join(' '))]
          : ['-r'];
      rules.push([at, ...flags, ...value, '-d', fishq(option.description)].join(' '));
    }
  }
  return [
    `# fish completion for ${name}. Generated by \`${name} completion fish\`; do not edit.`,
    '',
    '# Prints the (sub)command the cursor is in, skipping the values of options.',
    `function ${prefix}_cmd`,
    '    set -l tokens (commandline -opc)',
    '    set -e tokens[1]',
    `    set -l cmd ${fishq(name)}`,
    '    set -l pending 0',
    '    for word in $tokens',
    '        if test $pending -eq 1',
    '            set pending 0',
    '            continue',
    '        end',
    '        switch "$cmd $word"',
    ...walk,
    '        end',
    '    end',
    '    echo $cmd',
    'end',
    '',
    `function ${prefix}_at`,
    `    test (${prefix}_cmd) = "$argv[1]"`,
    'end',
    '',
    ...rules,
    '',
  ].join('\n');
}

// ── PowerShell ───────────────────────────────────────────────────────────────

function powershellScript(root: CompletionNode): string {
  const nodes = flatten(root);
  const name = root.path[0];
  const result = (text: string, type: 'ParameterName' | 'ParameterValue', tooltip: string): string =>
    `            [System.Management.Automation.CompletionResult]::new(${psq(text)}, ${psq(text)}, '${type}', ${psq(tooltip || text)})`;
  const walk: string[] = [];
  const values: string[] = [];
  const candidates: string[] = [];
  for (const node of nodes) {
    for (const sub of node.subcommands) {
      for (const spelling of [sub.path[sub.path.length - 1], ...sub.aliases]) {
        walk.push(`            ${psq(`${key(node)} ${spelling}`)} { $cmd = ${psq(key(sub))} }`);
      }
    }
    for (const option of valueOptions(node)) {
      for (const optionName of option.names) {
        walk.push(`            ${psq(`${key(node)} ${optionName}`)} { $pending = $word }`);
        if (option.choices.length === 0) continue;
        values.push(`        ${psq(`${key(node)} ${optionName}`)} {`);
        values.push(...option.choices.map((c) => result(c, 'ParameterValue', c)));
        values.push('        }');
      }
    }
    candidates.push(`        ${psq(key(node))} {`);
    for (const sub of node.subcommands) {
      for (const spelling of [sub.path[sub.path.length - 1], ...sub.aliases]) {
        candidates.push(result(spelling, 'ParameterValue', sub.description));
      }
    }
    candidates.push(...argChoices(node).map((c) => result(c, 'ParameterValue', c)));
    for (const option of node.options) {
      candidates.push(...option.names.map((n) => result(n, 'ParameterName', option.description)));
    }
    candidates.push('        }');
  }
  return [
    `# PowerShell completion for ${name}. Generated by \`${name} completion powershell\`; do not edit.`,
    `Register-ArgumentCompleter -Native -CommandName ${psq(name)} -ScriptBlock {`,
    '    param($wordToComplete, $commandAst, $cursorPosition)',
    '',
    '    # The words before the one being completed.',
    '    $words = @($commandAst.CommandElements |',
    '        Select-Object -Skip 1 |',
    '        Where-Object { $_.Extent.EndOffset -lt $cursorPosition } |',
    '        ForEach-Object { $_.ToString() })',
    '',
    '    # Find the (sub)command the cursor is in, skipping the values of options.',
    `    $cmd = ${psq(name)}`,
    `    $pending = ''`,
    '    foreach ($word in $words) {',
    `        if ($pending) { $pending = ''; continue }`,
    '        switch -CaseSensitive ("$cmd $word") {',
    ...walk,
    '            default { }',
    '        }',
    '    }',
    '',
    '    # The value of an option: its fixed choices, or nothing (PowerShell then offers file names).',
    '    $results = if ($pending) {',
    '        switch -CaseSensitive ("$cmd $pending") {',
    ...values.map((l) => `    ${l}`),
    '            default { }',
    '        }',
    '    } else {',
    '        switch -CaseSensitive ($cmd) {',
    ...candidates.map((l) => `    ${l}`),
    '            default { }',
    '        }',
    '    }',
    '    $results | Where-Object { $_.CompletionText.StartsWith($wordToComplete, [System.StringComparison]::Ordinal) }',
    '}',
    '',
  ].join('\n');
}

// ── Command ──────────────────────────────────────────────────────────────────

const GENERATORS: Record<CompletionShell, (root: CompletionNode) => string> = {
  bash: bashScript,
  zsh: zshScript,
  fish: fishScript,
  powershell: powershellScript,
};

export function isCompletionShell(value: string): value is CompletionShell {
  return (COMPLETION_SHELLS as readonly string[]).includes(value);
}

/** The completion script for `shell`, generated from `program`'s command tree. */
export function generateCompletion(program: Command, shell: CompletionShell): string {
  return GENERATORS[shell](buildCompletionTree(program));
}

export function completionHelpText(): string {
  const width = Math.max(...COMPLETION_SHELLS.map((s) => s.length));
  return [
    '',
    'Add the line for your shell to its profile, then open a new shell:',
    ...COMPLETION_SHELLS.map(
      (shell) => `  ${shell.padEnd(width)}  ${PROFILE_LINES[shell].line}   # in ${PROFILE_LINES[shell].file}`,
    ),
    '',
    'The script is static: it completes commands, flags and fixed values, and never runs promptci on tab.',
    'A new shell picks up the commands and flags of an upgraded promptci.',
  ].join('\n');
}

/** Register `completion <shell>` on `program`; the script is built from `program` when it runs. */
export function registerCompletionCommand(program: Command): void {
  program
    .command('completion')
    .description('Print a tab-completion script for your shell (writes no files, makes no network calls)')
    // .choices() makes Commander reject an unknown shell with exit 1 and the
    // list of supported ones, and lets the script complete the shell names.
    .addArgument(new Argument('<shell>', 'shell to generate the script for').choices(COMPLETION_SHELLS))
    .addHelpText('after', completionHelpText())
    .action((shell: CompletionShell) => {
      process.stdout.write(generateCompletion(program, shell));
    });
}
