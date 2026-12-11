/**
 * #397: the instruction-change gate's broken-references section. References an
 * instruction file on the head ref still makes to files the PR deletes or renames, and
 * commands whose package script, Makefile target or justfile recipe the PR removes.
 * Fixture: examples/instruction-change-gate/fixtures/broken-reference.
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffInstructionChanges } from '../src/instruction-change-gate.js';
import type { GateFile, InstructionChangeInput } from '../src/instruction-change-gate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(__dirname, '../../../examples/instruction-change-gate/fixtures/broken-reference');

function readTree(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out.set(path.relative(dir, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8'));
    }
  };
  walk(dir);
  return out;
}

const MANIFEST_RE = /(?:^|\/)(?:package\.json|Makefile|justfile)$/;

/**
 * A PR between two trees as a caller passes it: changed files per side, the rest as
 * unchanged, the deleted and renamed paths, the head path list and the manifests.
 */
function pr(base: Map<string, string>, head: Map<string, string>, renamed: Array<{ from: string; to: string }> = []): InstructionChangeInput {
  const input = {
    base: [] as GateFile[],
    head: [] as GateFile[],
    unchanged: [] as GateFile[],
    deleted: [] as string[],
    renamed,
    headPaths: [...head.keys()].sort(),
    manifests: { base: [] as GateFile[], head: [] as GateFile[] },
  };
  const moved = new Set(renamed.flatMap((r) => [r.from, r.to]));
  for (const p of [...new Set([...base.keys(), ...head.keys()])].sort()) {
    const b = base.get(p);
    const h = head.get(p);
    if (b !== undefined && h === undefined && !moved.has(p)) input.deleted.push(p);
    if (MANIFEST_RE.test(p)) {
      if (h !== undefined) input.manifests.head.push({ path: p, content: h });
      if (b !== undefined && b !== h) input.manifests.base.push({ path: p, content: b });
    }
    if (b !== undefined && b === h) input.unchanged.push({ path: p, content: b });
    else {
      if (b !== undefined) input.base.push({ path: p, content: b });
      if (h !== undefined) input.head.push({ path: p, content: h });
    }
  }
  return input;
}

const tree = (files: Record<string, string>) => new Map(Object.entries(files));
/** The findings of the broken-references section, as `kind blocking title`. */
const summary = (input: InstructionChangeInput) =>
  diffInstructionChanges(input)
    .findings.filter((f) => f.kind === 'broken-reference' || f.kind === 'removed-command')
    .map((f) => `${f.kind} ${f.blocking ? 'blocking' : 'advisory'} ${f.path}:${f.line} ${f.title}`);

describe('diffInstructionChanges: broken references (#397)', () => {
  const fixture = () => pr(readTree(path.join(FIXTURE, 'base')), readTree(path.join(FIXTURE, 'head')), [{ from: 'docs/release-steps.md', to: 'docs/releasing.md' }]);

  it('reports a link to a deleted file, a renamed file with its fix, and a removed script; not a deleted file nothing references', () => {
    const report = diffInstructionChanges(fixture());
    expect(summary(fixture())).toEqual([
      'broken-reference blocking AGENTS.md:3 Reference to a deleted file: docs/setup.md',
      'broken-reference advisory AGENTS.md:4 Reference to a renamed file: docs/release-steps.md',
      'removed-command blocking AGENTS.md:9 Command whose package script was removed: verify',
    ]);
    // docs/unused-notes.md is deleted too, and nothing points at it.
    expect(report.brokenReferences.map((b) => b.target)).toEqual(['docs/setup.md', 'docs/release-steps.md']);
    const renamed = report.findings.find((f) => f.title.includes('renamed'))!;
    expect(renamed.newPath).toBe('docs/releasing.md');
    expect(renamed.fixEdits).toEqual([{ filePath: 'AGENTS.md', line: 4, find: '`docs/release-steps.md`', replace: '`docs/releasing.md`' }]);
    expect(renamed.detail).toMatch(/resolved to docs\/release-steps\.md on the base ref, and this change renames it to docs\/releasing\.md/);
    expect(report.removedCommands).toEqual([
      { path: 'AGENTS.md', line: 9, command: 'pnpm verify', tool: 'pnpm', name: 'verify', manifest: 'package.json', fenced: true },
    ]);
    expect(report.blocking).toBe(true);
  });

  it('rewrites a renamed link relative to the linking file, keeping its fragment', () => {
    const base = tree({ 'docs/AGENTS.md': 'See [the API](./api/old.md#auth) and [again](./api/old.md#auth).\n', 'docs/api/old.md': 'x\n' });
    const head = tree({ 'docs/AGENTS.md': base.get('docs/AGENTS.md')!, 'docs/api/v2/new.md': 'x\n' });
    const report = diffInstructionChanges(pr(base, head, [{ from: 'docs/api/old.md', to: 'docs/api/v2/new.md' }]));
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({ kind: 'broken-reference', blocking: true, newPath: 'docs/api/v2/new.md' });
    // The same target twice on one line is not a single unambiguous span: no edit.
    expect(report.findings[0]!.fixEdits).toBeUndefined();
    const single = diffInstructionChanges(
      pr(tree({ 'docs/AGENTS.md': 'See [the API](./api/old.md#auth).\n', 'docs/api/old.md': 'x\n' }), tree({ 'docs/AGENTS.md': 'See [the API](./api/old.md#auth).\n', 'docs/api/v2/new.md': 'x\n' }), [
        { from: 'docs/api/old.md', to: 'docs/api/v2/new.md' },
      ]),
    );
    expect(single.findings[0]!.fixEdits).toEqual([{ filePath: 'docs/AGENTS.md', line: 1, find: '](./api/old.md#auth)', replace: '](./api/v2/new.md#auth)' }]);
  });

  it('blocks on a live @ import in CLAUDE.md; an @ mention in AGENTS.md is advisory', () => {
    const base = tree({ 'CLAUDE.md': '@docs/guide.md\n', 'AGENTS.md': 'See @docs/guide.md for more.\n', 'docs/guide.md': 'x\n' });
    const head = tree({ 'CLAUDE.md': base.get('CLAUDE.md')!, 'AGENTS.md': base.get('AGENTS.md')!, 'docs/other.md': 'x\n' });
    const report = diffInstructionChanges(pr(base, head));
    expect(report.brokenReferences.map((b) => [b.path, b.form])).toEqual([
      ['AGENTS.md', 'mention'],
      ['CLAUDE.md', 'import'],
    ]);
    expect(summary(pr(base, head))).toEqual([
      'broken-reference advisory AGENTS.md:1 Reference to a deleted file: docs/guide.md',
      'broken-reference blocking CLAUDE.md:1 Reference to a deleted file: docs/guide.md',
    ]);
  });

  it('does not report a reference already broken on the base ref', () => {
    // docs/gone.md never existed; the PR deletes something else.
    const base = tree({ 'AGENTS.md': 'Read [this](docs/gone.md).\n', 'docs/other.md': 'x\n' });
    const head = tree({ 'AGENTS.md': base.get('AGENTS.md')! });
    expect(summary(pr(base, head))).toEqual([]);
    // A script that was not defined on the base ref either.
    const scripts = (s: string) => `{ "scripts": { ${s} } }\n`;
    const b2 = tree({ 'AGENTS.md': 'Run `pnpm typo` and `pnpm lint`.\n', 'package.json': scripts('"lint": "x", "old": "y"') });
    const h2 = tree({ 'AGENTS.md': b2.get('AGENTS.md')!, 'package.json': scripts('"lint": "x"') });
    expect(summary(pr(b2, h2))).toEqual([]);
  });

  it('reports a reference in a fenced example as the detector reads it: checked, never blocking, never rewritten', () => {
    const text = ['# Guide', '', '```text', 'See [notes](docs/notes.md) and `docs/notes.md`.', '```', ''].join('\n');
    const base = tree({ 'AGENTS.md': text, 'docs/notes.md': 'x\n' });
    const head = tree({ 'AGENTS.md': text, 'docs/memo.md': 'x\n' });
    const report = diffInstructionChanges(pr(base, head, [{ from: 'docs/notes.md', to: 'docs/memo.md' }]));
    expect(report.brokenReferences.map((b) => [b.form, b.inExample, b.fixEdits])).toEqual([
      ['link', true, undefined],
      ['code-span', true, undefined],
    ]);
    expect(report.findings.every((f) => !f.blocking)).toBe(true);
    expect(report.findings[0]!.detail).toMatch(/sample text/);
    // A lone page name in a ```markdown fence belongs to the page it is an example of (the detector skips it).
    const md = ['```markdown', 'See [notes](./notes.md).', '```', ''].join('\n');
    expect(summary(pr(tree({ 'AGENTS.md': md, 'notes.md': 'x\n' }), tree({ 'AGENTS.md': md })))).toEqual([]);
  });

  it('reports a removed package script, Makefile target and justfile recipe; not one still defined elsewhere or a built-in', () => {
    const agents = ['```bash', 'pnpm run e2e', 'npm run docs', 'make release', 'just bump', 'pnpm install', 'pnpm build', '```', ''].join('\n');
    const base = tree({
      'AGENTS.md': agents,
      'package.json': '{ "scripts": { "e2e": "x", "docs": "y", "build": "z", "install": "w" } }\n',
      'packages/a/package.json': '{ "scripts": { "build": "z" } }\n',
      Makefile: 'release:\n\techo hi\n',
      justfile: 'bump:\n  echo hi\n',
    });
    const head = tree({
      'AGENTS.md': agents,
      'package.json': '{ "scripts": {} }\n',
      'packages/a/package.json': '{ "scripts": { "build": "z" } }\n',
      Makefile: 'lint:\n\techo hi\n',
      justfile: 'set shell := ["bash", "-c"]\nother:\n  echo hi\n',
    });
    expect(summary(pr(base, head))).toEqual([
      'removed-command blocking AGENTS.md:2 Command whose package script was removed: e2e',
      'removed-command blocking AGENTS.md:3 Command whose package script was removed: docs',
      'removed-command blocking AGENTS.md:4 Command whose Makefile target was removed: release',
      'removed-command blocking AGENTS.md:5 Command whose justfile recipe was removed: bump',
    ]);
    // `pnpm build` still has a `build` in packages/a; `pnpm install` is pnpm's own command.
  });

  it('reads a script for a nested instruction file from its own package, and skips a command sent elsewhere', () => {
    const base = tree({ 'packages/web/AGENTS.md': 'Run `pnpm storybook`. Or `pnpm --filter web storybook`.\n', 'packages/web/package.json': '{ "scripts": { "storybook": "x" } }\n' });
    const head = tree({ 'packages/web/AGENTS.md': base.get('packages/web/AGENTS.md')!, 'packages/web/package.json': '{ "scripts": {} }\n' });
    expect(summary(pr(base, head))).toEqual(['removed-command blocking packages/web/AGENTS.md:1 Command whose package script was removed: storybook']);
  });

  it("blocks on a skill's own bundled file; a code-span path elsewhere is advisory", () => {
    const skill = ['---', 'name: pdf', 'description: Fill in PDF forms.', '---', '', 'Run `scripts/fill.py` on the form.', ''].join('\n');
    const base = tree({ '.claude/skills/pdf/SKILL.md': skill, '.claude/skills/pdf/scripts/fill.py': 'print()\n', 'AGENTS.md': 'Config: `config/app.toml`.\n', 'config/app.toml': 'x=1\n' });
    const head = tree({ '.claude/skills/pdf/SKILL.md': skill, 'AGENTS.md': base.get('AGENTS.md')! });
    expect(summary(pr(base, head))).toEqual([
      'broken-reference blocking .claude/skills/pdf/SKILL.md:6 Reference to a deleted file: scripts/fill.py',
      'broken-reference advisory AGENTS.md:1 Reference to a deleted file: config/app.toml',
    ]);
  });

  it('stays clean when the reference still resolves another way on the head ref', () => {
    // docs/AGENTS.md's README.md resolves from the root once docs/README.md is gone.
    const nested = tree({ 'docs/AGENTS.md': 'See [the readme](README.md).\n', 'docs/README.md': 'x\n', 'README.md': 'x\n' });
    expect(summary(pr(nested, tree({ 'docs/AGENTS.md': nested.get('docs/AGENTS.md')!, 'README.md': 'x\n' })))).toEqual([]);
    // A bare name in a code span names that file wherever it is.
    const bare = tree({ 'AGENTS.md': 'CI runs `deploy.yml`.\n', 'ci/deploy.yml': 'x\n', '.github/workflows/deploy.yml': 'x\n' });
    expect(summary(pr(bare, tree({ 'AGENTS.md': bare.get('AGENTS.md')!, '.github/workflows/deploy.yml': 'x\n' })))).toEqual([]);
    // The deleted file nothing references.
    const quiet = tree({ 'AGENTS.md': 'Read [setup](docs/setup.md).\n', 'docs/setup.md': 'x\n', 'docs/old.md': 'x\n' });
    expect(summary(pr(quiet, tree({ 'AGENTS.md': quiet.get('AGENTS.md')!, 'docs/setup.md': 'x\n' })))).toEqual([]);
  });

  it('reports a directory the change removes, and a renamed one with its new path', () => {
    const base = tree({ 'AGENTS.md': 'Handlers live in `src/handlers/`.\n', 'src/handlers/a.ts': 'x\n', 'src/handlers/b.ts': 'x\n', 'src/main.ts': 'x\n' });
    const head = tree({ 'AGENTS.md': base.get('AGENTS.md')!, 'src/routes/a.ts': 'x\n', 'src/routes/b.ts': 'x\n', 'src/main.ts': 'x\n' });
    const report = diffInstructionChanges(pr(base, head, [{ from: 'src/handlers/a.ts', to: 'src/routes/a.ts' }, { from: 'src/handlers/b.ts', to: 'src/routes/b.ts' }]));
    expect(report.brokenReferences).toEqual([
      expect.objectContaining({ reference: 'src/handlers/', target: 'src/handlers', change: 'renamed', newPath: 'src/routes' }),
    ]);
    expect(report.findings[0]!.fixEdits).toEqual([{ filePath: 'AGENTS.md', line: 1, find: '`src/handlers/`', replace: '`src/routes/`' }]);
  });

  it('without a head path list, reports a file reference only when nothing else could resolve it', () => {
    const input = { ...fixture(), headPaths: undefined };
    expect(summary(input)).toEqual(summary(fixture()));
    const nested = pr(tree({ 'docs/AGENTS.md': 'See [the readme](README.md).\n', 'docs/README.md': 'x\n' }), tree({ 'docs/AGENTS.md': 'See [the readme](README.md).\n' }));
    // README.md could still be at the root: the gate cannot tell without the listing.
    expect(summary({ ...nested, headPaths: undefined })).toEqual([]);
    expect(summary(nested)).toEqual(['broken-reference blocking docs/AGENTS.md:1 Reference to a deleted file: README.md']);
  });

  it('runs only when the caller passes the new inputs, and reports an unreadable manifest as incomplete', () => {
    const full = fixture();
    const report = diffInstructionChanges({ base: full.base, head: full.head, unchanged: full.unchanged });
    expect(report.brokenReferences).toEqual([]);
    expect(report.removedCommands).toEqual([]);
    const broken = diffInstructionChanges({ ...fixture(), manifests: { base: [{ path: 'package.json', content: '{ nope' }], head: [] } });
    expect(broken.incomplete).toContainEqual({ path: 'package.json', reason: 'package.json is not valid JSON, so its removed scripts were not checked' });
    expect(broken.removedCommands).toEqual([]);
  });

  it('gives each finding an id that does not depend on its line', () => {
    const a = diffInstructionChanges(fixture()).findings.map((f) => f.id);
    const moved = fixture();
    moved.unchanged = moved.unchanged!.map((f) => (f.path === 'AGENTS.md' ? { ...f, content: `\n\n${f.content}` } : f));
    expect(diffInstructionChanges(moved).findings.map((f) => f.id)).toEqual(a);
  });
});
