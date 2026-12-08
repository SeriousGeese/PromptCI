/**
 * The loader table (pcic-k1t3.2). Like provenance.test.ts, nothing here reads the
 * clock: the 90-day expiry is checked against fixed dates, and the weekly
 * provenance job (scripts/check-provenance.mjs) runs it with the real date.
 */

import { describe, it, expect } from 'vitest';
import {
  BUGBOT_RULE_MAX_CHARS,
  CODEX_PROJECT_DOC_MAX_BYTES,
  LOADER_TABLE,
  LOADER_TABLE_REVISION,
  loaderRow,
  loaderTableDateProblems,
} from '../src/loader-table.js';
import type { LoaderRow } from '../src/loader-table.js';
import { CODEX_PROJECT_DOC_MAX_BYTES as MODEL_CODEX_LIMIT } from '../src/load-model.js';
import * as core from '../src/index.js';

const row = (over: Partial<LoaderRow> = {}): LoaderRow => ({ ...loaderRow('codex'), ...over });

describe('LOADER_TABLE', () => {
  it('has one row per required agent surface, each with a supporting source and a checked-on date', () => {
    const surfaces = LOADER_TABLE.map((r) => r.surface);
    for (const s of ['claude-code', 'codex', 'cursor', 'bugbot', 'copilot-agent', 'copilot-review', 'gemini-cli', 'windsurf'] as const) {
      expect(surfaces, s).toContain(s);
    }
    expect(new Set(surfaces).size).toBe(surfaces.length);
    for (const r of LOADER_TABLE) {
      expect(r.sources.some((s) => s.stance === 'supports' && /^https:\/\//.test(s.url)), r.surface).toBe(true);
      expect(r.checkedOn, r.surface).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r.loads.length, r.surface).toBeGreaterThan(0);
    }
  });

  it('is current on the day it was checked', () => {
    expect(loaderTableDateProblems(LOADER_TABLE, '2026-12-08')).toEqual([]);
  });

  it('is the source of the load model\'s Codex limit', () => {
    expect(MODEL_CODEX_LIMIT).toBe(CODEX_PROJECT_DOC_MAX_BYTES);
    expect(loaderRow('codex').limits[0]!.value).toBe(32 * 1024);
    expect(loaderRow('bugbot').limits[0]!.value).toBe(BUGBOT_RULE_MAX_CHARS);
  });

  it('records the 2026-11-14 corrections: Codex is not claimed to truncate silently; Copilot review reads the head branch', () => {
    expect(JSON.stringify(loaderRow('codex'))).not.toMatch(/without a warning|silently/i);
    expect(loaderRow('copilot-review').readsFrom).toBe('head-branch');
    expect(loaderRow('copilot-review').caveat).toMatch(/CLAUDE\.md/);
  });

  it('has a stable, content-derived revision', () => {
    expect(LOADER_TABLE_REVISION).toMatch(/^[0-9a-f]{12}$/);
    expect(core.LOADER_TABLE_REVISION).toBe(LOADER_TABLE_REVISION);
  });
});

describe('loaderTableDateProblems: the 90-day expiry', () => {
  it('fails a row checked more than 90 days ago, naming the pages to re-read', () => {
    const [problem, ...rest] = loaderTableDateProblems([row({ checkedOn: '2026-09-01' })], '2026-12-08');
    expect(rest).toEqual([]);
    expect(problem).toMatch(/codex: loader row checked 98 days ago/);
    expect(problem).toContain('learn.chatgpt.com');
  });

  it('passes a row exactly 90 days old and fails it a day later', () => {
    expect(loaderTableDateProblems([row({ checkedOn: '2026-09-09' })], '2026-12-08')).toEqual([]);
    expect(loaderTableDateProblems([row({ checkedOn: '2026-09-08' })], '2026-12-08')).toHaveLength(1);
  });

  it('fails the shipped table once it is 91 days old', () => {
    // Derived from the oldest row, so refreshing the table needs no edit here.
    const oldest = LOADER_TABLE.map((r) => r.checkedOn).sort()[0]!;
    const day = (offset: number) => new Date(Date.parse(`${oldest}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    expect(loaderTableDateProblems(LOADER_TABLE, day(90))).toEqual([]);
    expect(loaderTableDateProblems(LOADER_TABLE, day(91)).length).toBeGreaterThan(0);
  });

  it('rejects malformed and future dates, a row with no supporting source, and a duplicate row', () => {
    expect(loaderTableDateProblems([row({ checkedOn: '2026-02-30' })], '2026-12-08')[0]).toMatch(/not a YYYY-MM-DD/);
    expect(loaderTableDateProblems([row({ checkedOn: '2026-12-09' })], '2026-12-08')[0]).toMatch(/after/);
    const unsupported = row({ sources: [{ ...row().sources[0]!, stance: 'context' }] });
    expect(loaderTableDateProblems([unsupported], '2026-12-08')[0]).toMatch(/no supporting source/);
    expect(loaderTableDateProblems([row(), row()], '2026-12-08')[0]).toMatch(/duplicate row/);
  });
});
