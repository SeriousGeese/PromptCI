# fresh7 selection

fresh7 is a **train** set. fresh6, the holdout, showed that most of its wrong findings sit in checks
the train sets have almost no examples of: skill-heavy repositories (overlapping skill triggers,
duplicate text across skills) and instruction files that carry an auto-generated or "do not edit"
header. fresh7 gives detector work a set of that kind it may read. Like fresh5, it enters as train,
not holdout. Its repositories are chosen by which surfaces they contain, never by PromptCI's output
on them: the rule and the candidate search below are written down (and committed) before any
candidate is searched for or scanned, and every candidate is accepted or rejected before its first
scan. Nothing about fresh6 beyond its per-check counts and its own selection record was read to
write this.

## Rule

A repository qualifies through either strand.

**Strand S (skills)**, the same surface as fresh6: at the pinned commit it has an **AI instruction
file**, at least **three counted skills**, and at least **one counted skill that bundles a
script**. The definitions of AI instruction file, skill, counted and bundles a script are those of
[fresh6.md](fresh6.md), unchanged.

**Strand H (header)**: at the pinned commit, a counted AI instruction file has, in its first
500 bytes, the phrase `do not edit` or `do not modify` (any letter case, any whitespace between the
words).

- **AI instruction file** is as in fresh6.md. **Counted** here means a regular file (git mode
  `100644` or `100755`, not a symlink) of at least 300 bytes, not under an uncounted path segment
  from fresh6.md.

Exclusions, applied before checking the surface:

- Every repository already in a precision set (`corpus/*/`: audit, heldout, fresh, fresh2, fresh3,
  fresh4, fresh5, fresh6).
- Every repository listed as examined in [fresh6.md](fresh6.md), accepted or not, so the two sets
  stay independent.
- The repositories named in issues #556 to #561, and every repository in the benchmark study's
  candidate lists (`data/candidates.json` and `data/candidates.v2.json` in
  SeriousGeese/promptci-benchmark).
- Forks, mirrors and archived repositories, and repositories with no default-branch push in the
  last 60 days.
- Repositories without an OSI licence as GitHub reports it (`NOASSERTION` or none counts as none).
- Trees that are too much for a labeller to read: GitHub `size` over 500 MB, or more than 60
  counted skills.

## Candidate search

Written before the search is run.

1. Strand S: run the code search API (`gh api -X GET search/code -f q='filename:SKILL.md
   path:<path>' -f per_page=100`, pages 1 to 10) for each of the paths `.claude/skills`,
   `.agents/skills`, `.codex/skills`, `.gemini/skills`, `.cursor/skills` and `skills`. Keep the
   repositories with hits for at least three different skill directories.
2. Strand H: run the code search API (`gh api -X GET search/code -f q='"do not edit"
   filename:<name>' -f per_page=100`, pages 1 to 3) for each of the file names `AGENTS.md`,
   `CLAUDE.md`, `GEMINI.md` and `copilot-instructions.md`, and the same four with `"do not
   modify"`.
3. Drop the excluded repositories from each strand's list and order it by star count, highest
   first.
4. Walk each list in order. For each repository read its GitHub metadata and its default-branch
   tree from a blobless shallow clone (`git clone --depth 1 --filter=blob:none`), fetching only
   the blobs the rule needs (`SKILL.md` files for strand S, the instruction files for strand H).
   Decide accept or reject from that alone.
5. Quotas: strand S stops at eight accepted, strand H at four. Across both, at most three
   repositories per primary language (TypeScript and JavaScript count as one), at most one per
   owner, and at most three skill collections (a repository whose root holds no source code
   besides the skills). A repository that qualifies for both strands is counted in the strand
   whose list reached it first. A qualifying repository over a quota is recorded as `passed over`.
6. Pin each accepted repository at the default-branch head read in step 4. Only after all are
   pinned and this file lists every decision: `pnpm bench:label add` for each, then the first scan
   (`pnpm bench:label validate --set fresh7 --scan`). A repository that then fails to clone or scan
   is dropped for that reason and recorded; none is dropped or added because of what the scan
   reports.

## Amendment to step 1 (before any candidate was examined)

Step 1 as written returned 3,507 repositories, 141 of them with hits in three or more skill
directories, and every one of the 141 was already examined for fresh6 (the code search reaches
only the first 1,000 hits of a query, so the same queries return the same population). Strand S
had no candidates. Nothing was read from any repository at that point beyond its name in the
search results. Step 1 is therefore widened by slicing each query by file size, which reaches
past the 1,000-hit cap without choosing by content:

1. (amended) For each of the six paths, run `filename:SKILL.md path:<path> size:<range>` for the
   ranges `300..1500`, `1501..4000`, `4001..8000` and `>8000`, pages 1 to 5. Pool the hits with
   those of the original step 1, and keep the repositories with hits for at least three different
   skill directories.

Steps 2 to 6 are unchanged.

## How the search ran

Run on 2026-12-17, after the rule and the amendment were committed (the first two commits of this PR). The 60
original strand S queries returned 3,507 repositories, 141 with three or more skill directories,
all already examined for fresh6. The 120 size-sliced queries of the amended step 1 brought the
pool to 6,540 repositories, 454 with three or more skill directories, 313 of them not excluded.
The 24 strand H queries returned 2,086 repositories, 2,084 not excluded. Walking strand S in star
order reached eight accepted after 112 repositories; walking strand H (minus repositories strand
S had already reached) reached four accepted after 41.

Metadata (stars, language, licence, size, fork, archived, mirror, last push) came from the
repository search API, several `repo:` qualifiers per query. Trees were read from a blobless
shallow clone of the default-branch head, fetching only the `SKILL.md` and instruction-file blobs.
The walk was a script that applies the rule above; nothing was scanned before the twelve were
fixed and pinned.

**Exclusion gap.** This session could not read the benchmark study's candidate lists
(SeriousGeese/promptci-benchmark is outside its access), so only the repositories named in
issues #556 to #561 were excluded from that group. A maintainer checks the twelve below against
`data/candidates.json` and `data/candidates.v2.json`; any that appear there are dropped and the
walk continues down the same list.

## Candidates

Every repository examined, in the order examined (star order).

### Strand S

| Repository | Language | Stars | Decision | Reason |
|---|---|---|---|---|
| sickn33/agentic-awesome-skills | Python | 51621 | rejected | tree too large (549 MB) |
| pymc-labs/pymc-marketing | Python | 1330 | rejected | tree too large (2778 MB) |
| itsmostafa/aws-agent-skills | Python | 1174 | rejected | surface not met: no AI instruction file; 18 counted skills, 0 bundle a script |
| nevalang/neva | Go | 1090 | rejected | surface not met: 8 counted skills, 0 bundle a script |
| doccker/cc-use-exp | Python | 1059 | rejected | no push in the last 60 days (2026-08-26) |
| SethGammon/Citadel | JavaScript | 943 | rejected | surface not met: 48 counted skills, 0 bundle a script |
| majiayu000/claude-skill-registry | Python | 769 | rejected | tree too large (54312 MB) |
| catlog22/maestro-flow | TypeScript | 581 | rejected | no OSI licence detected (None) |
| vibeeval/vibecosystem | C# | 554 | rejected | too many counted skills (295) |
| WILLOSCAR/research-units-pipeline-skills | Python | 522 | rejected | no push in the last 60 days (2026-10-05) |
| xberg-io/tree-sitter-language-pack | Rust | 500 | rejected | tree too large (2431 MB) |
| aicodedecode/awesome-muse-skills | Python | 478 | rejected | too many counted skills (more than 400 distinct SKILL.md blobs (901)) |
| gambitph/Stackable | JavaScript | 351 | rejected | tree too large (1366 MB) |
| neohaskell/NeoHaskell | Haskell | 350 | rejected | too many counted skills (73) |
| harperreed/dotfiles | Vim Script | 345 | rejected | no OSI licence detected (None) |
| Fu-Jie/openwebui-extensions | Python | 343 | rejected | no push in the last 60 days (2026-10-10) |
| m-xlsea/ruoyi-plus-soybean | Vue | 334 | rejected | no push in the last 60 days (2026-06-16) |
| danielvm-git/bigpowers | Shell | 301 | rejected | too many counted skills (278) |
| discus0434/nook | Python | 289 | rejected | no push in the last 60 days (2026-04-12) |
| membranedev/application-skills | None | 277 | rejected | no push in the last 60 days (2026-04-28) |
| lamm-mit/scienceclaw | Python | 253 | rejected | too many counted skills (340) |
| ProgrammerAnthony/Expert-Coding-Harness | JavaScript | 245 | rejected | no push in the last 60 days (2026-05-11) |
| DAAF-Contribution-Community/daaf | Python | 244 | **accepted** | 60 counted skills, 2 bundle a script |
| xlang-ai/CUA-Gym | Python | 233 | rejected | no push in the last 60 days (2026-08-13) |
| protoconf/protoconf | JavaScript | 201 | rejected | too many counted skills (more than 400 distinct SKILL.md blobs (838)) |
| antonbabenko/deliberation | JavaScript | 196 | rejected | surface not met: 10 counted skills, 0 bundle a script |
| diegosouzapw/awesome-omni-skills | Python | 186 | rejected | tree too large (756 MB) |
| fmflurry/harness-manifesto | Shell | 172 | rejected | too many counted skills (86) |
| romarayt/raytsystem-public-os | Python | 155 | rejected | no push in the last 60 days (2026-10-08) |
| silk-lang/silk | C | 141 | rejected | surface not met: 15 counted skills, 0 bundle a script |
| roedyrustam/vibes-plug | JavaScript | 135 | rejected | too many counted skills (160) |
| xrkseek/XRK-AGT | JavaScript | 135 | rejected | no push in the last 60 days (2026-10-11) |
| ArgentAIOS/argentos-core | TypeScript | 131 | rejected | no OSI licence detected (NOASSERTION) |
| Convex-Dev/convex | Java | 121 | rejected | no OSI licence detected (NOASSERTION) |
| thun-res/vlink | C++ | 115 | rejected | surface not met: 17 counted skills, 0 bundle a script |
| promovaweb/setupvibe | Shell | 111 | rejected | surface not met: 17 counted skills, 0 bundle a script |
| SeJonJ/ChatForYou | Java | 109 | rejected | no OSI licence detected (None) |
| Tresnanda/kybern | TypeScript | 106 | rejected | too many counted skills (62) |
| jjongguet/oh-my-product | TypeScript | 101 | rejected | no push in the last 60 days (2026-04-08) |
| keychat-io/keychat-app | Dart | 100 | rejected | no push in the last 60 days (2026-07-23) |
| petrowsky/agentic-fm | Python | 100 | rejected | no OSI licence detected (NOASSERTION) |
| davidhozic/mujoco-rs | Rust | 96 | rejected | no OSI licence detected (NOASSERTION) |
| seedprod/openclaw-prompts-and-skills | Python | 95 | rejected | no push in the last 60 days (2026-01-31) |
| AGI4Sci/SciForge | TypeScript | 90 | **accepted** | 9 counted skills, 2 bundle a script |
| AsiaOstrich/universal-dev-standards | JavaScript | 87 | rejected | no OSI licence detected (NOASSERTION) |
| linzhe001/Harness-Research | Python | 87 | rejected | no push in the last 60 days (2026-08-09) |
| manhvann/codexkit | Python | 86 | rejected | no push in the last 60 days (2026-08-29) |
| ZaneL1u/cloud-cli-proxy | Go | 78 | rejected | no push in the last 60 days (2026-07-30) |
| questdb/c-questdb-client | Rust | 77 | rejected | surface not met: 9 counted skills, 0 bundle a script |
| sswym/oh-my-agent | CSS | 74 | rejected | no push in the last 60 days (2026-04-13) |
| Dicklesworthstone/agent_flywheel_clawdbot_skills_and_integrations | Shell | 73 | rejected | no push in the last 60 days (2026-09-06) |
| kinncj/Heimdall | Go | 72 | rejected | surface not met: 36 counted skills, 0 bundle a script |
| bybren-llc/story-systems-template | JavaScript | 71 | rejected | surface not met: 48 counted skills, 0 bundle a script |
| motoya0118/pavlok_CLI_agent | Python | 71 | rejected | no push in the last 60 days (2026-04-09) |
| saeed-vayghan/gemini-agent-skills | TypeScript | 70 | rejected | no push in the last 60 days (2026-01-18) |
| node-3d/node-3d | TypeScript | 68 | rejected | no push in the last 60 days (2026-10-15) |
| Kastalien-Research/thoughtbox | TypeScript | 66 | rejected | too many counted skills (89) |
| SoftwareFoundationGroupAtKyotoU/pure-borrow | Haskell | 65 | **accepted** | 7 counted skills, 2 bundle a script |
| delphicleancode/delphi-spec-kit | PowerShell | 62 | rejected | surface not met: 44 counted skills, 0 bundle a script |
| j1ngg/tech-marketing-framework | Astro | 61 | rejected | no push in the last 60 days (2026-04-29) |
| greenpau/go-authcrunch | Go | 60 | rejected | surface not met: 42 counted skills, 0 bundle a script |
| zekiriabd/SDD_Lite | Python | 59 | **accepted** | 27 counted skills, 3 bundle a script |
| Automattic/wordpress-atmosphere | PHP | 57 | rejected | no OSI licence detected (NOASSERTION) |
| cubxxw/blog | JavaScript | 57 | rejected | tree too large (619 MB) |
| dgk-dev/dgk-gpt | JavaScript | 55 | rejected | no push in the last 60 days (2026-03-13) |
| hyecompany/ararat-web | TypeScript | 54 | **accepted** | 12 counted skills, 2 bundle a script |
| Kanevry/session-orchestrator | JavaScript | 54 | rejected | too many counted skills (220) |
| double-coding-lab/Flow2Spec | JavaScript | 52 | **accepted** | 40 counted skills, 1 bundle a script |
| huiali/rust-skills | Shell | 52 | rejected | no push in the last 60 days (2026-02-09) |
| CSlawyer1985/legal-skillhub | Python | 51 | rejected | no OSI licence detected (None) |
| runtime-env/runtime-env | TypeScript | 51 | rejected | surface not met: 17 counted skills, 0 bundle a script |
| villetakanen/asdlc-io | TypeScript | 51 | rejected | surface not met: 16 counted skills, 0 bundle a script |
| Suraj1235/open-dynamic-workflows | JavaScript | 50 | rejected | no push in the last 60 days (2026-07-09) |
| Surething-io/cockpit | TypeScript | 50 | passed over | language quota (TS/JS); 28 counted skills, 1 bundle a script |
| letuhao/lore-weave | Python | 49 | rejected | too many counted skills (74) |
| skeletorflet/opencode-supreme-setup | HTML | 48 | rejected | no push in the last 60 days (2026-05-20) |
| KRISACHAN/ying-practice | HTML | 45 | rejected | no OSI licence detected (None) |
| hanerx/DComicReborn | Dart | 39 | **accepted** | 20 counted skills, 3 bundle a script |
| arbazkhan971/godmode | Shell | 38 | rejected | no push in the last 60 days (2026-08-28) |
| managedcode/Orleans.SignalR | C# | 38 | rejected | surface not met: 14 counted skills, 0 bundle a script |
| ObneyAI/orc | Clojure | 37 | rejected | surface not met: 18 counted skills, 0 bundle a script |
| lightpointventures/claude-code-starter | Shell | 36 | rejected | no push in the last 60 days (2026-04-21) |
| dpla/ingestion3 | Scala | 35 | rejected | surface not met: 19 counted skills, 0 bundle a script |
| wubin1836/ai-hive-agent-skills | Python | 35 | rejected | no push in the last 60 days (2026-10-11) |
| Artesiana/agent2 | Python | 34 | rejected | no push in the last 60 days (2026-05-06) |
| wmasfoe/md-editor | TypeScript | 34 | passed over | language quota (TS/JS); 37 counted skills, 1 bundle a script |
| modxcms-jp/evolution-jp | PHP | 33 | rejected | no OSI licence detected (None) |
| Mr-DooSun/fastapi-agent-blueprint | Python | 32 | rejected | surface not met: 34 counted skills, 0 bundle a script |
| Pupok462/open-geo | Python | 32 | rejected | surface not met: no AI instruction file; 10 counted skills, 0 bundle a script |
| simonepri/ifttt-lint | Rust | 32 | rejected | surface not met: 11 counted skills, 0 bundle a script |
| managedcode/Orleans.RateLimiting | C# | 31 | rejected | surface not met: 35 counted skills, 0 bundle a script |
| TheOnlyFusionCube/potetos-for-everyone | JavaScript | 30 | passed over | language quota (TS/JS); 59 counted skills, 1 bundle a script |
| jiazhenz026/SciStudio | Python | 29 | rejected | surface not met: 17 counted skills, 0 bundle a script |
| nicolaiprodromov/puree | Python | 29 | rejected | no push in the last 60 days (2026-09-15) |
| nilecui/SkillsBase | Python | 29 | rejected | no push in the last 60 days (2025-12-27) |
| 5throck/ai-workspace-standards | TypeScript | 28 | rejected | too many counted skills (258) |
| Bader-Idris/nuxt4-fullstack-portfolio | JavaScript | 28 | rejected | surface not met: 31 counted skills, 0 bundle a script |
| charlieviettq/awesome-agent-skill | Python | 28 | rejected | no push in the last 60 days (2026-07-20) |
| delphicleancode/lazarus-spec-kit | None | 27 | rejected | no push in the last 60 days (2026-04-05) |
| re-cinq/wave | Go | 27 | rejected | surface not met: 19 counted skills, 0 bundle a script |
| DavidLiuXh/jarvis-personal-ai | TypeScript | 26 | rejected | surface not met: no AI instruction file; 8 counted skills, 1 bundle a script |
| crewrig/crewrig | TypeScript | 25 | passed over | language quota (TS/JS); 50 counted skills, 42 bundle a script |
| MohamedAbdallah-14/prompt-to-asset | TypeScript | 25 | rejected | surface not met: 13 counted skills, 0 bundle a script |
| Railly/agent-brain | TypeScript | 24 | rejected | no push in the last 60 days (2026-07-23) |
| riza/macOS-TBM | Python | 24 | rejected | no push in the last 60 days (2026-10-04) |
| brifl/coding-agent-orchestration | Python | 22 | rejected | no push in the last 60 days (2026-10-14) |
| existall/SimpleSettings | C# | 22 | rejected | no push in the last 60 days (2026-07-20) |
| leandronsp/curupira | Elixir | 22 | rejected | no push in the last 60 days (2026-03-21) |
| Nathandela/compound-agent | Go | 21 | rejected | no push in the last 60 days (2026-09-25) |
| DangQuangSE/team-development-skills | Python | 20 | rejected | no OSI licence detected (None) |
| juspay/vira | Haskell | 20 | rejected | no push in the last 60 days (2026-05-14) |
| DevNullLtd/Yuzu | C++ | 19 | **accepted** | 28 counted skills, 2 bundle a script |

### Strand H

| Repository | Language | Stars | Decision | Reason |
|---|---|---|---|---|
| code-yeongyu/oh-my-openagent | TypeScript | 71551 | rejected | no OSI licence detected (NOASSERTION) |
| microsoft/windows-rs | Rust | 13055 | rejected | tree too large (1508 MB) |
| fontsource/fontsource | TypeScript | 6331 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| openkruise/kruise | Go | 5402 | rejected | no OSI licence detected (NOASSERTION) |
| domoticz/domoticz | C++ | 3858 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| VerifyTests/Verify | C# | 3477 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| loggerhead/json4u | TypeScript | 3217 | rejected | no push in the last 60 days (2026-07-28) |
| SeriaWei/ZKEACMS | C# | 2841 | **accepted** | header in AGENTS.md |
| jfernandez/bpftop | C | 2717 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| frenck/spook | Python | 2298 | rejected | tree too large (840 MB) |
| renatoasse/opensquad | JavaScript | 2213 | rejected | no push in the last 60 days (2026-04-10) |
| mvanhorn/printing-press-library | Go | 2200 | rejected | tree too large (534 MB) |
| google/xls | C++ | 2011 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| rust-boom/rust-boom | JavaScript | 1745 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| kodustech/kodus-ai | TypeScript | 1733 | rejected | no OSI licence detected (NOASSERTION) |
| nohajc/anylinuxfs | Rust | 1733 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| mlrun/mlrun | Python | 1710 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| collinbarrett/FilterLists | C# | 1683 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| nianzhibai/91 | Go | 1658 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| AllenDowney/ThinkStats | Jupyter Notebook | 1386 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| bugzmanov/bookokrat | Rust | 1344 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| sipyourdrink-ltd/bernstein | Python | 1222 | **accepted** | header in .cursor/rules/architecture.mdc, .cursor/rules/build-test.mdc, .cursor/rules/directory-context.mdc (+9) |
| benbalter/wordpress-static-site-exporter | PHP | 1081 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| microsoft/BuildXL | C# | 1032 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| ferriskey/ferriskey | Rust | 927 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| HelpCode-ai/anythingmcp | TypeScript | 882 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| davidhariri/life-system | Shell | 843 | rejected | no push in the last 60 days (2026-02-18) |
| fangyidong/json-simple | Java | 761 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| pazz/alot | Python | 748 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| awslabs/automated-security-helper | Python | 726 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| agupta07505/SmartIsland | Kotlin | 703 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| ViewComfy/ViewComfy | TypeScript | 678 | rejected | no push in the last 60 days (2026-03-19) |
| sofastack/sofa-registry | Java | 662 | **accepted** | header in AGENTS.md |
| bhauman/figwheel-main | Clojure | 655 | rejected | no push in the last 60 days (2026-06-21) |
| tizuio/TizuMark-Markdown-Editor | JavaScript | 572 | passed over | language quota (TS/JS); header in CLAUDE.md |
| voku/Arrayy | PHP | 489 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| riffado/riffado | TypeScript | 476 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| Minituff/nautical-backup | Python | 460 | rejected | surface not met: no counted instruction file with the phrase in its first 500 bytes |
| neosun100/DeepSeek-OCR-WebUI | TypeScript | 456 | passed over | language quota (TS/JS); header in frontend/CLAUDE.md, frontend/GEMINI.md |
| mosa/MOSA-Project | C# | 443 | rejected | no OSI licence detected (NOASSERTION) |
| awolverp/cachebox | Rust | 441 | **accepted** | header in AGENTS.md |

## Accepted repositories

| Corpus name | Strand | Repository | Language | Licence | Size | Surface | Commit |
|---|---|---|---|---|---|---|---|
| daaf | S | DAAF-Contribution-Community/daaf | Python | LGPL-3.0 | 58 MB | 60 counted skills, 2 bundle a script | `99ac264e8934` |
| sciforge | S | AGI4Sci/SciForge | TypeScript | Apache-2.0 | 371 MB | 9 counted skills, 2 bundle a script | `2418cd391836` |
| pure-borrow | S | SoftwareFoundationGroupAtKyotoU/pure-borrow | Haskell | BSD-3-Clause | 2 MB | 7 counted skills, 2 bundle a script | `dd92766d2e81` |
| sdd-lite | S | zekiriabd/SDD_Lite | Python | Apache-2.0 | 5 MB | 27 counted skills, 3 bundle a script | `03b775f4aecd` |
| ararat-web | S | hyecompany/ararat-web | TypeScript | Apache-2.0 | 74 MB | 12 counted skills, 2 bundle a script | `518678bd71cc` |
| flow2spec | S | double-coding-lab/Flow2Spec | JavaScript | MIT | 398 MB | 40 counted skills, 1 bundle a script | `a53c91d21ed3` |
| dcomicreborn | S | hanerx/DComicReborn | Dart | GPL-3.0 | 8 MB | 20 counted skills, 3 bundle a script | `0f4501f3ee8e` |
| yuzu | S | DevNullLtd/Yuzu | C++ | AGPL-3.0 | 262 MB | 28 counted skills, 2 bundle a script | `5725059c3c92` |
| zkeacms | H | SeriaWei/ZKEACMS | C# | GPL-3.0 | 50 MB | header in AGENTS.md | `fdccabc82c1b` |
| bernstein | H | sipyourdrink-ltd/bernstein | Python | Apache-2.0 | 163 MB | header in .cursor/rules/architecture.mdc, .cursor/rules/build-test.mdc, .cursor/rules/directory-context.mdc (+9) | `898d01753002` |
| sofa-registry | H | sofastack/sofa-registry | Java | Apache-2.0 | 10 MB | header in AGENTS.md | `7f694713c866` |
| cachebox | H | awolverp/cachebox | Rust | MIT | 5 MB | header in AGENTS.md | `e1ac345681df` |

## Dropped after labelling

- **sdd-lite** (zekiriabd/SDD_Lite): on 2026-12-17, the day after it was pinned and labelled, the
  repository was no longer reachable (deleted or made private), so its pinned commit can't be
  cloned and the benchmark can't run it. It was dropped for that reason alone, and no repository
  replaces it. fresh7 keeps 11 repositories, with 288 labelled findings as of core 0.5.6.
