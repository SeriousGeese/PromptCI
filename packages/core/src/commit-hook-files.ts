/**
 * #470: which changed files make a commit hook worth running.
 *
 * A commit hook that runs `promptci review-diff` should start only when the
 * commit touches something a scan reads. That set is already written down, once,
 * in discovery.ts (the lists scanner.ts, ai-config.ts and `selectScanPaths`
 * share), so the filter is derived from those lists and not kept as a second
 * copy that could drift.
 *
 * The result is one regular expression, in the syntax Python's `re` (the
 * pre-commit framework's `files:` key) and POSIX ERE (`grep -E` in a shell
 * hook) have in common, so the same string serves every hook manager.
 *
 * It is a deliberate SUPERSET of what a scan reads: `!` exclusions, the ignored
 * directories (`node_modules`, `dist`, ...) and a project's own
 * `include`/`exclude` are not applied, and a skill's bundle is taken to be the
 * whole skill location. Matching too much costs one needless hook run; matching
 * too little would let a regression through.
 */

import {
  AI_CONFIG_EXACT_FILES,
  AI_CONFIG_MARKDOWN_GLOBS,
  DEFAULT_INSTRUCTION_PATTERNS,
  NESTED_CONFIG_NAMES,
  NESTED_MEMORY_PATTERNS,
  ROOT_MAKEFILE_NAMES,
  ROOT_MANIFEST_NAMES,
  ROO_MODE_SLUG,
  SKILL_GLOBS,
} from './discovery.js';

/** Instruction files: the default patterns and the nested memory walk (scanner.ts). */
function instructionGlobs(): string[] {
  return [...DEFAULT_INSTRUCTION_PATTERNS, ...NESTED_MEMORY_PATTERNS].filter((p) => !p.startsWith('!'));
}

/**
 * Agent config: settings, MCP, subagents, Cursor rules and Copilot per-file
 * instructions (ai-config.ts), every skill location with whatever is bundled in
 * it, and PromptCI's own config and custom rules.
 */
function agentConfigGlobs(): string[] {
  const skillLocations = SKILL_GLOBS.map((g) => g.replace(/\/SKILL\.md$/, '/**').replace(/(\/\*\*)+$/, '/**'));
  return [
    ...AI_CONFIG_EXACT_FILES,
    ...AI_CONFIG_MARKDOWN_GLOBS,
    ...skillLocations,
    // #553: a package's own skill directory is judged too.
    '**/.claude/skills/**',
    '**/.agents/skills/**',
    '.promptci/config.json',
    '.promptci/custom-rules.json',
  ];
}

/**
 * Manifests and the other files a scan reads to resolve what an instruction
 * says (`selectScanPaths`' `contextFiles`): root manifests, workspace
 * `package.json` files, Makefiles, TypeScript and Deno configs, ignore files.
 */
function manifestGlobs(): string[] {
  return [
    ...ROOT_MANIFEST_NAMES,
    'pnpm-workspace.yaml',
    '*.csproj',
    '**/package.json',
    ...ROOT_MAKEFILE_NAMES.map((n) => `**/${n}`),
    ...NESTED_CONFIG_NAMES.map((n) => `**/${n}`),
    '**/.gitignore',
  ];
}

const LITERAL_RE = /^[A-Za-z0-9_./-]*$/;

/**
 * Drops a glob another one already covers, to keep the expression short:
 * anything under a literal `dir/**`, and `name` or `a/b/name` next to
 * `**\/name`.
 */
function withoutCovered(globs: readonly string[]): string[] {
  const unique = [...new Set(globs)];
  const subtrees = unique
    .filter((g) => g.endsWith('/**') && LITERAL_RE.test(g.slice(0, -3)))
    .map((g) => g.slice(0, -2));
  const anyDepthNames = new Set(
    unique.filter((g) => g.startsWith('**/') && LITERAL_RE.test(g.slice(3)) && !g.slice(3).includes('/')).map((g) => g.slice(3)),
  );
  return unique.filter((g) => {
    if (subtrees.some((dir) => g.startsWith(dir) && g !== `${dir}**`)) return false;
    if (g.startsWith('**/')) return true;
    const base = g.slice(g.lastIndexOf('/') + 1);
    return !(LITERAL_RE.test(g) && anyDepthNames.has(base));
  });
}

/**
 * One glob as a regular expression fragment. Only the syntax the discovery
 * lists use is accepted (`**`, `*`, one level of `{a,b}`, literals); anything
 * else throws, so a new kind of pattern fails the tests instead of being
 * translated wrongly.
 */
function globToRegex(glob: string): string {
  let out = '';
  let i = 0;
  while (i < glob.length) {
    const c = glob[i]!;
    if (glob.startsWith('**/', i)) {
      out += '(.*/)?';
      i += 3;
    } else if (glob.startsWith('**', i)) {
      out += '.*';
      i += 2;
    } else if (c === '*') {
      out += '[^/]*';
      i += 1;
    } else if (c === '{') {
      const end = glob.indexOf('}', i);
      const body = end === -1 ? '' : glob.slice(i + 1, end);
      if (end === -1 || !/^[A-Za-z0-9_.,-]+$/.test(body)) {
        throw new Error(`commit hook file pattern: unsupported brace group in "${glob}"`);
      }
      out += `(${body.split(',').map((alt) => alt.replace(/\./g, '\\.')).join('|')})`;
      i = end + 1;
    } else if (c === '.') {
      out += '\\.';
      i += 1;
    } else if (/[A-Za-z0-9_/-]/.test(c)) {
      out += c;
      i += 1;
    } else {
      throw new Error(`commit hook file pattern: unsupported character "${c}" in "${glob}"`);
    }
  }
  return out;
}

/**
 * A regular expression over repo-relative POSIX paths that matches every file
 * whose change can alter a scan: instruction files, agent config and manifests.
 * Anchored at both ends; valid for Python `re` and for `grep -E`.
 */
export function commitHookFilesPattern(): string {
  const globs = withoutCovered([...instructionGlobs(), ...agentConfigGlobs(), ...manifestGlobs()]);
  const alternatives = [
    ...globs.map(globToRegex),
    // Roo Code mode files at the root: a name pattern, not a glob (see `rootModeRuleFiles`).
    `\\.roorules-${ROO_MODE_SLUG}`,
  ];
  return `^(${alternatives.join('|')})$`;
}
