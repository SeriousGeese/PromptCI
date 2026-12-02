/**
 * The one place a finding points to for how PromptCI's behaviour evals were run.
 *
 * Findings that cite an eval result state the result in a short clause and link
 * here, instead of repeating the method (date, harness, model, runs, tasks and
 * limits) in every summary and recommendation. The method itself lives in
 * Docs/behaviour-evals.md; the per-check numbers live in the provenance records
 * (`behaviourEval`, see Docs/check-provenance.md).
 */

/** Where the behaviour-eval method and its limits are written down. */
export const BEHAVIOUR_EVALS_URL = 'https://github.com/SeriousGeese/PromptCI/blob/main/Docs/behaviour-evals.md';

/** A sentence that points a reader at the method, for the end of a finding's text. */
export const BEHAVIOUR_EVALS_METHOD = `How the evals were run, and their limits: ${BEHAVIOUR_EVALS_URL}`;
