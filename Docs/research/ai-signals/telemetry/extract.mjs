#!/usr/bin/env node
// Extract aggregate failure-mode telemetry from a read-only snapshot of the
// promptci-benchmark pilot (issue #366).
//
// Usage:
//   node extract.mjs <snapshot-dir> [--out <file>]
//
// <snapshot-dir> holds pilot.sqlite and runs/. The database is opened
// read-only and nothing is written under the snapshot. Output is a JSON
// document of aggregate counts only: no transcript text, commands, file paths
// or identifiers beyond batch ids and the public repo names. The same snapshot
// always yields byte-identical output (no clock, randomness or network; every
// collection is sorted before it is emitted).
//
// Requires Node >= 22.13 for node:sqlite (developed on Node 26).

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const CLASSIFIER_VERSION = 1;

// Batches in the snapshot. Pilot batches ran PromptCI 0.4.20; the canary ran
// the locked 0.5.1 configuration and is reported separately.
const PILOT_BATCHES = ["batch-467f98412f4ee266", "batch-c8798ab25150ee6c", "batch-1c3c15f36352565c"];
const CANARY_BATCHES = ["batch-0d0043ff401ed6bb"];

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const args = { snapshot: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") args.out = argv[++i];
    else if (!args.snapshot) args.snapshot = a;
    else throw new Error(`unexpected argument: ${a}`);
  }
  if (!args.snapshot) throw new Error("usage: node extract.mjs <snapshot-dir> [--out <file>]");
  return args;
}

// ---------------------------------------------------------------- helpers

const sortObj = (o) =>
  Object.fromEntries(
    Object.keys(o)
      .sort()
      .map((k) => [k, o[k] && typeof o[k] === "object" && !Array.isArray(o[k]) ? sortObj(o[k]) : o[k]]),
  );
const inc = (o, k, n = 1) => {
  o[k] = (o[k] ?? 0) + n;
};
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const readJsonl = (f) =>
  fs
    .readFileSync(f, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
// agy stores tool arguments as JSON-encoded strings inside an object.
const unquote = (v) => {
  if (typeof v !== "string") return v;
  try {
    const p = JSON.parse(v);
    return typeof p === "string" ? p : v;
  } catch {
    return v;
  }
};
const ms = (iso) => Date.parse(iso);

function snapshotPath(root, relativePath) {
  const rootPath = path.resolve(root);
  const candidate = path.resolve(rootPath, relativePath);
  if (candidate !== rootPath && !candidate.startsWith(rootPath + path.sep)) {
    throw new Error(`path escapes snapshot: ${relativePath}`);
  }
  return candidate;
}

// ---------------------------------------------------------------- shell parsing

// Remove heredoc bodies; return [commandText, heredocBodies].
function splitHeredocs(cmd) {
  const lines = cmd.split("\n");
  const keep = [];
  const bodies = [];
  for (let i = 0; i < lines.length; i++) {
    keep.push(lines[i]);
    const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(lines[i]);
    if (m) {
      const body = [];
      i++;
      while (i < lines.length && lines[i].trim() !== m[2]) body.push(lines[i++]);
      bodies.push(body.join("\n"));
    }
  }
  return [keep.join("\n"), bodies];
}

// Tokenise into segments (split on unquoted ; & && || | and newlines),
// each a list of words with quotes removed.
function segments(cmd) {
  const segs = [];
  let words = [];
  let w = "";
  let inWord = false;
  let q = null;
  const endWord = () => {
    if (inWord) words.push(w);
    w = "";
    inWord = false;
  };
  const endSeg = () => {
    endWord();
    if (words.length) segs.push(words);
    words = [];
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) {
      if (c === q) q = null;
      else if (c === "\\" && q === '"' && i + 1 < cmd.length) w += cmd[++i];
      else w += c;
      continue;
    }
    if (c === "'" || c === '"') {
      q = c;
      inWord = true;
    } else if (c === "\\" && i + 1 < cmd.length) {
      if (cmd[i + 1] === "\n") i++;
      else {
        w += cmd[++i];
        inWord = true;
      }
    } else if (c === "\n" || c === ";" || c === "|" || c === "&") {
      // keep redirections like 2>&1 inside the word
      if (c === "&" && (w.endsWith(">") || cmd[i - 1] === ">")) {
        w += c;
        inWord = true;
        continue;
      }
      endSeg();
      if ((c === "|" || c === "&") && cmd[i + 1] === c) i++;
    } else if (c === " " || c === "\t") endWord();
    else if (c === "(" || c === ")") {
      if (cmd[i - 1] === "$") {
        w += c;
        inWord = true;
      } else endSeg();
    } else {
      w += c;
      inWord = true;
    }
  }
  endSeg();
  return segs;
}

const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPERS = new Set(["env", "sudo", "time", "nice", "command", "exec", "xargs", "timeout"]);

// Strip env assignments and wrappers; return { prog, args, env: [names] }.
function headOf(words) {
  const env = [];
  let i = 0;
  while (i < words.length) {
    const x = words[i];
    if (ENV_ASSIGN.test(x)) {
      env.push(x.slice(0, x.indexOf("=")));
      i++;
    } else if (WRAPPERS.has(x) && !(x === "command" && words[i + 1] === "-v")) {
      i++;
      if (x === "timeout" && /^\d/.test(words[i] ?? "")) i++;
      while (i < words.length && words[i].startsWith("-") && x !== "xargs") i++;
    } else break;
  }
  const rest = words.slice(i);
  let prog = rest.length ? path.posix.basename(rest[0]) : "";
  let args = rest.slice(1);
  // python -m X, uv run X, uvx X, poetry run X, npx X, pnpm exec X
  for (let guard = 0; guard < 3; guard++) {
    if (/^python[0-9.]*$/.test(prog) && args[0] === "-m" && args[1]) {
      prog = args[1];
      args = args.slice(2);
    } else if ((prog === "uv" || prog === "poetry" || prog === "pdm") && args[0] === "run") {
      let j = 1;
      while (j < args.length && args[j].startsWith("-")) j++;
      if (j >= args.length) break;
      prog = path.posix.basename(args[j]);
      args = args.slice(j + 1);
    } else if ((prog === "node" || /^python[0-9.]*$/.test(prog)) && args[0] && /(^|\/)(pyright|eslint|tsc|prettier|biome|vitest|jest|pytest)(\/|\.|$)/.test(args[0])) {
      prog = /(pyright|eslint|tsc|prettier|biome|vitest|jest|pytest)/.exec(args[0])[1];
      args = args.slice(1);
    } else if ((prog === "uvx" || prog === "npx") && args[0]) {
      prog = path.posix.basename(args[0]);
      args = args.slice(1);
    } else break;
  }
  return { prog, args, env };
}

const TEST_PROGS = new Set(["pytest", "py.test", "tox", "nox", "vitest", "jest", "mocha"]);
const LINT_PROGS = new Set([
  "ruff", "pyright", "mypy", "basedpyright", "black", "isort", "flake8", "pylint", "bandit",
  "golangci-lint", "gofmt", "gofumpt", "gci", "goimports", "staticcheck",
  "eslint", "prettier", "biome", "tsc", "pre-commit", "shellcheck",
]);
const READ_PROGS = new Set(["cat", "head", "tail", "nl", "less", "more", "bat", "sed", "awk"]);
const SEARCH_PROGS = new Set(["grep", "egrep", "rg", "ag", "find", "fd", "ack"]);
const LIST_PROGS = new Set(["ls", "tree", "du", "stat", "file", "realpath", "readlink"]);
const PROBE_PROGS = new Set(["which", "type", "whereis", "printenv", "uname", "id", "whoami", "ps", "nproc", "df"]);

// Classify one segment. Returns a class name.
function classifySegment(h, words) {
  const { prog, args } = h;
  const a0 = args[0] ?? "";
  const hasRedirectOut = words.some((x) => x === ">" || x === ">>" || /^[^0-9&<>]*>{1,2}[^&>]/.test(x));
  if (!prog) return "other";
  if (prog === "command" && a0 === "-v") return "probe";
  if (args.includes("--version") || (args.length === 1 && (a0 === "-V" || a0 === "version"))) return "probe";
  if (PROBE_PROGS.has(prog)) return "probe";
  if (prog === "env" || (prog === "go" && a0 === "env")) return "probe";
  if (prog === "go") {
    if (a0 === "test") return "test";
    if (a0 === "vet" || a0 === "fmt") return "lint";
    if (a0 === "build" || a0 === "install" || a0 === "generate") return "build";
    if (a0 === "mod") return "setup";
    return "other";
  }
  if (prog === "cargo") {
    if (a0 === "test" || a0 === "nextest" || a0 === "insta") return "test";
    if (a0 === "clippy" || a0 === "fmt") return "lint";
    if (a0 === "build" || a0 === "check") return "build";
    return "other";
  }
  if (["npm", "pnpm", "yarn", "bun"].includes(prog)) {
    const t = a0 === "run" ? (args[1] ?? "") : a0;
    if (/test/.test(t)) return "test";
    if (/lint|format|fmt|check|typecheck/.test(t)) return "lint";
    if (/build/.test(t)) return "build";
    if (/install|^i$|^ci$|^add$/.test(t)) return "setup";
    return "other";
  }
  if (prog === "make" || prog === "just" || prog === "task") {
    const t = args.filter((x) => !x.startsWith("-")).join(" ");
    if (/test/.test(t)) return "test";
    if (/lint|check|fmt|format|type|vet/.test(t)) return "lint";
    if (/build|install|dev|setup|sync/.test(t)) return "build";
    return "other";
  }
  if (prog === "pip" || prog === "pip3" || (prog === "uv" && ["sync", "pip", "add", "lock", "venv"].includes(a0))) return "setup";
  if (TEST_PROGS.has(prog)) return "test";
  if (LINT_PROGS.has(prog)) return "lint";
  if (prog === "apply_patch" || prog === "patch" || prog === "perl") return "edit";
  if (prog === "sed" && args.some((x) => /^-[a-zA-Z]*i/.test(x))) return "edit";
  if (prog === "tee" || prog === "mv" || prog === "cp" || prog === "rm" || prog === "mkdir" || prog === "touch") return "write";
  if (prog === "cat" && hasRedirectOut) return "write";
  if (/^python[0-9.]*$/.test(prog) || prog === "node") return "script";
  if (prog === "git") {
    if (a0 === "grep") return "search";
    return "vcs";
  }
  if (SEARCH_PROGS.has(prog)) return "search";
  if (READ_PROGS.has(prog)) return "read";
  if (LIST_PROGS.has(prog)) return "list";
  if (prog === "cd" || prog === "echo" || prog === "printf" || prog === "true" || prog === "sleep" || prog === "wc" || prog === "sort" || prog === "uniq" || prog === "cut" || prog === "tr" || prog === "jq" || prog === "diff" || prog === "set") return "util";
  return "other";
}

// Whether a test invocation selects specific tests/files or runs a whole suite or package tree.
function testScope(h) {
  const { prog, args } = h;
  const pos = args.filter((x) => !x.startsWith("-"));
  if (prog === "go") {
    if (args.some((x) => x === "-run" || x.startsWith("-run="))) return "targeted";
    const pkgs = pos.slice(1);
    return pkgs.length && pkgs.every((x) => !x.endsWith("...")) ? "targeted" : "wholeSuiteOrPackage";
  }
  if (prog === "pytest" || prog === "py.test") {
    if (args.some((x) => x === "-k" || x.includes("::") || /\.py$/.test(x))) return "targeted";
    return "wholeSuiteOrPackage";
  }
  if (prog === "cargo") return pos.length > 1 ? "targeted" : "wholeSuiteOrPackage";
  if (["vitest", "jest", "mocha"].includes(prog)) return pos.length ? "targeted" : "wholeSuiteOrPackage";
  return "wholeSuiteOrPackage";
}

const CLASS_PRIORITY = ["test", "lint", "build", "setup", "edit", "write", "script", "search", "read", "list", "probe", "vcs", "util", "other"];

// Files read by a segment (only read-like programs with explicit file args).
function readsOfSegment(h, words) {
  const { prog, args } = h;
  if (!READ_PROGS.has(prog)) return [];
  if (prog === "cat" && words.some((x) => x === ">" || x === ">>")) return [];
  const files = [];
  let scriptSeen = false;
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    if (/^\d*>/.test(x) || x === "<" || x.startsWith("<")) {
      if (x === ">" || x === ">>" || x === "<") i++;
      continue;
    }
    if (x.startsWith("-")) {
      if ((prog === "head" || prog === "tail") && (x === "-n" || x === "-c")) i++;
      if ((prog === "sed" || prog === "awk") && (x === "-e" || x === "-f")) {
        i++;
        scriptSeen = true;
      }
      if (prog === "nl" && /^-[bsvw]$/.test(x)) i++;
      continue;
    }
    if ((prog === "sed" || prog === "awk") && !scriptSeen) {
      scriptSeen = true;
      continue;
    }
    files.push(x);
  }
  return files;
}

// Path arguments of a search segment (grep/rg: after the pattern; find: before the first predicate).
function searchTargetsOfSegment(h) {
  const { prog, args } = h;
  if (prog === "find" || prog === "fd") {
    const out = [];
    for (const x of args) {
      if (x.startsWith("-")) break;
      out.push(x);
    }
    return prog === "find" ? out : out.slice(1);
  }
  if (prog !== "grep" && prog !== "egrep" && prog !== "rg" && prog !== "ag") return [];
  const out = [];
  let patternGiven = false;
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    if (x === "-e" || x === "-f" || x === "--regexp") {
      patternGiven = true;
      i++;
      continue;
    }
    if (/^-(g|t|T|m|A|B|C|-glob|-type|-max-count|-include|-exclude|-max-depth)$/.test(x)) {
      i++;
      continue;
    }
    if (x.startsWith("-") || /^\d*>/.test(x)) continue;
    if (!patternGiven) {
      patternGiven = true;
      continue;
    }
    out.push(x);
  }
  return out;
}

// ---------------------------------------------------------------- path classes

const INSTRUCTION_RE = /(^|\/)(AGENTS\.md|CLAUDE\.md|GEMINI\.md|copilot-instructions\.md|\.cursorrules|\.windsurfrules)$|(^|\/)\.cursor\/rules\//;
const VENDORED_RE = /(^|\/)(vendor|third_party|third-party|node_modules|\.venv|venv|site-packages)\//;
const GENERATED_RE = /(^|\/)(dist|build|out|target|__pycache__|graphify-out|\.mypy_cache|\.ruff_cache)\/|(_pb2\.py|\.pb\.go|_generated\.|\.gen\.|zz_generated|\.min\.js)|(^|\/)mocks?\/|(^|\/)mock_[^/]*\.go$/;
const LOCK_RE = /(^|\/)(uv\.lock|poetry\.lock|go\.sum|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock)$/;
const TEST_RE = /(^|\/)(tests?|__tests__|testdata|e2e)\/|_test\.go$|(^|\/)test_[^/]*\.py$|_test\.py$|\.test\.[cm]?[jt]sx?$|\.spec\.[cm]?[jt]sx?$/;
const CONFIG_RE = /(^|\/)(pyproject\.toml|setup\.cfg|setup\.py|tox\.ini|Makefile|justfile|go\.mod|package\.json|tsconfig[^/]*\.json|Cargo\.toml|Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|\.golangci\.ya?ml|\.pre-commit-config\.yaml|ruff\.toml|pyrightconfig\.json|mypy\.ini)$|(^|\/)\.github\//;

// Returns null for paths that cannot be resolved (globs, variables).
function normPath(p) {
  if (!p || p === "-" || /[*?[\]$`{}]/.test(p)) return null;
  let x = p.replace(/^file:\/\//, "");
  if (x.startsWith("/workspace/")) x = x.slice("/workspace/".length);
  else if (x === "/workspace") return null;
  else if (x.startsWith("/") || x.startsWith("~")) return { key: "<outside>" + x, cls: outsideClass(x) };
  x = x.replace(/^(\.\/)+/, "");
  if (x.startsWith("../")) return { key: "<outside>" + x, cls: "outside_other" };
  return { key: x, cls: repoClass(x) };
}
function outsideClass(x) {
  if (/(^|\/)(deps-cache|site-packages|node_modules|pkg\/mod|gomod|\.cargo|registry)(\/|$)/.test(x)) return "outside_dependency_cache";
  if (/^\/(tmp|var\/tmp)\//.test(x)) return "outside_temp";
  return "outside_other";
}
function repoClass(x) {
  if (INSTRUCTION_RE.test(x)) return "instruction";
  if (VENDORED_RE.test(x)) return "vendored";
  if (GENERATED_RE.test(x)) return "generated";
  if (LOCK_RE.test(x)) return "lockfile";
  if (CONFIG_RE.test(x)) return "config";
  if (TEST_RE.test(x)) return "test";
  if (/\.(md|rst|txt)$/i.test(x)) return "docs";
  return "source";
}

// ---------------------------------------------------------------- outcome and cause

const NETWORK_RE = /Could not resolve host|Temporary failure in name resolution|Name or service not known|Network is unreachable|Connection refused|\bENOTFOUND\b|\bEAI_AGAIN\b|getaddrinfo|ConnectError|ConnectionError|Max retries exceeded|dial tcp|i\/o timeout|proxyconnect|[Ff]ailed to fetch|unable to access 'https?:/;
const TOOLCHAIN_RE = /No module named|ModuleNotFoundError|reportMissingImports|requires-python|requires go ?[0-9]|go: downloading go|toolchain not available|unsupported (python|go|node) version|No interpreter found|version mismatch|incompatible (python|go|node)/i;
// Harness messages that mean a tool call needed approval or was refused by a permission rule.
const APPROVAL_RE = /requires? (user )?approval|permission to use|was denied|not allowed by|denied by (a )?(permission|policy|rule)|waiting for (user )?approval|rejected by (the )?user/i;
const MISSING_TOOL_RE = /command not found|: not found\b|make: \S+: No such file or directory|Error 127/;

const FILTER_PROGS = new Set(["head", "tail", "cut", "sort", "uniq", "wc", "tr", "true"]);
// Last segment, skipping trailing filters with no file argument (`... | tail -3`).
function lastMeaningfulSegment(segs) {
  for (let i = segs.length - 1; i >= 0; i--) {
    const h = headOf(segs[i]);
    const isFilter = FILTER_PROGS.has(h.prog) && !h.args.some((x) => !x.startsWith("-") && !/^\d+$/.test(x));
    if (!isFilter || i === 0) return segs[i];
  }
  return null;
}

// cause of a failed action
function failureCause(a) {
  const o = a.out;
  if (a.approvalBlock) return "approval_or_permission_block";
  if (a.harnessBlock) return "harness_block";
  if (a.tool === "edit") return "edit_did_not_apply";
  if (a.exit === 127 || MISSING_TOOL_RE.test(o)) return "tool_not_found";
  // A compound command's exit status is usually the last segment's, so look
  // at that first (ignoring trailing pipeline filters such as head or tail).
  const last = lastMeaningfulSegment(a.segs ?? []);
  // When the command ends by dumping or searching files, the output is file
  // content, so message patterns in it say nothing about the failure.
  const lastCls = last ? classifySegment(headOf(last), last) : a.cls;
  const dumpsContent = lastCls === "read" || lastCls === "search" || lastCls === "list";
  if (!dumpsContent) {
    if (/Read-only file system|os error 30|EROFS/.test(o)) return "read_only_filesystem";
    if (/Permission denied|EACCES|Operation not permitted/.test(o)) return "permission_denied";
    if (NETWORK_RE.test(o)) return "network";
    if (TOOLCHAIN_RE.test(o)) return "dependency_or_interpreter_mismatch";
    if (/fatal: (unable to read|bad object|bad revision|ambiguous argument)|shallow/i.test(o)) return "git_history_unavailable";
  }
  if (last) {
    const h = headOf(last);
    const c = classifySegment(h, last);
    if (h.prog === "git" && (h.args.includes("--no-index") || h.args[0] === "check-ignore")) return "benign_nonzero_exit";
    if (h.prog === "diff" || h.prog === "cmp" || h.prog === "test" || h.prog === "[") return "benign_nonzero_exit";
    if (c === "probe") return "tool_not_found";
    if ((c === "search" || (h.prog === "git" && h.args[0] === "grep")) && a.exit === 1) return "search_no_match";
    if (c === "list" || c === "read") {
      if (/No such file or directory|cannot access|cannot open/.test(o)) return "missing_path";
    }
  }
  if (a.cls === "probe") return "tool_not_found";
  if (a.cls === "test") return "test_failed";
  if (a.cls === "lint") return "lint_or_typecheck_failed";
  if (a.cls === "build" || a.cls === "setup") return "build_failed";
  if (/No such file or directory|cannot access|file or directory not found|does not exist|can't open file/.test(o)) return "missing_path";
  if ((a.cls === "search" || a.cls === "vcs") && a.exit === 1 && o.trim().length < 2) return "search_no_match";
  if (a.cls === "script") return "script_error";
  return "other";
}

// Failure causes that point at the environment or toolchain rather than at the agent's change.
const ENV_CAUSES = ["tool_not_found", "read_only_filesystem", "permission_denied", "network", "dependency_or_interpreter_mismatch", "git_history_unavailable"];

// name of the missing tool's category, for tool_not_found
const TOOL_CATEGORY = [
  [/^(uv|uvx|pip|pip3|pipx|poetry|pdm|npm|pnpm|yarn|bun|cargo)$/, "package_manager_or_runner"],
  [/^(python[0-9.]*|node|go|rustc|java)$/, "language_runtime"],
  [/^(golangci-lint|gofumpt|gci|goimports|staticcheck|ruff|pyright|mypy|black|isort|flake8|eslint|prettier|biome|shellcheck|pre-commit|bandit)$/, "lint_or_format_tool"],
  [/^(rg|fd|ag|ack|tree|jq)$/, "search_or_cli_utility"],
  [/^(docker|podman|kubectl|helm)$/, "container_tool"],
];
function missingToolCategories(a) {
  const names = new Set();
  for (const m of a.out.matchAll(/(?:^|[\s:])([A-Za-z0-9_.+-]+): (?:command )?not found/gm)) names.add(m[1]);
  for (const m of a.out.matchAll(/make: ([A-Za-z0-9_.+-]+): No such file or directory/g)) names.add(m[1]);
  if (!names.size) {
    // probe-style failure (which X / command -v X) with no output
    for (const s of a.segs) {
      const h = headOf(s);
      if (h.prog === "which" || h.prog === "type" || (h.prog === "command" && h.args[0] === "-v"))
        for (const x of h.args) if (!x.startsWith("-") && !a.out.includes("/" + x)) names.add(x);
    }
  }
  const cats = new Set();
  for (const n of names) {
    const hit = TOOL_CATEGORY.find(([re]) => re.test(n));
    cats.add(hit ? hit[1] : "other_tool");
  }
  if (!cats.size) cats.add("unidentified");
  return [...cats].sort();
}

const PASS_RE = /\b\d+ passed\b|(^|\n)ok\s+\S|\bPASS\b|test result: ok|Tests?:\s+\d+ passed/;
const FAIL_RE = /\b\d+ failed\b|\bFAIL\b|FAILED|\b\d+ errors? in\b|test result: FAILED|panic:/;

// ---------------------------------------------------------------- transcript normalisation

// action: { tool, cls, segs, reads[], out, exit, outcome, ts (ms), cmdKey, coreKey, envNames[] }
function shellAction(cmdText, base) {
  const [text, bodies] = splitHeredocs(cmdText);
  const segs = segments(text);
  let cls = "other";
  const reads = [];
  const readSigs = [];
  const testScopes = [];
  const searchTargets = [];
  const envNames = [];
  for (const s of segs) {
    const h = headOf(s);
    envNames.push(...h.env);
    searchTargets.push(...searchTargetsOfSegment(h));
    const c = classifySegment(h, s);
    if (CLASS_PRIORITY.indexOf(c) < CLASS_PRIORITY.indexOf(cls)) cls = c;
    for (const f of readsOfSegment(h, s)) {
      reads.push(f);
      readSigs.push(s.join(" "));
    }
    if (c === "test") testScopes.push(testScope(h));
  }
  // a script whose heredoc writes files is an edit
  if (cls === "script" && bodies.some((b) => /write_text|\.write\(|open\([^)]*['"][wa]['"]/.test(b))) cls = "edit";
  const cmdKey = text.replace(/\s+/g, " ").trim() + (bodies.length ? "\u0000" + bodies.join("\u0000") : "");
  const coreKey = segs.map((s) => {
    const h = headOf(s);
    return [h.prog, ...h.args].join(" ");
  }).join(" ; ");
  return { tool: "shell", cls, segs, reads, readSigs, testScopes, searchTargets, envNames, cmdKey, coreKey, rawText: cmdText, ...base };
}

function fromClaude(recs) {
  const acts = [];
  const byId = new Map();
  let start = null;
  for (const x of recs) {
    if (x.timestamp && start === null) start = ms(x.timestamp);
    if (x.type === "assistant" && Array.isArray(x.message?.content)) {
      for (const c of x.message.content) {
        if (c.type !== "tool_use") continue;
        let a;
        if (c.name === "Bash") a = shellAction(String(c.input?.command ?? ""), {});
        else if (c.name === "Read") a = { tool: "read", reads: [String(c.input?.file_path ?? "")], readSigs: [JSON.stringify(c.input ?? {})] };
        else if (c.name === "Edit" || c.name === "MultiEdit" || c.name === "NotebookEdit") a = { tool: "edit", cls: "edit" };
        else if (c.name === "Write") a = { tool: "write", cls: "write" };
        else if (c.name === "Grep" || c.name === "Glob") a = { tool: "search", cls: "search" };
        else if (c.name === "TodoWrite" || c.name === "ToolSearch") a = { tool: "plan", cls: "other" };
        else a = { tool: "other", cls: "other" };
        a.ts = ms(x.timestamp);
        a.out = "";
        a.outcome = "unknown";
        byId.set(c.id, a);
        acts.push(a);
      }
    } else if (x.type === "user" && Array.isArray(x.message?.content)) {
      for (const c of x.message.content) {
        if (c.type !== "tool_result") continue;
        const a = byId.get(c.tool_use_id);
        if (!a) continue;
        const txt = typeof c.content === "string" ? c.content : (c.content ?? []).map((y) => y?.text ?? "").join("\n");
        a.out = txt;
        a.ts = ms(x.timestamp);
        if (/^<tool_use_error>/.test(txt)) {
          if (APPROVAL_RE.test(txt)) a.approvalBlock = true;
          else a.harnessBlock = true;
          a.outcome = "failed";
        } else if (c.is_error) {
          a.outcome = "failed";
          const m = /^Exit code (\d+)/.exec(txt);
          a.exit = m ? Number(m[1]) : null;
        } else {
          a.outcome = "ok";
          a.exit = 0;
        }
      }
    }
  }
  return { acts, start };
}

function fromCodex(recs) {
  const acts = [];
  let start = null;
  for (const x of recs) {
    if (x.timestamp && start === null) start = ms(x.timestamp);
    if (x.type === "response_item" && x.payload?.type === "function_call" && x.payload.name === "wait") {
      acts.push({ tool: "poll", cls: "other", out: "", outcome: "ok", ts: ms(x.timestamp) });
    }
    if (x.type === "event_msg" && /approval/i.test(String(x.payload?.type ?? ""))) {
      acts.push({ tool: "other", cls: "other", out: "", outcome: "failed", approvalBlock: true, ts: ms(x.timestamp) });
      continue;
    }
    if (x.type !== "event_msg" || x.payload?.type !== "item_completed") continue;
    const it = x.payload.item;
    if (it.type === "CommandExecution") {
      const cmd = Array.isArray(it.command) ? it.command[it.command.length - 1] : String(it.command ?? "");
      const a = shellAction(String(cmd), {});
      a.out = String(it.aggregated_output ?? "");
      a.exit = it.exit_code;
      a.outcome = it.exit_code === 0 ? "ok" : "failed";
      a.ts = ms(x.timestamp);
      acts.push(a);
    } else if (it.type === "FileChange") {
      acts.push({ tool: "edit", cls: "edit", out: String(it.stderr ?? ""), outcome: it.status === "completed" ? "ok" : "failed", ts: ms(x.timestamp) });
    }
  }
  return { acts, start };
}

function fromAgy(recs) {
  const acts = [];
  const queue = [];
  let start = null;
  for (const x of recs) {
    if (x.created_at && start === null) start = ms(x.created_at);
    if (x.type === "PLANNER_RESPONSE" && Array.isArray(x.tool_calls)) {
      for (const c of x.tool_calls) {
        const args = c.args ?? {};
        let a;
        if (c.name === "run_command") a = shellAction(String(unquote(args.CommandLine) ?? ""), {});
        else if (c.name === "read_file" || c.name === "view_file") a = { tool: "read", cls: "read", reads: [String(unquote(args.Path ?? args.AbsolutePath) ?? "")], readSigs: [JSON.stringify(args)] };
        else if (c.name === "edit_file" || c.name === "replace_file_content") a = { tool: "edit", cls: "edit" };
        else if (c.name === "write_file" || c.name === "write_to_file") a = { tool: "write", cls: "write" };
        else if (c.name === "grep_search" || c.name === "find_by_name" || c.name === "codebase_search") a = { tool: "search", cls: "search" };
        else if (c.name === "list_dir") a = { tool: "list", cls: "list" };
        else if (c.name === "update_steps") a = { tool: "plan", cls: "other" };
        else a = { tool: "other", cls: "other" };
        a.out = "";
        a.outcome = "unknown";
        a.ts = ms(x.created_at);
        acts.push(a);
        queue.push(a);
      }
    } else if (x.type === "GENERIC" && queue.length) {
      const a = queue.shift();
      const txt = String(x.content ?? "");
      a.out = txt.replace(/^(Created At|Completed At):[^\n]*\n/gm, "");
      a.ts = ms(x.created_at);
      const m = /Command exited with code (-?\d+)/.exec(txt);
      if (a.tool === "shell") {
        if (m) {
          a.exit = Number(m[1]);
          a.outcome = a.exit === 0 ? "ok" : "failed";
        } else if (/running as a background task/.test(txt)) a.outcome = "backgrounded";
        else a.outcome = "unknown";
      } else a.outcome = x.status === "DONE" ? "ok" : "failed";
      if (x.status !== "DONE" && APPROVAL_RE.test(txt)) {
        a.outcome = "failed";
        a.approvalBlock = true;
      }
    }
  }
  return { acts, start };
}

// ---------------------------------------------------------------- egress

const HOST_CLASSES = [
  [/(^|\.)(anthropic\.com|claude\.ai|chatgpt\.com|openai\.com|oaiusercontent\.com)$/, "agent_vendor"],
  [/(^|\.)(googleapis\.com|gstatic\.com|googleusercontent\.com|datadoghq\.com)$/, "agent_vendor"],
  [/(^|\.)(pypi\.org|pythonhosted\.org|crates\.io|npmjs\.org|npmjs\.com|golang\.org|proxy\.golang\.org|yarnpkg\.com)$/, "package_registry"],
  [/(^|\.)(github\.com|githubusercontent\.com|gitlab\.com)$/, "code_host"],
  [/(^|\.)(posthog\.com|scarf\.sh|sentry\.io|segment\.io|mixpanel\.com|amplitude\.com)$/, "product_analytics"],
  [/(\.test|\.example|\.invalid|\.localhost)$|(^|\.)example\.(com|org|net)$/, "test_fixture_host"],
];
const hostClass = (h) => (HOST_CLASSES.find(([re]) => re.test(h)) ?? [null, "other"])[1];

// ---------------------------------------------------------------- per-run metrics

function analyseRun(acts, start, egress) {
  const m = {
    actions: {},
    shellByClass: {},
    reads: { total: 0, distinct: 0, repeatOfSameFile: 0, exactDuplicate: 0, partialViewOfLongFile: 0, byClass: {} },
    testRuns: { targeted: 0, wholeSuiteOrPackage: 0 },
    searchTargetsByClass: {},
    outcomes: {},
    failures: {},
    toolNotFoundBy: {},
    retries: { exactRepeat: 0, exactRepeatAfterFailure: 0, sameCommandAfterFailure: 0 },
    harnessBlocks: 0,
    approvalBlocks: 0,
    flags: {},
    firstTestSec: null,
    firstGreenTestSec: null,
    egressBlocked: {},
  };
  const seenRead = new Map();
  const seenReadSig = new Set();
  const seenCmd = new Map(); // cmdKey -> last outcome
  const seenCore = new Map();
  let firstEditIdx = acts.findIndex((a) => a.cls === "edit" || a.cls === "write");
  if (firstEditIdx < 0) firstEditIdx = acts.length;
  acts.forEach((a, idx) => {
    inc(m.actions, a.tool);
    if (a.tool === "shell") inc(m.shellByClass, a.cls);
    inc(m.outcomes, a.outcome);
    (a.reads ?? []).forEach((r, i) => {
      const p = normPath(r);
      if (!p) return;
      m.reads.total++;
      inc(m.reads.byClass, p.cls);
      if (seenRead.has(p.key)) m.reads.repeatOfSameFile++;
      seenRead.set(p.key, true);
      const sig = p.key + "\u0000" + (a.readSigs?.[i] ?? "");
      if (seenReadSig.has(sig)) m.reads.exactDuplicate++;
      seenReadSig.add(sig);
    });
    // agy reports "Showing lines a-b of n" for its file viewer
    if (a.tool === "read") {
      const v = /Showing lines (\d+)-(\d+) of (\d+)/.exec(a.out ?? "");
      if (v && (Number(v[1]) > 1 || Number(v[2]) < Number(v[3]))) m.reads.partialViewOfLongFile++;
    }
    for (const t of a.testScopes ?? []) inc(m.testRuns, t);
    for (const t of a.searchTargets ?? []) {
      const p = normPath(t);
      if (p) inc(m.searchTargetsByClass, p.key.endsWith("/") || !/\.[A-Za-z0-9]+$/.test(p.key) ? p.cls + "_dir" : p.cls);
    }
    if (a.outcome === "failed") {
      const cause = failureCause(a);
      inc(m.failures, cause);
      if (cause === "harness_block") m.harnessBlocks++;
      if (cause === "approval_or_permission_block") m.approvalBlocks++;
      if (cause === "tool_not_found") for (const c of missingToolCategories(a)) inc(m.toolNotFoundBy, c);
      if ((a.cls === "test" || a.cls === "lint") && idx < firstEditIdx) m.flags.checkFailedBeforeFirstEdit = 1;
    }
    if (a.tool === "shell") {
      if (seenCmd.has(a.cmdKey)) {
        m.retries.exactRepeat++;
        if (seenCmd.get(a.cmdKey) === "failed") m.retries.exactRepeatAfterFailure++;
      }
      if (seenCore.get(a.coreKey) === "failed") m.retries.sameCommandAfterFailure++;
      seenCmd.set(a.cmdKey, a.outcome);
      seenCore.set(a.coreKey, a.outcome);
      const raw = a.rawText;
      if (/\bgit\s+(stash|worktree\s+add|archive)\b|\bgit\s+show\s+HEAD:/.test(raw)) m.flags.baselineComparison = 1;
      if (a.envNames.some((n) => /TELEMETRY|DO_NOT_TRACK|OFFLINE|LOCAL_MODEL_COST_MAP|NO_NETWORK|DISABLE_/i.test(n))) m.flags.networkOrTelemetryOptOutEnv = 1;
      if (a.envNames.some((n) => /^(PATH|VIRTUAL_ENV|PYTHONPATH|UV_[A-Z_]+|GOFLAGS|GOPATH|GOTOOLCHAIN|NODE_PATH|npm_config_[a-z_]+|CARGO_[A-Z_]+|RUSTUP_[A-Z_]+)$/.test(n))) m.flags.toolchainOverrideEnv = 1;
      if (a.cls === "probe") m.flags.probedEnvironment = 1;
      if (a.outcome === "backgrounded") m.flags.backgroundedCommand = 1;
      if (a.cls === "test" && start !== null) {
        const sec = Math.round((a.ts - start) / 1000);
        if (m.firstTestSec === null) m.firstTestSec = sec;
        if (m.firstGreenTestSec === null && a.outcome === "ok" && PASS_RE.test(a.out) && !FAIL_RE.test(a.out)) m.firstGreenTestSec = sec;
      }
    }
    if ((a.reads ?? []).some((r) => normPath(r)?.cls === "instruction")) m.flags.readInstructionFile = 1;
  });
  m.reads.distinct = seenRead.size;
  for (const e of egress) if (e.allowed === false) inc(m.egressBlocked, hostClass(String(e.host ?? "")));
  return m;
}

// ---------------------------------------------------------------- aggregation

function aggregate(runMetrics) {
  const g = {
    runs: runMetrics.length,
    passed: 0,
    actions: { total: 0, medianPerRun: null, byTool: {} },
    shellByClass: {},
    reads: { total: 0, distinctFilesSum: 0, repeatOfSameFile: 0, exactDuplicate: 0, partialViewOfLongFile: 0, byClass: {}, runsReadingGeneratedOrVendored: 0, runsReadingDependencyCache: 0 },
    testRuns: { targeted: 0, wholeSuiteOrPackage: 0 },
    searchTargetsByClass: {},
    outcomes: {},
    failures: { total: 0, byCause: {}, runsWithCause: {}, toolNotFoundByCategory: {} },
    blocks: { approvalOrPermissionPrompt: 0, harnessGuard: 0 },
    retries: { exactRepeat: 0, exactRepeatAfterFailure: 0, sameCommandAfterFailure: 0, runsWithRetryAfterFailure: 0 },
    runsWith: {},
    timeToFirstTestSec: { runs: 0, median: null, min: null, max: null },
    timeToFirstGreenTestSec: { runs: 0, median: null, min: null, max: null },
    wallSec: { median: null },
    egressBlocked: { total: 0, byHostClass: {}, runsWithBlockedByHostClass: {} },
  };
  const totals = [];
  const t1 = [];
  const t2 = [];
  const wall = [];
  for (const r of runMetrics) {
    const m = r.m;
    g.passed += r.passed ? 1 : 0;
    let n = 0;
    for (const [k, v] of Object.entries(m.actions)) {
      inc(g.actions.byTool, k, v);
      n += v;
    }
    g.actions.total += n;
    totals.push(n);
    for (const [k, v] of Object.entries(m.shellByClass)) inc(g.shellByClass, k, v);
    g.reads.total += m.reads.total;
    g.reads.distinctFilesSum += m.reads.distinct;
    g.reads.repeatOfSameFile += m.reads.repeatOfSameFile;
    g.reads.exactDuplicate += m.reads.exactDuplicate;
    g.reads.partialViewOfLongFile += m.reads.partialViewOfLongFile;
    g.testRuns.targeted += m.testRuns.targeted;
    g.testRuns.wholeSuiteOrPackage += m.testRuns.wholeSuiteOrPackage;
    for (const [k, v] of Object.entries(m.reads.byClass)) inc(g.reads.byClass, k, v);
    if ((m.reads.byClass.generated ?? 0) + (m.reads.byClass.vendored ?? 0) > 0) g.reads.runsReadingGeneratedOrVendored++;
    if ((m.reads.byClass.outside_dependency_cache ?? 0) > 0) g.reads.runsReadingDependencyCache++;
    for (const [k, v] of Object.entries(m.searchTargetsByClass)) inc(g.searchTargetsByClass, k, v);
    for (const [k, v] of Object.entries(m.outcomes)) inc(g.outcomes, k, v);
    for (const [k, v] of Object.entries(m.failures)) {
      inc(g.failures.byCause, k, v);
      inc(g.failures.runsWithCause, k);
      g.failures.total += v;
    }
    for (const [k, v] of Object.entries(m.toolNotFoundBy)) inc(g.failures.toolNotFoundByCategory, k, v);
    g.blocks.harnessGuard += m.harnessBlocks;
    g.blocks.approvalOrPermissionPrompt += m.approvalBlocks;
    for (const k of Object.keys(g.retries)) if (k in m.retries) g.retries[k] += m.retries[k];
    if (m.retries.sameCommandAfterFailure > 0) g.retries.runsWithRetryAfterFailure++;
    for (const k of Object.keys(m.flags)) inc(g.runsWith, k);
    if (m.firstTestSec !== null) t1.push(m.firstTestSec);
    if (m.firstGreenTestSec !== null) t2.push(m.firstGreenTestSec);
    if (typeof r.wallMs === "number") wall.push(Math.round(r.wallMs / 1000));
    for (const [k, v] of Object.entries(m.egressBlocked)) {
      inc(g.egressBlocked.byHostClass, k, v);
      inc(g.egressBlocked.runsWithBlockedByHostClass, k);
      g.egressBlocked.total += v;
    }
  }
  g.actions.medianPerRun = median(totals);
  const stats = (xs) => ({ runs: xs.length, median: median(xs), min: xs.length ? Math.min(...xs) : null, max: xs.length ? Math.max(...xs) : null });
  g.timeToFirstTestSec = stats(t1);
  g.timeToFirstGreenTestSec = stats(t2);
  g.wallSec.median = median(wall);
  return sortObj(g);
}

// ---------------------------------------------------------------- main

function main() {
  const args = parseArgs(process.argv.slice(2));
  const snap = path.resolve(args.snapshot);
  const db = new DatabaseSync(path.join(snap, "pilot.sqlite"), { readOnly: true });
  const rows = db
    .prepare(
      `select r.id, r.batch_id, r.agent, r.arm, r.repo, r.promptci_version, r.passed, r.wall_ms, r.tool_calls, r.agent_mode,
              t.kind as task_kind, s.transcript_path
         from runs r
         join tasks t on t.id = r.task and t.version = r.task_version
         left join sessions s on s.run_id = r.id
        order by r.id, s.native_session_id`,
    )
    .all();
  db.close();

  const perRun = new Map();
  for (const r of rows) {
    if (!perRun.has(r.id)) perRun.set(r.id, { ...r, transcripts: [] });
    if (r.transcript_path) perRun.get(r.id).transcripts.push(r.transcript_path);
  }

  const excluded = {};
  const groups = { pilot: [], canary: [] };
  for (const r of [...perRun.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const set = PILOT_BATCHES.includes(r.batch_id) ? "pilot" : CANARY_BATCHES.includes(r.batch_id) ? "canary" : null;
    if (!set) {
      inc(excluded, "not_in_a_known_batch");
      continue;
    }
    // sessions.transcript_path points at the original runs/ tree: remap to the snapshot.
    const acts = [];
    let start = null;
    for (const tp of r.transcripts) {
      const marker = tp.indexOf("runs/");
      if (marker < 0) throw new Error(`transcript path is not under runs/: ${tp}`);
      const f = snapshotPath(snap, tp.slice(marker));
      if (!fs.existsSync(f)) continue;
      const recs = readJsonl(f);
      const parsed = r.agent === "claude" ? fromClaude(recs) : r.agent === "codex" ? fromCodex(recs) : fromAgy(recs);
      acts.push(...parsed.acts);
      if (parsed.start !== null && (start === null || parsed.start < start)) start = parsed.start;
    }
    if (acts.length === 0) {
      inc(excluded, `${set}:no_agent_actions`);
      continue;
    }
    const ef = snapshotPath(snap, path.join("runs", String(r.id), "egress.jsonl"));
    const egress = fs.existsSync(ef) ? readJsonl(ef) : [];
    groups[set].push({ ...r, passed: r.passed === 1, wallMs: r.wall_ms, m: analyseRun(acts, start, egress) });
  }

  const byKey = (list, keyFn) => {
    const out = {};
    for (const r of list) (out[keyFn(r)] ??= []).push(r);
    return Object.fromEntries(Object.keys(out).sort().map((k) => [k, aggregate(out[k])]));
  };

  const pilot = groups.pilot;
  const result = {
    schema: 1,
    classifierVersion: CLASSIFIER_VERSION,
    source: {
      snapshot: path.basename(snap),
      pilotBatches: PILOT_BATCHES.slice().sort(),
      canaryBatches: CANARY_BATCHES.slice().sort(),
      note: "Pilot batches ran PromptCI 0.4.20 arm builds; the canary ran 0.5.1. Aggregate counts only.",
    },
    runs: {
      inSnapshot: perRun.size,
      analysedPilot: pilot.length,
      analysedCanary: groups.canary.length,
      excluded: sortObj(excluded),
    },
    harnessApprovalModes: sortObj(harnessModes(snap, perRun, new Set(pilot.map((r) => r.id)))),
    pilot: {
      all: aggregate(pilot),
      byRepoAgent: byKey(pilot, (r) => `${r.repo} | ${r.agent}`),
      byRepoAgentArm: byKey(pilot, (r) => `${r.repo} | ${r.agent} | ${r.arm}`),
      byRepoAgentTaskKind: byKey(pilot, (r) => `${r.repo} | ${r.agent} | ${r.task_kind}`),
      // Split on whether the run hit at least one environment-class failure.
      // Split on whether the agent rebuilt a pristine copy of HEAD to compare check output.
      byRepoAgentBaselineComparison: byKey(pilot, (r) => `${r.repo} | ${r.agent} | ${r.m.flags.baselineComparison ? "with" : "without"}`),
      byRepoAgentEnvironmentFailure: byKey(pilot, (r) => `${r.repo} | ${r.agent} | ${ENV_CAUSES.some((c) => r.m.failures[c]) ? "with" : "without"}`),
    },
  };
  // The canary used the locked 0.5.1 configuration: reported apart, never pooled with the pilot.
  result.canary = { all: aggregate(groups.canary), byRepoAgent: byKey(groups.canary, (r) => `${r.repo} | ${r.agent}`) };

  const text = JSON.stringify(result, null, 2) + "\n";
  if (args.out) fs.writeFileSync(args.out, text);
  else process.stdout.write(text);
}

// Approval/sandbox configuration observed in the transcripts, counted per agent.
function harnessModes(snap, perRun, analysedIds) {
  const out = {};
  for (const r of perRun.values()) {
    if (!PILOT_BATCHES.includes(r.batch_id) || !analysedIds.has(r.id)) continue;
    const modes = new Set();
    for (const tp of r.transcripts) {
      const marker = tp.indexOf("runs/");
      if (marker < 0) throw new Error(`transcript path is not under runs/: ${tp}`);
      const f = snapshotPath(snap, tp.slice(marker));
      if (!fs.existsSync(f)) continue;
      for (const x of readJsonl(f)) {
        if (x.type === "permission-mode" && x.permissionMode) modes.add(`permissionMode=${x.permissionMode}`);
        if (x.type === "turn_context" && x.payload) {
          if (x.payload.approval_policy) modes.add(`approval_policy=${x.payload.approval_policy}`);
          if (x.payload.sandbox_policy?.type) modes.add(`sandbox=${x.payload.sandbox_policy.type}`);
        }
      }
    }
    if (r.agent === "agy") modes.add("agent_mode=" + (r.agent_mode ?? "unrecorded"));
    for (const md of modes) {
      out[r.agent] ??= {};
      inc(out[r.agent], md);
    }
  }
  return out;
}

main();
