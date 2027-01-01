import { describe, it, expect } from 'vitest';
import { sentenceRoles, isRule, type RoledSentence } from '../src/sentence-roles.js';

const first = (content: string): RoledSentence => sentenceRoles(content).sentences[0]!;
const role = (content: string) => first(content).role;
const polarity = (content: string) => first(content).directive?.polarity;

describe('sentence roles: directives', () => {
  it.each([
    'Run the tests before pushing.',
    'Use `pnpm` for every install.',
    'Always run the formatter.',
    'Prefer composition over inheritance.',
    'Make sure the build passes.',
    'Ensure the script exits non-zero on failure.',
    '- keep diffs small',
    'Write `out/verdicts.json`.',
    'Either skip the index or make it partial.',
  ])('reads "%s" as a positive directive', (text) => {
    expect(role(text)).toBe('directive');
    expect(polarity(text)).toBe('do');
  });

  it.each([
    'Do not edit generated files.',
    "Don't add star imports.",
    'Never push to main.',
    'Avoid default exports.',
    'No emojis in commit messages.',
    'Refrain from guessing flags.',
  ])('reads "%s" as a prohibition', (text) => {
    expect(role(text)).toBe('directive');
    expect(polarity(text)).toBe('dont');
  });

  it('reads a person subject with a modal as a directive', () => {
    expect(role('You must sign off every commit.')).toBe('directive');
    expect(polarity('Agents should never force-push.')).toBe('dont');
    expect(polarity('AI agents MUST NOT tag contributors.')).toBe('dont');
    expect(polarity('You cannot skip the review.')).toBe('dont');
  });

  it('reads a thing subject with a deontic modal as a directive', () => {
    expect(role('New modules must not import typeorm.')).toBe('directive');
    expect(polarity('New modules must not import typeorm.')).toBe('dont');
    expect(role('Claude plugin skills should be symlinks.')).toBe('directive');
  });

  it('takes the polarity of the earlier modal in a mixed sentence', () => {
    expect(polarity('Arguments must stay valid, and a run must not crash.')).toBe('do');
  });

  it('finds a directive after a dash or semicolon', () => {
    const s = first('Size labels are applied automatically — don\'t set them.');
    expect(s.role).toBe('directive');
    expect(s.directive?.polarity).toBe('dont');
  });

  it('reads past a leading label', () => {
    const s = first('**Important:** never commit secrets.');
    expect(s.role).toBe('directive');
    expect(s.label).toBe('Important');
    expect(s.directive?.polarity).toBe('dont');
  });

  it('extracts verb, object and scope terms', () => {
    const d = first('Never use `var` in `src/` when writing TypeScript.').directive!;
    expect(d.verb).toBe('use');
    expect(d.object).toBe('`var` in `src/`');
    expect(d.scope.terms).toEqual(['var', 'src/']);
    expect(d.scope.condition).toBe('when writing typescript');
  });

  it('reads a leading scope phrase as scope, not as part of the object', () => {
    const s = first('For focused package changes, prefer the workspace tests.');
    expect(s.role).toBe('directive');
    expect(s.directive?.scope.prefix).toBe('for focused package changes');
    expect(s.directive?.verb).toBe('prefer');
  });
});

describe('sentence roles: conditionals', () => {
  it('keeps the condition apart from the directive', () => {
    const s = first("If the instructions don't make sense, ask the user.");
    expect(s.role).toBe('conditional');
    expect(s.directive?.polarity).toBe('do');
    expect(s.directive?.verb).toBe('ask');
    expect(s.directive?.scope.condition).toBe("if the instructions don't make sense");
  });

  it('reads a negative main clause behind a condition', () => {
    expect(polarity('Until a size label exists, do not claim the exception.')).toBe('dont');
  });

  it('skips commas inside the condition', () => {
    expect(role('If a recording shows something (a model alias, a format), assert it in the test.')).toBe('conditional');
  });

  it('reads a condition with no directive as a description', () => {
    expect(role('When the CLI shows a picker, the script selects the first option.')).toBe('description');
  });
});

describe('sentence roles: descriptions', () => {
  it.each([
    'This module cannot read agents.',
    'Workspace switching can never widen access.',
    'The read takes only the first 4 KB.',
    'Test files live in `tests/`.',
    'Build output goes to `dist/`.',
    'List recovery stops before the enclosing boundary.',
    "The extension host can't require the handler.",
    'Read-only; never aborts.',
    'Useful when you only need to align stack branches.',
  ])('reads "%s" as a description', (text) => {
    expect(role(text)).toBe('description');
  });
});

describe('sentence roles: containers and samples', () => {
  it('reads headings and table cells by their container', () => {
    const { sentences } = sentenceRoles('## Never do this\n\n| Never does | Always does |\n| --- | --- |\n| Push | Pull |\n');
    expect(sentences.map((s) => s.role)).toEqual(['heading', 'table-cell', 'table-cell', 'table-cell', 'table-cell']);
    expect(sentences.some(isRule)).toBe(false);
  });

  it('reads samples as examples', () => {
    expect(role('For example: never use var.')).toBe('example');
    expect(role('Bad: "don\'t use var"')).toBe('example');
    expect(role('`pnpm run build --filter core`')).toBe('example');
    expect(role('"Do not edit this file."')).toBe('example');
  });

  it('reads pointers as references and questions as questions', () => {
    expect(role('@AGENTS.md')).toBe('reference');
    expect(role('See [the guide](docs/guide.md) for details.')).toBe('reference');
    expect(role('Are edge cases handled?')).toBe('question');
  });

  it('ignores fenced code entirely', () => {
    expect(sentenceRoles('```\nNever do this.\n```\n').sentences).toEqual([]);
  });
});

describe('sentence roles: review regressions', () => {
  it.each([
    'Please do not edit generated files.',
    'Also, never push to main.',
    'Make sure not to commit secrets.',
    'Be careful never to log tokens.',
    'Ensure you do not skip hooks.',
    'Try not to add dependencies.',
  ])('reads "%s" as a prohibition', (text) => {
    expect(isRule(first(text))).toBe(true);
    expect(polarity(text)).toBe('dont');
  });

  it.each(["Don't forget to update the changelog.", 'Never forget the changelog.', 'Do not hesitate to ask.'])(
    'reads "%s" as a positive rule',
    (text) => {
      expect(isRule(first(text))).toBe(true);
      expect(polarity(text)).toBe('do');
    },
  );

  it.each([
    "You don't need to run the build first.",
    'You do not have to sign commits.',
    "You won't see output until the end.",
    'Files that must be regenerated live in gen/.',
    'Anything which should stay private goes in .env.',
    'Use of `any` is discouraged in new code.',
    'Build scripts generate the bundle.',
  ])('reads "%s" as not a rule', (text) => {
    expect(isRule(first(text))).toBe(false);
  });

  it('still reads a rule whose subject has a relative clause', () => {
    expect(polarity('Code that touches auth must be reviewed.')).toBe('do');
    expect(role('Make tests pass before pushing.')).toBe('directive');
  });

  it.each(['Do not fail the build on warnings.', "Don't fail tests silently.", 'Do not neglect docs.', 'No one should push to main.', 'Nobody may force-push.'])(
    'keeps "%s" a prohibition',
    (text) => {
      expect(isRule(first(text))).toBe(true);
      expect(polarity(text)).toBe('dont');
    },
  );

  it.each(['Tests that fail must be fixed.', 'Code that changes must have tests.', 'Keep logs clean.', 'Keep windows open.', 'Give users access to the docs.', 'Provide good defaults for every option.'])(
    'reads "%s" as a positive rule',
    (text) => {
      expect(isRule(first(text))).toBe(true);
      expect(polarity(text)).toBe('do');
    },
  );

  it('reads a one-word main clause behind a condition', () => {
    expect(role('If in doubt, ask')).toBe('conditional');
  });

  it('reads a rule written as link text, and a bare link as a reference', () => {
    expect(role('[Run the tests](docs/testing.md) before you push any branch.')).toBe('directive');
    expect(role('[Install guide](docs/install.md)')).toBe('reference');
  });

  // #446: a paragraph wrapped over thousands of lines with no terminal punctuation is one sentence.
  it('stays fast on a long wrapped paragraph without punctuation', () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => `always use tool${i} and never use yarn${i}`);
    const text = lines.join('\n') + '\n';
    const t = performance.now();
    const { sentences } = sentenceRoles(text);
    expect(performance.now() - t).toBeLessThan(3000);
    expect(sentences).toHaveLength(1);
    expect(sentences[0]!.endLine - sentences[0]!.startLine).toBe(lines.length - 1);
  });

  it('stays fast on thousands of wrapped paragraphs without punctuation', () => {
    const paragraph = Array.from({ length: 20 }, (_, i) => `use tool${i} for the queues everywhere and`).join('\n');
    const text = Array.from({ length: 2_000 }, () => paragraph).join('\n\n') + '\n';
    const t = performance.now();
    expect(sentenceRoles(text).sentences).toHaveLength(2_000);
    expect(performance.now() - t).toBeLessThan(3000);
  });

  it('stays fast on a long sentence of clause breaks', () => {
    const text = 'The thing is here; '.repeat(20_000) + '\n';
    const t = performance.now();
    sentenceRoles(text);
    expect(performance.now() - t).toBeLessThan(3000);
  });
});

describe('sentence roles: a modifier before a plural object (#412 competing-tech review)', () => {
  it('reads "Use named exports" as a rule, not "Use named" plus a verb', () => {
    for (const t of ['Use named exports.', 'Use default exports.', 'Always use named exports for components.', 'Use named imports.']) {
      expect(role(t), t).toBe('directive');
    }
  });

  it('still reads a noun subject before a finite verb', () => {
    for (const t of ['Test files live in tests/.', 'Build scripts generate the bundle.', 'Use cases include parsing.']) {
      expect(role(t), t).toBe('description');
    }
  });
});

describe('sentence roles: a plural object that is also a verb form (#446)', () => {
  it.each([
    'Use Redis.',
    'Use Redis queues.',
    'Always use Redis queues.',
    'Use Redis queues everywhere.',
    'Use Redis queues here, not Kafka topics.',
    'Use Redis queues exclusively.',
    'Use snapshot tests sparingly.',
    'Add debug prints liberally.',
    'Document schema changes thoroughly.',
    'Review confirmation prompts carefully before allowing a tool to run.',
    'Ignore pre-release tags such as `v2.0.0b7`.',
    'Replace example names like `Example` with real ones.',
    'Push follow-up commits so earlier reviews stay valid.',
    'Resolve review threads yourself.',
    'Keep UI labels concise and consistent.',
    'Keep data-table queries narrow.',
  ])('reads "%s" as a positive directive', (text) => {
    expect(role(text)).toBe('directive');
    expect(polarity(text)).toBe('do');
  });

  it('keeps the verb and the object', () => {
    const d = first('Use Redis queues everywhere.').directive!;
    expect(d.verb).toBe('use');
    expect(d.object).toBe('redis queues everywhere');
  });

  it.each([
    // The subject does not open with a verb at all.
    'Redis queues use streams.',
    'Redis queues use streams everywhere.',
    // A noun subject that opens with a word that is also a verb, then its finite verb and an object.
    'Type metadata records a label for each queue.',
    'Test location mirrors source.',
    'Model catalog requests return one fake model for each provider.',
    'Name lookup preserves the narrowed value.',
    'Add mode prints a summary of every job.',
    'Plan mode enforces strict safety policies.',
    'Default dispatch delivers the event at its stream position.',
    // An adjective complement is read only after a verb that takes one.
    'Plan mode provides clear errors.',
    // "Apply" and "supply" are verbs, not adverbs in -ly.
    'Build cache updates apply the new manifest.',
  ])('still reads "%s" as a description', (text) => {
    expect(role(text)).toBe('description');
  });
});

// Found by an exploratory benchmark: `context optimize --keep sentences` writes a paragraph's bold
// label in front of the rule it keeps, and the rule was not read there.
describe('sentence roles: a rule that opens with a condition or a scope, after a label or a first clause', () => {
  it.each([
    // The label is more than one plain name: two names, a name among words, a long phrase.
    '**`out/` vs `reports/`:** When adding a new report, put it under `reports/`.',
    '`out/` vs `reports/`: When adding a new report, put it under `reports/`.',
    '**`out/` and `reports/`:** If a script needs a scratch folder, use `out/`.',
    '**The `out/` folder:** When a script needs a scratch folder, use it.',
    '**Reports that a person wrote or checked, each kept as a lasting record:** When adding a new report, commit it.',
    '**Reports [curated]:** Unless a report is a draft, commit it.',
    '**Reports：** When adding a new report, put it under `reports/`.',
    '**When in doubt：** Ask the harbour office.',
    // A first clause that describes, then the rule.
    '`out/` is emptied on every run: when a script needs a scratch folder, use it.',
    'These two folders look alike — when adding a new report, put it under `reports/`.',
    'These two folders look alike; if you add a report, commit it.',
  ])('reads "%s" as a conditional rule', (text) => {
    const s = first(text);
    expect(s.role).toBe('conditional');
    expect(s.directive?.polarity).toBe('do');
    expect(s.directive?.scope.condition).toMatch(/^(?:when|if|unless) /);
  });

  it.each([
    // "Where to ask" is a question in other words, not a condition.
    'Help — Where to find the tide tables, read them, and print them',
    'The `out/` folder: when to use it, use cases, and examples',
    // Behind a comma, "never" before a word that is no verb sets two things against each other.
    'The log holds times and levels only -- with the last reading of each gauge, and never a name.',
    'A `board` shows levels, not times: on a lost link it keeps the last table, never blank rows.',
    // A condition ends at a semicolon.
    'Readings of `gauge` come in one batch: after a run, one batch for the office, levels only; no log, thread or timer of its own.',
    'The job starts early — at that price a late reading waits one run; it reads the chosen gauges, and stops by its timer, never the office.',
  ])('reads no rule in "%s"', (text) => {
    expect(role(text)).toBe('description');
  });

  it('reads a later clause that opens with its rule first, as before', () => {
    const s = first('First of all — before any reading is sent — check the radio link.');
    expect(s.role).toBe('directive');
    expect(s.reason).toBe('later clause + imperative');
    const t = first('A gauge needs the radio link; when the link drops, a reading can stall, so read it again with a limit, do not loop.');
    expect(t.reason).toBe('later clause + imperative');
    expect(t.directive?.polarity).toBe('do');
  });

  it('keeps the condition and the verb of the rule', () => {
    const s = first('**`out/` vs `reports/`:** When adding a new report, put it under `reports/`.');
    expect(s.reason).toBe('later clause + condition + imperative');
    expect(s.directive?.verb).toBe('put');
    expect(s.directive?.scope.condition).toBe('when adding a new report');
  });

  it.each([
    '**`out/` vs `reports/`:** In tests, prefer the `reports/` folder.',
    '**`out/` vs `reports/`:** For a new report, use `reports/`.',
    '**The `signed/` folder:** In it, never edit a file after it was signed.',
    'The two folders look alike; for a new report, use `reports/`.',
  ])('reads "%s" as a rule with a scope', (text) => {
    const s = first(text);
    expect(s.role).toBe('directive');
    expect(s.reason).toMatch(/^later clause \+ scope \+ /);
    expect(s.directive?.scope.prefix).toMatch(/^(?:in|for) /);
  });

  it('reads a prohibition behind the condition', () => {
    expect(polarity('**`out/` vs `reports/`:** When a report is signed, do not edit it.')).toBe('dont');
  });

  it.each([
    // The words after the condition or the scope say what happens.
    '**`out/` vs `reports/`:** When a run ends, the tool writes its log to `out/`.',
    '**The `cache/` folder:** If a reading is older than thirty days, the job drops it.',
    '**`out/` and `reports/`:** In both folders, a file is named by its date.',
    '**`out/` vs `reports/`:** For each storm, one report exists.',
    'These two folders look alike — when a run ends, the tool empties `out/`.',
    'Readings are kept for thirty days; if a script asks for an older one, the archive answers.',
    // No condition at all.
    '**`out/` vs `reports/`:** these two folders look alike.',
  ])('still reads "%s" as a description', (text) => {
    expect(role(text)).toBe('description');
  });

  it('reads what it read before where the rule opens the clause', () => {
    expect(first('**`out/` vs `reports/`:** Put a new report under `reports/`.').reason).toBe('later clause + imperative');
    expect(first('**Reports:** When adding a new report, put it under `reports/`.').reason).toBe('condition + imperative');
    expect(first('When `DEBUG` is set: run `pnpm trace`.').reason).toBe('condition + imperative');
    expect(first('Size labels are automatic — don\'t set them.').reason).toBe('later clause + negative imperative');
  });

  it('stays quick on a sentence of many clauses that open with a condition', () => {
    const text = `The tool writes a log; ${'when it ends, it stops; '.repeat(60)}that is all.`;
    const started = performance.now();
    expect(role(text)).toBe('description');
    expect(performance.now() - started).toBeLessThan(250);
  });
});
