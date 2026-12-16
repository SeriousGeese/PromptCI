# fresh6 selection

fresh6 is a **holdout** set. It replaces fresh4 as the set nobody has tuned on, and it is weighted
towards Agent Skills: the skill checks (`skill-supply-chain-*`, `ai-config-skill-*`) have few or no
examples on the train sets, so their precision was only measurable on fresh4. Its repositories were
chosen by which surfaces they contain, never by PromptCI's output on them: the rule and the
candidate search below were written down (and committed) before any candidate was searched for or
scanned, and every candidate was accepted or rejected before its first scan.

## Rule

A repository qualifies if, at the pinned commit, it has an **AI instruction file**, at least
**three counted skills**, and at least **one counted skill that bundles a script**.

- **AI instruction file:** a committed `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`,
  `.github/copilot-instructions.md`, `.cursorrules` or a file under `.cursor/rules/`, anywhere in
  the tree outside an uncounted path (below).
- **Skill:** a committed file named `SKILL.md` (exact case) one directory below a directory named
  `skills` (`<...>/skills/<name>/SKILL.md`). The skill's directory is the directory it sits in.
- **Counted:** the `SKILL.md` is a regular file (git mode `100644` or `100755`, not a symlink),
  its blob is at least 300 bytes, and its blob SHA differs from that of every other counted skill
  (byte-identical copies count once). Skills under a path segment named `node_modules`, `vendor`,
  `third_party`, `third-party`, `fixtures`, `__fixtures__`, `testdata`, `test-fixtures`, `tests`,
  `test` or `examples` are not counted.
- **Bundles a script:** the skill's directory (at any depth) holds a regular file with one of the
  extensions `.sh`, `.bash`, `.py`, `.js`, `.mjs`, `.cjs`, `.ts`, `.rb`, `.ps1` or `.go`.

Exclusions, applied before checking the surface:

- Every repository already in a precision set (`corpus/*/`: audit, heldout, fresh, fresh2, fresh3,
  fresh4, fresh5).
- The repositories named in issues #556 to #561, and every repository in the benchmark study's
  candidate lists (`data/candidates.json` and `data/candidates.v2.json` in
  SeriousGeese/promptci-benchmark): they have recorded PromptCI findings.
- Forks, mirrors and archived repositories, and repositories with no default-branch push in the
  last 60 days.
- Repositories without an OSI licence as GitHub reports it (`NOASSERTION` or none counts as none).
- Trees that are too much for a labeller to read: GitHub `size` over 500 MB, or more than 60
  counted skills.

## Candidate search

Written before the search was run.

1. Run the code search API (`gh api -X GET search/code -f q='filename:SKILL.md path:<path>'
   -f per_page=100`, pages 1 to 3) for each of the paths `.claude/skills`, `.agents/skills`,
   `.codex/skills`, `.gemini/skills`, `.cursor/skills` and `skills`. Each hit is a (repository,
   path) pair. The queries name only a file name and a directory.
2. Keep the repositories with hits for at least three different skill directories (the only way a
   search hit can suggest three skills), drop the excluded ones, and order the rest by star count,
   highest first.
3. Walk that list in order. For each repository read its GitHub metadata and its default-branch
   tree (`gh api repos/<o>/<r>/git/trees/<sha>?recursive=1`: paths, modes, blob sizes and blob
   SHAs). Decide accept or reject from that alone.
4. For variety, accept at most three repositories per primary language (TypeScript and JavaScript
   count as one), at most one per owner, and at most three whose root holds no source code besides
   the skills (a repository that is a skill collection). A qualifying repository over a quota is
   recorded as `passed over`.
5. Stop at twelve accepted. If the list ends with fewer than eight, widen step 1 with pages 4 to
   10 of the same queries and continue.
6. Pin each accepted repository at the default-branch head read in step 3. Only after all are
   pinned and this file lists every decision: `pnpm bench:label add` for each, then the first
   scan (`pnpm bench:label validate --set fresh6 --scan`). A repository that then fails to clone
   or scan is dropped for that reason and recorded; none is dropped or added because of what the
   scan reports.

## How the search ran

Run on 2026-12-16, after the rule and the search above were committed (4288345). The 18 queries of
step 1 returned 1,123 repositories with a `skills/<name>/SKILL.md` hit; 51 had hits in three or
more skill directories, and none of them was on the exclusion list. Walking those 51 in star order
accepted six, fewer than eight, so step 5 widened the queries to pages 4 to 10 (60 queries in all):
3,141 repositories, 141 with three or more skill directories, 90 of them new and none excluded.
Those 90 were walked in star order with the quotas carried over, and the list ended at ten
accepted. One of the ten, marcosdh1987/ai-agentic-harness-lab, was then rejected as a mirror of the
earlier xmartlabs/sdlc-ml-python-harness-lab (same author, 151 of its `SKILL.md` blobs identical),
which leaves nine. The code search reaches only the first 1,000 hits of each query, and its order
favours recently indexed files, so most candidates are small and recent; that is the population
these queries reach, not a choice.

Trees were read from a blobless shallow clone of the default-branch head (`git clone --depth 1
--filter=blob:none`), with only the `SKILL.md` blobs fetched for their sizes: this session's
GitHub API access covers search, not other repositories' trees. Metadata (stars, language,
licence, size, fork, archived, last push) came from the repository search API. Nothing was
scanned before the nine were fixed and pinned.

## Candidates

Every repository examined, in the order examined (star order).

### Pages 1 to 3

| Repository | Language | Stars | Decision | Reason |
|---|---|---|---|---|
| BiFangKNT/mtga | Python | 1147 | rejected | no push in the last 60 days (2026-06-18) |
| srid/emanote | Haskell | 968 | rejected | no push in the last 60 days (2026-07-26) |
| educlopez/ui-craft | JavaScript | 525 | rejected | surface not met: 62 counted skills, 0 bundle a script (not counted: 184 byte-identical) |
| bybren-llc/safe-agentic-workflow | Shell | 431 | rejected | surface not met: 59 counted skills, 0 bundle a script (not counted: 2 under an uncounted path) |
| Asymmetric-al/core | TypeScript | 355 | rejected | too many counted skills (281) |
| xberg-io/liter-llm | Rust | 273 | rejected | tree too large (1712 MB) |
| serithemage/serverless-openclaw | TypeScript | 198 | rejected | no push in the last 60 days (2026-03-29) |
| Nucleify/Nucleify | TypeScript | 172 | rejected | no AI instruction file; 18 counted skills, 0 bundle a script |
| watt-mind/coach | TypeScript | 115 | **accepted** | 6 counted skills, 3 bundle a script |
| aladicf/better-web-ui | JavaScript | 75 | rejected | no OSI licence detected (NOASSERTION) |
| plurigrid/asi | HTML | 74 | rejected | too many counted skills (2954) |
| StudyDrift/lextures | Go | 62 | rejected | surface not met: 13 counted skills, 0 bundle a script (not counted: 9 byte-identical) |
| tody-agent/codymaster | Python | 58 | rejected | no push in the last 60 days (2026-08-25) |
| bkywksj/ruoyi-plus-uniapp-docs | JavaScript | 56 | rejected | no OSI licence detected (None) |
| TreeX-X/WorkFlowX | HTML | 55 | **accepted** | 9 counted skills, 1 bundle a script (not counted: 8 byte-identical) |
| Tenon-Net/TenonAdmin | C# | 51 | **accepted** | 42 counted skills, 1 bundle a script (not counted: 8 under 300 bytes, 8 byte-identical) |
| manusco/resonance | Python | 40 | rejected | surface not met: 37 counted skills, 0 bundle a script (not counted: 2 under an uncounted path, 37 byte-identical) |
| markmhendrickson/neotoma | HTML | 39 | rejected | surface not met: 98 counted skills, 0 bundle a script |
| olafkfreund/nixos_config | Nix | 32 | rejected | surface not met: 17 counted skills, 0 bundle a script |
| giang6283623/minimal-vibe-coding-kit | JavaScript | 28 | rejected | no push in the last 60 days (2026-10-14) |
| matteocervelli/llms | Python | 25 | rejected | no push in the last 60 days (2026-05-21) |
| rioX432/CivitDeck | Kotlin | 24 | rejected | surface not met: 39 counted skills, 0 bundle a script |
| s-hiraoku/vscode-sidebar-terminal | TypeScript | 22 | **accepted** | 38 counted skills, 7 bundle a script (not counted: 1 byte-identical) |
| yaralahruthik/find-me-a-job | JavaScript | 20 | rejected | no push in the last 60 days (2026-07-13) |
| s-gryt/memory-mason | JavaScript | 17 | rejected | no push in the last 60 days (2026-07-11) |
| nzrsky/zig-skills | Shell | 16 | rejected | no push in the last 60 days (2026-08-08) |
| wangqiqi/cursor-ai-rules | Shell | 16 | rejected | no push in the last 60 days (2026-06-01) |
| eliranwong/biblemate-agentic-workspace | Python | 15 | rejected | no OSI licence detected (None) |
| aspiers/ai-config | Python | 14 | rejected | too many counted skills (67) |
| ahmadulhoq/agentskel | Shell | 13 | rejected | surface not met: 80 counted skills, 0 bundle a script (not counted: 44 under 300 bytes, 19 byte-identical) |
| AbdullahMalik17/Digital-FTE | Python | 12 | **accepted** | 60 counted skills, 56 bundle a script (not counted: 46 byte-identical) |
| dfirtnt/Huntable-CTI-Studio | Python | 12 | rejected | surface not met: 25 counted skills, 0 bundle a script (not counted: 11 byte-identical) |
| queen-of-code/alexa-recipe-app | C# | 11 | rejected | no OSI licence detected (None) |
| upura/everyday-kaggle-news | Python | 9 | rejected | surface not met: 4 counted skills, 0 bundle a script |
| v1truv1us/ai-eng-system | TypeScript | 8 | rejected | surface not met: 165 counted skills, 0 bundle a script (not counted: 145 byte-identical) |
| hippocampus-dev/hippocampus | Go | 7 | **accepted** | 49 counted skills, 2 bundle a script (not counted: 10 byte-identical, 1 under 300 bytes) |
| aladicf/better-react-web-ui | JavaScript | 6 | rejected | no push in the last 60 days (2026-09-07) |
| rioX432/live-translate | TypeScript | 3 | rejected | surface not met: 37 counted skills, 0 bundle a script |
| FISCFED9/CLI | Python | 2 | rejected | no push in the last 60 days (2026-05-19) |
| rudironsoni/Synaxis | C# | 2 | rejected | no push in the last 60 days (2026-03-17) |
| xiamulo/ai-proxy | Python | 1 | rejected | no push in the last 60 days (2026-04-15) |
| romeytheAI/Ga-mg | TypeScript | 1 | rejected | no push in the last 60 days (2026-06-07) |
| iamShimanto/devpeak | Python | 1 | rejected | surface not met: 948 counted skills, 0 bundle a script (not counted: 4740 byte-identical) |
| DTC245180141/nhom8-promax | Python | 1 | rejected | no OSI licence detected (None) |
| manusco/x-scraper | JavaScript | 0 | rejected | no push in the last 60 days (2026-08-25) |
| manusco/wolfgang | TypeScript | 0 | rejected | no OSI licence detected (None) |
| Gustavosareto/gerenciador-de-quadras | JavaScript | 0 | rejected | no push in the last 60 days (2026-04-06) |
| skbsasikumar-rgb/n8n-rayn-workflows | JavaScript | 0 | rejected | no push in the last 60 days (2026-06-05) |
| Userrnaame/absensi-sekolah | Python | 0 | rejected | no OSI licence detected (None) |
| 5throck/co-newbiz | TypeScript | 0 | rejected | too many counted skills (109) |
| Dknight203/AesopIDE | TypeScript | 0 | rejected | no push in the last 60 days (2026-06-16) |

### Pages 4 to 10

| Repository | Language | Stars | Decision | Reason |
|---|---|---|---|---|
| NVIDIA/simready-foundation | Python | 216 | rejected | too many counted skills (77) |
| henryalouf/ruflow | TypeScript | 209 | rejected | too many counted skills (1835) |
| huytran1120/vie-agentic-skills | Python | 111 | rejected | tree too large (776 MB) |
| agentskillexchange/skills | Python | 69 | rejected | no AI instruction file; 3395 counted skills, 7 bundle a script |
| lionelsimai/claude-skills-collection | Python | 46 | rejected | no AI instruction file; 10572 counted skills, 0 bundle a script (not counted: 26 under 300 bytes) |
| managedcode/PrompterOne | C# | 45 | rejected | no push in the last 60 days (2026-05-09) |
| ArogyaReddy/alirezarezvani-claude-skills | Python | 43 | rejected | no push in the last 60 days (2026-03-17) |
| Traves-Theberge/Orchestra | Go | 25 | **accepted** | 12 counted skills, 1 bundle a script |
| ranbot-ai/awesome-skills | TypeScript | 15 | rejected | no OSI licence detected (None) |
| Horonomos-laps/Yana-AI | Python | 13 | rejected | tree too large (591 MB) |
| PancrePal-xiaoyibao/VitaForge | Python | 6 | rejected | no OSI licence detected (NOASSERTION) |
| stellar-zk/stellar-zk | Rust | 5 | rejected | surface not met: 46 counted skills, 0 bundle a script (not counted: 2 under 300 bytes, 46 byte-identical) |
| justin06lee/justin06lee.dev | Python | 5 | rejected | no push in the last 60 days (2026-09-06) |
| mrc4tt/CS2_VibeSignatures | Python | 4 | rejected | too many counted skills (1445) |
| zhangzhang-111-i/claude-skills111 | Python | 4 | rejected | no push in the last 60 days (2026-03-13) |
| otavioserra/conn2flow-ai-workspace | Python | 4 | rejected | surface not met: 120 counted skills, 0 bundle a script (not counted: 763 byte-identical) |
| Winbda/claude-skills-collection | None | 4 | rejected | no push in the last 60 days (2026-04-05) |
| afaizalam2003/Master-claude-skill | Python | 3 | rejected | no push in the last 60 days (2026-03-31) |
| claudiodearaujo/therapist-platform | Python | 3 | rejected | no OSI licence detected (None) |
| WindSeries83/ai-game-studio | Shell | 3 | rejected | no push in the last 60 days (2026-08-23) |
| lgzarturo/springboot-course | Kotlin | 3 | rejected | no OSI licence detected (NOASSERTION) |
| Liouinz/whatsapp-bot | Python | 2 | rejected | no push in the last 60 days (2026-07-25) |
| Ryukijano/agent-skills | Python | 2 | rejected | no OSI licence detected (None) |
| ma1orek/replay | TypeScript | 2 | rejected | no push in the last 60 days (2026-03-03) |
| kruxshnx/claude-skills-devin | Python | 2 | rejected | no push in the last 60 days (2026-06-03) |
| xmartlabs/sdlc-ml-python-harness-lab | Python | 2 | **accepted** | 27 counted skills, 2 bundle a script (not counted: 108 symlinks) |
| williamcorrea23/sap-router-skill | Python | 2 | rejected | no push in the last 60 days (2026-10-03) |
| SREDNOFF/srednoff-codex-pack | Python | 2 | rejected | too many counted skills (416) |
| pratyushdeosingh/mdp | Python | 1 | rejected | no push in the last 60 days (2026-04-05) |
| LoopyLuci/Skills | Python | 1 | rejected | no OSI licence detected (None) |
| Horonomos-laps/yana-wheelbot | Python | 1 | rejected | too many counted skills (2208) |
| Pancakeshake/Zombera | C# | 1 | rejected | no OSI licence detected (None) |
| sumitaich1998/slavex | JavaScript | 1 | rejected | no push in the last 60 days (2026-06-11) |
| grantl1274/ECC_ | JavaScript | 1 | rejected | too many counted skills (875) |
| Kyurotto/pulse_studio | Dart | 1 | rejected | no OSI licence detected (None) |
| LumenHelixLab/187WEB | TypeScript | 1 | rejected | no push in the last 60 days (2026-08-09) |
| JusHoya/stellaris | Python | 1 | rejected | no push in the last 60 days (2026-02-11) |
| yonidavidson/quarry | TypeScript | 1 | rejected | no push in the last 60 days (2026-08-09) |
| aarondevl/DungeonPuzzle | C# | 1 | rejected | no push in the last 60 days (2026-10-05) |
| CEdi-byte/claude-skills | TypeScript | 0 | rejected | no OSI licence detected (None) |
| phorde/phorde-markflow | JavaScript | 0 | rejected | surface not met: 80 counted skills, 0 bundle a script |
| pelchers/MockTrialGame | JavaScript | 0 | rejected | no OSI licence detected (None) |
| Marco7507/gsd-recipes | JavaScript | 0 | rejected | no OSI licence detected (None) |
| ichigo137/J-A-R-V-I-S | Python | 0 | rejected | no push in the last 60 days (2026-10-11) |
| Ronak1167/aura-vega-tv | Python | 0 | rejected | too many counted skills (2532) |
| JiayiV/question_mixing | None | 0 | rejected | no push in the last 60 days (2026-08-25) |
| meghal86/stacksignal | Python | 0 | rejected | no push in the last 60 days (2026-05-17) |
| jackychenlu/skill-demo | Python | 0 | rejected | no OSI licence detected (None) |
| DineshKumarV-Pro/DevForge | JavaScript | 0 | rejected | no OSI licence detected (None) |
| KingKaonix/minis-skills | TypeScript | 0 | rejected | no OSI licence detected (None) |
| fabioeducacross/DesignSystem-Vuexy | Python | 0 | rejected | no push in the last 60 days (2026-03-03) |
| Jeeva0104/connector-service-mini | Python | 0 | rejected | no push in the last 60 days (2026-05-04) |
| thai06052003/Tool-Kit-for-AI-Agent | Python | 0 | rejected | no OSI licence detected (None) |
| naubergois/naubervsyas | Python | 0 | rejected | no push in the last 60 days (2026-09-30) |
| huikit0806/game | Python | 0 | rejected | no OSI licence detected (None) |
| oimiragieo/gotcontext-frontend-developer | HTML | 0 | rejected | no push in the last 60 days (2026-08-14) |
| msm47/Gitskil | Python | 0 | rejected | no push in the last 60 days (2026-06-22) |
| aneeba-pixel/claude-skills | Python | 0 | rejected | no push in the last 60 days (2026-07-14) |
| Mabbit143/Claude-SKills | Python | 0 | rejected | no push in the last 60 days (2026-09-21) |
| davidianstyle/openbrain-gemini-starter | Shell | 0 | rejected | no push in the last 60 days (2026-07-16) |
| marcosdh1987/ai-agentic-harness-lab | Python | 0 | rejected | mirror of xmartlabs/sdlc-ml-python-harness-lab (same author, 151 of its SKILL.md blobs identical); 27 counted skills, 2 bundle a script (not counted: 108 symlinks) |
| ciciliaETH/claude-skills | Python | 0 | rejected | no push in the last 60 days (2026-05-16) |
| motivatedc-creator/Saafy | Python | 0 | rejected | no push in the last 60 days (2026-07-03) |
| UMMAN2005/agents-template | Python | 0 | rejected | no push in the last 60 days (2026-05-02) |
| kohebth/agent-skill-sets | Python | 0 | rejected | no push in the last 60 days (2026-04-11) |
| vigneshsinna/Dhanvanthiri | Python | 0 | rejected | no push in the last 60 days (2026-03-08) |
| otavioserra/website-conn2flow | HTML | 0 | rejected | no OSI licence detected (None) |
| llmh333/employee_management_spring | Java | 0 | rejected | no push in the last 60 days (2026-05-12) |
| lgzarturo/frontend-fundamentals-lab | JavaScript | 0 | rejected | no OSI licence detected (NOASSERTION) |
| flybirdxx/RunningHub | Python | 0 | rejected | no push in the last 60 days (2026-07-08) |
| lgzarturo/lgzarturo_cv | Astro | 0 | rejected | no OSI licence detected (None) |
| CoralShades/CurryDash-Central-Hub | Python | 0 | rejected | no push in the last 60 days (2026-04-21) |
| chuong1210/setup_cogaincore | Python | 0 | rejected | no push in the last 60 days (2026-10-16) |
| antunesengsofter/projetos-ia | Python | 0 | rejected | no push in the last 60 days (2026-07-09) |
| ngotrapublic/fgw-event-flow | JavaScript | 0 | rejected | no OSI licence detected (None) |
| NeelakshSaxena/Drishti | Python | 0 | rejected | no push in the last 60 days (2026-09-20) |
| Aarav90-cpu/aWorld | TypeScript | 0 | **accepted** | 37 counted skills, 4 bundle a script |
| Zohaib-Saleem/Project-GamingEngine-Anime-School | C# | 0 | rejected | no OSI licence detected (None) |
| dinhanhtu/em-pi | TypeScript | 0 | rejected | no OSI licence detected (NOASSERTION) |
| Yash000/9tattvas | Python | 0 | rejected | no push in the last 60 days (2026-06-14) |
| buraksariguzel081/bsschool | C# | 0 | rejected | no push in the last 60 days (2026-08-05) |
| kuo1234/garbage_game | C# | 0 | rejected | no push in the last 60 days (2026-04-21) |
| viviilmioamore/dead-quiet | C# | 0 | rejected | no OSI licence detected (None) |
| RakameNouya/MR-Bab_10_and_Kel_3 | C# | 0 | rejected | no push in the last 60 days (2026-06-23) |
| manoranjan30/SETU | TypeScript | 0 | rejected | no OSI licence detected (None) |
| JiaXingou/bian | Python | 0 | rejected | no push in the last 60 days (2026-09-21) |
| lgzarturo/codeconductor | TypeScript | 0 | rejected | too many counted skills (189) |
| InvDog567/NSCwordwolf | C# | 0 | rejected | no OSI licence detected (None) |
| Venkat-Padimi/MRPCBuild | C# | 0 | rejected | no push in the last 60 days (2026-09-23) |
| PhamTheAn123/Demon-King-VS-Rambo-Frog-Hand_tracking- | C# | 0 | rejected | no push in the last 60 days (2026-07-23) |

## Accepted repositories

| Corpus name | Repository | Language | Licence | Size | Counted skills / bundle a script | Skill directories |
|---|---|---|---|---|---|---|
| coach | watt-mind/coach | TypeScript | Apache-2.0 | 43 MB | 6 / 3 | `.claude/skills`, `.gemini/skills` |
| workflowx | TreeX-X/WorkFlowX | HTML | MIT | 82 MB | 9 / 1 (not counted: 8 byte-identical) | `.claude/skills` |
| tenonadmin | Tenon-Net/TenonAdmin | C# | Apache-2.0 | 25 MB | 42 / 1 (not counted: 8 under 300 bytes, 8 byte-identical) | `.agents/skills`, `.claude/skills`, `.codex/skills` |
| vscode-sidebar-terminal | s-hiraoku/vscode-sidebar-terminal | TypeScript | MIT | 74 MB | 38 / 7 (not counted: 1 byte-identical) | `.agents/skills`, `.claude/skills`, `.codex/skills`, `.gemini/skills` |
| digital-fte | AbdullahMalik17/Digital-FTE | Python | MIT | 232 MB | 60 / 56 (not counted: 46 byte-identical) | `.claude/skills` |
| hippocampus | hippocampus-dev/hippocampus | Go | GPL-2.0 | 35 MB | 49 / 2 (not counted: 10 byte-identical, 1 under 300 bytes) | `.agents/skills`, `.claude/skills`, `files/home/kai/.agents/skills`, `files/home/kai/.config/claudex/config/skills`, `files/home/kai/.config/opencode/skills` |
| orchestra | Traves-Theberge/Orchestra | Go | Apache-2.0 | 363 MB | 12 / 1 | `.codex/skills` |
| sdlc-ml-harness | xmartlabs/sdlc-ml-python-harness-lab | Python | Apache-2.0 | 16 MB | 27 / 2 (not counted: 108 symlinks) | `.agents/skills` |
| aworld | Aarav90-cpu/aWorld | TypeScript | MIT | 4 MB | 37 / 4 | `.gemini/skills` |

By language: TypeScript 3, Python 2, Go 2, C# 1, HTML 1. Nine owners; none is a skill collection
(each has source outside its skills). The commit each one is pinned at is in
`corpus/fresh6/<name>.json`: the default-branch head when it was examined. Some skill directories
(`.codex/skills`, `.gemini/skills`, a dotfiles tree under `files/home/`) are ones the scanner may
not read; the rule counts every `skills/<name>/SKILL.md`, so they stay.

## First scan

Run after the nine were pinned and committed (4f2e52f): `pnpm bench:label validate --set fresh6
--scan`, with this checkout's build (@promptci/core 0.5.5 plus `main` at a0becc2). All nine cloned
and scanned. It reports 526 findings, none labelled yet. Counts only; no finding was judged, and no
repository was dropped or added afterwards. hippocampus alone has 223 (42%), so the per-repo
average beside the pooled figure matters for this set.

| Check | aworld | coach | digital-fte | hippocampus | orchestra | sdlc-ml-harness | tenonadmin | vscode-sidebar-terminal | workflowx | Total |
|---|---|---|---|---|---|---|---|---|---|---|
| `agent-permissions-codex-no-approval-no-sandbox` |  |  |  |  |  |  |  |  | 1 | 1 |
| `agent-practice` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 9 |
| `ai-config-hook-unquoted-project-dir` |  |  |  | 5 |  |  |  |  |  | 5 |
| `ai-config-mcp-unpinned-launch` |  | 2 |  |  |  | 2 |  | 1 |  | 5 |
| `ai-config-skill-large-body` | 12 |  | 4 |  | 1 | 2 | 2 | 7 | 2 | 30 |
| `ai-config-skill-name-dir-mismatch` |  |  |  |  |  |  | 4 |  |  | 4 |
| `ai-config-skill-overlap` |  |  | 46 | 10 |  | 27 | 13 | 1 | 8 | 105 |
| `auto-gen-header` |  |  |  | 28 |  |  |  |  |  | 28 |
| `buried-critical` |  |  | 5 | 2 |  | 1 | 1 | 1 |  | 10 |
| `canonical-ambiguous-authority` |  |  |  |  |  |  |  | 1 |  | 1 |
| `ci-align` |  |  | 1 |  |  |  |  | 1 |  | 2 |
| `cmd-validity` |  |  | 1 | 12 | 1 |  |  | 6 |  | 20 |
| `conflict` |  | 3 |  |  |  |  |  |  |  | 3 |
| `context-bloat-file` |  | 3 | 8 | 20 | 1 | 4 | 2 | 15 |  | 53 |
| `context-bloat-total` |  |  |  | 1 |  |  |  | 1 |  | 2 |
| `destructive-command` |  |  |  | 4 |  |  |  |  |  | 4 |
| `duplicate` |  | 5 | 2 | 38 |  | 5 |  | 18 | 1 | 69 |
| `go-missing-testing-commands` |  |  |  | 1 |  |  |  |  |  | 1 |
| `loader-claude-agents-md-not-read` |  |  |  |  | 2 | 1 |  |  | 1 | 4 |
| `loader-junie-guidelines-not-read` |  |  |  | 1 |  |  |  |  |  | 1 |
| `manifest-js-tooling-mismatch` |  |  |  |  |  |  |  | 1 |  | 1 |
| `manifest-missing-script` |  |  |  | 7 |  |  |  |  |  | 7 |
| `missing-context` | 2 | 1 |  |  |  |  |  |  | 2 | 5 |
| `negative-overload` |  | 1 |  |  |  |  |  |  |  | 1 |
| `nextjs-missing-app-router-guidance` | 1 |  |  |  |  |  |  |  |  | 1 |
| `per-file-behavior` |  | 1 |  | 71 |  | 1 |  |  |  | 73 |
| `per-file-behavioral-gap` |  | 1 |  | 1 | 1 | 4 |  | 1 |  | 8 |
| `prompt-cache-local-paths` |  |  |  | 17 |  |  |  |  |  | 17 |
| `rust-missing-verification-commands` |  |  |  | 1 |  |  |  |  |  | 1 |
| `security-pack` | 1 | 1 | 1 | 1 | 1 | 1 |  |  |  | 6 |
| `skill-supply-chain-missing-script` |  |  | 4 |  |  | 2 | 2 | 2 |  | 10 |
| `skill-supply-chain-permission-bypass` |  |  |  |  |  |  | 1 | 8 |  | 9 |
| `skill-supply-chain-remote-exec` |  |  | 2 |  |  |  |  |  |  | 2 |
| `skill-supply-chain-unpinned-remote-dep` | 2 | 1 | 16 |  |  |  | 1 |  |  | 20 |
| `stale` |  |  |  | 1 |  |  |  | 1 |  | 2 |
| `typescript-missing-typecheck-guidance` |  |  |  |  |  |  |  | 1 |  | 1 |
| `vague` |  |  | 1 | 1 |  |  |  | 2 |  | 4 |
| `within-section-dup` |  | 1 |  |  |  |  |  |  |  | 1 |
| **All** | 19 | 21 | 92 | 223 | 8 | 51 | 27 | 69 | 16 | 526 |

## Labelling

All 526 findings are labelled, by five Claude sessions that had not worked on the detectors, were
told not to read detector source, tests, examples or any other corpus file (fresh4 in particular),
and worked only from `pnpm bench:label brief` and the read-only checkouts: hippocampus (223);
digital-fte (92); vscode-sidebar-terminal and orchestra (77); sdlc-ml-harness and workflowx (67);
tenonadmin, coach and aworld (67). As a holdout set, the committed labels keep only `id`, `bucket`
and `severityFit`. The labellers' reasons and `path:line` evidence are kept outside this
repository, ready for promotion to train. No label was marked unclear.

Disclosures: the brief gives finding titles but not messages, so four labellers ran this
checkout's CLI on the read-only checkouts to read the messages (output outside the checkouts). The
session that set up the set saw the first four rows of one brief's findings table (coach) while
checking the brief format; it did not label, and it did not read any label.

`pnpm bench:label validate --set fresh6 --scan`: 9 files valid, every finding labelled.
