/**
 * #393: valid YAML shapes the line-based frontmatter parser used to reject (a flow
 * mapping or sequence spanning lines, a plain scalar continued on an indented line, a
 * quoted scalar spanning lines, a value starting on the line after its key), each paired
 * with a broken near miss that must still be reported.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseFrontmatter } from '../src/ai-config.js';
import { scan } from '../src/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const fm = (lines: string[]) => parseFrontmatter(lines.join('\n'));

describe('parseFrontmatter: values spanning lines (#393)', () => {
  it('reads a JSON-style flow mapping with trailing commas that starts on the line after its key', () => {
    const r = fm(['---', 'name: x', 'metadata:', '  {', '    "a": { "b": ["c"] },', '    "d": [', '      { "e": 1, },', '    ],', '  }', 'other: y', '---', 'body']);
    expect(r.errors).toEqual([]);
    expect(r.closed).toBe(true);
    expect(r.data.metadata).toBe('{ "a": { "b": ["c"] }, "d": [ { "e": 1, }, ], }');
    expect(r.data.other).toBe('y');
    expect(r.bodyStartLine).toBe(12);
  });

  it('reads a flow mapping and a flow sequence opened on the key line', () => {
    const r = fm(['---', 'm: {a: 1,', '  b: "x, }"}  # done', 'tools: [Read,', '  Grep,', ']', '---']);
    expect(r.errors).toEqual([]);
    expect(r.data.m).toBe('{a: 1, b: "x, }"}');
    expect(r.data.tools).toEqual(['Read', 'Grep']);
  });

  it('folds a plain scalar continued on more-indented lines, blank lines becoming newlines', () => {
    const r = fm(['---', 'description: Opens a PR, runs', '  the checks, and', '', '  reports back', 'name: x', '---']);
    expect(r.errors).toEqual([]);
    expect(r.data.description).toBe('Opens a PR, runs the checks, and\nreports back');
    expect(r.data.name).toBe('x');
  });

  it('reads a plain or quoted value that starts on the line after its key', () => {
    const r = fm(['---', 'hint:', '  the issue number', 'tags:', '  [a, b]', 'q:', '  "one', '  two"', '---']);
    expect(r.errors).toEqual([]);
    expect(r.data.hint).toBe('the issue number');
    expect(r.data.tags).toEqual(['a', 'b']);
    expect(r.data.q).toBe('one two');
  });

  it('reads quoted scalars spanning lines, with escaped and doubled quotes inside', () => {
    const r = fm(['---', 'a: "say \\"hi\\"', '  now"', "b: 'it''s", "  fine'", '---']);
    expect(r.errors).toEqual([]);
    expect(r.data.a).toBe('say \\"hi\\" now');
    expect(r.data.b).toBe("it''s fine");
  });

  it('keeps one-line values as they were read before', () => {
    const r = fm(['---', 'description: [Beta] Does a thing', 'm: {a: 1}', 'n: 3', '---']);
    expect(r.errors).toEqual([]);
    expect(r.data.description).toBe('[Beta] Does a thing');
    expect(r.data.m).toBe('{a: 1}');
    expect(r.data.n).toBe(3);
  });
});

describe('parseFrontmatter: broken shapes still reported (#393)', () => {
  it('reports a flow mapping that reaches the closing fence unclosed, anchored to its first line', () => {
    const r = fm(['---', 'metadata:', '  {', '    "a": 1,', '---']);
    expect(r.errors[0]).toBe('Unclosed flow mapping for key `metadata` opened on line 3');
  });

  it('reports an unclosed flow sequence and keeps reading the keys after it', () => {
    const r = fm(['---', 'tools: [Read,', 'name: x', '---']);
    expect(r.errors).toEqual(['Unclosed flow sequence for key `tools` opened on line 2']);
    expect(r.data.name).toBe('x');
  });

  it('reports a mismatched bracket and text after a closing bracket', () => {
    expect(fm(['---', 'm: {a: 1,', '  b: 2]', '---']).errors[0]).toBe(
      'Mismatched bracket on frontmatter line 3 in the flow value of key `m` opened on line 2',
    );
    expect(fm(['---', 'm: {a: 1,', '  b: 2} extra', '---']).errors[0]).toBe(
      'Unexpected text after the flow value of key `m` opened on line 2, on line 3',
    );
  });

  it('reports an unclosed quoted scalar', () => {
    expect(fm(['---', 'description: "never', '  closed', '---']).errors[0]).toBe(
      'Unclosed quoted value for key `description` opened on line 2',
    );
  });

  it('does not read a tab-indented line as a continuation', () => {
    const r = fm(['---', 'description: starts', '\tthen a tab', '---']);
    expect(r.errors).toEqual(['Unparseable frontmatter line 3: then a tab']);
  });

  it('still reads an indented `key: value` after a scalar as a nested key', () => {
    expect(fm(['---', 'description: foo', '  bar: baz', '---']).errors[0]).toContain('Nested frontmatter key "bar"');
    expect(fm(['---', 'tools:', '  "read": true', '---']).errors[0]).toContain('Nested frontmatter key');
  });

  it('keeps the old reading of a next-line flow value with text after it, or a mismatched bracket', () => {
    expect(fm(['---', 'k:', '  [a] junk', '---']).errors).toEqual(['Unparseable frontmatter line 3: [a] junk']);
    expect(fm(['---', 'k:', '  [a}', '---']).errors).toEqual(['Unparseable frontmatter line 3: [a}']);
    expect(fm(['---', 'k:', '  {a: 1} junk', '---']).errors[0]).toContain('Nested frontmatter key');
  });

  it('stays linear on a long plain continuation', () => {
    const lines = ['---', 'd: x', ...Array.from({ length: 40_000 }, () => '  word word word'), '---'];
    const t0 = performance.now();
    const r = fm(lines);
    expect(performance.now() - t0).toBeLessThan(2_000);
    expect((r.data.d as string).length).toBe(1 + 40_000 * 15);
  });

  it('stays linear on a long run of unclosed brackets', () => {
    const lines = ['---', ...Array.from({ length: 20_000 }, (_, i) => `k${i}: [x,`), '---'];
    const t0 = performance.now();
    const r = fm(lines);
    expect(performance.now() - t0).toBeLessThan(2_000);
    expect(r.errors.length).toBe(1);
  });
});

describe('examples/fixture-skill-frontmatter-yaml (#393)', () => {
  it('raises no frontmatter finding for valid multi-line YAML', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-skill-frontmatter-yaml') });
    const fmIssues = report.issues.filter((i) => /^ai-config-skill-(fm-error|unterminated)-/.test(i.id));
    expect(fmIssues).toEqual([]);
  });

  it('still reports an unclosed flow mapping, a tab-indented line and a missing closing fence', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-skill-frontmatter-yaml-broken') });
    const evidence = report.issues
      .filter((i) => /^ai-config-skill-(fm-error|unterminated)-/.test(i.id))
      .map((i) => `${path.basename(path.dirname(i.filePaths[0]!))}: ${i.evidence[0]}`);
    expect(evidence).toEqual(expect.arrayContaining([
      'unclosed-flow: Unclosed flow mapping for key `metadata` opened on line 5',
      expect.stringMatching(/^tab-indent: Unparseable frontmatter line 4: and indents/),
      'unclosed-fence: Opening `---` on line 1 has no closing `---`.',
    ]));
  });
});
