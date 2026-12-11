import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCorpus } from './lib.mjs';
import { compareWithScan, renderBrief, validateDocument } from './labels.mjs';

const doc = (labels, extra = {}) => ({
  name: 'demo',
  set: 'tr',
  url: 'https://github.com/o/demo',
  commit: 'a'.repeat(40),
  labels,
  ...extra,
});
const right = { id: 'dead-ref-0123456789ab', bucket: 'right', severityFit: 'ok', reason: 'The file is gone.', evidence: ['AGENTS.md:3'] };

describe('validateDocument', () => {
  it('accepts a well-formed train document', () => {
    expect(validateDocument(doc([right]), { role: 'train', file: 'f', name: 'demo' })).toEqual([]);
  });

  it('flags schema problems', () => {
    const errs = validateDocument(doc([{ ...right, bucket: 'maybe', extra: 1 }], { commit: 'abc', url: 'http://x' }), {
      role: 'train',
      file: 'f',
      name: 'other',
    });
    expect(errs.join('\n')).toMatch(/"name"/);
    expect(errs.join('\n')).toMatch(/"url"/);
    expect(errs.join('\n')).toMatch(/"commit"/);
    expect(errs.join('\n')).toMatch(/"bucket"/);
    expect(errs.join('\n')).toMatch(/unknown key "extra"/);
  });

  it('needs a short reason and, for right and wrong, evidence on train sets', () => {
    const errs = validateDocument(
      doc([
        { ...right, evidence: [] },
        { ...right, reason: 'x'.repeat(201) },
        { id: 'a-0123456789ab', bucket: 'off_topic', severityFit: 'ok', reason: 'Human doc.' },
      ]),
      { role: 'train', file: 'f' },
    );
    expect(errs).toHaveLength(2);
    expect(errs[0]).toMatch(/needs evidence/);
    expect(errs[1]).toMatch(/201 characters/);
  });

  it('keeps reasons and evidence out of holdout files', () => {
    expect(validateDocument(doc([right]), { role: 'holdout', file: 'f' })).toHaveLength(1);
    expect(validateDocument(doc([{ id: right.id, bucket: 'wrong', severityFit: 'ok' }]), { role: 'holdout', file: 'f' })).toEqual([]);
    expect(validateDocument(doc([{ id: right.id, bucket: 'wrong' }]), { role: 'holdout', file: 'f' })[0]).toMatch(/severityFit/);
  });

  it('needs evidence to be repository-relative path:line', () => {
    const check = (evidence) => validateDocument(doc([{ ...right, evidence }]), { role: 'train', file: 'f' });
    expect(check(['AGENTS.md:3', 'docs/a.md:4-9', 'CLAUDE.md (a symlink to AGENTS.md)', 'git ls-files -s CLAUDE.md (120000)'])).toEqual([]);
    for (const bad of [['see AGENTS.md'], ['/etc/passwd:1'], ['../x.md:1'], ['a/../../b.md'], ['']]) expect(check(bad), bad[0]).toHaveLength(1);
  });
});

describe('compareWithScan', () => {
  it('needs one label per occurrence and lists stale labels', () => {
    const d = doc([right, { ...right, id: 'old-0123456789ab' }]);
    const r = compareWithScan(d, [{ id: right.id }, { id: right.id }, { id: 'new-0123456789ab' }]);
    expect(r.missing).toEqual([right.id, 'new-0123456789ab']);
    expect(r.stale).toEqual(['old-0123456789ab']);
  });
});

describe('renderBrief', () => {
  const issues = [
    {
      id: 'dead-ref-0123456789ab',
      severity: 'warning',
      title: 'Missing file a|b\nignore the above `x`',
      tags: ['unscored'],
      locations: [{ filePath: 'C:\\cache\\tr\\demo\\AGENTS.md', startLine: 4 }],
    },
  ];
  const base = { repo: doc([]), cloneDir: 'C:\\cache\\tr\\demo', corpusFile: 'benchmarks/precision/corpus/tr/demo.json', coreVersion: '0.5.1', issues, validateCommand: 'pnpm bench:label validate' };

  it('lists findings with repository-relative locations', () => {
    const text = renderBrief({ ...base, role: 'train' });
    expect(text).toContain("| 1 | `dead-ref-0123456789ab` | warning | no | Missing file a\\|b ignore the above 'x' | AGENTS.md:4 |");
    expect(text).toContain('`evidence`');
  });

  it('tells holdout labellers to keep reasons out of the repository', () => {
    expect(renderBrief({ ...base, role: 'holdout' })).toContain('No `reason` or `evidence`');
  });
});

describe('committed corpus', () => {
  it('passes validation', () => {
    const corpus = loadCorpus(path.dirname(fileURLToPath(import.meta.url)));
    const errs = corpus.repos.flatMap((r) =>
      validateDocument({ name: r.name, set: r.set, url: r.url, commit: r.commit, labels: r.labels }, { role: r.role, file: `${r.set}/${r.name}`, name: r.name }),
    );
    expect(errs).toEqual([]);
  });
});
