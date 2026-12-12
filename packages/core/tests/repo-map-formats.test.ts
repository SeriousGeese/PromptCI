/**
 * #438: the small readers behind the repository map. Each lists what a file
 * declares and says when the list may not be the whole truth; malformed input
 * is `null` or "not complete", never a crash and never "nothing there".
 */

import { describe, expect, it } from 'vitest';
import {
  joinRepoDir,
  parseGoWork,
  parseGradleSettings,
  parseJustfile,
  parseMavenModules,
  parseTomlSubset,
  tomlStrings,
  tomlTable,
  workflowWorkingDirectories,
} from '../src/repo-map-formats.js';

describe('parseTomlSubset', () => {
  it('reads tables, dotted keys, strings, arrays and inline tables', () => {
    const toml = parseTomlSubset([
      '# a comment',
      'title = "top" # trailing',
      '[workspace]',
      'members = [',
      '  "crates/*", # one',
      "  'tools/xtask',",
      ']',
      'resolver = "2"',
      '[tool.poetry.dependencies]',
      'python = "^3.12"',
      'lib = { path = "../lib", develop = true }',
      '[project]',
      'scripts.cli = "pkg.cli:main"',
      '"quoted key" = 1',
    ].join('\n'))!;
    expect(toml.get('title')).toBe('top');
    expect(tomlStrings(tomlTable(toml, 'workspace')!.get('members'))).toEqual(['crates/*', 'tools/xtask']);
    const lib = tomlTable(toml, 'tool', 'poetry', 'dependencies', 'lib')!;
    expect(lib.get('path')).toBe('../lib');
    expect(lib.get('develop')).toEqual({ scalar: 'true' });
    expect([...tomlTable(toml, 'project', 'scripts')!.keys()]).toEqual(['cli']);
    expect(tomlTable(toml, 'project')!.get('quoted key')).toEqual({ scalar: '1' });
  });

  it('reads escapes, multi-line strings, CRLF line ends and a byte order mark', () => {
    const toml = parseTomlSubset('\uFEFFa = "x\\ty\\u00e9"\r\nb = """\r\nline one\r\nline \\\r\n   two"""\r\nc = \'\'\'\nraw \\n\'\'\'\r\n')!;
    expect(toml.get('a')).toBe('x\ty\u00e9');
    expect(toml.get('b')).toBe('line one\r\nline two');
    expect(toml.get('c')).toBe('raw \\n');
  });

  it('appends to an array of tables and puts later keys in its last table', () => {
    const toml = parseTomlSubset('[[bin]]\nname = "a"\n[[bin]]\nname = "b"\n[bin.opts]\nfast = true\n')!;
    const bins = toml.get('bin') as Array<Map<string, unknown>>;
    expect(bins.map((b) => b.get('name'))).toEqual(['a', 'b']);
    expect(bins[1]!.has('opts')).toBe(true);
    expect(bins[0]!.has('opts')).toBe(false);
  });

  it('treats a key named after an Object.prototype property as a key like any other', () => {
    const toml = parseTomlSubset('[alias]\n__proto__ = "build"\nconstructor = "check"\ntoString = "test"\n')!;
    expect([...tomlTable(toml, 'alias')!.keys()]).toEqual(['__proto__', 'constructor', 'toString']);
    expect(tomlTable(toml, 'hasOwnProperty')).toBeUndefined();
  });

  it.each([
    ['an unterminated string', 'a = "x'],
    ['an unterminated array', 'a = ["x",'],
    ['an unterminated inline table', 'a = { b = "c"'],
    ['an unterminated multi-line string', 'a = """x'],
    ['a key with no value', 'a ='],
    ['a line that is not a key', 'just words here'],
    ['a key assigned twice', 'a = "1"\na = "2"'],
    ['text after a value', 'a = "1" b = "2"'],
    ['an unclosed table header', '[workspace\nmembers = []'],
    ['a table under a string', 'a = "x"\n[a.b]\nc = "d"'],
    ['an unknown escape', 'a = "\\q"'],
    ['a bad unicode escape', 'a = "\\u12"'],
  ])('is null for %s', (_what, text) => {
    expect(parseTomlSubset(text)).toBeNull();
  });

  it('stops at its nesting bound instead of overflowing the stack', () => {
    expect(parseTomlSubset(`a = ${'['.repeat(10_000)}`)).toBeNull();
    expect(parseTomlSubset(`a = ${'['.repeat(20)}${']'.repeat(20)}`)).not.toBeNull();
  });

  it('tells "not a list of strings" from "an empty list"', () => {
    const toml = parseTomlSubset('a = []\nb = "x"\nc = ["x", 1]\n')!;
    expect(tomlStrings(toml.get('a'))).toEqual([]);
    expect(tomlStrings(toml.get('b'))).toBeUndefined();
    expect(tomlStrings(toml.get('c'))).toBeUndefined();
    expect(tomlStrings(toml.get('missing'))).toBeUndefined();
  });
});

describe('parseJustfile', () => {
  it('lists recipes and aliases, and skips bodies, settings, assignments and attributes', () => {
    const just = parseJustfile([
      'set shell := ["bash", "-c"]',
      'version := "1.0"',
      'export RUST_LOG := "debug"',
      'alias b := build',
      '',
      '# build it',
      'build target="x86:linux" *args: deps',
      '    cargo build {{args}}',
      '    echo "done: ok"',
      '[private]',
      '@deps:',
      '\techo deps',
      'test-all: build',
      '_helper arg:',
    ].join('\n'));
    expect(just).toEqual({ names: ['_helper', 'b', 'build', 'deps', 'test-all'], complete: true });
  });

  it('is not complete when recipes can come from a file it does not follow', () => {
    expect(parseJustfile("import 'ci.just'\nbuild:\n  x\n")).toEqual({ names: ['build'], complete: false });
    expect(parseJustfile('mod? tools\nlint:\n  x\n').complete).toBe(false);
  });

  it('is not complete when a multi-line string opens at the top level', () => {
    const just = parseJustfile('help := """\nfake: recipe\n"""\nreal:\n  x\n');
    expect(just.complete).toBe(false);
    expect(just.names).toContain('real');
  });

  it('reads nothing from text that is not a justfile', () => {
    expect(parseJustfile('\u0000\u0001 not a justfile\n===\n')).toEqual({ names: [], complete: true });
    expect(parseJustfile('')).toEqual({ names: [], complete: true });
  });
});

describe('parseGoWork', () => {
  it('reads single and grouped use directives, comments and quotes dropped', () => {
    expect(parseGoWork('go 1.22\n\nuse ./cli // the tool\nuse (\n\t./lib\n\t"./quoted dir"\n)\nreplace example.com/x => ./x\n')).toEqual([
      './cli', './lib', './quoted dir',
    ]);
    expect(parseGoWork('go 1.22\nreplace (\n\ta => ./a\n)\n')).toEqual([]);
  });

  it('is null when a use block is never closed', () => {
    expect(parseGoWork('use (\n\t./lib\n')).toBeNull();
  });
});

describe('parseGradleSettings', () => {
  it('reads Groovy and Kotlin includes as directories, over several lines', () => {
    const groovy = parseGradleSettings("rootProject.name = 'demo'\ninclude ':app', ':lib:core'\ninclude 'tools' // trailing\nincludeFlat 'shared'\n");
    expect(groovy).toEqual({ names: ['../shared', 'app', 'lib/core', 'tools'], complete: true });
    const kotlin = parseGradleSettings('include(\n    ":app",\n    ":lib:core",\n)\n/* include(":gone") */\nincludeBuild("build-logic")\n');
    expect(kotlin).toEqual({ names: ['app', 'lib/core'], complete: true });
  });

  it('does not read a URL inside a string as a comment', () => {
    expect(parseGradleSettings('maven { url = uri("https://repo.example/x") }\ninclude(":app")\n').names).toEqual(['app']);
  });

  it('is not complete when an include is computed or a project is moved', () => {
    expect(parseGradleSettings('include(":app")\ninclude(name)\n')).toEqual({ names: ['app'], complete: false });
    expect(parseGradleSettings('include ":app", ":${prefix}-lib"\n')).toEqual({ names: ['app'], complete: false });
    expect(parseGradleSettings("include ':app'\nproject(':app').projectDir = file('apps/main')\n").complete).toBe(false);
    expect(parseGradleSettings('include ":app",\n').complete).toBe(false);
  });

  it('reads nothing from a settings file with no includes', () => {
    expect(parseGradleSettings('rootProject.name = "solo"\n')).toEqual({ names: [], complete: true });
    expect(parseGradleSettings('"unterminated\n/* never closed')).toEqual({ names: [], complete: true });
  });
});

describe('parseMavenModules', () => {
  it('reads modules, profiles included, and a module that names a pom file', () => {
    const pom = [
      '<project xmlns="http://maven.apache.org/POM/4.0.0">',
      '  <modules>',
      '    <module>core</module>',
      '    <module> web/app </module>',
      '    <!-- <module>retired</module> -->',
      '    <module>tools/pom-ci.xml</module>',
      '  </modules>',
      '  <profiles><profile><modules><module>it</module></modules></profile></profiles>',
      '</project>',
    ].join('\n');
    expect(parseMavenModules(pom)).toEqual({ names: ['core', 'it', 'tools', 'web/app'], complete: true });
  });

  it('is not complete for a module written with a property', () => {
    expect(parseMavenModules('<project><modules><module>${extra.module}</module><module>a</module></modules></project>')).toEqual({
      names: ['a'],
      complete: false,
    });
  });

  it('is null for text that is not a pom, and survives an unclosed comment', () => {
    expect(parseMavenModules('{ "not": "xml" }')).toBeNull();
    expect(parseMavenModules('<project><modules><module>a</module><!-- <module>b</module>')).toEqual({ names: ['a'], complete: true });
    expect(parseMavenModules('<!--'.repeat(50_000))).toBeNull();
  });
});

describe('joinRepoDir', () => {
  it('resolves inside the repository and refuses anything it cannot know', () => {
    expect(joinRepoDir('.', './a/b/../c/')).toBe('a/c');
    expect(joinRepoDir('pkg', '..')).toBe('.');
    expect(joinRepoDir('pkg', '../..')).toBeNull();
    expect(joinRepoDir('.', '/abs')).toBeNull();
    expect(joinRepoDir('.', '~/x')).toBeNull();
    expect(joinRepoDir('.', 'C:\\x')).toBeNull();
    expect(joinRepoDir('.', '${{ matrix.dir }}')).toBeNull();
    expect(joinRepoDir('deep/dir', '${{ github.workspace }}/web')).toBe('web');
    expect(joinRepoDir(null, 'web')).toBeNull();
  });
});

describe('workflowWorkingDirectories', () => {
  const workflow = [
    'on: [pull_request]',           // 1
    'defaults:',                    // 2
    '  run:',                       // 3
    '    working-directory: top',   // 4
    'jobs:',                        // 5
    '  a:',                         // 6
    '    steps:',                   // 7
    '      - run: pnpm one',        // 8
    '      - name: own',            // 9
    '        working-directory: ./step/dir', // 10
    '        run: pnpm two',        // 11
    '  b:',                         // 12
    '    defaults:',                // 13
    '      run:',                   // 14
    '        working-directory: job', // 15
    '    steps:',                   // 16
    '    - uses: some/action@v1',   // 17
    '      with:',                  // 18
    '        working-directory: not-the-step', // 19
    '    - run: pnpm three',        // 20
    '  "c":',                       // 21
    '    defaults:',                // 22
    '      run:',                   // 23
    '        working-directory: ${{ matrix.dir }}', // 24
    '    steps:',                   // 25
    '      - run: pnpm four',       // 26
  ].join('\n');

  it('gives every run step its own, its job\'s or the workflow\'s directory', () => {
    const { runs } = workflowWorkingDirectories(workflow);
    expect(runs.get(8)).toBe('top');
    expect(runs.get(11)).toBe('step/dir');
    expect(runs.get(20)).toBe('job');
    // A directory only known at run time is unknown, never the root.
    expect(runs.get(26)).toBeNull();
    expect(runs.has(10)).toBe(false);
  });

  it('lists the jobs in file order with the directory their steps default to', () => {
    expect(workflowWorkingDirectories(workflow).jobs).toEqual([
      { id: 'a', line: 6, dir: 'top' },
      { id: 'b', line: 12, dir: 'job' },
      { id: 'c', line: 21, dir: null },
    ]);
    expect(workflowWorkingDirectories('on: push\njobs:\n  only:\n    steps:\n      - run: x\n')).toEqual({
      runs: new Map([[5, '.']]),
      jobs: [{ id: 'only', line: 3, dir: '.' }],
    });
  });

  it('reads nothing from text that is not a workflow, and CRLF like LF', () => {
    expect(workflowWorkingDirectories(': : :\n\t- [\n')).toEqual({ runs: new Map(), jobs: [] });
    expect(workflowWorkingDirectories(workflow.replace(/\n/g, '\r\n'))).toEqual(workflowWorkingDirectories(workflow));
  });
});
