/**
 * #567: a root package.json with no TypeScript evidence does not outrank
 * another language's root marker. The clean twin is a Go module whose
 * package.json only publishes the binary on npm; the fixture is a TypeScript
 * project beside a go.mod whose instructions say nothing about TypeScript.
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan } from '../src/scan.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(__dirname, '../../../examples');
const FIXTURE = path.join(EXAMPLES, 'fixture-go-npm-packaging');
const CLEAN = path.join(EXAMPLES, 'fixture-go-npm-packaging-clean');

const TS_TITLE = 'Missing TypeScript-specific context';

async function report(repoPath: string) {
  const result = await scan({ repoPath });
  return {
    projectType: result.projectType,
    missingContext: result.issues.filter((i) => i.id.startsWith('missing-context')).map((i) => i.title),
  };
}

function copyOf(fixture: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-go-npm-packaging-'));
  fs.cpSync(fixture, root, { recursive: true });
  return root;
}

function editManifest(root: string, edit: (manifest: Record<string, Record<string, string>>) => void): void {
  const manifestPath = path.join(root, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  edit(manifest);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

describe('fixture-go-npm-packaging (#567)', () => {
  it('a TypeScript project beside a go.mod is TypeScript, and the missing guidance is reported', async () => {
    expect(fs.existsSync(path.join(FIXTURE, 'go.mod'))).toBe(true);
    const { projectType, missingContext } = await report(FIXTURE);
    expect(projectType).toBe('typescript');
    expect(missingContext).toEqual([TS_TITLE]);
  });

  it('a Go module with a packaging-only package.json is Go and reports no missing context', async () => {
    expect(fs.existsSync(path.join(CLEAN, 'package.json'))).toBe(true);
    const { projectType, missingContext } = await report(CLEAN);
    expect(projectType).toBe('go');
    expect(missingContext).toEqual([]);
  });

  it('the evidence decides: the clean twin with a typescript dependency is TypeScript', async () => {
    const root = copyOf(CLEAN);
    try {
      editManifest(root, (manifest) => {
        manifest.devDependencies = { typescript: '^5.6.0' };
      });
      const { projectType, missingContext } = await report(root);
      expect(projectType).toBe('typescript');
      expect(missingContext).toEqual([TS_TITLE]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('the evidence decides: the fixture without its TypeScript dependency and sources is Go', async () => {
    const root = copyOf(FIXTURE);
    try {
      editManifest(root, (manifest) => {
        delete manifest.devDependencies.typescript;
      });
      fs.rmSync(path.join(root, 'src'), { recursive: true });
      const { projectType, missingContext } = await report(root);
      expect(projectType).toBe('go');
      expect(missingContext).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('the marker decides: the clean twin without its go.mod is typed by its package.json', async () => {
    const root = copyOf(CLEAN);
    try {
      fs.rmSync(path.join(root, 'go.mod'));
      const { projectType, missingContext } = await report(root);
      expect(projectType).toBe('typescript');
      expect(missingContext).toEqual([TS_TITLE]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
