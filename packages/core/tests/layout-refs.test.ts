/**
 * #411: path checks read the repository layout. A reference is resolved from the
 * directory the text around it points at, from the root of the one package that
 * holds it, from a skill subdirectory the skill names, and, for a link scanned under
 * its own name, from the real file's directory. Each is confirmed by the repository.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { detectDeadReferences } from '../src/dead-references.js';
import type { InstructionFile } from '../src/types.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';
import { DEAD_REF_CHECKS } from './dead-ref-opt-in.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

function pathFindings(issues: Array<{ id: string; title: string; locations: Array<{ startLine?: number }> }>): string[] {
  return issues
    .filter((i) => /^(dead-ref|ai-config-skill-dead-ref|skill-supply-chain-missing-script)-/.test(i.id))
    .map((i) => `${i.id.replace(/-[0-9a-f]{12}$/, '')}:${i.locations[0]?.startLine} ${i.title}`);
}

async function scanRepo(files: Record<string, string>): Promise<string[]> {
  const repo = makeTempRepo('promptci-layout-refs-');
  try {
    for (const [rel, text] of Object.entries(files)) writeFile(repo, rel, text);
    return pathFindings((await scan({ checks: DEAD_REF_CHECKS, repoPath: repo })).issues);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

const TWO_PACKAGES = {
  'package.json': '{ "scripts": { "test": "x" } }',
  'apps/ext/package.json': '{}',
  'apps/web/package.json': '{}',
  'apps/ext/docs/usage.md': '# Usage\n',
  'apps/web/docs/usage.md': '# Usage\n',
};

describe('fixture-layout-refs (#411)', () => {
  it('still reports a path two packages hold, one deeper in a package, an unnamed skill subdirectory and an unplaced script', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: path.join(EXAMPLES, 'fixture-layout-refs') });
    expect(pathFindings(report.issues)).toEqual([
      'dead-ref:7 Broken file reference: pack.mjs',
      'dead-ref:9 Broken file reference: util.mjs',
      'ai-config-skill-dead-ref:8 Skill references a bundled file that does not exist',
      'skill-supply-chain-missing-script:13 Skill invokes a script that is not bundled with it',
    ]);
  });

  it('stays clean when the layout places each path', async () => {
    const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: path.join(EXAMPLES, 'fixture-layout-refs-clean') });
    expect(pathFindings(report.issues)).toEqual([]);
  });
});

describe('the directory the text points at (#411)', () => {
  it('reads a code-span path from the package its heading names', async () => {
    expect(await scanRepo({ ...TWO_PACKAGES, 'AGENTS.md': '# X\n\n## Extension (`apps/ext`)\n\nSee `docs/usage.md`.\n' })).toEqual([]);
  });

  it('reports it when nothing near it names one of the packages', async () => {
    expect(await scanRepo({ ...TWO_PACKAGES, 'AGENTS.md': '# X\n\n## Extension\n\nSee `docs/usage.md`.\n' })).toEqual([
      'dead-ref:5 Broken file reference: usage.md',
    ]);
  });

  it('never moves a markdown link: it is written relative to its file', async () => {
    expect(await scanRepo({ ...TWO_PACKAGES, 'AGENTS.md': '# X\n\n## Extension (`apps/ext`)\n\nSee [usage](docs/usage.md).\n' })).toEqual([
      'dead-ref:5 Broken file reference: usage.md',
    ]);
  });
});

function instructionFile(repo: string, rel: string, content: string, realRelativePath?: string): InstructionFile {
  return {
    path: path.join(repo, rel),
    relativePath: rel,
    ...(realRelativePath !== undefined ? { realRelativePath } : {}),
    fileType: 'agents',
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

describe('only a path the repository holds is placed (#411 review)', () => {
  it('reports a path whose directory exists in the named package but whose file does not', async () => {
    expect(await scanRepo({ ...TWO_PACKAGES, 'AGENTS.md': '# X\n\n## Extension (`apps/ext`)\n\nSee `docs/gone.md`.\n' })).toEqual([
      'dead-ref:5 Broken file reference: gone.md',
    ]);
  });

  it('does not count a fixture package as the one package holding a path', async () => {
    expect(
      await scanRepo({
        'package.json': '{}',
        'examples/demo/package.json': '{}',
        'examples/demo/scripts/pack.mjs': 'export {};\n',
        'AGENTS.md': '# X\n\nPackaging lives in `scripts/pack.mjs`.\n',
      }),
    ).toEqual(['dead-ref:3 Broken file reference: pack.mjs']);
  });

  it('does not count a fixture or example package as the one package holding a skill path', async () => {
    const skill = '---\nname: demo\ndescription: Packs the extension for release and explains the script for the agent.\n---\n\n' +
      '- Packager: `scripts/pack.mjs`\n';
    expect(
      await scanRepo({
        'package.json': '{}',
        'examples/demo/package.json': '{}',
        'examples/demo/scripts/pack.mjs': 'export {};\n',
        '.agents/skills/demo/SKILL.md': skill,
      }),
    ).toEqual(['ai-config-skill-dead-ref:6 Skill references a bundled file that does not exist']);
  });

  it('resolves a root-relative skill path (the root is looked up before the layout)', async () => {
    const skill = '---\nname: demo\ndescription: Packs the extension for release and explains the script for the agent.\n---\n\n' +
      '- Packager: `scripts/pack.mjs`\n';
    expect(
      await scanRepo({
        'package.json': '{}',
        'scripts/pack.mjs': 'export {};\n',
        'apps/ext/package.json': '{}',
        '.agents/skills/demo/SKILL.md': skill,
      }),
    ).toEqual([]);
  });

  it('does not read a skill subdirectory as named when only a URL mentions it', async () => {
    const skill = '---\nname: demo\ndescription: Explains where the reference pages for the demo skill live for the agent.\n---\n\n' +
      'Upstream docs: https://docs.example.com/references/\n\n- Tools: `tools/REFERENCE.md`\n';
    expect(
      await scanRepo({
        '.agents/skills/demo/SKILL.md': skill,
        '.agents/skills/demo/references/tools/REFERENCE.md': '# Tools\n',
      }),
    ).toEqual(['ai-config-skill-dead-ref:8 Skill references a bundled file that does not exist']);
  });

  it('keeps reporting a skill script when the text says it runs from the repository root', async () => {
    const skill = '---\nname: demo\ndescription: Builds the extension index from the repository root for the agent.\n---\n\n' +
      '## Extension (`apps/ext`)\n\nFrom the repository root:\n\n```bash\nnode scripts/build-index.mjs\n```\n';
    expect(
      await scanRepo({
        'apps/ext/package.json': '{}',
        'apps/ext/scripts/build-index.mjs': 'export {};\n',
        '.agents/skills/demo/SKILL.md': skill,
      }),
    ).toEqual(['skill-supply-chain-missing-script:11 Skill invokes a script that is not bundled with it']);
  });
});

describe('a link scanned under its own name (#411)', () => {
  it('resolves a link from the real file\'s directory, and still reports one missing from both', () => {
    const repo = makeTempRepo('promptci-layout-real-');
    try {
      writeFile(repo, 'docs/guide.md', '# Guide\n');
      const text = 'Read [the guide](./guide.md) and [the gone page](./gone.md).\n';
      const asLink = detectDeadReferences([instructionFile(repo, 'CONTRIBUTING.md', text, 'docs/contributing.md')], repo);
      expect(asLink.map((i) => i.title)).toEqual(['Broken file reference: gone.md']);
      const asItself = detectDeadReferences([instructionFile(repo, 'CONTRIBUTING.md', text)], repo);
      expect(asItself.map((i) => i.title).sort()).toEqual(['Broken file reference: gone.md', 'Broken file reference: guide.md']);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it('a real symlink records where its text lives (skipped without symlink permission)', async () => {
    const repo = makeTempRepo('promptci-layout-link-');
    try {
      writeFile(repo, 'docs/agent-guide.md', '# Agents\n\nRead [the guide](./guide.md) first.\n');
      writeFile(repo, 'docs/guide.md', '# Guide\n');
      try {
        fs.symlinkSync('docs/agent-guide.md', path.join(repo, 'AGENTS.md'));
      } catch {
        return; // no symlink permission on this machine (Windows without developer mode)
      }
      const report = await scan({ checks: DEAD_REF_CHECKS, repoPath: repo });
      const agents = report.filesScanned.find((f) => f.relativePath === 'AGENTS.md');
      expect(agents?.realRelativePath).toBe('docs/agent-guide.md');
      expect(pathFindings(report.issues)).toEqual([]);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
