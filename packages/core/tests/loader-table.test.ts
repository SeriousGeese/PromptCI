/**
 * The loader table (pcic-k1t3.2). Like provenance.test.ts, nothing here reads the
 * clock: the 90-day expiry is checked against fixed dates, and the weekly
 * provenance job (scripts/check-provenance.mjs) runs it with the real date.
 */

import { describe, it, expect } from 'vitest';
import {
  AGY_RULE_FILE_MAX_BYTES,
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

  it('is current on the day it was last checked', () => {
    expect(loaderTableDateProblems(LOADER_TABLE, '2026-12-11')).toEqual([]);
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

  it('#360: records ignore semantics, settings scopes and hooks for the harnesses S2 and S5 read', () => {
    const named = ['.gitignore', '.aiignore', '.geminiignore', '.cursorignore', '.codeiumignore'];
    for (const s of ['claude-code', 'codex', 'copilot-agent', 'copilot-vscode', 'gemini-cli', 'agy', 'cursor', 'windsurf', 'junie'] as const) {
      const r = loaderRow(s);
      expect(r.contentIgnore?.length, s).toBeGreaterThan(0);
      expect(r.settings, s).toBeDefined();
      expect(r.hooks, s).toBeDefined();
      // Every ignore file the issue names is either documented or recorded as undocumented, never left out.
      const mechanisms = r.contentIgnore!.map((c) => c.mechanism).join('\n');
      for (const m of named) {
        expect(mechanisms, `${s} ${m}`).toContain(m);
      }
      if (r.hooks!.status === 'documented') expect(r.hooks!.events.length, s).toBeGreaterThan(0);
    }
  });

  it('#360: agy is recorded but changes no scan output (no load-model agent)', () => {
    const agy = loaderRow('agy');
    expect(agy.agent).toBeUndefined();
    expect(loaderRow('copilot-vscode').agent).toBeUndefined();
    expect(agy.loads.join(' ')).toMatch(/AGENTS\.md/);
    expect(agy.limits.find((l) => l.unit === 'bytes')!.value).toBe(AGY_RULE_FILE_MAX_BYTES);
    expect(loaderRow('gemini-cli').caveat).toMatch(/replaced by Antigravity CLI/);
  });

  it('has a stable, content-derived revision', () => {
    expect(LOADER_TABLE_REVISION).toMatch(/^[0-9a-f]{12}$/);
    expect(core.LOADER_TABLE_REVISION).toBe(LOADER_TABLE_REVISION);
  });
});

describe('loaderTableDateProblems: the 90-day expiry', () => {
  it('fails a row checked more than 90 days ago, naming the pages to re-read', () => {
    const [problem, ...rest] = loaderTableDateProblems([row({ checkedOn: '2026-09-01' })], '2026-12-11');
    expect(rest).toEqual([]);
    expect(problem).toMatch(/codex: loader row checked 101 days ago/);
    expect(problem).toContain('learn.chatgpt.com');
  });

  it('passes a row exactly 90 days old and fails it a day later', () => {
    expect(loaderTableDateProblems([row({ checkedOn: '2026-09-12' })], '2026-12-11')).toEqual([]);
    expect(loaderTableDateProblems([row({ checkedOn: '2026-09-11' })], '2026-12-11')).toHaveLength(1);
  });

  it('fails the shipped table once it is 91 days old', () => {
    // Derived from the oldest row, so refreshing the table needs no edit here.
    const oldest = LOADER_TABLE.map((r) => r.checkedOn).sort()[0]!;
    const day = (offset: number) => new Date(Date.parse(`${oldest}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    expect(loaderTableDateProblems(LOADER_TABLE, day(90))).toEqual([]);
    expect(loaderTableDateProblems(LOADER_TABLE, day(91)).length).toBeGreaterThan(0);
  });

  it('rejects malformed and future dates, a row with no supporting source, and a duplicate row', () => {
    expect(loaderTableDateProblems([row({ checkedOn: '2026-02-30' })], '2026-12-11')[0]).toMatch(/not a YYYY-MM-DD/);
    expect(loaderTableDateProblems([row({ checkedOn: '2026-12-12' })], '2026-12-11')[0]).toMatch(/after/);
    const unsupported = row({ sources: [{ ...row().sources[0]!, stance: 'context' }] });
    expect(loaderTableDateProblems([unsupported], '2026-12-11')[0]).toMatch(/no supporting source/);
    expect(loaderTableDateProblems([row(), row()], '2026-12-11')[0]).toMatch(/duplicate row/);
  });
});
