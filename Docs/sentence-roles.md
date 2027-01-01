# Sentence roles

Design note for epic [#412](https://github.com/SeriousGeese/PromptCI/issues/412): the layer that
tells wording checks what kind of sentence a phrase sits in.

## Why

Wording checks used to match words line by line. A phrase list cannot tell a rule from a
description of behaviour, a heading, a table header, a link title or a quoted example. On real
repositories that produced most of their false findings: "never" in "this module never checks
membership" counted as a prohibition, "Best Practices" as a heading over concrete rules counted as
vague guidance, a table header counted as a rule.

## Two layers

`packages/core/src/sentences.ts` reads an instruction file's Markdown once:

- **Blocks**: heading (ATX and setext), paragraph, list item (with nesting depth), table header and
  table cell (one block per cell, pipes inside code spans kept), fenced or indented code, HTML
  comment, front matter. Where GFM reads no table (the delimiter row does not match the header, or
  there is none), a line that starts with a pipe is text: right under a line of a paragraph or
  list item it is more of that block, and anywhere else it is a paragraph of its own, its cells
  without the pipes, so that no sentence runs on from one row into the next. Every block knows the headings it sits under and whether it is in a
  blockquote. Fences come from `markdown-fences.ts` and comments from `sample-text.ts`, so those
  rules stay fixable in one place.
- **Sentences**: each prose block split at terminal punctuation (not after abbreviations, decimals,
  initials or inside code spans and links) and at hard line breaks. A sentence carries absolute
  `[start, end)` offsets into the file and its lines, and `text` as a reader sees it: markers,
  emphasis and link targets removed, code spans kept in backticks. `codeSpans`, `quoteSpans` and
  `linkSpans` mark what is code, quoted or a link, in `text` coordinates.

`packages/core/src/sentence-roles.ts` gives every sentence one role:

| Role | What it is | Example |
| --- | --- | --- |
| directive | a rule to follow | imperative, prohibition fragment, person + modal, thing + must/should |
| conditional | a directive behind a leading condition | "If the build fails, rerun it." |
| description | how something is or behaves | thing + can/cannot/never/does |
| example | sample text | "For example:", "Bad:", a sentence that is wholly code or a quotation |
| question | a question or checklist item | "Are edge cases handled?" |
| reference | a pointer elsewhere | "See X", `@AGENTS.md`, a sentence that is mostly a link |
| heading, table-cell | decided by the container | |

Directives, and the directive part of a conditional, carry **polarity** (do / do not), the
operative **verb**, the **object** (the words after the verb up to the first clause break), and
**scope**: code spans and paths named, the condition, a leading "For X," phrase. A negation inside a
condition ("if they don't make sense, ask") does not set the rule's polarity.

Each sentence records the rule that decided its role (`reason`), so a finding can say why a
sentence counted.

## The grammar, in short

- A thing as subject with **must / shall / should** states a requirement ("New modules must not
  import typeorm"): directive. A thing as subject with **can / cannot / never / does not** describes
  ("This module cannot read agents"): description.
- An imperative is a known base-form verb at the start of the clause (after leading adverbs such
  as "always", "only", "first"), unless the words after it show it is a noun subject ("Test files
  live in tests/", "List recovery stops"). Verbs that take a clause ("Ensure X uses Y") keep the
  imperative reading, and the word after "always" or "please" is never a noun subject. A word that
  is both a plural noun and a verb ("tests", "requests", "changes", "queues") is the object when a
  preposition, a conjunction or the end of the clause follows ("Merge pull requests with a merge
  commit"), and the verb when an object follows ("Test location mirrors source"). It is also the
  object before a word no verb's object starts with: an adverb of place ("Use Redis queues
  everywhere"), an adverb of manner in -ly ("Add debug prints liberally"), "such as", "like", "so",
  "not" and "yourself", and before an adjective after a verb that takes a complement ("Keep UI
  labels concise"). A verb in base form needs a plural subject, so "Write idiomatic Go code" is a
  rule.
- "Never" followed by a third-person verb ("never aborts") describes; "Never push" is a rule.
- A directive after a dash, semicolon or colon counts ("Size labels are automatic — don't set
  them"). When no later clause opens with its rule, one that opens with a condition or a scope is
  read too: "`out/` vs `reports/`: when adding a report, put it under `reports/`", "The two
  folders look alike; for a new report, use `reports/`". The words before it are a label that is
  more than one plain name, or a clause that describes. Such a clause is read more strictly than
  one that opens the sentence: "where to" and "when to" open no condition, the condition ends at
  a semicolon, and "never" counts only before a known verb ("it reads the gauges, never the
  boards" describes).
- A leading "Label:" is read past; a sample label ("Bad:", "Example:", "Before:") makes the
  sentence an example.

## Measured precision

Gold sets are hand-labelled sentences sampled deterministically from the train corpora only
(audit, heldout, fresh, fresh2; never the holdout set). The labels, the pinned repository commits
and the scoring script are in [research/sentence-roles/](research/sentence-roles/README.md). Labels
are one person's reading, made while the grammar was written, so the numbers measure agreement with
that reading, not ground truth. The label files carry no third-party text: the scoring script reads
each sentence from a pinned clone and fails if it has drifted.

| Set | Sentences | Rule precision | Rule recall | Polarity |
| --- | --- | --- | --- | --- |
| gold (tuned on) | 360 | 99.3% | 97.9% | 138/139 |
| validation, first blind run | 200 | 94.9% | 76.7% | 56/56 |
| validation, after lexicon gaps it exposed | 199 | 98.6% | 94.6% | 70/70 |

The one gold polarity miss is "❌ Don't forget to regenerate YAML fixtures", labelled a prohibition
because of the ❌ marker; the grammar reads the double negative as a rule to regenerate. Only the
first two rows are measurements of unseen text: the validation set stopped being blind once its
misses were fixed.

The blind run's misses were mostly verbs missing from the lexicon ("triage", "exercise", "qualify")
and commas inside a condition; both were fixed as general rules, not per sentence. Precision is
what the checks depend on (a description read as a rule is a false finding), and it held on the
blind run.

### What the grammar still cannot tell (#446)

A plural noun that is also a verb form, followed by an ordinary noun or adjective, reads the same
either way to a rule grammar: "Model pickers show proper names" describes, "Use Redis queues
everywhere" asks. The layer reads the verb unless the next word is one of the object-side signals
above. Measured over every Markdown file of the train repositories (7,858 files, 585,262
sentences), the #446 signals changed 32 distinct sentences from description to rule: 31 are rules
("Resolve review threads yourself.", "Ignore pre-release tags such as ...") and one is not ("Plan
Mode integrates seamlessly into your workflow": an intransitive verb before an adverb in -ly). No
finding in the precision corpus changed, on train or holdout, and the gold and validation figures
above are unchanged. About a hundred further sentences of this shape stay descriptions, of which
roughly a dozen are rules ("Add regression tests using paired predicates", "Name test files
`test-<feature>.spec.ts`"): telling those from "Name lookup preserves an assignment" needs more
than the next word.

## Part-of-speech tagger: evaluated, not adopted

The epic asked for an offline deterministic POS tagger to be evaluated for imperative detection.

| Candidate | Licence | Size | Maintained | Result |
| --- | --- | --- | --- | --- |
| compromise 14.21 | MIT | 4.1 MB unpacked, +353 KB minified (+156 KB gzip) to the 1.0 MB CLI bundle | yes (Nov 2026) | evaluated below |
| wink-pos-tagger 2.2 | MIT | 13 MB lexicon dependency | last publish 2022 | rejected on size and maintenance |
| pos 0.4 | none declared | | 2022 | rejected: no licence |
| en-pos 1.0 | MIT | | 2022 | rejected: unmaintained |

compromise is deterministic for tagging (its `Math.random` use is in term ids only). On the same
gold sets, its imperative detection (sentence starts with an `#Imperative`/`#Infinitive` term) was
93.5% / 70.4% (gold) and 89.7% / 70.3% (validation) precision / recall, against the grammar's
99.3% / 97.9% and 98.6% / 94.6%. Used as a fallback for sentences the grammar calls descriptions,
it found 1 more directive in 560 sentences and added 12 false ones ("Line highlighting requires
careful counting", "List recovery stops before the boundary"). It also costs about 2 ms a
sentence, tens of seconds on a large repository. The grammar stays: more precise here, explainable
by rule, no dependency, no bundle cost. The numbers favour the grammar partly because it was tuned
on the gold set; on the blind validation run (94.9% precision) the grammar was still ahead of the
tagger, on 200 sentences.

## Who uses it

The wording checks migrate onto this layer one PR at a time: negative-instruction ratio, vague
guidance, outdated content, do-not-edit and auto-generated header, competing tech, buried critical,
the skill supply-chain wording checks, and conflicts (directives only, same object, opposite
polarity, scoped by the load model's "share a load set" API from epic #410; and, since #443, a
rule or description against its own negation in another file, compared sentence by sentence).
