/**
 * missing-context's security-rules finding ("No security or secret-handling rules found")
 * reads sanitization and supply-chain rules as security guidance, and still speaks when
 * the only near words are unrelated ("the chain of supply orders", "sane").
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const TITLE = 'No security or secret-handling rules found';

describe('examples/fixture-security-vocabulary', () => {
  it('reports no security guidance when the near words are unrelated', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-security-vocabulary') });
    expect(report.issues.map((i) => i.title)).toContain(TITLE);
  });
});

describe('examples/fixture-security-vocabulary-clean', () => {
  it('reads supply-chain and sanitization rules as security guidance', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-security-vocabulary-clean') });
    expect(report.issues.map((i) => i.title)).not.toContain(TITLE);
  });
});
