/**
 * The secret-safeguard check (security-pack, `no-secret-safeguard`) speaks when the
 * repository holds a secret the agent could print or commit: a `.env` file, or an
 * environment variable whose name says it holds a key, token, password or DSN.
 * Tooling switches such as `SNAPSHOT_UPDATE` or `DEV_PORT` are not secrets.
 */

import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { mentionsSecrets } from '../src/security-pack.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const TITLE = 'Missing secret safeguard instruction';

describe('examples/fixture-secret-safeguard', () => {
  it('reports a named API key with no rule against printing or committing it', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-secret-safeguard') });
    expect(report.issues.map((i) => i.title)).toContain(TITLE);
  });
});

describe('examples/fixture-secret-safeguard-clean', () => {
  it('stays quiet when the only environment variables are tooling switches', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-secret-safeguard-clean') });
    expect(report.issues.map((i) => i.title)).not.toContain(TITLE);
  });
});

// #557: a secret only a CI workflow holds is not one the agent could print or commit.
describe('examples/fixture-ci-secret', () => {
  it('reports a token the agent passes on a command line, beside a CI-only secret', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-ci-secret') });
    expect(report.issues.map((i) => i.title)).toContain(TITLE);
  });
});

describe('examples/fixture-ci-secret-clean', () => {
  it('stays quiet when every secret named is a repository or workflow secret', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-ci-secret-clean') });
    expect(report.issues.map((i) => i.title)).not.toContain(TITLE);
  });
});

// #557: "Never publish credentials" is the safeguard, said with another verb.
describe('examples/fixture-secret-disclosure-rule', () => {
  it('reports a named API key where "never publish" is about releases, not secrets', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-secret-disclosure-rule') });
    expect(report.issues.map((i) => i.title)).toContain(TITLE);
  });
});

describe('examples/fixture-secret-disclosure-rule-clean', () => {
  it('stays quiet when a rule forbids publishing credentials', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-secret-disclosure-rule-clean') });
    expect(report.issues.map((i) => i.title)).not.toContain(TITLE);
  });
});

describe('mentionsSecrets and CI-only secrets (#557)', () => {
  const CI = 'The release job publishes the package. It requires the `NPM_TOKEN` repo secret.';

  it.each([
    ['a repo secret', CI],
    ['a secrets.X reference', 'The workflow passes `${{ secrets.DEPLOY_TOKEN }}` as `DEPLOY_TOKEN`.'],
    ['a workflow job', 'A workflow job is credentialed when it is handed `ANTHROPIC_API_KEY`.'],
    ['a workflows path', '`.github/workflows/release.yml` reads `PYPI_TOKEN` when it uploads.'],
    ['a later bare mention of a CI secret', `${CI}\n\n- Ask a maintainer before changing the scope of \`NPM_TOKEN\`.`],
  ])('does not count %s', (_name, text) => {
    expect(mentionsSecrets([text])).toBe(false);
  });

  it.each([
    ['a secret named with no CI context', 'Set `OPENAI_API_KEY` in your shell before running the examples.'],
    ['another secret beside a CI one', `${CI}\n\nThe examples read \`OPENAI_API_KEY\`.`],
    ['a shell use of the CI secret elsewhere', `${CI}\n\nTo publish by hand, run \`NPM_TOKEN=<token> npm publish\`.`],
    ['an exported CI secret elsewhere', `${CI}\n\nRun \`export NPM_TOKEN\` first.`],
    ['a paragraph that only names a GitHub Action', 'The GitHub Action opens the branch. Set `RELEASE_GITHUB_TOKEN` in the environment to rerun it locally.'],
    ['a CI paragraph in one list item and a secret in the next', '- The release job needs the `NPM_TOKEN` repo secret.\n- The tests read `STRIPE_SECRET_KEY`.'],
  ])('still counts %s', (_name, text) => {
    expect(mentionsSecrets([text])).toBe(true);
  });
});
