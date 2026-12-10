# Detector precision audit: 10 benchmark repos, December 2026

**Question:** when PromptCI reports a finding on a real repository it was never tuned on, is the
finding correct, and is it about something an AI coding agent actually reads?

**Short answer:** on these 10 repos, about one finding in five is both correct and about agent
instructions. Most of the rest come from a handful of fixable root causes. The biggest are:

- path references the scanner misreads;
- CI and repo-hygiene checks that are not about agents;
- keyword checks that miss paraphrased rules.

## Method

- **Corpus:** the 10 repositories selected for the PromptCI before/after benchmark (#358), read at
  the same pinned commits: graphify `b2d70c5cfb1c`, ruff `45661135bba3`, biome `025a9d7182be`,
  compose `f45c4590a355`, elysia `e212071ad419`, gemini-cli `47337ee168e8`, headscale
  `86fed2d94b08`, sqlfluff `6e1f56ea0fd2`, svelte `a096d546d72f`, strix `3ff18754375a`.
- **Scanner:** `@promptci/cli` 0.5.0 built from `main` at `3b6d9d8`, default config, `promptci scan --json`.
  - The benchmark pins 0.4.20, so these findings are **not** the ones behind the benchmark's arm-A
    scores. Main finds the nested `AGENTS.md` files that 0.4.20 did not, so for example sqlfluff
    scores 21 on main against 79 on 0.4.20, and headscale 81 against 95.
  - Repos with git symlinks among their instruction or readme files (compose, sqlfluff, biome,
    gemini-cli) were scanned on Linux, so the symlinks resolve; the other six were scanned on
    Windows. Scan output left in a checkout by an earlier run was removed before the final scan.
- **Labelling:** every finding (196) was read against the cited source and given one label:
  - `right`: true, and about text or config an agent loads or follows (instruction files,
    skills, agent, MCP or hook config, commands those files tell the agent to run).
  - `wrong`: the claim is false or misreads the text.
  - `off_topic`: true, but not about agent instructions or config.

  Each label also says whether the severity fits. The first pass was one reader per repo (two
  repos per reader). A second reviewer then re-checked the claims behind the fix list below
  against source:
  - headscale's actions lockfile;
  - biome's skill link targets and svelte's skill paths;
  - elysia's practice rules and the compose `CLAUDE.md` symlink;
  - gemini-cli's conflict pairs;
  - sqlfluff's version conflict, total context and duplicate headings;
  - svelte's security section and autofix workflow;
  - the strix run-time artifacts and ruff's stale `CONTRIBUTING.md` paths;
  - the elysia `CLAUDE.md` mirror advice (relabelled `right`; it matches the sourced loader table).

  Two rules were applied uniformly in that review:
  - all GitHub Actions pin findings are `off_topic`;
  - the "add `.promptci/` to `.gitignore`" finding is `off_topic`.
- **Data:** [labels.csv](labels.csv), one row per finding, with the reason and the `path:line`
  evidence for each label. Paths are relative to each repository.

**Limits.** Ten repos and one labelling pass, with second review concentrated on the wrong and
high-severity calls. Two repos dominate some rows: headscale contributes 27 of the 54 Actions
findings, and sqlfluff 14 of the 44 `right`. Read the per-detector table as "where to look", not
as a precision estimate. Detectors with fewer than five findings are examples only.

## Results

| Where the finding points | Findings | right | wrong | off_topic |
|---|---:|---:|---:|---:|
| Agent instruction files, skills, agent config | 99 | 38 | 48 | 13 |
| `README.md` / `CONTRIBUTING.md` | 43 | 6 | 25 | 12 |
| CI workflow files (Actions pinning) | 54 | 0 | 0 | 54 |
| **All** | **196** | **44** | **73** | **79** |

10 of the 13 `off_topic` findings in agent files are the `.promptci/` gitignore finding. It fires on
every repo because PromptCI wants its own report folder ignored.

**Severity.**
- **High:** 7 findings. 3 are wrong (two gemini-cli conflicts, one sqlfluff version conflict). The
  other 4 are true, but the labeller judged each one less serious than high: strix's vendor
  `curl | bash` installer, shown three times, and ruff's 21 KB `AGENTS.md`.
- **Right findings overall:** 25 of the 44 were judged over-severe.

### Per detector, findings in agent files only

| Detector | n | right | wrong | off_topic | Repos |
|---|---:|---:|---:|---:|---:|
| `ai-config-skill-dead-ref` | 12 | 0 | 12 | 0 | 4 |
| `dead-ref` | 11 | 6 | 5 | 0 | 4 |
| `security-pack` (`.promptci/` gitignore) | 10 | 0 | 0 | 10 | 10 |
| `agent-practice` | 9 | 2 | 7 | 0 | 9 |
| `missing-context` | 9 | 2 | 6 | 1 | 6 |
| `context-bloat` (per file) | 8 | 7 | 0 | 1 | 3 |
| `negative-overload` | 6 | 4 | 2 | 0 | 5 |
| `duplicates` | 5 | 2 | 3 | 0 | 2 |
| `ai-config-mcp-unpinned-launch` | 5 | 5 | 0 | 0 | 1 |
| `ci-align` | 4 | 1 | 3 | 0 | 4 |
| `per-file-behavior` | 3 | 1 | 2 | 0 | 3 |
| `skill-supply-chain-remote-exec` | 3 | 3 | 0 | 0 | 1 |
| everything else (11 detectors) | 14 | 5 | 8 | 1 | - |

### What works

The size and load-model findings held up well:
- per-file bloat;
- the per-agent total context;
- the Codex 32 KiB `AGENTS.md` chain limit on sqlfluff;
- the `CLAUDE.md` mirror advice.

So did the MCP and skill supply-chain checks, and the two highest-value hits on agent text were
real stale references:
- sqlfluff's `test/AGENTS.md` lists six rule-fixture files that were since split per rule;
- strix's `AGENTS.md` gives only `uv run pytest` while the repo also ships a Go TUI with its own tests.

## Root causes of the wrong findings, ranked

Counts include findings in `README.md` and `CONTRIBUTING.md`.

1. **Path references (27 wrong of 38; `ai-config-skill-dead-ref`, `dead-ref`, `cmd-validity`).**
   The scanner treats these as repo paths and reports them missing:
   - placeholders: `changelogs/0.MINOR.x.md`, `./my_project/pyproject.toml`, `<mypy-primer-revision>`;
   - a model id: `openrouter/z-ai/glm-5.3`;
   - a CLI argument: `@arguments.txt`;
   - run-time outputs: strix's `run.json` and `vulnerabilities.json`, ruff's `full-report/diff.json`;
   - files the text tells the agent to create: compose's `AI_AGENT_DISCLOSURE.md`, strix's
     `.github/workflows/security.yml`.

   Two resolution bugs as well:
   - biome's skills are checked against the link label, not the link target (which exists);
   - svelte's `reactivity/batch.js` shorthand exists one directory deeper than the scanner looks.

   **Proposal:**
   - Resolve the Markdown link target before the label.
   - Skip tokens with placeholder shapes (`<...>`, `MINOR`, `my_project`), `provider/model` ids
     and `@`-prefixed CLI arguments.
   - Skip paths in an "artifacts", "outputs" or "create" context.
   - Before reporting a short relative path, look for a unique tracked file that ends with it.
2. **Findings outside agent instructions (79 off_topic).**
   - GitHub Actions pinning: 54 findings, 28% of the total. It is CI supply-chain hygiene, and on
     headscale it is also false: the repo pins through a GitHub actions lockfile
     (`.github/workflows/actions.lock`, commit SHAs) that the detector does not read.
   - The `.promptci/` gitignore finding is on all 10 repos. It is also the only change
     `promptci fix` makes on six benchmark repos. If it carries score, arm B's score gain there is
     PromptCI rewarding its own fix.

   **Proposal:**
   - Move Actions pinning to an opt-in pack, or make it unscored, and honour `actions.lock`.
   - Report the `.promptci/` gitignore finding only when the repo has a `.promptci/config.json`,
     and never score it.
3. **Conflict and version matching (5 wrong of 5, 3 of them high).**
   - gemini-cli: "use Gemini CLI" in docs-writing advice is paired with a README notice not to use
     it for model benchmarks. Each pair is reported twice, at high and at warning, and the README
     location is reported as line 1.
   - sqlfluff: the heading "Exposing a New Class to Python" followed by a list item "1." is read as
     "Python 1", producing a high-severity "Python 3 vs 1" conflict.

   **Proposal:**
   - Only pair sentences that are directives to the agent.
   - Stop version tokens at line ends.
   - De-duplicate the pair and fix the reported line.
4. **Keyword practice checks (19 wrong of 32; `agent-practice`, `per-file-behavior`, `missing-context`,
   plus the keyword-based `security-pack`, `negative-overload` and TypeScript-guidance checks).**
   - "Not found: verification loop" fires on elysia's "Loop until verified", sqlfluff's
     write-fail-implement-pass loop and biome's "run the narrowest relevant tests first".
   - svelte gets "no security rules" despite a `## Security Policy` section.
   - Env-var checks count `AI_POLICY` (a file name) and `CGO_ENABLED`.
   - compose's `CLAUDE.md` is a symlink the scanner records as an alias of `AGENTS.md`, yet it still
     reports "no behavioral guidance in `CLAUDE.md`".

   **Proposal:**
   - Widen the phrase lists from these misses, or keep the aggregate lists unscored.
   - Evaluate an aliased file on its target's content.
5. **Heading and keyword heuristics (17 wrong of 20; `duplicates`, `stale`, `vague`).**
   - Same-named headings under different parents are reported as duplicates.
   - A dated conference-talk list is flagged as stale, and so is current text that uses the word
     "workaround".
   - "Best practices:" followed by concrete bullets is flagged as vague.

   **Proposal:**
   - Compare full heading paths.
   - Exempt talk, changelog and history sections from year checks.
   - Flag a vague phrase only when nothing concrete follows it.

## What to do with this

- **Fix first:** items 1 to 3 above. Together they would remove up to 96 findings: 54 Actions pins, 10
  `.promptci/` gitignore findings, 27 path-reference misfires and 5 conflict misfires. That is half
  of everything reported on this corpus. Each fix needs a fixture under `examples/` built from the
  cited lines (see `labels.csv`) and a must-stay-clean case.
- **Product decision:** whether findings in `README.md` and `CONTRIBUTING.md` should affect the
  score. Some harnesses do not load these files by default, and 37 of the 43 findings there were
  wrong or off topic.
- **For the benchmark:**
  - Arm C gives the agent the PromptCI report as guidance, and on this corpus most of that report
    is wrong or off topic. Fixes that land before the pre-registration locks change what arm C's
    agent is told.
  - The pinned CLI (0.4.20) and main already disagree substantially on score.
