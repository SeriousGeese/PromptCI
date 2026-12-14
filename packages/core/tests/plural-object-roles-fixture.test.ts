/**
 * #446: a plural noun that is also a verb form ("queues", "prints") after an imperative verb.
 * fixture-plural-object-roles holds a rule of that shape followed by a place adverb ("Use Redis
 * queues everywhere."), which read as a description, so the prohibition of the same thing further
 * down was not paired with it. fixture-plural-object-roles-clean holds the near misses: noun
 * subjects that open with a word that is also a verb ("Add mode prints a summary", "Type metadata
 * records a label") beside the same prohibitions.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { isRule, sentenceRoles } from '../src/sentence-roles.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const conflicts = async (name: string) =>
  (await scan({ repoPath: path.join(EXAMPLES, name) })).issues.filter((i) => i.category === 'conflict').map((i) => `${i.severity} ${i.title}`);
const rules = (name: string) =>
  sentenceRoles(fs.readFileSync(path.join(EXAMPLES, name, 'AGENTS.md'), 'utf8'))
    .sentences.filter(isRule)
    .map((s) => s.text);

describe('a plural object that is also a verb form (#446)', () => {
  it('fixture-plural-object-roles: the rule is read as one, and pairs with its prohibition', async () => {
    expect(rules('fixture-plural-object-roles')).toEqual([
      'Use Redis queues everywhere.',
      'Add debug prints liberally while a job is under investigation.',
      'Keep queue names consistent across workers.',
      'Never use Redis queues.',
      'Never add debug prints.',
    ]);
    expect(await conflicts('fixture-plural-object-roles')).toEqual(['warning Possible conflicting instruction: Redis queues']);
  });

  it('fixture-plural-object-roles-clean: noun subjects stay descriptions', async () => {
    expect(rules('fixture-plural-object-roles-clean')).toEqual(['Never use Redis queues.', 'Never add debug prints.']);
    expect(await conflicts('fixture-plural-object-roles-clean')).toEqual([]);
  });
});
