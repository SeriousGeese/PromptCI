import { describe, it, expect } from 'vitest';
import { sentenceLayer, blockOf, inSpans } from '../src/sentences.js';

const texts = (content: string): string[] => sentenceLayer(content).sentences.map((s) => s.text);

describe('sentenceLayer: blocks', () => {
  it('reads headings, paragraphs, list items and the heading path', () => {
    const layer = sentenceLayer('# Guide\n\nIntro text here.\n\n## Testing\n\n- Run the tests.\n- Keep them fast.\n');
    expect(layer.blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'heading', 'list-item', 'list-item']);
    const item = layer.blocks[3]!;
    expect(item.headingPath).toEqual(['Guide', 'Testing']);
    expect(item.listDepth).toBe(0);
    expect(layer.blocks[2]!.headingLevel).toBe(2);
    expect(layer.blocks[2]!.headingPath).toEqual(['Guide']);
  });

  it('reads setext headings', () => {
    const layer = sentenceLayer('Title\n=====\n\nBody text.\n\nSub\n---\n');
    expect(layer.blocks.filter((b) => b.kind === 'heading').map((b) => [b.text, b.headingLevel])).toEqual([
      ['Title', 1],
      ['Sub', 2],
    ]);
  });

  it('keeps fenced code, HTML comments and front matter out of the sentences', () => {
    const content = '---\nname: x\ndescription: Never do this.\n---\n\nUse pnpm.\n\n```bash\n# Never run npm.\nnpm i\n```\n\n<!-- Do not edit. -->\n\nRun lint.\n';
    const layer = sentenceLayer(content);
    expect(texts(content)).toEqual(['Use pnpm.', 'Run lint.']);
    expect(layer.blocks.map((b) => b.kind)).toEqual(['front-matter', 'paragraph', 'code', 'html-comment', 'paragraph']);
  });

  it('reads indented code after a blank line, but not an indented list continuation', () => {
    const content = 'Some text.\n\n    npm run build\n\n- Item one\n\n    still item one.\n';
    const layer = sentenceLayer(content);
    expect(layer.blocks.map((b) => b.kind)).toEqual(['paragraph', 'code', 'list-item']);
    expect(layer.blocks[2]!.text).toBe('Item one still item one.');
  });

  it('nests list items by indent', () => {
    const layer = sentenceLayer('- Top\n  - Nested\n    - Deeper\n- Back\n');
    expect(layer.blocks.map((b) => b.listDepth)).toEqual([0, 1, 2, 0]);
  });

  it('joins lazy and indented continuation lines into the list item', () => {
    const layer = sentenceLayer('- Do not\nuse Cobra.\n- Next item\n');
    expect(layer.blocks.map((b) => b.text)).toEqual(['Do not use Cobra.', 'Next item']);
  });

  it('splits a table into header and body cells, keeping pipes inside code spans', () => {
    const content = '| Avoid | Use instead |\n| --- | :---: |\n| `a | b` | Use c. |\n';
    const layer = sentenceLayer(content);
    expect(layer.blocks.map((b) => [b.kind, b.text, b.tableRow, b.tableColumn])).toEqual([
      ['table-header', 'Avoid', 0, 0],
      ['table-header', 'Use instead', 0, 1],
      ['table-cell', '`a | b`', 1, 0],
      ['table-cell', 'Use c.', 1, 1],
    ]);
  });

  it('reads blockquoted prose and marks it', () => {
    const layer = sentenceLayer('> **Note:** never push to main.\n> Ask first.\n');
    expect(layer.blocks[0]!.inBlockquote).toBe(true);
    expect(texts('> **Note:** never push to main.\n> Ask first.\n')).toEqual(['Note: never push to main.', 'Ask first.']);
  });
});

describe('sentenceLayer: sentences', () => {
  it('splits on terminal punctuation but not abbreviations, decimals, initials or file names', () => {
    expect(texts('Use e.g. pnpm 9.1 for builds. See package.json first! Is it done? Yes.')).toEqual([
      'Use e.g. pnpm 9.1 for builds.',
      'See package.json first!',
      'Is it done?',
      'Yes.',
    ]);
  });

  it('does not split inside code spans or links', () => {
    expect(texts('Run `make test. Then` now. Read [the docs. Here](a.md) too.')).toEqual([
      'Run `make test. Then` now.',
      'Read the docs. Here too.',
    ]);
  });

  it('does not split before a lowercase word', () => {
    expect(texts('Version 2. this continues.')).toEqual(['Version 2. this continues.']);
  });

  it('joins a hard-wrapped paragraph and splits at a hard break', () => {
    expect(texts('Do not\nuse var here.\nKeep it.  \nNo period here\nnext')).toEqual([
      'Do not use var here.',
      'Keep it.',
      'No period here next',
    ]);
  });

  it('removes emphasis and link targets but keeps snake_case and code', () => {
    const s = sentenceLayer('**Never** edit `gen_file.ts` or [snake_case docs](https://x.dev/a_b).').sentences[0]!;
    expect(s.text).toBe('Never edit `gen_file.ts` or snake_case docs.');
    expect(s.codeSpans).toEqual([[11, 24]]);
    expect(s.text.slice(...s.linkSpans[0]!)).toBe('snake_case docs');
  });

  it('marks double-quoted ranges', () => {
    const s = sentenceLayer('Instead of "don\'t use var", write "use const".').sentences[0]!;
    expect(s.quoteSpans.map(([a, b]) => s.text.slice(a, b))).toEqual(['"don\'t use var"', '"use const"']);
    expect(inSpans(s.quoteSpans, s.text.indexOf('use var'), s.text.indexOf('use var') + 7)).toBe(true);
  });

  it('maps sentences back to absolute offsets and lines, CRLF included', () => {
    const content = '# H\r\n\r\nFirst one. Second\r\none.\r\n';
    const layer = sentenceLayer(content);
    const [first, second] = layer.sentences.filter((s) => blockOf(layer, s).kind === 'paragraph');
    expect(content.slice(first!.start, first!.end)).toBe('First one.');
    expect(first!.startLine).toBe(3);
    expect(content.slice(second!.start, second!.end)).toBe('Second\r\none.');
    expect([second!.startLine, second!.endLine]).toEqual([3, 4]);
  });

  it('memoizes per content', () => {
    const content = 'Run it.';
    expect(sentenceLayer(content)).toBe(sentenceLayer(content));
  });
});

describe('sentenceLayer: a wrapped line that starts with a number', () => {
  const blocksOf = (content: string): string[] => sentenceLayer(content).blocks.map((b) => `${b.kind}: ${b.text}`);

  it('is text of its paragraph', () => {
    const content = 'Always use the build script. Mr. Jones wrote it in\n2019. It was slow back then.\n';
    expect(blocksOf(content)).toEqual(['paragraph: Always use the build script. Mr. Jones wrote it in 2019. It was slow back then.']);
    expect(texts(content)).toEqual(['Always use the build script.', 'Mr. Jones wrote it in 2019.', 'It was slow back then.']);
  });

  it.each([
    ['indented under the item', '- Never run the script from\n  2019. It was slow.\n- Use pnpm.\n'],
    ['indented further', '- Never run the script from\n    2019. It was slow.\n- Use pnpm.\n'],
    ['closed with a parenthesis', '- Never run the script from\n  2019) It was slow.\n- Use pnpm.\n'],
  ])('is text of its list item: %s', (_name, content) => {
    const year = content.includes('2019)') ? '2019)' : '2019.';
    expect(blocksOf(content)).toEqual([`list-item: Never run the script from ${year} It was slow.`, 'list-item: Use pnpm.']);
    expect(texts(content)[0]).toBe(year === '2019.' ? 'Never run the script from 2019.' : 'Never run the script from 2019) It was slow.');
  });

  it('starts a list where it is not indented under the item, as Markdown reads it', () => {
    // Left of the bullet's text the line is outside the bullet. Both reference parsers render a
    // numbered list that starts at 2019 here, so that is what the layer reads.
    expect(blocksOf('- Never run the script from\n2019. It was slow.\n- Use pnpm.\n')).toEqual([
      'list-item: Never run the script from',
      'list-item: It was slow.',
      'list-item: Use pnpm.',
    ]);
    // The same shape with a list meant as one: bullets, then steps that go on at 3.
    expect(blocksOf('- Always use pnpm\n- Always lint\n3. Never push to main\n')).toEqual([
      'list-item: Always use pnpm',
      'list-item: Always lint',
      'list-item: Never push to main',
    ]);
  });

  it('reads a step indented less than the text of the step above as a step', () => {
    expect(blocksOf('1. Always lint\n  2. Never skip tests\n')).toEqual(['list-item: Always lint', 'list-item: Never skip tests']);
    expect(blocksOf('1. Always lint\n 2. Never skip tests\n')).toEqual(['list-item: Always lint', 'list-item: Never skip tests']);
    expect(blocksOf('10. Always lint.\n   11. Never skip tests.\n')).toEqual(['list-item: Always lint.', 'list-item: Never skip tests.']);
    // In the column of that text, it is text.
    expect(blocksOf('10. Never skip the tests from\n    2019. They matter.\n')).toEqual(['list-item: Never skip the tests from 2019. They matter.']);
  });

  it('is text of the step of a numbered list that it is indented under', () => {
    const content = '1. Run the linter.\n2. Never skip the tests written in\n   2019. They still matter.\n3. Push.\n';
    expect(blocksOf(content)).toEqual([
      'list-item: Run the linter.',
      'list-item: Never skip the tests written in 2019. They still matter.',
      'list-item: Push.',
    ]);
    expect(sentenceLayer(content).blocks.map((b) => b.listDepth)).toEqual([0, 0, 0]);
  });

  it('is text under a nested bullet', () => {
    const content = '1. Build.\n   - Never use the flags from\n     2019. They are gone.\n2. Test.\n';
    expect(blocksOf(content)).toEqual(['list-item: Build.', 'list-item: Never use the flags from 2019. They are gone.', 'list-item: Test.']);
  });

  it('is text on every wrapped line of one item', () => {
    const content = '- Tools changed in\n  2019. Then again in\n  2021. Use the new ones.\n';
    expect(blocksOf(content)).toEqual(['list-item: Tools changed in 2019. Then again in 2021. Use the new ones.']);
  });

  it('stays the next step of a numbered list', () => {
    expect(blocksOf('1. Run the linter.\n2. Run the tests.\n3. Push.\n')).toEqual([
      'list-item: Run the linter.',
      'list-item: Run the tests.',
      'list-item: Push.',
    ]);
    // After a step that wraps, with or without the indent.
    expect(blocksOf('1. Run the linter\n   on every file.\n2. Run the tests.\n')).toEqual(['list-item: Run the linter on every file.', 'list-item: Run the tests.']);
    expect(blocksOf('1. Run the linter\non every file.\n2. Run the tests.\n')).toEqual(['list-item: Run the linter on every file.', 'list-item: Run the tests.']);
    // After bullets nested under the step before it.
    expect(blocksOf('1. Build.\n   - Fast.\n   - Small.\n2. Test.\n')).toEqual(['list-item: Build.', 'list-item: Fast.', 'list-item: Small.', 'list-item: Test.']);
    // Nested under a bullet.
    const nested = sentenceLayer('- Release:\n  1. Tag.\n  2. Push.\n- Done.\n');
    expect(nested.blocks.map((b) => `${b.listDepth} ${b.text}`)).toEqual(['0 Release:', '1 Tag.', '1 Push.', '0 Done.']);
    // After a paragraph that is indented under the step before it, behind a code fence.
    expect(blocksOf('1. Build:\n   ```\n   make\n   ```\n   Wait for it to end in\n2. Test.\n').filter((b) => !b.startsWith('code'))).toEqual([
      'list-item: Build:',
      'paragraph: Wait for it to end in',
      'list-item: Test.',
    ]);
  });

  it('stays a list that starts at another number where no text is directly above it', () => {
    // At the start of the document.
    expect(blocksOf('3. Run the linter.\n4. Run the tests.\n')).toEqual(['list-item: Run the linter.', 'list-item: Run the tests.']);
    // After a blank line.
    expect(blocksOf('Then go on:\n\n5. Run the linter.\n6. Run the tests.\n')).toEqual([
      'paragraph: Then go on:',
      'list-item: Run the linter.',
      'list-item: Run the tests.',
    ]);
    // Directly under a heading, and after a blank line under a list item.
    expect(blocksOf('## Steps\n7. Run the linter.\n')).toEqual(['heading: Steps', 'list-item: Run the linter.']);
    expect(blocksOf('- Notes.\n\n2019. A year.\n')).toEqual(['list-item: Notes.', 'list-item: A year.']);
  });

  it('stays a list that starts at 1, and a bullet, directly under text', () => {
    expect(blocksOf('The steps:\n1. Run the linter.\n2. Run the tests.\n')).toEqual([
      'paragraph: The steps:',
      'list-item: Run the linter.',
      'list-item: Run the tests.',
    ]);
    expect(blocksOf('- The steps:\n  1. Run the linter.\n  2. Run the tests.\n')).toEqual([
      'list-item: The steps:',
      'list-item: Run the linter.',
      'list-item: Run the tests.',
    ]);
    expect(blocksOf('1. The parts:\n- One.\n- Two.\n')).toEqual(['list-item: The parts:', 'list-item: One.', 'list-item: Two.']);
  });

  it('is text under a paragraph that ended the list above it', () => {
    // The paragraph is not indented, so it is not part of step 1, and step 1 is no longer open.
    const content = '1. Build:\n   ```\n   make\n   ```\nThe script dates from\n2019. It was slow.\n';
    expect(blocksOf(content).filter((b) => !b.startsWith('code'))).toEqual(['list-item: Build:', 'paragraph: The script dates from 2019. It was slow.']);
  });
});

describe('sentenceLayer: hostile input stays linear', () => {
  it('handles one very long line', () => {
    const line = 'word [x]( `a ` <b '.repeat(20_000);
    const t0 = Date.now();
    sentenceLayer(line);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it('handles many wrapped lines that start with a number, at any depth', () => {
    // One item whose lines all start with a number, then a list that nests deeper on every line.
    const wrapped = '- Start\n' + Array.from({ length: 40_000 }, (_, i) => `  ${2000 + (i % 30)}. More text here`).join('\n');
    const nested = Array.from({ length: 2_000 }, (_, i) => `${' '.repeat(2 * i)}- item\n${' '.repeat(2 * i + 2)}2019. More text`).join('\n');
    for (const content of [wrapped, nested]) {
      const t0 = Date.now();
      sentenceLayer(content);
      expect(Date.now() - t0).toBeLessThan(3000);
    }
  });

  it('handles many lines that look like a list item far left of a deep list', () => {
    // A step whose text starts in column 5, a list that nests deeper on every line under it, then
    // lines that are more text of the innermost item: a bullet four columns in is no marker. The
    // block each such line stands in is looked up among the open items, which all stay open.
    const nest = ['1.   step', ...Array.from({ length: 2_000 }, (_, i) => `${' '.repeat(5 + 2 * i)}- item`)];
    const lazy = Array.from({ length: 40_000 }, () => '    - more text');
    const t0 = Date.now();
    const layer = sentenceLayer([...nest, ...lazy].join('\n'));
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(layer.blocks.filter((b) => b.kind === 'list-item')).toHaveLength(2_001);
  });

  it('handles many short lines', () => {
    const content = Array.from({ length: 20_000 }, (_, i) => (i % 3 === 0 ? '- item' : i % 3 === 1 ? '| a | b |' : 'text')).join('\n');
    const t0 = Date.now();
    sentenceLayer(content);
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});

describe('sentenceLayer: review regressions', () => {
  it('keeps glob and file-name characters that are not emphasis', () => {
    expect(texts('Edit `x` in src/**/*.ts and *.md files.')).toEqual(['Edit `x` in src/**/*.ts and *.md files.']);
    expect(texts('Keep __init__.py small.')).toEqual(['Keep __init__.py small.']);
    expect(texts('Use **bold** and *em* and _under_ here.')).toEqual(['Use bold and em and under here.']);
  });

  it('keeps several globs and dunder names in one sentence', () => {
    expect(texts('Match src/**/*.ts and tests/**/*.ts here.')).toEqual(['Match src/**/*.ts and tests/**/*.ts here.']);
    expect(texts('Ignore **/*.test.ts and **/*.snap files.')).toEqual(['Ignore **/*.test.ts and **/*.snap files.']);
    expect(texts('Edit src/*/foo/*.ts now.')).toEqual(['Edit src/*/foo/*.ts now.']);
    expect(texts('Skip __pycache__ and __init__ dirs.')).toEqual(['Skip __pycache__ and __init__ dirs.']);
    expect(texts('Match *.ts files and foo* names.')).toEqual(['Match *.ts files and foo* names.']);
  });

  it('ends a sentence after a closing link target or emphasis marker on its line', () => {
    const content = 'a [b](c) d [e](f)\n\nUse **pnpm**\n\nRun [x](y). Then [z](w).\n';
    const layer = sentenceLayer(content);
    expect(layer.sentences.map((s) => content.slice(s.start, s.end))).toEqual([
      'a [b](c) d [e](f)',
      'Use **pnpm**',
      'Run [x](y).',
      'Then [z](w).',
    ]);
  });

  it('evicts the least recently used content first', () => {
    const a = sentenceLayer('LRU probe a.');
    for (let i = 0; i < 70; i++) {
      sentenceLayer(`LRU filler ${i}.`);
      if (i % 10 === 0) sentenceLayer('LRU probe a.');
    }
    expect(sentenceLayer('LRU probe a.')).toBe(a);
  });

  it('drops known HTML tags but keeps angle-bracket placeholders', () => {
    expect(texts('Set <b>TOKEN</b> to <your-token>.')).toEqual(['Set TOKEN to <your-token>.']);
  });

  it('needs a pipe and a matching cell count for a table delimiter row', () => {
    const layer = sentenceLayer('a | b\n---\n');
    expect(layer.blocks.some((b) => b.kind === 'table-header')).toBe(false);
    const ok = sentenceLayer('| a | b |\n| --- | --- |\n| c | d |\n');
    expect(ok.blocks.filter((b) => b.kind === 'table-cell').map((b) => b.text)).toEqual(['c', 'd']);
  });

  describe('a line that starts with a pipe, outside a table as GFM reads one', () => {
    const blocksOf = (content: string): Array<[string, string, number]> =>
      sentenceLayer(content).blocks.map((b) => [b.kind, b.text, b.startLine]);

    it('is a paragraph of its own when the delimiter row does not match the header: its cells, without the pipes', () => {
      const content = '| Tool | Use |\n| --- | --- | --- |\n| `a` | Packs: when the cache is shared, it adds a flag |\n| `b` | report on stdout. |\n';
      expect(blocksOf(content)).toEqual([
        ['paragraph', 'Tool Use', 1],
        ['paragraph', '`a` Packs: when the cache is shared, it adds a flag', 3],
        ['paragraph', '`b` report on stdout.', 4],
      ]);
      // No sentence runs on from one row into the next.
      expect(sentenceLayer(content).sentences.every((s) => s.startLine === s.endLine)).toBe(true);
    });

    it('is a paragraph of its own with no delimiter row at all', () => {
      expect(blocksOf('| `a` | Packs the files\n| `b` | signs them. |\n')).toEqual([
        ['paragraph', '`a` Packs the files', 1],
        ['paragraph', '`b` signs them.', 2],
      ]);
    });

    it('keeps a sentence that such a line holds, so that a rule on it is still read', () => {
      const layer = sentenceLayer('# Rules\n\n| Never push to main. |\n| Always run pnpm test before committing. | It is fast. |\n');
      expect(layer.sentences.map((s) => [s.text, s.startLine])).toEqual([
        ['Rules', 1],
        ['Never push to main.', 3],
        ['Always run pnpm test before committing.', 4],
        ['It is fast.', 4],
      ]);
      // The sentence starts where its first word does in the source.
      const never = layer.sentences[1]!;
      expect(layer.content.slice(never.start, never.start + 5)).toBe('Never');
    });

    it('leaves out a line that holds dashes alone, wherever it stands: it has no words', () => {
      expect(blocksOf('| Tool | Use |\n| --- | --- | --- |\n| `a` | b |\n| - | :-: | - |\n|  |  |\n')).toEqual([
        ['paragraph', 'Tool Use', 1],
        ['paragraph', '`a` b', 3],
      ]);
    });

    it('reads a line the same way whatever lines are around it', () => {
      const row = '| `a` | When the cache is shared, it adds a flag |';
      const alone = blocksOf(`${row}\n`).map(([kind, text]) => [kind, text]);
      expect(alone).toEqual([['paragraph', '`a` When the cache is shared, it adds a flag']]);
      for (const around of [`| x | y\n${row}\n| z | run the build on the host. |\n`, `## Tools\n${row}\n\nRun the build.\n`, `| x | y |\n| - | - | - |\n${row}\n`]) {
        const at = around.split('\n').indexOf(row) + 1;
        expect(blocksOf(around).filter(([, , line]) => line === at).map(([kind, text]) => [kind, text])).toEqual(alone);
      }
    });

    // CommonMark: a line of a paragraph or list item may start with any character, a pipe too.
    it('carries on the paragraph or list item it wraps, and does not cut it', () => {
      expect(blocksOf('- Never pipe output into\n  | tee, since it hides exit codes.\n- Next.\n')).toEqual([
        ['list-item', 'Never pipe output into | tee, since it hides exit codes.', 1],
        ['list-item', 'Next.', 3],
      ]);
      expect(blocksOf('Never pipe output into\n| tee, since it hides exit codes.\nThen stop.\n')).toEqual([
        ['paragraph', 'Never pipe output into | tee, since it hides exit codes. Then stop.', 1],
      ]);
      expect(blocksOf('> Never pipe output into\n> | tee.\n')).toEqual([['paragraph', 'Never pipe output into | tee.', 1]]);
    });

    it('starts a block after a blank line, a heading, a code fence or another such line', () => {
      const content = 'Use the table.\n\n| `a` | b |\n| `c` | d |\nand then stop.\n\n- An item\n\n  | `e` | f |\n\n## Next\n| `g` | h |\n```\nx\n```\n| `i` | j |\n';
      expect(blocksOf(content).filter(([kind]) => kind !== 'code')).toEqual([
        ['paragraph', 'Use the table.', 1],
        ['paragraph', '`a` b', 3],
        ['paragraph', '`c` d', 4],
        ['paragraph', 'and then stop.', 5],
        ['list-item', 'An item', 7],
        ['paragraph', '`e` f', 9],
        ['heading', 'Next', 11],
        ['paragraph', '`g` h', 12],
        ['paragraph', '`i` j', 16],
      ]);
    });

    it('leaves a table that GFM reads as one, under text too, and a pipe inside a line, as they were', () => {
      const cells: Array<[string, string, number]> = [
        ['table-header', 'a', 2],
        ['table-header', 'b', 2],
        ['table-cell', 'c', 4],
        ['table-cell', 'd', 4],
      ];
      expect(blocksOf('\n| a | b |\n| --- | --- |\n| c | d |\n')).toEqual(cells);
      expect(blocksOf('Use the table:\n| a | b |\n| --- | --- |\n| c | d |\n')).toEqual([['paragraph', 'Use the table:', 1], ...cells]);
      expect(sentenceLayer('Run `a | b` or c | d.\nThen stop.\n').blocks.map((b) => b.kind)).toEqual(['paragraph']);
      // In a code fence it is code.
      expect(sentenceLayer('```\n| a | b |\n```\n').blocks.map((b) => b.kind)).toEqual(['code']);
    });
  });

  it('keeps every line of indented code in one block', () => {
    const layer = sentenceLayer('Intro.\n\n    line one.\n    Line two.\n\nAfter.\n');
    expect(layer.blocks.map((b) => b.kind)).toEqual(['paragraph', 'code', 'paragraph']);
    expect(texts('Intro.\n\n    line one.\n    Line two.\n\nAfter.\n')).toEqual(['Intro.', 'After.']);
  });

  it('ends a paragraph where a blockquote starts and reads fences inside a quote as code', () => {
    const layer = sentenceLayer('Plain text\n> Quoted text.\n>\n> ```\n> Never run this.\n> ```\n');
    expect(layer.sentences.map((s) => [s.text, layer.blocks[s.block]!.inBlockquote])).toEqual([
      ['Plain text', false],
      ['Quoted text.', true],
    ]);
    expect(sentenceLayer('> # Title\n').blocks[0]!.inBlockquote).toBe(true);
  });

  it('skips an inline HTML comment inside prose', () => {
    expect(texts('Run lint <!-- not tests --> first.')).toEqual(['Run lint  first.']);
  });

  it('leaves empty headings out of the heading path', () => {
    const layer = sentenceLayer('# Top\n\n##\n\nBody.\n');
    expect(layer.blocks[layer.blocks.length - 1]!.headingPath).toEqual(['Top']);
  });

  it('breaks a sentence at a paragraph break inside a list item', () => {
    expect(texts('- First part\n\n  Second part\n')).toEqual(['First part', 'Second part']);
  });

  it('splits after single letters and dropped abbreviations', () => {
    expect(texts('Use plan B. Then stop.')).toEqual(['Use plan B.', 'Then stop.']);
    expect(texts('Wait 5 min. Then retry.')).toEqual(['Wait 5 min.', 'Then retry.']);
    expect(texts('Use e.g. Vitest. Then run.')).toEqual(['Use e.g. Vitest.', 'Then run.']);
  });

  it('strips closing hashes of an ATX heading', () => {
    expect(sentenceLayer('## Title ##\n').blocks[0]!.text).toBe('Title');
    expect(sentenceLayer('## C#\n').blocks[0]!.text).toBe('C#');
  });

  it('stays fast on hostile lines', () => {
    const hostile = [
      '['.repeat(100_000),
      '<'.repeat(100_000) + '>',
      '`` '.repeat(30_000) + '`',
      '# x' + ' '.repeat(100_000) + 'y',
      'a' + ' '.repeat(100_000) + 'b\nc',
      '**a* '.repeat(30_000),
      'x. '.repeat(50_000),
      ('[a](' + 'b'.repeat(50) + ' ').repeat(3_000),
    ];
    for (const line of hostile) {
      const t = performance.now();
      sentenceLayer(line);
      expect(performance.now() - t).toBeLessThan(2000);
    }
  });
});
