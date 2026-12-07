/**
 * #282: Ruby framework pack.
 *
 * Fixtures: examples/fixture-ruby-pack (triggers every rule) and
 * examples/fixture-ruby-pack-clean (must stay clean).
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectRuby } from '../src/frameworks/ruby.js';
import { buildRepoContext } from '../src/repo-context.js';
import { scan } from '../src/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-ruby-'));
  tmpDirs.push(root);
  for (const [p, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), body);
  }
  return root;
}

async function issues(files: Record<string, string>) {
  return detectRuby(await buildRepoContext({ repoPath: repo(files) }));
}
async function ids(files: Record<string, string>): Promise<string[]> {
  return (await issues(files)).map((i) => i.id).sort();
}

const GEMFILE = (ruby?: string) => `source 'https://rubygems.org'\n${ruby ? `ruby '${ruby}'\n` : ''}gem 'rake'\n`;
const OK = 'Run `bundle exec rake test` before finishing.\n';

describe('Ruby pack fixtures (#282)', () => {
  it('fixture-ruby-pack reports the missing test command and the version below the Gemfile floor', async () => {
    const found = detectRuby(await buildRepoContext({ repoPath: path.join(EXAMPLES, 'fixture-ruby-pack') }));
    expect(found.map((i) => i.id).sort()).toEqual(['ruby-missing-test-commands', 'ruby-version-mismatch']);
    expect(found.find((i) => i.id === 'ruby-missing-test-commands')!.recommendation).toContain('bundle exec rspec');
    const version = found.find((i) => i.id === 'ruby-version-mismatch')!;
    expect(version.summary).toBe('Instructions mention Ruby 3.1, but Gemfile declares Ruby ≥3.3.');
    expect(version.locations[0]!.startLine).toBe(5);
  });

  it('fixture-ruby-pack-clean produces no pack finding and no missing-setup finding', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-ruby-pack-clean') });
    expect(report.issues.filter((i) => i.id.startsWith('ruby-'))).toEqual([]);
    expect(report.issues.filter((i) => i.title === 'No setup or validation commands found')).toEqual([]);
  });
});

describe('detectRuby (#282)', () => {
  it('is off without a root Gemfile, whatever the prose says', async () => {
    expect(await ids({ 'AGENTS.md': 'Uses Ruby 2.7 and Ruby on Rails.\n' })).toEqual([]);
  });

  it.each(['`bin/rails test`', '`bundle exec rspec spec/models`', 'Run rspec before finishing.', '`rake spec`', '`bundle exec rake`'])(
    'accepts %s as a test command',
    async (text) => {
      expect(await ids({ Gemfile: GEMFILE(), 'AGENTS.md': `${text}\n` })).toEqual([]);
    },
  );

  it('recommends bin/rails test when bin/rails exists', async () => {
    const [issue] = await issues({ Gemfile: GEMFILE(), 'bin/rails': '#!/usr/bin/env ruby\n', 'AGENTS.md': '# Rules\n' });
    expect(issue!.recommendation).toContain('bin/rails test');
  });

  it('compares .ruby-version as a pin at major.minor, ignoring a ruby- prefix and the patch', async () => {
    const base = { Gemfile: GEMFILE(), '.ruby-version': 'ruby-3.3.4\n' };
    expect(await ids({ ...base, 'AGENTS.md': `Ruby 3.3.1 is required. ${OK}` })).toEqual([]);
    expect(await ids({ ...base, 'AGENTS.md': `Ruby 3.4 is required. ${OK}` })).toEqual(['ruby-version-mismatch']);
  });

  it('prefers .ruby-version over the Gemfile directive', async () => {
    expect(
      await ids({ Gemfile: GEMFILE('3.2.0'), '.ruby-version': '3.3.0\n', 'AGENTS.md': `Ruby 3.3. ${OK}` }),
    ).toEqual([]);
  });

  it('reads an exact Gemfile version as a pin and a range as a floor', async () => {
    expect(await ids({ Gemfile: GEMFILE('3.2.2'), 'AGENTS.md': `Ruby 3.3. ${OK}` })).toEqual(['ruby-version-mismatch']);
    expect(await ids({ Gemfile: GEMFILE('>= 3.2'), 'AGENTS.md': `Ruby 3.4. ${OK}` })).toEqual([]);
    expect(await ids({ Gemfile: GEMFILE('>= 3.2'), 'AGENTS.md': `Ruby 3.1. ${OK}` })).toEqual(['ruby-version-mismatch']);
  });

  it('accepts any agreeing mention, and ignores "Ruby on Rails 7"', async () => {
    expect(await ids({ Gemfile: GEMFILE('~> 3.3.0'), 'AGENTS.md': `Moved from Ruby 2.7 to Ruby 3.3. ${OK}` })).toEqual([]);
    expect(await ids({ Gemfile: GEMFILE('~> 3.3.0'), 'AGENTS.md': `Ruby on Rails 7. ${OK}` })).toEqual([]);
  });

  it('reads "Ruby 3.2+" and "Ruby 3.2 or later" as minimums', async () => {
    const pin = { Gemfile: GEMFILE(), '.ruby-version': '3.3.4\n' };
    expect(await ids({ ...pin, 'AGENTS.md': `Ruby 3.2+. ${OK}` })).toEqual([]);
    expect(await ids({ ...pin, 'AGENTS.md': `Ruby 3.2 or later. ${OK}` })).toEqual([]);
    expect(await ids({ ...pin, 'AGENTS.md': `Ruby 3.4+. ${OK}` })).toEqual(['ruby-version-mismatch']);
    expect(await ids({ Gemfile: GEMFILE('>= 3.3'), 'AGENTS.md': `Ruby 3.1 or newer. ${OK}` })).toEqual([]);
  });

  it('does not compare when the project declares no Ruby version', async () => {
    expect(await ids({ Gemfile: GEMFILE(), 'AGENTS.md': `Ruby 2.5. ${OK}` })).toEqual([]);
  });
});
