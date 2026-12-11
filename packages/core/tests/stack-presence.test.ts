/**
 * #411: the .NET, Go and Rust packs read where project files sit: a mention alone, or
 * a project under docs or vendored code, does not make the repository that stack.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

async function stackFindings(name: string): Promise<string[]> {
  const report = await scan({ repoPath: path.join(EXAMPLES, name) });
  return report.issues.map((i) => i.id).filter((id) => /^(dotnet|go|rust)-/.test(id));
}

describe('fixture-stack-location (#411)', () => {
  it('reports the .NET pack for a project file in a source directory', async () => {
    expect(await stackFindings('fixture-stack-location')).toEqual(['dotnet-missing-validation-commands']);
  });

  it('stays clean when the only .NET projects are docs samples and vendored code', async () => {
    expect(await stackFindings('fixture-stack-location-clean')).toEqual([]);
  });
});
