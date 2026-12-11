/**
 * #410: the load model's provenance spans and the graded "do these two spans
 * share a load set?" answer that cross-file checks scope by.
 */

import { describe, it, expect } from 'vitest';
import { buildLoadModel, codexCutOff, coLoaded, loadSetsOf, resolveLoaded, shareLoadSet, CODEX_PROJECT_DOC_MAX_BYTES } from '../src/load-model.js';
import type { InstructionFile } from '../src/types.js';

function file(relPath: string, content: string, fileType: InstructionFile['fileType'], aliasOf?: string): InstructionFile {
  return {
    path: `/repo/${relPath}`,
    relativePath: relPath,
    fileType,
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.ceil(content.length / 4),
    ...(aliasOf !== undefined ? { aliasOf } : {}),
  } as InstructionFile;
}

const spanOf = (model: ReturnType<typeof buildLoadModel>, agent: string, cwd: string) =>
  model.contexts.find((c) => c.agent === agent && c.cwd === cwd)!.spans!.map((s) => ({
    file: s.file.relativePath,
    reason: s.reason,
    ...(s.via ? { via: s.via.relativePath } : {}),
    ...(s.loadedAs ? { loadedAs: s.loadedAs } : {}),
    ...(s.endLine ? { endLine: s.endLine } : {}),
  }));

describe('#410 load spans: each file in a context says why it is there', () => {
  it('records memory files, always-on rules and imports with their importer, in load order', () => {
    const claude = file('CLAUDE.md', '# Project\n\nSee @docs/testing.md for tests.\n', 'claude');
    const testing = file('docs/testing.md', '# Testing\n\nRun the suite.\n', 'docs');
    const rule = file('.claude/rules/style.md', '# Style\n\nTwo spaces.\n', 'claude');
    const model = buildLoadModel([claude, testing, rule]);
    expect(spanOf(model, 'claude-code', '')).toEqual([
      { file: 'CLAUDE.md', reason: 'memory' },
      { file: '.claude/rules/style.md', reason: 'rule' },
      { file: 'docs/testing.md', reason: 'import', via: 'CLAUDE.md' },
    ]);
  });

  it('marks AGENTS.md read by Claude Code as a fallback, and by Codex as its chain', () => {
    const model = buildLoadModel([file('AGENTS.md', '# Agents\n\nRun tests.\n', 'agents')]);
    expect(spanOf(model, 'claude-code', '')).toEqual([{ file: 'AGENTS.md', reason: 'agents-fallback' }]);
    expect(spanOf(model, 'codex', '')).toEqual([{ file: 'AGENTS.md', reason: 'agents-chain' }]);
  });

  it('names the symlinked name an agent loads, while the span holds the real file', () => {
    const agents = file('AGENTS.md', '# Agents\n\nRun tests.\n', 'agents');
    const link = file('CLAUDE.md', agents.content, 'claude', 'AGENTS.md');
    const model = buildLoadModel([agents], [link]);
    expect(spanOf(model, 'claude-code', '')).toEqual([{ file: 'AGENTS.md', reason: 'memory', loadedAs: 'CLAUDE.md' }]);
    expect(resolveLoaded(model, 'CLAUDE.md')).toBe(agents);
    expect(loadSetsOf(model, 'CLAUDE.md').map((x) => x.context.agent)).toEqual(['claude-code', 'codex']);
  });

  it("gives Codex's cut-off file the last line it reads", () => {
    const root = file('AGENTS.md', '# Root\n\nShort.\n', 'agents');
    const big = file('pkg/AGENTS.md', Array.from({ length: 2000 }, (_, i) => `- rule ${i}: ${'x'.repeat(40)}`).join('\n'), 'agents');
    const model = buildLoadModel([root, big]);
    const spans = spanOf(model, 'codex', 'pkg');
    expect(spans[0]).toEqual({ file: 'AGENTS.md', reason: 'agents-chain' });
    expect(spans[1]!.file).toBe('pkg/AGENTS.md');
    expect(spans[1]!.endLine).toBe(codexCutOff([root, big])!.line);
    expect(spans[1]!.endLine).toBeLessThan(2000);
    expect(Buffer.byteLength(root.content) + Buffer.byteLength(big.content)).toBeGreaterThan(CODEX_PROJECT_DOC_MAX_BYTES);
  });

  it("marks Copilot's agent-instructions file apart from its own instructions", () => {
    const copilot = file('.github/copilot-instructions.md', '# Copilot\n\nUse pnpm.\n', 'copilot');
    const agents = file('AGENTS.md', '# Agents\n\nRun tests.\n', 'agents');
    const model = buildLoadModel([copilot, agents]);
    expect(spanOf(model, 'copilot', '')).toEqual([
      { file: '.github/copilot-instructions.md', reason: 'rule' },
      { file: 'AGENTS.md', reason: 'agent-file' },
    ]);
  });

  it('names the symlinked name an @ import used, while the span holds the real file', () => {
    const real = file('shared/rules.md', '# Rules\n\nRun tests.\n', 'docs');
    const link = file('docs/rules.md', real.content, 'docs', 'shared/rules.md');
    const claude = file('CLAUDE.md', '# Project\n\n@docs/rules.md\n', 'claude');
    const gemini = file('GEMINI.md', '# Project\n\n@shared/rules.md\n', 'gemini');
    const model = buildLoadModel([real, claude, gemini], [link]);
    expect(spanOf(model, 'claude-code', '')).toContainEqual({ file: 'shared/rules.md', reason: 'import', via: 'CLAUDE.md', loadedAs: 'docs/rules.md' });
    // Imported by its own name: no loadedAs.
    expect(spanOf(model, 'gemini-cli', '')).toContainEqual({ file: 'shared/rules.md', reason: 'import', via: 'GEMINI.md' });
  });

  it('names, in each context, the importer that context loads', () => {
    const shared = file('docs/shared.md', '# Shared\n\nShared rules.\n', 'docs');
    const a = file('packages/a/CLAUDE.md', '# A\n\n@../../docs/shared.md\n', 'claude');
    const b = file('packages/b/CLAUDE.md', '# B\n\n@../../docs/shared.md\n', 'claude');
    const gemini = file('packages/b/GEMINI.md', '# B Gemini\n\n@../../docs/shared.md\n', 'gemini');
    const model = buildLoadModel([shared, a, b, gemini]);
    expect(spanOf(model, 'claude-code', 'packages/a')).toContainEqual({ file: 'docs/shared.md', reason: 'import', via: 'packages/a/CLAUDE.md' });
    expect(spanOf(model, 'claude-code', 'packages/b')).toContainEqual({ file: 'docs/shared.md', reason: 'import', via: 'packages/b/CLAUDE.md' });
    expect(spanOf(model, 'gemini-cli', 'packages/b')).toContainEqual({ file: 'docs/shared.md', reason: 'import', via: 'packages/b/GEMINI.md' });
  });

  it('keeps spans in step with files in every context', () => {
    const files = [
      file('CLAUDE.md', '# P\n\n@docs/x.md\n', 'claude'),
      file('docs/x.md', '# X\n\nx.\n', 'docs'),
      file('AGENTS.md', '# A\n\na.\n', 'agents'),
      file('pkg/AGENTS.override.md', '# O\n\no.\n', 'agents'),
      file('GEMINI.md', '# G\n\ng.\n', 'gemini'),
      file('.cursor/rules/a.mdc', '---\nalwaysApply: true\n---\n# R\n\nr.\n', 'cursor'),
      file('.github/copilot-instructions.md', '# C\n\nc.\n', 'copilot'),
    ];
    const model = buildLoadModel(files);
    for (const ctx of model.contexts) expect(ctx.spans!.map((s) => s.file)).toEqual(ctx.files);
  });

  it('marks the generic context of a repository with no agent file as the fallback', () => {
    const model = buildLoadModel([file('.instructions.md', '# Notes\n\nUse pnpm.\n', 'unknown')]);
    expect(model.fallback).toBe(true);
    expect(model.contexts[0]!.spans!.every((s) => s.reason === 'fallback')).toBe(true);
  });
});

describe('#410 shareLoadSet: how closely one agent holds two spans', () => {
  const rootAgents = file('AGENTS.md', '# Root\n\nRun tests.\n', 'agents');
  const pkgA = file('packages/a/AGENTS.md', '# A\n\nUse vitest.\n', 'agents');
  const pkgB = file('packages/b/AGENTS.md', '# B\n\nUse jest.\n', 'agents');
  const ruleTs = file('.cursor/rules/ts.mdc', '---\nglobs: src/**/*.ts\n---\n# TS\n\nStrict mode.\n', 'cursor');
  const rulePy = file('.cursor/rules/py.mdc', '---\nglobs: scripts/**/*.py\n---\n# Py\n\nUse ruff.\n', 'cursor');
  const readme = file('README.md', '# Readme\n\nInstall with pnpm.\n', 'readme');
  const files = [rootAgents, pkgA, pkgB, ruleTs, rulePy, readme];
  const model = buildLoadModel(files);

  it('answers same-file for two spans of one file', () => {
    const share = shareLoadSet(model, { file: pkgA, startLine: 1, endLine: 1 }, { file: pkgA, startLine: 3 });
    expect(share.level).toBe('same-file');
  });

  it('answers same-context for a root file and a nested one in the nested session, with the agents that load both', () => {
    const share = shareLoadSet(model, { file: rootAgents }, { file: pkgA });
    expect(share.level).toBe('same-context');
    expect(share.contexts).toContainEqual({ agent: 'codex', cwd: 'packages/a' });
    expect(share.agents).toContain('codex');
    expect(share.agents).toContain('claude-code');
  });

  it('never puts sibling packages in one context; only an agent that loads subdirectory files lazily may hold both', () => {
    const share = shareLoadSet(model, { file: pkgA }, { file: pkgB });
    expect(share.level).toBe('same-session');
    expect(share.contexts).toEqual([]);
    expect(share.agents).not.toContain('codex');
  });

  it('answers never for rules whose globs cannot match the same file', () => {
    expect(shareLoadSet(model, { file: ruleTs }, { file: rulePy }).level).toBe('never');
  });

  it('answers on-request for a README nothing imports', () => {
    expect(shareLoadSet(model, { file: readme }, { file: pkgA }).level).toBe('on-request');
  });

  it('resolves a symlinked name to the file it stands for, and unknown files share nothing', () => {
    const agents = file('AGENTS.md', '# Agents\n\nRun tests.\n', 'agents');
    const link = file('CLAUDE.md', agents.content, 'claude', 'AGENTS.md');
    const m = buildLoadModel([agents], [link]);
    expect(shareLoadSet(m, { file: 'CLAUDE.md' }, { file: 'AGENTS.md' }).level).toBe('same-file');
    expect(shareLoadSet(m, { file: 'nope.md' }, { file: 'AGENTS.md' }).level).toBe('never');
  });

  it('does not count a span past Codex\'s byte limit as loaded by Codex', () => {
    const big = file('pkg/AGENTS.md', Array.from({ length: 2000 }, (_, i) => `- rule ${i}: ${'x'.repeat(40)}`).join('\n'), 'agents');
    const m = buildLoadModel([rootAgents, big]);
    const early = shareLoadSet(m, { file: rootAgents }, { file: big, startLine: 2 });
    const late = shareLoadSet(m, { file: rootAgents }, { file: big, startLine: 1990 });
    expect(early.agents).toContain('codex');
    expect(late.level).toBe('same-context');
    expect(late.agents).toEqual(['claude-code']);
  });

  it('does not let a Codex session stand in for a span past its byte limit', () => {
    const root = file('AGENTS.override.md', '# Root\n\nShort.\n', 'agents');
    const big = file('pkg/AGENTS.override.md', Array.from({ length: 2000 }, (_, i) => `- rule ${i}: ${'x'.repeat(40)}`).join('\n'), 'agents');
    const m = buildLoadModel([root, big]);
    expect(m.agents).toEqual(['codex']);
    expect(shareLoadSet(m, { file: root }, { file: big, startLine: 2 }).agents).toEqual(['codex']);
    expect(shareLoadSet(m, { file: root }, { file: big, startLine: 1990 }).level).toBe('never');
  });

  it('accepts a path written with ./ or backslashes', () => {
    expect(shareLoadSet(model, { file: './packages/a/AGENTS.md' }, { file: 'packages\\a\\AGENTS.md' }).level).toBe('same-file');
  });

  it('never pairs a command with a README', () => {
    const cmd = file('.claude/commands/release.md', '# Release\n\nTag it.\n', 'command');
    const m = buildLoadModel([file('CLAUDE.md', '# P\n\np.\n', 'claude'), cmd, readme]);
    expect(shareLoadSet(m, { file: cmd }, { file: readme }).level).toBe('never');
    expect(coLoaded(m, cmd, readme)).toBe(false);
  });

  it('agrees with coLoaded on whether two files ever load together', () => {
    for (const a of files) {
      for (const b of files) {
        expect(shareLoadSet(model, { file: a }, { file: b }).level !== 'never', `${a.relativePath} / ${b.relativePath}`).toBe(coLoaded(model, a, b));
      }
    }
  });
});
