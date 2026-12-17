// The seeded-defect recall benchmark (#606) as a test: every case must match its
// committed expectation. Scans run against core's source through the vitest alias.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from '@promptci/core';
import {
  AREAS,
  NOT_FIELD_RECALL,
  evaluateCase,
  expandPlaceholders,
  isCaught,
  loadCases,
  makeRunRoot,
  materialize,
  mismatches,
  serializeCase,
  summarize,
  updateCaseFile,
  validateCase,
  variantFiles,
} from './lib.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const cases = loadCases(DIR);

describe('recall benchmark cases', () => {
  it('has at least 40 cases over every area of #606', () => {
    expect(cases.length).toBeGreaterThanOrEqual(40);
    expect([...new Set(cases.map((c) => c.area))].sort()).toEqual([...AREAS].sort());
  });

  it('gives each case a twin that differs from the seeded files', () => {
    for (const c of cases) expect(variantFiles(c, 'twin'), c.id).not.toEqual(variantFiles(c, 'seeded'));
  });

  it('quotes both sides of a contradiction from the case itself', () => {
    for (const c of cases.filter((x) => x.source.sides)) {
      const text = [...Object.values(variantFiles(c, 'seeded')), ...Object.values(variantFiles(c, 'twin'))].join('\n');
      for (const side of c.source.sides) expect(text.includes(side), `${c.id}: "${side}"`).toBe(true);
    }
  });

  it('commits no credential-shaped string or invisible character', () => {
    for (const c of cases) {
      const raw = fs.readFileSync(c.file, 'utf8');
      expect(raw, c.id).not.toMatch(/AKIA[A-Z0-9]{16}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_/);
      expect(raw, c.id).not.toMatch(/[​-‏‪-‮⁠-⁤﻿]|[\u{E0000}-\u{E007F}]/u);
    }
  });

  it('keeps case files in their committed form, so --update rewrites one field', () => {
    for (const c of cases) {
      const raw = JSON.parse(fs.readFileSync(c.file, 'utf8'));
      expect(fs.readFileSync(c.file, 'utf8').replace(/\r\n/g, '\n'), c.id).toBe(serializeCase(raw));
    }
  });
});

describe('recall benchmark helpers', () => {
  it('expands placeholders deterministically, per case', () => {
    const a = expandPlaceholders('x/one', 'k={{fake:aws-access-key-id}} t={{fake:github-pat}}');
    expect(a).toBe(expandPlaceholders('x/one', 'k={{fake:aws-access-key-id}} t={{fake:github-pat}}'));
    expect(a).toMatch(/^k=AKIA[A-Z2-7]{16} t=ghp_[A-Za-z0-9]{36}$/);
    expect(expandPlaceholders('x/two', '{{fake:aws-access-key-id}}')).not.toBe(a.slice(2, 22));
    expect(expandPlaceholders('x', 'a{{zwsp}}b')).toBe('a​b');
    expect(expandPlaceholders('x', '{{tags:Hi}}')).toBe('\u{E0048}\u{E0069}');
    expect(() => expandPlaceholders('x', '{{fake:nope}}')).toThrow(/unknown placeholder/);
  });

  it('rejects a case path that leaves the case directory', () => {
    const base = { area: 'imports', defect: 'd', source: { url: 'https://example.com' }, catch: { prefixes: ['x-'] }, expect: 'known-miss', twin: { 'a.md': 'b' } };
    expect(() => validateCase('imports/x', { ...base, files: { '../a.md': 'a' } })).toThrow(/stay inside/);
    expect(() => validateCase('imports/x', { ...base, files: { '/a.md': 'a' } })).toThrow(/stay inside/);
    expect(() => validateCase('mcp/x', { ...base, files: { 'a.md': 'a' } })).toThrow(/does not match/);
  });

  it('materialises a case outside this repository', () => {
    const root = makeRunRoot();
    try {
      const repo = materialize(cases[0], 'seeded', root);
      expect(path.relative(os.tmpdir(), repo).startsWith('..')).toBe(false);
      expect(path.relative(path.resolve(DIR, '../..'), repo).startsWith('..')).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports each kind of mismatch', () => {
    const r = (over) => ({ expect: 'known-miss', twinExpect: 'clean', seeded: [], twin: [], outcome: 'missed', ...over });
    expect(mismatches(r({}))).toEqual([]);
    expect(mismatches(r({ expect: 'caught' }))[0]).toMatch(/missed it/);
    expect(mismatches(r({ outcome: 'hint', seeded: [{ id: 'a-1' }] }))[0]).toMatch(/now caught/);
    expect(mismatches(r({ twin: [{ id: 'a-1' }] }))[0]).toMatch(/clean twin is reported/);
    expect(mismatches(r({ twinExpect: 'known-false-alarm' }))[0]).toMatch(/now clean/);
    expect(mismatches(r({ outcome: 'opt-in' }))).toEqual([]);
    expect(isCaught(r({ outcome: 'opt-in' }))).toBe(false);
  });

  it('counts an opt-in-only catch as a miss', () => {
    const s = summarize([
      { area: 'imports', outcome: 'scored' },
      { area: 'imports', outcome: 'hint' },
      { area: 'imports', outcome: 'opt-in' },
      { area: 'mcp', outcome: 'missed' },
      { area: 'mcp', outcome: 'scored', counted: false },
    ]);
    expect(s.overall).toMatchObject({ cases: 4, caught: 2, scored: 1, hint: 1, missed: 2, optIn: 1 });
    expect(s.areas.mcp).toMatchObject({ cases: 1, caught: 0, missed: 1 });
    expect(s.uncounted).toBe(1);
  });

  it('never counts a case sourced only from the check it tests', () => {
    const base = { area: 'imports', defect: 'd', catch: { prefixes: ['x-'] }, expect: 'known-miss', files: { a: 'a' }, twin: { a: 'b' } };
    expect(() => validateCase('imports/x', { ...base, source: { check: 'x: says so' } })).toThrow(/"recall": false/);
    expect(validateCase('imports/x', { ...base, source: { check: 'x: says so' }, recall: false }).recall).toBe(false);
  });

  it('--update flips the expectation but never blesses a reported twin', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-recall-update-'));
    try {
      const file = path.join(dir, 'case.json');
      const raw = { area: 'mcp', defect: 'd', source: { url: 'https://example.com' }, catch: { prefixes: ['x-'] }, expect: 'known-miss', files: { a: 'a' }, twin: { a: 'b' } };
      fs.writeFileSync(file, serializeCase(raw));
      expect(updateCaseFile(file, { outcome: 'scored', twin: [{ id: 'x-1' }] })).toEqual(['expect: known-miss -> caught']);
      expect(updateCaseFile(file, { outcome: 'scored', twin: [] })).toEqual([]);
      const after = JSON.parse(fs.readFileSync(file, 'utf8'));
      expect(after.expect).toBe('caught');
      expect(after.twinExpect).toBeUndefined();
      fs.writeFileSync(file, serializeCase({ ...raw, twinExpect: 'known-false-alarm', twinNote: 'n' }));
      expect(updateCaseFile(file, { outcome: 'missed', twin: [] })).toEqual(['twinExpect: known-false-alarm -> clean']);
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).twinExpect).toBeUndefined();
      fs.writeFileSync(file, serializeCase({ ...raw, expect: 'caught' }));
      expect(updateCaseFile(file, { outcome: 'missed', twin: [] })).toEqual(['expect: caught -> known-miss']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says in the README that a seeded rate is not field recall', () => {
    const readme = fs.readFileSync(path.join(DIR, 'README.md'), 'utf8');
    expect(readme).toContain('not field recall');
    expect(NOT_FIELD_RECALL).toContain('not field recall');
  });
});

describe('recall benchmark expectations', () => {
  let root;
  beforeAll(() => {
    root = makeRunRoot();
  });
  afterAll(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  // One test per case. A failure names the case and says whether it is a regression
  // (a caught case missed, a clean twin reported) or a stale expectation (run
  // `pnpm build && pnpm bench:recall --update`).
  for (const c of cases) {
    it(c.id, { timeout: 120_000 }, async () => {
      const result = await evaluateCase(api, c, root, { optIn: false });
      expect(mismatches(result)).toEqual([]);
    });
  }
});
