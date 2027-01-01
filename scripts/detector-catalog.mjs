#!/usr/bin/env node
/**
 * Generates Docs/detector-catalog.md: one row per entry of the DETECTORS array, and one row
 * per check in the rule registry.
 *
 *   node scripts/detector-catalog.mjs            # (re)write Docs/detector-catalog.md
 *   node scripts/detector-catalog.mjs --check    # exit 1 when the committed copy is stale
 *
 * Needs `pnpm build` first (reads packages/core/dist, like scripts/check-provenance.mjs).
 *
 * The catalog has three inputs:
 *   - the detector ids, read from the built DETECTORS array;
 *   - the rule registry (packages/core/src/rule-registry.ts, #459): each check's id, detector,
 *     categories, default severity, scoring and agents. Every registry fact the catalog shows
 *     is generated from it, so `--check` fails when the catalog and the registry disagree;
 *   - the NOTES table below: prose only, a one-line description and the examples/ fixtures
 *     (or, where none exists, the unit-test file) per detector. It repeats no registry fact.
 * It reads NO finding text, so rewording a finding never makes the catalog stale. Changing a
 * check's default severity, scoring, categories or agents means changing its registry entry,
 * and the catalog with it. What it also enforces: a detector added to or removed from
 * DETECTORS without a matching NOTES entry or registry entry fails the script, as does a
 * fixture or test path that no longer exists.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DETECTORS } from '../packages/core/dist/detectors.js';
import { RULE_REGISTRY, SUPPRESSION_DETECTOR_ID, rulesForDetector } from '../packages/core/dist/rule-registry.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outPath = path.join(root, 'Docs', 'detector-catalog.md');

/** id -> { what, fixtures: examples/ directory names, tests: packages/core/tests files (when no fixture exists) }. Prose and pointers only: categories come from the rule registry. */
const NOTES = {
  duplicates: { what: 'Duplicate or near-duplicate instruction sections, within and across files; mirrored files are grouped once. Not reported: one template or outline filled in for two separate directories, sections written side by side in one file, a parent section that names the child file, and per-tool copies no agent loads together that the repository renders from its own template.', fixtures: ['mirrored-instructions', 'mirrored-drift', 'conflicts', 'heuristic-hints', 'heuristic-hints-clean', 'duplicate-sibling-scope', 'duplicate-sibling-scope-clean', 'duplicate-sibling-name', 'duplicate-sibling-name-clean', 'duplicate-sibling-outline', 'duplicate-sibling-outline-clean', 'duplicate-side-by-side', 'duplicate-side-by-side-clean', 'duplicate-parent-pointer', 'duplicate-parent-pointer-clean', 'duplicate-rendered-copies', 'duplicate-rendered-copies-clean'], tests: ['duplicate-rendered-copies.test.ts'] },
  'duplicate-headings': { what: 'The same heading repeated within one instruction file.', fixtures: ['conflicts', 'heuristic-hints', 'heuristic-hints-clean'] },
  'within-section-dedup': { what: 'A single long section that restates the same point in several paragraphs.', tests: ['within-section-dedup.test.ts'] },
  conflicts: { what: 'Contradictory directives (do/don\'t pairs, tool files that disagree with AGENTS.md), read from rule sentences and stated practice; descriptions pair only with their mirror, a statement is held against its own negation in another file, and a pair held only part of the time is at most a warning.', fixtures: ['conflicts', 'mirrored-drift', 'conflict-scope', 'conflict-scope-clean', 'conflict-roles', 'conflict-roles-clean', 'conflict-seed-cross-file', 'conflict-seed-cross-file-clean', 'conflict-seed-practice', 'conflict-seed-practice-clean', 'conflict-seed-scoped', 'conflict-seed-scoped-clean', 'conflict-seed-mirror', 'conflict-seed-mirror-clean'] },
  'version-conflicts': { what: 'Different instruction files naming different versions of the same framework or runtime.', fixtures: ['version-floor-conflict', 'conflict-scope', 'conflict-scope-clean', 'node-version-phrase', 'node-version-phrase-clean', 'conflict-seed-version', 'conflict-seed-version-clean'], tests: ['conflicts.test.ts', 'conflicts-scope.test.ts'] },
  'competing-tech-conflicts': { what: 'Different instruction files recommending mutually exclusive technologies for the same job, read per sentence: headings, tables, examples, prohibitions, code, quotations and links do not choose.', fixtures: ['competing-tech-roles', 'competing-tech-roles-clean'], tests: ['conflicts.test.ts'] },
  'effective-context': { what: 'Files an agent will not load (Claude Code skipping AGENTS.md beside a CLAUDE.md, a `.md` rule Cursor ignores, Junie guidelines an AGENTS.md shadows), per the loader table; and format migrations with a mechanical recipe (`.md` rules to `.cursor/rules/*.mdc`, `.junie/guidelines.md` to `.junie/AGENTS.md`, and, only when named with `--issue`, moving `.cursorrules` into `.cursor/rules` or deleting a CLAUDE.md that copies AGENTS.md word for word).', fixtures: ['effective-context', 'effective-context-clean', 'format-migrations', 'claude-mirror-copy', 'symlink-stubs', 'symlink-stubs-clean'], tests: ['effective-context.test.ts'] },
  'context-bloat': { what: 'Instruction files, and the total, that exceed size or token budgets. The total for an agent includes the descriptions of the skills it lists, a skill reached by a link among them (#545), also a skill in a package\'s own skill directory, a file (#551) or a link (#550), for a session started inside that package; Claude Code\'s listing counts up to its documented budget of 8,000 characters for an unknown context window, past which it drops descriptions (#548). A memory file under a `templates/` or `template/` directory is scaffolding for generated projects and is not stacked onto this repository\'s chain or total (#558).', fixtures: ['template-memory', 'template-memory-clean', 'skill-link-listing', 'skill-link-listing-clean', 'skill-nested-link', 'skill-nested-link-clean', 'skill-nested', 'skill-nested-clean', 'skill-listing-budget', 'skill-listing-budget-clean'], tests: ['context-bloat.test.ts', 'skill-link-listing-545.test.ts', 'skill-nested-link-550.test.ts', 'skill-nested-551.test.ts', 'skill-listing-budget-548.test.ts', 'template-memory-558.test.ts'] },
  'stale-instructions': { what: 'Old years, dated TODOs, deprecated wording and outdated versions, matched per sentence outside headings, table cells, examples, quotations and prohibitions. Unscored for now (#395).', fixtures: ['suppression', 'heuristic-hints', 'heuristic-hints-clean', 'stale-roles', 'stale-roles-clean'] },
  'command-validity': { what: 'Documented package scripts, `make` targets, `just` recipes and commands that do not exist, a misspelled Cargo alias or pyproject script, and commands CI runs with another package manager; a command CI runs in the same directory is never reported. Unscored for now (#395).', fixtures: ['cmd-just-recipes', 'cmd-just-recipes-clean', 'cmd-cargo-alias', 'cmd-cargo-alias-clean', 'cmd-pyproject-script', 'cmd-pyproject-script-clean', 'command-scope', 'script-name-closers', 'fix-recipes', 'monorepo-scripts', 'reference-shapes', 'monorepo-refs', 'cmd-build-output', 'cmd-ci-truth', 'cmd-ci-truth-clean', 'cmd-procedure-dirs', 'cmd-procedure-dirs-clean', 'cmd-placeholders', 'cmd-placeholders-clean'] },
  'missing-context': { what: 'No setup, build, test or project-specific guidance where an agent needs it. The environment-variable list and secret-rotation sub-checks are unscored hints: neither had a right finding on any precision-benchmark train set. The Next.js guidance check runs only where a `package.json` declares `next` beside `app/` or `pages/`, or a `next.config.*` is present. Beside a Python, Go or Rust root marker, a `package.json` asks for TypeScript guidance only with evidence of TypeScript (a root tsconfig, a `typescript` dependency, or TypeScript sources at the root or directly in `src/`); otherwise that language\'s guidance is checked (#567).', fixtures: ['basic', 'no-instructions', 'heuristic-hints', 'heuristic-hints-clean', 'practice-phrasings', 'practice-phrasings-clean', 'security-vocabulary', 'security-vocabulary-clean', 'nextjs-detection', 'nextjs-detection-clean', 'go-npm-packaging', 'go-npm-packaging-clean'] },
  'manifest-consistency': { what: 'Instructions that disagree with package.json or pyproject.toml. The package-manager mismatch decides the manager per package from the repository map (lockfile and `packageManager` field per workspace root, nested workspaces kept apart) and ties each command to the package it runs in; it is an unscored hint (#437), measured with the precision harness at 0 of 3 right on train sets and 0 of 4 on holdout sets (fresh3 0/2, fresh4 0/2) before #437, and no findings on train sets and 0 of 4 on holdout sets after it. A command that a `cd` places in a directory the repository does not have, after a scaffold command (`npm create`, `npx create-*`, `degit`) earlier on its line or in its block, runs in the reader\'s new project and is not counted, nor is the command list RTK writes into every repository. A test tool counts as installed when any workspace package installs it.', fixtures: ['manifest-mentions', 'manifest-mentions-clean', 'monorepo-scripts', 'manifest-fix-recipes', 'manifest-version-reading', 'fix-recipes-round2', 'node-version-phrase', 'node-version-phrase-clean', 'own-package-install', 'own-package-install-clean', 'pm-nested-workspace', 'pm-nested-workspace-clean', 'pm-scaffold', 'pm-scaffold-clean'] },
  'config-mismatch': { what: 'An instruction that states a setting the repository\'s own config sets differently, one check per setting (#610): indentation against Prettier `tabWidth`/`useTabs` and EditorConfig, quotes against Prettier `singleQuote`, semicolons against Prettier `semi`, a dev-server port against the `--port` of a `vite` or `next dev` script, a coverage gate against Jest, Vitest or coverage.py thresholds, and an import alias no tsconfig, bundler config or `imports` map defines. A sentence counts only when the whole of it is one plain statement of the setting, and a style rule only where the files it covers are JavaScript or TypeScript; nothing is reported when the config is computed, extends a package, sets the value per glob or disagrees with another config. Unscored hints, and unmeasured: no findings on the precision train sets.', fixtures: ['config-mismatch', 'config-mismatch-clean'], tests: ['config-mismatch.test.ts'] },
  'dependency-staleness': { what: 'Packages an install command or import names that no `package.json` declares; end-of-life packages (moment, request, tslint, node-sass, react-scripts, enzyme); version-gated APIs (`ReactDOM.render` on React 18+, `getInitialProps` in an app-router Next.js project, NgModule guidance where standalone components are the default).', fixtures: ['dependency-staleness'] },
  'vague-guidance': { what: 'Guidance too generic to act on ("write clean code"), counted only in sentences that give guidance: rules, and noun-phrase lists introduced by a colon; headings, table cells, descriptions, labels and pointers to other documents are skipped.', fixtures: ['basic', 'suppression', 'heuristic-hints', 'vague-roles', 'vague-roles-clean'] },
  'dead-references': { what: 'Local files and directories the instructions mention that no longer exist. Off by default: give `dead-ref` a severity in `checks` to run it. On the precision benchmark it was right on 42% of its findings on train sets and none on the holdout set (0 of 47), so it stays unscored (#395) and opt-in.', fixtures: ['dead-ref-resolution', 'moved-refs', 'file-url-links', 'file-url-links-clean', 'stale-paths', 'path-references', 'reference-shapes', 'symlink-stubs', 'symlink-stubs-clean', 'monorepo-refs', 'unseen-refs', 'layout-refs', 'layout-refs-clean', 'non-checkout-refs', 'non-checkout-refs-clean'] },
  'agent-practices': { what: 'Common practices (a verification loop, "ask when unsure") that no instruction file mentions.', fixtures: ['basic', 'symlink-stubs', 'symlink-stubs-clean', 'practice-phrasings', 'practice-phrasings-clean', 'practice-wording', 'practice-wording-clean', 'per-file-load-set', 'per-file-load-set-clean', 'do-not-edit-header', 'do-not-edit-header-clean', 'generated-stamp-clean'], tests: ['agent-practices-410.test.ts', 'generated-stamp.test.ts'] },
  'canonical-owner': { what: 'Instruction files that each claim to be the canonical source, or that forward authority to a file that does not claim it.', tests: ['canonical-owner.test.ts'] },
  'cross-tool-parity': { what: 'Instruction files for different AI tools that drift apart.', fixtures: ['cross-tool-parity', 'cross-tool-parity-clean', 'cross-tool-parity-no-anchor'] },
  'ci-alignment': { what: 'Instructions that disagree with the project\'s GitHub Actions workflows.', fixtures: ['grouped-findings', 'dead-ref-resolution', 'heuristic-hints', 'heuristic-hints-clean', 'ci-nested-scripts', 'ci-nested-scripts-clean', 'ci-service-unmentioned', 'ci-service-documented'] },
  'security-pack': { what: 'Security and privacy gaps in instruction guidance; repository hygiene such as a `.promptci/` directory missing from `.gitignore` (reported only where `.promptci/` holds a config, baseline or custom rules). The missing-secret-safeguard check does not count a secret the files present only as a CI secret (`secrets.X`, a repository secret, a workflow or release job). An `rm -rf` that names build-output directories only, a `build/` or `dist/` holding compiled-language source only, and "read" as a noun ("every read reports") are not reported (#560).', fixtures: ['basic', 'promptci-gitignore', 'promptci-gitignore-clean', 'secret-safeguard', 'secret-safeguard-clean', 'ci-secret', 'ci-secret-clean', 'secret-disclosure-rule', 'secret-disclosure-rule-clean', 'security-misreads', 'security-misreads-clean'], tests: ['security-pack-misreads.test.ts'] },
  'action-pinning': { what: 'GitHub Actions `uses:` references pinned to a tag or branch instead of a commit SHA. Detect-only and unscored. Off by default; set `"actionPinning": true` in `.promptci/config.json`, or give `action-pin` a severity in `checks`, to run it.', fixtures: ['agent-formats', 'grouped-findings', 'grouped-findings-clean'] },
  'framework-packs': { what: 'Framework-specific checks; see "Framework packs" below.', fixtures: ['unity', 'dependency-staleness', 'typescript-pack', 'typescript-pack-clean', 'typescript-module-drift', 'typescript-module-drift-clean', 'typescript-esnext-commonjs', 'typescript-esnext-commonjs-clean', 'typescript-module-clauses', 'typescript-module-clauses-clean', 'typescript-strict-default', 'typescript-strict-default-clean', 'stack-location', 'stack-location-clean'] },
  'prompt-cache-friendliness': { what: 'Volatile content that defeats prompt caching and inflates the cost of every turn.', tests: ['prompt-cache.test.ts'] },
  'skill-supply-chain': { what: 'SKILL.md files and bundled scripts under `.claude/`, `.agents/skills/` and plugin `skills/` directories, and in a package\'s own `.claude/skills/` or `.agents/skills/` (#553), read as text and never executed, for fetch-and-execute installers, credential exfiltration, hidden text and unpinned remote dependencies. A bypass mode or a pipe to a shell with no address counts in prose only when the text sets it or tells the reader to use it; a dependency that stands only in examples is an unscored hint.', fixtures: ['skill-supply-chain', 'skill-mentions', 'skill-mentions-clean', 'skill-exfil-loopback', 'skill-exfil-named-keys', 'skill-exfil-named-keys-clean', 'skill-literal-eval', 'skill-literal-eval-clean', 'skill-fixed-eval', 'skill-fixed-eval-clean', 'skill-page-source', 'skill-page-source-clean', 'skill-env-child', 'skill-env-child-clean', 'skill-template-install', 'skill-template-install-clean', 'skill-env-operand', 'skill-env-operand-clean', 'skill-env-quoted', 'skill-env-quoted-clean', 'fix-recipes-round2', 'layout-refs', 'layout-refs-clean', 'skill-template-ref', 'skill-template-ref-clean', 'skill-linked-dir', 'skill-linked-dir-clean', 'skill-nested-judged', 'skill-nested-judged-clean'] },
  'ai-config-skills': { what: 'Agent Skills (SKILL.md) checked against filesystem reality, a skill in a package\'s own `.claude/skills/` or `.agents/skills/` included (#553). A bundled file a skill references that does not exist (`ai-config-skill-dead-ref`) is unscored (#395) and off by default, like `dead-ref`: 17% right on train sets, 1 of 111 on the holdout set.', fixtures: ['skill-overlap-copies', 'skill-overlap-copies-clean', 'path-references', 'reference-shapes', 'symlink-stubs', 'symlink-stubs-clean', 'monorepo-refs', 'skill-frontmatter-yaml', 'skill-frontmatter-yaml-broken', 'layout-refs', 'layout-refs-clean', 'non-checkout-refs', 'non-checkout-refs-clean', 'skill-linked', 'skill-linked-clean', 'skill-linked-dir', 'skill-linked-dir-clean', 'skill-nested-judged', 'skill-nested-judged-clean'], tests: ['skill-overlap-copies.test.ts', 'skills-detector.test.ts', 'skill-frontmatter-yaml.test.ts', 'non-checkout-refs.test.ts'] },
  'ai-config-subagents': { what: 'Subagent definitions checked against filesystem reality.', tests: ['subagents-detector.test.ts'] },
  'ai-config-hooks-settings': { what: 'Hooks and settings files checked against filesystem reality, and entries Claude Code may skip: an unknown hook event, handler type or tool name in a matcher, and a permission rule that is malformed or names an unknown tool. The skipped-entry checks are unscored hints, and unmeasured: no findings on the precision train sets.', fixtures: ['claude-config-names', 'claude-config-names-clean'], tests: ['hooks-settings-detector.test.ts', 'claude-config-names.test.ts'] },
  'ai-config-mcp': { what: '`.mcp.json` server entries checked against filesystem reality, and servers in any committed MCP config (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.gemini/settings.json`, `.codex/config.toml`) launched from a package or image with no pinned version.', fixtures: ['mcp-unpinned', 'mcp-unpinned-clean'], tests: ['mcp-config-detector.test.ts', 'mcp-unpinned.test.ts'] },
  'ai-config-cursor-rules': { what: 'Cursor `.mdc` rules checked against filesystem reality.', fixtures: ['cross-tool-parity-clean'], tests: ['cursor-rules-detector.test.ts'] },
  'ai-config-copilot-instructions': { what: 'GitHub Copilot instruction files checked against filesystem reality.', tests: ['copilot-instructions-detector.test.ts'] },
  'ai-config-windsurf-rules': { what: 'Windsurf rules checked against filesystem reality.', tests: ['windsurf-detector.test.ts'] },
  'ai-config-rule-activation': { what: 'Windsurf / Devin Local rule files and Kiro steering files whose frontmatter cannot load them as written: an unknown trigger or inclusion mode, a glob or fileMatch rule naming no files, an auto or model_decision rule without its description, frontmatter that is not the first content, and `#[[file:...]]` references to missing files. Claude Code `.claude/rules` files whose `paths` match no file or cannot be read, or that are scoped by a field Claude Code ignores; these are unscored hints, and unmeasured: no findings on the precision train sets.', fixtures: ['rule-categories', 'rule-categories-clean', 'claude-config-names', 'claude-config-names-clean'], tests: ['rule-categories.test.ts', 'claude-config-names.test.ts'] },
  'inline-secrets': { what: 'Credential-shaped strings (AWS, GitHub, GitLab, Slack, Stripe live, Anthropic, OpenAI, OpenRouter, Groq, Google, npm, Hugging Face and SendGrid tokens, Supabase secret keys and service_role JWTs, database connection strings with a password, PEM private keys) in instruction files and committed agent config files; evidence is redacted.', fixtures: ['rule-categories-clean'], tests: ['rule-categories.test.ts'] },
  'instruction-hidden-text': { what: 'Invisible Unicode (tag characters and bidi controls high, other invisible characters warning), prompt-injection override text and concealment from the user in every instruction file that is not a skill: root memory files, rules files, slash commands, prompts and subagents. The skill scan\'s own rules, severities and allowances; zero-width characters in Markdown carry a removal fix when unambiguous.', fixtures: ['instruction-hidden-text', 'instruction-hidden-text-clean'], tests: ['instruction-hidden-text.test.ts'] },
  'agent-permissions': { what: 'Committed agent config that turns off approval prompts: Claude Code shared settings with `bypassPermissions` or an allow-all `Bash` rule, and a project Codex config with no approval and no sandbox.', fixtures: ['rule-categories', 'rule-categories-clean'], tests: ['rule-categories.test.ts'] },
  'negative-instructions': { what: 'Files whose directives are mostly prohibitions rather than positive guidance. Directives come from the sentence-role layer, so descriptions of behaviour, headings and table cells do not count.', fixtures: ['sentence-roles', 'sentence-roles-clean'], tests: ['negative-instructions.test.ts'] },
  'buried-critical': { what: 'High-stakes instructions (never, must not, security) concentrated in the bottom half of a long file; reported only when a late one is a rule or heading, not a description.', fixtures: ['buried-critical-roles', 'buried-critical-roles-clean'], tests: ['buried-critical.test.ts'] },
  'custom-rules': { what: 'Repository-defined rules from `.promptci/config.json`; see [custom-rules.md](custom-rules.md).', fixtures: ['custom-rules'] },
  'lost-directives': { what: 'A rule or command the base of a directive comparison had that no agent can reach now, in any text that reads like it (#624). Reports only when the scan is given a base (`promptci scan --base <ref>` or `--base-dir <dir>`, `ScanInput.directiveComparison`), and then every such directive is a scored warning; a command or a prohibition costs twice the points. Moved, weakened and reworded directives are not reported here: `promptci diff` lists them.', fixtures: ['directive-diff-lost', 'directive-diff-moved', 'directive-diff-reworded'], tests: ['lost-directives.test.ts'] },
};

/** Canonical suppression categories: VALID_ISSUE_CATEGORIES in suppression.ts (not exported, so read from source). */
const suppressionSrc = fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'suppression.ts'), 'utf8');
const CATEGORIES = [...(suppressionSrc.match(/VALID_ISSUE_CATEGORIES = \[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
if (CATEGORIES.length === 0) {
  console.error('detector-catalog: could not read VALID_ISSUE_CATEGORIES from packages/core/src/suppression.ts');
  process.exit(1);
}

const PACK_LABELS = { nextjs: 'Next.js', python: 'Python', rust: 'Rust', go: 'Go', dotnet: '.NET', jvm: 'JVM (Java/Kotlin)', php: 'PHP', ruby: 'Ruby', typescript: 'TypeScript', unity: 'Unity' };

const problems = [];
const ids = DETECTORS.map((d) => d.id);
for (const id of ids) if (!NOTES[id]) problems.push(`DETECTORS has "${id}" but scripts/detector-catalog.mjs NOTES has no entry for it`);
for (const id of Object.keys(NOTES)) if (!ids.includes(id)) problems.push(`NOTES has "${id}" but DETECTORS does not`);
for (const [id, n] of Object.entries(NOTES)) {
  for (const f of n.fixtures ?? []) if (!fs.existsSync(path.join(root, 'examples', `fixture-${f}`))) problems.push(`${id}: examples/fixture-${f} does not exist`);
  for (const t of n.tests ?? []) if (!fs.existsSync(path.join(root, 'packages', 'core', 'tests', t))) problems.push(`${id}: packages/core/tests/${t} does not exist`);
  if (!(n.fixtures?.length || n.tests?.length)) problems.push(`${id}: needs a fixture or a test file`);
}
// The registry and DETECTORS must name the same detectors (plus the scan pipeline's own check).
for (const id of ids) if (rulesForDetector(id).length === 0) problems.push(`DETECTORS has "${id}" but the rule registry has no check for it`);
for (const rule of RULE_REGISTRY) {
  for (const d of rule.detectors) if (d !== SUPPRESSION_DETECTOR_ID && !ids.includes(d)) problems.push(`rule registry: "${rule.id}" names detector "${d}", which DETECTORS does not have`);
  for (const c of rule.categories) if (!CATEGORIES.includes(c)) problems.push(`rule registry: "${rule.id}" has "${c}", which is not a suppression category (${CATEGORIES.join(', ')})`);
}
if (problems.length > 0) {
  for (const p of problems) console.error(`detector-catalog: ${p}`);
  process.exit(1);
}

const esc = (s) => s.replace(/\|/g, '\\|');

/** The categories a detector's checks emit, per the registry, in the canonical category order. */
const categoriesOf = (detectorId) => CATEGORIES.filter((c) => rulesForDetector(detectorId).some((rule) => rule.categories.includes(c)));

const rows = ids.map((id) => {
  const n = NOTES[id];
  const what = esc(n.what);
  const where = [
    ...(n.fixtures ?? []).map((f) => `[\`fixture-${f}\`](../examples/fixture-${f}/)`),
    ...(n.tests ?? []).map((t) => `[\`${t}\`](../packages/core/tests/${t})`),
  ].join('<br>');
  const cats = categoriesOf(id).map((c) => `\`${c}\``).join(', ');
  return `| \`${id}\` | ${what} | ${cats} | ${where} |`;
});

const FINDING_ID = { exact: (id) => id, hashed: (id) => `${id}-<hash>`, keyed: (id) => `${id}:<key>` };
const checkRows = RULE_REGISTRY.map((rule) => {
  const cats = CATEGORIES.filter((c) => rule.categories.includes(c)).map((c) => `\`${c}\``).join(', ');
  const agents = rule.agents === 'all' ? 'all' : rule.agents.map((a) => `\`${a}\``).join(', ');
  const detectors = rule.detectors.map((d) => `\`${d}\``).join(', ');
  return `| \`${FINDING_ID[rule.idForm](rule.id)}\` | ${esc(rule.title)} | ${detectors} | ${cats} | ${rule.defaultSeverity} | ${rule.evidenceType === 'cross-reference' ? 'hint (cross-reference)' : rule.scoring}${rule.optIn ? ', off by default' : ''} | ${agents} |`;
});

// The packs are the modules framework-packs.ts imports, not every file under frameworks/.
const packsSrc = fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'framework-packs.ts'), 'utf8');
const packFiles = [...packsSrc.matchAll(/from '\.\/frameworks\/([a-z0-9-]+)\.js'/g)].map((m) => m[1]).sort();
for (const p of packFiles) if (!fs.existsSync(path.join(root, 'packages', 'core', 'src', 'frameworks', p + '.ts'))) { console.error('detector-catalog: frameworks/' + p + '.ts does not exist'); process.exit(1); }
const packs = packFiles.map((p) => `- ${PACK_LABELS[p] ?? p}: [\`frameworks/${p}.ts\`](../packages/core/src/frameworks/${p}.ts)`);

const out = `<!-- Generated by scripts/detector-catalog.mjs from the built DETECTORS array and rule registry. Do not edit by hand: run \`pnpm build && node scripts/detector-catalog.mjs\`. -->
# Detector catalog

One row per entry of \`DETECTORS\` in [\`packages/core/src/detectors.ts\`](../packages/core/src/detectors.ts) (${ids.length} detectors). Detectors are heuristic; every finding carries evidence, a recommendation and a confidence value. Finding wording changes as detectors are tuned and is deliberately not listed here: run \`promptci scan\` or see the [CLI reference](cli-reference.md) for what a given finding says. Each check's id, default severity, scoring and agents are listed under [Checks](#checks), generated from the rule registry.

## Suppressing a finding

For a section or range, \`promptci-ignore\` takes a finding **category**, not a detector id. A category is shared by several detectors (for example \`conflict\` covers \`conflicts\`, \`version-conflicts\` and \`cross-tool-parity\`), and one detector can emit more than one. The "Suppress with" column lists the categories each detector emits; every finding also shows its \`category\` in the report. Place the annotation in the instruction file next to the content, with a required reason, or use \`all\`:

\`\`\`markdown
<!-- promptci-ignore: vague_guidance
     reason: why this is intentional -->
\`\`\`

Use \`promptci-ignore-start\` / \`promptci-ignore-end\` for a range. An annotation with no reason, or an unknown category, suppresses nothing and is itself reported. An annotation can carry an end date, \`until=YYYY-MM-DD\` (at most 90 days ahead), and one that hides a finding of a security check needs it: see [Inline ignores and end dates](cli-reference.md#inline-ignores-and-end-dates). Suppressed findings stay in the SARIF output marked as suppressed and do not affect the health score. Config-level alternatives are \`exclude\` patterns in \`.promptci/config.json\`; the \`custom-rules\` detector is covered in [custom-rules.md](custom-rules.md). Details: [\`suppression.ts\`](../packages/core/src/suppression.ts) and [\`examples/fixture-suppression\`](../examples/fixture-suppression/).

To suppress one specific finding, use \`finding/<id>\` with the exact finding \`id\` from the JSON report. It suppresses exactly that finding wherever it is located (no locations, a file with no line, or a located line) and does not suppress other findings in the same category. Place the annotation in the reported file, outside any fenced code block. Line and range annotations remain available; they are category-scoped:

\`\`\`markdown
<!-- promptci-ignore: finding/negative-overload-0123456789ab reason: This wording is intentional. -->
\`\`\`

## Detectors

Provenance for each detector's claims lives in [check-provenance.md](check-provenance.md). The last column is where the detector is exercised: fixtures under \`examples/\`, and the unit-test file where no fixture is dedicated to it.

| Detector | What it checks | Suppress with | Fixtures / tests |
| --- | --- | --- | --- |
${rows.join('\n')}

## Checks

One row per entry of the rule registry, \`RULE_REGISTRY\` in [\`packages/core/src/rule-registry.ts\`](../packages/core/src/rule-registry.ts) (${RULE_REGISTRY.length} checks), in registry order. It is the one source for these facts; this table is generated from it.

- **Finding id**: the \`id\` a finding carries in the JSON report. \`<hash>\` is 12 hex digits that identify what the finding is about; \`<key>\` is readable text such as a custom rule's id. Where a detector hashes the specific check into the id, one row stands for every check that shares the shape.
- **Default severity**: the severity every finding of the check has under default configuration, or \`varies\` when the check sets it per finding.
- **Scoring**: \`scored\` findings cost health-score points; a \`hint\` is reported but costs none; a \`hint (cross-reference)\` is one \`promptci scan\` sets aside unless asked (see [Cross-reference hints](cli-reference.md#cross-reference-hints)); \`varies\` when the check decides per finding. \`off by default\` marks an opt-in check: a scan reports none of its findings until \`checks\` in \`.promptci/config.json\` gives it a severity (see [\`checks\` config key](cli-reference.md#checks-config-key)).
- **Agents**: the agents whose own files or configuration the check reads, or \`all\`.

The \`${SUPPRESSION_DETECTOR_ID}\` detector is the scan's own check of \`promptci-ignore\` annotations; it is not in \`DETECTORS\`.

| Finding id | What it reports | Detector | Categories | Default severity | Scoring | Agents |
| --- | --- | --- | --- | --- | --- | --- |
${checkRows.join('\n')}

## Framework packs

The \`framework-packs\` detector runs the packs under [\`packages/core/src/frameworks/\`](../packages/core/src/frameworks/), each of which checks a framework's own conventions against what the instruction files say:

${packs.join('\n')}
`;

if (process.argv.includes('--check')) {
  const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
  if (current !== out) {
    console.error('Docs/detector-catalog.md disagrees with DETECTORS, the rule registry or the NOTES table. Run: pnpm build && node scripts/detector-catalog.mjs  (then commit the result)');
    process.exit(1);
  }
  console.log(`Docs/detector-catalog.md is fresh (${ids.length} detectors, ${RULE_REGISTRY.length} checks).`);
} else {
  fs.writeFileSync(outPath, out, 'utf8');
  console.log(`Wrote Docs/detector-catalog.md (${ids.length} detectors, ${RULE_REGISTRY.length} checks).`);
}
