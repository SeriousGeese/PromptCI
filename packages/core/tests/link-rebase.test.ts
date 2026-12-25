import { describe, it, expect } from 'vitest';
import { rebaseLinks } from '../src/link-rebase.js';

/** The lines as they read in `toDir` when they were written in `fromDir`. */
function rebase(lines: string[], fromDir = '', toDir = 'Docs', fromFile = 'AGENTS.md'): string[] {
  return rebaseLinks({ lines, fromDir, toDir, fromFile });
}

describe('rebaseLinks (#622)', () => {
  it('rewrites a relative link of a root file for the docs folder', () => {
    expect(
      rebase([
        'See [CONTRIBUTING.md](CONTRIBUTING.md) and [the guide](./docs/guide.md).',
        'Also [the parent](../other/x.md) and [a folder](src/).',
      ]),
    ).toEqual([
      'See [CONTRIBUTING.md](../CONTRIBUTING.md) and [the guide](../docs/guide.md).',
      'Also [the parent](../../other/x.md) and [a folder](../src/).',
    ]);
  });

  it('rewrites the links of a file in a subfolder', () => {
    expect(
      rebase(['[notes](./notes.md), [shared](../shared/layout.md), [root](../../CONTRIBUTING.md), [docs](../../Docs/api.md)'], 'packages/app', 'Docs'),
    ).toEqual(['[notes](../packages/app/notes.md), [shared](../packages/shared/layout.md), [root](../CONTRIBUTING.md), [docs](api.md)']);
    // Two folders down, as for a repository that has `docs/` and gets `docs/ai/`.
    expect(rebase(['[style](docs/style.md) and [x](x.md)'], '', 'docs/ai')).toEqual(['[style](../style.md) and [x](../../x.md)']);
  });

  it('rewrites images, link titles, angle brackets, queries and fragments', () => {
    expect(
      rebase([
        '![The layers](assets/layers.png)',
        '[![badge](img/b.svg)](docs/status.md)',
        '[titled](docs/a.md "A title") and [quoted](docs/b.md \'B\')',
        '[spaced](<docs/my file.md>) and [deep](docs/a.md#part-two) and [query](docs/a.md?plain=1#L3)',
        '[brackets](docs/a_(old).md)',
      ]),
    ).toEqual([
      '![The layers](../assets/layers.png)',
      '[![badge](../img/b.svg)](../docs/status.md)',
      '[titled](../docs/a.md "A title") and [quoted](../docs/b.md \'B\')',
      '[spaced](<../docs/my file.md>) and [deep](../docs/a.md#part-two) and [query](../docs/a.md?plain=1#L3)',
      '[brackets](../docs/a_(old).md)',
    ]);
  });

  it('rewrites reference definitions and the href and src of inline HTML', () => {
    expect(
      rebase([
        'See [the API notes][api].',
        '<img src="assets/layers.png" alt="layers"> <a href=\'docs/a.md\'>a</a>',
        '',
        '[api]: docs/api.md "API"',
        '   [wrapped]: <docs/my file.md>',
        '[^1]: docs/api.md is a footnote, not a link.',
      ]),
    ).toEqual([
      'See [the API notes][api].',
      '<img src="../assets/layers.png" alt="layers"> <a href=\'../docs/a.md\'>a</a>',
      '',
      '[api]: ../docs/api.md "API"',
      '   [wrapped]: <../docs/my file.md>',
      '[^1]: docs/api.md is a footnote, not a link.',
    ]);
  });

  it('rewrites href and src only inside an HTML tag', () => {
    const prose = [
      'Set href="docs/example.md" on the anchor, and the src=\'assets/a.png\' of the image.',
      'A comparison, a <b and c> d, then href="docs/a.md" in words.',
      'A closing tag </a href="docs/a.md"> and a comment <!-- src="assets/a.png" --> hold no attribute.',
      'A placeholder <name> href="docs/a.md" and a sum 1 <2 src="assets/a.png" open no tag.',
    ];
    expect(rebase(prose)).toEqual(prose);
    expect(
      rebase([
        '<a title="a > b" href="docs/a.md">a</a> and then href="docs/b.md" in words.',
        '<img alt=\'it\'s\' src="assets/a.png"/><video src="assets/b.mp4">',
        '<a-custom data-x=1 href="docs/c.md">',
      ]),
    ).toEqual([
      '<a title="a > b" href="../docs/a.md">a</a> and then href="docs/b.md" in words.',
      '<img alt=\'it\'s\' src="../assets/a.png"/><video src="../assets/b.mp4">',
      '<a-custom data-x=1 href="../docs/c.md">',
    ]);
  });

  it('follows an HTML tag over several lines, up to a blank line or a code fence', () => {
    expect(
      rebase([
        '<img',
        '  src="assets/layers.png"',
        '  alt="layers">',
        'After the tag, src="assets/a.png" is text.',
        'An open <a',
        '',
        'href="docs/a.md" after a blank line is text.',
        'An open <a',
        '```',
        'href="docs/a.md"',
        '```',
        'href="docs/b.md" after a fence is text.',
      ]),
    ).toEqual([
      '<img',
      '  src="../assets/layers.png"',
      '  alt="layers">',
      'After the tag, src="assets/a.png" is text.',
      'An open <a',
      '',
      'href="docs/a.md" after a blank line is text.',
      'An open <a',
      '```',
      'href="docs/a.md"',
      '```',
      'href="docs/b.md" after a fence is text.',
    ]);
  });

  it('leaves alone what is not a relative path', () => {
    const lines = [
      '[site](https://example.com/a.md) [mail](mailto:a@example.com) [proto](//example.com/a)',
      '[root](/docs/a.md) [home](~/notes.md) [drive](C:/docs/a.md) [empty]()',
      '[template](docs/<name>.md) [glob](docs/*.md) [variable](docs/${NAME}.md)',
      'Plain text with a path, docs/a.md, and brackets ] ( that open nothing.',
      'data-src="docs/a.md" is not an attribute that names a file here.',
    ];
    expect(rebase(lines)).toEqual(lines);
  });

  it('leaves code spans and code fences alone', () => {
    const lines = [
      'Write `[the guide](docs/guide.md)` and ``a `tick` [x](docs/x.md)``, then see [the guide](docs/guide.md).',
      '```markdown',
      'See [the guide](docs/guide.md).',
      '<img src="assets/a.png">',
      '```',
      'A lone ` tick is text: [the guide](docs/guide.md).',
    ];
    expect(rebase(lines)).toEqual([
      'Write `[the guide](docs/guide.md)` and ``a `tick` [x](docs/x.md)``, then see [the guide](../docs/guide.md).',
      '```markdown',
      'See [the guide](docs/guide.md).',
      '<img src="assets/a.png">',
      '```',
      'A lone ` tick is text: [the guide](../docs/guide.md).',
    ]);
  });

  it('points a link to a heading back at the file it came from, unless the heading moved too', () => {
    expect(
      rebase(
        ['# How we work', '', 'See [Commands](#commands) and [Review steps](#review-steps) and [the top](#how-we-work).', '', '#### Review steps ##', '', 'Two readers.'],
        'packages/app',
        'Docs',
        'CLAUDE.md',
      ),
    ).toEqual([
      '# How we work',
      '',
      'See [Commands](../packages/app/CLAUDE.md#commands) and [Review steps](#review-steps) and [the top](#how-we-work).',
      '',
      '#### Review steps ##',
      '',
      'Two readers.',
    ]);
  });

  it('keeps links as they are when the folder does not change, and when a folder is outside the repository', () => {
    expect(rebase(['[a](x.md) and [b](#setup)'], 'Docs', 'Docs', 'AGENTS.md')).toEqual(['[a](x.md) and [b](AGENTS.md#setup)']);
    const lines = ['[a](x.md)'];
    expect(rebase(lines, '', '../elsewhere')).toEqual(lines);
    expect(rebase(lines, '../elsewhere', 'Docs')).toEqual(lines);
  });

  it('rewrites a link that leaves the repository', () => {
    expect(rebase(['[sibling](../other-repo/README.md)'], '', 'Docs')).toEqual(['[sibling](../../other-repo/README.md)']);
    expect(rebase(['[sibling](../../other-repo/README.md)'], 'packages', 'Docs')).toEqual(['[sibling](../../other-repo/README.md)']);
  });

  it('reads a link of a subfolder file from the root when it names a file only there', () => {
    const files = new Set(['docs/testing.md', 'packages/app/notes.md', 'packages/app/docs/own.md', 'docs/own.md']);
    const lines = ['[tests](docs/testing.md) [notes](notes.md) [own](docs/own.md) [gone](docs/gone.md) [up](../../x.md) [out](../../../x.md)'];
    expect(rebaseLinks({ lines, fromDir: 'packages/app', toDir: 'Docs', fromFile: 'AGENTS.md', exists: (p) => files.has(p) })).toEqual([
      // Only at the root; in its own folder; in both (its own folder wins); nowhere (read from its
      // own folder); the root; outside the repository.
      '[tests](../docs/testing.md) [notes](../packages/app/notes.md) [own](../packages/app/docs/own.md) [gone](../packages/app/docs/gone.md) [up](../x.md) [out](../../x.md)',
    ]);
    // Without a way to ask, a link is read from its own folder.
    expect(rebase(['[tests](docs/testing.md)'], 'packages/app')).toEqual(['[tests](../packages/app/docs/testing.md)']);
  });

  it('does not take prose in brackets for a link', () => {
    const lines = [
      '[Note]: see the docs before you start.',
      '[WARNING]: do not run this twice',
      'An index [1](not a link here) and a call a[i](x) (y).',
      '[label]: docs/a.md trailing words',
    ];
    expect(rebase(lines)).toEqual([
      '[Note]: see the docs before you start.',
      '[WARNING]: do not run this twice',
      'An index [1](not a link here) and a call a[i](../x) (y).',
      '[label]: docs/a.md trailing words',
    ]);
  });

  it('keeps CRLF line ends', () => {
    expect(rebase(['[a](x.md)\r', '[b]: y.md\r'])).toEqual(['[a](../x.md)\r', '[b]: ../y.md\r']);
  });

  it('stays linear on hostile lines', () => {
    const shapes = [
      '[](a'.repeat(100_000),
      '['.repeat(300_000),
      '](<'.repeat(100_000),
      '[a]('.repeat(100_000),
      'href="'.repeat(60_000),
      "src='a".repeat(60_000),
      `<a ${'href="'.repeat(60_000)}`,
      `<a ${"src='a".repeat(60_000)}`,
      '<a '.repeat(100_000),
      `<a ${'"'.repeat(300_000)}`,
      `<a ${'x="\''.repeat(100_000)}`,
      `<a ${"'".repeat(150_000)}"${"'".repeat(150_000)}`,
      '`'.repeat(300_000),
      Array.from({ length: 700 }, (_, n) => '`'.repeat(n + 1)).join(' '),
      `[x](${'('.repeat(300_000)}`,
      `[a]: ${'x'.repeat(300_000)}`,
      `[${'a'.repeat(300_000)}`,
      '[a](b.md) '.repeat(40_000),
    ];
    for (const shape of shapes) {
      const started = Date.now();
      const out = rebase([shape]);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(out.length).toBe(1);
    }
    expect(rebase(['[a](b.md) '.repeat(3)])).toEqual(['[a](../b.md) '.repeat(3)]);
  });
});
