/**
 * auto-gen-header: a "generated — do not edit" stamp is reported as misleading when nothing in the
 * repository backs it, and not when the stamp cites a source that exists or a generator that lives
 * in the repository. A real generator writes long files too, so length alone says nothing.
 */
import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { scan } from '../src/scan.js';

const fixture = (name: string) => path.resolve(__dirname, '../../../examples', name);
const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

/** The files of `from`, then `files` written over them, in a throwaway directory. */
function repo(from: string, files: Record<string, string> = {}, drop: string[] = []): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-autogen-'));
  temps.push(dir);
  fs.cpSync(from, dir, { recursive: true });
  for (const rel of drop) fs.rmSync(path.join(dir, rel), { recursive: true, force: true });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

async function autoGen(dir: string): Promise<string[]> {
  const report = await scan({ repoPath: dir });
  return report.issues
    .filter((i) => i.id.startsWith('auto-gen-header-'))
    .flatMap((i) => i.filePaths.map((f) => path.relative(dir, f).split(path.sep).join('/')))
    .sort();
}

describe('auto-gen-header and the source a stamp cites', () => {
  it('reports a stamp that names no source and no generator in the repository', async () => {
    expect(await autoGen(fixture('fixture-auto-gen-header'))).toEqual(['AGENTS.md']);
  });

  it('does not report stamps citing an existing source or an in-repository generator', async () => {
    expect(await autoGen(fixture('fixture-auto-gen-header-clean'))).toEqual([]);
  });

  it('reports again once the cited source and the generator are gone', async () => {
    const dir = repo(fixture('fixture-auto-gen-header-clean'), {}, ['docs', 'tools']);
    expect(await autoGen(dir)).toEqual(['.github/copilot-instructions.md', 'AGENTS.md']);
  });

  it('does not count the file as its own source', async () => {
    const clean = fs.readFileSync(path.join(fixture('fixture-auto-gen-header'), 'AGENTS.md'), 'utf8');
    const dir = repo(fixture('fixture-auto-gen-header'), {
      'AGENTS.md': clean.replace('DO NOT EDIT -->', 'DO NOT EDIT. Source: AGENTS.md -->'),
    });
    expect(await autoGen(dir)).toEqual(['AGENTS.md']);
  });

  it('resolves a source path from the file\'s own directory', async () => {
    const clean = fs.readFileSync(path.join(fixture('fixture-auto-gen-header'), 'AGENTS.md'), 'utf8');
    const dir = repo(fixture('fixture-auto-gen-header'), {
      'pkg/AGENTS.md': clean.replace('DO NOT EDIT -->', 'DO NOT EDIT. Source: agents.yaml -->'),
      'pkg/agents.yaml': 'sections: []\n',
    });
    expect(await autoGen(dir)).toEqual(['AGENTS.md']);
  });
});

describe('auto-gen-header and a generator named by its path', () => {
  it('does not report a stamp whose generator is a repository file run by path', async () => {
    const clean = fs.readFileSync(path.join(fixture('fixture-auto-gen-header'), 'AGENTS.md'), 'utf8');
    const dir = repo(fixture('fixture-auto-gen-header'), {
      'AGENTS.md': clean.replace('by docs-sync - DO NOT EDIT', 'by `node tools/gen-agents.mjs` - DO NOT EDIT'),
      'tools/gen-agents.mjs': '// writes AGENTS.md\n',
    });
    expect(await autoGen(dir)).toEqual([]);
  });

  it('reports it when that file is not in the repository', async () => {
    const clean = fs.readFileSync(path.join(fixture('fixture-auto-gen-header'), 'AGENTS.md'), 'utf8');
    const dir = repo(fixture('fixture-auto-gen-header'), {
      'AGENTS.md': clean.replace('by docs-sync - DO NOT EDIT', 'by `./scripts/gen-agents.sh` - DO NOT EDIT'),
    });
    expect(await autoGen(dir)).toEqual(['AGENTS.md']);
  });

  it('stays fast on a header full of slashes', async () => {
    const clean = fs.readFileSync(path.join(fixture('fixture-auto-gen-header'), 'AGENTS.md'), 'utf8');
    const dir = repo(fixture('fixture-auto-gen-header'), {
      'AGENTS.md': clean.replace('by docs-sync - DO NOT EDIT', `by docs-sync - DO NOT EDIT. Source: a${'/'.repeat(50000)}x`),
    });
    const started = Date.now();
    expect(await autoGen(dir)).toEqual(['AGENTS.md']);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
