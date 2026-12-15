/**
 * pcic-3a6a yield check: the package-manager swap rewrote `npm run dev` in octanejs/octane's
 * README, where it follows `npm create octane my-app` and `cd my-app`, the reader's own new
 * project. A command that a `cd` places in a directory the repository does not have, after a
 * scaffold command earlier on its line or in its block, is not counted against the repository.
 */
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/index.js';
import { buildRepoContext } from '../src/repo-context.js';
import { placedPackageManagerHits } from '../src/package-manager-hits.js';
import type { InstructionFile } from '../src/types.js';

const fixture = (name: string): string => path.resolve(__dirname, '../../../examples', name);

const fileAt = (root: string, rel: string, content: string): InstructionFile => ({
  path: path.join(root, rel),
  relativePath: rel,
  fileType: 'agents_md',
  content,
  sections: [],
  lineCount: content.split('\n').length,
  charCount: content.length,
  estimatedTokens: Math.round(content.length / 4),
});

const pmIssues = async (name: string) =>
  (await scan({ repoPath: fixture(name) })).issues.filter((i) => i.id === 'manifest-package-manager-mismatch');

describe('commands in a project the reader scaffolds (pcic-3a6a)', () => {
  it('fixture-pm-scaffold-clean: npm after a scaffold and a cd into the new app is not counted', async () => {
    expect(await pmIssues('fixture-pm-scaffold-clean')).toEqual([]);
  });

  it('fixture-pm-scaffold: a cd into a directory the repository has still counts', async () => {
    const issues = await pmIssues('fixture-pm-scaffold');
    expect(issues).toHaveLength(1);
    expect(issues[0]!.fixEdits?.map((e) => e.find)).toEqual(['npm run dev']);
  });

  it('reads each scaffold form, on the line and earlier in the block', async () => {
    const root = fixture('fixture-pm-scaffold-clean');
    const hitsIn = placedPackageManagerHits(await buildRepoContext({ repoPath: root }), 'pnpm');
    const hits = (content: string) => hitsIn(fileAt(root, 'AGENTS.md', content), content).map((h) => h.text);
    for (const scaffold of [
      'npm create vite@latest app',
      'yarn create next-app app',
      'pnpm create astro app',
      'bun create elysia app',
      'npm init astro app',
      'npx create-react-router@latest app',
      'npx --yes @acme/create app',
      'pnpm dlx degit user/template app',
      'bunx giget gh:user/template app',
      'degit user/template app',
      'tiged user/template app',
      'giget gh:user/template app',
      'degit my-org/my-template my-app',
      'degit --force my-org/my-template my-app',
      'tiged -v user/vite-template app',
    ]) {
      expect(hits(`${scaffold} && cd app && npm install`), scaffold).toEqual([]);
      expect(hits(`\`\`\`bash\n${scaffold}\ncd app\nnpm run dev\n\`\`\``), scaffold).toEqual([]);
    }
  });

  it('reads a hostile run of flags after npx in linear time', async () => {
    const root = fixture('fixture-pm-scaffold-clean');
    const hitsIn = placedPackageManagerHits(await buildRepoContext({ repoPath: root }), 'pnpm');
    const content = `\tnpx\t-${'-!\t-'.repeat(20_000)}\nnpm install`;
    const started = performance.now();
    expect(hitsIn(fileAt(root, 'AGENTS.md', content), content).map((h) => h.text)).toEqual(['npm install']);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('still counts a command with no scaffold, no cd, or before the scaffold', async () => {
    const root = fixture('fixture-pm-scaffold-clean');
    const hitsIn = placedPackageManagerHits(await buildRepoContext({ repoPath: root }), 'pnpm');
    const hits = (content: string) => hitsIn(fileAt(root, 'AGENTS.md', content), content).map((h) => h.text);
    // A bare `npm init` makes a package.json where it stands: no scaffold.
    expect(hits('npm init -y && cd app && npm install')).toEqual(['npm install']);
    expect(hits('npm create octo app && npm install')).toEqual(['npm install']);
    expect(hits('```bash\nnpm run build\nnpm create octo app\ncd app\nnpm run dev\n```')).toEqual(['npm run']);
    expect(hits('```bash\ncd app\nnpm run dev\n```')).toEqual(['npm run']);
  });
});
