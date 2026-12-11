/**
 * #472 (S4): a gating CI job runs a documented test command and needs a service
 * (`services:`, a `container:` that is not a toolchain, or `docker compose up`),
 * while no instruction file mentions the service or Docker. An unscored `info`
 * hint, one per repository at most.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import { isScored } from '../src/health-score.js';
import { testKeyOfCommand } from '../src/ci-alignment.js';
import type { PromptCiIssue } from '../src/types.js';
import { makeTempRepo, writeFile } from './ai-config-helpers.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

const isServiceHint = (i: PromptCiIssue) => i.title.startsWith('CI tests may need ');

async function serviceHints(repoPath: string): Promise<PromptCiIssue[]> {
  const report = await scan({ repoPath });
  return report.issues.filter(isServiceHint);
}

const AGENTS = '# Orders\n\nRun the tests with `uv run pytest` before you finish.\n';

/** A workflow with one `test` job: `head` goes under the job (services, container), `run` is its test step. */
function workflow(opts: { on?: string; head?: string; run?: string; steps?: string } = {}): string {
  return [
    `on: ${opts.on ?? '[pull_request]'}`,
    'jobs:',
    '  test:',
    '    runs-on: ubuntu-latest',
    ...(opts.head ? [opts.head.replace(/\n$/, '')] : []),
    '    steps:',
    '      - uses: actions/checkout@v4',
    ...(opts.steps ? [opts.steps.replace(/\n$/, '')] : []),
    `      - run: ${opts.run ?? 'uv run pytest -x'}`,
    '',
  ].join('\n');
}

const POSTGRES = '    services:\n      postgres:\n        image: postgres:16\n        ports:\n          - 5432:5432\n';

let repo: string | undefined;
afterEach(() => {
  if (repo) fs.rmSync(repo, { recursive: true, force: true });
  repo = undefined;
});

function tempRepo(files: Record<string, string>): string {
  repo = makeTempRepo('promptci-s4-');
  for (const [rel, text] of Object.entries(files)) writeFile(repo, rel, text);
  return repo;
}

describe('fixtures (#472)', () => {
  it('fixture-ci-service-unmentioned: one unscored info hint naming the service', async () => {
    const hints = await serviceHints(path.join(EXAMPLES, 'fixture-ci-service-unmentioned'));
    expect(hints).toHaveLength(1);
    const hint = hints[0]!;
    expect(hint.severity).toBe('info');
    expect(isScored(hint)).toBe(false);
    expect(hint.title).toBe('CI tests may need the postgres service, which no instruction file mentions');
    expect(hint.summary).toContain('CI runs `pytest` with the postgres service');
    expect(hint.summary).toContain('The tests may need it');
    expect(hint.recommendation).toContain('`docker compose up -d postgres`');
    expect(hint.evidence).toEqual([
      'Documented: `uv run pytest` in AGENTS.md (line 8)',
      'CI service: postgres in .github/workflows/ci.yml (line 8)',
    ]);
  });

  it('fixture-ci-service-documented: CONTRIBUTING.md mentions Postgres, so nothing is reported', async () => {
    expect(await serviceHints(path.join(EXAMPLES, 'fixture-ci-service-documented'))).toEqual([]);
  });
});

describe('counter-examples that stay clean (#472)', () => {
  it('a container: that is only a toolchain or base OS, or a ${{ }} expression', async () => {
    for (const image of ['python:3.12', 'alpine', 'quay.io/pypa/manylinux2014_x86_64', '${{ matrix.image }}']) {
      const root = tempRepo({ 'AGENTS.md': AGENTS, '.github/workflows/ci.yml': workflow({ head: `    container: ${image}` }) });
      expect(await serviceHints(root), image).toEqual([]);
      fs.rmSync(root, { recursive: true, force: true });
    }
    // The `image:` form reads the same way.
    const root = tempRepo({ 'AGENTS.md': AGENTS, '.github/workflows/ci.yml': workflow({ head: '    container:\n      image: python:3.12-slim' }) });
    expect(await serviceHints(root)).toEqual([]);
  });

  it('a services: job in a workflow that runs only on a schedule', async () => {
    const root = tempRepo({ 'AGENTS.md': AGENTS, '.github/workflows/nightly.yml': workflow({ on: '\n  schedule:\n    - cron: "0 3 * * *"', head: POSTGRES }) });
    expect(await serviceHints(root)).toEqual([]);
  });

  it('a services: job whose test command no instruction file documents', async () => {
    const root = tempRepo({
      'AGENTS.md': '# Orders\n\nRun the tests with `cargo test`.\n',
      '.github/workflows/ci.yml': workflow({ head: POSTGRES, run: 'uv run pytest' }),
    });
    expect(await serviceHints(root)).toEqual([]);
  });

  it('the bare word "container" neither triggers nor counts as a mention', async () => {
    const text = `${AGENTS}\nThe app wires its services through an IoC container.\n`;
    // No service need: the word alone reports nothing.
    const plain = tempRepo({ 'AGENTS.md': text, '.github/workflows/ci.yml': workflow() });
    expect(await serviceHints(plain)).toEqual([]);
    fs.rmSync(plain, { recursive: true, force: true });
    // With a service need, "container" does not silence it.
    const root = tempRepo({ 'AGENTS.md': text, '.github/workflows/ci.yml': workflow({ head: POSTGRES }) });
    expect(await serviceHints(root)).toHaveLength(1);
  });

  it('any service, synonym or Docker word in any instruction file silences it', async () => {
    for (const mention of ['Start PostgreSQL first.', 'Run `psql` to check.', 'Tests use testcontainers.', 'Use `docker-compose up`.', 'Needs Podman.']) {
      const root = tempRepo({ 'AGENTS.md': `${AGENTS}\n${mention}\n`, '.github/workflows/ci.yml': workflow({ head: POSTGRES }) });
      expect(await serviceHints(root), mention).toEqual([]);
      fs.rmSync(root, { recursive: true, force: true });
    }
    const root = tempRepo({ 'AGENTS.md': AGENTS, 'README.md': '# Orders\n\nThe tests talk to Postgres on 5432.\n', '.github/workflows/ci.yml': workflow({ head: POSTGRES }) });
    expect(await serviceHints(root)).toEqual([]);
  });
});

describe('what triggers it (#472)', () => {
  it('compares test keys, never arguments (#435): a placeholder argument still matches', async () => {
    const root = tempRepo({
      'AGENTS.md': '# Orders\n\nRun one test: `pytest <path/to/test.py>::<name>`.\n',
      '.github/workflows/ci.yml': workflow({ head: POSTGRES, run: 'poetry run python -m pytest --cov -n auto tests/' }),
    });
    expect(await serviceHints(root)).toHaveLength(1);
  });

  it('reports one finding per repository, and says "some tests" when only some jobs need a service', async () => {
    const root = tempRepo({
      'AGENTS.md': AGENTS,
      '.github/workflows/dbs.yml': workflow({ head: POSTGRES }),
      '.github/workflows/cache.yml': workflow({ head: '    services:\n      cache:\n        image: redis:7\n' }),
      '.github/workflows/unit.yml': workflow(),
    });
    const hints = await serviceHints(root);
    expect(hints).toHaveLength(1);
    expect(hints[0]!.title).toBe('CI tests may need the cache and postgres services, which no instruction file mentions');
    expect(hints[0]!.summary).toContain('in some jobs');
    expect(hints[0]!.summary).toContain('Some tests may need them');
  });

  it('reads a non-toolchain container: image and a docker compose step in a local composite action', async () => {
    const container = tempRepo({ 'AGENTS.md': AGENTS, '.github/workflows/ci.yml': workflow({ head: '    container:\n      image: mcr.microsoft.com/mssql/server:2022-latest' }) });
    const [hint] = await serviceHints(container);
    expect(hint?.title).toBe('CI tests may need mcr.microsoft.com/mssql/server:2022-latest, which no instruction file mentions');
    fs.rmSync(container, { recursive: true, force: true });

    const root = tempRepo({
      'AGENTS.md': '# Svc\n\nRun the integration tests with `make integration-test`.\n',
      '.github/actions/start-deps/action.yml': 'runs:\n  using: composite\n  steps:\n    - run: docker compose -f develop/compose.yml up -d\n      shell: bash\n',
      '.github/workflows/ci.yml': workflow({ steps: '      - uses: ./.github/actions/start-deps', run: 'make integration-test-coverage' }),
    });
    const [compose] = await serviceHints(root);
    expect(compose?.title).toBe('CI tests may need docker compose, which no instruction file mentions');
    expect(compose?.evidence).toContain('CI step: docker compose in .github/actions/start-deps/action.yml (line 4)');
  });

  it('follows a repository test script CI runs one level, to the command it runs', async () => {
    const root = tempRepo({
      'AGENTS.md': '# Sdk\n\nRun `uv run tox -e py3.12`.\n',
      'scripts/runtox.sh': '#!/bin/sh\nset -e\ntox -e "$1"\n',
      '.github/workflows/ci.yml': workflow({ head: POSTGRES, run: './scripts/runtox.sh py3.12-dbs' }),
    });
    const [hint] = await serviceHints(root);
    expect(hint?.summary).toContain('CI runs `tox` with the postgres service');
  });
});

describe('testKeyOfCommand (#472)', () => {
  it('reduces a test command to its runner or target, ignoring wrappers and arguments', () => {
    expect(testKeyOfCommand('uv run --group dev pytest -k foo tests/')).toBe('pytest');
    expect(testKeyOfCommand('python3 -m pytest')).toBe('pytest');
    expect(testKeyOfCommand('cargo +nightly test -p core')).toBe('cargo test');
    expect(testKeyOfCommand('cargo nextest run')).toBe('cargo nextest');
    expect(testKeyOfCommand('go test ./... -run TestX')).toBe('go test');
    expect(testKeyOfCommand('tox -e py312')).toBe('tox');
    expect(testKeyOfCommand('tox -e lint')).toBeNull();
    expect(testKeyOfCommand('make integration-test')).toBe('make integration-test');
    expect(testKeyOfCommand('make build')).toBeNull();
    expect(testKeyOfCommand('pnpm --filter web test')).toBe('npm-script:test');
    expect(testKeyOfCommand('npm run check', { check: 'vitest run' })).toBe('npm-script:check');
    expect(testKeyOfCommand('npm run check', { check: 'tsc --noEmit' })).toBeNull();
    expect(testKeyOfCommand('./scripts/test')).toBe('script:scripts/test');
    expect(testKeyOfCommand('CI=1 npx vitest run')).toBe('vitest');
    expect(testKeyOfCommand('docker compose up -d')).toBeNull();
  });
});
