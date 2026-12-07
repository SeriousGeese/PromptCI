/**
 * Ruby framework pack (issue #282). Read from local files only, and enabled only
 * by a root `Gemfile`, never by prose ("ruby" and "rails" are ordinary words).
 *
 *  1. Missing test commands: no instruction file names a command that runs the
 *     tests (`bin/rails test`, `rspec`, `rake test`, `bundle exec rspec`, ...).
 *  2. Ruby version mismatch: instructions name Ruby versions ("Ruby 3.2") and
 *     none agrees with the project's. `.ruby-version` pins a version (rbenv
 *     reads it from the project directory) and is compared at major.minor; a
 *     Gemfile `ruby` directive is compared the same way when it is an exact
 *     version and as a floor when it is a range (`~> 3.3.0`, `>= 3.2`), so a
 *     mention at or above the floor agrees. A mention worded as a minimum
 *     ("Ruby 3.2+", "Ruby 3.2 or later") agrees with any pin at or above it
 *     and with any range. A project declaring neither is not compared.
 *
 * Deterministic and offline; findings are cautiously worded.
 */
import type { RepoContext } from '../repo-context.js';
import type { InstructionFile, PromptCiIssue } from '../types.js';
import { readTextWithinRoot } from '../ai-config.js';
import { treeFor } from '../repo-tree.js';
import { formatVersion, isBelowFloor, parseVersionSpec } from '../manifest-versions.js';
import type { VersionFloor } from '../manifest-versions.js';
import { lineAt, versionMentions } from './version-mentions.js';

const RUBY_TEST_RE = /\b(?:rspec|rake\s+(?:test|spec)|rails\s+test|bundle\s+exec\s+rake)\b|`(?:bundle\s+exec\s+)?rake`/i;
/** "Ruby 3.2", "Ruby 3.3.4". Not "Ruby on Rails 7". */
const RUBY_VERSION_RE = /\bRuby\s+(\d{1,2})\.(\d{1,2})\b/gi;

type RubyVersion = { kind: 'pin'; version: number[]; source: string } | { kind: 'floor'; floor: VersionFloor; label: string; source: string };

function readRubyVersion(context: RepoContext): RubyVersion | undefined {
  const tree = treeFor(context);
  if (tree.isFile('.ruby-version')) {
    const raw = (readTextWithinRoot(context.repoRoot, '.ruby-version') ?? '').trim().split(/\r?\n/)[0] ?? '';
    const m = /^(?:ruby-)?(\d{1,2})\.(\d{1,2})/.exec(raw);
    if (m) return { kind: 'pin', version: [Number(m[1]), Number(m[2])], source: '.ruby-version' };
  }
  const gemfile = readTextWithinRoot(context.repoRoot, 'Gemfile') ?? '';
  const m = /^[ \t]*ruby[ \t(]+["']([^"'\n]{1,64})["']/m.exec(gemfile);
  if (!m) return undefined;
  const spec = m[1]!.trim();
  const exact = /^=?\s*(\d{1,2})\.(\d{1,2})/.exec(spec);
  if (exact && !/[<>~^]/.test(spec)) return { kind: 'pin', version: [Number(exact[1]), Number(exact[2])], source: 'Gemfile' };
  const parsed = parseVersionSpec(spec, 2, 'npm');
  if (!parsed) return undefined;
  const floor = parsed.floor;
  return { kind: 'floor', floor, label: (floor.exclusive ? '>' : '≥') + formatVersion(floor.version), source: 'Gemfile' };
}

export function detectRuby(context: RepoContext): PromptCiIssue[] {
  const tree = treeFor(context);
  if (!tree.isFile('Gemfile')) return [];
  const { files } = context;
  const issues: PromptCiIssue[] = [];
  const combined = files.map((f) => f.content).join('\n');

  // 1. Missing test commands.
  if (files.length > 0 && !RUBY_TEST_RE.test(combined)) {
    const preferred = tree.isFile('bin/rails') ? 'bin/rails test' : tree.isDir('spec') ? 'bundle exec rspec' : 'bundle exec rake test';
    issues.push({
      id: 'ruby-missing-test-commands',
      severity: 'warning',
      category: 'structure',
      title: 'Missing Ruby Test Commands',
      summary: `Ruby project detected (Gemfile), but the instructions do not appear to name a command that runs the tests, such as "${preferred}".`,
      filePaths: files.map((f) => f.path),
      locations: [],
      evidence: ['Gemfile at the repository root; no rspec, rake test or rails test command found in instructions.'],
      recommendation: `Add an instruction telling the agent to run "${preferred}" before it says a change is done.`,
      fixRecipe: `Before saying work is complete, run ${preferred} and make sure it passes.`,
      confidence: 0.8,
    });
  }

  // 2. Ruby version mismatch.
  const declared = readRubyVersion(context);
  if (declared) {
    const mentions = versionMentions(files, RUBY_VERSION_RE);
    // A minimum mention ("Ruby 3.2+") agrees with a pin at or above it, and
    // always overlaps a Gemfile range.
    const agrees = (m: { version: number[]; floor: boolean }) =>
      declared.kind === 'floor'
        ? m.floor || !isBelowFloor(m.version, declared.floor)
        : m.floor
          ? !isBelowFloor(declared.version, { version: m.version, exclusive: false })
          : formatVersion(m.version) === formatVersion(declared.version);
    if (mentions.length > 0 && !mentions.some(agrees)) {
      const first = mentions[0]!;
      const line = lineAt(first.file.content, first.index);
      const wanted = declared.kind === 'pin' ? formatVersion(declared.version) : declared.label;
      issues.push(versionIssue(first.file, line, formatVersion(first.version), wanted, declared.source, mentions.map((m) => formatVersion(m.version))));
    }
  }

  return issues;
}

function versionIssue(file: InstructionFile, line: number, mentioned: string, wanted: string, source: string, all: string[]): PromptCiIssue {
  return {
    id: 'ruby-version-mismatch',
    severity: 'warning',
    category: 'stale_instruction',
    title: 'Ruby Version Mismatch',
    summary: `Instructions mention Ruby ${mentioned}, but ${source} declares Ruby ${wanted}.`,
    filePaths: [file.path],
    locations: [{ filePath: file.path, startLine: line, endLine: line }],
    evidence: [`${source} declares Ruby ${wanted}; instructions mention Ruby ${[...new Set(all)].join(', ')}`],
    recommendation: `Update the instructions to the Ruby version ${source} declares (${wanted}).`,
    confidence: 0.75,
  };
}
