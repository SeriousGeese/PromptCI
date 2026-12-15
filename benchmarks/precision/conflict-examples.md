# Real conflicts in the precision train repositories

## Method

I read the agent instruction files in all 42 repositories in the `audit`, `heldout`, `fresh`, `fresh2`, `fresh3`, and `fresh5` sets at their pinned local clones. For each repository I inspected its root instruction files and, where there were more, the ten largest nested instruction files. I compared rules that can apply to the same task, including cross-file load paths and required tool versions. I excluded examples, history, stated exceptions, and rules for disjoint tasks. I did not inspect `fresh4`, detector source, skills, commands, vendor files, generated files, or fixtures. All 42 clones were present.

The ten-file limit left other nested instruction files unread in these repositories: `heldout/airflow` (5), `heldout/n8n` (33), `heldout/pydantic-ai` (36), `fresh3/mastra` (24), `fresh3/posthog` (164), `fresh3/prefect` (31), `fresh5/ambxst` (3), `fresh5/deepagents` (6), `fresh5/formkit` (10), `fresh5/kyverno` (34), and `fresh5/tutti` (9). No other repository had nested instruction files omitted by the limit.

## Examples

| Set | Repository | Kind | File A `path:line` and statement | File B `path:line` and statement | Why they contradict | Agent loads both together? | Reported today |
|---|---|---|---|---|---|---|---|
| heldout | airflow | directive | `AGENTS.md:27` “Never run pytest, python, or airflow commands directly on the host” | `dev/AGENTS.md:42` “uv run dev/my_script.py [args...]” | The root allows host Python execution only through listed `uv run --project` commands; this host Python-script command lacks `--project`. | yes, for work in `dev/` | missed |
| heldout | airflow | directive | `AGENTS.md:27` “Never run pytest, python, or airflow commands directly on the host” | `registry/AGENTS.md:465` “`extract_versions.py` only need filesystem access and run on the host” | The registry directs a host Python script outside the root file's sole stated exception. | yes, for work in `registry/` | missed |

The built `@promptci/core` 0.5.4 scanner reported no directive-conflict or version-conflict findings for `heldout/airflow` (`.handoffs/b-airflow.md`), so there were no reported conflict findings to judge false.

**Totals:** 2 examples across 1 repository; 0 reported today. No version conflicts met the strict criterion in the files read.
