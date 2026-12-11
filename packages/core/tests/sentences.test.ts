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

describe('sentenceLayer: hostile input stays linear', () => {
  it('handles one very long line', () => {
    const line = 'word [x]( `a ` <b '.repeat(20_000);
    const t0 = Date.now();
    sentenceLayer(line);
    expect(Date.now() - t0).toBeLessThan(3000);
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
