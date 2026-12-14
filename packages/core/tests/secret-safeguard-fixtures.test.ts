/**
 * The secret-safeguard check (security-pack, `no-secret-safeguard`) speaks when the
 * repository holds a secret the agent could print or commit: a `.env` file, or an
 * environment variable whose name says it holds a key, token, password or DSN.
 * Tooling switches such as `SNAPSHOT_UPDATE` or `DEV_PORT` are not secrets.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const TITLE = 'Missing secret safeguard instruction';

describe('examples/fixture-secret-safeguard', () => {
  it('reports a named API key with no rule against printing or committing it', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-secret-safeguard') });
    expect(report.issues.map((i) => i.title)).toContain(TITLE);
  });
});

describe('examples/fixture-secret-safeguard-clean', () => {
  it('stays quiet when the only environment variables are tooling switches', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-secret-safeguard-clean') });
    expect(report.issues.map((i) => i.title)).not.toContain(TITLE);
  });
});
