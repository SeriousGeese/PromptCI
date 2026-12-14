/**
 * #556: a `pages/` (or `app/`) directory beside a root package.json is not
 * enough to call a project Next.js. A package.json has to declare `next`, or a
 * next.config.* has to be there. The fixture is a Next.js project that says
 * nothing about Next.js; its clean twin is a Vite site that lives in `pages/`.
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan } from '../src/scan.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(__dirname, '../../../examples');
const FIXTURE = path.join(EXAMPLES, 'fixture-nextjs-detection');
const CLEAN = path.join(EXAMPLES, 'fixture-nextjs-detection-clean');

const NEXT_TITLE = 'Missing Next.js-specific context';

async function report(repoPath: string) {
  const result = await scan({ repoPath });
  return {
    projectType: result.projectType,
    missingContext: result.issues.filter((i) => i.id.startsWith('missing-context')).map((i) => i.title),
  };
}

function copyOf(fixture: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-nextjs-detection-'));
  fs.cpSync(fixture, root, { recursive: true });
  return root;
}

describe('fixture-nextjs-detection (#556)', () => {
  it('a pages/ project whose package.json declares next is Next.js, and the missing guidance is reported', async () => {
    const { projectType, missingContext } = await report(FIXTURE);
    expect(projectType).toBe('nextjs');
    expect(missingContext).toEqual([NEXT_TITLE]);
  });

  it('a Vite site in pages/ is not Next.js and reports no missing context', async () => {
    expect(fs.existsSync(path.join(CLEAN, 'pages', 'vite.config.ts'))).toBe(true);
    const { projectType, missingContext } = await report(CLEAN);
    expect(projectType).toBe('typescript');
    expect(missingContext).toEqual([]);
  });

  it('the dependency decides: the clean twin with next declared is Next.js', async () => {
    const root = copyOf(CLEAN);
    try {
      const manifestPath = path.join(root, 'package.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      manifest.dependencies = { next: '^16.4.6' };
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      const { projectType, missingContext } = await report(root);
      expect(projectType).toBe('nextjs');
      expect(missingContext).toEqual([NEXT_TITLE]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('the dependency decides: the fixture without next is not Next.js', async () => {
    const root = copyOf(FIXTURE);
    try {
      const manifestPath = path.join(root, 'package.json');
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      delete manifest.dependencies.next;
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      const { projectType, missingContext } = await report(root);
      expect(projectType).toBe('typescript');
      expect(missingContext).not.toContain(NEXT_TITLE);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
