/**
 * Hostile-input harness for every detector (pcic-1ik0.25, pcic-1ik0.26).
 *
 * A scan runs on any repository, so an instruction file can be built to make a detector's text
 * work grow faster than the file: one long line, tens of thousands of short ones, deep nesting,
 * many headings, repeated command fragments. Core 0.4.10 took 6 to 60+ seconds on such files of
 * 100 to 300 KB (conflicts, dead references, agent practices, dependency staleness, stale
 * instructions, duplicate headings, command validity, the missing-script check, suppression
 * parsing, security pack), and one crashed with a stack overflow. Every detector, and the steps
 * scan() runs after them, must answer each shape well inside a budget, and the rewritten text
 * readers must give what the regexes they replace gave (checked against those regexes on
 * thousands of generated short inputs, where the regexes are fast).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildRepoContext } from '../src/repo-context.js';
import { DETECTORS } from '../src/detectors.js';
import { parseSuppressions } from '../src/suppression.js';
import { annotateIssueTokens } from '../src/token-estimates.js';
import { inOrderOnOneLine, lineNumberIndex, lineStartIndex } from '../src/linear-text.js';
import { creationTarget, linkReferenceDefinitions, markdownLinks, nestedMarkdownLinks } from '../src/dead-references.js';
import { htmlCommentDatedTodos } from '../src/stale-instructions.js';
import { extractFileRefs } from '../src/skills-detector.js';
import { scopedInvocationTester } from '../src/manifest-consistency.js';
import { clauseMatches, headingChain, lineStructure, nearestHeading } from '../src/command-context.js';
import { htmlCommentLines, htmlCommentRanges, inRanges } from '../src/sample-text.js';
import { firstMatch, matchEvidence } from '../src/evidence.js';
import { INSPECT_REPORTS_FIRST_PARTS, INSPECT_REPORTS_FIRST_RE, NEVER_LABEL_RE, READ_REPORTS_FIRST_PARTS, READ_REPORTS_FIRST_RE } from '../src/security-pack.js';
import { linkTargets, normalizeSection } from '../src/duplicates.js';
import { normalizeParagraph } from '../src/within-section-dedup.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

/**
 * Budget for one detector (or post-detector step) on one hostile file of about 120 KB. Linear
 * code answers in tens of milliseconds; the code this replaced took seconds to minutes.
 */
const DETECTOR_BUDGET_MS = 2000;

/** A backtick, kept out of the string literals below. */
const BT = '\u0060';
const FENCE = BT.repeat(3);

/** Pseudo-random generator, so the generated inputs are the same on every run. */
function generator(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed;
  };
}

function randomText(pool: readonly string[], maxParts: number, next: () => number): string {
  const length = next() % (maxParts + 1);
  let text = '';
  for (let i = 0; i < length; i++) text += pool[next() % pool.length];
  return text;
}

const SIZE = 120_000;
const oneLine = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);
const manyLines = (make: (i: number) => string) => {
  const lines: string[] = [];
  let size = 0;
  for (let i = 0; size < SIZE; i++) {
    const line = make(i);
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join('\n') + '\n';
};
const distinct = (make: (i: number) => string) => {
  let text = '';
  for (let i = 0; text.length < SIZE; i++) text += make(i);
  return text;
};

/**
 * Two sections that follow one another under different headings, alike in their words and each
 * ending in one long line of `unit`: the shape the duplicate check reads for link targets (#440).
 */
const neighbours = (unit: string) => {
  const words = (last: string) => 'Build the image from a green main build, tag it with the release version and push it to the ' + last + ' registry. ';
  const tail = unit.repeat(Math.ceil(SIZE / 2 / unit.length)).slice(0, SIZE / 2);
  return '# Guide\n\n## Server image\n\n' + words('server') + tail + '\n\n## Worker image\n\n' + words('worker') + tail + '\n';
};

/** Hostile instruction files: each shape made at least one detector of core 0.4.10 superlinear. */
const HOSTILE_FILES: Array<[label: string, content: string]> = [
  ['one line of prose', oneLine('Always run the tests before you commit. Never use yarn here. See docs/setup.md and README.md. ')],
  ['one line of "never "', oneLine('never ')],
  ['one line of "must never do X"', oneLine('You must never do X. ')],
  ['one line of "avoid "', oneLine('avoid ')],
  ['one line repeating one conflict', oneLine('Always use pnpm. Never use pnpm. ')],
  ['one line repeating one conflict on a method call', oneLine('Always use react. Never use react. ')],
  ['two sections of thousands of opposite directives', '## A\n' + manyLines(() => 'Always use pnpm react.') + '## B\n' + manyLines(() => 'Never use pnpm react.')],
  ['sections each holding one conflict', manyLines((i) => (i % 2 ? '## S' + i : 'Always use pnpm. Never use pnpm.'))],
  ['one line of "use X, not Y"', oneLine('use X — not Y ')],
  ['one line of "[a](b "', oneLine('[a](b ')],
  ['one line of "["', oneLine('[')],
  ['one line of "[a [b](c) "', oneLine('[a [b](c) ')],
  ['one line of code spans', oneLine(BT + 'npm test' + BT + ' ')],
  ['one line of "<!-- "', oneLine('<!-- ')],
  ['one line of "<!-- TODO "', oneLine('<!-- TODO ')],
  ['one line of "read before "', oneLine('read before ')],
  ['one line of "read report before "', oneLine('read report before ')],
  ['"read x report" and a long run of spaces', 'read x report' + ' '.repeat(SIZE)],
  ['blank lines', '\n'.repeat(SIZE)],
  ['lines of one space', ' \n'.repeat(SIZE / 2)],
  ['CRLF blank lines', '\r\n'.repeat(SIZE / 2)],
  ['one line of "never print "', oneLine('never print ')],
  ['one line of "supabase service role key "', oneLine('supabase service role key ')],
  ['one line of "unity "', oneLine('unity ')],
  ['one line of "create a file a.md"', oneLine('create a file ' + BT + 'a.md' + BT + ' ')],
  ['one line of "npm run x && "', oneLine('npm run x && ')],
  ['one line of distinct "pnpm run sN "', distinct((i) => 'pnpm run s' + i + ' ')],
  ['one line of distinct "npm run xN && "', distinct((i) => 'npm run x' + i + ' && ')],
  ['one line of "cd a && npm run xN && "', distinct((i) => 'cd a && npm run x' + i + ' && ')],
  ['"cd x" and a run of "&"', 'cd x ' + '&'.repeat(SIZE) + ' npm run y'],
  ['one line of "<!-- promptci-ignore: dup "', oneLine('<!-- promptci-ignore: dup ')],
  ['lines of distinct commands in code spans', manyLines((i) => BT + 'npm run s' + i + BT)],
  ['lines of commands with no punctuation', manyLines((i) => 'Run pnpm run build' + (i % 7))],
  // #446: no line ends a sentence, so the whole file is one wrapped logical line of thousands of
  // physical lines. The larger file that pins the sentence lookup #444 made linear is in
  // "directive anchors on one wrapped logical line" below.
  ['wrapped lines of "always use toolN" with no punctuation', manyLines((i) => 'always use tool' + i + ' and never use yarn' + i)],
  ['one wrapped paragraph of plain words', manyLines((i) => 'word' + i + ' and some more words that wrap on')],
  ['lines of "Never use toolN."', manyLines((i) => 'Never use tool' + i + '.')],
  ['lines of "Never use toolN. Always use toolN."', manyLines((i) => 'Never use tool' + i + '. Always use tool' + i + '.')],
  ['lines of "As of YYYY use Node N"', manyLines((i) => 'As of ' + (1990 + (i % 40)) + ' use Node ' + (i % 30))],
  ['lines of headings', manyLines((i) => '# Heading ' + i)],
  ['lines of nested headings', manyLines((i) => '## aaaa' + ' b'.repeat(i % 50))],
  ['lines of links', manyLines((i) => '[a' + i + '](docs/a' + i + '.md)')],
  ['lines opening "[" with no "]"', manyLines((i) => '[abc' + i)],
  ['lines of "<!-- cN" with no close', manyLines((i) => '<!-- c' + i)],
  ['lines of closed HTML comments', manyLines((i) => '<!-- c' + i + ' -->')],
  ['lines of suppressions', manyLines((i) => '<!-- promptci-ignore: duplicate\n     reason: r' + i + ' -->')],
  ['lines of suppressions and commands', manyLines((i) => (i % 2 ? '<!-- promptci-ignore: all\n reason: r -->' : 'npm run x' + i))],
  ['deeply nested lists', manyLines((i) => '  '.repeat(i % 400) + '- item ' + i)],
  ['deep blockquotes', manyLines((i) => '>'.repeat(i % 500) + ' quote')],
  ['runs of backticks', manyLines((i) => BT.repeat(1 + (i % 20)) + 'x')],
  ['an unclosed fence of commands', FENCE + 'bash\n' + manyLines((i) => 'pnpm run s' + i)],
  ['one fence of chained "cd a/b && pnpm run sN"', FENCE + 'bash\n' + manyLines((i) => 'cd a/b && pnpm run s' + i) + FENCE + '\n'],
  ['table rows of commands', manyLines((i) => '| ' + BT + 'npm run x' + i + BT + ' | y |')],
  // #436: the readings for paths the text says are gone, owners before "its", and "former" tables.
  ['lines of "`docs/aN.md` no longer exists"', manyLines((i) => BT + 'docs/a' + i + '.md' + BT + ' no longer exists')],
  ['lines of "deleted `docs/aN.md` and its `docs/bN.md`"', manyLines((i) => 'deleted ' + BT + 'docs/a' + i + '.md' + BT + ' and its ' + BT + 'docs/b' + i + '.md' + BT + '.')],
  ['one line of "removed the old "', oneLine('removed the old ')],
  ['one line of "its `docs/a.md` "', oneLine('its ' + BT + 'docs/a.md' + BT + ' ')],
  ['a "Former" table of paths', '| Former script | New |\n|---|---|\n' + manyLines((i) => '| ' + BT + 'old' + i + '.sh' + BT + ' | ' + BT + 'docs/n' + i + '.md' + BT + ' |')],
  ['one table row of "| `a.sh` "', '| Former script |\n|---|\n' + oneLine('| ' + BT + 'a.sh' + BT + ' ')],
  ['a code span of "a/" segments said to be gone', BT + 'a/'.repeat(SIZE / 4) + 'x.md' + BT + ' no longer exists. See ' + BT + 'a/'.repeat(SIZE / 4) + 'y.md' + BT + '.'],
  ['lines of "`src/[nameN].ts`"', manyLines((i) => 'Create definition in ' + BT + 'src/[name' + i + '].ts' + BT)],
  ['<details> blocks of commands', manyLines((i) => (i % 3 === 0 ? '<details>' : BT + 'pnpm run s' + i + BT))],
  // #440: two similar sections side by side are asked whether they link to the same places, so
  // each one's whole body is read for link targets. Unclosed links made that quadratic.
  ['two neighbouring sections of "](!" with no ")"', neighbours('](!')],
  ['two neighbouring sections of "](!<tab>" with no ")"', neighbours('](!\t')],
  ['two neighbouring sections of "](<" with no ")"', neighbours('](<')],
  ['two neighbouring sections of "](a " with no ")"', neighbours('](a ')],
  // #443: the readers the conflict checks gained. A stated practice ("We squash ...") anchors on
  // "we"; a statement is compared with its own negation, word by word; a version after "migrated
  // from" or under a prohibition is read from a window before the name.
  ['one line of "we "', oneLine('we ')],
  ['one line of "We squash commits. Never squash commits. "', oneLine('We squash commits. Never squash commits. ')],
  ['one line of "not "', oneLine('not ')],
  ['one line of "does not doesn\'t never "', oneLine("does not doesn't never ")],
  ['lines of one statement and its negation', manyLines((i) => (i % 2 ? 'Hotfixes are merged back to main.' : 'Hotfixes are not merged back to main.'))],
  ['lines of distinct statements and their negations', manyLines((i) => 'Job ' + (i >> 1) + ' is ' + (i % 2 ? '' : 'not ') + 'merged back to main.')],
  ['one line of "migrated from "', oneLine('migrated from ')],
  ['one line of "migrated the a-b from Django 4 "', oneLine('migrated the a-b from Django 4 ')],
  ['one line of "do not use the Django 4 "', oneLine('do not use the Django 4 ')],
  ['"never" and a long run of spaces before a version', 'never' + ' '.repeat(SIZE) + 'Django 4'],
  // The same shape is a "Never" label that does not end: the security pack's label reader had
  // three runs of optional spaces side by side and took cubic time on it.
  ['"- **Do not**" and a long run of spaces before a word', '- **Do not**' + ' '.repeat(SIZE) + 'x'],
];

describe('every detector on hostile instruction files', () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  });

  /** A repository that turns on every signal a detector checks before reading the text. */
  function hostileRepo(claude: string): string {
    const root = makeTempRepo('promptci-hostile-all-');
    roots.push(root);
    writeFile(root, 'CLAUDE.md', claude);
    writeFile(root, '.env', 'A=1\n');
    writeFile(root, 'supabase/migrations/0001_init.sql', '-- init\n');
    writeFile(root, '.promptci/config.json', '{}\n');
    writeFile(root, 'ProjectSettings/ProjectVersion.txt', 'm_EditorVersion: 6000.0.1f1\n');
    writeFile(root, 'Assets/.keep', '');
    writeFile(root, 'uploads/.keep', '');
    writeFile(
      root,
      'package.json',
      JSON.stringify({
        name: 'x',
        packageManager: 'pnpm@9.0.0',
        engines: { node: '>=22' },
        scripts: { build: 'tsc', test: 'vitest', lint: 'eslint .' },
        dependencies: { react: '^19.0.0', next: '^16.0.0', '@supabase/supabase-js': '^2.0.0', multer: '^1.0.0' },
      }),
    );
    return root;
  }

  it.each(HOSTILE_FILES)('%s', async (_label, claude) => {
    const context = await buildRepoContext({ repoPath: hostileRepo(claude) });
    expect(context.files.map((f) => path.basename(f.path))).toContain('CLAUDE.md');
    const slow: string[] = [];
    const time = <T>(step: string, fn: () => T): T => {
      const start = performance.now();
      const value = fn();
      const ms = performance.now() - start;
      if (ms >= DETECTOR_BUDGET_MS) slow.push(step + ' ' + Math.round(ms) + ' ms');
      return value;
    };
    const issues = DETECTORS.flatMap((detector) => time(detector.id, () => detector.run(context)));
    const files = [...context.files, ...context.onDemandFiles];
    time('parseSuppressions', () => parseSuppressions(files));
    time('annotateIssueTokens', () => annotateIssueTokens(issues, files, context.aliasFiles));
    expect(slow).toEqual([]);
  }, 120_000);
});

describe('directive anchors on one wrapped logical line (#446)', () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  });

  // 25,000 lines with no terminal punctuation: one logical line of about 450 KB (under the 500 KB
  // a scan reads) with a directive anchor on every physical line. With each lookup a binary search
  // the detector answers in well under a second. The walk over the physical lines that #444
  // replaced needs 25,000 x 25,000 steps and took 24 seconds on the machine this was written on,
  // so the budget fails on that regression and leaves a loaded runner several times the usual time.
  it('finds the sentence of 25,000 anchors on 25,000 wrapped lines inside the budget', async () => {
    const root = makeTempRepo('promptci-hostile-wrapped-');
    roots.push(root);
    const body = Array.from({ length: 25_000 }, (_, i) => 'always use t' + i).join('\n');
    writeFile(root, 'CLAUDE.md', '# Rules\n\n' + body + '\n');
    const context = await buildRepoContext({ repoPath: root });
    // A file over the size limit is not read at all, which would pass in no time.
    expect(context.files.find((f) => path.basename(f.path) === 'CLAUDE.md')?.content.length).toBeGreaterThan(400_000);
    const conflicts = DETECTORS.find((d) => d.id === 'conflicts')!;
    const start = performance.now();
    conflicts.run(context);
    expect(performance.now() - start).toBeLessThan(DETECTOR_BUDGET_MS * 2);
  }, 120_000);
});

describe('a statement against its negation across two files (#443)', () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  });

  const run = async (agents: string, claude: string) => {
    const root = makeTempRepo('promptci-hostile-mirror-');
    roots.push(root);
    writeFile(root, 'AGENTS.md', agents);
    writeFile(root, 'CLAUDE.md', '@AGENTS.md\n\n' + claude);
    const context = await buildRepoContext({ repoPath: root });
    expect(context.files.map((f) => path.basename(f.path)).sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
    const conflicts = DETECTORS.find((d) => d.id === 'conflicts')!;
    const start = performance.now();
    const issues = conflicts.run(context);
    return { issues, ms: performance.now() - start };
  };

  // Each statement is filed under its own words once, so 6,000 mirrored pairs cost 6,000 lookups,
  // and the findings stop at the detector's ceiling.
  it('thousands of distinct mirrored statements stay inside the budget and under the ceiling', async () => {
    const lines = (negated: boolean) =>
      Array.from({ length: 6_000 }, (_, i) => 'Job ' + i + ' is ' + (negated ? 'not ' : '') + 'merged back to main.').join('\n\n') + '\n';
    const { issues, ms } = await run(lines(false), lines(true));
    expect(issues).toHaveLength(500);
    expect(ms).toBeLessThan(DETECTOR_BUDGET_MS * 2);
  }, 120_000);

  // One statement repeated: each file keeps its first copy, so the pair is reported once.
  it('one statement repeated thousands of times in both files is reported once', async () => {
    const lines = (negated: boolean) => ('Hotfixes are ' + (negated ? 'not ' : '') + 'merged back to main.\n\n').repeat(6_000);
    const { issues, ms } = await run(lines(false), lines(true));
    expect(issues).toHaveLength(1);
    expect(ms).toBeLessThan(DETECTOR_BUDGET_MS * 2);
  }, 120_000);
});

describe('the linear readers give what the regexes they replace gave', () => {
  const RUNS = 4000;

  it.each([
    [/read\s+(the\s+|a\s+)?file.*before\s+(edit|modif|chang)/i, [/read\s+(the\s+|a\s+)?file/i, /before\s+(edit|modif|chang)/i]],
    [/read.*before.*edit/i, [/read/i, /before/i, /edit/i]],
    [/before\s+implement\w+.*\b(plan|outline|design)\b/i, [/before\s+implement\w+/i, /\b(plan|outline|design)\b/i]],
    [
      /never\s+.*(print|commit|log|expose)\s+.*(secret|password|token|key|credential)/i,
      [/never\s+/i, /(print|commit|log|expose)\s+/i, /(secret|password|token|key|credential)/i],
    ],
    [
      /do\s+not\s+.*(print|commit|log|expose)\s+.*(secret|password|token|key|credential)/i,
      [/do\s+not\s+/i, /(print|commit|log|expose)\s+/i, /(secret|password|token|key|credential)/i],
    ],
    [/supabase\s+service\s+role\s+key.*server-side/i, [/supabase\s+service\s+role\s+key/i, /server-side/i]],
    [/read\s+.*\.promptci\s+before/i, [/read\s+/i, /\.promptci\s+before/i]],
    [READ_REPORTS_FIRST_RE, READ_REPORTS_FIRST_PARTS],
    [INSPECT_REPORTS_FIRST_RE, INSPECT_REPORTS_FIRST_PARTS],
    [/check\s+.*\.promptci\s+before/i, [/check\s+/i, /\.promptci\s+before/i]],
    [/\bunity\b.*\b(lts|editor|hub|engine)\b/i, [/\bunity\b/i, /\b(lts|editor|hub|engine)\b/i]],
    [/instantiate\b.*monobehaviour/i, [/instantiate\b/i, /monobehaviour/i]],
    [/avoid\b.*update/i, [/avoid\b/i, /update/i]],
  ] as const)('%s', (regex, parts) => {
    const matcher = inOrderOnOneLine(...parts);
    const words = (regex.source.match(/[a-z.-]{2,}/gi) ?? []).map((w) => w.replace(/\\/g, ''));
    const pool = [...words, ' ', '  ', '\n', '\r', '\u2028', '\t', 'x', '.', 'the ', 'a ', 'file ', 'implementing', '_'];
    const next = generator(0x5eed + regex.source.length);
    for (let n = 0; n < RUNS; n++) {
      const text = randomText(pool, 12, next);
      const found = regex.exec(text);
      expect(matcher.test(text), JSON.stringify(text)).toBe(found !== null);
      expect(matcher.firstIndex(text), JSON.stringify(text)).toBe(found ? found.index : -1);
      expect(matchEvidence(text, regex, 'L', 120, matcher)).toBe(matchEvidence(text, regex, 'L'));
    }
  });

  it('the "Never" label over a list', () => {
    const before = /^\s*(?:[-*+]\s+|#{1,6}\s+)?(?:\*\*|__)?(?:never|do\s+not|don['’]t)(?:\*\*|__)?\s*:?\s*(?:\*\*|__)?\s*:?\s*$/i;
    const pool = ['never', 'Never', 'do', 'not', "don't", '**', '__', ':', ' ', '  ', '\t', '- ', '# ', '* ', 'x', '\n'];
    const next = generator(0x443);
    for (let n = 0; n < RUNS * 10; n++) {
      const text = randomText(pool, 8, next);
      expect(NEVER_LABEL_RE.test(text), JSON.stringify(text)).toBe(before.test(text));
    }
  });

  const LINK_POOL = ['[', ']', '(', ')', 'a', ' ', '\n', ':', '\t', '!', '\r', '](', '[a]', '(b)', '^'];

  it('sentences and colon clauses (#436)', () => {
    const regex = /[^.!?;:]+(?:[.!?;:]+(?=\s|$)|$)/g;
    const pool = ['.', '!', '?', ';', ':', ' ', '\n', '\t', '\u2028', '\u00a0', 'a', 'x.md', 'docs/a', '..', '. ', ': '];
    const next = generator(0x436c);
    for (let n = 0; n < RUNS; n++) {
      const text = randomText(pool, 14, next);
      expect(clauseMatches(text), JSON.stringify(text)).toEqual(text.match(regex));
    }
    const started = performance.now();
    expect(clauseMatches('a/'.repeat(SIZE / 4) + 'x.md')).toEqual(['md']);
    expect(clauseMatches('a.b'.repeat(SIZE / 4) + ' c')).toEqual(['b c']);
    expect(performance.now() - started).toBeLessThan(DETECTOR_BUDGET_MS);
  });

  it('markdown links', () => {
    const next = generator(0x11a4);
    for (let n = 0; n < RUNS; n++) {
      const text = randomText(LINK_POOL, 14, next);
      const expected = [...text.matchAll(/\[(?:[^\]]*)\]\(([^)]+)\)/g)].map((m) => ({ index: m.index, text: m[0], target: m[1] }));
      expect(markdownLinks(text), JSON.stringify(text)).toEqual(expected);
    }
  });

  it('skill file references: link targets and code spans, fenced link syntax left out', () => {
    // What extractFileRefs gave when it read links with the regex (#436 review): the same
    // refs on the same lines, first mention of a path wins.
    const viaRegex = (content: string): Array<{ ref: string; line: number }> => {
      const refs: Array<{ ref: string; line: number }> = [];
      const seen = new Set<string>();
      const lines = content.split(/\r?\n/);
      let fence = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const marker = line.startsWith(FENCE);
        if (marker) fence = !fence;
        if (fence || marker) continue;
        for (const m of line.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
          const target = m[1]!.split(/\s+/)[0]!.replace(/^<|>$/g, '');
          if (!/^[\w./-]+\/[\w.-]+\.[a-z]{1,6}$/.test(target) || target.includes('..') || target.startsWith('//')) continue;
          if (seen.has(target)) continue;
          seen.add(target);
          refs.push({ ref: target, line: i + 1 });
        }
      }
      return refs;
    };
    const pool = ['[', ']', '(', ')', '](', '[a]', '(docs/a.md)', '(scripts/b.py)', 'docs/c.md', ' ', '\n', '!', '<', '>', 'x', FENCE + '\n'];
    const next = generator(0x33c6);
    for (let n = 0; n < RUNS; n++) {
      const text = randomText(pool, 14, next);
      expect(extractFileRefs(text), JSON.stringify(text)).toEqual(viaRegex(text));
    }
  });

  it('skill file references on one long line of "[" and of "[](("', () => {
    for (const unit of ['[', '[]((', '[a](', '[](( ' + BT]) {
      const text = oneLine(unit);
      const started = performance.now();
      expect(extractFileRefs(text)).toEqual([]);
      expect(performance.now() - started, JSON.stringify(unit)).toBeLessThan(DETECTOR_BUDGET_MS);
    }
  });

  it('markdown links with a link in the label', () => {
    const next = generator(0x22b5);
    for (let n = 0; n < RUNS; n++) {
      const text = randomText(LINK_POOL, 14, next);
      const expected = [...text.matchAll(/\[(?:[^\]]|\]\([^)]*\))*\]\(([^)]+)\)/g)].map((m) => ({
        index: m.index,
        text: m[0],
        target: m[1],
      }));
      expect(nestedMarkdownLinks(text), JSON.stringify(text)).toEqual(expected);
    }
  });

  it('link targets: inline link destinations and bare URLs', () => {
    // The pattern duplicates.ts read link targets with before #440's review (js/polynomial-redos).
    const regex = /\]\(\s*<?([^)\s>]+)(?:>|\s[^)]*)?\)|\bhttps?:\/\/[^\s)>\]]+/g;
    const pool = [...LINK_POOL, '<', '>', '](<', '>)', 'http://', 'https://', 'http', 's', '/', 'b.md', '_', '"t"', '\u2028', '\u00a0'];
    const next = generator(0x44d7);
    for (let n = 0; n < RUNS * 5; n++) {
      const text = randomText(pool, 14, next);
      const expected = [...text.matchAll(regex)].map((m) => m[1] ?? m[0]);
      expect(linkTargets(text), JSON.stringify(text)).toEqual(expected);
    }
  });

  it('link targets as written in instruction files', () => {
    expect(linkTargets('See [the guide](docs/guide.md) and [setup](<docs/set up.md>), or https://example.com/a?b=1.')).toEqual([
      'docs/guide.md',
      'docs/set',
      'https://example.com/a?b=1.',
    ]);
    expect(linkTargets('[a]( ./a.md "Title") [b](<b.md>) (https://example.com/x) xhttp://no.example')).toEqual([
      './a.md',
      'b.md',
      'https://example.com/x',
    ]);
  });

  it('link targets on one long line of unclosed links', () => {
    for (const unit of ['](!', '](!\t', '](<', '](a ', '](a>', '](', '] (', 'http://', 'https://a ', '](http://a ']) {
      const text = oneLine(unit).repeat(4);
      const started = performance.now();
      const found = linkTargets(text);
      expect(performance.now() - started, JSON.stringify(unit)).toBeLessThan(DETECTOR_BUDGET_MS);
      // Nothing closes a link, so only bare URLs are found.
      expect(found.every((target) => target.startsWith('http')), JSON.stringify(unit)).toBe(true);
    }
  });

  it('link reference definitions', () => {
    const next = generator(0x33c6);
    const pool = [...LINK_POOL, '   ', '  ', 'b.md', '\u2028'];
    for (let n = 0; n < RUNS; n++) {
      const text = randomText(pool, 14, next);
      const expected = [...text.matchAll(/^[ \t]{0,3}\[[^\]]+\]:\s*(\S+)/gm)].map((m) => ({ index: m.index, text: m[0], target: m[1] }));
      expect(linkReferenceDefinitions(text), JSON.stringify(text)).toEqual(expected);
    }
  });

  it('the file a line asks to create', () => {
    const regex = new RegExp(
      '\\b(?:create|add|generate|scaffold|place|put|save|make)\\s+(?:a\\s+|an\\s+|the\\s+|your\\s+|this\\s+|new\\s+)*' +
        '(?:file|workflow|config(?:uration)?|script|action|manifest|template|module|component)\\b[^.\\n]*?' +
        '\\b(?:named|called|at|as|in|to|like)\\s+[' + BT + '\'"(]*([^\\s' + BT + '\'"()]+)',
      'i',
    );
    const pool = ['create ', 'add ', 'a ', 'the ', 'new ', 'file', 'files', 'config', 'configuration', ' named ', ' at ', 'in', ' ', '.', '\n', 'x.yml', BT, '"', '(', 'make', 'component', 'to '];
    const next = generator(0x44d7);
    for (let n = 0; n < RUNS; n++) {
      const text = randomText(pool, 12, next);
      expect(creationTarget(text), JSON.stringify(text)).toBe(regex.exec(text)?.[1]);
    }
  });

  it('dated TODOs in HTML comments', () => {
    const regex = /<!--(?:(?!-->)[\s\S])*?\b(TODO|FIXME|WORKAROUND|HACK|NOTE)\b(?:(?!-->)[\s\S])*?\(\s*(\d{4})[-–\d]/gi;
    const pool = ['<!--', '-->', 'TODO', 'note', 'NOTES', '(', '2022', '-', '–', ' ', '\n', 'x', '1', '>', '<!', '--'];
    const next = generator(0x55e8);
    for (let n = 0; n < RUNS; n++) {
      const text = randomText(pool, 14, next);
      const expected = [...text.matchAll(regex)].map((m) => ({ match: m[0], keyword: m[1], year: m[2] }));
      expect(htmlCommentDatedTodos(text), JSON.stringify(text)).toEqual(expected);
    }
  });

  it('a script mention scoped by a cd chain or a workspace flag', () => {
    const CD_CHAIN_BEFORE_RE = /\bcd\s+\S+\s*&&\s*(?:[^&;|\n]*&&\s*)*$/;
    const SCOPE_FLAG_RE = /(?:^|\s)(?:--filter\b|-F\b|--cwd\b|-C\b|--prefix\b|--dir\b|-w\b|--workspaces?\b|-ws\b|-r\b|--recursive\b)/;
    const SEPARATOR_RE = new RegExp('&&|\\|\\||;|\\||' + BT + '|,\\s|\\.\\s|\\bthen\\b');
    const oracle = (content: string, matchStart: number, matchEnd: number): boolean => {
      const lineStart = content.lastIndexOf('\n', matchStart - 1) + 1;
      if (CD_CHAIN_BEFORE_RE.test(content.slice(lineStart, matchStart))) return true;
      const newline = content.indexOf('\n', matchEnd);
      const after = content.slice(matchEnd, newline === -1 ? undefined : newline);
      return SCOPE_FLAG_RE.test(after.split(SEPARATOR_RE)[0]!);
    };
    const mention = /\b(npm|yarn|pnpm|bun)[ \t\u00a0]+(run(?:-script)?(?:[ \t\u00a0]+|[ \t\u00a0]*\r?\n[ \t\u00a0]*))?([a-z0-9][a-z0-9:_-]*)\b/gi;
    const pool = ['cd', 'cd ', ' ', '&', '&&', ';', '|', 'x', 'npm run b', 'pnpm b', ' -w', ' -r', '--filter', ',', '.', ', ', '. ', 'then', '\n', BT, 'acd', '\t', '\r', '-'];
    const next = generator(0x66f9);
    for (let n = 0; n < RUNS * 2; n++) {
      const text = randomText(pool, 16, next);
      const scoped = scopedInvocationTester(text);
      for (const m of text.matchAll(mention)) {
        const end = m.index + m[0].length;
        expect(scoped(m.index, end), JSON.stringify({ text, at: m.index })).toBe(oracle(text, m.index, end));
      }
    }
  });

  it('heading chains and nearest headings', () => {
    const pool = ['# A', '## B', '### C', '#### D', 'Title', '===', '---', '- item', '> quote', '', 'text', FENCE, '    # indented'];
    const next = generator(0x7a0a);
    for (let n = 0; n < 1500; n++) {
      const content = Array.from({ length: 1 + (next() % 14) }, () => pool[next() % pool.length]).join('\n');
      const s = lineStructure(content);
      // The walk the index replaced, kept as the oracle.
      const level = (i: number): number | undefined => {
        if (i < 1 || i > s.lines.length || s.inFence[i - 1]) return undefined;
        const text = s.lines[i - 1]!;
        const atx = /^ {0,3}(#{1,6})(?:\s|$)/.exec(text);
        if (atx) return atx[1]!.length;
        if (text.trim() === '' || /^\s*(?:[-*+]|\d+[.)])\s/.test(text) || /^\s*>/.test(text)) return undefined;
        const below = s.lines[i];
        if (below === undefined || s.inFence[i]) return undefined;
        const underline = /^ {0,3}(=+|-{2,})\s*$/.exec(below);
        return underline ? (underline[1]!.startsWith('=') ? 1 : 2) : undefined;
      };
      for (let line = 0; line <= s.lines.length + 1; line++) {
        const chain: number[] = [];
        let lowest = 7;
        for (let i = Math.min(line, s.lines.length); i >= 1 && lowest > 1; i--) {
          const l = level(i);
          if (l !== undefined && l < lowest) {
            chain.push(i);
            lowest = l;
          }
        }
        expect(headingChain(s, line), JSON.stringify({ content, line })).toEqual(chain);
        expect(nearestHeading(s, line), JSON.stringify({ content, line })).toBe(chain[0]);
      }
    }
  });

  it('HTML comment lines and range lookups', () => {
    const pool = ['<!--', '-->', ' ', '\n', 'x', BT, FENCE + '\n'];
    const next = generator(0x8b1b);
    for (let n = 0; n < RUNS; n++) {
      const content = randomText(pool, 14, next);
      const ranges = htmlCommentRanges(content);
      let start = 0;
      const expected = content.split('\n').map((line) => {
        const end = start + line.length;
        const hit = ranges.some(([a, b]) => a < end + 1 && b > start);
        start = end + 1;
        return hit;
      });
      expect(htmlCommentLines(content), JSON.stringify(content)).toEqual(expected);
      for (let offset = 0; offset <= content.length; offset++) {
        expect(inRanges(ranges, offset)).toBe(ranges.some(([a, b]) => offset >= a && offset < b));
      }
    }
  });

  it('line numbers and line starts', () => {
    const next = generator(0x9c2c);
    for (let n = 0; n < 500; n++) {
      const content = randomText(['\n', 'a', '\r', ' '], 20, next);
      const lineOf = lineNumberIndex(content);
      const startOf = lineStartIndex(content);
      for (let offset = 0; offset <= content.length; offset++) {
        expect(lineOf(offset)).toBe(content.slice(0, offset).split('\n').length);
        // lastIndexOf reads a negative start as 0, so at offset 0 of a file opening with a newline the
        // expression says 1; it only ever runs at a word, never there.
        if (offset > 0 || content[0] !== '\n') expect(startOf(offset)).toBe(content.lastIndexOf('\n', offset - 1) + 1);
      }
    }
  });

  it('section and paragraph normalization', () => {
    // The chains before pcic-1ik0.25, whose list-marker patterns ran across blank lines.
    const oldSection = (text: string) =>
      text
        .toLowerCase()
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/^[\s]*[-*+]\s+/gm, '')
        .replace(/^[\s]*\d+\.\s+/gm, '')
        .replace(/\s+/g, ' ')
        .trim();
    const oldParagraph = (text: string) =>
      text
        .toLowerCase()
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/^[\s]*[-*+]\s+/gm, '')
        .replace(/^[\s]*\d+[.)]\s+/gm, '')
        .replace(/\s+/g, ' ')
        .trim();
    const pool = ['- ', '* ', '+ ', '1. ', '2) ', '-', ' ', '  ', '\t', '\n', '\r\n', '\r', '\u2028', '\u00a0', 'x', 'Word', '## ', '#'];
    const next = generator(0xad3d);
    for (let n = 0; n < RUNS * 2; n++) {
      const text = randomText(pool, 14, next);
      expect(normalizeSection(text), JSON.stringify(text)).toBe(oldSection(text));
      expect(normalizeParagraph(text), JSON.stringify(text)).toBe(oldParagraph(text));
    }
  });

  it('evidence past the quoting window', () => {
    const regex = /read\s+.*\.promptci\s+before/i;
    const matcher = inOrderOnOneLine(/read\s+/i, /\.promptci\s+before/i);
    for (const filler of [1_900, 2_100, 5_000]) {
      const text = '# Rules\n\nRead ' + 'x '.repeat(filler / 2) + ' .promptci before editing source code files.\n';
      expect(matchEvidence(text, regex, 'L', 120, matcher), String(filler)).toBe(matchEvidence(text, regex, 'L'));
    }
    const twice = 'Read .promptci before you start. ' + 'x '.repeat(1_500) + 'and read .promptci before you stop.';
    expect(matchEvidence(twice, regex, 'L', 120, matcher)).toBe(matchEvidence(twice, regex, 'L'));
  });

  it('evidence quotes the same text as the plain regex', () => {
    const text = 'Intro.\nPlease read the latest report before you look at the source code.\n';
    const regex = READ_REPORTS_FIRST_RE;
    const matcher = inOrderOnOneLine(...READ_REPORTS_FIRST_PARTS);
    expect(matchEvidence(text, regex, 'Reports first', 120, matcher)).toBe(matchEvidence(text, regex, 'Reports first'));
    expect(firstMatch(text, regex)).toBe('read the latest report before you look at the source code');
  });
});

describe('checkMissingScripts on one long line of commands (pcic-1ik0.26)', () => {
  it('a 120 KB line of distinct "pnpm run" mentions reads in linear time', () => {
    const line = distinct((i) => 'pnpm run s' + i + ' ');
    const scoped = scopedInvocationTester(line);
    const start = performance.now();
    let count = 0;
    for (const m of line.matchAll(/\bpnpm run (s\d+)\b/g)) {
      expect(scoped(m.index, m.index + m[0].length)).toBe(false);
      count++;
    }
    expect(count).toBeGreaterThan(5_000);
    expect(performance.now() - start).toBeLessThan(DETECTOR_BUDGET_MS);
  });
});

describe('config-mismatch with every config it reads present (#610)', () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  });

  /** A repository with each config the check compares against, so every reader runs. */
  function configRepo(claude: string, extra: Record<string, string> = {}): string {
    const root = makeTempRepo('promptci-hostile-config-');
    roots.push(root);
    writeFile(root, 'CLAUDE.md', claude);
    writeFile(root, '.prettierrc', '{ "tabWidth": 2, "singleQuote": true, "semi": false }\n');
    writeFile(root, '.editorconfig', 'root = true\n\n[*]\nindent_style = space\nindent_size = 2\n');
    writeFile(root, 'tsconfig.json', '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } } }\n');
    writeFile(root, '.env.example', 'DATABASE_URL=\nAPI_TOKEN=\n');
    writeFile(root, 'src/index.ts', 'export {}\n');
    writeFile(root, 'package.json', JSON.stringify({ name: 'x', scripts: { dev: 'vite --port 3000' }, jest: { coverageThreshold: { global: { lines: 80 } } } }));
    for (const [rel, body] of Object.entries(extra)) writeFile(root, rel, body);
    return root;
  }

  const SHAPES: Array<[label: string, claude: string, extra?: Record<string, string>]> = [
    ['one line of "Use 4-space indentation, not tabs. "', oneLine('Use 4-space indentation, not tabs. ')],
    ['one line of "indent spaces tabs not " with no stop', oneLine('indent spaces tabs not ')],
    ['lines of distinct indentation rules', manyLines((i) => '- Use ' + (i % 9) + '-space indentation.')],
    ['lines of quote rules', manyLines((i) => '- Use ' + (i % 2 ? 'single' : 'double') + ' quotes, not ' + (i % 2 ? 'double' : 'single') + ' quotes.')],
    ['lines of semicolon rules', manyLines((i) => (i % 2 ? '- Always use semicolons.' : '- Omit semicolons.'))],
    ['lines of distinct dev-server ports', manyLines((i) => '- The dev server runs on port ' + (1000 + i) + '.')],
    ['one line of "localhost:" with no port', oneLine('localhost:')],
    ['lines of distinct coverage gates', manyLines((i) => '- CI fails if line coverage drops below ' + (i % 100) + '%.')],
    ['one line of "coverage 9% must "', oneLine('coverage 9% must ')],
    ['lines of distinct aliases', manyLines((i) => '- Import through the ' + BT + '~a' + i + '/' + BT + ' alias.')],
    ['lines of near-miss variables', manyLines((i) => '- Set the ' + BT + 'DATABSE_UR' + String.fromCharCode(65 + (i % 26)) + BT + ' environment variable.')],
    ['one line of code spans of variable names', oneLine(BT + 'DATABSE_URL' + BT + ' env ')],
    ['a config of deeply nested braces', '- Use 4-space indentation.\n', { 'prettier.config.js': 'module.exports = ' + '{a:'.repeat(20_000) + '1' + '}'.repeat(20_000) + ';\n' }],
    ['a config of one long unclosed string', '- Use 4-space indentation.\n', { 'prettier.config.js': 'module.exports = { tabWidth: "' + 'x'.repeat(SIZE) + '\n' }],
    ['a config of thousands of spreads', '- Use 4-space indentation.\n', { 'prettier.config.js': 'module.exports = {' + '...a,'.repeat(SIZE / 5) + '};\n' }],
    ['an EditorConfig of thousands of sections', '- Use 4-space indentation.\n', { '.editorconfig': manyLines((i) => '[*.{js,ts' + i + '}]\nindent_size = ' + (i % 8)) }],
    ['a vitest config of thousands of thresholds keys', '- CI fails if line coverage drops below 95%.\n', { 'vitest.config.ts': 'export default {' + manyLines((i) => 'thresholds: { lines: ' + (i % 100) + ' },') + '};\n' }],
    [
      'an .env.example of thousands of near names',
      manyLines((i) => '- Set the ' + BT + 'DATABSE_URL' + (i % 10) + BT + ' variable.'),
      { '.env.example': manyLines((i) => 'DATABASE_URL' + i + '=') },
    ],
    // Config files whose readers put two runs of spaces side by side.
    ['a tox.ini and setup.cfg of blank lines', '- CI fails if line coverage drops below 95%.\n', { 'tox.ini': '\n'.repeat(SIZE * 2), 'setup.cfg': ' \n'.repeat(SIZE) }],
    ['a pyproject.toml of blank lines before fail_under', '- CI fails if line coverage drops below 95%.\n', { 'pyproject.toml': '[tool.coverage.report]\n' + ' \n'.repeat(SIZE) + 'fail_under = 80\n' }],
    ['an .env.example line of spaces with no "="', '- Set the ' + BT + 'DATABSE_URL' + BT + ' variable.\n', { '.env.example': 'DATABASE_URL=\n#' + ' '.repeat(SIZE * 2) + 'x\n' }],
    ['an EditorConfig line of spaces with no "="', '- Use 4-space indentation.\n', { '.editorconfig': '[*]\na' + ' '.repeat(SIZE * 2) + 'b\n' }],
    ['a YAML .prettierrc line of spaces', '- Use 4-space indentation.\n', { '.prettierrc': 'tabWidth: a' + ' '.repeat(SIZE * 2) + 'b\n' }],
    // Each distinct near-miss name that the repository does use is one more search of every file.
    [
      'hundreds of near-miss names the source uses',
      manyLines((i) => '- Set the ' + BT + 'SERVICE_TOKEN_' + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + ((i / 26) % 26 | 0)) + 'X' + BT + ' variable.'),
      {
        '.env.example': manyLines((i) => 'SERVICE_TOKEN_' + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + ((i / 26) % 26 | 0)) + '=').slice(0, 20_000),
        ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => ['src/m' + i + '.ts', 'export const a = 1;\n'.repeat(500) + 'SERVICE_TOKEN_AAX SERVICE_TOKEN_BAX\n'])),
      },
    ],
  ];

  it.each(SHAPES)('%s', async (_label, claude, extra) => {
    const context = await buildRepoContext({ repoPath: configRepo(claude, extra) });
    const detector = DETECTORS.find((d) => d.id === 'config-mismatch')!;
    const start = performance.now();
    const issues = detector.run(context);
    expect(performance.now() - start).toBeLessThan(DETECTOR_BUDGET_MS);
    // One finding per setting per file, however many statements trigger it.
    expect(issues.length).toBeLessThanOrEqual(7);
    for (const issue of issues) expect(issue.evidence.length).toBeLessThanOrEqual(10);
  }, 120_000);
});
