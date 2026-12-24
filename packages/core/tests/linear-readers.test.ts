/**
 * The readers of `linear-readers.ts` each replace one pattern that took time growing with the
 * square of its input on a line built for it (CodeQL: polynomial regular expression). Each must
 * answer such a line well inside a budget, and give what the pattern gave on ordinary lines.
 */

import { describe, expect, it } from 'vitest';
import {
  cdTarget,
  claudeCommandDir,
  codeSpans,
  dashItem,
  frontmatterKeyLine,
  frontmatterListItem,
  frontmatterScalar,
  hasCodeSpanWithSpace,
  isBraceAlternation,
  isContinueRulePath,
  isCursorMdRulePath,
  keyLine,
  layoutConnectorEntry,
  namesPoetryBuildBackend,
  proseRunCommands,
  reasonText,
  usesEntryValue,
  withoutCodeSpans,
  withoutEdgeDashes,
  withoutHashComment,
  withoutTrailing,
  workflowEventName,
} from '../src/linear-readers.js';

/** Characters of the repeated part of a hostile line. The patterns took about 5 seconds at this size. */
const SIZE = 120_000;
/** Linear code answers in a few milliseconds. */
const BUDGET_MS = 1000;
/** Long enough for the old patterns to finish, so a slow reader fails on its time and not on the runner's. */
const TEST_TIMEOUT_MS = 120_000;

const BT = '\u0060';
/** A line separator: white space that `.` does not match, so `(.*)$` cannot end on it. */
const LS = '\u2028';
const TABS = '\t'.repeat(SIZE);
/** Three times the size, for the patterns that took under a second at `SIZE`. */
const BIG = 3 * SIZE;

/** A line built against one pattern: what it is, the reader on it, and the answer. */
type Shape = [name: string, read: () => unknown, expected: unknown];

/** Each shape is its own test, so a slow reader is named and the others still run. */
function hostile(shapes: Shape[]): void {
  it.each(shapes)(
    'in one pass: %s',
    (_name, read, expected) => {
      const started = performance.now();
      const result = read();
      const took = performance.now() - started;
      expect(result).toEqual(expected);
      expect(took).toBeLessThan(BUDGET_MS);
    },
    TEST_TIMEOUT_MS,
  );
}

describe('withoutTrailing', () => {
  it('drops the run of marks at the end and nothing else', () => {
    expect(withoutTrailing('src/api//', '/')).toBe('src/api');
    expect(withoutTrailing('src//api', '/')).toBe('src//api');
    expect(withoutTrailing('///', '/')).toBe('');
    expect(withoutTrailing('', '/')).toBe('');
    expect(withoutTrailing('node18', '0123456789')).toBe('node');
    expect(withoutTrailing('docs/a.md).,', '.,;:)')).toBe('docs/a.md');
    expect(withoutTrailing('a-b]^\\', '\\]^-')).toBe('a-b');
    expect(withoutTrailing('test!?. ', '.!?')).toBe('test!?. ');
  });

  hostile(
    ['/', '0123456789', './', '.,;:)', '.!?'].flatMap((marks): Shape[] => {
      const run = marks[0]!.repeat(SIZE);
      return [
        [`a run of one of "${marks}" that is not at the end`, () => withoutTrailing(`${run}a`, marks), `${run}a`],
        [`a run of one of "${marks}" at the end`, () => withoutTrailing(`a${run}`, marks), 'a'],
      ];
    }),
  );
});

describe('withoutEdgeDashes', () => {
  it('drops the dashes at both ends', () => {
    expect(withoutEdgeDashes('--a-b--')).toBe('a-b');
    expect(withoutEdgeDashes('a')).toBe('a');
    expect(withoutEdgeDashes('---')).toBe('');
    expect(withoutEdgeDashes('')).toBe('');
  });

  hostile([['a run of dashes inside the text', () => withoutEdgeDashes(`a${'-'.repeat(SIZE)}b`), `a${'-'.repeat(SIZE)}b`]]);
});

describe('withoutHashComment', () => {
  it('cuts from the first # that the rest of the line follows', () => {
    expect(withoutHashComment('a # b # c', 'nothing')).toBe('a ');
    expect(withoutHashComment('a # b # c', 'any space')).toBe('a');
    expect(withoutHashComment('a # b # c', 'space')).toBe('a');
    expect(withoutHashComment('a # b # c', 'blank')).toBe('a');
    expect(withoutHashComment('a#b', 'any space')).toBe('a');
    expect(withoutHashComment('a#b #c', 'space')).toBe('a#b');
    expect(withoutHashComment('a#b', 'blank')).toBe('a#b');
    expect(withoutHashComment('#b', 'space')).toBe('#b');
    expect(withoutHashComment('a\u00a0#b', 'space')).toBe('a');
    expect(withoutHashComment('a\u00a0#b', 'blank')).toBe('a\u00a0#b');
    expect(withoutHashComment('no comment', 'nothing')).toBe('no comment');
  });

  it('does not cut at a # that a line break follows', () => {
    expect(withoutHashComment(`a #b${LS}c #d`, 'nothing')).toBe(`a #b${LS}c `);
    expect(withoutHashComment(`a #b${LS}c`, 'any space')).toBe(`a #b${LS}c`);
    expect(withoutHashComment(`a${LS}#b`, 'space')).toBe('a');
    expect(withoutHashComment(`a #b\r`, 'blank')).toBe('a #b\r');
  });

  const hashes = `${'#'.repeat(SIZE)}${LS}x`;
  const spaced = `${'\t#'.repeat(SIZE / 2)}${LS}x`;
  hostile([
    ['many # before a line break', () => withoutHashComment(hashes, 'nothing'), hashes],
    ...(['any space', 'space', 'blank'] as const).flatMap((before): Shape[] => [
      [`white space with no # (${before})`, () => withoutHashComment(`${TABS}x`, before), `${TABS}x`],
      [`many spaced # before a line break (${before})`, () => withoutHashComment(spaced, before), spaced],
    ]),
  ]);
});

describe('key and value lines', () => {
  it('keyLine reads a YAML key line', () => {
    expect(keyLine('  - uses: actions/checkout@v4')).toEqual({ indent: '  ', dash: '- ', key: 'uses', value: 'actions/checkout@v4' });
    expect(keyLine('steps:')).toEqual({ indent: '', dash: undefined, key: 'steps', value: undefined });
    expect(keyLine('run:   ')).toEqual({ indent: '', dash: undefined, key: 'run', value: '' });
    expect(keyLine('run:echo')).toBeUndefined();
    expect(keyLine('- name : x')).toEqual({ indent: '', dash: '- ', key: 'name', value: 'x' });
    expect(keyLine('-: x')).toEqual({ indent: '', dash: undefined, key: '-', value: 'x' });
    expect(keyLine('# comment')).toBeUndefined();
    expect(keyLine(`a: b${LS}`)).toBeUndefined();
  });

  it('usesEntryValue, dashItem and cdTarget read what follows the space', () => {
    expect(usesEntryValue(' uses : actions/checkout@v4 ')).toBe('actions/checkout@v4 ');
    expect(usesEntryValue('uses:')).toBe('');
    expect(usesEntryValue('with: x')).toBeUndefined();
    expect(dashItem('  - item # note')).toBe('item # note');
    expect(dashItem('-item')).toBeUndefined();
    expect(dashItem('- ')).toBe('');
    expect(cdTarget('cd apps/web')).toBe('apps/web');
    expect(cdTarget('cd')).toBeUndefined();
    expect(cdTarget('cd ')).toBeUndefined();
    expect(cdTarget('cd  ')).toBe(' ');
    expect(cdTarget('cdx y')).toBeUndefined();
    expect(cdTarget('pushd a')).toBeUndefined();
    expect(cdTarget('pushd a', true)).toBe('a');
    expect(cdTarget('cd a', true)).toBe('a');
  });

  it('the frontmatter readers take blanks only as space', () => {
    expect(frontmatterKeyLine('  globs :  a, b ')).toEqual({ key: 'globs', value: 'a, b ' });
    expect(frontmatterKeyLine('globs:')).toEqual({ key: 'globs', value: '' });
    expect(frontmatterKeyLine('a-b: c')).toBeUndefined();
    expect(frontmatterKeyLine(`a: b\r`)).toBeUndefined();
    expect(frontmatterListItem('  -  item')).toBe('item');
    expect(frontmatterListItem('-')).toBe('');
    expect(frontmatterListItem('item')).toBeUndefined();
    expect(frontmatterScalar('name: x\ntrigger :  glob # why\ninclusion: always', 'trigger')).toBe('glob # why');
    expect(frontmatterScalar('name: x\r\ninclusion: fileMatch\r\n', 'inclusion')).toBe('fileMatch');
    expect(frontmatterScalar(' trigger: x', 'trigger')).toBeUndefined();
    expect(frontmatterScalar('trigger:', 'trigger')).toBe('');
  });

  const tail = `${TABS}${LS}x${LS}`;
  hostile([
    ['keyLine, white space then a line break', () => keyLine(`a:${tail}`), undefined],
    ['keyLine, the same after "-:"', () => keyLine(`-:${tail}`), undefined],
    ['usesEntryValue', () => usesEntryValue(`uses:${tail}`), undefined],
    ['dashItem', () => dashItem(`-${tail}`), undefined],
    ['cdTarget', () => cdTarget(`cd${tail}`), undefined],
    ['cdTarget with pushd', () => cdTarget(`pushd${tail}`, true), undefined],
    ['frontmatterKeyLine', () => frontmatterKeyLine(`A:${TABS}${LS}`), undefined],
    ['frontmatterListItem', () => frontmatterListItem(`-${TABS}${LS}`), undefined],
    // This pattern was never slow (with the `m` flag its `$` cannot fail); CodeQL flagged it all the same.
    ['frontmatterScalar', () => frontmatterScalar(`trigger:${TABS}${LS}`, 'trigger'), ''],
  ]);
});

describe('workflowEventName', () => {
  it('reads the event a line of `on:` names', () => {
    expect(workflowEventName('  push:')).toBe('push');
    expect(workflowEventName("  - 'pull_request'")).toBe('pull_request');
    expect(workflowEventName('  - "workflow-dispatch":')).toBe('workflow-dispatch');
    expect(workflowEventName('  - !')).toBe('-');
    expect(workflowEventName('--x')).toBe('-x');
    expect(workflowEventName('  # note')).toBeUndefined();
    expect(workflowEventName('')).toBeUndefined();
  });

  hostile([
    ['white space and no name', () => workflowEventName(`${TABS}!`), undefined],
    ['white space on both sides of a dash', () => workflowEventName(`${TABS}-${TABS}!`), '-'],
  ]);
});

describe('code spans', () => {
  it('codeSpans gives each span, its place and its backticks', () => {
    expect(codeSpans(`run ${BT}pnpm test${BT} then ${BT}${BT}a ${BT} b${BT}${BT}.`)).toEqual([
      { index: 4, ticks: 1, text: 'pnpm test' },
      { index: 22, ticks: 1, text: 'a ' },
    ]);
    // A span opens with as many of a run's last backticks as close it.
    expect(codeSpans(`${BT}${BT}${BT}a${BT}`)).toEqual([{ index: 2, ticks: 1, text: 'a' }]);
    expect(codeSpans(`${BT}a${BT}${BT}${BT}b${BT}`)).toEqual([
      { index: 0, ticks: 1, text: 'a' },
      { index: 4, ticks: 1, text: 'b' },
    ]);
    expect(codeSpans(`${BT}${BT}`)).toEqual([]);
    expect(codeSpans(`${BT}a`)).toEqual([]);
    expect(codeSpans('')).toEqual([]);
  });

  it('withoutCodeSpans replaces each span, an empty one too', () => {
    expect(withoutCodeSpans(`see ${BT}a.md${BT} and ${BT}${BT}b ${BT} c${BT}${BT}!`, ' ')).toBe('see   and  !');
    expect(withoutCodeSpans(`${BT}${BT}a`, '')).toBe('a');
    // Three backticks that two close: the span opens with all three and ends after the two.
    expect(withoutCodeSpans(`${BT}${BT}${BT}a${BT}${BT}b`, '')).toBe('b');
    // Three that one closes: the first two are an empty span, and the third opens the next.
    expect(withoutCodeSpans(`${BT}${BT}${BT}a${BT}b`, '')).toBe('b');
    // Five that nothing closes: four are an empty span (two open, two close), and one is left.
    expect(withoutCodeSpans(`${BT}${BT}${BT}${BT}${BT}a`, ' ')).toBe(` ${BT}a`);
    expect(withoutCodeSpans(`${BT}a\nb${BT}c`, '')).toBe('c');
    expect(withoutCodeSpans(`${BT}a`, '')).toBe(`${BT}a`);
    expect(withoutCodeSpans('plain', ' ')).toBe('plain');
  });

  it('hasCodeSpanWithSpace is true for white space between two neighbouring backticks', () => {
    expect(hasCodeSpanWithSpace(`${BT}pnpm test${BT}`)).toBe(true);
    expect(hasCodeSpanWithSpace(`${BT}src/a.ts${BT} and ${BT}b${BT}`)).toBe(true);
    expect(hasCodeSpanWithSpace(`${BT}src/a.ts${BT}`)).toBe(false);
    expect(hasCodeSpanWithSpace(`a b ${BT}c`)).toBe(false);
  });

  const ticks = BT.repeat(SIZE);
  hostile([
    ['codeSpans, a run of backticks that nothing closes', () => codeSpans(`${ticks}a`), []],
    ['codeSpans, many spans', () => codeSpans(`${BT}a`.repeat(SIZE / 2)).length, SIZE / 4],
    ['withoutCodeSpans, a run of backticks that nothing closes', () => withoutCodeSpans(`${ticks}a`, ''), 'a'],
    ['withoutCodeSpans, runs that get shorter', () => withoutCodeSpans(Array.from({ length: 480 }, (_, i) => `${BT.repeat(480 - i)}a`).join(''), '').length, 242],
    ['hasCodeSpanWithSpace, white space that no backtick closes', () => hasCodeSpanWithSpace(`${BT}${TABS}`), false],
    ['hasCodeSpanWithSpace, many spans', () => hasCodeSpanWithSpace(`${BT}a`.repeat(SIZE / 2)), false],
  ]);
});

describe('isBraceAlternation', () => {
  it('is true for a comma between braces with no path separator', () => {
    expect(isBraceAlternation('translations/{de,en,ru}.json')).toBe(true);
    expect(isBraceAlternation('{a/b,c}')).toBe(false);
    expect(isBraceAlternation('{a}{b},')).toBe(false);
    expect(isBraceAlternation('{{a,b}')).toBe(true);
    expect(isBraceAlternation('{a,b')).toBe(false);
    expect(isBraceAlternation('{,}')).toBe(true);
  });

  hostile([['many commas and no closing brace', () => isBraceAlternation(`{{,${','.repeat(SIZE)}`), false]]);
});

describe('layoutConnectorEntry', () => {
  it('gives what follows the connector of a tree line', () => {
    expect(layoutConnectorEntry('├── src/')).toBe('src/');
    expect(layoutConnectorEntry('│   └── index.ts')).toBe('index.ts');
    expect(layoutConnectorEntry('|-- docs')).toBe('docs');
    expect(layoutConnectorEntry('| +-- a b')).toBe('a b');
    expect(layoutConnectorEntry(`${BT}-- x`)).toBe('x');
    expect(layoutConnectorEntry('└──')).toBe('─');
    expect(layoutConnectorEntry('└─')).toBeUndefined();
    expect(layoutConnectorEntry('src/')).toBeUndefined();
    expect(layoutConnectorEntry('│ src/')).toBeUndefined();
    expect(layoutConnectorEntry('| src')).toBeUndefined();
  });

  hostile([
    ['white space after a corner, then a line break', () => layoutConnectorEntry(`└${TABS}x${LS}y`), undefined],
    ['white space after dashes, then a line break', () => layoutConnectorEntry(`+-${TABS}x${LS}y`), undefined],
    ['many bars and no connector', () => layoutConnectorEntry(`${'| '.repeat(SIZE / 2)}x`), undefined],
  ]);
});

describe('rule paths', () => {
  it('isCursorMdRulePath is a .md file under a .cursor/rules directory', () => {
    expect(isCursorMdRulePath('.cursor/rules/a.md')).toBe(true);
    expect(isCursorMdRulePath('pkg/.cursor/rules/deep/b.MD')).toBe(true);
    expect(isCursorMdRulePath('.cursor/rules/a.mdc')).toBe(false);
    expect(isCursorMdRulePath('.cursor/rules/.md')).toBe(false);
    expect(isCursorMdRulePath('.cursor/rules//a.md')).toBe(false);
    expect(isCursorMdRulePath('/.cursor/rules/a.md')).toBe(false);
    expect(isCursorMdRulePath('x.cursor/rules/a.md')).toBe(false);
    expect(isCursorMdRulePath('.cursor/rules')).toBe(false);
  });

  it('isContinueRulePath is a .md or .mdc file under a .continue/rules directory', () => {
    expect(isContinueRulePath('.continue/rules/a.md')).toBe(true);
    expect(isContinueRulePath('pkg/.Continue/Rules/deep/b.MDC')).toBe(true);
    expect(isContinueRulePath('//.continue/rules/a.md')).toBe(true);
    expect(isContinueRulePath('.continue/rules/a.txt')).toBe(false);
    expect(isContinueRulePath('.continue/rules/.md')).toBe(false);
    expect(isContinueRulePath('.continue/rules//a.md')).toBe(false);
    expect(isContinueRulePath('x.continue/rules/a.md')).toBe(false);
  });

  hostile([
    ['isCursorMdRulePath, a path that repeats the directory', () => isCursorMdRulePath(`${'.cursor/rules/'.repeat(BIG / 14)}x`), false],
    ['isContinueRulePath, a path that repeats the directory', () => isContinueRulePath(`${'.continue/rules/'.repeat(BIG / 16)}x`), false],
  ]);
});

describe('namesPoetryBuildBackend', () => {
  it('is true when the quoted build-backend names poetry', () => {
    expect(namesPoetryBuildBackend('build-backend = "poetry.core.masonry.api"')).toBe(true);
    expect(namesPoetryBuildBackend("Build-Backend='x.Poetry'")).toBe(true);
    expect(namesPoetryBuildBackend('build-backend = "hatchling.build"\n# "poetry"')).toBe(false);
    expect(namesPoetryBuildBackend('build-backend = "poetry')).toBe(false);
    expect(namesPoetryBuildBackend('build-backend = "a" "poetry"')).toBe(false);
  });

  hostile([
    ['the name many times and no closing quote', () => namesPoetryBuildBackend(`build-backend="${'poetry'.repeat(BIG / 6)}`), false],
    ['many values that do not name it', () => namesPoetryBuildBackend('build-backend="x" '.repeat(SIZE / 18)), false],
  ]);
});

describe('proseRunCommands', () => {
  it('reads the commands a sentence tells the reader to run', () => {
    expect(proseRunCommands('Always run pnpm test before a commit. Then Run npm run build, and stop.')).toEqual([
      { tool: 'pnpm', args: 'test before a commit' },
      { tool: 'npm', args: 'run build' },
    ]);
    expect(proseRunCommands('run node scripts/a.mjs')).toEqual([{ tool: 'node', args: 'scripts/a.mjs' }]);
    expect(proseRunCommands('run ts-node x.ts! now')).toEqual([{ tool: 'ts-node', args: 'x.ts' }]);
    expect(proseRunCommands('run pnpm  , x')).toEqual([{ tool: 'pnpm', args: ', x' }]);
    expect(proseRunCommands(`run pnpm  ,${LS}`)).toEqual([{ tool: 'pnpm', args: ' ' }]);
    expect(proseRunCommands('run pnpm')).toEqual([]);
    expect(proseRunCommands('rerun pnpm test')).toEqual([]);
    expect(proseRunCommands(`run pnpm test${LS}more`)).toEqual([]);
  });

  hostile([
    ['white space, then a line break', () => proseRunCommands(`run pnpm${TABS}x${LS}`), []],
    ['many commands before a line break', () => proseRunCommands(`${'run npm x '.repeat(SIZE / 10)}${LS}`), []],
    ['many commands', () => proseRunCommands('run npm x. '.repeat(SIZE / 11)).length, Math.floor(SIZE / 11)],
  ]);
});

describe('reasonText', () => {
  it('gives the text after reason: up to the end of its line', () => {
    expect(reasonText('promptci-ignore x reason: a false positive\nmore')).toBe('a false positive');
    expect(reasonText('Reason:\r\n  spans lines\r\n')).toBe('spans lines');
    expect(reasonText('reason: one\rtwo\n')).toBeUndefined();
    expect(reasonText('reason:')).toBeUndefined();
    expect(reasonText('reason:  ')).toBe(' ');
    expect(reasonText(`reason: \n  x${LS}y`)).toBe(' ');
    expect(reasonText(`reason: a${LS} reason: b`)).toBe('b');
    expect(reasonText('no such word')).toBeUndefined();
  });

  hostile([
    ['white space, then a line break', () => reasonText(`reason:${TABS}x${LS}y`), undefined],
    ['many reasons before a line break', () => reasonText(`${'reason:x '.repeat(BIG / 9)}${LS}`), undefined],
  ]);
});

describe('claudeCommandDir', () => {
  it('gives the directory that holds .claude/commands', () => {
    expect(claudeCommandDir('.claude/commands/review.md')).toBe('');
    expect(claudeCommandDir('pkg/a/.claude/commands/deep/review.md')).toBe('pkg/a');
    expect(claudeCommandDir('/.claude/commands/review.md')).toBe('');
    expect(claudeCommandDir('a/.claude/commands/.claude/commands/x.md')).toBe('a/.claude/commands');
    expect(claudeCommandDir('a/.claude/commands/.claude/commands/.md')).toBe('a');
    expect(claudeCommandDir('.claude/commands/.md')).toBeUndefined();
    expect(claudeCommandDir('x.claude/commands/a.md')).toBeUndefined();
    expect(claudeCommandDir('.claude/commands/a.txt')).toBeUndefined();
  });

  // Five times the size: this pattern was the fastest of them.
  hostile([['a path that repeats the directory', () => claudeCommandDir('.claude/commands/'.repeat((5 * SIZE) / 17)), undefined]]);
});
