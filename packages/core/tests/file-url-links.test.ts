/**
 * `file://` links (src/file-url-links.ts): one finding per instruction file carries the edit for
 * every link whose path, after the checkout folder, is in the repository. A link that could be
 * into another repository is left as it is.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { applyFixRecipe, isRepairable } from '../src/fix-engine.js';
import { MAX_FILE_URL_EDITS, fileUrlSegments } from '../src/file-url-links.js';
import type { PromptCiIssue } from '../src/types.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

const tempRepos: string[] = [];
afterEach(() => {
  for (const dir of tempRepos.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function repoWith(files: Record<string, string>): string {
  const repo = makeTempRepo('promptci-file-url-');
  tempRepos.push(repo);
  for (const [rel, content] of Object.entries(files)) writeFile(repo, rel, content);
  return repo;
}

async function urlFindings(repo: string): Promise<PromptCiIssue[]> {
  const { issues } = await scan({ checks: DEAD_REF_CHECKS, repoPath: repo, projectType: 'typescript' });
  return issues.filter((i) => /^Broken file:\/\/ links?$/.test(i.title));
}

/** `text` as the instruction file `rel` after every repairable `file://` finding is applied. */
async function fixed(text: string, files: string[], rel = 'AGENTS.md'): Promise<string> {
  const repo = repoWith({ ...Object.fromEntries(files.map((f) => [f, 'x\n'])), [rel]: text });
  for (const issue of await urlFindings(repo)) {
    expect(isRepairable(issue)).toBe(true);
    for (const change of await applyFixRecipe(issue, repo)) fs.writeFileSync(change.filePath, change.newContent, 'utf-8');
  }
  return fs.readFileSync(path.join(repo, rel), 'utf-8');
}

const url = (p: string): string => `file:///Users/ana/shop/${p}`;

describe('fixtures', () => {
  const FIXTURE = path.join(EXAMPLES, 'fixture-file-url-links');

  it('repairs every link of the file with one unscored finding', async () => {
    const findings = await urlFindings(FIXTURE);
    expect(findings).toHaveLength(1);
    const [finding] = findings;
    expect(finding!.autoApplySafe).toBe(true);
    expect(finding!.tags).toContain('unscored');
    const [change] = await applyFixRecipe(finding!, FIXTURE);
    const [text, sample] = change!.newContent.split('```md');
    expect(text).not.toContain('file://');
    expect(text).toContain('[src/jobs](./src/jobs/) and their [index](./src/jobs/index.ts#L1)');
    expect(text).toContain('    - [invoice.php](./views/invoice.php)');
    expect(text!.match(/\(\.\/docs\/setup\.md\)/g)).toHaveLength(2);
    expect(sample).toContain('file:///Users/ana/work/invoices/src/index.ts');
  });

  it('is done after the fix: a second scan has nothing left to repair', async () => {
    const copy = makeTempRepo('promptci-file-url-');
    tempRepos.push(copy);
    fs.cpSync(FIXTURE, copy, { recursive: true });
    for (const change of await applyFixRecipe((await urlFindings(copy))[0]!, copy)) fs.writeFileSync(change.filePath, change.newContent);
    const { issues } = await scan({ checks: DEAD_REF_CHECKS, repoPath: copy, projectType: 'typescript' });
    // The fenced sample is still reported as any reference is, with no edit.
    expect(issues.filter((i) => i.id.startsWith('dead-ref-')).map((i) => [i.title, isRepairable(i)])).toEqual([['Broken file reference: index.ts', false]]);
  });

  it('leaves links into other repositories alone', async () => {
    const clean = path.join(EXAMPLES, 'fixture-file-url-links-clean');
    const { issues } = await scan({ checks: DEAD_REF_CHECKS, repoPath: clean, projectType: 'typescript' });
    expect(issues.filter((i) => i.id.startsWith('dead-ref-') && isRepairable(i))).toEqual([]);
    expect(await urlFindings(clean)).toEqual([]);
  });

  it('is off by default, like the check it belongs to', async () => {
    const { issues } = await scan({ repoPath: FIXTURE, projectType: 'typescript' });
    expect(issues.filter((i) => i.id.startsWith('dead-ref-'))).toEqual([]);
  });
});

describe('what is rewritten', () => {
  it('a name that several files carry, when two links agree on the checkout folder', async () => {
    const text = `[a](${url('a/README.md')}) [b](${url('b/README.md')})\n`;
    expect(await fixed(text, ['a/README.md', 'b/README.md'])).toBe('[a](./a/README.md) [b](./b/README.md)\n');
  });

  it('links from an instruction file in a subdirectory', async () => {
    const text = `[a](${url('web/src/a.ts')})\n[r](${url('README.md')})\n`;
    expect(await fixed(text, ['web/src/a.ts', 'README.md'], 'web/AGENTS.md')).toBe('[a](./src/a.ts)\n[r](../README.md)\n');
  });

  it('a repository path written as an address', async () => {
    expect(await fixed('[w](file:///.github/workflows/ci.yml)\n', ['.github/workflows/ci.yml'])).toBe('[w](.github/workflows/ci.yml)\n');
  });

  it('a lone link whose label spells the path', async () => {
    const files = ['src/app.ts', 'lib/app.ts'];
    expect(await fixed(`[\`src/app.ts\`](${url('src/app.ts')})\n`, files)).toBe('[`src/app.ts`](./src/app.ts)\n');
    const unlabelled = `[the app](${url('src/app.ts')})\n`;
    expect(await fixed(unlabelled, files)).toBe(unlabelled);
  });

  it('an escaped checkout folder', async () => {
    const text = '[a](file:///C:/My%20Work/shop/src/a.ts) [b](file:///C:/My%20Work/shop/src/b.ts)\n';
    expect(await fixed(text, ['src/a.ts', 'src/b.ts'])).toBe('[a](./src/a.ts) [b](./src/b.ts)\n');
  });

  it('a file with CRLF line endings, without touching them', async () => {
    const text = `[a](${url('src/a.ts')})\r\n[b](${url('src/b.ts')})\r\n`;
    expect(await fixed(text, ['src/a.ts', 'src/b.ts'])).toBe('[a](./src/a.ts)\r\n[b](./src/b.ts)\r\n');
  });

  it(`at most ${MAX_FILE_URL_EDITS} lines at a time, and the next scan reports the rest`, async () => {
    const names = Array.from({ length: MAX_FILE_URL_EDITS + 3 }, (_, i) => `src/f${i}.ts`);
    const text = `${names.map((n) => `- [f](${url(n)})`).join('\n')}\n`;
    const once = await fixed(text, names);
    expect(once.match(/file:/g)).toHaveLength(3);
    expect(await fixed(once, names)).not.toContain('file:');
  });
});

describe('what is left alone', () => {
  const unchanged = async (text: string, files: string[]): Promise<void> => expect(await fixed(text, files)).toBe(text);

  it('a stale link beside good ones is not matched by a shorter tail', async () => {
    const stale = `[c](${url('old/src/c.ts')})`;
    const out = await fixed(`[a](${url('src/a.ts')}) [b](${url('src/b.ts')}) ${stale}\n`, ['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(out).toBe(`[a](./src/a.ts) [b](./src/b.ts) ${stale}\n`);
  });

  it('a link into a folder of another name, beside an agreed checkout', async () => {
    const other = '[r](file:///Users/ana/billing/README.md)';
    const out = await fixed(`[a](${url('src/a.ts')}) [b](${url('src/b.ts')}) ${other}\n`, ['src/a.ts', 'src/b.ts', 'README.md']);
    expect(out).toContain(other);
    expect(out).toContain('./src/a.ts');
  });

  it('a folder most of whose links are missing here', () =>
    unchanged(
      `${['README.md', 'package.json', 'x/1.ts', 'x/2.ts', 'x/3.ts'].map((f) => `[f](${url(f)})`).join(' ')}\n`,
      ['README.md', 'package.json', 'web/README.md', 'web/package.json'],
    ));

  it('an ignored file, a system path, the file itself and a path that needs escaping', async () => {
    const repo = repoWith({
      '.gitignore': 'local/\n',
      'local/a.md': 'x',
      'local/b.md': 'x',
      'AGENTS.md': `[a](${url('local/a.md')}) [b](${url('local/b.md')})\n`,
    });
    expect(await urlFindings(repo)).toEqual([]);
    await unchanged('[h](file:///etc/hosts)\n', ['etc/hosts', 'x/hosts']);
    await unchanged(`[me](${url('AGENTS.md')})\n`, []);
    await unchanged(`[g](${url('docs/Dev%20Guide.md')})\n`, ['docs/Dev Guide.md']);
  });

  it('a repeated address whose one edit would be over the length the hosted service takes', async () => {
    const link = `[a](${url('src/a.ts')})`;
    await unchanged(`${link} ${'word '.repeat(450)}${link}\n`, ['src/a.ts']);
  });

  it('sample text: a code span, indented code, a comment, and an address that is also in one', async () => {
    const link = `[a](${url('src/a.ts')})`;
    await unchanged(`\`${link}\`\n\n    ${link}\n\n<!-- ${link} -->\n`, ['src/a.ts']);
    await unchanged(`${link} is not \`${link}\`\n`, ['src/a.ts']);
  });
});

describe('a hostile file', () => {
  it('with an encoded NUL in an address does not stop the scan, and the good link is still repaired', async () => {
    const bad = '[b](file:///Users/ana/shop/src/%00.ts)';
    expect(await fixed(`[a](${url('src/a.ts')})\n${bad}\n`, ['src/a.ts'])).toBe(`[a](./src/a.ts)\n${bad}\n`);
  });

  it('is read in bounded time: many links, deep addresses, one long line', async () => {
    const deep = Array.from({ length: 1000 }, (_, i) => `[a](file:///${'d/'.repeat(35)}${i}/x.ts)`);
    const repo = repoWith({ 'd/d/x.ts': 'x', 'AGENTS.md': `${deep.join('\n')}\n${deep.join(' ')}\n` });
    const started = Date.now();
    const { issues } = await scan({ checks: DEAD_REF_CHECKS, repoPath: repo, projectType: 'typescript' });
    expect(issues.length).toBeGreaterThan(500); // the file was read, not skipped for its size
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 30_000);
});

describe('fileUrlSegments', () => {
  it.each([
    ['file:///c:/a/b%20c/d.md#L3', ['a', 'b c', 'd.md']],
    ['file:///c%3A/a/b.md', ['a', 'b.md']],
    ['file:///./.agents/x.md', ['.agents', 'x.md']],
    ['FILE:///a/b.md', ['a', 'b.md']],
  ])('%s', (link, segments) => expect(fileUrlSegments(link)).toEqual(segments));

  it.each(['file:///a/../b.md', 'file:///a/%2e%2e/b.md', 'file:///a%zz', 'file:///', 'https://x/a.md', 'file:///<name>/a.md', 'file:///a/b%00.md', 'file:///a/b%0a.md'])(
    'refuses %s',
    (link) => expect(fileUrlSegments(link)).toBeUndefined(),
  );

  it('refuses an address of absurd depth', () => expect(fileUrlSegments(`file:///${'a/'.repeat(5000)}b.md`)).toBeUndefined());
});
