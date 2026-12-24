import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BASE_POINTER_HOPS,
  DIRECTIVE_FAIL_LEVELS,
  MAX_POINTER_HOPS,
  agentLabel,
  diffDirectiveInventories,
  type DirectiveChange,
  type DirectiveDiff,
  type DirectiveInventory,
} from '../src/directive-inventory.js';
import { checkDirectivesKept, diffDirectivesForChanges, readDirectiveInventory } from '../src/directive-check.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A temporary directory holding `files`. */
function repo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-directives-'));
  made.push(root);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

const inventoryOf = (files: Record<string, string>): Promise<DirectiveInventory> => readDirectiveInventory({ repoPath: repo(files) });

async function diffOf(base: Record<string, string>, head: Record<string, string>): Promise<DirectiveDiff> {
  return diffDirectiveInventories(await inventoryOf(base), await inventoryOf(head));
}

/** The reach of the directive whose text contains `text`, as `agent:reach` words. */
function reachOf(inventory: DirectiveInventory, text: string): string[] {
  const found = inventory.directives.filter((d) => d.text.includes(text));
  expect(found, text).toHaveLength(1);
  return found[0]!.reach.map((r) => `${r.agent}:${r.reach}`);
}

/** The change for the base directive whose text contains `text`. */
function changeOf(diff: DirectiveDiff, text: string): DirectiveChange {
  const found = diff.directives.filter((d) => d.before.text.includes(text));
  expect(found, text).toHaveLength(1);
  return found[0]!;
}

const statuses = (diff: DirectiveDiff): string[] => diff.directives.map((d) => `${d.status} ${d.before.file}:${d.before.line}`);

describe('directive inventory: reach per agent', () => {
  it('reads a root file as always loaded, for the agents that load it', async () => {
    const inventory = await inventoryOf({
      'AGENTS.md': '# Agents\n\n- Never commit secrets.\n',
      'CLAUDE.md': '# Claude\n\n- Prefer small functions.\n',
    });
    expect(inventory.agents).toEqual(['claude-code', 'codex']);
    expect(reachOf(inventory, 'Never commit secrets')).toEqual(['claude-code:not_loaded', 'codex:always']);
    expect(reachOf(inventory, 'Prefer small functions')).toEqual(['claude-code:always', 'codex:not_loaded']);
    expect(inventory.directives.map((d) => d.strength)).toEqual(['strong', 'soft']);
    expect(inventory.incomplete).toEqual([]);
  });

  it('reads AGENTS.md as loaded by Claude Code when no CLAUDE.md exists, and when CLAUDE.md imports it', async () => {
    const alone = await inventoryOf({ 'AGENTS.md': '# Agents\n\n- Never commit secrets.\n' });
    expect(reachOf(alone, 'Never commit secrets')).toEqual(['claude-code:always', 'codex:always']);
    const imported = await inventoryOf({
      'AGENTS.md': '# Agents\n\n- Never commit secrets.\n',
      'CLAUDE.md': '# Claude\n\n@AGENTS.md\n',
    });
    expect(reachOf(imported, 'Never commit secrets')).toEqual(['claude-code:always', 'codex:always']);
  });

  it('reads a subdirectory file as on demand, and says when it loads', async () => {
    const inventory = await inventoryOf({
      'AGENTS.md': '# Agents\n\n- Never commit secrets.\n',
      'services/api/AGENTS.md': '# API\n\n- Keep handlers small.\n',
    });
    const directive = inventory.directives.find((d) => d.text.includes('Keep handlers small'))!;
    expect(directive.reach.map((r) => r.reach)).toEqual(['on_demand', 'on_demand']);
    expect(directive.reach[0]!.how).toBe('loaded when the agent works in services/api/');
  });

  it('follows a Markdown link, an @path mention and a written path to a document, and names the line', async () => {
    const inventory = await inventoryOf({
      'AGENTS.md': [
        '# Agents',
        '',
        'The deploy steps are in [the runbook](docs/runbook.md#deploy).',
        'Style notes: @docs/style.md',
        'Read docs/testing.md when a test fails.',
        '',
      ].join('\n'),
      'docs/runbook.md': '# Runbook\n\n- Never deploy on a Friday.\n',
      'docs/style.md': '# Style\n\n- Use named exports.\n',
      'docs/testing.md': '# Testing\n\n- Always run the linter first.\n',
      'docs/unlinked.md': '# Unlinked\n\n- Never edit generated files.\n',
    });
    const runbook = inventory.directives.find((d) => d.text.includes('Never deploy'))!;
    expect(runbook.file).toBe('docs/runbook.md');
    expect(runbook.reach[1]).toEqual({ agent: 'codex', reach: 'on_demand', how: 'named in AGENTS.md:3', via: { file: 'AGENTS.md', line: 3 }, hops: 1 });
    expect(inventory.directives.find((d) => d.text.includes('Use named exports'))!.reach[1]!.via).toEqual({ file: 'AGENTS.md', line: 4 });
    expect(inventory.directives.find((d) => d.text.includes('run the linter'))!.reach[1]!.via).toEqual({ file: 'AGENTS.md', line: 5 });
    // A document nothing names is not part of the instructions.
    expect(inventory.files.map((f) => f.file)).toEqual(['AGENTS.md', 'docs/runbook.md', 'docs/style.md', 'docs/testing.md']);
  });

  it('does not list a sentence that only sends the reader to a document its line names', async () => {
    const inventory = await inventoryOf({
      'AGENTS.md': [
        '# Agents',
        '',
        '- Never commit secrets.',
        '',
        'Background for "Deploy": [Docs/deploy.md](Docs/deploy.md). Read it when your task touches this area.',
        'Background for "Tasks": [Docs/tasks.md](Docs/tasks.md). It also holds rules that are not repeated here, so read it before you work on this area.',
        'See docs/testing.md when a test fails.',
        'Read the error message before you retry.',
        'Read it twice.',
        '',
      ].join('\n'),
      'Docs/deploy.md': '# Deploy\n\nThe pipeline has three stages.\n',
      'Docs/tasks.md': '# Tasks\n\n- Never push this branch without a review.\n',
      'docs/testing.md': '# Testing\n\nThe suite takes a minute.\n',
    });
    expect(inventory.directives.map((d) => `${d.file}:${d.line} ${d.text}`)).toEqual([
      'AGENTS.md:3 Never commit secrets.',
      // No document is named on these lines, so they are rules like any other.
      'AGENTS.md:8 Read the error message before you retry.',
      'AGENTS.md:9 Read it twice.',
      'Docs/tasks.md:3 Never push this branch without a review.',
    ]);
    expect(inventory.files.map((f) => f.file)).toEqual(['AGENTS.md', 'Docs/deploy.md', 'Docs/tasks.md', 'docs/testing.md']);
  });

  it('does not follow a path written inside a code fence, a URL or a path outside the repository', async () => {
    const inventory = await inventoryOf({
      'AGENTS.md': '# Agents\n\n```bash\ncat docs/fenced.md\n```\n\nSee https://example.com/docs/remote.md and ../outside.md.\n',
      'docs/fenced.md': '- Never deploy on a Friday.\n',
      'docs/remote.md': '- Never push to main.\n',
    });
    expect(inventory.files.map((f) => f.file)).toEqual(['AGENTS.md']);
  });

  /** AGENTS.md names docs/d1.md, which names d2.md, and so on to `depth`. Each document holds one rule. */
  const chain = (depth: number, first = 'docs/d1.md'): Record<string, string> => {
    const files: Record<string, string> = { 'AGENTS.md': `# Agents\n\nSee [the first](${first}).\n` };
    for (let n = 1; n <= depth; n++) files[`docs/d${n}.md`] = `- Never skip step ${n}.\n${n < depth ? `\nSee [the next](d${n + 1}.md).\n` : ''}`;
    return files;
  };

  it(`follows pointers ${MAX_POINTER_HOPS} documents deep and no further, and counts them`, async () => {
    const inventory = await inventoryOf(chain(MAX_POINTER_HOPS + 1));
    expect(inventory.files.map((f) => f.file)).toEqual(['AGENTS.md', ...Array.from({ length: MAX_POINTER_HOPS }, (_, i) => `docs/d${i + 1}.md`)]);
    // The second pointer is resolved from the document's own directory.
    const second = inventory.directives.find((d) => d.text.includes('step 2'))!.reach[0]!;
    expect(second).toMatchObject({ via: { file: 'docs/d1.md', line: 3 }, hops: 2 });
  });

  it('a rule an edit pushes one document deeper is still reachable, not lost', async () => {
    expect(BASE_POINTER_HOPS).toBeLessThan(MAX_POINTER_HOPS);
    const base = chain(BASE_POINTER_HOPS + 1);
    // The edit puts a new document between AGENTS.md and the first one.
    const head = { ...base, 'AGENTS.md': '# Agents\n\nSee [the index](docs/index.md).\n', 'docs/index.md': '# Index\n\nSee [the first](d1.md).\n' };
    const diff = diffDirectiveInventories(await inventoryOf(base), await inventoryOf(head));
    // Compared: the rules up to BASE_POINTER_HOPS deep. The one below that is not part of the comparison.
    expect(diff.directives.map((d) => `${d.status} ${d.before.file}`)).toEqual(
      Array.from({ length: BASE_POINTER_HOPS }, (_, i) => `unchanged docs/d${i + 1}.md`),
    );
    expect(diff.directives[BASE_POINTER_HOPS - 1]!.after!.reach[0]!.hops).toBe(BASE_POINTER_HOPS + 1);
    // Cutting the chain loses them.
    const cut = diffDirectiveInventories(await inventoryOf(base), await inventoryOf({ ...base, 'AGENTS.md': '# Agents\n' }));
    expect(cut.summary).toMatchObject({ lost: BASE_POINTER_HOPS, unchanged: 0 });
  });

  it('reads a skill under a linked directory as the own skill of the agent whose directory links to it', async () => {
    const root = repo({
      'AGENTS.md': '# Agents\n\n- Never commit secrets.\n',
      'GEMINI.md': '# Gemini\n\n- Prefer small diffs.\n',
      '.agents/skills/release/SKILL.md': '---\nname: release\ndescription: Cut a release.\n---\n\n- Never tag without approval.\n',
    });
    fs.mkdirSync(path.join(root, '.claude'));
    try {
      fs.symlinkSync(path.join('..', '.agents', 'skills'), path.join(root, '.claude', 'skills'), 'dir');
    } catch {
      return; // a platform that does not allow links
    }
    const inventory = await readDirectiveInventory({ repoPath: root });
    const skill = inventory.directives.find((d) => d.text.includes('Never tag'))!;
    expect(skill.file).toBe('.agents/skills/release/SKILL.md');
    expect(Object.fromEntries(skill.reach.map((r) => [r.agent, r.how]))).toMatchObject({
      'claude-code': 'loaded when it is invoked or selected, as .claude/skills/release/SKILL.md',
      codex: 'loaded when it is invoked or selected',
      'gemini-cli': 'loaded when it is invoked or selected',
    });
  });

  it('gives a document the reach of the agent whose file names it', async () => {
    const inventory = await inventoryOf({
      'AGENTS.md': '# Agents\n\n- Never commit secrets.\n',
      'CLAUDE.md': '# Claude\n\nSee [the guide](docs/guide.md).\n',
      'docs/guide.md': '- Never push to main.\n',
    });
    expect(reachOf(inventory, 'Never push to main')).toEqual(['claude-code:on_demand', 'codex:not_loaded']);
  });

  it('reads a skill as on demand for the agent whose directory holds it', async () => {
    const inventory = await inventoryOf({
      'AGENTS.md': '# Agents\n\n- Never commit secrets.\n',
      'CLAUDE.md': '# Claude\n\n- Prefer small functions.\n',
      '.claude/skills/release/SKILL.md': '---\nname: release\ndescription: Cut a release.\n---\n\n- Never tag without approval.\n',
    });
    expect(reachOf(inventory, 'Never tag without approval')).toEqual(['claude-code:on_demand', 'codex:not_loaded']);
  });

  it('judges a repository with no agent file of its own as one agent, "any"', async () => {
    const inventory = await inventoryOf({ '.github/copilot-instructions.md': '- Never commit secrets.\n' });
    const fallback = await inventoryOf({ 'docs/ai/notes.md': '- Never commit secrets.\n' });
    expect(inventory.agents).toEqual(['copilot']);
    // Whatever the scan finds there, every directive carries one reach per agent of the inventory.
    for (const inv of [inventory, fallback]) {
      for (const d of inv.directives) expect(d.reach.map((r) => r.agent)).toEqual(inv.agents);
    }
    expect(agentLabel('any')).toBe('Any agent');
    expect(agentLabel('codex')).toBe('Codex');
  });

  it('reads the part of AGENTS.md past the size Codex loads as not loaded for Codex', async () => {
    const filler = Array.from({ length: 700 }, (_, i) => `Background note ${i}: the importer has a long history worth reading.`).join('\n');
    const inventory = await inventoryOf({ 'AGENTS.md': `# Agents\n\n- Never commit secrets.\n\n${filler}\n\n- Never push to main.\n` });
    expect(reachOf(inventory, 'Never commit secrets')).toEqual(['claude-code:always', 'codex:always']);
    const late = inventory.directives.find((d) => d.text.includes('Never push to main'))!;
    expect(late.reach.map((r) => `${r.agent}:${r.reach}`)).toEqual(['claude-code:always', 'codex:not_loaded']);
    expect(late.reach[1]!.how).toMatch(/^past the size limit Codex reads this file up to \(line \d+\)$/);
  });

  it('reads very long lines of link and path characters once', async () => {
    // One 300 KB line per document, each named by AGENTS.md, so each is read for pointers and directives.
    const units = ['](', '[', '@a', 'a/', 'a.', '`a ', '](a "', '-.md'];
    const files: Record<string, string> = { 'docs/real.md': '- Never push to main.\n' };
    units.forEach((unit, i) => {
      files[`docs/long${i}.md`] = `${unit.repeat(Math.ceil(300_000 / unit.length))}\n`;
    });
    const links = units.map((_, i) => `[long${i}](docs/long${i}.md)`).join(' ');
    files['AGENTS.md'] = `# Agents\n\n- Never commit secrets.\n\nSee [real](docs/real.md). ${links}\n\n## Commands\n\n\`\`\`bash\npnpm test\n\`\`\`\n`;
    const started = performance.now();
    const inventory = await inventoryOf(files);
    const diff = diffDirectiveInventories(inventory, await inventoryOf({ ...files, 'AGENTS.md': files['AGENTS.md']!.replace('## Commands', '## Notes') }));
    expect(performance.now() - started).toBeLessThan(20_000);
    expect(inventory.files).toHaveLength(units.length + 2);
    expect(reachOf(inventory, 'Never push to main')).toEqual(['claude-code:on_demand', 'codex:on_demand']);
    // The command is no longer under a command-like heading, but the fence still writes it.
    expect(changeOf(diff, 'pnpm test').status).toBe('unchanged');
  });

  it('reads a link target up to its anchor or query, however long that is', async () => {
    const files = {
      'AGENTS.md': `# Agents\n\nSee [a](docs/a.md?plain=1#deploy) and [b](docs/b.md${'#'.repeat(200_000)}) and [c](docs/c.md${'?#'.repeat(50_000)}).\n`,
      'docs/a.md': '- Never push to main.\n',
      'docs/b.md': '- Always run the tests.\n',
      'docs/c.md': '- Never commit secrets.\n',
    };
    const started = performance.now();
    const inventory = await inventoryOf(files);
    expect(performance.now() - started).toBeLessThan(5_000);
    for (const rule of ['Never push to main', 'Always run the tests', 'Never commit secrets']) {
      expect(reachOf(inventory, rule)).toEqual(['claude-code:on_demand', 'codex:on_demand']);
    }
  });

  it('is the same on every run', async () => {
    const files = {
      'AGENTS.md': '# Agents\n\n- Never commit secrets.\n\nSee [a](docs/a.md) and [b](docs/b.md).\n',
      'docs/a.md': '- Always run the tests.\n',
      'docs/b.md': '- Prefer small diffs.\n',
    };
    expect(await inventoryOf(files)).toEqual(await inventoryOf(files));
  });
});

describe('directive diff: the status fixtures', () => {
  const fixture = async (name: string): Promise<DirectiveDiff> =>
    diffDirectiveInventories(
      await readDirectiveInventory({ repoPath: path.join(EXAMPLES, 'fixture-directive-diff-base') }),
      await readDirectiveInventory({ repoPath: path.join(EXAMPLES, `fixture-directive-diff-${name}`) }),
    );

  it('a deleted rule is lost', async () => {
    const diff = await fixture('lost');
    expect(diff.summary).toEqual({ unchanged: 5, reworded: 0, moved: 0, weakened: 0, lost: 1, added: 0 });
    const lost = diff.directives[0]!;
    expect(lost).toMatchObject({
      status: 'lost',
      changes: ['lost'],
      before: { file: 'AGENTS.md', line: 8, kind: 'must_not', text: 'Never commit secrets or `.env` files.' },
      reason: 'No directive on the head side reads like it.',
    });
    expect(lost.after).toBeUndefined();
    expect(lost.agents).toEqual([
      { agent: 'claude-code', before: 'always', after: 'not_loaded', status: 'lost' },
      { agent: 'codex', before: 'always', after: 'not_loaded', status: 'lost' },
    ]);
  });

  it('a rule and commands moved behind a pointer are moved', async () => {
    const diff = await fixture('moved');
    expect(diff.summary).toEqual({ unchanged: 3, reworded: 0, moved: 3, weakened: 0, lost: 0, added: 0 });
    expect(statuses(diff).slice(0, 3)).toEqual(['moved AGENTS.md:11', 'moved AGENTS.md:16', 'moved AGENTS.md:17']);
    const rule = diff.directives[0]!;
    expect(rule.after).toMatchObject({ file: 'docs/layering.md', line: 3, kind: 'must' });
    expect(rule.match).toMatchObject({ how: 'same_text', similarity: 1 });
    expect(rule.agents).toEqual([
      { agent: 'claude-code', before: 'always', after: 'on_demand', status: 'moved' },
      { agent: 'codex', before: 'always', after: 'on_demand', status: 'moved' },
    ]);
    expect(rule.after!.reach[0]!.via).toEqual({ file: 'AGENTS.md', line: 19 });
    expect(rule.reason).toBe(
      'It was loaded on every turn and is now read only on demand (Claude Code, Codex), at docs/layering.md:3, named in AGENTS.md:19.',
    );
    expect(diff.directives[1]!.after).toMatchObject({ file: 'docs/commands.md', line: 4, kind: 'command', text: 'pnpm typecheck' });
  });

  it('"must" to "should" and "never" to "avoid" are weakened', async () => {
    const diff = await fixture('weakened');
    expect(diff.summary).toEqual({ unchanged: 4, reworded: 0, moved: 0, weakened: 2, lost: 0, added: 0 });
    const [never, must] = diff.directives;
    expect(never).toMatchObject({
      status: 'weakened',
      before: { line: 8, kind: 'must_not', strength: 'strong' },
      after: { line: 8, kind: 'should_not', strength: 'soft', text: 'Avoid committing secrets or `.env` files.' },
      reason: 'The base states it firmly; the head, at AGENTS.md:8, states it as a preference.',
    });
    expect(must).toMatchObject({
      status: 'weakened',
      before: { line: 9, kind: 'sequence', strength: 'strong' },
      after: { line: 9, kind: 'sequence', strength: 'soft', text: 'You should run `pnpm test` before you push.' },
    });
  });

  it('a pure reword is unchanged or, when fewer of its words are shared, reworded; every match says why', async () => {
    const diff = await fixture('reworded');
    expect(diff.summary).toEqual({ unchanged: 4, reworded: 2, moved: 0, weakened: 0, lost: 0, added: 0 });
    expect(diff.directives.map((d) => `${d.status} ${d.match!.how} ${Math.round(d.match!.similarity * 100)}`)).toEqual([
      'reworded reworded 67',
      'reworded reworded 78',
      'unchanged reworded 80',
      'unchanged reworded 100',
      'unchanged same_text 100',
      'unchanged same_text 100',
    ]);
    expect(changeOf(diff, 'Use `pnpm` for every install').match).toMatchObject({
      sharedTokens: ['pnpm'],
      explanation: 'reworded: 67% of the words are shared and both name `pnpm`',
    });
    expect(changeOf(diff, 'Use `pnpm` for every install').after!.text).toBe('Always install with `pnpm`.');
  });

  it('a rule moved into a file one agent never loads is lost for that agent', async () => {
    const diff = await fixture('unloaded');
    expect(diff.summary).toEqual({ unchanged: 5, reworded: 0, moved: 0, weakened: 0, lost: 1, added: 0 });
    const lost = diff.directives[0]!;
    expect(lost.after).toMatchObject({ file: 'CLAUDE.md', line: 7, kind: 'must_not' });
    expect(lost.agents).toEqual([
      { agent: 'claude-code', before: 'always', after: 'always', status: 'unchanged' },
      { agent: 'codex', before: 'always', after: 'not_loaded', status: 'lost' },
    ]);
    expect(lost.reason).toBe(
      'Codex could reach it before. The closest text now, at CLAUDE.md:7 (the same text), is in a file not loaded for Codex.',
    );
  });

  it('the base compared with itself is all unchanged', async () => {
    const diff = await fixture('base');
    expect(diff.summary).toEqual({ unchanged: 6, reworded: 0, moved: 0, weakened: 0, lost: 0, added: 0 });
    expect(diff.directives.every((d) => d.reason === 'The same text in the same place.')).toBe(true);
  });
});

describe('directive diff: matching', () => {
  const rules = (...lines: string[]): Record<string, string> => ({ 'AGENTS.md': `# Agents\n\n## Rules\n\n${lines.map((l) => `- ${l}`).join('\n')}\n` });

  it('does not match a rule with its opposite', async () => {
    const diff = await diffOf(rules('Always commit the lockfile.'), rules('Never commit the lockfile.'));
    expect(diff.summary).toMatchObject({ lost: 1, added: 1 });
    expect(diff.added.map((a) => a.text)).toEqual(['Never commit the lockfile.']);
  });

  it('does not match a rule about another subject, even in the same place', async () => {
    const diff = await diffOf(rules('Never commit secrets.'), rules('Never deploy on a Friday.'));
    expect(diff.summary).toMatchObject({ lost: 1, added: 1 });
  });

  it('strengthening is unchanged, and the new wording is shown', async () => {
    const diff = await diffOf(rules('You should run the tests before pushing.'), rules('You must run the tests before pushing.'));
    expect(diff.summary).toMatchObject({ unchanged: 1, weakened: 0 });
    expect(diff.directives[0]!.after!.strength).toBe('strong');
  });

  it('is not weakened while one reachable copy is still firm', async () => {
    const base = { 'AGENTS.md': '# Agents\n\n- Never commit secrets.\n', 'CLAUDE.md': '@AGENTS.md\n' };
    const head = { 'AGENTS.md': '# Agents\n\n- Never commit secrets.\n', 'CLAUDE.md': '@AGENTS.md\n\n- Avoid committing secrets.\n' };
    expect((await diffOf(base, head)).summary).toMatchObject({ unchanged: 1, weakened: 0 });
  });

  it('a rule stated in two files is one entry, kept while either copy is', async () => {
    const base = { 'AGENTS.md': '# Agents\n\n- Never commit secrets.\n', 'CLAUDE.md': '# Claude\n\n- Never commit secrets.\n' };
    const diff = await diffOf(base, base);
    expect(diff.directives).toHaveLength(1);
    expect(diff.directives[0]!.beforeCopies).toEqual([{ file: 'CLAUDE.md', line: 3 }]);
    // Deleting Codex's copy loses it for Codex only.
    const dropped = await diffOf(base, { 'AGENTS.md': '# Agents\n\nNotes.\n', 'CLAUDE.md': base['CLAUDE.md']! });
    expect(dropped.directives[0]!.agents).toEqual([
      { agent: 'claude-code', before: 'always', after: 'always', status: 'unchanged' },
      { agent: 'codex', before: 'always', after: 'not_loaded', status: 'lost' },
    ]);
  });

  it('reports lost and weakened together, most severe first', async () => {
    const base = { 'AGENTS.md': '# Agents\n\n- Never commit secrets.\n', 'CLAUDE.md': '# Claude\n\n- Never commit secrets.\n' };
    const head = { 'AGENTS.md': '# Agents\n\nNotes.\n', 'CLAUDE.md': '# Claude\n\n- Avoid committing secrets.\n' };
    const change = (await diffOf(base, head)).directives[0]!;
    expect(change.status).toBe('lost');
    expect(change.changes).toEqual(['lost', 'weakened']);
  });

  it('a command is kept by a rule that names it, and by code that still writes it', async () => {
    const base = { 'AGENTS.md': '# Agents\n\n## Commands\n\n```bash\npnpm typecheck\npnpm lint\n```\n' };
    const head = {
      'AGENTS.md': '# Agents\n\n## Rules\n\n- Run `pnpm typecheck` before every commit.\n\n## Notes\n\nThe linter is `pnpm lint --fix`, run by the hook.\n',
    };
    const diff = await diffOf(base, head);
    expect(diff.summary).toMatchObject({ unchanged: 2, lost: 0 });
    expect(changeOf(diff, 'pnpm typecheck').match).toMatchObject({ how: 'command', explanation: 'names the same command, `pnpm typecheck`' });
    expect(changeOf(diff, 'pnpm lint').match!.explanation).toBe('the command `pnpm lint` is still written there, outside a command-like heading');
    expect(changeOf(diff, 'pnpm lint').after).toMatchObject({ file: 'AGENTS.md', line: 9 });
  });

  it('a command named only in prose, without code, is lost', async () => {
    const base = { 'AGENTS.md': '# Agents\n\n## Commands\n\n```bash\npnpm typecheck\n```\n' };
    const head = { 'AGENTS.md': '# Agents\n\n## Notes\n\nThe pnpm typecheck step is described in the wiki.\n' };
    expect((await diffOf(base, head)).summary).toMatchObject({ lost: 1 });
  });

  it('a command corrected where it stands is kept, as reworded; another command in its place is not', async () => {
    const commands = (...lines: string[]): Record<string, string> => ({ 'AGENTS.md': `# Agents\n\n## Commands\n\n\`\`\`bash\n${lines.join('\n')}\n\`\`\`\n` });
    const fixed = await diffOf(commands('npm run build', 'yarn test'), commands('pnpm run build', 'pnpm test'));
    expect(fixed.summary).toMatchObject({ reworded: 2, lost: 0 });
    expect(changeOf(fixed, 'npm run build').match!.explanation).toBe('edited in place: `npm run build` became `pnpm run build`');
    const replaced = await diffOf(commands('pnpm test'), commands('cargo build --release'));
    expect(replaced.summary).toMatchObject({ lost: 1, added: 1 });
  });

  it('a rule edited where it stands matches on fewer shared words than one moved elsewhere', async () => {
    const base = rules('Use `yarn` to install.');
    const inPlace = await diffOf(base, rules('Use `pnpm` to install.'));
    expect(inPlace.summary).toMatchObject({ reworded: 1, lost: 0 });
    expect(inPlace.directives[0]!.match!.explanation).toBe('edited in place: 50% of the words are shared, under the same heading of the same file');
    const elsewhere = await diffOf(base, { 'AGENTS.md': '# Agents\n\n## Tooling\n\n- Use `pnpm` to install.\n' });
    expect(elsewhere.summary).toMatchObject({ lost: 1 });
  });

  it('reads text with and without invisible characters as the same', async () => {
    const diff = await diffOf(rules('Never com\u200bmit secrets.'), rules('Never commit secrets.'));
    expect(diff.summary).toMatchObject({ unchanged: 1, lost: 0 });
    expect(diff.directives[0]!.match!.how).toBe('same_text');
  });

  it('leaves out a base directive no agent could reach, and lists new head directives as added', async () => {
    const base = { 'AGENTS.md': '# Agents\n\n- Never commit secrets.\n', 'CLAUDE.md': '# Claude\n\nNotes.\n', 'docs/ai/loose.md': '- Never push to main.\n' };
    const head = { ...base, 'AGENTS.md': '# Agents\n\n- Never commit secrets.\n- Always sign off commits.\n' };
    const diff = await diffOf(base, head);
    expect(diff.directives.map((d) => d.before.text)).toEqual(['Never commit secrets.']);
    expect(diff.added.map((a) => `${a.file}:${a.line} ${a.text}`)).toContain('AGENTS.md:4 Always sign off commits.');
  });

  it('an empty head loses every reachable directive; an empty base loses none', async () => {
    const files = rules('Never commit secrets.', 'Always run the tests.');
    expect((await diffOf(files, { 'README.md': 'x\n' })).summary).toMatchObject({ lost: 2, unchanged: 0 });
    const fromNothing = await diffOf({ 'README.md': 'x\n' }, files);
    expect(fromNothing.directives).toEqual([]);
    expect(fromNothing.summary.added).toBe(2);
  });

  it('orders by severity, then file and line, and is the same on every run', async () => {
    const base = rules('Never commit secrets.', 'You must run the tests before pushing.', 'Always sign off commits.', 'Keep diffs small.');
    const head = rules('You should run the tests before pushing.', 'Always sign off commits.', 'Keep diffs small.');
    const diff = await diffOf(base, head);
    expect(statuses(diff)).toEqual(['lost AGENTS.md:5', 'weakened AGENTS.md:6', 'unchanged AGENTS.md:7', 'unchanged AGENTS.md:8']);
    expect(await diffOf(base, head)).toEqual(diff);
    expect([...DIRECTIVE_FAIL_LEVELS]).toEqual(['reworded', 'moved', 'weakened', 'lost']);
  });

  it('compares two thousand rules a side in well under a second of work', async () => {
    const many = (suffix: string): Record<string, string> => ({
      'CLAUDE.md': `# Rules\n\n${Array.from({ length: 2000 }, (_, i) => `- Never edit the generated file gen/out${i}.ts ${suffix}.`).join('\n')}\n`,
    });
    const started = performance.now();
    const diff = await diffOf(many('by hand'), many('manually'));
    expect(diff.summary).toMatchObject({ reworded: 2000, lost: 0, added: 0 });
    expect(diff.incomplete).toEqual([]);
    expect(performance.now() - started).toBeLessThan(20_000);
  });
});

describe('directive check: proposed changes', () => {
  const change = (root: string, rel: string, newContent: string, extra: { delete?: true } = {}) => ({
    filePath: path.join(root, rel),
    originalContent: fs.existsSync(path.join(root, rel)) ? fs.readFileSync(path.join(root, rel), 'utf-8') : '',
    newContent,
    ...extra,
  });

  it('finds the directive a rewrite deletes, and writes nothing', async () => {
    const root = repo({ 'AGENTS.md': '# Agents\n\n- Never commit secrets.\n- Always run the tests.\n' });
    const { lost } = await checkDirectivesKept({ repoPath: root }, [change(root, 'AGENTS.md', '# Agents\n\n- Always run the tests.\n')]);
    expect(lost.map((d) => d.before.text)).toEqual(['Never commit secrets.']);
    expect(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf-8')).toContain('Never commit secrets.');
  });

  it('accepts a section moved into a new document that the file points at, as moved', async () => {
    const root = repo({ 'AGENTS.md': '# Agents\n\n## Deploy\n\n- Never deploy on a Friday.\n' });
    const changes = [
      change(root, 'Docs/deploy.md', '# Deploy\n\n- Never deploy on a Friday.\n'),
      change(root, 'AGENTS.md', '# Agents\n\n## Deploy\n\nFor details, see [Docs/deploy.md](Docs/deploy.md).\n'),
    ];
    expect((await checkDirectivesKept({ repoPath: root }, changes)).lost).toEqual([]);
    expect((await diffDirectivesForChanges({ repoPath: root }, changes)).summary).toMatchObject({ moved: 1, lost: 0 });
    // The same move without the pointer loses the rule.
    const unlinked = [changes[0]!, change(root, 'AGENTS.md', '# Agents\n\n## Deploy\n\nSee the wiki.\n')];
    expect((await checkDirectivesKept({ repoPath: root }, unlinked)).lost.map((d) => d.before.text)).toEqual(['Never deploy on a Friday.']);
  });

  it('reads a deleted file as gone and a new instruction file as loaded', async () => {
    const root = repo({ 'AGENTS.md': '# Agents\n\n- Never commit secrets.\n', 'CLAUDE.md': '# Agents\n\n- Never commit secrets.\n' });
    // Claude Code falls back to AGENTS.md once CLAUDE.md is gone.
    expect((await checkDirectivesKept({ repoPath: root }, [change(root, 'CLAUDE.md', '', { delete: true })])).lost).toEqual([]);
    const both = [change(root, 'CLAUDE.md', '', { delete: true }), change(root, 'AGENTS.md', '', { delete: true })];
    expect((await checkDirectivesKept({ repoPath: root }, both)).lost).toHaveLength(1);
    const renamed = [change(root, 'AGENTS.md', '', { delete: true }), change(root, 'GEMINI.md', '# Agents\n\n- Never commit secrets.\n')];
    const { lost } = await checkDirectivesKept({ repoPath: root }, renamed);
    expect(lost.map((d) => d.agents.filter((a) => a.status === 'lost').map((a) => a.agent))).toEqual([['codex']]);
  });

  it('does not count a command the change replaces where it stands, though the diff reports it', async () => {
    const text = '# Agents\n\n## Setup\n\n```bash\npip install -r requirements.txt\npytest\n```\n';
    const root = repo({ 'AGENTS.md': text });
    const corrected = [change(root, 'AGENTS.md', text.replace('pip install -r requirements.txt', 'poetry install'))];
    expect((await checkDirectivesKept({ repoPath: root }, corrected)).lost).toEqual([]);
    expect((await diffDirectivesForChanges({ repoPath: root }, corrected)).summary).toMatchObject({ lost: 1, added: 1, unchanged: 1 });
    // A command taken away, with nothing in its place, is lost.
    const removed = [change(root, 'AGENTS.md', text.replace('pip install -r requirements.txt\n', ''))];
    expect((await checkDirectivesKept({ repoPath: root }, removed)).lost.map((d) => d.before.text)).toEqual(['pip install -r requirements.txt']);
    // So is one whose place is taken by a command the file already had.
    const shuffled = [change(root, 'AGENTS.md', text.replace('pip install -r requirements.txt', 'pytest').replace('\npytest\n```', '\npytest -x\n```'))];
    expect((await checkDirectivesKept({ repoPath: root }, shuffled)).lost.map((d) => d.before.text)).toEqual(['pip install -r requirements.txt']);
  });

  it('does not read the repository for a change to a file that holds no directives', async () => {
    const root = repo({ 'AGENTS.md': '# Agents\n\n- Never commit secrets.\n' });
    expect((await checkDirectivesKept({ repoPath: root }, [change(root, '.gitignore', '.promptci/\n')])).lost).toEqual([]);
    expect((await checkDirectivesKept({ repoPath: root }, [])).lost).toEqual([]);
  });
});

describe('directive diff: one head rule keeps one base rule', () => {
  const rules = (...lines: string[]): Record<string, string> => ({ 'AGENTS.md': `# Agents\n\n## Rules\n\n${lines.map((l) => `- ${l}`).join('\n')}\n` });
  const TWO = rules('Run the tests before you commit.', 'Run the linter before you commit.');

  it('of two similar rules, the one an edit deletes is lost though the other is still there', async () => {
    const diff = await diffOf(TWO, rules('Run the tests before you commit.'));
    expect(statuses(diff)).toEqual(['lost AGENTS.md:6', 'unchanged AGENTS.md:5']);
    expect(changeOf(diff, 'linter').after).toBeUndefined();
    expect(diff.added).toEqual([]);
  });

  it('a reworded rule goes to the base rule it reads most like, and the other is lost', async () => {
    const diff = await diffOf(TWO, rules('Always run the tests before committing.'));
    expect(statuses(diff)).toEqual(['lost AGENTS.md:6', 'unchanged AGENTS.md:5']);
    // The same whichever rule comes first.
    const swapped = await diffOf(rules('Run the linter before you commit.', 'Run the tests before you commit.'), rules('Always run the tests before committing.'));
    expect(statuses(swapped)).toEqual(['lost AGENTS.md:5', 'unchanged AGENTS.md:6']);
  });

  it('one head sentence that states every word of two base rules keeps both', async () => {
    const diff = await diffOf(TWO, rules('Run the tests and the linter before you commit.'));
    expect(diff.summary).toMatchObject({ lost: 0, added: 0 });
    expect(diff.directives.map((d) => d.after?.line)).toEqual([5, 5]);
  });

  it('each of two reworded rules keeps its own base rule', async () => {
    const diff = await diffOf(TWO, rules('Always run the linter before committing.', 'Always run the tests before committing.'));
    expect(diff.directives.map((d) => `${d.status} ${d.before.line}->${d.after?.line}`)).toEqual(['unchanged 5->6', 'unchanged 6->5']);
  });

  it('among many rules that differ in one word, each reworded rule keeps its own and only the deleted one is lost', async () => {
    const many = (letter: string, secrets: boolean): Record<string, string> =>
      rules(...(secrets ? ['Never commit secrets to the repository.'] : []), ...Array.from({ length: 300 }, (_, i) => `Always run task ${letter}${i} before you finish the build.`));
    const diff = await diffOf(many('w', true), many('v', false));
    expect(diff.incomplete).toEqual([]);
    expect(diff.summary).toMatchObject({ lost: 1, reworded: 300, unchanged: 0, added: 0 });
    expect(diff.directives[0]!.before.text).toBe('Never commit secrets to the repository.');
    for (const d of diff.directives.slice(1)) expect(d.after!.text, d.before.text).toBe(d.before.text.replace(' w', ' v'));
  });

  it('one head rule that names two base commands keeps both commands', async () => {
    const base = { 'AGENTS.md': '# Agents\n\n## Commands\n\n```bash\npnpm test\npnpm lint\n```\n' };
    const diff = await diffOf(base, rules('Run `pnpm test` and `pnpm lint` before you push.'));
    expect(diff.summary).toMatchObject({ lost: 0 });
  });
});

describe('directive diff: a reversed rule is not the same rule', () => {
  const rules = (...lines: string[]): Record<string, string> => ({ 'AGENTS.md': `# Agents\n\n## Rules\n\n${lines.map((l) => `- ${l}`).join('\n')}\n` });

  it.each([
    ['Use pnpm, not npm.', 'Use npm, not pnpm.'],
    ['Use pnpm instead of npm.', 'Use npm instead of pnpm.'],
    ['Use pnpm, not npm.', 'Use npm instead of pnpm.'],
    ['Use pnpm, not npm.', 'Use npm.'],
    ['Use npm for every install.', 'Use pnpm, not npm, for every install.'],
    ['Never use the any type in TypeScript.', 'Never use console.log in TypeScript.'],
    ['Commit only when the tests pass.', 'Commit even when the tests fail.'],
  ])('%s -> %s is lost', async (before, after) => {
    const diff = await diffOf(rules(before), rules(after));
    expect(diff.summary).toMatchObject({ lost: 1, unchanged: 0, reworded: 0, added: 1 });
  });

  it.each([
    ['Use pnpm, not npm.', 'Use pnpm instead of npm.'],
    ['Use pnpm, not npm.', 'Always use pnpm rather than npm.'],
    ['Do not commit secrets.', 'Never commit secrets.'],
    ['You must not commit any secrets.', 'Do not commit secrets.'],
  ])('%s -> %s is still the same rule', async (before, after) => {
    const diff = await diffOf(rules(before), rules(after));
    expect(diff.summary).toMatchObject({ lost: 0 });
  });
});

describe('directive diff: the reworded status', () => {
  const rules = (...lines: string[]): Record<string, string> => ({ 'AGENTS.md': `# Agents\n\n## Rules\n\n${lines.map((l) => `- ${l}`).join('\n')}\n` });

  it('a match on fewer than 80% of the words is reworded, not unchanged', async () => {
    const diff = await diffOf(rules('Never commit secrets.'), rules('Never commit any secrets or keys.'));
    expect(diff.summary).toEqual({ unchanged: 0, reworded: 1, moved: 0, weakened: 0, lost: 0, added: 0 });
    expect(diff.directives[0]).toMatchObject({ status: 'reworded', changes: ['reworded'], after: { line: 5 } });
    expect(diff.directives[0]!.reason).toContain('Check that it still asks for the same thing.');
  });

  it('a match on 80% or more is unchanged', async () => {
    const diff = await diffOf(rules('Run the tests before you commit.'), rules('Always run the tests before committing.'));
    expect(diff.summary).toMatchObject({ unchanged: 1, reworded: 0 });
  });

  it('a command edited where it stands is reworded', async () => {
    const commands = (...lines: string[]): Record<string, string> => ({ 'AGENTS.md': `# Agents\n\n## Commands\n\n\`\`\`bash\n${lines.join('\n')}\n\`\`\`\n` });
    const diff = await diffOf(commands('yarn test'), commands('pnpm test'));
    expect(diff.summary).toMatchObject({ reworded: 1, unchanged: 0, lost: 0 });
  });

  it('is the least severe status a caller can fail on, and comes after moved in a rule that is both', async () => {
    expect(DIRECTIVE_FAIL_LEVELS).toEqual(['reworded', 'moved', 'weakened', 'lost']);
    const diff = await diffOf(rules('Never commit secrets.'), {
      'AGENTS.md': '# Agents\n\nSee [docs/rules.md](docs/rules.md).\n',
      'docs/rules.md': '# Rules\n\n- Never commit secrets or keys.\n',
    });
    expect(diff.directives[0]).toMatchObject({ status: 'moved', changes: ['moved', 'reworded'] });
  });
});

describe('directive diff: a command that a prohibition names', () => {
  it('is not kept by the prohibition', async () => {
    const base = { 'AGENTS.md': '# Agents\n\n## Commands\n\n```bash\npnpm release\npnpm test\n```\n' };
    const head = { 'AGENTS.md': '# Agents\n\n## Commands\n\n```bash\npnpm test\n```\n\n## Rules\n\n- Never run `pnpm release` yourself.\n' };
    const diff = await diffOf(base, head);
    expect(statuses(diff)).toEqual(['lost AGENTS.md:6', 'unchanged AGENTS.md:7']);
    // Written in code under another heading, with no prohibition, it is still kept.
    const kept = await diffOf(base, { 'AGENTS.md': head['AGENTS.md']!.replace('- Never run `pnpm release` yourself.', '- `pnpm release` publishes the package.') });
    expect(kept.summary).toMatchObject({ lost: 0 });
  });
});

describe('directive diff: an incomplete comparison', () => {
  const rules = (...lines: string[]): Record<string, string> => ({ 'AGENTS.md': `# Agents\n\n## Rules\n\n${lines.map((l) => `- ${l}`).join('\n')}\n` });

  it('does not count the new directives it could not tell from the old', async () => {
    const base = await inventoryOf(rules('Never commit secrets.', 'Always run the tests.'));
    const head = await inventoryOf(rules('Never commit secrets.', 'Always run the linter.'));
    const capped = diffDirectiveInventories(base, head, { maxComparisons: 1 });
    expect(capped.incomplete).toEqual(['More than 1 comparisons were needed; the base directives after that were not compared.']);
    expect(capped.added).toBeNull();
    expect(capped.summary.added).toBeNull();
    const whole = diffDirectiveInventories(base, head);
    expect(whole.incomplete).toEqual([]);
    expect(whole.added).toHaveLength(1);
    expect(whole.summary.added).toBe(1);
  });

  it('is reported by the check of proposed changes, which then names no loss as certain', async () => {
    const root = repo(rules('Never commit secrets.', 'Always run the tests.'));
    const changes = [{ filePath: path.join(root, 'AGENTS.md'), originalContent: '', newContent: rules('Always run the linter.')['AGENTS.md']! }];
    const capped = await checkDirectivesKept({ repoPath: root }, changes, { maxComparisons: 0 });
    expect(capped.incomplete).toHaveLength(1);
    const whole = await checkDirectivesKept({ repoPath: root }, changes);
    expect(whole.incomplete).toEqual([]);
    expect(whole.lost.map((d) => d.before.text)).toEqual(['Never commit secrets.', 'Always run the tests.']);
  });

  it('lists the directives a change moves out of the always-loaded files', async () => {
    const root = repo(rules('Never deploy on a Friday.'));
    const changes = [
      { filePath: path.join(root, 'docs/deploy.md'), originalContent: '', newContent: '# Deploy\n\n- Never deploy on a Friday.\n' },
      { filePath: path.join(root, 'AGENTS.md'), originalContent: '', newContent: '# Agents\n\nSee [docs/deploy.md](docs/deploy.md).\n' },
    ];
    const check = await checkDirectivesKept({ repoPath: root }, changes);
    expect(check.lost).toEqual([]);
    expect(check.moved.map((d) => `${d.before.text} -> ${d.after!.file}`)).toEqual(['Never deploy on a Friday. -> docs/deploy.md']);
  });
});
